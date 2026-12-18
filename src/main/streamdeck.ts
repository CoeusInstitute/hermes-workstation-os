import { randomBytes } from 'node:crypto'
import type { BrowserWindow, IpcMain, IpcMainEvent } from 'electron'
import {
  isStreamDeckCommand,
  type StreamDeckAck,
  type StreamDeckCommand,
  type StreamDeckPhase,
  type StreamDeckState,
  type StreamDeckSub,
  type StreamDeckUsage
} from '../shared/streamdeck'

/**
 * Optional main-process bridge to a local Elgato Stream Deck WebSocket plugin (ws://127.0.0.1:47321).
 *
 * Lives in main so the renderer's CSP stays untouched (no loopback WebSocket from the page), no web Origin
 * header is sent, window focus events come straight from Electron, and only allowlisted status metadata and
 * the four Stream Deck commands (`dictate`, `stop`, `send`, `newchat`) cross the socket.
 *
 * Disabled by default so users without a local Stream Deck plugin incur zero background reconnect traffic.
 * Set `HERMES_WORKSTATION_STREAMDECK=1` or `HERMES_STREAMDECK_URL=ws://127.0.0.1:<port>/hermes` to enable.
 */

export const STREAMDECK_PORT = 47321
const RECONNECT_MS = 3000
const COMMAND_TIMEOUT_MS = 14_000

const PHASES = new Set<StreamDeckPhase>([
  'idle', 'waiting', 'thinking', 'tool', 'writing', 'formatting', 'compressing',
  'retrying', 'adjusting', 'resuming', 'verifying', 'sampling', 'merging', 'expanding'
])
const DICTATION = new Set(['idle', 'recording', 'transcribing'] as const)
const USAGE_KEYS: Array<keyof StreamDeckUsage> = [
  'context_percent', 'context_used', 'context_max', 'cost_usd', 'calls', 'avg_tps', 'cache_hit_pct', 'compressions'
]

/** Active Hermes profile name for Stream Deck's state.db lookup (`default` for the root home dir). */
export function profileName(home: string): string {
  const m = /[\\/]profiles[\\/]([^\\/]+)[\\/]?$/i.exec(home.trim())
  return m?.[1] || 'default'
}

/** Loopback Stream Deck bridge URL, or null when disabled (opt-in via env var so installs without a deck stay silent). */
export function streamDeckUrl(isPackaged: boolean, env: Record<string, string | undefined> = process.env): string | null {
  const override = env.HERMES_STREAMDECK_URL?.trim()
  if (override) {
    try {
      const u = new URL(override)
      if (u.protocol === 'ws:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && u.port) return u.toString()
    } catch { /* ignore invalid override */ }
    return null
  }
  if (env.HERMES_WORKSTATION_STREAMDECK === '1') {
    return `ws://127.0.0.1:${STREAMDECK_PORT}/hermes?client=${isPackaged ? 'workstation' : 'workstation-dev'}`
  }
  return null
}

const strOrNull = (v: unknown, max = 200): string | null => (typeof v === 'string' && v ? v.slice(0, max) : null)

/** Whitelists only the metadata fields the Stream Deck bridge consumes so chat text or stray fields never leave main. */
export function sanitizeState(raw: unknown, profile: string): StreamDeckState | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const phase = typeof r.phase === 'string' && PHASES.has(r.phase as StreamDeckPhase) ? (r.phase as StreamDeckPhase) : 'idle'
  const dictation = typeof r.dictation === 'string' && DICTATION.has(r.dictation as 'idle' | 'recording' | 'transcribing')
    ? (r.dictation as 'idle' | 'recording' | 'transcribing')
    : 'idle'
  const rawTool = r.tool && typeof r.tool === 'object' ? (r.tool as { name?: unknown }).name : null
  const tool = typeof rawTool === 'string' && rawTool ? { name: rawTool.slice(0, 120) } : null

  let usage: StreamDeckUsage | null = null
  if (r.usage && typeof r.usage === 'object') {
    const u = r.usage as Record<string, unknown>
    const out: StreamDeckUsage = {}
    for (const k of USAGE_KEYS) if (typeof u[k] === 'number' && Number.isFinite(u[k])) out[k] = u[k]
    if (Object.keys(out).length > 0) usage = out
  }

  const subagents: StreamDeckSub[] = Array.isArray(r.subagents)
    ? r.subagents.slice(0, 32).flatMap((item): StreamDeckSub[] => {
        if (!item || typeof item !== 'object') return []
        const s = item as Record<string, unknown>
        if (typeof s.id !== 'string' || !s.id || typeof s.n !== 'number' || typeof s.status !== 'string') return []
        return [{ id: s.id.slice(0, 120), n: s.n, tool: strOrNull(s.tool, 120), status: s.status.slice(0, 40) }]
      })
    : []

  let todo: { done: number; total: number } | null = null
  if (r.todo && typeof r.todo === 'object') {
    const t = r.todo as { done?: unknown; total?: unknown }
    if (typeof t.done === 'number' && typeof t.total === 'number' && Number.isFinite(t.done) && Number.isFinite(t.total)) {
      todo = { done: Math.max(0, Math.floor(t.done)), total: Math.max(0, Math.floor(t.total)) }
    }
  }

  return {
    sessionId: strOrNull(r.sessionId),
    storedId: strOrNull(r.storedId),
    profile: profile || 'default',
    busy: Boolean(r.busy),
    phase,
    tool,
    dictation,
    usage,
    approval: Boolean(r.approval),
    subagents,
    todo,
    model: strOrNull(r.model),
    effort: strOrNull(r.effort, 40)
  }
}

