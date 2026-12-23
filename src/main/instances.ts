import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import { load as parseYaml } from 'js-yaml'
import { GatewayClient } from '@hermes/shared/node/gateway-client'
import type { ConnStatus, GwEvent, HermesInstance, InstancesSnapshot, SessionHit } from '../shared/types'
import { safeSegment } from '../shared/settings'
import { hermesHome, missingCapabilities } from './attach'
import { type GatewayHost, type RemoteGatewayAdapter, scrubSystemPrompt } from './gateway'
import { fetchPeerKeyForInstances, hermesFetchJson, sanitizeDetail } from './hermesHttp'
import { answerUnsupported, type IncomingRequest } from './serverRequests'

const BOT_CHAT_TITLE = 'Bot Chat'
const LAN_HEALTH_TIMEOUT_MS = 4_000
const LAN_CHECK_TIMEOUT_MS = 6_000
const INTERACTIVE_VALUE_PROMPTS = new Set(['secret', 'sudo', 'vault.code', 'vault.save_login', 'vault.unlock_prompt'])

/** Internal record for a discovered remote Hermes instance (routing metadata & tokens stay strictly inside main). */
export type DiscoveredRecord =
  | { kind: 'local'; id: 'local'; name: string; detail: string }
  | {
      kind: 'cloud'
      id: string
      name: string
      machineId: string
      accountId: string
      dashboardUrl: string
      status: string
      asleep: boolean
      health: string
      detail: string
      note?: string
    }
  | {
      kind: 'lan'
      id: string
      name: string
      peerName: string
      url: string
      envKey: string
      detail: string
      note?: string
      reachable: boolean
    }

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** Accepts only valid `https://` Nous Cloud agent dashboard origins. */
export function isAllowedCloudUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw.trim()) return false
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:') return false
    return u.hostname.endsWith('.agents.nousresearch.com') || u.hostname === 'portal.nousresearch.com'
  } catch {
    return false
  }
}

