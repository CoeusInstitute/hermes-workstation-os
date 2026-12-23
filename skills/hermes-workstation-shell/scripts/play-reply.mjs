// Plays one reply's markdown into the development copy with fake gateway events sent from main (no agent turn, no cost, nothing for
// Honcho), to see how the conversation column draws it: headings, lists, tables, callouts, diagrams, code.
// Usage: node play-reply.mjs <sessionId> <markdown file> [stream [<text to stop before>]]
//   <sessionId>: the data-session of a FINISHED conversation that is open in the development copy (click its row first).
//   stream: send only the part before <text to stop before> (default: the first half) as one message.delta and leave the turn running,
//           to read what shows while a reply is still arriving. Run again without `stream` to complete it.
// Needs the development copy running with port 9229 (main). The rows live in the window only and vanish on reload.
// Read the result with the repo's scripts/cdp-run.mjs (DOM, computed colours, console errors) and scripts/cdp.mjs shot (a capture).
import { readFileSync } from 'node:fs'
const [SESSION, FILE, MODE, CUT] = process.argv.slice(2)
if (!SESSION || !FILE) { console.error('usage: node play-reply.mjs <sessionId> <markdown file> [stream [<text to stop before>]]'); process.exit(1) }
const text = readFileSync(FILE, 'utf8')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const targets = await (await fetch('http://127.0.0.1:9229/json')).json()
const ws = new WebSocket(targets[0].webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(r => { ws.onopen = r })
const main = (method, params = {}) => new Promise(resolve => { pending.set(++id, resolve); ws.send(JSON.stringify({ id, method, params })) })
const emit = async ev => {
  const r = await main('Runtime.evaluate', { expression: `(() => { const { BrowserWindow } = process.mainModule.require('electron'); BrowserWindow.getAllWindows().forEach(w => w.webContents.send('gw:event', ${JSON.stringify({ session_id: SESSION, ...ev })})); return 1 })()`, returnByValue: true })
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails))
}
await emit({ type: 'message.start', payload: {} })
await sleep(400)
if (MODE === 'stream') {
  const at = CUT ? text.indexOf(CUT) : -1
  await emit({ type: 'message.delta', payload: { text: text.slice(0, at > 0 ? at : Math.floor(text.length / 2)) } })
  console.log('STREAMING: the turn is left running; run again without stream to complete it')
} else {
  await emit({ type: 'message.complete', payload: { text } })
  console.log('COMPLETE')
}
process.exit(0)
