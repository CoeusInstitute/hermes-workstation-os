import { spawn, type ChildProcess } from 'node:child_process'
import { statSync } from 'node:fs'
import { request } from 'node:http'
import { delimiter, join } from 'node:path'
import { createInterface } from 'node:readline'
import { cleanEnv, endpoint, hermesHome } from './attach'
import { profileName } from './streamdeck'

/** Default idle timeout before the on-demand ticket service exits to release its Python interpreter (~67 MB PrivWS). */
export const TICKET_IDLE_MS = 60_000
let currentIdleMs = TICKET_IDLE_MS

/** Adjusts the ticket service idle window (e.g. extended to 30 min while Voice Control is armed so Left Alt avoids 6 s cold starts). */
export function setTicketIdleMs(ms: number): void {
  const clamped = Math.max(10_000, Math.min(60 * 60_000, Math.round(ms)))
  if (currentIdleMs === clamped) return
  currentIdleMs = clamped
  service?.touchIdle()
}

const isRegularFile = (filePath: string): boolean => {
  try { return statSync(filePath).isFile() } catch { return false }
}

/** Resolves `hermes.exe` directly on PATH on Windows so main spawns it without a `cmd.exe` shell wrapper,
 *  preserving Windows PATH/PATHEXT precedence (returns `null` for shell fallback if an earlier PATH entry has `hermes.cmd`/`hermes.bat`). */
export function resolveHermesExe(env: Record<string, string | undefined> = process.env): string | null {
  if (process.platform !== 'win32') return null
  const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path')
  const pathVal = pathKey ? (env[pathKey] ?? '') : ''
  for (const raw of pathVal.split(delimiter)) {
    const dir = raw.trim().replace(/^"|"$/g, '')
    if (!dir) continue
    const exePath = join(dir, 'hermes.exe')
    if (isRegularFile(exePath)) return exePath
    // Respect earlier PATH entry carrying a batch/cmd shim instead of skipping to a stale .exe later on PATH.
    if (isRegularFile(join(dir, 'hermes.cmd')) || isRegularFile(join(dir, 'hermes.bat'))) return null
  }
  return null
}

/**
 * Authenticated loopback HTTP client for the running Hermes gateway.
 *
 * Native Hermes Desktop talks to the gateway's local HTTP routes (`/api/config`, `/api/env`, `/api/skills`,
 * `/api/tools/toolsets`, `/api/mcp/*`, `/api/plugins/*`, `/api/sessions/*`, `/api/audio/transcribe`, ...) using
 * single-use `native-http` tickets minted by `hermes gateway tickets --serve --json`. Keeping one ticket service in
 * main gives Workstation the exact same Hermes backend while keeping every ticket strictly inside main (never logged,
 * never sent to the renderer, loopback `apiOrigin` only).
 */

/** The text of a ticket-service error: a plain string, or Hermes's `{code, message}` object. */
const ticketMessage = (e: unknown): string | undefined => typeof e === 'string' ? e : typeof (e as { message?: unknown })?.message === 'string' ? (e as { message: string }).message : undefined

/** One answer line of the ticket service, or null when the line is not one (its hello line, a notice). */
export function readTicketLine(line: string): { id: number; ticket?: string; error?: string } | null {
  try {
    const out = JSON.parse(line)
    if (typeof out?.id !== 'number') return null
    return typeof out.ticket === 'string' && out.ok !== false
      ? { id: out.id, ticket: out.ticket }
      : { id: out.id, error: ticketMessage(out.error) ?? ticketMessage(out.message) ?? 'no ticket' }
  } catch { return null }
}

const loopback = (origin: unknown) => (typeof origin === 'string' && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin) ? origin : null)

export type TicketPurpose = 'native-http' | 'interactive' | 'native-profile-create' | 'native-profile-registry'
/** Calls that delete or overwrite what a profile owns: Hermes answers 400 unless the profile is named (`destructive_profile`), always in the query. */
const NAMES_ITS_PROFILE = [
  /^POST \/api\/(curator\/run|ops\/checkpoints\/prune|memory\/pending\/[^/]+\/(approve|discard))$/,
  /^DELETE \/api\/(sessions\/empty|webhooks\/[^/]+|providers\/oauth\/[^/]+\/accounts\/[^/]+)$/
]
export function withProfile(path: string, method: string, home: string): string {
  const [pathname, query = ''] = path.split('?')
  if (!NAMES_ITS_PROFILE.some(rule => rule.test(`${method} ${pathname}`)) || new URLSearchParams(query).has('profile')) return path
  return `${path}${query ? '&' : '?'}profile=${encodeURIComponent(profileName(home))}`
}
/** The ticket a call needs, as Desktop's `nativeGrantPurpose`: creating a profile, and renaming or deleting the one a path names, have tickets
 *  of their own (the second for that profile). Hermes refuses an ordinary one there. */
