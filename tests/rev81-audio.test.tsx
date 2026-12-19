// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerVoiceIpc, stopAllVoiceStreams, type VoiceStreamSocket } from '../src/main/voice'
import { Composer, PTT_HOLD_DELAY_MS } from '../src/renderer/chat/Composer'
import { resetDrafts } from '../src/renderer/chat/drafts'
import { type LiveWords, openLiveWords, pcmOf } from '../src/renderer/chat/liveWords'
import { EMPTY_TURN } from '../src/renderer/chat/reduceTurn'
import { useChat } from '../src/renderer/chat/useChat'
import { useWakeWord } from '../src/renderer/chat/useWakeWord'
import { createLoop, type Mic, type Snap, type Take, type Taken } from '../src/renderer/chat/voiceLoop'
import { parseVoicePrefs, useVoicePrefs } from '../src/renderer/chat/voicePrefs'
import type { VoiceListenEvent } from '../src/shared/types'

const tick = (ms = 0) => new Promise<void>(resolve => setTimeout(resolve, ms))
const w = window as unknown as Record<string, unknown>

// ---------------- main: the live-STT socket ----------------

class FakeWebSocket implements VoiceStreamSocket {
  static all: FakeWebSocket[] = []
  binaryType = 'blob'
  readyState = 0
  sent: Array<string | Uint8Array> = []
  closed = false
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  onclose: (() => void) | null = null
  constructor(public url: string, public protocols: string[]) { FakeWebSocket.all.push(this) }
  send(data: string | Uint8Array) { this.sent.push(data) }
  close() { this.closed = true; this.readyState = 3 }
  open() { this.readyState = 1; this.onopen?.() }
  emit(data: unknown) { this.onmessage?.({ data }) }
}

const SECRET_CONFIG = (stt: Record<string, unknown>) => ({ ok: true, stt: { mode: 'direct', api_key: 'sk-secret-provider-key', ...stt }, tts: { mode: 'direct', api_key: 'sk-secret-tts' } })

function setupMain(config: () => Promise<unknown>, listenFinalTimeoutMs?: number) {
  const handlers = new Map<string, (ev: unknown, ...args: unknown[]) => unknown>()
  const pushed: Array<{ channel: string; ev: unknown }> = []
  const webContents = { send: vi.fn((channel: string, ev: unknown) => { pushed.push({ channel, ev }) }) }
  const win = { isDestroyed: () => false, webContents } as never
  const ipcMain = { handle: (ch: string, fn: never) => { handlers.set(ch, fn) } } as never
  const fetchJson = vi.fn(async (path: string) => (path === '/api/audio/voice-config' ? config() : { ok: true }))
  registerVoiceIpc(ipcMain, () => win, undefined, {
    mintDial: async () => ({ url: 'ws://127.0.0.1:41234/api/audio/transcribe-stream', protocols: ['hermes-gateway-v1', 'hermes-gateway-ticket.secret-ticket'] }),
    createSocket: (url, protocols) => new FakeWebSocket(url, protocols),
    fetchJson: fetchJson as never,
    listenFinalTimeoutMs
  })
  const call = (ch: string, ...args: unknown[]) => handlers.get(ch)!({ sender: webContents }, ...args)
  return { handlers, pushed, fetchJson, call, other: (ch: string, ...args: unknown[]) => handlers.get(ch)!({ sender: {} }, ...args) }
}

afterEach(() => { stopAllVoiceStreams(); FakeWebSocket.all = [] })

