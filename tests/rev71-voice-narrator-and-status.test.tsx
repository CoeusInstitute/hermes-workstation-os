// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildNarrateInput, NARRATOR_INSTRUCTIONS } from '../src/main/voice'
import { createTurnNarrator, NARRATOR_TIMING, summarizeTurnInsights } from '../src/renderer/chat/narrator'
import { EMPTY_TURN } from '../src/renderer/chat/reduceTurn'
import { sampleSpeechSpectrum, speak, stop as stopSpeech } from '../src/renderer/chat/speech'
import { useChat } from '../src/renderer/chat/useChat'
import { useWakeWord } from '../src/renderer/chat/useWakeWord'
import { parseVoicePrefs, useVoicePrefs } from '../src/renderer/chat/voicePrefs'
import { StatusBlock, VOICE_FADE_HOLD_MS } from '../src/renderer/context/StatusBlock'
import { useStatusPanel } from '../src/renderer/context/statusPanel'

const w = window as unknown as Record<string, unknown>

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    fillStyle: '',
    strokeStyle: '',
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    fillRect: vi.fn(),
    clearRect: vi.fn(),
    getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([212, 168, 92, 255]) })),
    setTransform: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    closePath: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    fill: vi.fn(),
    stroke: vi.fn()
  } as unknown as CanvasRenderingContext2D)
  stopSpeech()
  useStatusPanel.setState({ collapsed: false })
  useVoicePrefs.setState({
    prefs: { ...parseVoicePrefs(null), conversation: false, readAloud: false, pushToTalk: true, narrateProgress: true, playbackRate: 1 },
    muted: false,
    dictating: false,
    hasMic: true,
    pttSpeech: null
  })
  useWakeWord.setState({ enabled: false, listening: false, paused: false, available: true, ownedByUs: false, phrase: 'hey hermes', provider: '', hint: '', pending: false, audioSilent: false })
  useChat.setState({
    sessionId: 's1',
    subscriptionId: 'sub1',
    rows: [],
    cost: 1.15,
    turn: {
      ...EMPTY_TURN,
      busy: true,
      phase: 'thinking',
      step: 12,
      face: '(⊙_⊙)',
      model: 'google/gemini-4-neon',
      usage: { context_used: 192_000, context_max: 1_050_000, context_percent: 18, cache_hit_pct: 87, calls: 13, avg_tps: 59 }
    }
  })
  w.gw = {
    request: vi.fn().mockResolvedValue({}),
    status: vi.fn().mockResolvedValue({ state: 'ready' }),
    onStatus: vi.fn(() => () => {}),
    onEvent: vi.fn(() => () => {})
  }
  w.shell = {
    onWindowFocus: vi.fn(() => () => {}),
    isFocused: vi.fn().mockResolvedValue(true)
  }
})