/** Accepts only explicit `http://` or `https://` URLs for home-network peers from `config.yaml`. */
export function normalizePeerUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`
  } catch {
    return null
  }
}

export function peerKeyEnvName(name: string): string {
  return `HERMES_PEER_${name.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_KEY`
}

/** Parses `bot_peers` from Hermes's `config.yaml` text cleanly without keeping any file handle open. */
export function parseBotPeersYaml(yamlText: string): Array<{ peerName: string; url: string; note?: string }> {
  let doc: unknown
  try {
    doc = parseYaml(yamlText)
  } catch {
    return []
  }
  const peers = (doc as Record<string, unknown> | null)?.bot_peers
  if (!peers || typeof peers !== 'object' || Array.isArray(peers)) return []
  const out: Array<{ peerName: string; url: string; note?: string }> = []
  for (const [peerName, raw] of Object.entries(peers as Record<string, unknown>)) {
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(peerName)) continue
    if (!raw || typeof raw !== 'object') continue
    const rec = raw as Record<string, unknown>
    const url = normalizePeerUrl(rec.url)
    if (!url) continue
    const note = typeof rec.note === 'string' && rec.note.trim() ? rec.note.trim() : undefined
    out.push({ peerName, url, note })
  }
  return out.sort((a, b) => a.peerName.localeCompare(b.peerName))
}

/** Projects internal `GET /api/cloud/machines` JSON into validated main-side cloud records (never wakes sleeping machines). */
export function parseCloudMachines(body: unknown): Array<Extract<DiscoveredRecord, { kind: 'cloud' }>> {
  const accounts = Array.isArray((body as { accounts?: unknown })?.accounts)
    ? ((body as { accounts: unknown[] }).accounts)
    : []
  const out: Array<Extract<DiscoveredRecord, { kind: 'cloud' }>> = []
  const seen = new Set<string>()
  for (const entry of accounts) {
    if (!entry || typeof entry !== 'object') continue
    const acc = (entry as Record<string, any>).account
    const accId = typeof acc?.id === 'string' ? acc.id : ''
    const machines = Array.isArray((entry as Record<string, any>).machines) ? (entry as Record<string, any>).machines : []
    for (const m of machines) {
      if (!m || typeof m !== 'object' || m.self === true || m.missing === true || m.disconnected === true) continue
      const machineId = typeof m.id === 'string' ? m.id.trim() : ''
      if (!machineId || seen.has(machineId)) continue
      const dashboardUrl = typeof m.dashboardUrl === 'string' ? m.dashboardUrl.replace(/\/+$/, '') : ''
      if (!isAllowedCloudUrl(dashboardUrl)) continue
      seen.add(machineId)
      const name = typeof m.name === 'string' && m.name.trim() ? m.name.trim() : machineId
      const status = typeof m.status === 'string' ? m.status : 'UNKNOWN'
      const asleep = m.asleep === true || m.isSleeping === true
      const health = typeof m.health === 'string' ? m.health : 'UNKNOWN'
      out.push({
        kind: 'cloud',
        id: `cloud:${machineId}`,
        name,
        machineId,
        accountId: typeof m.accountId === 'string' && m.accountId ? m.accountId : accId,
        dashboardUrl,
        status,
        asleep,
        health,
        detail: 'Nous Cloud'
      })
    }
  }
  return out
}

const hostSummary = (url: string): string => {
  try { return new URL(url).host } catch { return url }
}

/** Projects internal discovered records + active gateway state into the secret-free DTO sent to the renderer. */
export function toPublicSnapshot(
  records: DiscoveredRecord[],
  activeId: string,
  localState: ConnStatus['state'],
  activeRemoteState: ConnStatus['state'] | null,
  activeRemoteError?: string,
  busyIds?: ReadonlySet<string>
): InstancesSnapshot {
  const instances: HermesInstance[] = records.map(rec => {
    const isActive = rec.id === activeId
    const isBusy = Boolean(busyIds?.has(rec.id))
    if (rec.kind === 'local') {
      return {
        id: rec.id,
        name: rec.name,
        kind: 'local',
        state: localState === 'ready' ? 'online' : localState === 'down' || localState === 'incompatible' ? 'offline' : 'connecting',
        detail: rec.detail
      }
    }
    if (rec.kind === 'cloud') {
      const state: HermesInstance['state'] = isActive && activeRemoteState
        ? (activeRemoteState === 'ready' ? 'online' : activeRemoteState === 'down' || activeRemoteState === 'incompatible' ? 'offline' : 'connecting')
        : isBusy
          ? 'connecting'
          : rec.asleep
            ? 'asleep'
            : rec.status === 'RUNNING'
              ? 'online'
              : 'offline'
      return {
        id: rec.id,
        name: rec.name,
        kind: 'cloud',
        state,
        detail: rec.detail,
        note: rec.note,
        dashboardUrl: rec.dashboardUrl,
        ...(isActive && activeRemoteError ? { error: activeRemoteError } : {})
      }
    }
    const state: HermesInstance['state'] = isActive && activeRemoteState
      ? (activeRemoteState === 'ready' ? 'online' : activeRemoteState === 'down' ? 'offline' : 'connecting')
      : isBusy
        ? 'connecting'
        : rec.reachable
          ? 'online'
          : 'offline'
    return {
      id: rec.id,
      name: rec.name,
      kind: 'lan',
      state,
      detail: `${rec.detail} · ${hostSummary(rec.url)}`,
      note: rec.note,
      ...(isActive && activeRemoteError ? { error: activeRemoteError } : {})
    }
  })
  return { activeId, instances }
}

/** Parses SSE frames from `api_server`'s `/api/sessions/{id}/chat/stream` into typed `{ event, data }` messages. */
export async function* readSseStream(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event: string; data: unknown }> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      let sep: number
      while ((sep = buf.indexOf('\n\n')) >= 0 || (sep = buf.indexOf('\r\n\r\n')) >= 0) {
        const delimLen = buf.startsWith('\r\n\r\n', sep) ? 4 : 2
        const raw = buf.slice(0, sep)
        buf = buf.slice(sep + delimLen)
        let event = 'message'
        const dataLines: string[] = []
        for (const line of raw.split(/\r?\n/)) {
          if (!line || line.startsWith(':')) continue
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
        }
        if (dataLines.length === 0) continue
        const joined = dataLines.join('\n')
        try {
          yield { event, data: JSON.parse(joined) }
        } catch {
          yield { event, data: { raw: joined } }
        }
      }
    }
  } finally {
    reader.releaseLock()
  }
}

/** Maps a LAN `api_server` session object to Workstation's `SessionRow` shape. */
export function mapApiServerSession(raw: Record<string, any>) {
  const id = String(raw?.id ?? raw?.session_id ?? '')
  return {
    session_id: id,
    title: typeof raw?.title === 'string' && raw.title.trim() ? raw.title : null,
    model: typeof raw?.model === 'string' ? raw.model : '',
    source: typeof raw?.source === 'string' ? raw.source : 'api_server',
    started_at: Number(raw?.started_at ?? raw?.created_at ?? 0) || Math.floor(Date.now() / 1000),
    last_active_at: Number(raw?.last_active ?? raw?.last_active_at ?? raw?.updated_at ?? raw?.started_at ?? 0) || Math.floor(Date.now() / 1000),
    message_count: Number(raw?.message_count ?? 0) || 0,
    running: Boolean(raw?.running),
    pinned: Boolean(raw?.pinned),
    cwd: typeof raw?.cwd === 'string' ? raw.cwd : undefined
  }
}

/** Maps a LAN `api_server` message object to Workstation's transcript `Row` shape. */
export function mapApiServerMessage(raw: Record<string, any>) {
  const role = raw?.role === 'user' || raw?.role === 'assistant' || raw?.role === 'tool' || raw?.role === 'system' ? raw.role : 'assistant'
  const text = typeof raw?.content === 'string' ? raw.content : typeof raw?.text === 'string' ? raw.text : ''
  return {
    role,
    text,
    content: raw?.content,
    name: typeof raw?.tool_name === 'string' ? raw.tool_name : typeof raw?.name === 'string' ? raw.name : undefined,
    reasoning: typeof raw?.reasoning === 'string' ? raw.reasoning : undefined,
    timestamp: Number(raw?.timestamp ?? 0) || undefined,
    row_id: typeof raw?.id === 'number' ? raw.id : undefined
  }
}

/** Mints a short-lived Nous Portal agent-audience token through the local gateway's pass cache (tickets & tokens stay in main). */
async function mintCloudBearer(machineId: string, accountId: string, rejectedToken?: string): Promise<string> {
  const qs = accountId ? `?account=${encodeURIComponent(accountId)}` : ''
  const path = `/api/cloud/agents/${safeSegment(machineId)}/token${qs}`
  const body = rejectedToken ? { rejectedToken } : {}
  const res = await hermesFetchJson<{ access_token?: string }>(path, { method: 'POST', body, timeoutMs: 25_000 })
  if (!res?.access_token || typeof res.access_token !== 'string') {
    throw new Error('Could not mint Nous Cloud machine token. Sign in to Nous Portal in Settings -> Providers.')
  }
  return res.access_token
}

/** Mints a cloud `/api/auth/ws-ticket`, waking a scale-to-zero cloud container and retrying transient cold-boot 502/503/504 responses. */
async function mintCloudWsGrant(
  rec: Extract<DiscoveredRecord, { kind: 'cloud' }>,
  getBearer: (rejected?: string) => Promise<string>,
  onWaking?: (detail: string) => void
): Promise<{ url: string; protocols: string[]; profile_id: string; instance_id: string }> {
  let bearer = await getBearer()
  let lastErr = 'Cloud instance did not respond'
  for (let attempt = 0; attempt < 7; attempt++) {
    if (attempt > 0) onWaking?.(`Waking ${rec.name}… (attempt ${attempt + 1})`)
    let res: Response
    try {
      res = await fetch(`${rec.dashboardUrl}/api/auth/ws-ticket`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bearer}` },
        signal: AbortSignal.timeout(25_000)
      })
    } catch (error) {
      lastErr = sanitizeDetail(String((error as Error)?.message ?? error))
      await sleep(1_800)
      continue
    }
    if (res.status === 401 && attempt < 2) {
      bearer = await getBearer(bearer)
      continue
    }
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      lastErr = `${rec.name} is waking up (HTTP ${res.status})`
      await sleep(2_000)
      continue
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => '')
      throw new Error(`HTTP ${res.status}: ${sanitizeDetail(txt.slice(0, 200)) || 'cloud auth failed'}`)
    }
    const json = await res.json() as { ticket?: string }
    if (!json?.ticket) throw new Error('Cloud instance returned no WebSocket ticket')
    // When a sleeping container just woke on /api/auth/ws-ticket, its WS listener can take ~1.5 s to accept upgrades.
    if (rec.asleep && attempt === 0) {
      try {
        const st = await fetch(`${rec.dashboardUrl}/api/status`, {
          headers: { Authorization: `Bearer ${bearer}` },
          signal: AbortSignal.timeout(10_000)
        })
        if (!st.ok) await sleep(1_500)
      } catch {
        await sleep(1_500)
      }
    }
    const wsBase = rec.dashboardUrl.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://')
    return {
      url: `${wsBase}/api/ws?ticket=${encodeURIComponent(json.ticket)}`,
      protocols: [],
      profile_id: rec.machineId,
      instance_id: rec.machineId
    }
  }
  throw new Error(lastErr)
}

