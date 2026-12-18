// CONSENT: this probe sends real turns to the user's Hermes backend (model calls, cost, and capture by any memory provider
// such as Honcho). Run it only with the user's consent and only against the development copy (scripts/dev-restart.ps1),
// never the packaged app. Delete the sessions it prints afterwards: hermes sessions delete --yes <id>
//
// Voice probe. Start the development copy by hand from the checkout with Chromium's fake microphone (stop it first with
// scripts/dev-restart.ps1 -Stop):
//   node_modules/electron/dist/electron.exe . --remote-debugging-port=9333 --inspect=9229 --use-fake-device-for-media-stream
//     --use-file-for-fake-audio-capture=<48 kHz mono wav: 2 s quiet, a sentence, 9 s quiet>
// Main's `voice:speak` is replaced by a stand-in that records what it is asked to say, and `voice:stream-start` by one that
// refuses, so the window falls back to the stand-in instead of real streamed speech. Restart the copy afterwards.
// Usage: node voice-probe.mjs stream | long | barge
//   stream / long: Auto-read replies with Stream speech, read while the reply is written (needs sentence.wav)
//   barge: Voice listening, interrupted by the looping microphone while a long clip plays (needs long-clip.wav: the sentence
//   five times; Interrupt by speaking must be on)
// The wavs and probe-voice.log live in PROBE_OUT (default: the system temp folder). Make the wavs with System.Speech
// (PowerShell) at 48 kHz mono.
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const OUT = process.env.PROBE_OUT || tmpdir()
const LOG = join(OUT, 'probe-voice.log')
writeFileSync(LOG, '')
const log = (label, value) => { const line = `${new Date().toISOString().slice(11, 19)} ${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`; appendFileSync(LOG, line + '\n'); console.log(line.slice(0, 500)) }
const part = process.argv[2] ?? 'stream'
const targets = await (await fetch('http://127.0.0.1:9333/json')).json()
const page = targets.find(t => t.type === 'page' && /out\/renderer\/index\.html$/.test(t.url))
if (!page) { console.error('the app page is not open on 9333: start the development copy (scripts/dev-restart.ps1)'); process.exit(1) }
// The packaged app loads its page from app.asar; the development copy from the checkout's out/ folder.
if (/app\.asar/i.test(page.url)) { console.error('REFUSED: port 9333 belongs to the packaged app, not the development copy'); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0; const pending = new Map(); const errors = []
const send = (method, params = {}) => new Promise(r => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id) } else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text) }
await new Promise(r => { ws.onopen = r })
await send('Runtime.enable')
await send('Emulation.setFocusEmulationEnabled', { enabled: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const ev = async expr => { const out = await send('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true }); if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text); return out.result.value }
// main process: what the stand-in was asked to say
const mainEval = async expr => { const t = await (await fetch('http://127.0.0.1:9229/json')).json(); const w = new WebSocket(t[0].webSocketDebuggerUrl); await new Promise(r => { w.onopen = r }); const out = await new Promise(r => { w.onmessage = e => { const m = JSON.parse(e.data); if (m.id === 1) r(m.result) }; w.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `(() => { const require = process.mainModule ? process.mainModule.require.bind(process.mainModule) : globalThis.require; ${expr} })()`, returnByValue: true, awaitPromise: true } })) }); w.close(); return out?.result?.value }
const standIn = clip => {
  const file = join(OUT, clip)
  if (!existsSync(file)) throw new Error(`missing ${file}`)
  // A refused stream start before any audio makes src/renderer/chat/speech.ts fall back to unary voice:speak, the stand-in.
  return mainEval(`const { ipcMain } = require('electron'); const fs = require('fs'); globalThis.__clip = 'data:audio/wav;base64,' + fs.readFileSync(${JSON.stringify(file)}).toString('base64'); globalThis.__spoken = []; ipcMain.removeHandler('voice:stream-start'); ipcMain.handle('voice:stream-start', async () => { throw new Error('stand-in: no stream') }); ipcMain.removeHandler('voice:speak'); ipcMain.handle('voice:speak', async (_e, text) => { globalThis.__spoken.push({ at: Date.now(), text: String(text).slice(0, 80) }); return { ok: true, data_url: globalThis.__clip, mime_type: 'audio/wav', provider: 'stand-in' } }); return 'stand-in ' + globalThis.__clip.length`)
}
const spoken = () => mainEval(`return JSON.stringify(globalThis.__spoken ?? [])`).then(JSON.parse)
const FIELD = `[...document.querySelectorAll('textarea')].find(t => /Message Hermes|Adjust or continue/.test(t.placeholder) && !t.closest('[data-chat-pane]'))`
const key = async (k, code, vk, text) => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }) }
const state = () => ev(`
  const T = el => (el?.innerText ?? '').replace(/\\s+/g, ' ').trim()
  const conv = [...document.querySelectorAll('button')].find(b => /^Conversation:/.test(b.getAttribute('aria-label') || ''))
  const users = [...document.querySelectorAll('[data-query]')].filter(u => !u.closest('[data-chat-pane]'))
  return {
    conv: conv ? conv.getAttribute('aria-label').replace(/^Conversation: /, '').replace(/\\. Click to end.*/, '') : null,
    busy: !!document.querySelector('[aria-label="Stop the running turn"]'),
    users: users.length, last: (users.at(-1)?.querySelector('.whitespace-pre-wrap')?.innerText ?? '').slice(0, 40),
    speaker: !!document.querySelector('[aria-label="Stop reading aloud"]'),
    toast: [...document.querySelectorAll('[role=status],[role=alert]')].map(T).filter(t => /aloud|microphone|heard|speech|audio|louder|interrupt/i.test(t)).join(' / ').slice(0, 140),
    session: document.querySelector('aside[aria-label=Sessions] [data-session][aria-current=true]')?.dataset.session ?? null
  }`)
