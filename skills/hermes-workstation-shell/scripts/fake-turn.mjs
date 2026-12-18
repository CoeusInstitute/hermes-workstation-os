// Plays one turn through its phases in the development copy with fake gateway events sent from main (no agent turn, no cost,
// nothing for Honcho), and after each step reads what the conversation column shows and saves a capture.
// Usage: node fake-turn.mjs <sessionId> <outDir>
//   <sessionId>: the data-session of a FINISHED conversation that is open in the development copy (click its row first).
//   <outDir>: an existing folder for f-<step>.png and fake-turn.log.json.
// Needs the development copy running with ports 9333 (window) and 9229 (main). Adjust the selectors in `snap` to the feature under test.
import { writeFileSync } from 'node:fs'
const [SESSION, OUT] = process.argv.slice(2)
if (!SESSION || !OUT) { console.error('usage: node fake-turn.mjs <sessionId> <outDir>'); process.exit(1) }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const connect = async (port, pick) => {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const ws = new WebSocket(pick(targets).webSocketDebuggerUrl)
  let id = 0; const pending = new Map()
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
  await new Promise(r => { ws.onopen = r })
  return (method, params = {}) => new Promise(resolve => { pending.set(++id, resolve); ws.send(JSON.stringify({ id, method, params })) })
}
const main = await connect(9229, t => t[0])
// The Workstation window's page: its address ends in index.html (a browser window of its own ends in ?popout=<slot>).
const pick = t => t.find(x => x.type === 'page' && /out\/renderer\/index\.html$/.test(x.url))
// Fake events are for the development copy only: the packaged app loads its page from app.asar.
const appPage = pick(await (await fetch('http://127.0.0.1:9333/json')).json())
if (!appPage || /app\.asar/i.test(appPage.url)) { console.error('REFUSED: the development copy is not the page on 9333'); process.exit(1) }
const page = await connect(9333, pick)
const emit = async ev => {
  const r = await main('Runtime.evaluate', { expression: `(() => { const { BrowserWindow } = process.mainModule.require('electron'); BrowserWindow.getAllWindows().forEach(w => w.webContents.send('gw:event', ${JSON.stringify({ session_id: SESSION, ...ev })})); return 1 })()`, returnByValue: true })
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails))
}
const evalPage = async expr => { const r = await page('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description); return r.result.result.value }
const log = []
// What the column shows now: the strip that names the step in progress, every line marked as that step, the newest tree line.
const snap = async name => {
  await sleep(450)
  const state = await evalPage(`(() => { const s = document.querySelector('[data-now]'); const now = [...document.querySelectorAll('[data-step=now]')].map(n => n.innerText.replace(/\\s+/g,' ').slice(0,90)); const tree = [...document.querySelectorAll('[data-process]')].pop(); return { kind: s?.dataset.now ?? null, line: s ? s.querySelector('button')?.innerText.replace(/\\s+/g,' ') : null, h: s ? Math.round(s.getBoundingClientRect().height) : 0, body: s?.querySelector('[data-live-thought]')?.innerText.slice(0,160) ?? null, nowSteps: now, tree: tree ? tree.dataset.process + ': ' + tree.querySelector('button').innerText.replace(/\\s+/g,' ').slice(0,120) : null, root: document.getElementById('root').childElementCount } })()`)
  const shot = await page('Page.captureScreenshot', { format: 'png' }) // whole page: crop afterwards (device pixels at a fractional scale)
  writeFileSync(`${OUT}/f-${name}.png`, Buffer.from(shot.result.data, 'base64'))
  log.push({ name, ...state })
}
const think = async text => { for (const chunk of text.match(/[\s\S]{1,24}/g)) { await emit({ type: 'reasoning.delta', payload: { text: chunk } }); await sleep(15) } }

await emit({ type: 'message.start', payload: {} }); await snap('01-start')
await emit({ type: 'thinking.delta', payload: { text: '( ^_^) mulling...' } }); await snap('02-wait')
// A titled thought, with the second title still open for one step.
await think('**Centering elements visually**\n\nThe panel sits 24px off centre at 1440 wide because the side column takes its width from the grid, not from its content. I should measure the offset first, then decide where the fix belongs.\n\n**Checking the mobile layout'); await snap('03-thinking-open-title')
await think('**\n\nAt 390 wide the side column stacks under the headline, so the offset cannot come from the same rule.'); await snap('04-thinking')
await emit({ type: 'tool.generating', payload: {} }); await snap('05-preparing')
await emit({ type: 'tool.start', payload: { tool_id: 'f1', name: 'terminal', context: 'npx tsc --noEmit' } }); await snap('06-tool')
await emit({ type: 'tool.start', payload: { tool_id: 'f2', name: 'read_file', context: 'src/components/Panel.tsx' } }); await snap('07-two-tools')
await emit({ type: 'tool.complete', payload: { tool_id: 'f1' } })
await emit({ type: 'tool.complete', payload: { tool_id: 'f2' } }); await snap('08-after-tools')
// A thought with no title.
await think('The type check is clean. Next I compare the two screenshots.\n\nI will crop the panel at both widths and count the pixels left and right of the headline, since the eye is not reliable here.'); await snap('09-thinking-plain')
await emit({ type: 'tool.start', payload: { tool_id: 'f3', name: 'vision_analyze', context: 'Layout check 1440x900' } })
await emit({ type: 'tool.complete', payload: { tool_id: 'f3', is_error: true } })
await emit({ type: 'tool.start', payload: { tool_id: 'f4', name: 'patch', context: 'src/components/Panel.tsx' } }); await snap('10-tree-running')
// Open the tree: the running line must still be in view, not under the edge.
await evalPage(`(() => { const t = [...document.querySelectorAll('[data-process=folded]')].pop(); t?.querySelector('button').click(); return !!t })()`); await snap('11-tree-open')
await emit({ type: 'tool.complete', payload: { tool_id: 'f4' } })
await think('**Verifying the fix**\n\nBoth widths now centre within one pixel.'); await snap('12-tree-open-thinking')
await evalPage(`(() => { const t = [...document.querySelectorAll('[data-process=open]')].pop(); t?.querySelector('button').click(); return !!t })()`)
// No choices: the card has no buttons, which is the fake event and not a defect.
await emit({ type: 'approval.request', payload: { prompt_id: 'fp1', command: 'git push origin main', description: 'Push the commit to the remote' } }); await snap('13-approval')
await emit({ type: 'approval.settled', payload: { prompt_id: 'fp1' } })
await emit({ type: 'message.delta', payload: { text: 'The commit is pushed. ' } })
await emit({ type: 'message.delta', payload: { text: '**What changed**\n\n- The hero is centred at both widths.' } }); await snap('14-writing')
await emit({ type: 'message.complete', payload: { text: 'probe' } }); await snap('15-done')
writeFileSync(`${OUT}/fake-turn.log.json`, JSON.stringify(log, null, 1))
console.log(JSON.stringify(log.map(l => [l.name, l.kind, l.line, l.h, l.nowSteps, l.tree, l.root]), null, 0).replace(/\],\[/g, '],\n['))
process.exit(0)
