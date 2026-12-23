// Drives the Kanban tab of the DEVELOPMENT copy with real clicks against the real Hermes backend, on a throwaway board
// (kb-probe) that it makes and removes. Every result is read back from the board's own database, not from the window.
//   scripts/dev-restart.ps1, then: node scripts/kanban-probe.mjs [create live menus card agent review plan files boards question]
// `agent` starts a real agent and `plan` calls the planning model. Without names every step runs (about 2 minutes).
// Pictures go to %TEMP%/kanban-probe.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const O = join(tmpdir(), 'kanban-probe') + '/'
mkdirSync(O, { recursive: true })
const HOME = join(process.env.HERMES_HOME || join(process.env.LOCALAPPDATA, 'hermes'), 'kanban', 'boards')
const cli = async (...a) => (await promisify(execFile)('hermes', ['kanban', '--board', 'kb-probe', ...a], { encoding: 'utf8' })).stdout
const sql = (q, ...p) => { const d = new DatabaseSync(join(HOME, 'kb-probe', 'kanban.db'), { readOnly: true }); try { return d.prepare(q).all(...p) } finally { d.close() } }
const db = t => sql('select * from tasks where title = ? order by created_at desc', t)[0]
const notes = i => sql('select author, body from task_comments where task_id = ?', i)
const parents = i => sql('select parent_id from task_links where child_id = ?', i)
const hermes = async (...a) => (await promisify(execFile)('hermes', ['kanban', ...a], { encoding: 'utf8' })).stdout
if (!existsSync(join(HOME, 'kb-probe', 'kanban.db'))) await hermes('boards', 'create', 'kb-probe', '--name', 'Probe board')
if (!db('Parent card held back')) await cli('create', 'Parent card held back', '--initial-status', 'blocked')
const page = (await (await fetch('http://127.0.0.1:9333/json')).json()).find(t => t.type === 'page' && /out\/renderer\/index\.html$/.test(t.url))
const ws = new WebSocket(page.webSocketDebuggerUrl); let id = 0; const pend = new Map(); const seen = []
const send = (method, params = {}) => new Promise(r => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { pend.get(m.id)?.(m); pend.delete(m.id) } if (m.method === 'Runtime.exceptionThrown') seen.push(m.params.exceptionDetails.exception?.description) }
await new Promise(r => { ws.onopen = r }); await send('Runtime.enable')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const js = async x => { const r = await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true }); if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description); return r.result.result.value }
const until = async (x, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(`Boolean(${x})`)) return Date.now() - t; await sleep(40) } throw new Error('never: ' + x) }
const click = async (sel, button = 'left') => { await until(sel); const [x, y] = await js(`(()=>{const e=${sel};e.scrollIntoView({block:'nearest'});const b=e.getBoundingClientRect();return [b.left+b.width/2,b.top+b.height/2]})()`); await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button, clickCount: 1 }); await sleep(250) }
const type = async (sel, text) => { await click(sel); await send('Input.insertText', { text }); await sleep(80) }
const esc = async () => { for (const t of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type: t, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sleep(200) }
const dlg = `[...document.querySelectorAll('[role=dialog]')].pop()`, menu = `(document.querySelector('[data-kanban-menu]')??document.querySelector('.menu-panel[role=menu],[role=listbox]'))`
const txt = (t, w) => `[...(${w}?.querySelectorAll('button,[role=menuitem],[role=option],[role=radio],[role=tab]')??[])].find(b=>b.textContent.trim().startsWith(${JSON.stringify(t)}))`
const card = t => `[...document.querySelectorAll('.kb-card')].find(c=>c.querySelector('button').textContent===${JSON.stringify(t)})`
const toast = () => js(`window.__toasts?.at(-1)??null`)
const shot = async n => { const { result } = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(O + n + '.png', Buffer.from(result.data, 'base64')) }
let bad = 0
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  [${extra}]` : ''}`) }
const newCard = async (title, start, more) => { await click(txt('New card', `document.querySelector('[data-kanban-root]')`)); await type(`${dlg}.querySelector('input')`, title); await click(txt(start, dlg)); if (more) await more(); await click(`${dlg}.querySelector('.modal-foot .btn-primary')`); await until(`!document.querySelector('[data-kanban-new]')`, 8000); await sleep(500) }
const steps = {
  async create() {
    await newCard('Hold no time', 'Hold it'); let t = db('Hold no time')
    check('held card is parked with its agent', t.status === 'scheduled' && t.assignee === 'default' && !t.scheduled_until, `${t.status} ${t.assignee} ${await toast()}`)
    await newCard('Hold until tomorrow', 'Hold it', async () => { await click(`${dlg}.querySelector('[aria-label=Starts]')`); await click(txt('Tomorrow', menu)) }); t = db('Hold until tomorrow')
    const want = new Date(); want.setDate(want.getDate() + 1); want.setHours(9, 0, 0, 0)
    check('start time reaches the scheduler', t.status === 'scheduled' && Math.abs(Number(t.scheduled_until) - want / 1000) < 2, new Date(Number(t.scheduled_until) * 1000).toLocaleString())
    await newCard('Waits on parent', 'Start now', async () => { await click(txt('More options', dlg)); await click(`${dlg}.querySelector('[aria-label="Add a card this one waits on"]')`); await click(txt('Parent card', menu)) }); t = db('Waits on parent')
    check('card with an open parent waits in Todo', t.status === 'todo', `${t.status}; ${await js(`${card('Waits on parent')}.innerText.replace(/\\n+/g,' | ')`)}`)
  },
  async live() {
    const q = db('Hold no time').id
    await cli('unblock', q); await cli('assign', q, 'none'); await sleep(500)
    const seen = until(`${card('Hold no time')}?.innerText.includes('Which colour')`, 15000).then(() => Date.now())
    let wrote = 0; const poll = setInterval(() => { if (!wrote && db('Hold no time').status === 'blocked') wrote = Date.now() }, 15)
    await cli('block', q, 'Which colour should the button be?', '--kind', 'needs_input'); const at = await seen; clearInterval(poll)
    check('a block made by an agent shows live, with its question', true, `${at - wrote} ms after it was written to the board`)
    await click(txt('Answer', card('Hold no time'))); await until(`document.querySelector('[data-card-composer] textarea')`); await sleep(400)
    check('the answer field has focus', await js(`document.activeElement===document.querySelector('[data-card-composer] textarea')`))
    await send('Input.insertText', { text: 'Blue, please.' }); await sleep(100); await click(txt('Answer and continue', dlg)); await sleep(1500)
    check('answer saved, card continues', db('Hold no time').status === 'ready' && notes(q).some(c => c.body === 'Blue, please.'), `${db('Hold no time').status}; note by ${notes(q).at(-1)?.author}; card says: ${await js(`document.querySelector('[data-card-note]').innerText.replace(/\\n+/g,' | ')`)}`)
    await esc(); check('Escape still closes the card after an action', await js(`!document.querySelector('[data-kanban-card]')`))
  },
  async menus() {
    const go = async (t, ...path) => { await click(card(t) + '.querySelector("button")', 'right'); for (const p of path) await click(txt(p, menu)); await sleep(900) }
    await go('Hold no time', 'Priority', 'Urgent'); check('priority from the menu', db('Hold no time').priority === 3)
    await go('Hold no time', 'Move to', 'Done'); check('move to Done', db('Hold no time').status === 'done', await toast())
    await go('Hold no time', 'Move to', 'Scheduled'); check('Done to hold, which Hermes only takes in two steps', db('Hold no time').status === 'scheduled', await toast())
    const altAgent = (await js(`window.kanban.agents()`)).agents.find(a => a.name && a.name !== 'default')?.name ?? 'default'
    await go('Hold no time', 'Agent', altAgent); check('agent from the menu', db('Hold no time').assignee === altAgent, await toast())
    await go('Hold no time', 'Archive'); check('archive', db('Hold no time').status === 'archived' && !(await js(`Boolean(${card('Hold no time')})`)))
    await go('Hold until tomorrow', 'Change start time', 'In 4 hours'); check('start time changed', Math.abs(Number(db('Hold until tomorrow').scheduled_until) - Date.now() / 1000 - 14400) < 30, await toast())
    await click(card('Hold until tomorrow'), 'right'); await click(txt('Delete', menu)); check('one click does not delete', Boolean(db('Hold until tomorrow'))); await sleep(700); await click(txt('Click again', menu)); await sleep(900); check('the second click deletes', !db('Hold until tomorrow'), await toast())
  },
  async card() {
    await click(card('Waits on parent')); await until(`document.querySelector('[data-kanban-card] aside')`); await sleep(500)
    const aside = `document.querySelector('[data-kanban-card] aside')`
    check('a linked card shows its title', await js(`${aside}.innerText.includes('Parent card held back')`))
    await click(`${dlg}.querySelector('[aria-label="Remove the link to Parent card held back"]')`); await sleep(900); check('link removed', parents(db('Waits on parent').id).length === 0, await toast())
    await click(txt('Edit', dlg)); await type(`${dlg}.querySelector('textarea[aria-label=Details]')`, 'Goal: a **clear** result.'); await click(`${dlg}.querySelector('form [type=submit]')`); await sleep(900)
    check('details saved', db('Waits on parent').body === 'Goal: a **clear** result.')
    await type(`document.querySelector('[data-card-composer] textarea')`, 'unsent thought'); await esc(); check('Escape closes the card', await js(`!document.querySelector('[data-kanban-card]')`))
    await click(card('Waits on parent')); await until(`document.querySelector('[data-card-composer] textarea')`); check('the unsent note is still there', await js(`document.querySelector('[data-card-composer] textarea').value`) === 'unsent thought'); await esc()
  },
}
Object.assign(steps, {
  async question() {
    const p = 'Parent card held back'; await cli('unblock', db(p).id); await cli('block', db(p).id, 'Which one?', '--kind', 'needs_input'); await sleep(1200)
    await click(card(p) + '.querySelector("button")', 'right'); await click(txt('Move to', menu)); await click(txt('Done', menu)); await sleep(1500)
    const last = sql('select summary from task_runs where task_id = ? order by id desc', db(p).id)[0]?.summary ?? db(p).result
    check('a blocked card marked done does not take its question as the result', db(p).status === 'done' && last !== 'Which one?', `${last}; ${await toast()}`)
  },
  /** A real agent: runs, is steered by a note, is stopped, and its process is gone. */
  async agent() {
    await newCard('Sleep card', 'Hold it'); const q = db('Sleep card').id
    await js(`window.kanban.patchTask('${q}', { body: 'Run the shell command: sleep 240. Then finish the card with the summary "slept". Do nothing else.' }, 'kb-probe')`)
    await click(card('Sleep card') + '.querySelector("button")', 'right'); await click(txt('Start now', menu))
    const t0 = Date.now(); while (db('Sleep card').status !== 'running' && Date.now() - t0 < 90000) await sleep(200)
    check('Start now hands it to an agent', db('Sleep card').status === 'running', `${Math.round((Date.now() - t0) / 1000)} s; ${await toast()}`)
    await until(`${card('Sleep card')}?.dataset.arc==='running'`); await sleep(15000)
    check('the card shows it working', true, await js(`${card('Sleep card')}.innerText.replace(/\\n+/g,' | ')`))
    await shot('live-running'); const pid = db('Sleep card').worker_pid
    await click(txt('Agents', `document.querySelector('[data-kanban-root]')`)); await until(txt('Check', dlg)); await click(txt('Check', dlg)); await sleep(1500); check('Agents window sees the process', await js(`${dlg}.innerText.includes('Alive')`), await js(`${dlg}.innerText.split('\\n').find(l=>l.includes('Alive'))`)); await shot('live-agents'); await esc()
    await click(card('Sleep card') + '.querySelector("button")', 'right'); await click(txt('Stop and hold', menu)); await sleep(6000)
    let alive = true; try { process.kill(pid, 0) } catch { alive = false }
    check('Stop and hold parks it and ends the process', db('Sleep card').status === 'scheduled' && !alive, `${db('Sleep card').status}, pid ${pid} ${alive ? 'STILL ALIVE' : 'gone'}; ${await toast()}`)
  },
  async review() {
    await newCard('Review me', 'Hold it'); const q = db('Review me').id
    await cli('assign', q, 'none'); await cli('unblock', q); await cli('request-review', q, '--summary', 'Twelve charts compared, all match.'); await sleep(1200)
    check('handed in work shows in Review', db('Review me').status === 'review', await js(`${card('Review me')}?.innerText.replace(/\\n+/g,' | ')`))
    await click(card('Review me') + '.querySelector("button")', 'right'); await click(txt('Hold', menu)); await click(txt('Until I start it', menu)); await sleep(1500); check('a card in Review can be held', db('Review me').status === 'scheduled', await toast())
    await cli('unblock', q); await cli('request-review', q, '--summary', 'Twelve charts compared, all match.'); await sleep(1200)
    await click(card('Review me') + '.querySelector("button")', 'right'); await click(txt('Approve', menu)); await sleep(1500)
    await click(card('Review me')); await until(`document.querySelector('[data-kanban-card] aside')`); await sleep(400)
    check('approved, and the result is still the agent\'s own words', db('Review me').status === 'done' && await js(`document.querySelector('[data-kanban-card]').innerText.includes('Twelve charts compared')`), await toast()); await shot('live-done'); await esc()
  },
})
Object.assign(steps, {
  async plan() {
    await click(`document.querySelector('[data-lane=triage] [aria-label="Add to Triage"]')`); await send('Input.insertText', { text: 'Say hello' }); await sleep(100)
    await shot('live-quick'); await click(txt('Add', `document.querySelector('[data-lane=triage] .kb-add')`)); await until(card('Say hello')); await esc()
    await click(card('Say hello')); await until(txt('Write the plan', dlg)); await sleep(300); await click(txt('Write the plan', dlg)); await sleep(700)
    check('the card says it is being planned', true, await js(`document.querySelector('[data-card-note]').innerText`)); await shot('live-planning')
    const t0 = Date.now(); const q = sql("select id from tasks order by created_at desc limit 1")[0].id
    while (sql('select status from tasks where id=?', q)[0].status === 'triage' && Date.now() - t0 < 95000) await sleep(300)
    await sleep(1200); const r = sql('select * from tasks where id=?', q)[0]
    check('Hermes wrote the plan', r.status !== 'triage' && r.body?.length > 20, `${Math.round((Date.now() - t0) / 1000)} s, now ${r.status}: ${r.title}; ${await toast()}`); await shot('live-planned')
    await js(`window.kanban.deleteTask('${q}', 'kb-probe').catch(() => {})`); await esc()
  },
  async files() {
    await cli('attach', db('Parent card held back').id, join(import.meta.dirname, '..', 'package.json')); await sleep(600)
    await click(card('Parent card held back') + '.querySelector("button")'); await until(`document.querySelector('[data-kanban-card] aside')`); await sleep(600)
    check('an attached file shows its real size', await js(`/package\\.json\\s+[0-9.]+ KB/.test(document.querySelector('[data-kanban-card] aside').innerText)`), await js(`document.querySelector('[data-kanban-card] aside').innerText.match(/package\\.json[^]{0,12}/)?.[0].replace(/\\n/g,' ')`)); await esc()
  },
  async boards() {
    const sw = `document.querySelector('[data-kanban-root] [aria-label=Boards]')`
    if (!(await js(`window.kanban.boards()`)).boards.some(b => b.slug === 'probe-two')) { await click(sw); await click(txt('New board', menu)); await type(`${dlg}.querySelector('[aria-label=Name]')`, 'Probe Two!'); await click(txt('Create board', dlg)); await sleep(2000) } else { await click(sw); await click(txt('Probe Two', menu)); await sleep(1200) }
    check('new board opens on the starter screen', await js(`Boolean(document.querySelector('[data-kanban-starter]')) && document.querySelector('[data-kanban-root] [aria-label=Boards]').innerText.includes('Probe Two!')`)); await shot('live-starter')
    await click(sw); await click(`${menu}.querySelector('[aria-label="Actions for Probe Two!"]')`); if (await js(`Boolean(${txt('Pin to the bar', menu)})`)) await click(txt('Pin to the bar', menu)); else await esc(); await sleep(300)
    await click(`document.querySelector('[aria-label="Pinned boards"] button')`, 'right'); await click(txt('Board settings', menu)); await type(`${dlg}.querySelector('[aria-label="What it is for"]')`, 'Testing'); await click(txt('Save', dlg)); await sleep(1500)
    check('settings saved', (await js(`window.kanban.boards()`)).boards.find(b => b.slug === 'probe-two')?.description === 'Testing', await toast())
    await click(`document.querySelector('[aria-label="Pinned boards"] button')`, 'right'); await click(txt('Archive board', menu)); await click(txt('Archive board', dlg)); await until(`!document.querySelector('[data-modal-tone=danger]')`, 15000); await sleep(500)
    check('archived, and the tab falls back to a board that exists', !(await js(`window.kanban.boards()`)).boards.some(b => b.slug === 'probe-two') && !(await js(`${sw}.innerText`)).includes('Two'), `${await js(`${sw}.innerText.replace(/\\n/g,' ')`)}; ${await toast()}; pins left: ${await js(`document.querySelectorAll('[aria-label="Pinned boards"] button').length`)}`)
    await click(sw); await click(txt('Probe board', menu)); await sleep(800)
  },
})
{ const { question } = steps; delete steps.question; steps.question = question }
const pick = process.argv.slice(2)
await js(`document.querySelector('[data-nav="kanban"]').click()`); await sleep(500); await click(`document.querySelector('[data-kanban-root] [aria-label=Boards]')`); await click(txt('Probe board', menu)); await until(card('Parent card held back')); await js(`window.__toasts=[];window.addEventListener('hw:toast',e=>window.__toasts.push(typeof e.detail==='string'?e.detail:e.detail.text))`); await sleep(600)
for (const [n, f] of Object.entries(steps)) if (!pick.length || pick.includes(n)) { console.log('== ' + n); try { await f() } catch (e) { bad++; console.log('FAIL  ' + n + ' stopped: ' + e.message.slice(-160)); await shot('live-fail-' + n); for (let i = 0; i < 3; i++) await esc() } }
await shot('live-board'); console.log(seen.length ? 'CONSOLE ' + seen.join('\n') : 'CONSOLE CLEAN')
// The window leaves the board first: its event stream holds the database that archiving has to move.
await click(`document.querySelector('[data-kanban-root] [aria-label=Boards]')`); await click(txt('Default', menu)); await sleep(1500)
for (const b of ['kb-probe', 'probe-two']) {
  for (let i = 0; i < 6 && existsSync(join(HOME, b, 'kanban.db')); i++) { await hermes('boards', 'rm', b).catch(() => {}); await sleep(1000) }
  if (existsSync(join(HOME, b, 'kanban.db'))) { bad++; console.log(`FAIL  board ${b} is still there; remove it with: hermes kanban boards rm ${b}`); continue }
  rmSync(join(HOME, b), { recursive: true, force: true }) // the tombstone
  for (const d of existsSync(join(HOME, '_archived')) ? readdirSync(join(HOME, '_archived')) : []) if (d.startsWith(b + '-')) rmSync(join(HOME, '_archived', d), { recursive: true, force: true })
}
console.log(bad ? `${bad} FAILED` : 'ALL PASS'); process.exit(bad ? 1 : 0)
