// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildNarrateInput, NARRATOR_INSTRUCTIONS } from '../src/main/voice'
import { Composer, PTT_HOLD_DELAY_MS } from '../src/renderer/chat/Composer'
import { resetDrafts, useDrafts } from '../src/renderer/chat/drafts'
import { createTurnNarrator, narrateFinalReply, NARRATOR_TIMING } from '../src/renderer/chat/narrator'
import { EMPTY_TURN } from '../src/renderer/chat/reduceTurn'
import { watchReplies } from '../src/renderer/chat/speech'
import { useChat } from '../src/renderer/chat/useChat'
import { useWakeWord } from '../src/renderer/chat/useWakeWord'
import { parseVoicePrefs, useVoicePrefs } from '../src/renderer/chat/voicePrefs'

const w = window as unknown as Record<string, unknown>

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

beforeEach(() => {
  resetDrafts()
  useVoicePrefs.setState({ prefs: { ...parseVoicePrefs(null), conversation: false, readAloud: false, pushToTalk: true, narrateProgress: true }, muted: false, dictating: false, hasMic: true, pttSpeech: null })
  useWakeWord.setState({ enabled: false, listening: false, paused: false, available: true, ownedByUs: false, phrase: 'hey hermes', provider: '', hint: '', pending: false, audioSilent: false })
  useChat.setState({ sessionId: 's1', subscriptionId: 'sub1', rows: [], turn: EMPTY_TURN, attachments: [], queue: [], busyMode: 'queue' })
  ;(globalThis as unknown as Record<string, unknown>).MediaRecorder = FakeRecorder
  const fakeTrack = { stop: vi.fn(), enabled: true }
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      enumerateDevices: vi.fn().mockResolvedValue([{ kind: 'audioinput', deviceId: 'mic-1', label: 'Studio Mic' }]),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [fakeTrack], getAudioTracks: () => [fakeTrack] })
    }
  })
  w.voice = {
    warm: vi.fn().mockResolvedValue(undefined),
    transcribe: vi.fn().mockResolvedValue({ text: 'Check the production build' }),
    speak: vi.fn().mockResolvedValue({ ok: true, data_url: 'data:audio/mpeg;base64,AA==' }),
    narrate: vi.fn().mockResolvedValue({ text: 'I finished checking the build and all checks passed.' })
  }
  w.gw = {
    request: vi.fn().mockResolvedValue({ items: [] }),
    status: vi.fn().mockResolvedValue({ state: 'ready' }),
    onStatus: vi.fn(() => () => {}),
    onEvent: vi.fn(() => () => {})
  }
  w.shell = {
    pathForFile: () => '',
    attachPaths: vi.fn().mockResolvedValue([]),
    pickAttachments: vi.fn().mockResolvedValue([]),
    openNative: vi.fn().mockResolvedValue('')
  }
})

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const waitMs = (ms: number) => new Promise(r => setTimeout(r, ms))

