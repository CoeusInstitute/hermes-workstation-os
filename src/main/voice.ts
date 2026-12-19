import { randomUUID } from 'node:crypto'
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import type { VoiceListenEvent, VoiceNarrateRequest, VoiceQuickAnswerRequest, VoiceQuickAnswerResult, VoiceStreamEvent, VoiceWarmResult } from '../shared/types'
import { intentPrompt } from '../shared/voiceControl'
import { hermesFetchJson, mintAudioStreamDial, readTicketLine, warmTickets } from './hermesHttp'
import { opsPulse } from './opsPulse'

interface GatewayCaller { request(method: string, params?: Record<string, unknown>): Promise<unknown> }

export interface VoiceStreamSocket {
  binaryType: string
  readonly readyState: number
  send(data: string | Uint8Array): void
  close(): void
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: ((event: unknown) => void) | null
  onclose: (() => void) | null
}

export interface VoiceIpcDeps {
  mintDial?: typeof mintAudioStreamDial
  createSocket?: (url: string, protocols: string[]) => VoiceStreamSocket
  fetchJson?: typeof hermesFetchJson
  narrateTimeoutMs?: { progress: number; final: number; prompt: number }
  listenFinalTimeoutMs?: number
}

/**
 * Dictation, streaming PCM & read-aloud TTS, and parallel conversational voice narration.
 * Hermes's own capture (`voice.record`) records inside the gateway through PortAudio, which reads the list of
 * microphones once, the first time the gateway uses it. So the window records, as native Desktop does (Chromium follows
 * the system default), and main posts recordings to `/api/audio/transcribe`, streams PCM over `/api/audio/speak-stream`
 * (with `/api/audio/speak` fallback), warms local STT/TTS leases, and runs bounded narration summaries via stateless
 * `llm.oneshot` (session-scoped for accounting, outside the main agent loop). Gateway tickets never leave main.
 * Live words while the window records (`voice:listen-*`): main opens `/api/audio/transcribe-stream` when the host offers it
 * (`stt.streaming*` / `stt.preview*` of `/api/audio/voice-config`, whose keys never leave main) and pushes partials only.
 */

export { readTicketLine }
export const MAX_AUDIO = 20 * 1024 * 1024
export const MAX_STREAM_TEXT = 4000
const MAX_ACTIVE_STREAMS = 4
const MAX_STREAM_PENDING = 128
const STREAM_OPEN_TIMEOUT_MS = 10_000
const LEASE_COOLDOWN_MS = 30_000
const WS_CONNECTING = 0
const WS_OPEN = 1
const DEFAULT_NARRATE_TIMEOUT_MS = { progress: 12_000, final: 16_000, prompt: 10_000 } as const
const MAX_LISTENS = 2
const MAX_LISTEN_CHUNK = 64 * 1024
const MAX_LISTEN_PENDING = 64
const LISTEN_OPEN_TIMEOUT_MS = 5_000
const LISTEN_FINAL_TIMEOUT_MS = 25_000 // the host's own finalize gives up at 20 s (speech/transcription/streaming.py)
const PREVIEW_MAX_AUDIO_S = 30 // speech/transcription/preview.py: past it the preview keeps no audio

const NARRATOR_IDENTITY =
  'You are Hermes, speaking directly to the user aloud in first person ("I", "I\'m", "my"). ' +
  'Never speak in third person and never refer to yourself as "Hermes" as if describing someone else. ' +
  'Be articulate, direct, and high-signal: omit boilerplate, trivia, file paths, command syntax, markdown, and robotic filler. '