export function grantFor(path: string, method: string): { purpose: TicketPurpose; profile?: string } {
  const pathname = path.split(/[?#]/, 1)[0].replace(/\/+$/, '')
  if (method === 'POST' && pathname === '/api/profiles') return { purpose: 'native-profile-create' }
  const named = method === 'PATCH' || method === 'DELETE' ? /^\/api\/profiles\/([^/]+)$/.exec(pathname) : null
  return named ? { purpose: 'native-profile-registry', profile: decodeURIComponent(named[1]) } : { purpose: 'native-http' }
}
interface TicketService { child: ChildProcess; ready: Promise<string>; ticket(purpose?: TicketPurpose, profile?: string): Promise<string>; clearIdle(): void; touchIdle(): void }
let service: TicketService | null = null
let restarting: Promise<TicketService> | null = null

/** Single-flight restart when concurrent requests hit 401 after a gateway restart. */
function restartTickets(failed: TicketService): Promise<TicketService> {
  if (service !== failed) return Promise.resolve(tickets())
  if (!restarting) {
    restarting = Promise.resolve().then(() => {
      if (service === failed) {
        failed.clearIdle()
        try { failed.child.stdin?.end() } catch { /* ignore */ }
        service = null
      }
      return tickets()
    }).finally(() => { restarting = null })
  }
  return restarting
}

/** Starts (or reuses) the gateway ticket service on demand and retires it after `TICKET_IDLE_MS` of inactivity. */
function tickets(): TicketService {
  if (service && service.child.exitCode === null && !service.child.killed) return service
  const env = cleanEnv(process.env)
  const exe = resolveHermesExe(env)
  const child = exe
    ? spawn(exe, ['gateway', 'tickets', '--serve', '--json'], { shell: false, windowsHide: true, env })
    : spawn('hermes gateway tickets --serve --json', { shell: true, windowsHide: true, env })
  const waiting = new Map<number, { resolve(ticket: string): void; reject(error: Error): void }>()
  let next = 0
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  const clearIdle = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null } }
  const touchIdle = () => {
    clearIdle()
    if (waiting.size > 0) return
    idleTimer = setTimeout(() => {
      idleTimer = null
      if (waiting.size === 0 && service?.child === child) stopTickets()
    }, currentIdleMs)
    idleTimer.unref()
  }
  let hello: (origin: string) => void = () => {}
  let failed: (error: Error) => void = () => {}
  const ready = new Promise<string>((resolve, reject) => { hello = resolve; failed = reject })
  ready.catch(() => {}) // a service that never starts is reported by the call that waited for it
  const helloTimer = setTimeout(() => {
    failed(new Error('the gateway ticket service did not become ready in 25 s'))
    try { child.kill() } catch { /* ignore */ }
  }, 25_000)
  helloTimer.unref()
  createInterface({ input: child.stdout! }).on('line', line => {
    const answer = readTicketLine(line)
    if (!answer) {
      try {
        const out = JSON.parse(line)
        if (out?.type === 'error') { // no gateway to attach to: Hermes says why, then exits without a hello
          clearTimeout(helloTimer)
          failed(new Error(ticketMessage(out.error) ?? 'the gateway is not attachable'))
        }
        if (out?.type === 'hello') {
          clearTimeout(helloTimer)
          const origin = loopback(out.endpoint?.api_origin) ?? endpoint.apiOrigin
          if (origin) { hello(origin); touchIdle() }
          else failed(new Error('the gateway named no loopback address'))
        }
      } catch { /* a notice, not an answer */ }
      return
    }
    const pending = waiting.get(answer.id)
    waiting.delete(answer.id)
    if (answer.ticket) pending?.resolve(answer.ticket)
    else pending?.reject(new Error(answer.error))
    touchIdle()
  })
  child.stderr?.resume()
  child.once('error', err => {
    clearTimeout(helloTimer)
    clearIdle()
    const error = err instanceof Error ? err : new Error(String(err))
    failed(error)
    for (const pending of waiting.values()) pending.reject(error)
    waiting.clear()
    if (service?.child === child) service = null
  })
  child.once('exit', () => {
    clearTimeout(helloTimer)
    clearIdle()
    failed(new Error('the ticket service of the gateway ended'))
    for (const pending of waiting.values()) pending.reject(new Error('the ticket service of the gateway ended'))
    waiting.clear()
    if (service?.child === child) service = null
  })
  child.stdin?.on('error', () => {}) // EPIPE after the service ended: the write callback below and the exit handler reject the ticket
  const ticket = async (purpose: TicketPurpose = 'native-http', profile?: string) => {
    await ready
    clearIdle()
    const id = ++next
    return new Promise<string>((resolve, reject) => {
      const stdin = child.stdin
      if (!stdin?.writable) return reject(new Error('the ticket service of the gateway ended'))
      const timer = setTimeout(() => { if (waiting.delete(id)) { touchIdle(); reject(new Error('the gateway gave no ticket')) } }, 15_000)
      waiting.set(id, { resolve: t => { clearTimeout(timer); resolve(t) }, reject: e => { clearTimeout(timer); reject(e) } })
      stdin.write(`${JSON.stringify({ id, purpose, profile })}\n`, err => {
        if (err && waiting.delete(id)) { clearTimeout(timer); touchIdle(); reject(err) }
      })
    })
  }
  service = { child, ready, ticket, clearIdle, touchIdle }
  return service
}

