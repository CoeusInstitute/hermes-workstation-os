import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { isStreamDeckCommand } from '../src/shared/streamdeck'
import { profileName, sanitizeState, startStreamDeck, streamDeckUrl, type StreamDeckSocket } from '../src/main/streamdeck'
import { buildDeskState, executeStreamDeckCommand, nextPhaseHold, SUB_LINGER_MS, todoCountFromList, type ComposerControl } from '../src/renderer/chat/streamdeck'
import { EMPTY_TURN, type TurnState } from '../src/renderer/chat/reduceTurn'
import type { ChatStore } from '../src/renderer/chat/useChat'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')

function fakeSocket() {
  const sent: string[] = []
  let closed = false
  const sock: StreamDeckSocket & {
    readyState: number
    sent: string[]
    closed: boolean
    open(): void
    emitMessage(obj: unknown): void
    emitClose(): void
  } = {
    readyState: 0,
    sent,
    get closed() { return closed },
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send(data: string) { sent.push(data) },
    close() { closed = true; this.readyState = 3; this.onclose?.({}) },
    open() { this.readyState = 1; this.onopen?.({}) },
    emitMessage(obj: unknown) { this.onmessage?.({ data: JSON.stringify(obj) }) },
    emitClose() { this.readyState = 3; this.onclose?.({}) }
  }
  return sock
}

function fakeIpc() {
  const listeners = new Map<string, Set<(...args: any[]) => void>>()
  return {
    on(channel: string, fn: (...args: any[]) => void) {
      let set = listeners.get(channel)
      if (!set) listeners.set(channel, (set = new Set()))
      set.add(fn)
    },
    removeListener(channel: string, fn: (...args: any[]) => void) {
      listeners.get(channel)?.delete(fn)
    },
    emit(channel: string, ...args: any[]) {
      for (const fn of [...(listeners.get(channel) ?? [])]) fn(...args)
    },
    count(channel: string) {
      return listeners.get(channel)?.size ?? 0
    }
  }
}

