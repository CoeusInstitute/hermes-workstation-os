// @vitest-environment jsdom
// What the voice does when the conversation in the right column changes (a session tab is switched) while it is on.
import { waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTurnNarrator, NARRATOR_TIMING } from '../src/renderer/chat/narrator'
import { readAloud, speaking, stop as stopSpeech, watchReplies } from '../src/renderer/chat/speech'
import { createLoop } from '../src/renderer/chat/voiceLoop'

const w = window as unknown as Record<string, unknown>

/** A clip that plays until it is paused: the voice stays `playing` for as long as the test wants. */
class FakeAudio {
  volume = 1
  playbackRate = 1
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(public src: string) {}
  play() { return Promise.resolve() }
  pause() {}
}

const idle = { busy: false, tools: [] as never[], subs: [] as never[], wait: '', phase: 'idle' as const, prompt: null }
const running = { busy: true, tools: [{ id: 't1', name: 'terminal', context: 'npm run dist', status: 'running' }] as never[], subs: [] as never[], wait: '', phase: 'tool' as const, prompt: null }

beforeEach(() => {
  ;(globalThis as unknown as Record<string, unknown>).Audio = FakeAudio
  w.voice = { speak: vi.fn().mockResolvedValue({ ok: true, data_url: 'data:audio/mpeg;base64,AA==' }) }
})
afterEach(() => { stopSpeech(); vi.restoreAllMocks() })

const sounding = async (text: string, who: string) => {
  void readAloud(text, who)
  await waitFor(() => expect(speaking()).toEqual({ state: 'playing', who }))
}

function narratorOn(state: { sessionId: string | null; rows: Array<{ role: string; text?: string; duration_s?: number }>; turn: typeof idle | typeof running }) {
  const listeners = new Set<() => void>()
  const clock = { at: 0 }
  const narrate = vi.fn().mockResolvedValue({ text: 'I am still packaging the installer.' })
  const speak = vi.fn().mockResolvedValue(undefined)
  const onSessionChange = vi.fn()
  const ctrl = createTurnNarrator({
    snap: () => state,
    watch: fn => { listeners.add(fn); return () => listeners.delete(fn) },
    shouldNarrate: () => true,
    handleFinal: () => true,
    narrate,
    speak,
    isSpeaking: () => speaking().state !== 'idle',
    onSessionChange,
    now: () => clock.at
  })
  return { notify: () => listeners.forEach(fn => fn()), clock, narrate, speak, onSessionChange, ctrl }
}

describe('switching session tabs while the voice is on', () => {
  it('silences a spoken update or briefing of the conversation that was left, at once', async () => {
    const state = { sessionId: 'a' as string | null, rows: [], turn: idle }
    const n = narratorOn(state)
    await sounding('I finished the audit and both issues are fixed.', 'narrator')

    state.sessionId = 'b'
    n.notify()
    expect(speaking().state).toBe('idle')
    expect(n.onSessionChange).toHaveBeenCalledOnce()
    n.ctrl.dispose()
  })

  it('leaves a reading the user started by hand alone', async () => {
    const state = { sessionId: 'a' as string | null, rows: [], turn: idle }
    const n = narratorOn(state)
    await sounding('A message the user clicked to hear.', 'row-7')

    state.sessionId = 'b'
    n.notify()
    expect(speaking()).toEqual({ state: 'playing', who: 'row-7' })
    n.ctrl.dispose()
  })

  it('follows the tab: a turn running in the conversation switched to gets its updates and its reply, the one left gets neither', async () => {
    const state = { sessionId: 'a' as string | null, rows: [] as Array<{ role: string; text?: string; duration_s?: number }>, turn: running as typeof idle | typeof running }
    const n = narratorOn(state)
    n.clock.at = NARRATOR_TIMING.initialDelayMs + 1000
    n.notify()
    await waitFor(() => expect(n.speak).toHaveBeenCalledTimes(1)) // the update of conversation a

    // The user opens conversation b, where a turn is running too (`open()` shows it idle first, then its turn arrives).
    state.sessionId = 'b'; state.rows = []; state.turn = idle
    n.notify()
    state.rows = [{ role: 'user', text: 'Check the mail' }]; state.turn = running
    n.notify()
    n.clock.at += NARRATOR_TIMING.initialDelayMs + 1000
    n.notify()
    await waitFor(() => expect(n.speak).toHaveBeenCalledTimes(2))
    expect(n.narrate.mock.calls[1][0].userQuery).toBe('Check the mail') // about b, not a

    // b's reply ends its turn: spoken. Nothing of a was said after it was left.
    state.turn = idle
    state.rows = [...state.rows, { role: 'assistant', text: 'Two new emails, neither urgent.', duration_s: 9 }]
    n.notify()
    await waitFor(() => expect(n.speak).toHaveBeenCalledTimes(3))
    expect(n.speak.mock.calls[2][0]).toContain('Two new emails')
    n.ctrl.dispose()
  })

  it('a conversation opened again after its turn ended in the background is not read: its stored rows carry no live reply', async () => {
    const state = { sessionId: 'b' as string | null, rows: [] as Array<{ role: string; text?: string; duration_s?: number }>, turn: idle as typeof idle | typeof running }
    const n = narratorOn(state)
    state.sessionId = 'a'; state.rows = []
    n.notify()
    state.rows = [{ role: 'user', text: 'Run the build' }, { role: 'assistant', text: 'The build passed.' }] // loaded from the transcript
    n.notify()
    await new Promise(r => setTimeout(r, 20))
    expect(n.speak).not.toHaveBeenCalled()
    n.ctrl.dispose()
  })

  it('Read replies aloud without the narrator: a reply being read whole is silenced on the switch too', async () => {
    const listeners = new Set<() => void>()
    const chat = { sessionId: 'a' as string | null, rows: [] as Array<{ role: string; text?: string; duration_s?: number }>, turn: { busy: false, steps: [] as Array<{ kind: string; text?: string }> } }
    const onSessionChange = vi.fn()
    const off = watchReplies({ getState: () => chat, subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) } }, () => true, false, { onSessionChange })
    chat.rows = [{ role: 'assistant', text: 'The report is ready.', duration_s: 3 }]
    listeners.forEach(fn => fn())
    await waitFor(() => expect(speaking()).toEqual({ state: 'playing', who: 'auto' }))

    chat.sessionId = 'b'; chat.rows = []
    listeners.forEach(fn => fn())
    expect(speaking().state).toBe('idle')
    expect(onSessionChange).toHaveBeenCalledOnce()
    off()
  })

  it('hands-free Voice listening ends, with the microphone let go, and says why', async () => {
    const listeners = new Set<() => void>()
    const snap = { sessionId: 's1' as string | null, busy: false, asking: false, rows: [] }
    const tell = vi.fn()
    const phases: string[] = []
    const release = vi.fn()
    const mic = { take: () => ({ done: new Promise<never>(() => {}), cancel() {}, join() {}, roll() {} }), level: () => 0, release }
    const loop = createLoop({
      open: async () => mic as never,
      transcribe: async () => '',
      send: async () => true,
      speak: async () => {},
      hush: () => {},
      snap: () => snap,
      watch: fn => { listeners.add(fn); return () => listeners.delete(fn) },
      onChange: l => phases.push(l.phase),
      tell
    })
    await loop.start()
    expect(phases.at(-1)).toBe('listening')

    snap.sessionId = 's2'
    listeners.forEach(fn => fn())
    expect(tell).toHaveBeenCalledWith(expect.stringMatching(/another conversation was opened/))
    expect(phases.at(-1)).toBe('idle')
    expect(release).toHaveBeenCalledOnce()
  })
})