describe('rev 69: articulate narrator, 80s long-process insight updates & head+tail context', () => {
  it('configures articulate first-person Hermes instructions that forbid punting to chat or repeating session time, preserves head+tail, and caps timeout fallback', async () => {
    expect(NARRATOR_INSTRUCTIONS.final).toContain('You are Hermes')
    expect(NARRATOR_INSTRUCTIONS.final).toMatch(/NEVER punt/i)
    expect(NARRATOR_INSTRUCTIONS.final).toMatch(/articulate/i)
    expect(NARRATOR_INSTRUCTIONS.progress).toMatch(/still running/i)
    expect(NARRATOR_INSTRUCTIONS.progress).toMatch(/NEVER announce or repeat elapsed/i)
    expect(NARRATOR_INSTRUCTIONS.progress).toMatch(/insight|finding/i)

    const longReply = `INTRO_MARKER ${'x'.repeat(7000)} FINAL_VERDICT_MARKER`
    const built = buildNarrateInput({ kind: 'final', userQuery: 'Audit', assistantText: longReply })
    expect(built).toContain('INTRO_MARKER')
    expect(built).toContain('FINAL_VERDICT_MARKER')

    const hugeReply = Array.from({ length: 40 }, (_, i) => `Sentence number ${i + 1} has several words of detail.`).join(' ')
    const fallback = await narrateFinalReply(hugeReply, 'Summarize', [], async () => ({ text: '' }))
    expect(fallback.length).toBeLessThanOrEqual(560)
    expect(fallback.endsWith('.')).toBe(true)
  })

  it('gives 80-second insight updates throughout a long single-tool process beyond 4 updates, omits elapsedSec, and retries after empty narrate', async () => {
    expect(NARRATOR_TIMING.cooldownMs).toBe(80_000)
    expect(NARRATOR_TIMING.maxProgressUpdates).toBeGreaterThanOrEqual(30)

    let nowMs = 0
    const listeners = new Set<() => void>()
    const state = {
      sessionId: 's1',
      rows: [{ role: 'user', text: 'Run the full release pipeline' }] as Array<{ role: string; text?: string; duration_s?: number }>,
      turn: { busy: false, tools: [] as any[], subs: [] as any[], wait: '', phase: 'idle' as 'idle' | 'tool', prompt: null as any }
    }
    const notify = () => listeners.forEach(fn => fn())
    let callIdx = 0
    const narrate = vi.fn().mockImplementation(async () => {
      callIdx++
      if (callIdx === 2) return { text: '' }
      return { text: `Update ${callIdx}: packaging verification is underway.` }
    })
    const speak = vi.fn().mockResolvedValue(undefined)
    const onFinalDone = vi.fn()
    const onTurnStart = vi.fn()

    const ctrl = createTurnNarrator({
      snap: () => state,
      watch: fn => { listeners.add(fn); return () => listeners.delete(fn) },
      shouldNarrate: () => true,
      handleFinal: () => true,
      narrate,
      speak,
      isSpeaking: () => false,
      onTurnStart,
      onFinalDone,
      now: () => nowMs
    })

    state.turn = { busy: true, tools: [{ id: 't1', name: 'terminal', context: 'npm run dist', status: 'running' }], subs: [], wait: '', phase: 'tool', prompt: null }
    notify()
    expect(onTurnStart).toHaveBeenCalledOnce()

    nowMs = 7_000; notify(); await waitFor(() => expect(speak).toHaveBeenCalledTimes(1))
    expect(narrate.mock.calls[0][0].elapsedSec).toBeUndefined()
    nowMs = 75_000; notify(); await waitMs(10)
    expect(speak).toHaveBeenCalledTimes(1)

    nowMs = 87_000; notify(); await waitFor(() => expect(narrate).toHaveBeenCalledTimes(2))
    expect(speak).toHaveBeenCalledTimes(1)

    nowMs = 98_000; notify(); await waitFor(() => expect(speak).toHaveBeenCalledTimes(2))
    expect(narrate.mock.calls[2][0].tools.some((t: string) => t.includes('same long-running step'))).toBe(true)
    expect(narrate.mock.calls[2][0].elapsedSec).toBeUndefined()

    for (const [idx, t] of [[3, 178_000], [4, 258_000], [5, 338_000], [6, 418_000]] as const) {
      nowMs = t; notify(); await waitFor(() => expect(speak).toHaveBeenCalledTimes(idx))
    }

    state.turn = { ...state.turn, busy: false, phase: 'idle' }
    state.rows = [...state.rows, { role: 'assistant', text: 'Done! Build succeeded.', duration_s: 420 }]
    notify()
    await waitFor(() => expect(onFinalDone).toHaveBeenCalledOnce())
    ctrl.dispose()
  })

  it('watchReplies calls onDone and onSessionChange so PTT TTS clears when Conversational updates is Off', async () => {
    const listeners = new Set<() => void>()
    const chatState = {
      sessionId: 's1' as string | null,
      rows: [] as Array<{ role: string; text?: string; duration_s?: number }>,
      turn: { busy: false, steps: [] as Array<{ kind: string; text?: string }> }
    }
    const onDone = vi.fn()
    const onSessionChange = vi.fn()
    const off = watchReplies(
      { getState: () => chatState, subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) } },
      () => true,
      false,
      { onDone, onSessionChange }
    )
    chatState.rows = [{ role: 'assistant', text: 'All clear.', duration_s: 1 }]
    listeners.forEach(fn => fn())
    await waitFor(() => expect(onDone).toHaveBeenCalledOnce())

    chatState.sessionId = 's2'
    listeners.forEach(fn => fn())
    expect(onSessionChange).toHaveBeenCalledOnce()
    off()
  })
})