describe('rev 81: main opens live STT only when the host offers it, and keeps tickets and keys', () => {
  it('refuses other senders and bad arguments, and answers null when the host has no live words (or is too old to say)', async () => {
    const none = setupMain(async () => SECRET_CONFIG({ streaming: false, preview: false }))
    await expect(none.other('voice:listen-start', 'dictation', 48_000)).rejects.toThrow(/workstation window only/)
    expect(() => none.other('voice:listen-audio', 'x', new ArrayBuffer(4))).toThrow(/workstation window only/)
    await expect(none.call('voice:listen-start', 'record-everything', 48_000)).rejects.toThrow(/purpose/)
    await expect(none.call('voice:listen-start', 'dictation', 96_000)).rejects.toThrow(/sample rate/)
    expect(await none.call('voice:listen-start', 'dictation', 48_000)).toBeNull()
    // Voice chat is gated by its own flags: dictation's do not open it.
    const dictOnly = setupMain(async () => SECRET_CONFIG({ streaming: true, preview: true, streaming_conversation: false, preview_conversation: false }))
    expect(await dictOnly.call('voice:listen-start', 'conversation', 48_000)).toBeNull()
    const old = setupMain(async () => { throw new Error('404: Not Found') })
    expect(await old.call('voice:listen-start', 'dictation', 48_000)).toBeNull()
    expect(FakeWebSocket.all).toHaveLength(0)
  })

  it('a real wire: partials go to the window, the final transcript comes back from stop, and no ticket or key crosses', async () => {
    const m = setupMain(async () => SECRET_CONFIG({ streaming: true, preview: false }))
    const res = await m.call('voice:listen-start', 'dictation', 48_000) as { listenId: string; preview: boolean }
    expect(res.preview).toBe(false)
    expect(JSON.stringify(res)).not.toMatch(/secret/)
    const ws = FakeWebSocket.all[0]
    expect(ws.url).toBe('ws://127.0.0.1:41234/api/audio/transcribe-stream')
    expect(ws.protocols).toContain('hermes-gateway-ticket.secret-ticket')
    expect(ws.binaryType).toBe('arraybuffer')

    m.call('voice:listen-audio', res.listenId, new Int16Array([1, 2, 3, 4]).buffer) // queued while connecting
    ws.open()
    expect(ws.sent[0]).toBe('{"sample_rate":48000}')
    expect((ws.sent[1] as Uint8Array).byteLength).toBe(8)
    m.call('voice:listen-audio', res.listenId, new ArrayBuffer(64 * 1024 + 2)) // oversized: dropped
    expect(ws.sent).toHaveLength(2)

    ws.emit(JSON.stringify({ type: 'partial', text: 'check the prod' }))
    expect(m.pushed).toEqual([{ channel: 'voice:listen-event', ev: { listenId: res.listenId, text: 'check the prod' } satisfies VoiceListenEvent }])

    const stopping = m.call('voice:listen-stop', res.listenId) as Promise<{ text: string | null }>
    expect(ws.sent[2]).toBe('{"eos":true}')
    ws.emit(JSON.stringify({ type: 'final', transcript: ' Check the production build. ', provider: 'openai' }))
    expect(await stopping).toEqual({ text: 'Check the production build.' })
    expect(ws.closed).toBe(true)
    expect(JSON.stringify(m.pushed)).not.toMatch(/secret/)
  })

  it('a preview (no wire): asks ?mode=preview for voice chat, stops sending past 30 s, and stop gives no text so the recording is read', async () => {
    const m = setupMain(async () => SECRET_CONFIG({ streaming_conversation: false, preview_conversation: true }))
    const res = await m.call('voice:listen-start', 'conversation', 8_000) as { listenId: string; preview: boolean }
    expect(res.preview).toBe(true)
    const ws = FakeWebSocket.all[0]
    expect(ws.url).toBe('ws://127.0.0.1:41234/api/audio/transcribe-stream?purpose=conversation&mode=preview')
    ws.open()
    const second = new ArrayBuffer(8_000 * 2)
    for (let i = 0; i < 31; i++) m.call('voice:listen-audio', res.listenId, second)
    expect(ws.sent.filter(f => typeof f !== 'string')).toHaveLength(30)
    expect(await m.call('voice:listen-stop', res.listenId)).toEqual({ text: null })
    expect(ws.sent).not.toContain('{"eos":true}')
    expect(ws.closed).toBe(true)
  })

  it('abandons a stalled connection rather than accepting a transcript with dropped audio', async () => {
    const m = setupMain(async () => SECRET_CONFIG({ streaming: true }), 30)
    const a = await m.call('voice:listen-start', 'dictation', 48_000) as { listenId: string }
    for (let n = 0; n < 70; n++) m.call('voice:listen-audio', a.listenId, new ArrayBuffer(8192))
    expect(FakeWebSocket.all[0].closed).toBe(true)
    expect(await m.call('voice:listen-stop', a.listenId)).toEqual({ text: null })
  })

  it('an error frame, a late final and a host reset all end in null: the recording stays the fallback', async () => {
    const m = setupMain(async () => SECRET_CONFIG({ streaming: true }), 30)
    const a = await m.call('voice:listen-start', 'dictation', 16_000) as { listenId: string }
    FakeWebSocket.all[0].open()
    FakeWebSocket.all[0].emit(JSON.stringify({ type: 'error', message: 'no live STT for the configured provider' }))
    expect(await m.call('voice:listen-stop', a.listenId)).toEqual({ text: null })

    const b = await m.call('voice:listen-start', 'dictation', 16_000) as { listenId: string }
    FakeWebSocket.all[1].open()
    expect(await m.call('voice:listen-stop', b.listenId)).toEqual({ text: null }) // nothing came within the bound
    expect(FakeWebSocket.all[1].closed).toBe(true)

    const c = await m.call('voice:listen-start', 'dictation', 16_000) as { listenId: string }
    const stopping = m.call('voice:listen-stop', c.listenId)
    stopAllVoiceStreams() // gateway restart, reload, quit
    expect(await stopping).toEqual({ text: null })
    expect(FakeWebSocket.all[2].closed).toBe(true)
    m.call('voice:listen-cancel', c.listenId) // harmless twice
  })

  it('a socket that never opens is given up after 5 s, so the end of a dictation is never held by it', async () => {
    vi.useFakeTimers()
    try {
      const m = setupMain(async () => SECRET_CONFIG({ streaming: true }))
      const res = await m.call('voice:listen-start', 'dictation', 16_000) as { listenId: string }
      vi.advanceTimersByTime(5_000)
      expect(FakeWebSocket.all[0].closed).toBe(true)
      expect(await m.call('voice:listen-stop', res.listenId)).toEqual({ text: null })
    } finally { vi.useRealTimers() }
  })
})