export interface StreamDeckSocket {
  readonly readyState: number
  send(data: string): void
  close(): void
  onopen: ((ev: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  onclose: ((ev: unknown) => void) | null
  onerror: ((ev: unknown) => void) | null
}

export interface StreamDeckHandle {
  notifyFocus(): void
  stop(): void
}

export interface StreamDeckOptions {
  ipcMain: Pick<IpcMain, 'on' | 'removeListener'> & Partial<Pick<IpcMain, 'handle' | 'removeHandler'>>
  getWindow: () => Pick<BrowserWindow, 'isDestroyed' | 'isFocused' | 'webContents'> | null
  getProfile: () => string
  url: string | null
  reconnectMs?: number
  commandTimeoutMs?: number
  createSocket?: (url: string) => StreamDeckSocket
}

export function startStreamDeck(opts: StreamDeckOptions): StreamDeckHandle {
  const { ipcMain, getWindow, getProfile, url } = opts
  const reconnectMs = opts.reconnectMs ?? RECONNECT_MS
  const commandTimeoutMs = opts.commandTimeoutMs ?? COMMAND_TIMEOUT_MS
  const createSocket = opts.createSocket ?? ((target: string) => new WebSocket(target) as unknown as StreamDeckSocket)

  const fromMainWindow = (event: Pick<IpcMainEvent, 'sender'>): boolean => {
    const win = getWindow()
    return Boolean(win && !win.isDestroyed() && event.sender === win.webContents)
  }

  let connected = false
  const emitStatus = (next: boolean) => {
    if (connected === next) return
    connected = next
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send('sd:status', { connected, configured: Boolean(url) })
  }

  ipcMain.handle?.('sd:status', event => (fromMainWindow(event) ? { connected, configured: Boolean(url) } : { connected: false, configured: false }))

  if (!url) return { notifyFocus: () => {}, stop: () => { ipcMain.removeHandler?.('sd:status') } }

  let ws: StreamDeckSocket | null = null
  let disposed = false
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let latestPayload = ''
  let lastSent = ''
  const pending = new Map<string, { ws: StreamDeckSocket; remoteId: number | string; timer: ReturnType<typeof setTimeout> }>()

  const sendRaw = (sock: StreamDeckSocket | null, text: string): boolean => {
    if (!sock || sock.readyState !== 1) return false
    try { sock.send(text); return true } catch { return false }
  }

  const flushState = () => {
    if (!latestPayload || latestPayload === lastSent) return
    if (sendRaw(ws, latestPayload)) lastSent = latestPayload
  }

  const notifyFocus = () => {
    sendRaw(ws, JSON.stringify({ type: 'focus' }))
  }

  const onState = (event: IpcMainEvent, raw: unknown) => {
    if (!fromMainWindow(event)) return
    const clean = sanitizeState(raw, getProfile())
    if (!clean) return
    latestPayload = JSON.stringify({ type: 'state', state: clean })
    flushState()
  }

  const onAck = (event: IpcMainEvent, id: unknown, ack: unknown) => {
    if (!fromMainWindow(event) || typeof id !== 'string') return
    const slot = pending.get(id)
    if (!slot) return
    clearTimeout(slot.timer)
    pending.delete(id)
    const a = (ack && typeof ack === 'object' ? ack : {}) as Partial<StreamDeckAck>
    sendRaw(slot.ws, JSON.stringify({ type: 'ack', id: slot.remoteId, ok: Boolean(a.ok), ...(typeof a.reason === 'string' && a.reason ? { reason: a.reason } : {}) }))
  }

  ipcMain.on('sd:state', onState)
  ipcMain.on('sd:ack', onAck)

  const scheduleReconnect = () => {
    if (disposed || retryTimer) return
    retryTimer = setTimeout(() => { retryTimer = null; connect() }, reconnectMs)
  }

  const dispatchCommand = (sock: StreamDeckSocket, remoteId: number | string, cmd: StreamDeckCommand) => {
    const win = getWindow()
    if (!win || win.isDestroyed()) {
      sendRaw(sock, JSON.stringify({ type: 'ack', id: remoteId, ok: false, reason: 'workstation window is not open' }))
      return
    }
    const id = randomBytes(8).toString('hex')
    const timer = setTimeout(() => {
      pending.delete(id)
      sendRaw(sock, JSON.stringify({ type: 'ack', id: remoteId, ok: false, reason: 'no answer from workstation' }))
    }, commandTimeoutMs)
    pending.set(id, { ws: sock, remoteId, timer })
    win.webContents.send('sd:command', { id, cmd })
  }

  const connect = () => {
    if (disposed) return
    let sock: StreamDeckSocket
    try {
      sock = createSocket(url)
    } catch {
      scheduleReconnect()
      return
    }
    ws = sock
    sock.onopen = () => {
      if (ws !== sock || disposed) return
      emitStatus(true)
      lastSent = '' // resend the latest state to a fresh or restarted Stream Deck plugin
      const win = getWindow()
      if (win && !win.isDestroyed() && win.isFocused()) sendRaw(sock, JSON.stringify({ type: 'focus' }))
      flushState()
    }
    sock.onmessage = ev => {
      if (ws !== sock || disposed) return
      const text = typeof ev.data === 'string' ? ev.data : Buffer.isBuffer(ev.data) ? ev.data.toString('utf8') : String(ev.data ?? '')
      let msg: any
      try { msg = JSON.parse(text) } catch { return }
      if (msg?.type !== 'command' || !isStreamDeckCommand(msg.cmd)) return
      if (typeof msg.id !== 'number' && typeof msg.id !== 'string') return
      dispatchCommand(sock, msg.id, msg.cmd)
    }
    sock.onclose = () => {
      for (const [id, slot] of [...pending]) {
        if (slot.ws === sock) { clearTimeout(slot.timer); pending.delete(id) }
      }
      if (ws === sock) { ws = null; emitStatus(false) }
      scheduleReconnect()
    }
    sock.onerror = () => {}
  }

  connect()

  const stop = () => {
    disposed = true
    connected = false
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
    for (const slot of pending.values()) clearTimeout(slot.timer)
    pending.clear()
    ipcMain.removeListener('sd:state', onState)
    ipcMain.removeListener('sd:ack', onAck)
    ipcMain.removeHandler?.('sd:status')
    try { ws?.close() } catch { /* closing on quit */ }
    ws = null
  }

  return { notifyFocus, stop }
}
