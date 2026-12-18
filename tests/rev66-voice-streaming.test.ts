// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerVoiceIpc, stopAllVoiceStreams, type VoiceStreamSocket } from '../src/main/voice'
import { narrateFinalReply, shouldSummarizeFinal } from '../src/renderer/chat/narrator'
import { isSpeaking, playingClip, speak, speaking, stop, voice } from '../src/renderer/chat/speech'
import { parseVoicePrefs, useVoicePrefs } from '../src/renderer/chat/voicePrefs'
import type { VoiceStreamEvent } from '../src/shared/types'

const tick = (ms = 0) => new Promise<void>(resolve => setTimeout(resolve, ms))

class FakeWebSocket implements VoiceStreamSocket {
  static all: FakeWebSocket[] = []
  binaryType = 'blob'
  readyState = 0
  sent: string[] = []
  closed = false
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  onclose: (() => void) | null = null
  constructor(public url: string, public protocols: string[]) { FakeWebSocket.all.push(this) }
  send(data: string) { this.sent.push(data) }
  close() { this.closed = true; this.readyState = 3 }
  open() { this.readyState = 1; this.onopen?.() }
  emit(data: unknown) { this.onmessage?.({ data }) }
  fail() { this.onerror?.(new Error('boom')) }
}

class FakeAudioContext {
  static all: FakeAudioContext[] = []
  static holdSink: (() => void) | null = null
  state = 'running'
  currentTime = 0
  destination = {}
  closed = false
  sinkId = ''
  sinkResolved = false
  gainNodes: Array<{ gain: { value: number }; connected: boolean }> = []
  sources: Array<{ buffer: { length: number; sampleRate: number; duration: number; data: Float32Array }; playbackRate: { value: number }; startedAt: number | null; sinkReadyAtStart: boolean }> = []
  constructor() { FakeAudioContext.all.push(this) }
  resume() { this.state = 'running'; return Promise.resolve() }
  close() { this.closed = true; return Promise.resolve() }
  setSinkId(id: string) {
    this.sinkId = id
    if (FakeAudioContext.holdSink === null) { this.sinkResolved = true; return Promise.resolve() }
    return new Promise<void>(resolve => {
      FakeAudioContext.holdSink = () => { this.sinkResolved = true; resolve() }
    })
  }
  createGain() {
    const node = { gain: { value: 1 }, connected: false, connect: () => { node.connected = true } }
    this.gainNodes.push(node)
    return node as unknown as GainNode
  }
  createBuffer(_channels: number, length: number, sampleRate: number) {
    const data = new Float32Array(length)
    return {
      length,
      sampleRate,
      duration: length / sampleRate,
      data,
      getChannelData: () => data
    } as unknown as AudioBuffer
  }
  createBufferSource() {
    const src = {
      buffer: null as any,
      playbackRate: { value: 1 },
      startedAt: null as number | null,
      sinkReadyAtStart: false,
      connect: () => {},
      start: (at = 0) => { src.startedAt = at; src.sinkReadyAtStart = this.sinkResolved }
    }
    this.sources.push(src)
    return src as unknown as AudioBufferSourceNode
  }
}

class FakeAudio {
  static all: FakeAudio[] = []
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  paused = false
  volume = 1
  playbackRate = 1
  constructor(public url: string) { FakeAudio.all.push(this) }
  play() { return Promise.resolve() }
  pause() { this.paused = true }
  end() { this.onended?.() }
}

afterEach(() => {
  stop()
  stopAllVoiceStreams()
  FakeWebSocket.all = []
  FakeAudioContext.all = []
  FakeAudioContext.holdSink = null
  FakeAudio.all = []
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  useVoicePrefs.setState({ prefs: parseVoicePrefs(null), muted: false, dictating: false })
})

