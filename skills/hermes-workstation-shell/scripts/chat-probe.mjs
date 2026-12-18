// CONSENT: this probe sends real turns to the user's Hermes backend (model calls, cost, and capture by any memory provider
// such as Honcho). Run it only with the user's consent and only against the development copy (scripts/dev-restart.ps1),
// never the packaged app. Delete the sessions it prints afterwards: hermes sessions delete --yes <id>
//
// A real probe conversation in the development copy: every new chat feature against the live gateway, as a user would.
// Writes chat-probe.log to PROBE_OUT (default: the system temp folder), since a real turn cannot be repeated for free.
// Usage: node chat-probe.mjs
import { appendFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const LOG = join(process.env.PROBE_OUT || tmpdir(), 'chat-probe.log')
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
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id) } else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description?.slice(0, 300)) }
await new Promise(r => { ws.onopen = r })
await send('Runtime.enable')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const ev = async expr => { const out = await send('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true }); if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text); return out.result.value }
const FIELD = `[...document.querySelectorAll('textarea')].find(t => /Message Hermes|Adjust or continue/.test(t.placeholder))`
const type = async text => { await ev(`${FIELD}.focus()`); await send('Input.insertText', { text }) }
const key = async (k, code, vk, modifiers = 0, text) => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers, ...(text ? { text } : {}) }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers }) }
// Ctrl+Enter (mods 2) always queues while a reply runs; plain Enter follows Hermes's busy input policy (src/renderer/chat/busySend.ts).
const enter = (mods = 0) => key('Enter', 'Enter', 13, mods, mods ? undefined : '\r')
const clearField = () => ev(`const f = ${FIELD}; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(f, ''); f.dispatchEvent(new Event('input', { bubbles: true }))`)
const state = () => ev(`
  const users = [...document.querySelectorAll('[data-query]')]
  const flow = users[0]?.parentElement
  const field = ${FIELD}
  return {
    busy: !!document.querySelector('[aria-label="Stop the running turn"]'),
    users: users.map(u => u.querySelector('.whitespace-pre-wrap')?.innerText.slice(0, 60) ?? '(editing)'),
    actions: users.map(u => [...u.querySelectorAll('button')].map(b => b.getAttribute('aria-label') || b.innerText).join(',')),
    stamps: users.map(u => u.querySelector('.num')?.innerText ?? ''),
    tail: (flow?.innerText ?? '').replace(/\\s+/g, ' ').slice(-260),
    took: ((flow?.innerText ?? '').match(/Took [0-9:s]+/g) ?? []).join(' | '),
    queue: [...document.querySelectorAll('[data-queued]')].map(q => q.innerText.replace(/\\s+/g, ' ').slice(0, 70) + ' {' + [...q.querySelectorAll('button')].map(b => b.getAttribute('aria-label')).join(',') + '}'),
    queueHead: document.querySelector('[aria-label="Waiting messages"] button')?.innerText ?? '',
    field: field?.value ?? null,
    alerts: [...document.querySelectorAll('section[aria-label=Context] [role=alert], section[aria-label=Context] [role=status]')].map(a => a.innerText.slice(0, 160)).filter(Boolean),
    session: document.querySelector('aside[aria-label=Sessions] [data-session][aria-current=true]')?.dataset.session ?? null,
    tabs: [...document.querySelectorAll('[data-session-tab]')].length,
    order: [...(flow?.children ?? [])].map(c => (c.matches('[data-query]') ? 'U:' : 'A:') + c.innerText.replace(/\\s+/g, ' ').slice(0, 22)).slice(-14)
  }`)
const until = async (label, test, ms = 120000) => { const t0 = Date.now(); let s; while (Date.now() - t0 < ms) { s = await state(); if (test(s)) { log(label + ' ok after ' + Math.round((Date.now() - t0) / 1000) + 's', ''); return s } await sleep(700) } log(label + ' TIMED OUT', s); return s }
const idle = label => until(label, s => !s.busy && s.queue.length === 0)
const clickIn = (index, match) => ev(`const u = [...document.querySelectorAll('[data-query]')][${index}]; const b = [...u.querySelectorAll('button')].find(b => ${match}); if (!b) return 'no button'; if (b.disabled) return 'disabled: ' + b.title; b.click(); return 'clicked'`)
const twoClick = async (index, first, armed) => { const a = await clickIn(index, `b.getAttribute('aria-label') === '${first}'`); await sleep(900); const b = await clickIn(index, `b.innerText.trim() === '${armed}'`); return `${a} / ${b}` }

