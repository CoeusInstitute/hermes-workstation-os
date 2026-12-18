// CONSENT: `say` sends real turns to the user's Hermes backend (model calls, cost, and capture by any memory provider such as
// Honcho). Use it only with the user's consent and only against the development copy (scripts/dev-restart.ps1), never the
// packaged app. Delete the sessions a probe made afterwards: hermes sessions delete --yes <id>
//
// Helpers for a probe conversation in the development copy (CDP 9333) when a second conversation can be open beside the
// right column. Everything is scoped: 'main' is the right column, 'pane' is the conversation in the canvas
// ([data-chat-pane]). Unscoped selectors match both, and pane tabs out of view stay mounted.
// Use: import beside your probe:
//   import { connect, word, long } from './probe-lib.mjs'
//   const p = await connect('<absolute path of the log file, outside the repo and outside the Hermes home>')
//   await p.newSession(); await p.say('main', word('alpha')); await p.until('turn', 'main', s => !s.busy && /alpha Took/.test(s.tail))
import { appendFileSync, writeFileSync } from 'node:fs'

export const word = w => `Reply with exactly the word: ${w}`
/** A turn that stays busy for about n seconds, to act on while it runs. */
export const long = n => `Run the terminal command: sleep ${n}   Then reply with exactly the word: slept`