describe('rev 66: main-process streaming PCM TTS bridge, warm leases & narrator bounds', () => {
  function setupMain(overrides: {
    mintDial?: () => Promise<{ url: string; protocols: string[] }>
    fetchJson?: (...args: any[]) => Promise<any>
    gatewayRequest?: (method: string, params?: Record<string, unknown>) => Promise<unknown>
    narrateTimeoutMs?: { progress: number; final: number; prompt: number }
  } = {}) {
    const handlers = new Map<string, (ev: any, ...args: any[]) => unknown>()
    const pushed: VoiceStreamEvent[] = []
    const webContents = { send: vi.fn((ch: string, ev: VoiceStreamEvent) => { if (ch === 'voice:stream-event') pushed.push(ev) }) }
    const win = { isDestroyed: () => false, webContents } as any
    const ipcMain = { handle: (ch: string, fn: any) => { handlers.set(ch, fn) } } as any
    const fetchJson = overrides.fetchJson ?? vi.fn(async () => ({ ok: true }))
    const gatewayRequest = overrides.gatewayRequest ?? vi.fn(async () => ({ text: 'Checking your logs now.' }))
    registerVoiceIpc(ipcMain, () => win, { request: gatewayRequest }, {
      mintDial: overrides.mintDial ?? (async () => ({ url: 'ws://127.0.0.1:41234/api/audio/speak-stream', protocols: ['hermes-gateway-v1', 'hermes-gateway-ticket.secret-ticket'] })),
      createSocket: (url, protocols) => new FakeWebSocket(url, protocols),
      fetchJson: fetchJson as any,
      narrateTimeoutMs: overrides.narrateTimeoutMs
    })
    const fromWin = { sender: webContents }
    const fromOther = { sender: {} }
    return { handlers, pushed, fetchJson, gatewayRequest, fromWin, fromOther }
  }

  it('streams PCM frames from /api/audio/speak-stream while keeping interactive tickets strictly in main', async () => {
    const { handlers, pushed, fromWin, fromOther } = setupMain()

    // Non-main-window sender is refused on every streaming IPC channel
    await expect(handlers.get('voice:stream-start')!(fromOther)).rejects.toThrow(/workstation window only/)
    expect(() => handlers.get('voice:stream-send')!(fromOther, 's1', { text: 'hi' })).toThrow(/workstation window only/)
    expect(() => handlers.get('voice:stream-stop')!(fromOther, 's1')).toThrow(/workstation window only/)

    const res = await handlers.get('voice:stream-start')!(fromWin) as { streamId: string }
    expect(res.streamId).toBeTruthy()
    expect(JSON.stringify(res)).not.toContain('secret-ticket')
    expect(FakeWebSocket.all).toHaveLength(1)
    const ws = FakeWebSocket.all[0]
    expect(ws.url).toBe('ws://127.0.0.1:41234/api/audio/speak-stream')
    expect(ws.protocols).toEqual(['hermes-gateway-v1', 'hermes-gateway-ticket.secret-ticket'])

    // Frames sent while CONNECTING are queued and flushed in order on open
    handlers.get('voice:stream-send')!(fromWin, res.streamId, { text: 'Hello world. ' })
    handlers.get('voice:stream-send')!(fromWin, res.streamId, { done: true })
    expect(ws.sent).toEqual([])
    ws.open()
    expect(ws.sent).toEqual(['{"text":"Hello world. "}', '{"done":true}'])

    // Gateway emits start -> binary PCM -> end
    ws.emit(JSON.stringify({ type: 'start', sample_rate: 24000, channels: 1 }))
    ws.emit(new Int16Array([1000, -1000, 2000]).buffer)
    ws.emit(JSON.stringify({ type: 'end' }))

    expect(pushed.map(e => e.type)).toEqual(['start', 'pcm', 'end'])
    expect(pushed[0]).toEqual({ streamId: res.streamId, type: 'start', sampleRate: 24000, channels: 1 })
    expect(pushed[1].type === 'pcm' && pushed[1].chunk.byteLength).toBe(6)
    expect(ws.closed).toBe(true)
  })

  it('emits fallback before audio, error on premature mid-reply drop, notifies on host reset, and is silent on explicit stop', async () => {
    const { handlers, pushed, fromWin } = setupMain()

    const s1 = await handlers.get('voice:stream-start')!(fromWin) as { streamId: string }
    FakeWebSocket.all[0].fail()
    expect(pushed[0]).toEqual({ streamId: s1.streamId, type: 'fallback', reason: 'stream error' })

    const s2 = await handlers.get('voice:stream-start')!(fromWin) as { streamId: string }
    FakeWebSocket.all[1].open()
    handlers.get('voice:stream-send')!(fromWin, s2.streamId, { text: 'First half.' })
    FakeWebSocket.all[1].emit(new Int16Array([500, 600]).buffer)
    FakeWebSocket.all[1].fail()
    expect(pushed[pushed.length - 1]).toEqual({ streamId: s2.streamId, type: 'error', reason: 'stream error' })

    const countBeforeStop = pushed.length
    const s3 = await handlers.get('voice:stream-start')!(fromWin) as { streamId: string }
    FakeWebSocket.all[2].open()
    handlers.get('voice:stream-stop')!(fromWin, s3.streamId)
    expect(FakeWebSocket.all[2].sent).toContain('{"stop":true}')
    expect(FakeWebSocket.all[2].closed).toBe(true)
    expect(pushed).toHaveLength(countBeforeStop)

    const s4 = await handlers.get('voice:stream-start')!(fromWin) as { streamId: string }
    FakeWebSocket.all[3].open()
    stopAllVoiceStreams()
    expect(pushed[pushed.length - 1]).toEqual({ streamId: s4.streamId, type: 'fallback', reason: 'stream reset' })
  })

  it('warms STT lease only (rate-limited, never leaking tts-lease) and bounds voice:narrate with timeout and headroom', async () => {
    const fetchJson = vi.fn(async (..._args: any[]) => ({ ok: true }))
    const gatewayRequest = vi.fn(async (_method: string, _params?: Record<string, unknown>) => new Promise<{ text: string }>(() => {}))
    const { handlers, fromWin } = setupMain({
      fetchJson,
      gatewayRequest,
      narrateTimeoutMs: { progress: 25, final: 25, prompt: 25 }
    })

    handlers.get('voice:warm')!(fromWin)
    handlers.get('voice:warm')!(fromWin)
    await tick()
    const paths = fetchJson.mock.calls.map(c => c[0])
    expect(paths).toEqual(['/api/audio/stt-lease'])

    const out = await handlers.get('voice:narrate')!(fromWin, {
      kind: 'progress', sessionId: 'voice-session',
      userQuery: 'Fix latency',
      tools: ['terminal (running)']
    }) as { text: string }
    expect(out).toEqual({ text: '' })
    expect(gatewayRequest).toHaveBeenCalledWith('llm.oneshot', expect.objectContaining({
      task: 'tts_audio_tags', session_id: 'voice-session',
      max_tokens: 180
    }))
  })
})