/** Creates an on-demand canonical `GatewayClient` adapter for a Nous Cloud Hermes instance; closed immediately when deselected so scale-to-zero works. */
function createCloudAdapter(
  rec: Extract<DiscoveredRecord, { kind: 'cloud' }>,
  host: GatewayHost,
  version: string,
  onStateChange: (state: ConnStatus['state'], error?: string) => void
): RemoteGatewayAdapter {
  let cachedBearer = ''
  let bearerFetchedAt = 0
  const getBearer = async (rejected?: string): Promise<string> => {
    if (!rejected && cachedBearer && Date.now() - bearerFetchedAt < 4 * 60_000) return cachedBearer
    const fresh = await mintCloudBearer(rec.machineId, rec.accountId, rejected)
    cachedBearer = fresh
    bearerFetchedAt = Date.now()
    return fresh
  }

  let status: ConnStatus = { state: 'connecting', detail: rec.asleep ? `Waking ${rec.name}…` : `Connecting to ${rec.name}…` }
  const setStatus = (next: ConnStatus) => {
    status = next
    host.emitRemoteStatus(rec.id, next)
    onStateChange(next.state, next.state === 'down' || next.state === 'incompatible' ? next.detail : undefined)
  }

  const openRequests = new Map<string, IncomingRequest>()
  const client = new GatewayClient({
    connect: () => mintCloudWsGrant(rec, getBearer, detail => setStatus({ state: 'connecting', detail })),
    source: 'gui',
    replySurface: 'desktop',
    client: { name: 'hermes-workstation', version },
    startupTimeoutMs: 35_000
  })

  const checkCompat = async () => {
    try {
      const described = await client.request('runtime.describe', {}) as any
      const missing = missingCapabilities(described)
      if (missing.length) {
        setStatus({ state: 'incompatible', detail: `${rec.name} lacks: ${missing.join(', ')}.` })
        return
      }
      rec.asleep = false
      setStatus({ state: 'ready' })
    } catch (error) {
      setStatus({ state: 'down', detail: sanitizeDetail(String((error as Error)?.message ?? error)) })
    }
  }

  client.on('event', (ev: GwEvent) => {
    if (ev.type === 'gateway.ready') void checkCompat()
    else if (ev.type === 'gateway.reconnecting') {
      openRequests.clear()
      setStatus({ state: 'reconnecting', detail: `Reconnecting to ${rec.name}…` })
    } else if (ev.type === 'gateway.start_timeout') {
      const reason = sanitizeDetail(String(ev.payload?.stderr_tail ?? '').trim().slice(-240))
      setStatus({ state: 'down', detail: reason || `Could not reach ${rec.name}` })
    }
    if (ev.type === 'request.cancel' && typeof ev.payload?.id === 'string') openRequests.delete(ev.payload.id)
    host.emitRemoteEvent(rec.id, ev)
  })

  client.on('request', (req: IncomingRequest) => {
    if (req.id && req.respond && req.method === 'clarify') {
      openRequests.set(req.id, req)
      host.emitRemoteEvent(rec.id, {
        type: 'clarify_batch.request',
        session_id: req.params?.session_id,
        payload: {
          request_id: req.id,
          questions: Array.isArray(req.params?.questions) ? req.params.questions : [],
          answers: req.params?.answers ?? null
        }
      })
      return
    }
    if (req.id && req.respond && INTERACTIVE_VALUE_PROMPTS.has(req.method)) {
      openRequests.set(req.id, req)
      host.emitRemoteEvent(rec.id, {
        type: 'server_prompt.request',
        session_id: req.params?.session_id,
        payload: { request_id: req.id, method: req.method, ...(req.params ?? {}) }
      })
      return
    }
    answerUnsupported(req, ev => host.emitRemoteEvent(rec.id, ev))
  })

  client.start()
  client.drain()

  return {
    instanceId: rec.id,
    status: () => status,
    request: async (method, params) => {
      if (status.state === 'incompatible') throw new Error(status.detail)
      const sendParams = method === 'prompt.submit' && client.clarifyBatch ? { ...params, clarify_batch: true } : params
      const timeout = method === 'session.mutate' && params.operation === 'compress' ? 660_000 : method === 'slash.exec' ? 600_000 : undefined
      return scrubSystemPrompt(await client.request(method, sendParams, timeout))
    },
    respondRequest: (requestId, result) => {
      const req = openRequests.get(requestId)
      if (!req?.respond) return false
      const sent = req.respond(result) !== false
      if (sent) openRequests.delete(requestId)
      return sent
    },
    searchSessions: async (query: string): Promise<SessionHit[]> => {
      const text = query.trim().slice(0, 200)
      if (!text) return []
      const bearer = await getBearer()
      const res = await fetch(`${rec.dashboardUrl}/api/sessions/search?q=${encodeURIComponent(text)}&limit=30`, {
        headers: { Authorization: `Bearer ${bearer}` },
        signal: AbortSignal.timeout(12_000)
      })
      if (!res.ok) return []
      const out = await res.json() as { results?: Array<Record<string, any>> }
      return (out.results ?? []).filter(r => typeof r?.session_id === 'string').map(r => ({
        session_id: r.session_id as string,
        title: typeof r.title === 'string' ? r.title : null,
        model: typeof r.model === 'string' ? r.model : null,
        snippet: String(r.snippet ?? '').replaceAll('>>>', '').replaceAll('<<<', '').replace(/\s+/g, ' ').trim().slice(0, 200),
        last_active: Number(r.last_active ?? r.session_started) || null
      }))
    },
    dispose: () => {
      openRequests.clear()
      client.kill('instance-switched')
    }
  }
}