// ---------------- renderer: the live words of one recording ----------------

function fakeVoice(o: { preview?: boolean; final?: string | null; none?: boolean; transcript?: string } = {}) {
  const listeners = new Set<(ev: VoiceListenEvent) => void>()
  const voice = {
    warm: vi.fn().mockResolvedValue(undefined),
    transcribe: vi.fn().mockResolvedValue({ text: o.transcript ?? 'From the recording' }),
    speak: vi.fn().mockResolvedValue({ ok: true, data_url: 'data:audio/mpeg;base64,AA==' }),
    narrate: vi.fn().mockResolvedValue({ text: '' }),
    listenStart: vi.fn(async () => (o.none ? null : { listenId: 'L1', preview: Boolean(o.preview) })),
    listenAudio: vi.fn(async () => {}),
    listenStop: vi.fn(async () => ({ text: o.final ?? null })),
    listenCancel: vi.fn(async () => {}),
    onListenEvent: vi.fn((fn: (ev: VoiceListenEvent) => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }),
    emit: (text: string, listenId = 'L1') => listeners.forEach(fn => fn({ listenId, text })),
    listening: () => listeners.size
  }
  w.voice = voice
  return voice
}

describe('rev 81: live words in the window', () => {
  it('pcmOf makes s16le and a level on the meter scale', () => {
    expect(pcmOf(new Float32Array(256)).level).toBe(0)
    const loud = pcmOf(Float32Array.from({ length: 256 }, (_, i) => (i % 2 ? 0.5 : -0.5)))
    expect(loud.level).toBe(1)
    expect(Array.from(new Int16Array(pcmOf(Float32Array.from([1, -1, 0])).pcm))).toEqual([32767, -32768, 0])
  })

  it('buffers audio until main answers, shows only its own partials, and finishes with the wire final', async () => {
    const v = fakeVoice({ final: 'Hello there.' })
    const seen: string[] = []
    const words = openLiveWords('dictation', 48_000, t => seen.push(t), [new ArrayBuffer(2)])
    words.push(new ArrayBuffer(4))
    await waitFor(() => expect(v.listenAudio).toHaveBeenCalledTimes(2))
    expect(v.listenAudio.mock.calls.map(c => (c as unknown[])[1] as ArrayBuffer).map(b => b.byteLength)).toEqual([2, 4]) // pre-roll first
    v.emit('hel'); v.emit('someone else', 'L2')
    expect(seen).toEqual(['hel'])
    expect(await words.finish(1_000)).toBe('Hello there.')
    expect(v.listening()).toBe(0)
    words.push(new ArrayBuffer(4))
    expect(v.listenAudio).toHaveBeenCalledTimes(2) // nothing after the end
  })

  it('a preview, an empty final, a slow final, no live STT and an older preload all give null (read the recording)', async () => {
    let v = fakeVoice({ preview: true })
    let words = openLiveWords('conversation', 48_000, () => {})
    await tick()
    expect(await words.finish(1_000)).toBeNull()
    expect(v.listenStop).not.toHaveBeenCalled()
    expect(v.listenCancel).toHaveBeenCalledWith('L1')

    v = fakeVoice({ final: '   ' })
    expect(await openLiveWords('dictation', 48_000, () => {}).finish(1_000)).toBeNull()

    v = fakeVoice()
    v.listenStop.mockImplementation(() => new Promise(() => {}))
    words = openLiveWords('dictation', 48_000, () => {})
    expect(await words.finish(20)).toBeNull()
    expect(v.listenCancel).toHaveBeenCalled()

    fakeVoice({ none: true })
    expect(await openLiveWords('dictation', 48_000, () => {}).finish(1_000)).toBeNull()
    w.voice = { transcribe: vi.fn() }
    expect(await openLiveWords('dictation', 48_000, () => {}).finish(1_000)).toBeNull()
  })

  it('a cancel before main answers still closes the socket main opened, and shows no words', async () => {
    const v = fakeVoice()
    const seen: string[] = []
    const words = openLiveWords('dictation', 48_000, t => seen.push(t))
    words.cancel()
    await tick()
    expect(v.listenCancel).toHaveBeenCalledWith('L1')
    v.emit('late')
    expect(seen).toEqual([])
  })
})

