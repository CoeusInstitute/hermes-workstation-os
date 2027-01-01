import { type BrowserWindow, ipcMain } from 'electron'
import { GatewayClient } from '@hermes/shared/node/gateway-client'
import { isAllowedMethod } from '../shared/used-contract'
import type { ConnStatus, GwEvent, SessionHit } from '../shared/types'
import { attach, missingCapabilities } from './attach'
import { answerUnsupported, needsPerson, type IncomingRequest } from './serverRequests'

/** Scrubs Hermes's full ~60 KB system prompt (memory + user profile) out of any event payload or RPC result (PLAN D11). */
export function scrubSystemPrompt<T>(value: T): T {
  if (!value || typeof value !== 'object') return value
  const rec = value as Record<string, unknown>
  let out: Record<string, unknown> | null = null
  if ('system_prompt' in rec && rec.system_prompt) {
    out = { ...rec, system_prompt: undefined }
  }
  if (rec.info && typeof rec.info === 'object' && 'system_prompt' in (rec.info as Record<string, unknown>) && (rec.info as Record<string, unknown>).system_prompt) {
    const info = { ...(rec.info as Record<string, unknown>), system_prompt: undefined }
    out = { ...(out ?? rec), info }
  }
  return (out ?? value) as T
}

export interface RemoteGatewayAdapter {
  readonly instanceId: string
  status(): ConnStatus
  request(method: string, params: Record<string, unknown>): Promise<unknown>
  respondRequest(requestId: string, result: Record<string, unknown>): boolean | Promise<boolean>
  searchSessions?(query: string): Promise<SessionHit[]>
  dispose(): void
}

export interface GatewayHost extends GatewayClient {
  /** Routes renderer `gw:*` IPC to a remote instance adapter (`null` returns instantly to the always-warm local gateway). */
  setRemoteAdapter(adapter: RemoteGatewayAdapter | null): void
  getRemoteAdapter(): RemoteGatewayAdapter | null
  getActiveInstanceId(): string
  getLocalStatus(): ConnStatus
  emitRemoteEvent(instanceId: string, event: GwEvent): void
  emitRemoteStatus(instanceId: string, next: ConnStatus): void
}

