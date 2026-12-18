// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDictation } from '../src/renderer/chat/Composer'
import { createLoop, type Deps, reduce, type Snap } from '../src/renderer/chat/voiceLoop'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')
const tick = async () => { for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0) }

// ---- dictation (C1, C5): a fake microphone that is asked for and answered by hand ----

function microphone() {
  const tracks: Array<{ stop: ReturnType<typeof vi.fn> }> = []
  const answers: Array<() => void> = []
  const recorders: Array<{ state: string; stop: ReturnType<typeof vi.fn> }> = []
  const getUserMedia = vi.fn(() => new Promise<MediaStream>(resolve => {
    const track = { stop: vi.fn() }
    tracks.push(track)
    answers.push(() => resolve({ getTracks: () => [track] } as unknown as MediaStream))
  }))
  class Recorder {
    static isTypeSupported = () => true
    state = 'inactive'; mimeType = 'audio/webm'; ondataavailable: unknown = null; onstop: (() => void) | null = null
    stop = vi.fn(() => { this.state = 'inactive'; this.onstop?.() })
    constructor() { recorders.push(this) }
    start() { this.state = 'recording' }
  }
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia, enumerateDevices: async () => [], addEventListener() {}, removeEventListener() {} } })
  vi.stubGlobal('MediaRecorder', Recorder)
  vi.stubGlobal('voice', { warm: async () => {}, transcribe: async () => ({ text: '' }) })
  ;(window as unknown as { voice: unknown }).voice = { warm: async () => {}, transcribe: async () => ({ text: '' }) }
  return { tracks, recorders, getUserMedia, answer: async (i = 0) => { await act(async () => { answers[i]() }) } }
}

describe('audit 36 C: dictation', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('C1: a second click before the microphone answers opens no second stream', async () => {
    const mic = microphone()
    const { result } = renderHook(() => useDictation(() => {}, () => {}))
    await act(async () => { result.current.toggle() })
    await act(async () => { result.current.toggle() })
    expect(mic.getUserMedia).toHaveBeenCalledTimes(1)
    await mic.answer()
    expect(mic.recorders).toHaveLength(1)
    expect(result.current.state).toBe('recording')
  })

  it('C1: a refused microphone lets the next click try again', async () => {
    const mic = microphone()
    mic.getUserMedia.mockImplementationOnce(() => Promise.reject(new Error('denied')))
    const errors: string[] = []
    const { result } = renderHook(() => useDictation(() => {}, text => errors.push(text)))
    await act(async () => { result.current.toggle() })
    expect(errors[0]).toMatch(/denied/)
    await act(async () => { result.current.toggle() })
    expect(mic.getUserMedia).toHaveBeenCalledTimes(2)
  })

  it('C5: closing the tab while it records stops the recorder and lets the microphone go', async () => {
    const mic = microphone()
    const { result, unmount } = renderHook(() => useDictation(() => {}, () => {}))
    await act(async () => { result.current.toggle() })
    await mic.answer()
    expect(mic.recorders[0].state).toBe('recording')
    unmount()
    expect(mic.recorders[0].stop).toHaveBeenCalled()
    expect(mic.tracks[0].stop).toHaveBeenCalled()
  })

  it('C5: closing it while the microphone is still being asked for lets that stream go too', async () => {
    const mic = microphone()
    const { result, unmount } = renderHook(() => useDictation(() => {}, () => {}))
    await act(async () => { result.current.toggle() })
    unmount()
    await mic.answer()
    expect(mic.recorders).toHaveLength(0)
    expect(mic.tracks[0].stop).toHaveBeenCalled()
  })
})

// ---- the voice loop (C2, C6) ----

function scene() {
  vi.useFakeTimers()
  const chat: Snap = { sessionId: 'a', busy: false, asking: false, rows: [], texts: [], open: false }
  const watchers = new Set<() => void>()
  const notify = () => watchers.forEach(fn => fn())
  type R = { blob: Blob | null; long: boolean }
  const takes: Array<{ on: { hearing(): void }; hold: boolean; finish(r: R): void; cancel: ReturnType<typeof vi.fn> }> = []
  const mic = {
    level: () => 0,
    take(on: { hearing(): void }, hold = false) {
      let finish!: (r: R) => void
      const done = new Promise<R>(resolve => { finish = resolve })
      const take = { on, hold, finish, cancel: vi.fn(), join: vi.fn(), roll: vi.fn(), done }
      takes.push(take)
      return take
    },
    release: vi.fn()
  }
  const reader = {
    hooks: {} as Parameters<NonNullable<Deps['reader']>>[0], stopped: false, live: false, saw: false,
    feed() {}, end() {}, stop() { reader.stopped = true }, claimed: () => reader.saw, active: () => reader.live, said: () => 'Hello there.'
  }
  const transcripts: string[] = []
  const sent: string[] = []
  const hush = vi.fn()
  const deps: Deps = {
    open: async () => mic,
    transcribe: async () => transcripts.shift() ?? '',
    send: async words => { sent.push(words); chat.busy = true; notify(); return true },
    speak: () => new Promise<void>(() => {}),
    hush,
    snap: () => chat,
    watch: fn => { watchers.add(fn); return () => { watchers.delete(fn) } },
    onChange: () => {},
    tell: () => {},
    bargeIn: () => true,
    clip: () => 1,
    reader: hooks => { reader.hooks = hooks; return reader as never },
    interrupt: () => Promise.resolve()
  }
  const loop = createLoop(deps)
  const say = async (text: string) => {
    transcripts.push(text)
    takes[takes.length - 1].on.hearing()
    takes[takes.length - 1].finish({ blob: new Blob(['x']), long: true })
    await tick()
  }
  return { loop, takes, say, sent, hush, reader, chat, notify, transcripts, phase: () => loop.get().phase }
}