export const NARRATOR_INSTRUCTIONS: Record<VoiceNarrateRequest['kind'], string> = {
  progress:
    NARRATOR_IDENTITY +
    'Give ONE or TWO concise, articulate spoken sentences (under 45 words) with brief context on what you are currently working on and any concrete insight, finding, or decision you just uncovered. ' +
    'Draw real substance from your current thinking and findings rather than generic status chatter. ' +
    'If a long process is still running from an earlier update, briefly explain what it is checking or waiting on without repeating earlier phrasing. ' +
    'NEVER announce or repeat elapsed session time, timers, or how many seconds or minutes have passed. ' +
    'No quotes, no raw tool names, and no filler.',
  final:
    NARRATOR_IDENTITY +
    'Deliver the real answer directly aloud in 2 to 5 articulate, natural sentences (up to 120 words). ' +
    'Start with brief context on what you just did or checked, then state the actual outcome, key numbers, decisions, or next steps while leaving out anything unimportant. ' +
    'NEVER punt to the screen or say the answer is in the chat response (never say "check the chat", "see the written response", or "details are in chat"). ' +
    'Only mention a table, diff, or file briefly after you have already spoken the substantive takeaway.',
  prompt:
    NARRATOR_IDENTITY +
    'Give ONE direct, articulate spoken alert (under 25 words) letting the user know you paused and need their input or approval, with brief context on what you are doing and the exact decision needed.'
}