export function warmTickets(): void {
  void tickets().ready.catch(() => {})
}

export function stopTickets(): void {
  if (service) {
    service.clearIdle()
    try { service.child.stdin?.end() } catch { /* ignore */ }
    service = null
  }
}

export interface HermesHttpOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  timeoutMs?: number
}

export function safeApiPath(path: string): string {
  if (typeof path !== 'string' || !path.startsWith('/api/') || path.includes('\\') || path.includes('\0')) throw new Error(`invalid Hermes API path: ${String(path)}`)
  const pathname = path.split(/[?#]/, 1)[0]
  // Decode percent-escapes before checking traversal so `%2e%2e` can never walk out of `/api/` or `/api/plugins/<id>/` (A7).
  let decoded = pathname
  try { decoded = decodeURIComponent(pathname) } catch { throw new Error(`malformed percent-encoding in ${path}`) }
  // An Obsidian note id is a Windows relative path (`folder\note.md`), so only that route may carry an encoded backslash.
  const note = pathname.startsWith('/api/plugins/obsidian-memory/notes/')
  if ((!note && decoded.includes('\\')) || decoded.includes('\0') || decoded.split(/[\\/]/).includes('..')) {
    throw new Error(`illegal path traversal in ${path}`)
  }
  // Starlette decodes the path before routing, so the guard looks at the decoded, slash-collapsed one.
  const normalized = new URL(decoded.replace(/\/{2,}/g, '/'), 'http://127.0.0.1').pathname.toLowerCase()
  if (!normalized.startsWith('/api/') || normalized.startsWith('/api/env/reveal')) {
    throw new Error(`disallowed Hermes API path: ${path}`)
  }
  return path
}

/** Node's `fetch` gives up 300 s after a request when no answer has started, whatever its signal allows. A call that may
 *  wait longer (a scheduled job's run, a plugin update) goes over `node:http`, which has no such limit, as Desktop's does. */
const FETCH_LIMIT_MS = 300_000
export function longFetch(url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }): Promise<Response> {
  return new Promise((resolve, reject) => {
    // Failures take fetch's shape, so the retry rules in `rawFetch` read both alike.
    const fail = (cause: unknown) => reject(init.signal.aborted ? init.signal.reason : new TypeError('fetch failed', { cause }))
    const req = request(url, { method: init.method, headers: init.headers, signal: init.signal, agent: false }, res => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('error', fail)
      res.on('end', () => resolve(new Response(chunks.length ? new Uint8Array(Buffer.concat(chunks)) : null, { status: res.statusCode, headers: { 'content-type': res.headers['content-type'] ?? '' } })))
    })
    req.on('error', fail)
    req.end(init.body)
  })
}