describe('Stream Deck main bridge: URL, profile, sanitization and trust boundaries', () => {
  it('resolves active Hermes profile name from home path', () => {
    expect(profileName('C:\\Users\\user\\AppData\\Local\\hermes')).toBe('default')
    expect(profileName('C:\\Users\\user\\AppData\\Local\\hermes\\profiles\\demo-profile')).toBe('demo-profile')
    expect(profileName('/home/user/.hermes/profiles/work/')).toBe('work')
  })

  it('stays opt-in by default, honours env opt-in, and rejects non-loopback overrides', () => {
    expect(streamDeckUrl(true, {})).toBeNull()
    expect(streamDeckUrl(false, {})).toBeNull()
    expect(streamDeckUrl(true, { HERMES_WORKSTATION_STREAMDECK: '1' })).toBe('ws://127.0.0.1:47321/hermes?client=workstation')
    expect(streamDeckUrl(false, { HERMES_WORKSTATION_STREAMDECK: '1' })).toBe('ws://127.0.0.1:47321/hermes?client=workstation-dev')
    expect(streamDeckUrl(false, { HERMES_STREAMDECK_URL: 'ws://127.0.0.1:54321/hermes' })).toBe('ws://127.0.0.1:54321/hermes')
    // Positive controls: remote hosts and non-ws schemes are refused.
    expect(streamDeckUrl(true, { HERMES_STREAMDECK_URL: 'ws://evil.example:47321/hermes' })).toBeNull()
    expect(streamDeckUrl(true, { HERMES_STREAMDECK_URL: 'https://127.0.0.1:47321/hermes' })).toBeNull()
    expect(streamDeckUrl(true, { HERMES_STREAMDECK_URL: 'not a url' })).toBeNull()
  })

  it('whitelists metadata fields only and drops chat text or stray secrets', () => {
    const clean = sanitizeState({
      sessionId: 's1',
      storedId: 's1',
      profile: 'spoofed-profile',
      busy: true,
      phase: 'tool',
      tool: { name: 'terminal', args: { command: 'secret' } },
      dictation: 'recording',
      usage: { context_percent: 42, cost_usd: 0.35, secret_text: 'drop' },
      approval: false,
      subagents: [{ id: 'sa-0', n: 1, tool: 'web_search', status: 'running', goal: 'private goal' }],
      todo: { done: 2, total: 5 },
      model: 'anthropic/claude-opus-5.5',
      effort: 'high',
      chatText: 'NEVER SEND THIS'
    }, 'default')

    expect(clean).toEqual({
      sessionId: 's1',
      storedId: 's1',
      profile: 'default',
      busy: true,
      phase: 'tool',
      tool: { name: 'terminal' },
      dictation: 'recording',
      usage: { context_percent: 42, cost_usd: 0.35 },
      approval: false,
      subagents: [{ id: 'sa-0', n: 1, tool: 'web_search', status: 'running' }],
      todo: { done: 2, total: 5 },
      model: 'anthropic/claude-opus-5.5',
      effort: 'high'
    })
    expect(JSON.stringify(clean)).not.toContain('NEVER SEND THIS')
    expect(JSON.stringify(clean)).not.toContain('private goal')
    expect(JSON.stringify(clean)).not.toContain('spoofed-profile')

    // Invalid phase/dictation values collapse safely to idle.
    const fallback = sanitizeState({ phase: 'bogus', dictation: 'bogus' }, 'default')
    expect(fallback?.phase).toBe('idle')
    expect(fallback?.dictation).toBe('idle')
  })

  it('enforces window-sender check, allowlisted commands, dedupe, focus and reconnect resend', () => {
    vi.useFakeTimers()
    try {
      const ipc = fakeIpc()
      const sentToWin: Array<{ channel: string; payload: any }> = []
      const mainContents = { send: (channel: string, payload: any) => sentToWin.push({ channel, payload }) }
      const otherContents = { send: () => {} }
      let focused = true
      const win = { isDestroyed: () => false, isFocused: () => focused, webContents: mainContents as any }
      const sockets: Array<ReturnType<typeof fakeSocket>> = []

      const handle = startStreamDeck({
        ipcMain: ipc as any,
        getWindow: () => win,
        getProfile: () => 'default',
        url: 'ws://127.0.0.1:47321/hermes?client=workstation',
        reconnectMs: 1000,
        createSocket: () => { const s = fakeSocket(); sockets.push(s); return s }
      })

      expect(sockets).toHaveLength(1)
      sockets[0].open()
      expect(sockets[0].sent.map(x => JSON.parse(x))).toEqual([{ type: 'focus' }])

      // Positive control: a non-main sender (e.g. guest webview) is ignored.
      ipc.emit('sd:state', { sender: otherContents }, { sessionId: 'evil', busy: true, phase: 'thinking' })
      expect(sockets[0].sent).toHaveLength(1)

      // Main window state is sent once, deduplicated on repeat.
      const st = { sessionId: 's1', storedId: 's1', busy: false, phase: 'idle' }
      ipc.emit('sd:state', { sender: mainContents }, st)
      ipc.emit('sd:state', { sender: mainContents }, st)
      expect(sockets[0].sent).toHaveLength(2)
      expect(JSON.parse(sockets[0].sent[1])).toMatchObject({ type: 'state', state: { sessionId: 's1', profile: 'default' } })

      // Positive control: unknown commands from the socket are never forwarded to the window.
      const commandsToWin = () => sentToWin.filter(m => m.channel === 'sd:command')
      expect(isStreamDeckCommand('exec')).toBe(false)
      sockets[0].emitMessage({ type: 'command', id: 1, cmd: 'exec' })
      expect(commandsToWin()).toHaveLength(0)

      // Allowlisted command forwards to the window and routes only the main window's ack back.
      sockets[0].emitMessage({ type: 'command', id: 7, cmd: 'dictate' })
      expect(commandsToWin()).toHaveLength(1)
      expect(commandsToWin()[0].channel).toBe('sd:command')
      expect(commandsToWin()[0].payload.cmd).toBe('dictate')
      ipc.emit('sd:ack', { sender: otherContents }, commandsToWin()[0].payload.id, { ok: false, reason: 'spoofed' })
      expect(sockets[0].sent).toHaveLength(2)
      ipc.emit('sd:ack', { sender: mainContents }, commandsToWin()[0].payload.id, { ok: true })
      expect(JSON.parse(sockets[0].sent[2])).toEqual({ type: 'ack', id: 7, ok: true })

      // Window focus notifies the bridge.
      handle.notifyFocus()
      expect(JSON.parse(sockets[0].sent[3])).toEqual({ type: 'focus' })

      // Disconnect schedules reconnect and resends the latest state once reconnected.
      focused = false
      sockets[0].emitClose()
      vi.advanceTimersByTime(1000)
      expect(sockets).toHaveLength(2)
      sockets[1].open()
      expect(sockets[1].sent.map(x => JSON.parse(x))).toEqual([
        expect.objectContaining({ type: 'state', state: expect.objectContaining({ sessionId: 's1' }) })
      ])

      handle.stop()
      expect(sockets[1].closed).toBe(true)
      expect(ipc.count('sd:state')).toBe(0)
      expect(ipc.count('sd:ack')).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Stream Deck renderer state builder and command execution', () => {
  const baseInput = (overrides: Partial<Parameters<typeof buildDeskState>[0]> = {}): Parameters<typeof buildDeskState>[0] => ({
    sessionId: 'sess-1',
    hasComposer: true,
    turn: EMPTY_TURN,
    cost: 0.42,
    delegated: [],
    rowModel: 'anthropic/claude-opus-5.5',
    draft: {},
    defaultModel: 'google/gemini-4-neon',
    dictation: 'idle',
    holdPhase: null,
    subEndedAt: new Map(),
    now: 10_000,
    ...overrides
  })

  it('reports READY via __new__ on a new conversation with composer mounted, without a storedId', () => {
    const s = buildDeskState(baseInput({ sessionId: null, rowModel: null, cost: null }))
    expect(s.sessionId).toBe('__new__')
    expect(s.storedId).toBeNull()
    expect(s.model).toBe('google/gemini-4-neon')
    expect(s.phase).toBe('idle')
  })

  it('maps tools, clarify prompts, approvals, MoA routes, usage, todos and lingering subagents', () => {
    const clarifyTurn: TurnState = {
      ...EMPTY_TURN,
      busy: true,
      phase: 'waiting',
      prompt: { kind: 'clarify_batch', promptId: 'p1', generation: 1, questions: [] }
    }
    const clarifyState = buildDeskState(baseInput({ turn: clarifyTurn }))
    expect(clarifyState.phase).toBe('tool')
    expect(clarifyState.tool).toEqual({ name: 'clarify' })
    expect(clarifyState.approval).toBe(false)

    const approvalTurn: TurnState = {
      ...EMPTY_TURN,
      busy: true,
      phase: 'tool',
      tools: [{ id: 't1', name: 'terminal', status: 'running' }],
      prompt: { kind: 'approval', promptId: 'p2', generation: 1, command: 'rm -rf' }
    }
    expect(buildDeskState(baseInput({ turn: approvalTurn })).approval).toBe(true)

    const moaTurn: TurnState = {
      ...EMPTY_TURN,
      busy: true,
      phase: 'thinking',
      route: { kind: 'moa', task: 'moa', label: 'MoA Aggregator', at: 1 },
      usage: { context_used: 50_000, context_max: 200_000, calls: 7, cache_hit_pct: 64, avg_tps: 88 },
      subs: [
        { id: 'sa-0', index: 0, goal: 'research', tool: 'web_search', status: 'running', log: [] },
        { id: 'sa-1', index: 1, goal: 'done recent', status: 'completed', log: [] },
        { id: 'sa-2', index: 2, goal: 'done old', status: 'completed', log: [] }
      ]
    }
    const ended = new Map([['sa-1', 9_000], ['sa-2', 10_000 - SUB_LINGER_MS - 1]])
    const moaState = buildDeskState(baseInput({
      turn: moaTurn,
      subEndedAt: ended,
      todoOverride: todoCountFromList([
        { status: 'completed' },
        { status: 'in_progress' },
        { status: 'cancelled' }
      ])
    }))
    expect(moaState.phase).toBe('merging')
    expect(moaState.usage).toEqual({ context_used: 50_000, context_max: 200_000, context_percent: 25, calls: 7, cache_hit_pct: 64, avg_tps: 88, cost_usd: 0.42 })
    expect(moaState.subagents).toEqual([
      { id: 'sa-0', n: 1, tool: 'web_search', status: 'running' },
      { id: 'sa-1', n: 2, tool: null, status: 'completed' }
    ])
    expect(moaState.todo).toEqual({ done: 1, total: 2 })
  })

  it('tracks held status.update phases and clears compressing on turn progress', () => {
    const compact = nextPhaseHold(null, { type: 'status.update', payload: { kind: 'compacting' } }, 1000)
    expect(compact?.phase).toBe('compressing')
    expect(nextPhaseHold(compact, { type: 'message.delta', payload: { text: 'hi' } }, 2000)).toBeNull()
    expect(nextPhaseHold(null, { type: 'status.update', payload: { kind: 'goal' } }, 1000)?.phase).toBe('verifying')
    expect(nextPhaseHold(null, { type: 'status.update', payload: { kind: 'fallback', text: 'Falling back' } }, 1000)?.phase).toBe('adjusting')
    expect(nextPhaseHold(null, { type: 'status.update', payload: { text: 'Resuming turn' } }, 1000)?.phase).toBe('resuming')
  })

  it('executes dictate, stop, send (waiting for dictation to finish) and newchat cleanly', async () => {
    let busy = false
    const stopSpy = vi.fn(async () => {})
    const store = { getState: () => ({ turn: { busy }, stop: stopSpy }) } as unknown as ChatStore

    let dictState: 'idle' | 'recording' | 'transcribing' = 'idle'
    let draft = ''
    const submitSpy = vi.fn(async () => ({ ok: true }))
    const focusSpy = vi.fn()
    const ctrl: ComposerControl = {
      dictationState: () => dictState,
      toggleDictation: () => {
        if (dictState === 'idle') { dictState = 'recording'; return { ok: true } }
        dictState = 'transcribing'
        return { ok: true }
      },
      hasDraft: () => Boolean(draft),
      submitDraft: submitSpy,
      focus: focusSpy
    }
    const selectNew = vi.fn()
    const focusMain = vi.fn()
    let sleeps = 0
    const deps = {
      getStore: () => store,
      getComposer: () => ctrl,
      selectNewSession: selectNew,
      focusMain,
      sleep: async () => {
        sleeps += 1
        if (dictState === 'transcribing' && sleeps >= 2) { dictState = 'idle'; draft = 'hello deck' }
      }
    }

    // stop refused while idle, succeeds while busy
    expect(await executeStreamDeckCommand('stop', deps)).toEqual({ ok: false, reason: 'nothing running' })
    busy = true
    expect(await executeStreamDeckCommand('stop', deps)).toEqual({ ok: true })
    expect(stopSpy).toHaveBeenCalledOnce()

    // send while idle with empty draft refuses
    expect(await executeStreamDeckCommand('send', deps)).toEqual({ ok: false, reason: 'draft is empty' })

    // dictate starts recording; send stops recording, waits for transcription, then submits draft
    expect(await executeStreamDeckCommand('dictate', deps)).toEqual({ ok: true })
    expect(dictState).toBe('recording')
    expect(await executeStreamDeckCommand('send', deps)).toEqual({ ok: true })
    expect(submitSpy).toHaveBeenCalledOnce()

    // newchat selects null, focuses main and focuses composer
    expect(await executeStreamDeckCommand('newchat', deps)).toEqual({ ok: true })
    expect(selectNew).toHaveBeenCalledOnce()
    expect(focusMain).toHaveBeenCalledOnce()
    expect(focusSpy).toHaveBeenCalledOnce()
  })

  it('wires preload, main and App cleanly', () => {
    expect(read('src/preload/index.ts')).toContain("exposeInMainWorld('streamdeck'")
    expect(read('src/main/index.ts')).toContain('startStreamDeck(')
    expect(read('src/renderer/App.tsx')).toContain('watchStreamDeck()')
  })
})