const menuPick = async label => {
  // The Listening menu of the right column (a pane has its own, without the spoken-output rows). Rows are menuitem or menuitemcheckbox.
  await ev(`[...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Listening' && !b.closest('[data-chat-pane]'))?.click()`); await sleep(400)
  const items = await ev(`return [...document.querySelectorAll('.menu-panel [role^=menuitem]')].map(b => b.innerText.replace(/\\s+/g, ' ').trim() + (b.getAttribute('aria-checked') === 'true' ? '*' : '') + (b.disabled ? ' (off)' : ''))`)
  const picked = label ? await ev(`const b = [...document.querySelectorAll('.menu-panel [role^=menuitem]')].find(b => b.innerText.trim().startsWith(${JSON.stringify(label)})); if (!b) return 'no item'; if (b.disabled) return 'disabled: ' + b.title; b.click(); return 'picked'`) : 'looked'
  await sleep(300)
  await ev(`if (document.querySelector('.menu-panel')) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  return { items, picked }
}
const watch = async (label, ms, done) => {
  const t0 = Date.now(); let last = ''; let s
  while (Date.now() - t0 < ms) {
    s = await state()
    const now = `${s.conv ?? '-'} | busy ${s.busy} | users ${s.users} | speaker ${s.speaker} | ${s.toast}`
    if (now !== last) { log(`${label} +${((Date.now() - t0) / 1000).toFixed(1)}s`, now); last = now }
    if (await done(s, Date.now() - t0)) return s
    await sleep(200)
  }
  log(label + ' TIMEOUT', s); return s
}
let session = null
try {
  await ev(`[...document.querySelectorAll('aside[aria-label=Sessions] button')].find(b => b.innerText.trim().startsWith('New session'))?.click()`); await sleep(800)
  if (part === 'stream' || part === 'long') {
    log('stand-in', await standIn('sentence.wav'))
    log('menu', await menuPick('Auto-read replies'))
    log('stream speech must be on (*)', (await menuPick(null)).items.filter(i => /^Stream speech|^Conversational updates/.test(i)))
    await ev(`${FIELD}.focus()`); await send('Input.insertText', { text: part === 'long' ? 'Write a story of exactly fourteen plain sentences about a lighthouse keeper, each of at least fifteen words, as one long paragraph. No list, no heading, no code.' : 'Write exactly five plain sentences about the sea, each of at least ten words, in one paragraph. No list, no heading, no code.' }); await sleep(300); await key('Enter', 'Enter', 13, '\r')
    let first = 0, ended = 0
    const t0 = Date.now()
    await watch('stream', 240000, (s, t) => { if (s.speaker && !first) first = t; if (!s.busy && s.users === 1 && t > 3000 && !ended) ended = t; return ended && !s.speaker && t > ended + 1500 })
    const said = await spoken()
    log('first voice at ms / turn ended at ms', { first, ended, spokeBeforeEnd: first > 0 && first < ended })
    log('asked to say', said.map(s => `${((s.at - t0) / 1000).toFixed(1)}s ${s.text}`))
    log('duplicates', said.length - new Set(said.map(s => s.text)).size)
    session = (await state()).session
    log('reply sentences on screen', await ev(`const u = [...document.querySelectorAll('[data-query]')].filter(x => !x.closest('[data-chat-pane]')).at(-1); const t = (u?.parentElement?.innerText ?? '').split(u?.innerText ?? '').pop() ?? ''; return (t.match(/[.!?](\s|$)/g) ?? []).length`))
    if (part === 'long') { log('menu off', await menuPick('Auto-read replies')); throw new Error('done (long)') }
    // Esc during a second reading stops it for good
    await mainEval(`globalThis.__spoken = []; return 1`)
    await ev(`${FIELD}.focus()`); await send('Input.insertText', { text: 'Write exactly five more plain sentences about mountains, each of at least ten words, in one paragraph.' }); await sleep(300); await key('Enter', 'Enter', 13, '\r')
    let cut = 0
    await watch('esc', 120000, async (s, t) => { if (s.speaker && !cut) { cut = t; await sleep(1200); await ev(`document.activeElement?.blur()`); await key('Escape', 'Escape', 27) } return cut && !s.busy && t > cut + 9000 })
    const after = await spoken()
    log('after Esc: asked to say', after.map(s => s.text))
    log('speaker now', (await state()).speaker)
    log('menu off', await menuPick('Auto-read replies'))
  } else {
    log('stand-in', await standIn('long-clip.wav'))
    log('menu before', await menuPick(null))
    log('menu', await menuPick('Voice listening'))
    // round 1: hears the sentence, sends it, the reply is spoken with the long stand-in clip; the sentence comes round again
    // on the looping microphone while the clip still plays: that is the interruption.
    let spoke = 0, barged = 0
    await watch('barge', 150000, (s, t) => { if (s.conv?.startsWith('Speaking') && !spoke) spoke = t; if (spoke && !barged && s.conv && /Hearing|Transcribing/.test(s.conv)) barged = t; return barged && (s.users >= 2 || t > barged + 25000) })
    log('speaking began / interrupted at ms', { spoke, barged, afterMs: barged - spoke })
    log('state after', await state())
    session = (await state()).session
    await ev(`document.activeElement?.blur()`); await key('Escape', 'Escape', 27); await sleep(700); await key('Escape', 'Escape', 27); await sleep(1200)
    log('after Esc', await state())
    await watch('settle', 90000, s => !s.busy && !s.speaker)
    log('asked to say', (await spoken()).map(s => s.text))
  }
} catch (error) { log('PROBE ERROR', String(error?.stack ?? error)) }
log('session', session ?? 'none')
log('exceptions', errors)
process.exit(0)
