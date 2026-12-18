// CONSENT: this probe sends real turns to the user's Hermes backend (model calls, cost, and capture by any memory provider
// such as Honcho). Run it only with the user's consent and only against the development copy (scripts/dev-restart.ps1),
// never the packaged app. Delete the sessions it prints afterwards: hermes sessions delete --yes <id>
//
// What Hermes really sends around a queued message and its cancel: the events of one probe session, compactly.
// A second listener on window.gw.onEvent prints each event's type, payload keys and pending list. Usage: node gateway-events-probe.mjs
import { writeFileSync } from 'node:fs'
const targets = await (await fetch('http://127.0.0.1:9333/json')).json()
const page = targets.find(t => t.type === 'page' && /out\/renderer\/index\.html$/.test(t.url))
if (!page) { console.error('the app page is not open on 9333: start the development copy (scripts/dev-restart.ps1)'); process.exit(1) }
// The packaged app loads its page from app.asar; the development copy from the checkout's out/ folder.
if (/app\.asar/i.test(page.url)) { console.error('REFUSED: port 9333 belongs to the packaged app, not the development copy'); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0; const pending = new Map()
const send = (method, params = {}) => new Promise(r => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id) } }
await new Promise(r => { ws.onopen = r })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const ev = async expr => { const out = await send('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true }); if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text); return out.result.value }
const FIELD = `[...document.querySelectorAll('textarea')].find(t => /Message Hermes|Adjust or continue/.test(t.placeholder))`
const type = async text => { await ev(`${FIELD}.focus()`); await send('Input.insertText', { text }) }
// Ctrl+Enter (mods 2) always queues while a reply runs; plain Enter follows Hermes's busy input policy.
const enter = async (modifiers = 0) => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers, ...(modifiers ? {} : { text: '\r' }) }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers }) }
const busy = () => ev(`return !!document.querySelector('[aria-label="Stop the running turn"]')`)
await ev(`
  window.__ev = []
  window.__off?.()
  const t0 = Date.now()
  window.__off = window.gw.onEvent(e => {
    if (/delta|tool\\.|reasoning|thinking|usage|subagent|sessions\\.changed|cron|todo/.test(e.type)) return
    const p = e.payload ?? {}
    const pend = p.pending ?? p.pending_submissions
    window.__ev.push({ t: ((Date.now() - t0) / 1000).toFixed(1), type: e.type, sid: (e.session_id ?? '').slice(-6), keys: Object.keys(p).join(','),
      status: p.status, reason: p.reason ?? p.finish_reason, text: typeof p.text === 'string' ? p.text.slice(0, 30) : undefined, running: p.running ?? p.busy,
      receipt: p.persisted_turn ? Object.keys(p.persisted_turn).join(',') : undefined,
      pending: Array.isArray(pend) ? pend.map(r => ({ status: r.status, input: String(r.input_id ?? '').slice(0, 8), adm: String(r.admission_id ?? '').slice(0, 8), controls: r.controls, steering: r.steering, text: String(r.text ?? '').slice(0, 24), keys: Object.keys(r).join(',') })) : undefined })
  })`)
const dump = async label => { const rows = await ev(`const out = window.__ev; window.__ev = []; return out`); console.log(`--- ${label}`); for (const r of rows) console.log(JSON.stringify(r).slice(0, 560)); return rows }
await ev(`[...document.querySelectorAll('aside[aria-label=Sessions] button')].find(b => b.innerText.trim().startsWith('New session'))?.click()`); await sleep(800)
await type('Use your terminal tool to run exactly this command: sleep 18   Then reply with the single word done.'); await sleep(300); await enter()
for (let i = 0; i < 40 && !(await busy()); i++) await sleep(500)
await sleep(6000)
await dump('direct send, turn running')
await type('Reply with exactly the word: alpha'); await sleep(200); await enter(2); await sleep(3000)
await dump('queued alpha')
console.log('strip:', await ev(`return [...document.querySelectorAll('[data-queued]')].map(q => q.innerText.slice(0, 50) + ' {' + [...q.querySelectorAll('button')].map(b => b.getAttribute('aria-label')).join(',') + '}')`))
const rm = () => ev(`const q = document.querySelector('[data-queued]'); const b = q && [...q.querySelectorAll('button')].pop(); if (!b) return 'no row'; b.click(); return b.getAttribute('aria-label')`)
console.log('remove:', await rm(), (await sleep(900), await rm())); await sleep(3000)
await dump('after cancel')
console.log('busy after cancel:', await busy(), 'users:', await ev(`return [...document.querySelectorAll('[data-query]')].map(u => u.innerText.slice(0, 30))`))
for (let i = 0; i < 120 && (await busy()); i++) await sleep(500)
await sleep(20000)
await dump('to the end')
console.log('session:', await ev(`return document.querySelector('aside[aria-label=Sessions] [data-session][aria-current=true]')?.dataset.session`))
await ev(`window.__off?.()`)
ws.close()