export function startGateway(
  getWindow: () => BrowserWindow | null,
  version: string,
  desktopRunning: () => Promise<boolean> = async () => true,
  onRestart?: () => void
): GatewayHost {
  const gw = new GatewayClient({ connect: attach, source: 'gui', replySurface: 'desktop', client: { name: 'hermes-workstation', version } })
  let localStatus: ConnStatus = { state: 'connecting' }
  let remote: RemoteGatewayAdapter | null = null
  let readyBefore = false
  let dropped = false
  let lastInstanceId: string | null = null
  const send = (channel: string, value: unknown) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, value)
  }
  const setLocalStatus = (next: ConnStatus) => {
    localStatus = next
    if (!remote) send('gw:status', next)
  }
  // Trust boundary: only the app window drives the gateway; a page that ever got the bridge must not.
  const fromWindow = (event: { sender: unknown }) => {
    const win = getWindow()
    if (!win || win.isDestroyed() || event.sender !== win.webContents) throw new Error('action is for the workstation window only')
  }

  const checkCompatibility = async () => {
    try {
      const described = await gw.request('runtime.describe', {}) as any
      const missing = missingCapabilities(described)
      if (missing.length) {
        setLocalStatus({ state: 'incompatible', detail: `This Hermes version lacks: ${missing.join(', ')}. Update Hermes, or use native Hermes Desktop.` })
        return
      }
      const instanceId = typeof described?.instance_id === 'string' && described.instance_id ? described.instance_id : null
      const restarted = readyBefore && (dropped || Boolean(instanceId && lastInstanceId && instanceId !== lastInstanceId))
      readyBefore = true
      dropped = false
      if (instanceId) lastInstanceId = instanceId
      // Bust main-process catalogues and stale HTTP tickets before telling the renderer the restarted gateway is ready.
      if (restarted) onRestart?.()
      setLocalStatus({ state: 'ready' })
    } catch (error) {
      setLocalStatus({ state: 'down', detail: String((error as Error)?.message ?? error) })
    }
  }

  const openRequests = new Map<string, IncomingRequest>()
  // The gateway settles a request on the FIRST response from any viewer, a decline included. Native Desktop may be showing the same
  // session, so a decline waits this long for Desktop to answer (or for request.cancel) before it is sent.
  // With no native Desktop running nobody else can answer, so the decline goes at once (the answer is read at most every 10 s;
  // until the first one is in, it waits).
  const DECLINE_GRACE_MS = 2000
  const PERSON_GRACE_MS = 120_000 // a prompt a person answers in Desktop (a theme pick, a setup step) takes the user longer than a bridge takes Desktop
  const desktop = { at: 0, running: true }
  const desktopNow = () => {
    if (Date.now() - desktop.at > 10_000) { desktop.at = Date.now(); void desktopRunning().then(running => { desktop.running = running }, () => { desktop.running = true }) }
    return desktop.running
  }
  const held = new Map<string, ReturnType<typeof setTimeout>>()
  const release = (id: string) => { clearTimeout(held.get(id)); held.delete(id) }
  const declineAfterGrace = (request: IncomingRequest) => {
    const decline = () => answerUnsupported(request, event => { if (!remote) send('gw:event', event) })
    const id = request.id
    if (!id || !desktopNow()) return decline()
    release(id)
    held.set(id, setTimeout(() => { held.delete(id); decline() }, needsPerson(request.method) ? PERSON_GRACE_MS : DECLINE_GRACE_MS))
  }
  const INTERACTIVE_VALUE_PROMPTS = new Set(['secret', 'sudo', 'vault.code', 'vault.save_login', 'vault.unlock_prompt'])

  gw.on('event', (event: GwEvent) => {
    if (event.type === 'gateway.ready') { void checkCompatibility(); desktopNow() }
    if (event.type === 'gateway.reconnecting') { dropped = true; openRequests.clear(); for (const id of [...held.keys()]) release(id); setLocalStatus({ state: 'reconnecting' }) }
    if (event.type === 'gateway.start_timeout') {
      dropped = true
      const reason = String(event.payload?.stderr_tail ?? '').trim().slice(-300)
      // Hermes fences the gateway while an update owns the install; the client retries by itself, so this is not a failure.
      setLocalStatus(/update_paused/.test(reason)
        ? { state: 'reconnecting', detail: 'Hermes is updating. This window reconnects by itself.' }
        : { state: 'down', detail: reason || 'The Hermes gateway did not start. Check with: hermes gateway status' })
    }
    if (event.type === 'request.cancel' && typeof event.payload?.id === 'string') {
      openRequests.delete(event.payload.id)
      release(event.payload.id)
    }
    // session.info (and any future event) may carry the whole system prompt (~60 KB); scrub it in main.
    if (event.payload && typeof event.payload === 'object') {
      const clean = scrubSystemPrompt(event.payload)
      if (clean !== event.payload) event = { ...event, payload: clean }
    }
    if (!remote) send('gw:event', event)
  })

  // Handle interactive human server requests natively (clarify batch, secret, sudo, vault prompts) so turns never stall waiting on native Desktop.
  gw.on('request', (request: IncomingRequest) => {
    if (request.id && request.respond && request.method === 'clarify') {
      openRequests.set(request.id, request)
      if (!remote) {
        send('gw:event', {
          type: 'clarify_batch.request',
          session_id: request.params?.session_id,
          payload: {
            request_id: request.id,
            questions: Array.isArray(request.params?.questions) ? request.params.questions : [],
            answers: request.params?.answers ?? null
          }
        })
      }
      return
    }
    if (request.id && request.respond && INTERACTIVE_VALUE_PROMPTS.has(request.method)) {
      openRequests.set(request.id, request)
      if (!remote) {
        send('gw:event', {
          type: 'server_prompt.request',
          session_id: request.params?.session_id,
          payload: {
            request_id: request.id,
            method: request.method,
            ...(request.params ?? {})
          }
        })
      }
      return
    }
    declineAfterGrace(request)
  })

  const respondRequest = (event: { sender: unknown }, requestId: unknown, result: unknown) => {
    fromWindow(event)
    if (typeof requestId !== 'string') return false
    const clean = (result && typeof result === 'object' ? result : {}) as Record<string, unknown>
    if (remote) return remote.respondRequest(requestId, clean)
    const req = openRequests.get(requestId)
    if (!req?.respond) return false
    // Settle only when a frame reached an open socket; on a dropped socket keep the entry (until retry or reconnect replay) and return false so the card stays up.
    const sent = req.respond(clean) !== false
    if (sent) openRequests.delete(requestId)
    return sent
  }
  ipcMain.handle('gw:clarify-respond', respondRequest)
  ipcMain.handle('gw:server-respond', respondRequest)

  const rpcTimeout = (method: string, base: Record<string, unknown>): number | undefined => {
    if (method === 'session.mutate' && base.operation === 'compress') return 660_000
    if (method === 'slash.exec') return 600_000
    // Hermes takes the answer for as long as it waits (`approvals.timeout`, 300 s), and a long stream can hold the socket for minutes.
    if (method === 'approval.respond') return 330_000
    return undefined
  }

  // Trust boundary: the renderer may only call methods listed in used-contract.ts, and never while incompatible.
  ipcMain.handle('gw:request', async (event, method: unknown, params: unknown) => {
    fromWindow(event)
    if (typeof method !== 'string' || !isAllowedMethod(method)) throw new Error(`method not allowed: ${String(method)}`)
    const base = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
    if (remote) {
      try {
        return scrubSystemPrompt(await remote.request(method, base))
      } catch (error) {
        const e = error as { message?: string; code?: number; data?: unknown }
        throw new Error(JSON.stringify({ gw: { message: e.message ?? String(error), code: e.code, data: e.data } }))
      }
    }
    if (localStatus.state === 'incompatible') throw new Error(localStatus.detail)
    try {
      const sendParams = method === 'prompt.submit' && gw.clarifyBatch ? { ...base, clarify_batch: true } : base
      // Long-running RPCs (compression, interactive plugin slash commands) outlast the 120 s default.
      // Scrub system_prompt from RPC responses (session.resume, compress, branch) just like events (PLAN D11).
      return scrubSystemPrompt(await gw.request(method, sendParams, rpcTimeout(method, base)))
    } catch (error) {
      // Custom error fields do not survive IPC; the preload parses this JSON back (revision conflicts carry data).
      const e = error as { message?: string; code?: number; data?: unknown }
      throw new Error(JSON.stringify({ gw: { message: e.message ?? String(error), code: e.code, data: e.data } }))
    }
  })
  ipcMain.handle('gw:status', event => { fromWindow(event); return remote ? remote.status() : localStatus })
  // A change to credentials, so not in the window's method list: it names a provider and a profile, nothing else.
  const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i
  ipcMain.handle('gw:auth-refresh', async (event, provider: unknown, profile: unknown) => {
    fromWindow(event)
    if (typeof provider !== 'string' || !NAME.test(provider) || (profile != null && (typeof profile !== 'string' || !NAME.test(profile)))) throw new Error('unknown provider or profile')
    const params = { provider, ...(profile ? { profile } : {}) }
    if (remote) return remote.request('provider.auth.refresh', params)
    if (localStatus.state === 'incompatible') throw new Error(localStatus.detail)
    return gw.request('provider.auth.refresh', params)
  })

  gw.start()
  gw.drain()

  const host = gw as GatewayHost
  host.setRemoteAdapter = (adapter: RemoteGatewayAdapter | null) => {
    if (remote === adapter) return
    const prev = remote
    remote = adapter
    if (prev) {
      try { prev.dispose() } catch { /* ignore */ }
    }
    send('gw:status', remote ? remote.status() : localStatus)
  }
  host.getRemoteAdapter = () => remote
  host.getActiveInstanceId = () => remote?.instanceId ?? 'local'
  host.getLocalStatus = () => localStatus
  host.emitRemoteEvent = (instanceId: string, event: GwEvent) => {
    if (remote?.instanceId !== instanceId) return
    if (event.payload && typeof event.payload === 'object') {
      const clean = scrubSystemPrompt(event.payload)
      if (clean !== event.payload) event = { ...event, payload: clean }
    }
    send('gw:event', event)
  }
  host.emitRemoteStatus = (instanceId: string, next: ConnStatus) => {
    if (remote?.instanceId !== instanceId) return
    send('gw:status', next)
  }
  return host
}