// ---------------- the voice loop: the final transcript, once ----------------

function loopScene(words: LiveWords | null, transcribe = vi.fn(async () => 'From the recording')) {
  let resolveTake!: (t: Taken) => void
  let onHearing!: () => void
  // Each take is new: the loop opens the next one after the message is sent, and that one never ends here.
  const mic: Mic = { take: on => { onHearing = on.hearing; const take: Take = { done: new Promise(r => { resolveTake = r }), cancel: vi.fn(), join: vi.fn(), roll: vi.fn() }; return take }, level: () => 0, release: vi.fn() }
  const send = vi.fn(async () => true)
  const snap = (): Snap => ({ sessionId: 's1', busy: false, asking: false, rows: [] })
  const loop = createLoop({ open: async () => mic, transcribe, send, speak: async () => {}, hush: () => {}, snap, watch: () => () => {}, onChange: () => {}, tell: () => {} })
  return { loop, send, transcribe, hear: () => onHearing(), end: (long: boolean) => resolveTake({ blob: long ? new Blob(['a']) : null, long, words }) }
}

describe('rev 81: voice chat uses the wire final when there is one, and reads the recording otherwise', () => {
  it('a streamed take is sent from its final, without transcribing the recording a second time', async () => {
    const words = { push: vi.fn(), finish: vi.fn(async () => 'Turn on the lights.'), cancel: vi.fn() }
    const s = loopScene(words)
    await s.loop.start(); s.hear(); s.end(true)
    await waitFor(() => expect(s.send).toHaveBeenCalledWith('Turn on the lights.'))
    expect(words.finish).toHaveBeenCalledWith(1_500)
    expect(s.transcribe).not.toHaveBeenCalled()
  })

  it('a preview or failed stream falls back to the recording; a blip cancels its words', async () => {
    const words = { push: vi.fn(), finish: vi.fn(async () => null), cancel: vi.fn() }
    const s = loopScene(words)
    await s.loop.start(); s.hear(); s.end(true)
    await waitFor(() => expect(s.send).toHaveBeenCalledWith('From the recording'))
    expect(s.transcribe).toHaveBeenCalledOnce()

    const blipWords = { push: vi.fn(), finish: vi.fn(), cancel: vi.fn() }
    const b = loopScene(blipWords)
    await b.loop.start(); b.hear(); b.end(false)
    await waitFor(() => expect(blipWords.cancel).toHaveBeenCalled())
    expect(blipWords.finish).not.toHaveBeenCalled()
    expect(b.transcribe).not.toHaveBeenCalled()
  })
})