afterEach(() => {
  stopSpeech()
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('rev 71 part 1: 80s narrator cadence, no clock repetition & richer findings', () => {
  it('uses an 80-second cooldown, extracts reasoning/draft/subagent findings, and labels progress thinking cleanly', () => {
    expect(NARRATOR_TIMING.cooldownMs).toBe(80_000)
    expect(NARRATOR_INSTRUCTIONS.progress).toMatch(/NEVER announce or repeat elapsed/i)
    expect(NARRATOR_INSTRUCTIONS.progress).toMatch(/insight|finding/i)

    const insights = summarizeTurnInsights({
      reasoning: 'Found a race condition where session.create cancels the in-flight slash request.',
      text: 'Checking the remaining callers now.',
      steps: [{ kind: 'thought', text: 'Measured complete.slash taking 4.9 seconds cold on WORKSTATION.' }],
      subs: [{ id: 'sub-1', index: 0, goal: 'Review diff', status: 'completed', log: [], summary: 'Six edge cases identified including bare slash truncation.' }]
    })
    expect(insights).toContain('4.9 seconds cold')
    expect(insights).toContain('session.create cancels')
    expect(insights).toContain('Six edge cases identified')

    const built = buildNarrateInput({
      kind: 'progress',
      userQuery: 'Fix slash menu',
      tools: ['read_file (done): Composer.tsx'],
      assistantText: insights
    })
    expect(built).toContain('Current thinking and findings:')
    expect(built).not.toContain('Elapsed:')
  })

  it('passes extracted findings to voice:narrate without elapsedSec and recognizes new findings on the same tool', async () => {
    let nowMs = 0
    const listeners = new Set<() => void>()
    const state = {
      sessionId: 's1',
      rows: [{ role: 'user', text: 'Audit database indexes' }],
      turn: {
        busy: true,
        tools: [{ id: 't1', name: 'terminal', context: 'psql analyze', status: 'running' as const }],
        subs: [],
        wait: '',
        phase: 'tool' as const,
        prompt: null,
        reasoning: 'Confirmed missing index on events.created_at causing sequential scans.',
        steps: []
      }
    }
    const notify = () => listeners.forEach(fn => fn())
    const narrate = vi.fn().mockResolvedValue({ text: 'I found a missing index on created_at causing sequential scans.' })
    const speakSpy = vi.fn().mockResolvedValue(undefined)

    const ctrl = createTurnNarrator({
      snap: () => state,
      watch: fn => { listeners.add(fn); return () => listeners.delete(fn) },
      shouldNarrate: () => true,
      handleFinal: () => true,
      narrate,
      speak: speakSpy,
      isSpeaking: () => false,
      now: () => nowMs
    })

    nowMs = 7_000
    notify()
    await waitFor(() => expect(narrate).toHaveBeenCalledTimes(1))
    expect(narrate.mock.calls[0][0].elapsedSec).toBeUndefined()
    expect(narrate.mock.calls[0][0].assistantText).toContain('missing index on events.created_at')

    // At 70s (under 80s cooldown): must NOT fire again
    nowMs = 70_000
    notify()
    await new Promise(r => setTimeout(r, 15))
    expect(narrate).toHaveBeenCalledTimes(1)

    // At 88s with a new finding on the same running tool: fires and does NOT tag as unchanged same-stage
    nowMs = 88_000
    state.turn = { ...state.turn, reasoning: 'Second finding: vacuum analyze cuts query latency by 80 percent.' }
    notify()
    await waitFor(() => expect(narrate).toHaveBeenCalledTimes(2))
    expect(narrate.mock.calls[1][0].assistantText).toContain('cuts query latency')
    expect(narrate.mock.calls[1][0].tools.some((t: string) => t.includes('same long-running step'))).toBe(false)
    expect(narrate.mock.calls[1][0].elapsedSec).toBeUndefined()

    ctrl.dispose()
  })
})

describe('rev 71 part 2: Session metrics polish, 10px orb padding & crossfading circular audio visualizer', () => {
  it('adds 10px L/R padding to the thinking orb, dims n/a and t/s units, and shows metrics while idle', () => {
    const { container } = render(createElement(StatusBlock))
    const orbSlot = container.querySelector('[data-orb-slot]') as HTMLElement
    expect(orbSlot).toBeTruthy()
    expect(orbSlot.className).toContain('px-[10px]')

    const metricsLayer = container.querySelector('[data-metrics-layer]') as HTMLElement
    const voiceLayer = container.querySelector('[data-voice-layer]') as HTMLElement
    expect(metricsLayer.dataset.visible).toBe('true')
    expect(voiceLayer.dataset.visible).toBe('false')
    expect(metricsLayer.textContent).toContain('87%')
    expect(metricsLayer.textContent).toContain('$1.15')
    expect(metricsLayer.textContent).toContain('13')
    expect(metricsLayer.textContent).toContain('59')
    expect(metricsLayer.textContent).toContain('t/s')

    // Missing cost renders dimmed (`text-tx3`)
    act(() => { useChat.setState({ cost: null }) })
    const costDd = screen.getByText('n/a')
    expect(costDd.className).toContain('text-tx3')
  })

  it('crossfades to the circular visualizer with static/listening state and voice config icons when voice activates, and fades back out after speech ends', async () => {
    vi.useFakeTimers()
    // Stub Audio so `speak()` enters loading -> playing -> idle deterministically in jsdom
    let finishClip!: () => void
    const FakeAudio = vi.fn(function (this: any) {
      this.volume = 1
      this.playbackRate = 1
      this.pause = vi.fn()
      this.play = vi.fn(() => new Promise<void>(resolve => { finishClip = () => { this.onended?.(); resolve() } }))
    })
    ;(globalThis as unknown as Record<string, unknown>).Audio = FakeAudio
    let resolveSpeakApi!: (v: { ok: boolean; data_url: string }) => void
    w.voice = {
      speak: vi.fn(() => new Promise(r => { resolveSpeakApi = r }))
    }

    useWakeWord.setState({ enabled: true, listening: true, phrase: 'hey hermes' })
    useVoicePrefs.setState(s => ({ prefs: { ...s.prefs, playbackRate: 1.25 } }))

    const { container } = render(createElement(StatusBlock))
    const metricsLayer = () => container.querySelector('[data-metrics-layer]') as HTMLElement
    const voiceLayer = () => container.querySelector('[data-voice-layer]') as HTMLElement
    const vis = () => container.querySelector('[data-voice-visualizer]') as HTMLElement

    // Idle: 4 metrics visible
    expect(metricsLayer().dataset.visible).toBe('true')
    expect(voiceLayer().dataset.visible).toBe('false')

    // Start speaking -> enters 'loading' (softly animated static ambient state, crossfaded in immediately)
    let speakPromise!: Promise<void>
    act(() => { speakPromise = speak('Testing circular visualizer.', 'narrator') })
    expect(voiceLayer().dataset.visible).toBe('true')
    expect(metricsLayer().dataset.visible).toBe('false')
    expect(vis().dataset.voiceVisualizer).toBe('ambient')

    // Voice configuration icons reflect current settings (mic, speaker, narrator, wake word, speed)
    const icons = container.querySelector('[data-voice-config-icons]')!
    expect(icons.querySelectorAll('[role="img"]').length).toBe(5)
    expect(icons.querySelector('[aria-label*="Playback speed 1.25x"]')).toBeTruthy()
    expect(icons.querySelector('[aria-label*="Wake word"]')).toBeTruthy()
    expect(icons.querySelector('[aria-label*="80 s insight updates"]')).toBeTruthy()

    // Audio clip starts playing -> transitions to active 'projecting' mode
    await act(async () => {
      resolveSpeakApi({ ok: true, data_url: 'data:audio/mpeg;base64,AA==' })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(vis().dataset.voiceVisualizer).toBe('projecting')

    // Speech finishes -> holds briefly, then crossfades back to 4 metrics
    await act(async () => {
      finishClip()
      await speakPromise
    })
    expect(voiceLayer().dataset.visible).toBe('true') // still held during VOICE_FADE_HOLD_MS
    act(() => { vi.advanceTimersByTime(VOICE_FADE_HOLD_MS + 20) })
    expect(voiceLayer().dataset.visible).toBe('false')
    expect(metricsLayer().dataset.visible).toBe('true')

    // Dictating / hands-free active without speech projecting -> enters softly animated 'listening' state
    act(() => { useVoicePrefs.setState({ dictating: true }) })
    expect(voiceLayer().dataset.visible).toBe('true')
    expect(vis().dataset.voiceVisualizer).toBe('listening')

    // sampleSpeechSpectrum safely returns false when idle
    expect(sampleSpeechSpectrum(new Uint8Array(64))).toBe(false)
  })

  it('routes unary AudioContext playback through setSinkId before play(), closes contexts cleanly, and isolates late clip errors', async () => {
    const events: string[] = []
    let resolveSink!: () => void
    const createdCtxs: Array<{ close: ReturnType<typeof vi.fn>; setSinkId: ReturnType<typeof vi.fn> }> = []
    class FakeAudioContext {
      state = 'running'
      destination = {}
      close = vi.fn(() => { events.push('ctx.close'); return Promise.resolve() })
      resume = vi.fn(() => Promise.resolve())
      setSinkId = vi.fn(() => new Promise<void>(r => { events.push('ctx.setSinkId'); resolveSink = r }))
      createMediaElementSource = vi.fn(() => ({ connect: vi.fn() }))
      createAnalyser = vi.fn(() => ({ fftSize: 128, smoothingTimeConstant: 0.78, connect: vi.fn(), getByteFrequencyData: vi.fn() }))
      constructor() { createdCtxs.push(this) }
    }
    ;(globalThis as unknown as Record<string, unknown>).AudioContext = FakeAudioContext

    const clips: Array<{ onended?: () => void; onerror?: () => void; play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn> }> = []
    const FakeAudio = vi.fn(function (this: any) {
      this.volume = 1
      this.playbackRate = 1
      this.pause = vi.fn()
      this.play = vi.fn(() => { events.push('clip.play'); return Promise.resolve() })
      clips.push(this)
    })
    ;(globalThis as unknown as Record<string, unknown>).Audio = FakeAudio
    w.voice = { speak: vi.fn().mockResolvedValue({ ok: true, data_url: 'data:audio/mpeg;base64,AA==' }) }
    useVoicePrefs.setState(s => ({ prefs: { ...s.prefs, outputDeviceId: 'headset-1', playbackRate: 1.25 } }))

    // Start clip A: must wait for AudioContext.setSinkId before clip.play()!
    const pA = speak('First clip.', 'test')
    await waitFor(() => expect(events).toEqual(['ctx.setSinkId']))
    expect(clips[0].play).not.toHaveBeenCalled()

    resolveSink()
    await waitFor(() => expect(events).toEqual(['ctx.setSinkId', 'clip.play']))

    // Start clip B while A is playing -> closes A's context; then simulate late A.onerror -> must NOT close B's context!
    const pB = speak('Second clip.', 'test')
    await waitFor(() => expect(createdCtxs.length).toBe(2))
    expect(createdCtxs[0].close).toHaveBeenCalledTimes(1)
    clips[0].onerror?.()
    expect(createdCtxs[1].close).not.toHaveBeenCalled()

    resolveSink()
    await waitFor(() => expect(clips[1].play).toHaveBeenCalledOnce())
    clips[1].onended?.()
    await Promise.all([pA, pB])
    expect(createdCtxs[1].close).toHaveBeenCalledTimes(1)
  })
})