describe('audit 36 C: the voice loop', () => {
  afterEach(() => { vi.useRealTimers() })

  it('C2: ending the conversation while it speaks leaves no interval of the barge-in watcher behind', async () => {
    const s = scene()
    await s.loop.start()
    await s.say('run the build')
    s.chat.busy = false; s.chat.rows = [{ role: 'assistant', text: 'The build finished without errors.', duration_s: 2 }]; s.notify()
    await tick()
    expect(s.phase()).toBe('speaking')
    expect(vi.getTimerCount()).toBeGreaterThan(0) // the watcher runs while it speaks
    s.loop.stop()
    expect(s.phase()).toBe('idle')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('C6: a question that comes up while the reply is being read pauses the loop; a spoken yes is not a message', async () => {
    expect(reduce({ phase: 'speaking', failures: 0, stopped: null }, { t: 'asked' }).phase).toBe('asking')
    const s = scene()
    await s.loop.start()
    await s.say('run the build')
    s.reader.saw = s.reader.live = true; s.reader.hooks.onStart?.(); await tick()
    expect(s.phase()).toBe('speaking')
    const held = s.takes[s.takes.length - 1]
    expect(held.hold).toBe(true)
    s.chat.asking = true; s.notify(); await tick()
    expect(s.phase()).toBe('asking')
    expect(s.hush).toHaveBeenCalled() // the voice is silenced
    expect(s.reader.stopped).toBe(true)
    expect(held.cancel).toHaveBeenCalled() // the held take is let go
    s.transcripts.push('yes'); held.finish({ blob: new Blob(['x']), long: true }); await tick()
    expect(s.sent).toEqual(['run the build']) // nothing was sent
    expect(s.phase()).toBe('asking')
    s.chat.asking = false; s.notify(); await tick()
    expect(s.phase()).toBe('waiting')
  })
})

// ---- the message field, the transcript and the hook: pins on the source (these modules touch the DOM) ----

describe('audit 36 C: pins', () => {
  const composer = read('src/renderer/chat/Composer.tsx')

  it('C3: narrowing the @ list puts the highlight back on the first row, and Enter never takes undefined', () => {
    expect(composer).toMatch(/\.includes\(word\)\)\); setActive\(0\) \}/)
    expect(composer).toContain('complete(slash[active] ?? slash[0])')
  })

  it('C4: the first Esc in an empty field silences the voice, the next stops the reply; the list-closing Esc is consumed', () => {
    expect(composer).toContain("if (event.key === 'Escape') { event.preventDefault(); setSlash([]); return }")
    expect(composer).toContain("if (event.key === 'Escape' && turn.busy && !text) { event.preventDefault(); if (!pane && isSpeaking()) stopSpeech(); else stopTurn(); return }")
  })

  it('H7: a failed Open Hermes Desktop is told in the field\'s red line', () => {
    expect(composer).toMatch(/openNative\(\)\.then\(error => \{ if \(error\) setFailed\(`Hermes Desktop did not open: \$\{error\}`\) \}\)/)
  })

  it('S-8: plain text dropped on the field goes into it', () => {
    expect(composer).toContain("if (dropped.trim()) { setText(current => composeInto(current, dropped, true)); box.current?.focus(); return }")
    expect(composer).not.toContain("/^@(file|folder):/.test(reference)")
  })

  it('Resume: both resume buttons are disabled, with their reason, while one runs', () => {
    expect(composer).toContain("disabled={resuming} onClick={() => resume('held')}")
    expect(composer).toContain('disabled={resuming} onClick={() => resume(entry.id, entry.id)}')
    expect(composer).toContain('.finally(() => setResuming(false))')
  })

  it('S-5: the fold toggle of a process tree is at least 20 px tall', () => {
    expect(read('src/renderer/chat/Transcript.tsx')).toMatch(/<button type="button" className="flex min-h-5 w-full min-w-0 items-center/)
  })
})
