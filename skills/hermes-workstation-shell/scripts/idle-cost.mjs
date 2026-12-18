// Idle cost of the development copy's page as it stands: CDP Performance.getMetrics twice, N seconds apart.
//   node idle-cost.mjs [seconds=6]        (the copy must run with --remote-debugging-port=9333)
// Put the tab to measure in view first and leave the open session idle. Prints one JSON line:
// task and script milliseconds per second, style recalculations and layouts per second, DOM nodes, JS heap in MB.
// Reading it: recalcPerS and layoutPerS of 0 mean nothing on the page is animating in the DOM; a script figure that is
// the same on every tab is a loop that belongs to the shell (an orb's canvas, a ticker), not to the tab in view.
const secs = Number(process.argv[2] ?? 6)
const targets = await (await fetch('http://127.0.0.1:9333/json')).json()
const page = targets.find(t => t.type === 'page' && /out\/renderer\/index\.html$/.test(t.url))
if (!page) { console.error('IDLE FAIL: the app page is not open'); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const send = (method, params = {}) => new Promise(resolve => { pending.set(++id, resolve); ws.send(JSON.stringify({ id, method, params })) })
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id) } }
ws.onopen = async () => {
  await send('Performance.enable')
  const read = async () => Object.fromEntries((await send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]))
  const a = await read()
  await new Promise(resolve => setTimeout(resolve, secs * 1000))
  const b = await read()
  const per = k => Math.round(((b[k] - a[k]) / secs) * 1000) / 1000
  console.log(JSON.stringify({
    taskMsPerS: Math.round(per('TaskDuration') * 1000), scriptMsPerS: Math.round(per('ScriptDuration') * 1000),
    recalcPerS: per('RecalcStyleCount'), layoutPerS: per('LayoutCount'), nodes: b.Nodes, heapMB: Math.round(b.JSHeapUsedSize / 1048576)
  }))
  ws.close()
}