async function rawFetch(path: string, opts: HermesHttpOptions = {}): Promise<Response> {
  const method = opts.method ?? 'GET'
  const safe = withProfile(safeApiPath(path), method, hermesHome())
  const timeoutMs = opts.timeoutMs ?? 20_000
  const grant = grantFor(safe, method)
  for (let attempt = 0; ; attempt += 1) {
    const current = tickets()
    const origin = await current.ready
    let answer: Response
    let sent = false
    try {
      const ticket = await current.ticket(grant.purpose, grant.profile)
      const headers: Record<string, string> = { 'X-Hermes-Gateway-Ticket': ticket }
      let body: string | undefined
      if (opts.body !== undefined) {
        headers['Content-Type'] = 'application/json'
        body = JSON.stringify(opts.body)
      }
      sent = true
      const send = timeoutMs > FETCH_LIMIT_MS ? longFetch : fetch
      answer = await send(`${origin}${safe}`, {
        method,
        signal: AbortSignal.timeout(timeoutMs),
        headers,
        ...(body !== undefined ? { body } : {})
      })
    } catch (error) {
      // A ticket service that ended, or a refused connection (the gateway may be back on another port): restart it once.
      // A timed-out request means Hermes is slow, not that the ticket service is dead: never kick healthy in-flight requests or double-wait.
      const timedOut = (error as { name?: string })?.name === 'TimeoutError'
      const refused = ((error as { cause?: { code?: string } })?.cause?.code) === 'ECONNREFUSED'
      if (attempt === 0 && !timedOut && (!sent || refused || method === 'GET')) { await restartTickets(current); continue }
      throw error
    }
    // A gateway that restarted refuses tickets minted for the previous instance: restart the service once (single-flight).
    if (answer.status === 401 && attempt === 0) {
      await restartTickets(current)
      continue
    }
    return answer
  }
}

export function sanitizeDetail(text: string): string {
  return text
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED]')
    .replace(/\b(sk-(?:or-v1-|ant-|proj-)?|ghp_|gho_|sbp_|xox[baprs]-)[A-Za-z0-9_-]{8,}/g, '$1[REDACTED]')
}

/** Main-process-only helper for Model Lab streaming: fetches OPENROUTER_API_KEY through Hermes's authenticated local
 *  reveal route using a single-use native-http ticket. Hardcoded to OPENROUTER_API_KEY only; never exposed to IPC or
 *  safeApiPath(), and never touches .env on disk. */
export async function fetchOpenRouterKeyForModelLab(): Promise<string> {
  for (let attempt = 0; ; attempt += 1) {
    const current = tickets()
    let answer: Response
    try {
      const origin = await current.ready
      const token = await current.ticket('native-http')
      answer = await fetch(`${origin}/api/env/reveal`, {
        method: 'POST',
        signal: AbortSignal.timeout(8_000),
        headers: { 'X-Hermes-Gateway-Ticket': token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'OPENROUTER_API_KEY' })
      })
    } catch (error) {
      const timedOut = (error as { name?: string })?.name === 'TimeoutError'
      if (attempt === 0 && !timedOut) { await restartTickets(current); continue }
      return ''
    }
    if (answer.status === 401 && attempt === 0) {
      await restartTickets(current)
      continue
    }
    if (!answer.ok) return ''
    try {
      const data = await answer.json() as { value?: unknown }
      return typeof data?.value === 'string' ? data.value.trim() : ''
    } catch {
      return ''
    }
  }
}

const PEER_KEY_ENV_RE = /^HERMES_PEER_[A-Z0-9_]+_KEY$/

/** Main-process-only helper for Home Network LAN peer connections: fetches `HERMES_PEER_<NAME>_KEY` through Hermes's
 *  authenticated local reveal route using a single-use native-http ticket. Strictly allowlisted to peer keys; never
 *  exposed to IPC or `safeApiPath()`, and never touches `.env` on disk. */
export async function fetchPeerKeyForInstances(envKey: string): Promise<string> {
  if (!PEER_KEY_ENV_RE.test(envKey)) return ''
  for (let attempt = 0; ; attempt += 1) {
    const current = tickets()
    let answer: Response
    try {
      const origin = await current.ready
      const token = await current.ticket('native-http')
      answer = await fetch(`${origin}/api/env/reveal`, {
        method: 'POST',
        signal: AbortSignal.timeout(8_000),
        headers: { 'X-Hermes-Gateway-Ticket': token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: envKey })
      })
    } catch (error) {
      const timedOut = (error as { name?: string })?.name === 'TimeoutError'
      if (attempt === 0 && !timedOut) { await restartTickets(current); continue }
      return ''
    }
    if (answer.status === 401 && attempt === 0) {
      await restartTickets(current)
      continue
    }
    if (!answer.ok) return ''
    try {
      const data = await answer.json() as { value?: unknown }
      return typeof data?.value === 'string' ? data.value.trim() : ''
    } catch {
      return ''
    }
  }
}

function parseErrorDetail(status: number, text: string): string {
  try {
    const parsed = JSON.parse(text)
    if (typeof parsed?.detail === 'string') return sanitizeDetail(parsed.detail)
    if (typeof parsed?.error?.message === 'string') return sanitizeDetail(parsed.error.message)
    if (typeof parsed?.error === 'string') return sanitizeDetail(parsed.error)
    if (typeof parsed?.message === 'string') return sanitizeDetail(parsed.message)
  } catch { /* plain text */ }
  return sanitizeDetail(text.slice(0, 240)) || `HTTP ${status}`
}