/** Creates an adapter for a Home Network LAN Hermes `api_server` peer (`config.yaml` `bot_peers`). */
function createLanAdapter(
  rec: Extract<DiscoveredRecord, { kind: 'lan' }>,
  host: GatewayHost,
  onStateChange: (state: ConnStatus['state'], error?: string) => void
): RemoteGatewayAdapter {
  let status: ConnStatus = { state: 'connecting', detail: `Connecting to ${rec.name}…` }
  let disposed = false
  let peerKey = ''
  const activeStreams = new Map<string, { abort: AbortController; runId?: string }>()

  const setStatus = (next: ConnStatus) => {
    status = next
    host.emitRemoteStatus(rec.id, next)
    onStateChange(next.state, next.state === 'down' ? next.detail : undefined)
  }

  const ensureKey = async (): Promise<string> => {
    if (peerKey) return peerKey
    const k = await fetchPeerKeyForInstances(rec.envKey)
    if (!k) throw new Error(`No API key found for LAN peer "${rec.peerName}" (${rec.envKey}).`)
    peerKey = k
    return k
  }

  const lanFetch = async (path: string, opts: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<any> => {
    const key = await ensureKey()
    const headers: Record<string, string> = { Authorization: `Bearer ${key}` }
    let body: string | undefined
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(opts.body)
    }
    const res = await fetch(`${rec.url}${path}`, {
      method: opts.method ?? 'GET',
      headers,
      ...(body !== undefined ? { body } : {}),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000)
    })
    const txt = await res.text()
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${sanitizeDetail(txt.slice(0, 200))}`)
    return txt.trim() ? JSON.parse(txt) : {}
  }

  void (async () => {
    try {
      await ensureKey()
      await lanFetch('/api/sessions?limit=1', { timeoutMs: 4_000 })
      if (disposed) return
      rec.reachable = true
      setStatus({ state: 'ready' })
      host.emitRemoteEvent(rec.id, { type: 'gateway.ready', payload: {} })
    } catch (error) {
      if (disposed) return
      rec.reachable = false
      setStatus({ state: 'down', detail: `${rec.name} is offline or unreachable: ${sanitizeDetail(String((error as Error)?.message ?? error))}` })
    }
  })()

  return {
    instanceId: rec.id,
    status: () => status,
    request: async (method, params) => {
      if (method === 'session.list') {
        const isStored = params.scope === 'stored'
        if (!isStored) {
          // Live list: only sessions currently streaming from this window.
          return { sessions: [] }
        }
        const limit = Math.min(200, Math.max(1, Number(params.limit) || 100))
        const [visible, botChat] = await Promise.all([
          lanFetch(`/api/sessions?limit=${limit}`),
          lanFetch(`/api/sessions?limit=10&title=${encodeURIComponent(BOT_CHAT_TITLE)}&include_hidden=1`).catch(() => ({ data: [] }))
        ])
        const merged = new Map<string, ReturnType<typeof mapApiServerSession>>()
        for (const row of [...(botChat?.data ?? []), ...(visible?.data ?? [])]) {
          const mapped = mapApiServerSession(row)
          if (mapped.session_id) {
            mapped.running = activeStreams.has(mapped.session_id)
            merged.set(mapped.session_id, mapped)
          }
        }
        return { sessions: [...merged.values()] }
      }
      if (method === 'session.transcript') {
        const sid = encodeURIComponent(String(params.session_id ?? ''))
        const limit = Math.min(500, Math.max(1, Number(params.limit) || 200))
        const before = typeof params.before_cursor === 'string' && params.before_cursor ? `&before_cursor=${encodeURIComponent(params.before_cursor)}` : ''
        const res = await lanFetch(`/api/sessions/${sid}/messages?limit=${limit}&order=latest&include_compacted=1${before}`)
        const rows = Array.isArray(res?.data) ? res.data.map(mapApiServerMessage) : []
        return { rows, next_cursor: res?.pagination?.next_cursor ?? null }
      }
      if (method === 'session.create') {
        const created = await lanFetch('/api/sessions', {
          method: 'POST',
          body: {
            source: 'api_server',
            ...(typeof params.model === 'string' && params.model ? { model: params.model } : {}),
            ...(typeof params.provider === 'string' && params.provider ? { provider: params.provider } : {})
          }
        })
        const s = created?.session ?? created
        const sid = String(s?.id ?? s?.session_id ?? '')
        return {
          session_id: sid,
          subscription_id: `lan:${sid}`,
          revision: 1,
          execution_generation: 1,
          model: s?.model ?? '',
          provider: ''
        }
      }
      if (method === 'session.resume') {
        const sid = String(params.session_id ?? '')
        const res = await lanFetch(`/api/sessions/${encodeURIComponent(sid)}`)
        const s = res?.session ?? res
        return {
          session_id: sid,
          subscription_id: `lan:${sid}`,
          revision: 1,
          execution_generation: 1,
          running: activeStreams.has(sid),
          info: { model: s?.model ?? '', provider: '' }
        }
      }
      if (method === 'session.detach') return { ok: true }
      if (method === 'session.mutate') {
        const sid = encodeURIComponent(String(params.session_id ?? ''))
        const op = String(params.operation ?? '')
        const payload = (params.payload && typeof params.payload === 'object' ? params.payload : {}) as Record<string, unknown>
        if (op === 'rename') {
          await lanFetch(`/api/sessions/${sid}`, { method: 'PATCH', body: { title: String(payload.title ?? '') } })
          host.emitRemoteEvent(rec.id, { type: 'sessions.changed', payload: {} })
          return { ok: true, revision: 1, execution_generation: 1 }
        }
        if (op === 'delete') {
          await lanFetch(`/api/sessions/${sid}`, { method: 'DELETE' })
          host.emitRemoteEvent(rec.id, { type: 'sessions.changed', payload: {} })
          return { ok: true, revision: 1, execution_generation: 1 }
        }
        if (op === 'pin' || op === 'unpin') {
          await lanFetch(`/api/sessions/${sid}`, { method: 'PATCH', body: { pinned: op === 'pin' } })
          host.emitRemoteEvent(rec.id, { type: 'sessions.changed', payload: {} })
          return { ok: true, revision: 1, execution_generation: 1 }
        }
        throw new Error(`LAN peer "${rec.name}" does not support "${op}" over api_server`)
      }
      if (method === 'prompt.submit') {
        const sid = String(params.session_id ?? '')
        const text = String(params.text ?? '')
        const subId = String(params.submission_id ?? randomUUID())
        const key = await ensureKey()
        const abort = new AbortController()
        const track: { abort: AbortController; runId?: string } = { abort }
        activeStreams.set(sid, track)
        void (async () => {
          const chunks: string[] = []
          try {
            host.emitRemoteEvent(rec.id, { type: 'message.start', session_id: sid, payload: { submission_id: subId } })
            const res = await fetch(`${rec.url}/api/sessions/${encodeURIComponent(sid)}/chat/stream`, {
              method: 'POST',
              headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ message: text }),
              signal: abort.signal
            })
            if (!res.ok || !res.body) {
              const errTxt = await res.text().catch(() => `HTTP ${res.status}`)
              throw new Error(sanitizeDetail(errTxt.slice(0, 240)))
            }
            let completed = false
            for await (const frame of readSseStream(res.body)) {
              const d = (frame.data && typeof frame.data === 'object' ? frame.data : {}) as Record<string, any>
              if (typeof d.run_id === 'string' && !track.runId) track.runId = d.run_id
              if (frame.event === 'assistant.delta' && typeof d.delta === 'string') {
                chunks.push(d.delta)
                host.emitRemoteEvent(rec.id, { type: 'message.delta', session_id: sid, payload: { delta: d.delta } })
              } else if (frame.event === 'tool.progress' && typeof d.delta === 'string') {
                host.emitRemoteEvent(rec.id, { type: 'reasoning.delta', session_id: sid, payload: { delta: d.delta } })
              } else if (frame.event === 'tool.started') {
                host.emitRemoteEvent(rec.id, { type: 'tool.start', session_id: sid, payload: { name: d.tool_name, args: d.args, call_id: d.tool_call_id } })
              } else if (frame.event === 'tool.completed' || frame.event === 'tool.failed') {
                host.emitRemoteEvent(rec.id, { type: 'tool.complete', session_id: sid, payload: { name: d.tool_name, preview: d.preview, error: frame.event === 'tool.failed', call_id: d.tool_call_id } })
              } else if (frame.event === 'assistant.completed') {
                completed = true
                const content = typeof d.content === 'string' ? d.content : chunks.join('')
                host.emitRemoteEvent(rec.id, { type: 'message.complete', session_id: sid, payload: { content, status: 'completed', submission_id: subId } })
                host.emitRemoteEvent(rec.id, { type: 'sessions.changed', payload: {} })
              } else if (frame.event === 'error') {
                completed = true
                host.emitRemoteEvent(rec.id, { type: 'error', session_id: sid, payload: { message: String(d.message ?? 'LAN peer turn failed') } })
              }
            }
            if (!completed && !abort.signal.aborted) {
              host.emitRemoteEvent(rec.id, { type: 'message.complete', session_id: sid, payload: { content: chunks.join(''), status: 'completed', submission_id: subId } })
              host.emitRemoteEvent(rec.id, { type: 'sessions.changed', payload: {} })
            }
          } catch (error) {
            if (!disposed && !abort.signal.aborted) {
              host.emitRemoteEvent(rec.id, { type: 'error', session_id: sid, payload: { message: sanitizeDetail(String((error as Error)?.message ?? error)) } })
            } else if (abort.signal.aborted) {
              host.emitRemoteEvent(rec.id, { type: 'message.complete', session_id: sid, payload: { content: chunks.join(''), status: 'cancelled', submission_id: subId } })
            }
          } finally {
            activeStreams.delete(sid)
          }
        })()
        return { status: 'started', admission_id: subId, session_id: sid }
      }
      if (method === 'session.interrupt') {
        const sid = String(params.session_id ?? '')
        const active = activeStreams.get(sid)
        if (active) {
          active.abort.abort()
          if (active.runId) {
            void lanFetch(`/v1/runs/${encodeURIComponent(active.runId)}/stop`, { method: 'POST', body: {} }).catch(() => {})
          }
        }
        return { ok: true }
      }
      if (method === 'model.options') {
        const models = await lanFetch('/v1/models').catch(() => ({ data: [] }))
        const list = Array.isArray(models?.data) ? models.data.map((m: any) => String(m?.id ?? '')).filter(Boolean) : []
        return { providers: [], model: list[0] ?? '', provider: '' }
      }
      if (method === 'delegation.status') return { active: [] }
      if (method === 'cron.manage') return { jobs: [] }
      if (method === 'commands.catalog') return { commands: [], skills: [] }
      if (method === 'session.control.read') return { control: null }
      if (method === 'config.get') return { value: 'queue' }
      return {}
    },
    respondRequest: () => false,
    searchSessions: async () => [],
    dispose: () => {
      disposed = true
      for (const s of activeStreams.values()) s.abort.abort()
      activeStreams.clear()
    }
  }
}

/** Sends a one-shot fast direct message to a remote instance's canonical Bot Chat without switching the active view. */
async function quickSendToInstance(rec: DiscoveredRecord, message: string, version: string): Promise<{ ok: boolean; reply?: string; sessionId?: string; error?: string }> {
  const body = message.trim()
  if (!body) return { ok: false, error: 'Message is empty' }
  if (rec.kind === 'local') return { ok: false, error: 'Use the chat box directly for This device' }

  if (rec.kind === 'lan') {
    const key = await fetchPeerKeyForInstances(rec.envKey)
    if (!key) return { ok: false, error: `No API key configured for ${rec.name} (${rec.envKey})` }
    const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }
    const listRes = await fetch(`${rec.url}/api/sessions?limit=20&title=${encodeURIComponent(BOT_CHAT_TITLE)}&include_hidden=1`, { headers, signal: AbortSignal.timeout(10_000) })
    if (!listRes.ok) return { ok: false, error: `Could not reach ${rec.name} (HTTP ${listRes.status})` }
    const listed = await listRes.json() as { data?: Array<{ id?: string; title?: string }> }
    let sid = listed.data?.find(s => (s.title ?? '').trim() === BOT_CHAT_TITLE)?.id
    if (!sid) {
      const cr = await fetch(`${rec.url}/api/sessions`, { method: 'POST', headers, body: JSON.stringify({ title: BOT_CHAT_TITLE, source: 'bot_peer_dm' }), signal: AbortSignal.timeout(10_000) })
      if (!cr.ok) return { ok: false, error: `Could not open Bot Chat on ${rec.name} (HTTP ${cr.status})` }
      const cj = await cr.json() as { session?: { id?: string }; id?: string }
      sid = cj.session?.id ?? cj.id
    }
    if (!sid) return { ok: false, error: `Could not resolve Bot Chat on ${rec.name}` }
    const chatRes = await fetch(`${rec.url}/api/sessions/${encodeURIComponent(sid)}/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ message: body }),
      signal: AbortSignal.timeout(180_000)
    })
    if (!chatRes.ok) return { ok: false, error: `${rec.name} returned HTTP ${chatRes.status}` }
    const out = await chatRes.json() as { message?: { content?: string }; session_id?: string }
    rec.reachable = true
    return { ok: true, reply: out.message?.content ?? '', sessionId: out.session_id ?? sid }
  }

  // Nous Cloud quick send: wakes container on demand, submits into canonical Bot Chat, returns reply, then closes WS cleanly.
  const getBearer = (rejected?: string) => mintCloudBearer(rec.machineId, rec.accountId, rejected)
  const client = new GatewayClient({
    connect: () => mintCloudWsGrant(rec, getBearer),
    source: 'gui',
    replySurface: 'desktop',
    client: { name: 'hermes-workstation', version },
    startupTimeoutMs: 35_000
  })
  try {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`Timed out connecting to ${rec.name}`)), 35_000)
      client.on('event', (ev: GwEvent) => {
        if (ev.type === 'gateway.ready') { clearTimeout(t); resolve() }
        else if (ev.type === 'gateway.start_timeout') { clearTimeout(t); reject(new Error(String(ev.payload?.stderr_tail || `Could not wake ${rec.name}`))) }
      })
      client.start()
      client.drain()
    })
    const listed = await client.request<{ sessions?: Array<{ id?: string; session_id?: string; resolved_id?: string; title?: string }> }>('session.list', { title: BOT_CHAT_TITLE, include_hidden: true, limit: 20 })
    const bot = (listed?.sessions ?? []).find(s => (s.title ?? '').trim() === BOT_CHAT_TITLE)
    let sid: string
    if (bot) {
      const resumed = await client.request<{ session_id: string }>('session.resume', { session_id: bot.resolved_id ?? bot.session_id ?? bot.id, omit_messages: true })
      sid = resumed.session_id
    } else {
      const created = await client.request<{ session_id: string }>('session.create', { title: BOT_CHAT_TITLE, hidden: true })
      sid = created.session_id
    }
    const subId = `ws-quick-${randomUUID().slice(0, 12)}`
    const replyPromise = new Promise<string>((resolve, reject) => {
      const chunks: string[] = []
      const timer = setTimeout(() => resolve(chunks.join('').trim() || 'Delivered (still working on cloud instance).'), 150_000)
      client.on('event', (ev: GwEvent) => {
        if (ev.session_id && ev.session_id !== sid) return
        if (ev.type === 'message.delta' && typeof ev.payload?.delta === 'string') chunks.push(ev.payload.delta)
        else if (ev.type === 'message.complete') {
          clearTimeout(timer)
          const content = typeof ev.payload?.content === 'string' && ev.payload.content.trim() ? ev.payload.content : chunks.join('')
          resolve(content.trim())
        } else if (ev.type === 'error') {
          clearTimeout(timer)
          reject(new Error(String(ev.payload?.message ?? 'Cloud turn failed')))
        }
      })
    })
    await client.request('prompt.submit', { session_id: sid, text: body, submission_id: subId })
    const reply = await replyPromise
    rec.asleep = false
    rec.status = 'RUNNING'
    return { ok: true, reply, sessionId: sid }
  } catch (error) {
    return { ok: false, error: sanitizeDetail(String((error as Error)?.message ?? error)) }
  } finally {
    client.kill('quick-send-done')
  }
}