// ---------------- the message field: dictation and Hold Left Alt ----------------

class FakeRecorder {
  static isTypeSupported = () => true
  state: 'inactive' | 'recording' = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  start() { this.state = 'recording' }
  stop() {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' }) })
    this.onstop?.()
  }
}

class FakeCtx {
  static all: FakeCtx[] = []
  sampleRate = 48_000
  destination = {}
  closed = false
  node: { onaudioprocess: ((e: unknown) => void) | null; connect: () => void; disconnect: () => void } | null = null
  constructor() { FakeCtx.all.push(this) }
  resume() { return Promise.resolve() }
  close() { this.closed = true; return Promise.resolve() }
  createMediaStreamSource() { return { connect: () => {}, disconnect: () => {} } }
  createScriptProcessor() { this.node = { onaudioprocess: null, connect: () => {}, disconnect: () => {} }; return this.node }
  feed(value: number) { this.node?.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(4096).fill(value) } }) }
}

describe('rev 81: the message field shows the live words and the level, and keeps the transcript authoritative', () => {
  beforeEach(() => {
    resetDrafts()
    FakeCtx.all = []
    useVoicePrefs.setState({ prefs: { ...parseVoicePrefs(null), conversation: false, readAloud: false, pushToTalk: true, narrateProgress: false }, muted: false, dictating: false, hasMic: true, pttSpeech: null })
    useWakeWord.setState({ enabled: false, listening: false, paused: false, available: true, ownedByUs: false, phrase: 'hey hermes', provider: '', hint: '', pending: false, audioSilent: false })
    useChat.setState({ sessionId: 's1', subscriptionId: 'sub1', rows: [], turn: EMPTY_TURN, attachments: [], queue: [], busyMode: 'queue' })
    ;(globalThis as unknown as Record<string, unknown>).MediaRecorder = FakeRecorder
    ;(globalThis as unknown as Record<string, unknown>).AudioContext = FakeCtx
    const fakeTrack = { stop: vi.fn(), enabled: true }
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { addEventListener: vi.fn(), removeEventListener: vi.fn(), getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [fakeTrack], getAudioTracks: () => [fakeTrack] }) } })
    w.gw = { request: vi.fn().mockResolvedValue({ items: [] }), status: vi.fn().mockResolvedValue({ state: 'ready' }), onStatus: vi.fn(() => () => {}), onEvent: vi.fn(() => () => {}) }
    w.shell = { pathForFile: () => '', attachPaths: vi.fn().mockResolvedValue([]), pickAttachments: vi.fn().mockResolvedValue([]), openNative: vi.fn().mockResolvedValue('') }
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); delete (globalThis as unknown as Record<string, unknown>).AudioContext })

  it('dictation with a preview: words and bars while it records, then the recording\'s transcript lands, not the preview', async () => {
    const v = fakeVoice({ preview: true, transcript: 'Check the production build.' })
    render(createElement(Composer))
    // Prompt Library sits in the idle slot beside Send; open Listening menu to start manual click dictation.
    expect(screen.getByRole('button', { name: 'Prompt Library' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Listening' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Dictate into box' }))
    await waitFor(() => expect(v.onListenEvent).toHaveBeenCalled())
    expect(v.listenStart).toHaveBeenCalledWith('dictation', 48_000)
    const bars = document.querySelectorAll<HTMLElement>('[data-mic-bars] > span')
    expect(bars).toHaveLength(5)
    act(() => { FakeCtx.all[0].feed(0.3) })
    expect(bars[2].style.transform).toBe('scaleY(1)')
    expect(v.listenAudio).toHaveBeenCalled()
    act(() => { v.emit('check the prod') })
    expect(document.querySelector('[data-live-words]')?.textContent).toBe('check the prod')

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Recording \d+:\d\d: click to stop/ })) })
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toBe('Check the production build.'))
    expect(v.transcribe).toHaveBeenCalledOnce()
    expect(v.listenStop).not.toHaveBeenCalled() // a preview never gives the text
    expect(FakeCtx.all[0].closed).toBe(true)
    expect(document.querySelector('[data-live-words]')).toBeNull()
  })

  it('Hold Left Alt over a real wire: the final is sent once, the recording is not transcribed again', async () => {
    const v = fakeVoice({ final: 'Ship it.' })
    const send = vi.fn().mockImplementation(async () => { useChat.setState(s => ({ turn: { ...s.turn, busy: true } })) })
    useChat.setState({ send: send as never })
    render(createElement(Composer))
    const box = screen.getByRole('textbox', { name: 'Message' })
    box.focus()
    fireEvent.keyDown(box, { key: 'Alt', code: 'AltLeft', altKey: true })
    await tick(PTT_HOLD_DELAY_MS + 40)
    await waitFor(() => expect(screen.getByText(/Release L-Alt/i)).toBeTruthy())
    expect(document.querySelector('[data-ptt-recording] [data-mic-bars]')).toBeTruthy()
    await waitFor(() => expect(v.onListenEvent).toHaveBeenCalled())
    act(() => { v.emit('ship') })
    expect(document.querySelector('[data-live-words]')?.textContent).toBe('ship')
    await act(async () => { fireEvent.keyUp(window, { key: 'Alt', code: 'AltLeft' }) })
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.stringContaining('Ship it.'), undefined, true))
    expect(send).toHaveBeenCalledOnce()
    expect(v.transcribe).not.toHaveBeenCalled()
  })

  it('Alt+Tab while holding cancels: the socket closes, nothing is read or sent, and no words stay', async () => {
    const v = fakeVoice({ final: 'Never sent.' })
    const send = vi.fn()
    useChat.setState({ send: send as never })
    render(createElement(Composer))
    const box = screen.getByRole('textbox', { name: 'Message' })
    box.focus()
    fireEvent.keyDown(box, { key: 'Alt', code: 'AltLeft', altKey: true })
    await tick(PTT_HOLD_DELAY_MS + 40)
    await waitFor(() => expect(v.onListenEvent).toHaveBeenCalled())
    act(() => { v.emit('never') })
    act(() => { fireEvent.blur(window) })
    await tick(10)
    expect(v.listenCancel).toHaveBeenCalledWith('L1')
    expect(v.listenStop).not.toHaveBeenCalled()
    expect(v.transcribe).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(document.querySelector('[data-live-words]')).toBeNull()
    expect(FakeCtx.all[0].closed).toBe(true)
  })
})