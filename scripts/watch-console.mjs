// Dev helper: collect the window's console errors and uncaught exceptions for N seconds (default 20), then print them.
// Usage: node scripts/watch-console.mjs [seconds] [--reload]   (the app must run with --remote-debugging-port=9333)
const seconds = Number(process.argv[2]) || 20
const reload = process.argv.includes('--reload')
const targets = await (await fetch('http://127.0.0.1:9333/json')).json()
const page = targets.find(t => t.type === 'page' && /out\/renderer\/index\.html$/.test(t.url))
if (!page) { console.error('WATCH FAIL: the app page is not open'); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const send = (method, params = {}) => ws.send(JSON.stringify({ id: ++id, method, params }))
const seen = []
ws.onmessage = e => {
  const m = JSON.parse(e.data)
  if (m.method === 'Runtime.exceptionThrown') seen.push(`EXCEPTION ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`)
  if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning', 'assert'].includes(m.params.type)) seen.push(`${m.params.type.toUpperCase()} ${m.params.args.map(a => a.value ?? a.description ?? '').join(' ').slice(0, 600)}`)
  if (m.method === 'Log.entryAdded' && ['error', 'warning'].includes(m.params.entry.level)) seen.push(`LOG ${m.params.entry.level} ${m.params.entry.text.slice(0, 400)} ${m.params.entry.url ?? ''}`)
}
ws.onopen = () => {
  send('Runtime.enable'); send('Log.enable')
  if (reload) send('Page.reload')
  setTimeout(() => { console.log(seen.length ? [...new Set(seen)].join('\n') : 'CLEAN'); process.exit(0) }, seconds * 1000)
}
