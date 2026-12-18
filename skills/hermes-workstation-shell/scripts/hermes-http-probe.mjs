// Probe the running Hermes gateway's loopback HTTP API with single-use native-http tickets, the way the Workstation's
// main process does (src/main/hermesHttp.ts).
//   node hermes-http-probe.mjs <METHOD> <path> [jsonBody] [--- <METHOD> <path> [jsonBody] ...]
// Prints status, elapsed ms, byte count and the first MAX characters of each answer (default 600).
// OUT=<file> saves the last body (query the file instead of printing rows), FULL=1 prints it whole,
// TIMEOUT_MS sets the per-call limit. A ticket is never printed. Use GET unless a write is the test itself.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { writeFileSync } from 'node:fs'

// The same environment main gives the ticket service (cleanEnv in src/main/attach.ts).
const env = { ...process.env }
for (const key of Object.keys(env)) if (/^(ELECTRON_|npm_|VITE_)/i.test(key) || ['NODE_OPTIONS', 'NODE_ENV', 'INIT_CWD'].includes(key)) delete env[key]
const child = spawn('hermes gateway tickets --serve --json', { shell: true, windowsHide: true, env })
const waiting = new Map()
let next = 0
let origin = null
const ready = new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('ticket service not ready in 40s')), 40000)
  createInterface({ input: child.stdout }).on('line', line => {
    let out
    try { out = JSON.parse(line) } catch { return }
    if (out?.type === 'error') { clearTimeout(t); rej(new Error(String(out.error ?? out.message ?? 'ticket service refused'))); return }
    if (out?.type === 'hello') {
      clearTimeout(t)
      // Loopback only: tickets are sent to this origin (the same check as parseAttach in src/main/attach.ts).
      origin = /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(out.endpoint?.api_origin ?? '') ? out.endpoint.api_origin : null
      if (origin) res(origin); else rej(new Error('the ticket service named no loopback origin'))
      return
    }
    if (typeof out?.id === 'number') {
      const p = waiting.get(out.id); waiting.delete(out.id)
      if (out.ticket && out.ok !== false) p?.res(out.ticket); else p?.rej(new Error(String(out.error ?? 'no ticket')))
    }
  })
})
child.stderr.resume()
const ticket = () => new Promise((res, rej) => {
  const id = ++next
  waiting.set(id, { res, rej })
  child.stdin.write(JSON.stringify({ id, purpose: 'native-http' }) + '\n')
})

const args = process.argv.slice(2)
const calls = []
let cur = []
for (const a of args) { if (a === '---') { calls.push(cur); cur = [] } else cur.push(a) }
if (cur.length) calls.push(cur)

try {
  await ready
  for (const [method, path, body] of calls) {
    const t0 = Date.now()
    let status = 0, text = ''
    try {
      const r = await fetch(origin + path, {
        method,
        headers: { 'X-Hermes-Gateway-Ticket': await ticket(), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body } : {}),
        signal: AbortSignal.timeout(Number(process.env.TIMEOUT_MS || 120000))
      })
      status = r.status
      text = await r.text()
    } catch (e) { text = 'FETCH_ERROR ' + e.message }
    const ms = Date.now() - t0
    console.log(`\n### ${method} ${path} -> ${status} in ${ms} ms, ${text.length} bytes`)
    if (process.env.OUT) writeFileSync(process.env.OUT, text)
    console.log(process.env.FULL ? text : text.slice(0, Number(process.env.MAX || 600)))
  }
} finally {
  try { child.stdin.end() } catch {}
  setTimeout(() => process.exit(0), 300)
}