export interface InstancesController {
  discover(force?: boolean): Promise<InstancesSnapshot>
  select(id: string): Promise<{ ok: boolean; activeId: string; error?: string }>
  disconnectRemote(): void
  getSnapshot(): InstancesSnapshot
}

/** Wires main-window-only Hermes Instance discovery, live switching (Nous Cloud + Home LAN), and quick Bot Chat messaging. */
export function registerInstancesIpc(
  ipcMain: Pick<IpcMain, 'handle'>,
  getWindow: () => BrowserWindow | null,
  host: GatewayHost,
  version: string
): InstancesController {
  const fromWindow = (event: IpcMainInvokeEvent) => {
    const win = getWindow()
    if (!win || win.isDestroyed() || event.sender !== win.webContents) {
      throw new Error('action is for the workstation window only')
    }
  }

  let records: DiscoveredRecord[] = [{ kind: 'local', id: 'local', name: 'This device', detail: 'Local workstation' }]
  let activeRemoteState: ConnStatus['state'] | null = null
  let activeRemoteError: string | undefined
  let inflight: Promise<InstancesSnapshot> | null = null
  const busyIds = new Set<string>()

  const currentSnapshot = (): InstancesSnapshot =>
    toPublicSnapshot(records, host.getActiveInstanceId?.() ?? 'local', host.getLocalStatus?.().state ?? 'ready', activeRemoteState, activeRemoteError, busyIds)

  const broadcast = () => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send('instances:changed', currentSnapshot())
  }

  const probeLan = async (url: string, timeoutMs = LAN_HEALTH_TIMEOUT_MS): Promise<boolean> => {
    try {
      const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(timeoutMs) })
      return res.ok
    } catch {
      return false
    }
  }

  const discover = async (force = false): Promise<InstancesSnapshot> => {
    if (inflight && !force) return inflight
    const job = (async () => {
      const next: DiscoveredRecord[] = [{ kind: 'local', id: 'local', name: 'This device', detail: 'Local workstation' }]

      // 1. Nous Cloud machines from local gateway (never wakes sleeping cloud instances).
      let cloud: Array<Extract<DiscoveredRecord, { kind: 'cloud' }>> = []
      try {
        const body = force
          ? await hermesFetchJson('/api/cloud/machines/refresh', { method: 'POST', body: {}, timeoutMs: 22_000 })
          : await hermesFetchJson('/api/cloud/machines', { timeoutMs: 8_000 })
        cloud = parseCloudMachines(body)
      } catch {
        cloud = []
      }

      // Fallback to peerlink/cloud_peers.json if local gateway did not list a registered cloud peer.
      try {
        const raw = await readFile(join(hermesHome(), 'peerlink', 'cloud_peers.json'), 'utf8')
        const parsed = JSON.parse(raw) as Record<string, { agent_id?: string; url?: string; note?: string }>
        for (const [peerName, entry] of Object.entries(parsed ?? {})) {
          const mid = typeof entry?.agent_id === 'string' ? entry.agent_id.trim() : ''
          const url = typeof entry?.url === 'string' ? entry.url.replace(/\/+$/, '') : ''
          if (!mid || !isAllowedCloudUrl(url)) continue
          const existing = cloud.find(c => c.machineId === mid)
          if (existing) {
            if (!existing.note && typeof entry?.note === 'string') existing.note = entry.note
            continue
          }
          cloud.push({
            kind: 'cloud',
            id: `cloud:${mid}`,
            name: peerName,
            machineId: mid,
            accountId: '',
            dashboardUrl: url,
            status: 'UNKNOWN',
            asleep: true,
            health: 'UNKNOWN',
            detail: 'Nous Cloud',
            note: typeof entry?.note === 'string' ? entry.note : undefined
          })
        }
      } catch { /* no cloud_peers.json */ }

      next.push(...cloud)

      // 2. Home-network LAN peers from config.yaml `bot_peers`, probed in parallel with a 4 s cap (covers cold Windows .local mDNS).
      try {
        const cfgText = await readFile(join(hermesHome(), 'config.yaml'), 'utf8')
        const peers = parseBotPeersYaml(cfgText)
        const probed = await Promise.all(peers.map(async p => ({
          ...p,
          reachable: await probeLan(p.url)
        })))
        for (const p of probed) {
          next.push({
            kind: 'lan',
            id: `lan:${p.peerName}`,
            name: p.peerName,
            peerName: p.peerName,
            url: p.url,
            envKey: peerKeyEnvName(p.peerName),
            detail: 'Home network',
            note: p.note,
            reachable: p.reachable
          })
        }
      } catch { /* no config.yaml or no bot_peers */ }

      records = next
      const snap = currentSnapshot()
      broadcast()
      return snap
    })().finally(() => { if (inflight === job) inflight = null })
    inflight = job
    return job
  }

  const select = async (id: string): Promise<{ ok: boolean; activeId: string; error?: string }> => {
    const targetId = typeof id === 'string' ? id.trim() : 'local'
    if (targetId === 'local' || !targetId) {
      activeRemoteState = null
      activeRemoteError = undefined
      host.setRemoteAdapter?.(null)
      broadcast()
      return { ok: true, activeId: 'local' }
    }
    if ((host.getActiveInstanceId?.() ?? 'local') === targetId && host.getRemoteAdapter?.()) {
      return { ok: true, activeId: targetId }
    }
    let rec = records.find(r => r.id === targetId)
    if (!rec) {
      await discover(false)
      rec = records.find(r => r.id === targetId)
    }
    if (!rec || rec.kind === 'local') {
      return { ok: false, activeId: host.getActiveInstanceId?.() ?? 'local', error: `Instance "${targetId}" was not found.` }
    }
    activeRemoteState = 'connecting'
    activeRemoteError = undefined
    const onStateChange = (state: ConnStatus['state'], error?: string) => {
      if ((host.getActiveInstanceId?.() ?? 'local') !== rec!.id) return
      activeRemoteState = state
      activeRemoteError = error
      if (state === 'ready') {
        if (rec!.kind === 'lan') rec!.reachable = true
        else if (rec!.kind === 'cloud') { rec!.asleep = false; rec!.status = 'RUNNING' }
      }
      broadcast()
    }
    const adapter = rec.kind === 'cloud'
      ? createCloudAdapter(rec, host, version, onStateChange)
      : createLanAdapter(rec, host, onStateChange)
    host.setRemoteAdapter?.(adapter)
    broadcast()
    return { ok: true, activeId: rec.id }
  }

  const wake = async (id: string): Promise<{ ok: boolean; state?: HermesInstance['state']; error?: string }> => {
    const targetId = String(id ?? '').trim()
    let rec = records.find(r => r.id === targetId)
    if (!rec) { await discover(false); rec = records.find(r => r.id === targetId) }
    if (!rec) return { ok: false, error: `Instance "${targetId}" was not found.` }
    if (rec.kind === 'local') {
      await discover(true)
      return { ok: true, state: 'online' }
    }
    busyIds.add(rec.id)
    broadcast()
    try {
      if (rec.kind === 'lan') {
        const reachable = await probeLan(rec.url, LAN_CHECK_TIMEOUT_MS)
        rec.reachable = reachable
        return reachable
          ? { ok: true, state: 'online' }
          : { ok: false, state: 'offline', error: `${rec.name} did not respond on ${hostSummary(rec.url)}.` }
      }
      // Nous Cloud wake: mint agent bearer and poll /api/status through cold-boot 502/503/504 until running.
      let bearer = await mintCloudBearer(rec.machineId, rec.accountId)
      let lastErr = `${rec.name} did not wake up`
      for (let attempt = 0; attempt < 7; attempt++) {
        let res: Response
        try {
          res = await fetch(`${rec.dashboardUrl}/api/status`, {
            headers: { Authorization: `Bearer ${bearer}` },
            signal: AbortSignal.timeout(20_000)
          })
        } catch (error) {
          lastErr = sanitizeDetail(String((error as Error)?.message ?? error))
          await sleep(1_800)
          continue
        }
        if (res.status === 401 && attempt < 2) {
          bearer = await mintCloudBearer(rec.machineId, rec.accountId, bearer)
          continue
        }
        if (res.status === 502 || res.status === 503 || res.status === 504) {
          lastErr = `${rec.name} is still waking up (HTTP ${res.status})`
          await sleep(2_000)
          continue
        }
        if (res.ok) {
          rec.asleep = false
          rec.status = 'RUNNING'
          rec.health = 'HEALTHY'
          return { ok: true, state: 'online' }
        }
        lastErr = `${rec.name} returned HTTP ${res.status}`
        break
      }
      return { ok: false, state: rec.asleep ? 'asleep' : 'offline', error: lastErr }
    } catch (error) {
      return { ok: false, error: sanitizeDetail(String((error as Error)?.message ?? error)) }
    } finally {
      busyIds.delete(rec.id)
      broadcast()
    }
  }

  const disconnectRemote = () => {
    if ((host.getActiveInstanceId?.() ?? 'local') === 'local') return
    activeRemoteState = null
    activeRemoteError = undefined
    host.setRemoteAdapter?.(null)
    broadcast()
  }

  ipcMain.handle('instances:list', (event, force?: unknown) => { fromWindow(event); return discover(force === true) })
  ipcMain.handle('instances:select', (event, id: unknown) => { fromWindow(event); return select(String(id ?? 'local')) })
  ipcMain.handle('instances:wake', (event, id: unknown) => { fromWindow(event); return wake(String(id ?? '')) })
  ipcMain.handle('instances:quick-send', async (event, id: unknown, message: unknown) => {
    fromWindow(event)
    const targetId = String(id ?? '')
    let rec = records.find(r => r.id === targetId)
    if (!rec) { await discover(false); rec = records.find(r => r.id === targetId) }
    if (!rec) return { ok: false, error: `Instance "${targetId}" was not found.` }
    const res = await quickSendToInstance(rec, String(message ?? ''), version)
    if (res.ok) broadcast()
    return res
  })

  return { discover, select, disconnectRemote, getSnapshot: currentSnapshot }
}
