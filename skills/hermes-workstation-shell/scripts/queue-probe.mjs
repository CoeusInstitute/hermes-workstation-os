// CONSENT: this probe sends real turns to the user's Hermes backend (model calls, cost, and capture by any memory provider
// such as Honcho). Run it only with the user's consent and only against the development copy (scripts/dev-restart.ps1),
// never the packaged app. Delete the sessions it prints afterwards: hermes sessions delete --yes <id>
//
// The queue against the live gateway: Stop holds the waiting messages, they survive a change of conversation, one is edited,
// Resume sends them, Send next on the first in line and on a later one. Usage: node queue-probe.mjs (dev copy running).
// Writes queue-probe.log to PROBE_OUT (default: the system temp folder).
import { appendFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const LOG = join(process.env.PROBE_OUT || tmpdir(), 'queue-probe.log')
writeFileSync(LOG, '')
const log = (label, value) => { const line = `${new Date().toISOString().slice(11, 19)} ${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`; appendFileSync(LOG, line + '\n'); console.log(line.slice(0, 600)) }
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
const sleep = ms => new Promise(r => setTimeout(r, ms))
const ev = async expr => { const out = await send('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true }); if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text); return out.result.value }
const FIELD = `[...document.querySelectorAll('textarea')].find(t => /Message Hermes|Adjust or continue/.test(t.placeholder) && !t.closest('[data-chat-pane]'))`
const type = async text => { await ev(`${FIELD}.focus()`); await send('Input.insertText', { text }) }
const key = async (k, code, vk, modifiers = 0, text) => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers, ...(text ? { text } : {}) }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers }) }
const enter = (mods = 0) => key('Enter', 'Enter', 13, mods, mods ? undefined : '\r')
const state = () => ev(`
  const T = el => (el?.innerText ?? '').replace(/\\s+/g, ' ').trim()
  const users = [...document.querySelectorAll('[data-query]')].filter(u => !u.closest('[data-chat-pane]'))
  const strip = document.querySelector('[aria-label="Waiting messages"]')
  return {
    busy: !!document.querySelector('[aria-label="Stop the running turn"]'),
    users: users.map(u => (u.querySelector('.whitespace-pre-wrap')?.innerText ?? '').replace('Reply with exactly the word: ', '').slice(0, 28)),
    tail: T(users[0]?.parentElement).slice(-110),
    head: T(strip?.querySelector('button')), note: T(strip?.querySelector('div.flex.items-center.gap-2')),
    queue: [...document.querySelectorAll('[data-queued]')].map(q => T(q).replace('Reply with exactly the word: ', '').slice(0, 30) + ' {' + [...q.querySelectorAll('button')].map(b => b.getAttribute('aria-label')).join(',') + '}'),
    alerts: [...(strip?.querySelectorAll('[role=alert]') ?? [])].map(T),
    stored: localStorage.getItem('hermes-workstation:v1:held'),
    session: document.querySelector('aside[aria-label=Sessions] [data-session][aria-current=true]')?.dataset.session ?? null
  }`)
const until = async (label, test, ms = 120000) => { const t0 = Date.now(); let s; while (Date.now() - t0 < ms) { s = await state(); if (test(s)) { log(`${label} ok after ${Math.round((Date.now() - t0) / 1000)}s`, s); return s } await sleep(500) } log(`${label} TIMEOUT`, s); return s }
const word = w => `Reply with exactly the word: ${w}`
const long = n => `Run the terminal command: sleep ${n}   Then reply with exactly the word: slept`
const queue = async w => { await type(word(w)); await sleep(250); await enter(2); await sleep(1300) }
const click = sel => ev(`const b = ${sel}; if (!b) return 'no button'; if (b.disabled) return 'disabled: ' + b.title; b.click(); return 'clicked'`)
const inRow = (text, label) => `[...document.querySelectorAll('[data-queued]')].find(q => q.innerText.includes('${text}'))?.querySelector('[aria-label="${label}"]')`
let session = null
try {
  await ev(`[...document.querySelectorAll('aside[aria-label=Sessions] button')].find(b => b.innerText.trim().startsWith('New session'))?.click()`); await sleep(800)
  await type(word('one')); await sleep(300); await enter()
  await until('turn 1', s => !s.busy && s.users.length === 1 && /one Took/.test(s.tail))
  session = (await state()).session

  // ---- 1. Stop holds both waiting messages
  await type(long(40)); await sleep(300); await enter()
  await until('long turn', s => s.busy && s.users.length === 2, 40000); await sleep(5000)
  await queue('plum'); await queue('fig')
  log('two waiting', await state())
  log('stop', await click(`document.querySelector('[aria-label="Stop the running turn"]')`))
  await sleep(1500); log('+1.5s', await state())
  await sleep(8000); const heldState = await state(); log('+9.5s: nothing ran', heldState)
  // ---- 2. a held message survives a change of conversation
  await ev(`[...document.querySelectorAll('aside[aria-label=Sessions] button')].find(b => b.innerText.trim().startsWith('New session'))?.click()`); await sleep(1200)
  log('in a new conversation', (await state()).queue)
  await ev(`document.querySelector('aside[aria-label=Sessions] [data-session="${session}"]')?.click()`); await sleep(3500)
  log('back', await state())
  // ---- 3. edit one, then Resume
  log('edit', await click(inRow('fig', 'Edit waiting message'))); await sleep(400)
  await ev(`const i = document.querySelector('[aria-label="Edit the waiting message"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '${word('kiwi')}'); i.dispatchEvent(new Event('input', { bubbles: true })); i.focus()`); await sleep(200); await enter(); await sleep(600)
  log('after edit', (await state()).queue)
  log('resume', await click(`[...document.querySelectorAll('[aria-label="Waiting messages"] button')].find(b => b.innerText.trim() === 'Resume')`))
  await sleep(1500); log('+1.5s after Resume', await state())
  await until('both ran', s => !s.busy && s.queue.length === 0 && /kiwi Took/.test(s.tail), 90000)

  // ---- 4. Send next on the first in line
  await type(long(40)); await sleep(300); await enter()
  await until('long turn 2', s => s.busy, 40000); await sleep(5000)
  await queue('pear'); await queue('lime')
  log('send next (first)', await click(inRow('pear', 'Send next')))
  await sleep(2500); log('+2.5s', await state())
  await until('pear then lime ran', s => !s.busy && s.queue.length === 0 && /lime Took/.test(s.tail), 90000)

  // ---- 5. Send next on a later one
  await type(long(40)); await sleep(300); await enter()
  await until('long turn 3', s => s.busy, 40000); await sleep(5000)
  await queue('mango'); await queue('grape')
  log('send next (later)', await click(inRow('grape', 'Send next')))
  await sleep(3000); log('+3s', await state())
  await until('all ran', s => !s.busy && s.queue.length === 0, 120000)
  log('end', await state())
} catch (error) { log('PROBE ERROR', String(error?.stack ?? error)) }
log('session', session ?? 'none')
log('exceptions', errors)
process.exit(0)
