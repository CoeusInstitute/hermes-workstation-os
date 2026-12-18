// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildNarrateInput, cleanNarration } from '../src/main/voice'
import { createTurnNarrator, narrateFinalReply, shouldSummarizeFinal, summarizeTurnActivity } from '../src/renderer/chat/narrator'
import { useChat } from '../src/renderer/chat/useChat'
import { voiceButtonState } from '../src/renderer/chat/useVoice'
import { useWakeWord, wireWakeWordLifecycle } from '../src/renderer/chat/useWakeWord'
import { parseVoicePrefs, useVoicePrefs } from '../src/renderer/chat/voicePrefs'
import { USED_EVENTS, USED_METHODS } from '../src/shared/used-contract'

describe('rev 64: wake word ("Hey Hermes") & parallel conversational voice narrator', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    useVoicePrefs.setState({ prefs: parseVoicePrefs(null), muted: false, dictating: false })
    useWakeWord.setState({ enabled: false, listening: false, paused: false, available: true, ownedByUs: false, phrase: 'hey hermes', provider: '', hint: '', pending: false, audioSilent: false })
  })

  it('registers wake.* methods and wake.detected event in the gateway contract allowlist', () => {
    for (const m of ['wake.start', 'wake.stop', 'wake.pause', 'wake.resume', 'wake.status'] as const) {
      expect(USED_METHODS).toContain(m)
    }
    expect(USED_EVENTS).toContain('wake.detected')
  })

  it('bounds and sanitizes voice:narrate prompts cleanly in main', () => {
    const prompt = buildNarrateInput({
      kind: 'progress',
      userQuery: '  Deploy   the   site  ',
      elapsedSec: 14.4,
      tools: ['terminal (running): npm run build', 'read_file (done): package.json'],
      previousUpdates: ['Checking project config now.']
    })
    expect(prompt).toContain('User request: Deploy the site')
    expect(prompt).toContain('Elapsed: 14s')
    expect(prompt).toContain('terminal (running)')
    expect(prompt).toContain('Already spoken (do NOT repeat)')
    expect(cleanNarration('"Running the **build** check now."')).toBe('Running the build check now.')
  })

  it('skips extra LLM round-trip for brief plain replies and summarizes structured/long replies with fallback', async () => {
    expect(shouldSummarizeFinal('Done, I updated the setting.', 'Done, I updated the setting.')).toBe(false)
    expect(shouldSummarizeFinal('```ts\nconst x = 1\n```\nUpdated.', 'Updated.')).toBe(true)

    const narrate = vi.fn().mockResolvedValue({ text: 'The build passed and all tests are green.' })
    const short = await narrateFinalReply('All set.', 'status', [], narrate)
    expect(short).toBe('All set.')
    expect(narrate).not.toHaveBeenCalled()

    const long = await narrateFinalReply('## Summary\n- Item 1\n- Item 2\n' + 'details '.repeat(40), 'run checks', ['terminal (done)'], narrate)
    expect(long).toBe('The build passed and all tests are green.')
    expect(narrate).toHaveBeenCalledOnce()

    // Graceful fallback to speakable() if llm.oneshot returns empty or throws
    const fail = vi.fn().mockRejectedValue(new Error('timeout'))
    const fallback = await narrateFinalReply('## Result\nEverything worked cleanly.\n```bash\necho ok\n```', 'q', [], fail)
    expect(fallback).toContain('Everything worked cleanly')
  })

  it('narrator speaks spaced progress updates while busy, announces prompts immediately, and never mutates Hermes', async () => {
    let nowMs = 0
    const listeners = new Set<() => void>()
    const state = {
      sessionId: 's1',
      rows: [{ role: 'user', text: 'Check the build and tests' }] as Array<{ role: string; text?: string; duration_s?: number }>,
      turn: { busy: false, tools: [] as any[], subs: [] as any[], wait: '', phase: 'idle' as 'idle' | 'tool', prompt: null as any }
    }
    const notify = () => listeners.forEach(fn => fn())
    const narrate = vi.fn().mockImplementation(async req => ({
      text: req.kind === 'prompt' ? 'Hermes paused and needs approval.' : req.kind === 'final' ? 'All tests passed.' : 'Running the test suite now.'
    }))
    const speak = vi.fn().mockResolvedValue(undefined)

    const ctrl = createTurnNarrator({
      snap: () => state,
      watch: fn => { listeners.add(fn); return () => listeners.delete(fn) },
      shouldNarrate: () => true,
      handleFinal: () => true,
      narrate,
      speak,
      isSpeaking: () => false,
      now: () => nowMs
    })

    // Turn begins with tool work
    state.turn = { busy: true, tools: [{ id: '1', name: 'terminal', context: 'vitest run', status: 'running' }], subs: [], wait: '', phase: 'tool' as const, prompt: null }
    notify()
    expect(narrate).not.toHaveBeenCalled() // too early (< 6s)

    // Advance 7 seconds -> first calm milestone fires
    nowMs = 7000
    notify()
    await Promise.resolve(); await Promise.resolve()
    expect(narrate).toHaveBeenCalledWith(expect.objectContaining({ kind: 'progress' }))
    expect(speak).toHaveBeenCalledWith('Running the test suite now.')

    // Within 12s cooldown -> throttled, does not spam
    nowMs = 12_000
    state.turn.tools.push({ id: '2', name: 'read_file', context: 'foo.ts', status: 'done' })
    notify()
    await Promise.resolve()
    expect(narrate).toHaveBeenCalledTimes(1)

    // Approval prompt pauses immediately regardless of cooldown
    state.turn.prompt = { kind: 'approval', promptId: 'a1', generation: 1, command: 'npm run build', description: 'Build app' }
    notify()
    await new Promise(r => setTimeout(r, 10))
    expect(speak).toHaveBeenCalledWith('Hermes paused and needs approval.')

    // Turn finishes with a structured reply -> final conversational briefing speaks
    state.turn = { busy: false, tools: state.turn.tools, subs: [], wait: '', phase: 'idle' as const, prompt: null }
    state.rows = [...state.rows, { role: 'assistant', text: '## Build Report\n- 113 files passed\n- 0 warnings\n' + 'detail '.repeat(40), duration_s: 14 }]
    notify()
    await new Promise(r => setTimeout(r, 10))
    expect(speak).toHaveBeenCalledWith('All tests passed.')

    ctrl.dispose()
  })

  it('voiceButtonState shows blue ready border when wake word is actively listening', () => {
    expect(voiceButtonState({ conversation: false, muted: false, loopPhase: 'idle', dictationState: 'idle', speechState: 'idle', error: null, wakeListening: true })).toBe('ready')
    expect(voiceButtonState({ conversation: false, muted: false, loopPhase: 'idle', dictationState: 'idle', speechState: 'idle', error: null, wakeListening: false })).toBe('idle')
  })

  it('wake.detected pauses gateway PortAudio listener, starts voice conversation, and resumes wake word after mic release', async () => {
    let handler: ((ev: { type: string; payload?: unknown }) => void) | undefined
    const emit = (ev: { type: string; payload?: unknown }) => { handler?.(ev) }
    const calls: Array<{ method: string; params?: unknown }> = []
    ;(window as any).gw = {
      request: vi.fn(async (method: string, params?: unknown) => {
        calls.push({ method, params })
        if (method === 'wake.status') return { enabled: true, listening: true, available: true, owned_by_caller: true, phrase: 'hey hermes', provider: 'openwakeword' }
        if (method === 'wake.pause') return { enabled: true, listening: false, paused: true, available: true, owned_by_caller: true, phrase: 'hey hermes' }
        if (method === 'wake.resume') return { enabled: true, listening: true, paused: false, available: true, owned_by_caller: true, phrase: 'hey hermes' }
        return { enabled: true, listening: true }
      }),
      onEvent: (fn: (ev: { type: string; payload?: unknown }) => void) => { handler = fn; return () => { handler = undefined } }
    }
    useChat.setState({ sessionId: 'sess-1', rows: [] })

    const unwire = wireWakeWordLifecycle()
    await new Promise(r => setTimeout(r, 10))
    expect(useWakeWord.getState().listening).toBe(true)

    // Gateway emits wake.detected -> pauses PortAudio & activates conversation mode
    emit({ type: 'wake.detected', payload: { phrase: 'hey hermes', start_new_session: false } })
    await new Promise(r => setTimeout(r, 10))
    expect(calls.some(c => c.method === 'wake.pause')).toBe(true)
    expect(useVoicePrefs.getState().prefs.conversation).toBe(true)

    // Conversation ends -> wake word resumes automatically
    useVoicePrefs.getState().set({ conversation: false })
    await new Promise(r => setTimeout(r, 10))
    expect(calls.some(c => c.method === 'wake.resume')).toBe(true)
    expect(useWakeWord.getState().listening).toBe(true)

    expect(summarizeTurnActivity({ tools: [{ id: '1', name: 'web_search', context: 'docs', status: 'done' }], subs: [], wait: 'Searching', phase: 'tool' }).length).toBe(2)
    unwire()
  })
})