describe('rev 66: renderer streaming PCM player (speech.ts) & narrator short-reply fast path', () => {
  it('plays 24 kHz mono PCM with odd-byte carry, volume, setSinkId wait before chunk 1, and barge-in stop', async () => {
    useVoicePrefs.getState().set({ volume: 0.7, playbackRate: 1, outputDeviceId: 'spk-2' })
    FakeAudioContext.holdSink = () => {}
    const listeners = new Set<(ev: VoiceStreamEvent) => void>()
    const emit = (ev: VoiceStreamEvent) => listeners.forEach(fn => fn(ev))
    const sent: Array<{ id: string; frame: { text?: string; done?: boolean } }> = []
    const stoppedIds: string[] = []
    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.stubGlobal('window', {
      voice: {
        speak: vi.fn(),
        streamStart: vi.fn(async () => ({ streamId: 'st-1' })),
        streamSend: vi.fn(async (id: string, frame: { text?: string; done?: boolean }) => { sent.push({ id, frame }) }),
        streamStop: vi.fn(async (id: string) => { stoppedIds.push(id) }),
        onStreamEvent: (fn: (ev: VoiceStreamEvent) => void) => { listeners.add(fn); return () => listeners.delete(fn) }
      }
    })

    const v = voice('conversation')
    v.push('First sentence.')
    v.push('Second sentence.')
    v.end()
    await tick()

    expect(sent).toEqual([
      { id: 'st-1', frame: { text: 'First sentence. ' } },
      { id: 'st-1', frame: { text: 'Second sentence. ' } },
      { id: 'st-1', frame: { done: true } }
    ])

    emit({ streamId: 'st-1', type: 'start', sampleRate: 24_000, channels: 1 })
    const raw = new Uint8Array(new Int16Array([16384, -16384, 8192, -8192]).buffer)
    emit({ streamId: 'st-1', type: 'pcm', chunk: raw.slice(0, 5) })
    emit({ streamId: 'st-1', type: 'pcm', chunk: raw.slice(5) })

    const ctx = FakeAudioContext.all[0]
    expect(ctx.sinkId).toBe('spk-2')
    expect(ctx.sources).toHaveLength(0)

    FakeAudioContext.holdSink?.()
    await tick()

    expect(speaking()).toEqual({ state: 'playing', who: 'conversation' })
    expect(playingClip()).toBeGreaterThan(0)
    expect(ctx.gainNodes[0].gain.value).toBe(0.7)
    expect(ctx.sources).toHaveLength(2)
    expect(ctx.sources[0].sinkReadyAtStart).toBe(true)
    expect(ctx.sources[0].buffer.length).toBe(2)
    expect(ctx.sources[1].buffer.length).toBe(2)
    expect(ctx.sources[0].buffer.data[0]).toBeCloseTo(0.5, 4)
    expect(ctx.sources[1].buffer.data[0]).toBeCloseTo(0.25, 4)
    expect(ctx.sources[1].startedAt!).toBeCloseTo(ctx.sources[0].startedAt! + ctx.sources[0].buffer.duration, 6)

    stop()
    expect(await v.done).toBe('stopped')
    expect(stoppedIds).toEqual(['st-1'])
    expect(ctx.closed).toBe(true)
    expect(isSpeaking()).toBe(false)
  })

  it('uses pitch-preserving unary <audio> instead of Web Audio PCM when playbackRate !== 1', async () => {
    useVoicePrefs.getState().set({ playbackRate: 1.25 })
    const streamStart = vi.fn(async () => ({ streamId: 'unused' }))
    const unarySpeak = vi.fn(async () => ({ ok: true, data_url: 'data:audio/mpeg;base64,AAA' }))
    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.stubGlobal('Audio', FakeAudio)
    vi.stubGlobal('window', {
      voice: {
        speak: unarySpeak,
        streamStart,
        streamSend: vi.fn(),
        streamStop: vi.fn(),
        onStreamEvent: () => () => {}
      }
    })

    const reading = speak('Faster playback keeps exact pitch.', 'auto')
    await tick()
    expect(streamStart).not.toHaveBeenCalled()
    expect(unarySpeak).toHaveBeenCalledWith('Faster playback keeps exact pitch.')
    expect(FakeAudio.all[0].playbackRate).toBe(1.25)
    FakeAudio.all[0].end()
    await reading
  })

  it('falls back seamlessly on non-mono channels and rejects on mid-reply error after audio started', async () => {
    const listeners = new Set<(ev: VoiceStreamEvent) => void>()
    const emit = (ev: VoiceStreamEvent) => listeners.forEach(fn => fn(ev))
    const unarySpeak = vi.fn(async () => ({ ok: true, data_url: 'data:audio/mpeg;base64,AAA' }))
    let nextId = 0
    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.stubGlobal('Audio', FakeAudio)
    vi.stubGlobal('window', {
      voice: {
        speak: unarySpeak,
        streamStart: vi.fn(async () => ({ streamId: `st-${++nextId}` })),
        streamSend: vi.fn(async () => {}),
        streamStop: vi.fn(async () => {}),
        onStreamEvent: (fn: (ev: VoiceStreamEvent) => void) => { listeners.add(fn); return () => listeners.delete(fn) }
      }
    })

    const r1 = speak('Stereo guard sentence.', 'auto')
    await tick()
    emit({ streamId: 'st-1', type: 'start', sampleRate: 24_000, channels: 2 })
    await tick()
    expect(unarySpeak).toHaveBeenCalledWith('Stereo guard sentence.')
    FakeAudio.all[0].end()
    await r1

    const v2 = voice('conversation')
    v2.push('Part one.')
    await tick()
    emit({ streamId: 'st-2', type: 'start', sampleRate: 24_000, channels: 1 })
    emit({ streamId: 'st-2', type: 'pcm', chunk: new Uint8Array(new Int16Array([1000, -1000]).buffer) })
    emit({ streamId: 'st-2', type: 'error', reason: 'stream closed' })
    await expect(v2.done).rejects.toThrow(/stream closed/)
    expect(isSpeaking()).toBe(false)
  })

  it('skips narrator LLM round-trip for natural 2-3 sentence plain replies up to 350 chars', async () => {
    const plain = 'Your voice pipeline is now streaming raw PCM from ElevenLabs Flash and running Whisper on the RTX 4070 GPU. Latency dropped from over eight seconds to under half a second, and the voice drift is completely gone.'
    expect(plain.length).toBeGreaterThan(180)
    expect(plain.length).toBeLessThan(350)
    expect(shouldSummarizeFinal(plain, plain)).toBe(false)
    const narrate = vi.fn()
    expect(await narrateFinalReply(plain, 'test', [], narrate)).toBe(plain)
    expect(narrate).not.toHaveBeenCalled()
  })
})