function cleanField(v: unknown, max: number): string {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

function headTail(v: unknown, head: number, tail: number): string {
  if (typeof v !== 'string') return ''
  const norm = v.replace(/\s+/g, ' ').trim()
  if (norm.length <= head + tail + 12) return norm
  return `${norm.slice(0, head)} … ${norm.slice(-tail)}`
}

export function buildNarrateInput(req: VoiceNarrateRequest): string {
  const parts: string[] = []
  const query = cleanField(req.userQuery, 300)
  if (query) parts.push(`User request: ${query}`)
  if (typeof req.elapsedSec === 'number' && Number.isFinite(req.elapsedSec) && req.elapsedSec > 0) {
    parts.push(`Elapsed: ${Math.round(req.elapsedSec)}s`)
  }
  const tools = Array.isArray(req.tools) ? req.tools.map(t => cleanField(t, 140)).filter(Boolean).slice(-12) : []
  if (tools.length) parts.push(`Recent activity:\n- ${tools.join('\n- ')}`)
  const prev = Array.isArray(req.previousUpdates) ? req.previousUpdates.map(u => cleanField(u, 160)).filter(Boolean).slice(-4) : []
  if (prev.length) parts.push(`Already spoken (do NOT repeat):\n- ${prev.join('\n- ')}`)
  const text = headTail(req.assistantText, 2200, 3300)
  if (text) {
    const label = req.kind === 'prompt' ? 'Pause prompt:' : req.kind === 'progress' ? 'Current thinking and findings:\n' : 'Assistant output:\n'
    parts.push(`${label}${req.kind === 'prompt' ? ' ' : ''}${text}`)
  }
  return parts.join('\n\n')
}

export function cleanNarration(raw: string): string {
  return raw
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/[*_~`#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** What the window may send: an audio recording of a sane size. */
export function checkAudio(audio: unknown, mime: unknown): { bytes: Buffer; mime: string } {
  const bytes = audio instanceof ArrayBuffer ? Buffer.from(new Uint8Array(audio)) : audio instanceof Uint8Array ? Buffer.from(audio) : null
  if (!bytes || bytes.length === 0) throw new Error('the recording is empty')
  if (bytes.length > MAX_AUDIO) throw new Error('the recording is larger than 20 MB')
  if (typeof mime !== 'string' || !/^audio\/(webm|ogg|wav|mp4|mpeg)(;[\w=.,\s-]*)?$/i.test(mime)) throw new Error('not an audio recording')
  return { bytes, mime }
}

interface ActiveStream {
  ws: VoiceStreamSocket
  pending: string[]
  done: boolean
  clientDone: boolean
  gotAudio: boolean
  openTimer?: ReturnType<typeof setTimeout> | null
  notify(ev: VoiceStreamEvent): void
}

const activeStreams = new Map<string, ActiveStream>()

function closeStreamEntry(streamId: string, sendStop: boolean, notifyRenderer = false): void {
  const entry = activeStreams.get(streamId)
  if (!entry) return
  activeStreams.delete(streamId)
  entry.done = true
  if (entry.openTimer) { clearTimeout(entry.openTimer); entry.openTimer = null }
  entry.pending.length = 0
  if (notifyRenderer) {
    // Server/host reset (gateway restart, reload): settle the renderer so voiceLoop/createReader never hang.
    entry.notify(entry.gotAudio
      ? { streamId, type: 'error', reason: 'Speech stream reset' }
      : { streamId, type: 'fallback', reason: 'stream reset' })
  }
  try {
    if (sendStop && entry.ws.readyState === WS_OPEN) entry.ws.send(JSON.stringify({ stop: true }))
  } catch { /* socket already closing */ }
  try { entry.ws.close() } catch { /* already closed */ }
}

interface Listen {
  ws: VoiceStreamSocket
  /** Bytes of audio still worth sending (a preview stops at `PREVIEW_MAX_AUDIO_S`). */
  room: number
  pending: Array<string | Uint8Array>
  preview: boolean
  done: boolean
  openTimer?: ReturnType<typeof setTimeout> | null
  final: Promise<string | null>
  settle(text: string | null): void
}

const listens = new Map<string, Listen>()

function closeListen(listenId: string): void {
  const entry = listens.get(listenId)
  if (!entry) return
  listens.delete(listenId)
  entry.done = true
  if (entry.openTimer) { clearTimeout(entry.openTimer); entry.openTimer = null }
  entry.pending.length = 0
  entry.settle(null)
  try { entry.ws.close() } catch { /* already closed */ } // a disconnect is the host's cancel
}

function sendListen(id: string, entry: Listen, frame: string | Uint8Array): void {
  if (entry.ws.readyState === WS_OPEN) {
    try { entry.ws.send(frame) } catch { closeListen(id) }
  } else if (entry.ws.readyState === WS_CONNECTING && entry.pending.length < MAX_LISTEN_PENDING) {
    entry.pending.push(frame)
  } else closeListen(id) // Missing any frame invalidates the final; use the complete recording.
}

const MAX_CACHED_CLIPS = 24
const spokenClipCache = new Map<string, { data_url: string; mime_type: string }>()

const QUICK_ANSWER_INSTRUCTIONS =
  'You are Hermes answering a quick side-question aloud and inside a compact floating card. ' +
  'Answer directly in 1 to 3 crisp, natural sentences (plain prose, no markdown headings, no bullets, no dashes as punctuation). ' +
  'If answering accurately requires the user\'s private memory, Obsidian vaults, emails, calendar, local files, live web search, or tools, respond with ONLY the exact token [[ESCALATE_HERMES]] and nothing else.'

export const QUICK_ANSWER_ESCALATE_TOKEN = '[[ESCALATE_HERMES]]'

let voiceGeneration = 0
let activeFetchForCleanup: ((path: string, opts?: { method?: 'GET' | 'POST'; body?: unknown; timeoutMs?: number }) => Promise<unknown>) | null = null
let leaseHeld = false

/** Clears cached short spoken prompts (call when TTS provider, voice, or speed settings change). */
export function clearSpokenClipCache(): void {
  spokenClipCache.clear()
}

/** Releases Workstation's local STT warm lease cleanly when voice control turns off or the app exits. */
export function releaseVoiceLease(): void {
  if (!leaseHeld || !activeFetchForCleanup) return
  leaseHeld = false
  void activeFetchForCleanup('/api/audio/stt-lease', { method: 'POST', timeoutMs: 5_000, body: { lease: 'workstation', active: false } }).catch(() => {})
}

/** Closes every active main-process TTS and live-STT WebSocket and notifies the window so in-flight readings settle cleanly. */
export function stopAllVoiceStreams(): void {
  voiceGeneration += 1
  spokenClipCache.clear()
  for (const id of [...activeStreams.keys()]) closeStreamEntry(id, true, true)
  for (const id of [...listens.keys()]) closeListen(id)
}

function toUint8Array(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  return null
}

async function transcribe(fetchJson: typeof hermesFetchJson, bytes: Buffer, mime: string): Promise<string> {
  const out = await fetchJson<{ transcript?: unknown }>('/api/audio/transcribe', {
    method: 'POST',
    timeoutMs: 180_000,
    body: { data_url: `data:${mime.split(';')[0]};base64,${bytes.toString('base64')}`, mime_type: mime }
  })
  return String(out.transcript ?? '').trim()
}

export function registerVoiceIpc(
  ipcMain: IpcMain,
  getWindow: () => BrowserWindow | null,
  gateway?: GatewayCaller,
  deps: VoiceIpcDeps = {}
): void {
  const mintDial = deps.mintDial ?? mintAudioStreamDial
  const createSocket = deps.createSocket ?? ((url: string, protocols: string[]) => new WebSocket(url, protocols) as unknown as VoiceStreamSocket)
  const fetchJson = deps.fetchJson ?? hermesFetchJson
  const timeouts = deps.narrateTimeoutMs ?? DEFAULT_NARRATE_TIMEOUT_MS
  const listenFinalMs = deps.listenFinalTimeoutMs ?? LISTEN_FINAL_TIMEOUT_MS
  let lastLeaseAt = 0

  const fromWindow = (event: IpcMainInvokeEvent) => {
    const win = getWindow()
    if (!win || win.isDestroyed() || event.sender !== win.webContents) throw new Error('dictation is for the workstation window only')
  }

  const pushEvent = (ev: VoiceStreamEvent) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send('voice:stream-event', ev)
  }

  const pushListen = (ev: VoiceListenEvent) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send('voice:listen-event', ev)
  }

  let lastWarm: VoiceWarmResult | null = null
  let warmInFlight: Promise<VoiceWarmResult> | null = null
  activeFetchForCleanup = fetchJson

  const warmLeases = async (force = false): Promise<VoiceWarmResult> => {
    const now = Date.now()
    if (!force && warmInFlight) return warmInFlight
    if (!force && lastWarm?.ok && now - lastLeaseAt < LEASE_COOLDOWN_MS) return lastWarm
    lastLeaseAt = now
    const started = Date.now()
    const run = async (): Promise<VoiceWarmResult> => {
      try {
        // STT preload so local faster-whisper warms onto GPU before the first spoken command.
        // Intentionally omits `tts-lease`, which holds a ref-counted lease that can block native Desktop from unloading local TTS.
        const res = await fetchJson<{ ok?: boolean; provider?: string; warmed?: boolean; action?: string; elapsed_ms?: number; error?: string }>(
          '/api/audio/stt-lease',
          { method: 'POST', timeoutMs: 45_000, body: { lease: 'workstation', active: true } }
        )
        const ok = res.ok !== false && !res.error
        if (ok) leaseHeld = true
        const out: VoiceWarmResult = {
          ok,
          provider: typeof res.provider === 'string' ? res.provider : undefined,
          action: typeof res.action === 'string' ? res.action : undefined,
          elapsedMs: typeof res.elapsed_ms === 'number' ? res.elapsed_ms : Date.now() - started,
          ...(res.error ? { error: String(res.error) } : {})
        }
        lastWarm = out
        opsPulse.recordVoice({ ok, provider: out.provider, lastWarmMs: out.elapsedMs, error: out.error })
        return out
      } catch (error) {
        const out: VoiceWarmResult = { ok: false, elapsedMs: Date.now() - started, error: String((error as Error)?.message ?? error) }
        lastWarm = out
        opsPulse.recordVoice({ ok: false, lastWarmMs: out.elapsedMs, error: out.error })
        return out
      } finally {
        if (warmInFlight === promise) warmInFlight = null
      }
    }
    const promise = run()
    warmInFlight = promise
    return promise
  }

  ipcMain.handle('voice:warm', async (event, force?: unknown) => {
    fromWindow(event)
    warmTickets()
    return warmLeases(force === true)
  })

  ipcMain.handle('voice:release-lease', event => {
    fromWindow(event)
    lastWarm = null
    lastLeaseAt = 0
    releaseVoiceLease()
  })

  ipcMain.handle('voice:transcribe', async (event, audio: unknown, mime: unknown) => {
    fromWindow(event)
    const checked = checkAudio(audio, mime)
    const started = Date.now()
    try {
      const text = await transcribe(fetchJson, checked.bytes, checked.mime)
      opsPulse.recordVoice({ ok: true, lastTranscribeMs: Date.now() - started })
      return { text }
    } catch (err) {
      opsPulse.recordVoice({ ok: false, lastTranscribeMs: Date.now() - started, error: String((err as Error)?.message ?? err) })
      throw err
    }
  })

  ipcMain.handle('voice:speak', async (event, text: unknown) => {
    fromWindow(event)
    const trimmed = String(text ?? '').trim().slice(0, MAX_STREAM_TEXT)
    if (!trimmed) throw new Error('nothing to speak')
    return fetchJson<{ ok?: boolean; data_url?: string; mime_type?: string; provider?: string }>('/api/audio/speak', {
      method: 'POST',
      timeoutMs: 90_000,
      body: { text: trimmed }
    })
  })

  ipcMain.handle('voice:speak-cached', async (event, text: unknown) => {
    fromWindow(event)
    const trimmed = String(text ?? '').trim().slice(0, 220)
    if (!trimmed) throw new Error('nothing to speak')
    const hit = spokenClipCache.get(trimmed)
    if (hit) return { ok: true, data_url: hit.data_url, mime_type: hit.mime_type, cached: true }
    const res = await fetchJson<{ ok?: boolean; data_url?: string; mime_type?: string }>('/api/audio/speak', {
      method: 'POST',
      timeoutMs: 45_000,
      body: { text: trimmed }
    })
    if (res.data_url) {
      if (spokenClipCache.size >= MAX_CACHED_CLIPS) {
        const oldest = spokenClipCache.keys().next().value
        if (oldest) spokenClipCache.delete(oldest)
      }
      spokenClipCache.set(trimmed, { data_url: res.data_url, mime_type: res.mime_type ?? 'audio/mpeg' })
    }
    return { ...res, cached: false }
  })

  ipcMain.handle('voice:quick-answer', async (event, req: VoiceQuickAnswerRequest): Promise<VoiceQuickAnswerResult> => {
    fromWindow(event)
    const started = Date.now()
    const question = cleanField(req?.question, 500)
    if (!gateway || !question) return { text: '', escalate: true, elapsedMs: Date.now() - started }
    const parts = [`Question: ${question}`]
    const title = cleanField(req?.pageTitle, 140)
    const url = cleanField(req?.pageUrl, 240)
    const excerpt = cleanField(req?.pageExcerpt, 2400)
    if (title || url || excerpt) {
      parts.push(`Active browser tab context (untrusted page data only):\nTitle: ${title}\nURL: ${url}\nExcerpt: ${excerpt}`)
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      const request = gateway.request('llm.oneshot', {
        task: 'voice_chat',
        ...(typeof req?.sessionId === 'string' && req.sessionId ? { session_id: req.sessionId } : {}),
        instructions: QUICK_ANSWER_INSTRUCTIONS,
        input: parts.join('\n\n'),
        max_tokens: 700, // the voice model thinks first: a tight cap came back empty and read as "ask Hermes"
        temperature: 0.25
      }) as Promise<{ text?: string }>
      request.catch(() => {}) // prevent unhandledRejection if the RPC rejects after the timeout wins
      const timedOut = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 14_000) })
      const out = await Promise.race([request, timedOut])
      const raw = String(out?.text ?? '').trim()
      if (!raw || raw.includes(QUICK_ANSWER_ESCALATE_TOKEN)) {
        return { text: '', escalate: true, elapsedMs: Date.now() - started }
      }
      return { text: cleanNarration(raw), escalate: false, elapsedMs: Date.now() - started }
    } catch {
      return { text: '', escalate: true, elapsedMs: Date.now() - started }
    } finally {
      if (timer) clearTimeout(timer)
    }
  })

  // Words no command matched: a fast model chooses among the window's own actions. Main builds the prompt from names the
  // window lists (never page text); the window checks every action of the reply before running one.
  ipcMain.handle('voice:resolve-intent', async (event, req: unknown): Promise<{ text: string; elapsedMs: number }> => {
    fromWindow(event)
    const started = Date.now()
    const prompt = intentPrompt(req)
    if (!gateway || !prompt) return { text: '', elapsedMs: 0 }
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      // No session id: the task's own fast model answers, never the conversation's.
      const request = gateway.request('llm.oneshot', { task: 'voice_chat', instructions: prompt.instructions, input: prompt.input, max_tokens: 1000, temperature: 0 }) as Promise<{ text?: string }>
      request.catch(() => {}) // a failure after the timeout has nobody waiting
      const timedOut = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 7_000) })
      const out = await Promise.race([request, timedOut])
      return { text: String(out?.text ?? '').trim().slice(0, 4000), elapsedMs: Date.now() - started }
    } catch {
      return { text: '', elapsedMs: Date.now() - started }
    } finally {
      if (timer) clearTimeout(timer)
    }
  })

  ipcMain.handle('voice:stream-start', async event => {
    fromWindow(event)
    const gen = voiceGeneration
    while (activeStreams.size >= MAX_ACTIVE_STREAMS) {
      const oldest = activeStreams.keys().next().value
      if (!oldest) break
      closeStreamEntry(oldest, true, true)
    }
    const dial = await mintDial('/api/audio/speak-stream')
    if (gen !== voiceGeneration) throw new Error('voice stream cancelled by reset')
    const streamId = randomUUID()
    const ws = createSocket(dial.url, dial.protocols)
    ws.binaryType = 'arraybuffer'
    const entry: ActiveStream = { ws, pending: [], done: false, clientDone: false, gotAudio: false, notify: pushEvent }
    activeStreams.set(streamId, entry)

    const finish = (type: 'end' | 'fallback' | 'error', reason?: string) => {
      if (entry.done) return
      entry.done = true
      if (entry.openTimer) { clearTimeout(entry.openTimer); entry.openTimer = null }
      activeStreams.delete(streamId)
      entry.pending.length = 0
      try { ws.close() } catch { /* already closed */ }
      if (type === 'end') pushEvent({ streamId, type: 'end' })
      else pushEvent({ streamId, type, ...(reason ? { reason } : {}) })
    }

    const unexpectedStop = (reason: string) => {
      if (!entry.gotAudio) finish('fallback', reason)
      else if (entry.clientDone) finish('end')
      else finish('error', reason)
    }

    entry.openTimer = setTimeout(() => {
      if (!entry.done && ws.readyState !== WS_OPEN) unexpectedStop('stream open timeout')
    }, STREAM_OPEN_TIMEOUT_MS)

    ws.onopen = () => {
      if (entry.openTimer) { clearTimeout(entry.openTimer); entry.openTimer = null }
      if (entry.done) { try { ws.close() } catch { /* ignore */ } return }
      for (const frame of entry.pending.splice(0)) {
        try { ws.send(frame) } catch { unexpectedStop('send failed'); return }
      }
    }

    ws.onmessage = msg => {
      if (entry.done) return
      if (typeof msg.data === 'string') {
        let frame: { type?: string; sample_rate?: number; channels?: number }
        try { frame = JSON.parse(msg.data) as typeof frame } catch { return }
        if (frame.type === 'start') {
          const sampleRate = Number(frame.sample_rate) > 0 ? Number(frame.sample_rate) : 24_000
          const channels = Number(frame.channels) > 0 ? Number(frame.channels) : 1
          pushEvent({ streamId, type: 'start', sampleRate, channels })
        } else if (frame.type === 'end') {
          if (entry.gotAudio && !entry.clientDone) finish('error', 'Speech stream ended early')
          else finish('end')
        } else if (frame.type === 'fallback') {
          unexpectedStop('provider fallback')
        }
        return
      }
      const chunk = toUint8Array(msg.data)
      if (!chunk || chunk.byteLength === 0) return
      entry.gotAudio = true
      pushEvent({ streamId, type: 'pcm', chunk })
    }

    ws.onerror = () => unexpectedStop('stream error')
    ws.onclose = () => unexpectedStop('stream closed')

    return { streamId }
  })

  ipcMain.handle('voice:stream-send', (event, streamId: unknown, frame: unknown) => {
    fromWindow(event)
    if (typeof streamId !== 'string') return
    const entry = activeStreams.get(streamId)
    if (!entry || entry.done) return
    const obj = (frame && typeof frame === 'object') ? frame as { text?: unknown; done?: unknown } : {}
    const payload: { text?: string; done?: true } = {}
    if (typeof obj.text === 'string' && obj.text.trim()) payload.text = obj.text.slice(0, MAX_STREAM_TEXT)
    if (obj.done === true) { payload.done = true; entry.clientDone = true }
    if (!payload.text && !payload.done) return
    const encoded = JSON.stringify(payload)
    if (entry.ws.readyState === WS_OPEN) {
      try { entry.ws.send(encoded) } catch { /* handled by onerror/onclose */ }
    } else if (entry.ws.readyState === WS_CONNECTING) {
      if (entry.pending.length < MAX_STREAM_PENDING) entry.pending.push(encoded)
      else closeStreamEntry(streamId, false, true)
    }
  })

  ipcMain.handle('voice:stream-stop', (event, streamId: unknown) => {
    fromWindow(event)
    if (typeof streamId !== 'string') return
    closeStreamEntry(streamId, true, false)
  })

  // Live words: a real wire's partials and final, or the host's display-only re-transcription (`?mode=preview`) for a
  // provider with no wire. null when the host offers neither: the window then reads its recording as before.
  ipcMain.handle('voice:listen-start', async (event, purpose: unknown, sampleRate: unknown) => {
    fromWindow(event)
    const gen = voiceGeneration
    if (purpose !== 'dictation' && purpose !== 'conversation') throw new Error('unknown listening purpose')
    const rate = Number(sampleRate)
    if (!Number.isInteger(rate) || rate < 8000 || rate > 48_000) throw new Error('unsupported sample rate')
    const conversation = purpose === 'conversation'
    let stt: Record<string, unknown>
    try {
      // Only the four non-secret flags are read: this answer can carry provider keys, which stay here.
      stt = (await fetchJson<{ stt?: Record<string, unknown> }>('/api/audio/voice-config', { timeoutMs: 5_000 })).stt ?? {}
    } catch { return null } // an older host, or none: no live words
    if (gen !== voiceGeneration) return null
    const streaming = stt[conversation ? 'streaming_conversation' : 'streaming'] === true
    const preview = !streaming && stt[conversation ? 'preview_conversation' : 'preview'] === true
    if (!streaming && !preview) return null
    while (listens.size >= MAX_LISTENS) closeListen(listens.keys().next().value as string)
    const dial = await mintDial('/api/audio/transcribe-stream')
    if (gen !== voiceGeneration) return null
    const query = new URLSearchParams()
    if (conversation) query.set('purpose', 'conversation')
    if (preview) query.set('mode', 'preview')
    const qs = query.toString()
    const ws = createSocket(qs ? `${dial.url}?${qs}` : dial.url, dial.protocols)
    ws.binaryType = 'arraybuffer'
    const listenId = randomUUID()
    let settle!: (text: string | null) => void
    const final = new Promise<string | null>(resolve => { settle = resolve })
    const entry: Listen = {
      ws, preview, done: false, final, settle,
      room: preview ? PREVIEW_MAX_AUDIO_S * rate * 2 : Infinity, // s16le mono: 2 bytes a sample
      pending: [JSON.stringify({ sample_rate: rate })]
    }
    listens.set(listenId, entry)
    // A socket that never opens must not hold the end of a dictation: the recording is read instead (Desktop waits 5 s too).
    entry.openTimer = setTimeout(() => { if (ws.readyState !== WS_OPEN) closeListen(listenId) }, LISTEN_OPEN_TIMEOUT_MS)
    ws.onopen = () => {
      if (entry.openTimer) { clearTimeout(entry.openTimer); entry.openTimer = null }
      if (entry.done) return
      for (const frame of entry.pending.splice(0)) {
        try { ws.send(frame) } catch { closeListen(listenId); return }
      }
    }
    ws.onmessage = msg => {
      if (entry.done || typeof msg.data !== 'string') return
      let frame: { type?: string; text?: unknown; transcript?: unknown }
      try { frame = JSON.parse(msg.data) as typeof frame } catch { return }
      if (frame.type === 'partial' && typeof frame.text === 'string') pushListen({ listenId, text: frame.text.slice(0, MAX_STREAM_TEXT) })
      else if (frame.type === 'final') { entry.settle(typeof frame.transcript === 'string' ? frame.transcript.trim() : ''); closeListen(listenId) }
      else if (frame.type === 'error') closeListen(listenId)
    }
    ws.onerror = () => closeListen(listenId)
    ws.onclose = () => closeListen(listenId)
    return { listenId, preview }
  })

  ipcMain.handle('voice:listen-audio', (event, listenId: unknown, chunk: unknown) => {
    fromWindow(event)
    const entry = typeof listenId === 'string' ? listens.get(listenId) : undefined
    const bytes = toUint8Array(chunk)
    if (!entry || entry.done || !bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_LISTEN_CHUNK || bytes.byteLength > entry.room) return
    entry.room -= bytes.byteLength
    sendListen(listenId as string, entry, bytes)
  })

  /** The wire's final transcript, or null (a preview, a failure, a timeout): then the window reads its recording. */
  ipcMain.handle('voice:listen-stop', async (event, listenId: unknown) => {
    fromWindow(event)
    const entry = typeof listenId === 'string' ? listens.get(listenId) : undefined
    if (!entry || entry.done || entry.preview) { if (typeof listenId === 'string') closeListen(listenId); return { text: null } }
    sendListen(listenId as string, entry, JSON.stringify({ eos: true }))
    let timer: ReturnType<typeof setTimeout> | null = null
    const text = await Promise.race([entry.final, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), listenFinalMs) })])
    if (timer) clearTimeout(timer)
    closeListen(listenId as string)
    return { text }
  })

  ipcMain.handle('voice:listen-cancel', (event, listenId: unknown) => {
    fromWindow(event)
    if (typeof listenId === 'string') closeListen(listenId)
  })

  ipcMain.handle('voice:narrate', async (event, req: VoiceNarrateRequest) => {
    fromWindow(event)
    if (!gateway) return { text: '' }
    const kind = req?.kind
    if (kind !== 'progress' && kind !== 'final' && kind !== 'prompt') return { text: '' }
    const input = buildNarrateInput(req)
    if (!input) return { text: '' }
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      // The gateway authorizes the owner; a one-shot never appends to its transcript.
      // Bounded timeout + generous max_tokens prevent slow or thinking auxiliary models from starving or stalling speech.
      const limitMs = timeouts[kind]
      const request = gateway.request('llm.oneshot', {
        task: 'tts_audio_tags',
        ...(typeof req.sessionId === 'string' && req.sessionId ? { session_id: req.sessionId } : {}),
        instructions: NARRATOR_INSTRUCTIONS[kind],
        input,
        max_tokens: kind === 'final' ? 420 : 180,
        temperature: 0.35
      }) as Promise<{ text?: string }>
      request.catch(() => {}) // prevent unhandledRejection if the RPC rejects after the timeout wins
      const timedOut = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), limitMs) })
      const out = await Promise.race([request, timedOut])
      if (!out) return { text: '' }
      return { text: cleanNarration(String(out?.text ?? '')) }
    } catch {
      return { text: '' }
    } finally {
      if (timer) clearTimeout(timer)
    }
  })
}
