// Leak check for the development copy (CDP 9333): event listeners, DOM nodes and JS heap after forced garbage
// collections, over rounds of canvas tab switches and menu open and close. Navigation clicks only.
//   node leak-check.mjs [rounds=4] [passesPerRound=5]
// Reading it: the series should be flat. JSEventListeners swings by thousands between tabs until a collection, so a
// reading taken without the two collectGarbage calls looks like a leak and is not one.
const rounds = Number(process.argv[2] ?? 4)
const passes = Number(process.argv[3] ?? 5)
const targets = await (await fetch('http://127.0.0.1:9333/json')).json()
const page = targets.find(t => t.type === 'page' && /out\/renderer\/index\.html$/.test(t.url))
if (!page) { console.error('the app page is not open on 9333'); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const send = (method, params = {}) => new Promise(r => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id) } }
await new Promise(r => { ws.onopen = r })
await send('Runtime.enable'); await send('Performance.enable'); await send('HeapProfiler.enable')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const ev = async expr => { const out = await send('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true }); if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text); return out.result.value }
const snap = async () => {
  for (let i = 0; i < 2; i += 1) { await send('HeapProfiler.collectGarbage'); await sleep(300) }
  const m = Object.fromEntries((await send('Performance.getMetrics')).metrics.map(x => [x.name, x.value]))
  return { listeners: m.JSEventListeners, nodes: m.Nodes, heapMB: Math.round(m.JSHeapUsedSize / 104857.6) / 10 }
}
// One pass: every canvas tab in turn, then the session Filter menu and the right column's Listening menu opened and closed.
const pass = () => ev(`
  const T = el => (el?.innerText ?? '').replace(/\\s+/g, ' ').trim(), w = ms => new Promise(r => setTimeout(r, ms))
  const strip = [...document.querySelectorAll('[role=tablist]')].find(t => /Graph|Settings|Artifacts/.test(T(t)))
  for (const tab of [...(strip?.querySelectorAll('[role=tab]') ?? [])]) { tab.click(); await w(350) }
  const side = document.querySelector('aside[aria-label=Sessions]')
  // A Menu trigger's name is its aria-label; its title is the longer tip.
  const filter = [...(side?.querySelectorAll('button') ?? [])].find(b => (b.getAttribute('aria-label') || '').startsWith('Order, group and filter'))
  const listen = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Listening' && !b.closest('[data-chat-pane]'))
  for (const b of [filter, listen]) {
    if (!b) continue
    b.click(); await w(200)
    if (document.querySelector('.menu-panel')) b.click()
    await w(150)
    if (document.querySelector('.menu-panel')) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await w(150) }
  }
  return document.getElementById('root').children.length`)
const series = [await snap()]
for (let r = 0; r < rounds; r += 1) {
  for (let i = 0; i < passes; i += 1) { if ((await pass()) === 0) { console.error('ROOT EMPTY: a render crash during the pass'); process.exit(2) } }
  series.push(await snap())
}
const spread = key => Math.max(...series.map(s => s[key])) - Math.min(...series.map(s => s[key]))
console.log(JSON.stringify(series))
console.log(`listeners spread ${spread('listeners')}, nodes spread ${spread('nodes')}, heap spread ${spread('heapMB').toFixed(1)} MB over ${rounds * passes} passes`)
process.exit(0)