export async function connect(logFile) {
  writeFileSync(logFile, '')
  const log = (label, value) => { const line = `${new Date().toISOString().slice(11, 19)} ${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`; appendFileSync(logFile, line + '\n'); console.log(line.slice(0, 500)) }
  const targets = await (await fetch('http://127.0.0.1:9333/json')).json()
  const page = targets.find(t => t.type === 'page' && /out\/renderer\/index\.html$/.test(t.url))
  if (!page) throw new Error('the app page is not open on 9333')
  // The packaged app loads its page from app.asar; the development copy from the checkout's out/ folder.
  if (/app\.asar/i.test(page.url)) throw new Error('port 9333 belongs to the packaged app, not the development copy: refusing to send turns')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  let id = 0; const pending = new Map(); const errors = []
  const send = (method, params = {}) => new Promise(r => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
  ws.onmessage = e => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id) }
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text)
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console.error: ' + m.params.args.map(a => a.value ?? a.description ?? '').join(' ').slice(0, 240))
  }
  await new Promise(r => { ws.onopen = r })
  await send('Runtime.enable')
  const sleep = ms => new Promise(r => setTimeout(r, ms))
  /** Runs the body of an async function in the page and returns its value. */
  const ev = async expr => { const out = await send('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true }); if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text); return out.result.value }
  await ev(`
    const T = el => (el?.innerText ?? '').replace(/\\s+/g, ' ').trim()
    const scoped = scope => { const root = document.querySelector('[data-chat-pane]'); return el => (scope === 'pane' ? Boolean(root?.contains(el)) : !el.closest('[data-chat-pane]')) }
    const field = scope => [...document.querySelectorAll('textarea')].filter(t => /Message Hermes|Adjust or continue/.test(t.placeholder)).filter(scoped(scope))[0]
    window.__p = { T, scoped, field, state: scope => {
      const inScope = scoped(scope)
      const users = [...document.querySelectorAll('[data-query]')].filter(inScope)
      const pane = document.querySelector('[data-chat-pane]')
      return {
        id: scope === 'pane' ? pane?.dataset.chatPane ?? null : document.querySelector('aside[aria-label=Sessions] [data-session][aria-current=true]')?.dataset.session ?? null,
        busy: [...document.querySelectorAll('[aria-label="Stop the running turn"]')].filter(inScope).length > 0,
        users: users.map(u => (u.querySelector('.whitespace-pre-wrap')?.innerText ?? '').slice(0, 60)),
        tail: T(users[0]?.parentElement).slice(-110),
        queue: [...document.querySelectorAll('[data-queued]')].filter(inScope).map(q => T(q).slice(0, 60) + ' {' + [...q.querySelectorAll('button')].map(b => b.getAttribute('aria-label')).join(',') + '}'),
        standing: [...document.querySelectorAll('[data-standing]')].filter(inScope).map(s => s.dataset.standing + ': ' + T(s).slice(0, 110)),
        field: field(scope)?.value ?? null,
        red: [...document.querySelectorAll('.text-rk')].filter(inScope).map(T).filter(Boolean).slice(-2)
      }
    } }
    return true`)
  const state = scope => ev(`return window.__p.state('${scope}')`)
  const key = async (k, code, vk, modifiers = 0, text) => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers, ...(text ? { text } : {}) }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers }) }
  /** Enter; `mods` 2 is Ctrl (always queues while a reply runs; plain Enter follows Hermes's busy input policy). */
  const enter = (mods = 0) => key('Enter', 'Enter', 13, mods, mods ? undefined : '\r')
  const say = async (scope, text, mods = 0) => { await ev(`window.__p.field('${scope}').focus()`); await send('Input.insertText', { text }); await sleep(250); await enter(mods) }
  /** Polls the scope's state until `test(state)` holds; the test may be async (a Promise is awaited, never read as true). */
  const until = async (label, scope, test, ms = 120000) => { const t0 = Date.now(); let s; while (Date.now() - t0 < ms) { s = await state(scope); if (await test(s)) { log(`${label} ok ${Math.round((Date.now() - t0) / 1000)}s`, s); return s } await sleep(500) } log(`${label} TIMEOUT`, s); return s }
  const newSession = async () => { await ev(`[...document.querySelectorAll('aside[aria-label=Sessions] button')].find(b => b.innerText.trim().startsWith('New session'))?.click()`); await sleep(900) }
  /** Opens a session row's context menu and clicks the entry with exactly this label (for example 'Open beside'). */
  const rowMenu = (sid, item) => ev(`
    const row = document.querySelector('aside[aria-label=Sessions] [data-session="${sid}"]'); if (!row) return 'no row'
    const r = row.getBoundingClientRect(); row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 12 }))
    await new Promise(r => setTimeout(r, 350))
    const items = [...document.querySelectorAll('[role=menu] [role=menuitem], .menu-panel [role=menuitem], .glass-menu [role=menuitem]')]
    const hit = items.find(i => i.innerText.trim() === ${JSON.stringify(item)}); if (!hit) return 'no item: ' + items.map(i => i.innerText.trim()).join('|')
    hit.click(); return 'clicked'`)
  /** Clicks the first control with this aria-label inside the scope; says so when it is missing or disabled. */
  const click = (scope, label) => ev(`const b = [...document.querySelectorAll('[aria-label="${label}"]')].filter(window.__p.scoped('${scope}'))[0]; if (!b) return 'no button'; if (b.disabled) return 'disabled: ' + b.title; b.click(); return 'clicked'`)
  /** A drag from one element onto another with one DataTransfer, as React's handlers see it. Returns what the dragged row
   *  carried (type -> data), so a custom mime type and a text/plain reference can both be checked. `where`: 'before' or 'after'. */
  const drag = (fromSel, toSel, where = 'after') => ev(`
    const a = document.querySelector(${JSON.stringify(fromSel)}), b = document.querySelector(${JSON.stringify(toSel)}); if (!a || !b) return 'missing element'
    const dt = new DataTransfer(); const box = b.getBoundingClientRect()
    const at = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: box.left + 20, clientY: ${where === 'before' ? 'box.top + 3' : 'box.bottom - 3'} }
    a.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }))
    const carried = Object.fromEntries([...dt.types].map(t => [t, dt.getData(t)]))
    b.dispatchEvent(new DragEvent('dragover', at)); await new Promise(r => setTimeout(r, 150))
    b.dispatchEvent(new DragEvent('drop', at)); a.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }))
    await new Promise(r => setTimeout(r, 600))
    return carried`)
  const shot = async file => { const out = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(file, Buffer.from(out.data, 'base64')); return file }
  return { log, send, sleep, ev, state, key, enter, say, until, newSession, rowMenu, click, drag, shot, errors }
}