try {
  // ---- A. a new conversation and its first turn
  await ev(`[...document.querySelectorAll('aside[aria-label=Sessions] button')].find(b => b.innerText.trim().startsWith('New session'))?.click()`); await sleep(800)
  await type('Reply with exactly the word: one'); await sleep(300); await enter()
  await until('turn 1 started', s => s.busy || s.users.length === 1, 30000)
  let s = await idle('turn 1')
  await sleep(1500); s = await state()
  log('A after turn 1', { users: s.users, actions: s.actions, stamps: s.stamps, took: s.took, tail: s.tail.slice(-80), session: s.session, tabs: s.tabs })
  const SESSION = s.session

  // ---- B. the toolbar really appears on hover (real pointer), and is inert before it
  const box = await ev(`const u = document.querySelector('[data-query]'); const t = u.querySelector('.glass-menu'); const r = u.querySelector('.whitespace-pre-wrap').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), before: getComputedStyle(t).opacity + '/' + getComputedStyle(t).pointerEvents }`)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y }); await sleep(500)
  log('B toolbar', { before: box.before, hovered: await ev(`const t = document.querySelector('[data-query] .glass-menu'); return getComputedStyle(t).opacity + '/' + getComputedStyle(t).pointerEvents`) })

  // ---- C. retry the first message
  log('C retry clicks', await twoClick(0, 'Retry from here', 'Ask again from here?'))
  await until('retry started', s => s.busy, 20000); s = await idle('retry'); await sleep(1200); s = await state()
  log('C after retry', { users: s.users, took: s.took, tail: s.tail.slice(-80), alerts: s.alerts })

  // ---- D. a long turn: queue two, edit one, remove one, steer
  await type('Use your terminal tool to run exactly this command: sleep 25   Then reply with the single word done.'); await sleep(300); await enter()
  await until('long turn busy', s => s.busy && s.users.length >= 2, 30000); await sleep(3000)
  await type('Reply with exactly the word: alpha'); await sleep(200); await enter(2); await sleep(1500)
  await type('Reply with exactly the word: beta'); await sleep(200); await enter(2); await sleep(2500)
  s = await state(); log('D queued two', { queueHead: s.queueHead, queue: s.queue, heldRowsInTranscript: s.users.filter(u => /alpha|beta/.test(u)).length, field: s.field })
  // edit the second
  log('D edit click', await ev(`const q = [...document.querySelectorAll('[data-queued]')].find(q => /beta/.test(q.innerText)); const b = q?.querySelector('[aria-label="Edit waiting message"]'); if (!b) return 'no edit button'; b.click(); return 'clicked'`))
  await sleep(400)
  await ev(`const i = document.querySelector('[aria-label="Edit the waiting message"]'); if (i) { i.focus(); i.select() }`)
  await send('Input.insertText', { text: 'Reply with exactly the word: gamma' }); await sleep(200); await enter(); await sleep(2500)
  s = await state(); log('D after edit', { queue: s.queue, alerts: s.alerts })
  // remove the first (two clicks with a pause)
  const rm = async () => ev(`const q = [...document.querySelectorAll('[data-queued]')].find(q => /alpha/.test(q.innerText)); const b = q && [...q.querySelectorAll('button')].pop(); if (!b) return 'no row'; b.click(); return b.getAttribute('aria-label')`)
  log('D remove', [await rm(), (await sleep(900), await rm())]); await sleep(2500)
  s = await state(); log('D after remove', { queue: s.queue, alerts: s.alerts })
  // steer new text into the running turn
  await type('When you give your final reply, add the word pineapple after it.'); await sleep(300)
  log('D steer button', await ev(`const b = document.querySelector('[aria-label="Steer the running reply"]'); if (!b) return 'no steer button'; if (b.disabled) return 'disabled: ' + b.title; b.click(); return 'clicked'`))
  await sleep(2500); s = await state(); log('D after steer', { field: s.field, busy: s.busy, notice: await ev(`return [...document.querySelectorAll('section[aria-label=Context] p, section[aria-label=Context] [role=status]')].map(p => p.innerText).filter(t => /steer|deliver|refus|running reply/i.test(t)).slice(-2)`) })
  s = await until('long turn and queue done', s => !s.busy && s.queue.length === 0 && s.users.some(u => /gamma/.test(u)), 180000)
  s = await idle('queued turn'); await sleep(1500); s = await state()
  log('D final', { order: s.order, users: s.users, took: s.took, tail: s.tail, hasPineapple: /pineapple/i.test(await ev(`return document.querySelector('[data-query]').parentElement.innerText`)) })

  // ---- E. edit the last message
  const last = s.users.length - 1
  log('E edit', await clickIn(last, `b.getAttribute('aria-label') === 'Edit message'`)); await sleep(400)
  await ev(`const t = document.querySelector('[aria-label="Edit this message"]'); t.focus(); t.select()`)
  await send('Input.insertText', { text: 'Reply with exactly the word: delta' }); await sleep(200); await enter()
  await until('edit started', s => s.busy, 20000); s = await idle('edit'); await sleep(1500); s = await state()
  log('E after edit', { order: s.order, users: s.users, tail: s.tail.slice(-80), alerts: s.alerts })

  // ---- F. rewind the last message
  log('F rewind clicks', await twoClick(s.users.length - 1, 'Rewind to here', 'Remove this and everything after?')); await sleep(3500)
  s = await state(); log('F after rewind', { users: s.users, field: s.field, alerts: s.alerts, tail: s.tail.slice(-80) })
  await clearField()

  // ---- G. @ references
  await type('@'); await sleep(900)
  const list = () => ev(`const l = document.querySelector('[aria-label="Files and folders"]'); return l ? [...l.querySelectorAll('[role=option], .menu-item, button, li')].map(o => o.innerText.replace(/\\s+/g, ' ').slice(0, 50)).slice(0, 8) : 'no list'`)
  log('G bare @', await list())
  await type('Doc'); await sleep(400); log('G @Doc after 0.4s', await list()); for (let i = 0; i < 40; i++) { await sleep(500); const l = await list(); if (Array.isArray(l) && l.length) { log('G @Doc answered after ~' + (0.4 + (i + 1) * 0.5) + 's', l); break } if (i === 39) log('G @Doc', 'no answer in 20s') }
  await enter(); await sleep(900); s = await state(); log('G taken', { field: s.field, listAfter: await list() })
  await key('Escape', 'Escape', 27); await sleep(300); await clearField(); await sleep(300)

  // ---- H. compress
  await ev(`document.querySelector('[aria-label^="Context window"]')?.click()`); await sleep(1500)
  const press = () => ev(`const p = document.querySelector('[aria-label="Context breakdown"]'); const b = p && [...p.querySelectorAll('button')].find(b => /Compress/.test(b.innerText)); if (!b) return 'no button: ' + (p ? p.innerText.slice(0, 120) : 'no panel'); if (b.disabled) return 'disabled: ' + b.title; b.click(); return b.innerText`)
  log('H compress', [await press(), (await sleep(900), await press())])
  let panel = ''
  for (let i = 0; i < 150; i++) { await sleep(1000); panel = await ev(`const p = document.querySelector('[aria-label="Context breakdown"]'); return p ? p.innerText.replace(/\\s+/g, ' ') : ''`); if (!/Compressing/.test(panel)) break }
  log('H panel', panel.slice(0, 400))
  await key('Escape', 'Escape', 27); await sleep(500)
  s = await state(); log('H after compress', { users: s.users, session: s.session === SESSION ? 'same session' : s.session, alerts: s.alerts })
  log('SESSION', SESSION ?? 'none')
} catch (error) { log('PROBE ERROR', String(error?.stack ?? error).slice(0, 600)) }
log('page exceptions', errors)
ws.close()