export async function hermesFetchJson<T = unknown>(path: string, opts: HermesHttpOptions = {}): Promise<T> {
  const res = await rawFetch(path, opts)
  const text = await res.text()
  if (!res.ok) throw new Error(`${res.status}: ${parseErrorDetail(res.status, text)}`)
  if (!text.trim()) return {} as T
  return JSON.parse(text) as T
}

const MAX_BINARY_BYTES = 50 * 1024 * 1024

export async function hermesFetchBuffer(path: string, timeoutMs = 30_000): Promise<{ buffer: Buffer; contentType: string }> {
  const res = await rawFetch(path, { method: 'GET', timeoutMs })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`${res.status}: ${parseErrorDetail(res.status, text)}`)
  }
  const declared = Number(res.headers.get('content-length') ?? 0)
  if (declared > MAX_BINARY_BYTES) throw new Error('attachment exceeds 50 MB download limit')
  const ab = await res.arrayBuffer()
  if (ab.byteLength > MAX_BINARY_BYTES) throw new Error('attachment exceeds 50 MB download limit')
  return { buffer: Buffer.from(ab), contentType: res.headers.get('content-type') ?? 'application/octet-stream' }
}

export async function hermesUploadFile<T = unknown>(
  path: string,
  field: string,
  data: Buffer,
  filename: string,
  contentType = 'application/octet-stream',
  timeoutMs = 60_000
): Promise<T> {
  const safe = safeApiPath(path)
  for (let attempt = 0; ; attempt += 1) {
    const current = tickets()
    const origin = await current.ready
    let answer: Response
    try {
      const ticket = await current.ticket()
      const form = new FormData()
      form.append(field, new Blob([new Uint8Array(data)], { type: contentType }), filename)
      answer = await fetch(`${origin}${safe}`, {
        method: 'POST',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'X-Hermes-Gateway-Ticket': ticket },
        body: form
      })
    } catch (error) {
      const timedOut = (error as { name?: string })?.name === 'TimeoutError'
      if (attempt === 0 && !timedOut) { await restartTickets(current); continue }
      throw error
    }
    if (answer.status === 401 && attempt === 0) {
      await restartTickets(current)
      continue
    }
    const text = await answer.text()
    if (!answer.ok) throw new Error(`${answer.status}: ${parseErrorDetail(answer.status, text)}`)
    return (text.trim() ? JSON.parse(text) : {}) as T
  }
}

const AUDIO_WS_PATHS = new Set(['/api/audio/speak-stream', '/api/audio/transcribe-stream'])

/** Mints a single-use `interactive` ticket and loopback WS target for main-process audio streaming; tickets stay in main. */
export async function mintAudioStreamDial(path: '/api/audio/speak-stream' | '/api/audio/transcribe-stream'): Promise<{ url: string; protocols: string[] }> {
  const safe = safeApiPath(path)
  if (!AUDIO_WS_PATHS.has(safe)) throw new Error(`disallowed audio stream path: ${path}`)
  for (let attempt = 0; ; attempt += 1) {
    const current = tickets()
    try {
      const origin = await current.ready
      const token = await current.ticket('interactive')
      return {
        url: `${origin.replace(/^http/, 'ws')}${safe}`,
        protocols: ['hermes-gateway-v1', `hermes-gateway-ticket.${token}`]
      }
    } catch (error) {
      if (attempt === 0) { await restartTickets(current); continue }
      throw error
    }
  }
}

/** Mints a single-use `native-http` ticket for the Kanban `/api/plugins/kanban/events` WS stream.
 *  Authenticated via the `X-Hermes-Gateway-Ticket` upgrade header (`authenticate_native_ws` in Hermes), keeping the ticket out of URLs. */
export async function mintKanbanEventsDial(opts: { board?: string; since?: number } = {}): Promise<{ url: string; headers: Record<string, string> }> {
  for (let attempt = 0; ; attempt += 1) {
    const current = tickets()
    try {
      const origin = await current.ready
      const token = await current.ticket('native-http')
      const params = new URLSearchParams()
      if (opts.board) params.set('board', opts.board)
      if (typeof opts.since === 'number' && Number.isFinite(opts.since) && opts.since > 0) {
        params.set('since', String(Math.floor(opts.since)))
      }
      const query = params.toString()
      return {
        url: `${origin.replace(/^http/, 'ws')}/api/plugins/kanban/events${query ? `?${query}` : ''}`,
        headers: { 'X-Hermes-Gateway-Ticket': token }
      }
    } catch (error) {
      if (attempt === 0) { await restartTickets(current); continue }
      throw error
    }
  }
}