describe('rev 69: Hold Left Alt push-to-talk & Voice popup menu (adversarial edge cases)', () => {
  it('waits 160ms hold gate before opening mic, sends on release, stops mic, and arms pttSpeech only after send succeeds', async () => {
    const sendSpy = vi.fn().mockImplementation(async () => { useChat.setState(s => ({ turn: { ...s.turn, busy: true } })) })
    useChat.setState({ send: sendSpy as never })

    render(createElement(Composer))
    const textarea = screen.getByRole('textbox', { name: 'Message' })
    textarea.focus()

    fireEvent.keyDown(textarea, { key: 'Alt', code: 'AltLeft', altKey: true })
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled()
    expect(useVoicePrefs.getState().pttSpeech).toBeNull()

    await waitMs(PTT_HOLD_DELAY_MS + 40)
    await waitFor(() => expect(screen.getByText(/Release L-Alt/i)).toBeTruthy())
    expect(useVoicePrefs.getState().pttSpeech).toBeNull()

    await act(async () => { fireEvent.keyUp(window, { key: 'Alt', code: 'AltLeft' }) })
    await waitFor(() => expect(sendSpy).toHaveBeenCalledWith(expect.stringContaining('Check the production build'), undefined, true))
    await waitFor(() => expect(useVoicePrefs.getState().pttSpeech).toEqual({ sessionId: 's1', skipCurrentTurn: false }))
    expect(screen.queryByText(/Release L-Alt/i)).toBeNull()
  })

  it('Esc while holding throws the recording away: nothing is read, nothing is sent', async () => {
    const sendSpy = vi.fn().mockResolvedValue(undefined)
    useChat.setState({ send: sendSpy as never })
    render(createElement(Composer))
    const textarea = screen.getByRole('textbox', { name: 'Message' })
    textarea.focus()
    fireEvent.keyDown(textarea, { key: 'Alt', code: 'AltLeft', altKey: true })
    await waitMs(PTT_HOLD_DELAY_MS + 40)
    await waitFor(() => expect(screen.getByText(/Release L-Alt/i)).toBeTruthy())
    await act(async () => { fireEvent.keyDown(textarea, { key: 'Escape', code: 'Escape', altKey: true }) })
    await act(async () => { fireEvent.keyUp(window, { key: 'Alt', code: 'AltLeft' }) })
    await waitMs(60)
    expect(window.voice.transcribe).not.toHaveBeenCalled()
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('Alt+Tab (blur), Alt+key combo, and quick tap never open mic, never transcribe, and never arm pttSpeech', async () => {
    const sendSpy = vi.fn().mockResolvedValue(undefined)
    useChat.setState({ send: sendSpy as never })

    render(createElement(Composer))
    const textarea = screen.getByRole('textbox', { name: 'Message' })
    textarea.focus()

    fireEvent.keyDown(textarea, { key: 'Alt', code: 'AltLeft', altKey: true })
    fireEvent.blur(window)
    await waitMs(PTT_HOLD_DELAY_MS + 40)
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled()
    expect(useVoicePrefs.getState().pttSpeech).toBeNull()

    fireEvent.keyDown(textarea, { key: 'Alt', code: 'AltLeft', altKey: true })
    fireEvent.keyDown(window, { key: 'v', code: 'KeyV', altKey: true })
    await waitMs(PTT_HOLD_DELAY_MS + 40)
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled()

    fireEvent.keyDown(textarea, { key: 'Alt', code: 'AltLeft', altKey: true })
    fireEvent.keyUp(window, { key: 'Alt', code: 'AltLeft' })
    await waitMs(PTT_HOLD_DELAY_MS + 40)
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled()
    expect((w.voice as any).transcribe).not.toHaveBeenCalled()
  })

  it('preserves typed text and does not arm pttSpeech if send fails, and blocks send if session changed during transcription', async () => {
    const failingSend = vi.fn().mockRejectedValue(new Error('gateway offline'))
    useChat.setState({ send: failingSend as never })

    render(createElement(Composer))
    const textarea = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'Draft prefix' } })
    textarea.focus()

    fireEvent.keyDown(textarea, { key: 'Alt', code: 'AltLeft', altKey: true })
    await waitMs(PTT_HOLD_DELAY_MS + 40)
    await waitFor(() => expect(screen.getByText(/Release L-Alt/i)).toBeTruthy())
    await act(async () => { fireEvent.keyUp(window, { key: 'Alt', code: 'AltLeft' }) })

    await waitFor(() => expect(failingSend).toHaveBeenCalledOnce())
    expect(textarea.value).toBe('Draft prefix Check the production build') // both typed draft and spoken words preserved!
    expect(useVoicePrefs.getState().pttSpeech).toBeNull()

    // Reset textarea before session-switch check
    fireEvent.change(textarea, { target: { value: 'Draft prefix' } })

    let resolveTranscribe!: (v: { text: string }) => void
    ;(w.voice as any).transcribe = vi.fn(() => new Promise(r => { resolveTranscribe = r }))
    const okSend = vi.fn().mockResolvedValue(undefined)
    useChat.setState({ send: okSend as never, sessionId: 's1' })

    fireEvent.keyDown(textarea, { key: 'Alt', code: 'AltLeft', altKey: true })
    await waitMs(PTT_HOLD_DELAY_MS + 40)
    await waitFor(() => expect(screen.getByText(/Release L-Alt/i)).toBeTruthy())
    fireEvent.keyUp(window, { key: 'Alt', code: 'AltLeft' })
    await waitFor(() => expect(typeof resolveTranscribe).toBe('function'))

    useChat.setState({ sessionId: 's2' })
    await act(async () => { resolveTranscribe({ text: 'Wrong session check' }) })
    await waitMs(20)
    expect(okSend).not.toHaveBeenCalled()
    expect(textarea.value).toBe('Wrong session check') // s1's draft stayed with s1; spoken words landed in s2 without sending
    expect(useDrafts.getState().drafts.s1).toBe('Draft prefix')
    expect(useVoicePrefs.getState().pttSpeech).toBeNull()
  })

  it('keeps a typed draft plus push-to-talk on the typed route', async () => {
    const send = vi.fn().mockResolvedValue(undefined)
    useChat.setState({ send })
    render(createElement(Composer))
    const box = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(box, { target: { value: 'Draft prefix' } })
    box.focus()
    fireEvent.keyDown(box, { key: 'Alt', code: 'AltLeft', altKey: true })
    await waitMs(PTT_HOLD_DELAY_MS + 40)
    await waitFor(() => expect(screen.getByText(/Release L-Alt/i)).toBeTruthy())
    await act(async () => { fireEvent.keyUp(window, { key: 'Alt', code: 'AltLeft' }) })
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.stringContaining('Draft prefix Check the production build')))
  })

  it('a new conversation getting its session id while the user speaks is the same conversation: the words are sent', async () => {
    const sendSpy = vi.fn().mockImplementation(async () => { useChat.setState(s => ({ turn: { ...s.turn, busy: true } })) })
    useChat.setState({ send: sendSpy as never, sessionId: null, warm: null })

    render(createElement(Composer))
    const textarea = screen.getByRole('textbox', { name: 'Message' })
    textarea.focus()

    fireEvent.keyDown(textarea, { key: 'Alt', code: 'AltLeft', altKey: true })
    await waitMs(PTT_HOLD_DELAY_MS + 40)
    await waitFor(() => expect(screen.getByText(/Release L-Alt/i)).toBeTruthy())
    act(() => { useChat.setState({ sessionId: 's9', warm: 's9' }) }) // `ensureSession` adopts the id it made: `warm` names it
    await act(async () => { fireEvent.keyUp(window, { key: 'Alt', code: 'AltLeft' }) })

    await waitFor(() => expect(sendSpy).toHaveBeenCalledWith(expect.stringContaining('Check the production build'), undefined, true))
    await waitFor(() => expect(useVoicePrefs.getState().pttSpeech).toEqual({ sessionId: 's9', skipCurrentTurn: false }))
  })

  it('arms pttSpeech with skipCurrentTurn when talking behind a busy turn so the queued voice turn is what gets narrated', async () => {
    const sendSpy = vi.fn().mockResolvedValue(undefined)
    useChat.setState({ send: sendSpy as never, turn: { ...EMPTY_TURN, busy: true } })

    render(createElement(Composer))
    const textarea = screen.getByRole('textbox', { name: 'Message' })
    textarea.focus()

    fireEvent.keyDown(textarea, { key: 'Alt', code: 'AltLeft', altKey: true })
    await waitMs(PTT_HOLD_DELAY_MS + 40)
    await waitFor(() => expect(screen.getByText(/Release L-Alt/i)).toBeTruthy())
    await act(async () => { fireEvent.keyUp(window, { key: 'Alt', code: 'AltLeft' }) })

    await waitFor(() => expect(useVoicePrefs.getState().pttSpeech).toEqual({ sessionId: 's1', skipCurrentTurn: true }))
    useVoicePrefs.getState().promotePttSpeech()
    expect(useVoicePrefs.getState().pttSpeech).toEqual({ sessionId: 's1', skipCurrentTurn: false })
  })

  it('clears pttSpeech by object identity so a follow-up typed turn never inherits it and a second Hold-Alt arming is never wiped by the first reply', async () => {
    // Scenario A (narrator): typing a follow-up while the briefing is still preparing bumps epoch, yet the old pttSpeech still clears!
    let resolveNarrate!: (v: { text: string }) => void
    const listeners = new Set<() => void>()
    const state = {
      sessionId: 's1',
      rows: [{ role: 'user', text: 'First spoken question' }] as Array<{ role: string; text?: string; duration_s?: number }>,
      turn: { busy: true, tools: [] as any[], subs: [] as any[], wait: '', phase: 'waiting' as 'idle' | 'waiting', prompt: null as any }
    }
    useVoicePrefs.getState().armPttSpeech('s1', false)
    const firstArm = useVoicePrefs.getState().pttSpeech!
    const ctrl = createTurnNarrator({
      snap: () => state,
      watch: fn => { listeners.add(fn); return () => listeners.delete(fn) },
      shouldNarrate: () => Boolean(useVoicePrefs.getState().pttSpeech && !useVoicePrefs.getState().pttSpeech!.skipCurrentTurn),
      handleFinal: () => true,
      narrate: () => new Promise(r => { resolveNarrate = r }),
      speak: vi.fn().mockResolvedValue(undefined),
      isSpeaking: () => false,
      onFinalStart: () => {
        const ptt = useVoicePrefs.getState().pttSpeech
        return ptt && !ptt.skipCurrentTurn ? () => useVoicePrefs.getState().clearPttSpeech(ptt) : undefined
      }
    })
    // Turn 1 ends -> narrator picks the long structured reply and starts preparing its briefing
    state.turn = { ...state.turn, busy: false, phase: 'idle' }
    state.rows = [...state.rows, { role: 'assistant', text: '## Detailed audit\n' + 'x'.repeat(400), duration_s: 5 }]
    listeners.forEach(fn => fn())
    await waitFor(() => expect(typeof resolveNarrate).toBe('function'))

    // User types a follow-up BEFORE the briefing finishes -> turn 2 starts (bumping epoch!)
    state.turn = { ...state.turn, busy: true, phase: 'waiting' }
    listeners.forEach(fn => fn())

    // Turn 1's narrate settles -> identity release STILL clears `firstArm`, so the typed turn 2 does NOT get narrated!
    resolveNarrate({ text: 'Briefing.' })
    await waitFor(() => expect(useVoicePrefs.getState().pttSpeech).toBeNull())
    expect(firstArm).toBeTruthy()
    ctrl.dispose()

    // Scenario B (identity guard): a second Hold-Alt creates a new arming object; clearing the old object must NOT wipe the new one!
    useVoicePrefs.getState().armPttSpeech('s1', false)
    const arm1 = useVoicePrefs.getState().pttSpeech!
    useVoicePrefs.getState().armPttSpeech('s1', false)
    const arm2 = useVoicePrefs.getState().pttSpeech!
    expect(arm1).not.toBe(arm2)
    useVoicePrefs.getState().clearPttSpeech(arm1)
    expect(useVoicePrefs.getState().pttSpeech).toBe(arm2)
    useVoicePrefs.getState().clearPttSpeech(arm2)
    expect(useVoicePrefs.getState().pttSpeech).toBeNull()
  })

  it('Voice popup menu exposes Hold to speak (L-Alt) toggle under Voice input and Spoken output controls', async () => {
    render(createElement(Composer))
    const caret = screen.getByRole('button', { name: 'Listening' })
    fireEvent.click(caret)

    const holdItem = await screen.findByRole('menuitemcheckbox', { name: /Hold to speak/i })
    expect(holdItem.getAttribute('aria-checked')).toBe('true')
    expect(holdItem.textContent).toContain('L-Alt')
    expect(screen.getByText('Voice input')).toBeTruthy()
    expect(screen.getByText('Spoken output')).toBeTruthy()

    fireEvent.click(holdItem)
    expect(useVoicePrefs.getState().prefs.pushToTalk).toBe(false)
  })
})