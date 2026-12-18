// Dev helper: run a multi-step script in the app page. Usage: node scripts/cdp-run.mjs <file.js>
// The file's content is the body of an async function; its return value is printed as JSON. Console errors raised
// while it runs are printed after it.
import { readFileSync } from 'node:fs'
const body = readFileSync(process.argv[2], 'utf8')
const targets = await (await fetch('http://127.0.0.1:9333/json')).json()
const page = targets.find(t => t.type === 'page' && /out\/renderer\/index\.html$/.test(t.url))
if (!page) { console.error('RUN FAIL: the app page is not open'); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const seen = []
const send = (method, params = {}) => new Promise(resolve => { pending.set(++id, resolve); ws.send(JSON.stringify({ id, method, params })) })
ws.onmessage = e => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
  if (m.method === 'Runtime.exceptionThrown') seen.push(`EXCEPTION ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`)
  if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) seen.push(`${m.params.type.toUpperCase()} ${m.params.args.map(a => a.value ?? a.description ?? '').join(' ').slice(0, 500)}`)
}
ws.onopen = async () => {
  await send('Runtime.enable')
  const out = await send('Runtime.evaluate', { expression: `(async () => { const sleep = ms => new Promise(r => setTimeout(r, ms)); ${body} })()`, awaitPromise: true, returnByValue: true })
  const r = out.result
  console.log(r?.exceptionDetails ? `RUN ERROR ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}` : JSON.stringify(r?.result?.value, null, 1))
  console.log(seen.length ? `CONSOLE:\n${[...new Set(seen)].join('\n')}` : 'CONSOLE CLEAN')
  process.exit(0)
}
