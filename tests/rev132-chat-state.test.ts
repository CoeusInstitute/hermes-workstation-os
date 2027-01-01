import { afterEach, describe, expect, it, vi } from 'vitest'
import { leaveQuietWindow } from './quietWindow'
import { nowOf } from '../src/renderer/chat/nowLine'
import { applyPending } from '../src/renderer/chat/queue'
import { EMPTY_TURN, reduceTurn, type TurnState } from '../src/renderer/chat/reduceTurn'
import { resetWatch } from '../src/renderer/sessions/watch'
import { USED_EVENTS, USED_METHODS } from '../src/shared/used-contract'

// Revision 132, the chat store half of the upstream review (items C2, C4, C7, C9, C10, C11, C14).
const ev = (type: string, payload: Record<string, unknown> = {}, session = 'a') => ({ type, session_id: session, payload }) as never
const flush = async () => { for (let i = 0; i < 10; i += 1) await new Promise(resolve => setTimeout(resolve, 0)) }
const question = { role: 'user', text: 'one', row_id: 3 }

/** The chat store over a fake gateway: every request is recorded and `handlers` answers them. */
async function chat(handlers: Record<string, (params: any) => unknown> = {}) {
  vi.resetModules()
  const calls: Array<{ method: string; params: any }> = []
  const sessionFiles = vi.fn(async () => null)
  const stored: Record<string, string> = {}
  const base: Record<string, (params: any) => unknown> = {
    'session.transcript': () => ({ rows: [question] }),
    'session.resume': p => ({ subscription_id: `sub-${p.session_id}`, execution_generation: 3, revision: 5, running: true }),
    'prompt.submit': () => ({ status: 'started', admission_id: 'adm0' }),
    ...handlers
  }
  vi.stubGlobal('window', {
    gw: { request: async (method: string, params: any) => { calls.push({ method, params }); const h = base[method]; return h ? h(params) : {} } },
    shell: { sessionCost: async () => null, sessionFigures: async () => ({}), sessionFiles }, addEventListener: () => {}, dispatchEvent: () => true
  })
  vi.stubGlobal('localStorage', { getItem: (k: string) => stored[k] ?? null, setItem: (k: string, v: string) => { stored[k] = v }, removeItem: (k: string) => { delete stored[k] } })
  const { useChat } = await import('../src/renderer/chat/useChat')
  const { useOpenTabs } = await import('../src/renderer/sessions/openTabs')
  const { useSessions } = await import('../src/renderer/sessions/useSessions')
  const watch = await import('../src/renderer/sessions/watch')
  const of = (method: string) => calls.filter(c => c.method === method).map(c => c.params)
  const list = (count: number, running: boolean) => useSessions.setState({ rows: [{ session_id: 'a', message_count: count, running }, { session_id: 'b', message_count: 1, running: false }] as never })
  const emit = (type: string, payload: Record<string, unknown> = {}) => useChat.getState().onEvent(ev(type, payload))
  useOpenTabs.getState().set(['a', 'b'])
  list(1, false)
  await useChat.getState().open('a')
  return { useChat, of, calls, watch, list, emit, sessionFiles }
}
/** How often each action is drawn: stored rows and the live turn together. */
const drawn = (useChat: any) => {
  const { rows, turn } = useChat.getState()
  return [...rows.filter((r: any) => r.role === 'tool').map((r: any) => r.name), ...turn.steps.filter((s: any) => s.kind === 'tool').map((s: any) => turn.tools.find((t: any) => t.id === s.id)?.name)]
}
const thoughts = (useChat: any) => {
  const { rows, turn } = useChat.getState()
  return [...rows.filter((r: any) => r.reasoning).map((r: any) => r.reasoning), ...turn.steps.filter((s: any) => s.kind === 'thought').map((s: any) => s.text)]
}
const tool = (id: string, name: string) => ({ tool_id: id, name })

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); leaveQuietWindow(); resetWatch() })

describe('C2: switching back to a running chat', () => {
  it('a tab that was fed all along draws each step once', async () => {
    let page: unknown[] = [question]
    const { useChat, of, list, emit, sessionFiles } = await chat({ 'session.transcript': p => ({ rows: p.session_id === 'a' ? page : [] }) })
    await useChat.getState().send('go')
    emit('message.start')
    emit('tool.start', tool('t1', 'terminal'))
    list(1, true)
    await useChat.getState().open('b')
    // Hermes stores the steps one by one, so the message count moves, and the events keep reaching the cached tab.
    list(3, true)
    page = [question, { role: 'tool', name: 'terminal', row_id: 5 }]
    emit('tool.complete', { tool_id: 't1' })
    emit('tool.start', tool('t2', 'read_file'))
    sessionFiles.mockClear()
    await useChat.getState().open('a')
    await flush()
    expect(sessionFiles).toHaveBeenCalledWith('a') // no read of the transcript, but the files made meanwhile are asked for
    expect(drawn(useChat)).toEqual(['terminal', 'read_file'])
    expect(of('session.transcript').filter(p => p.session_id === 'a')).toHaveLength(1)
    emit('message.complete', { text: 'done', status: 'complete' })
    expect(drawn(useChat)).toEqual(['terminal', 'read_file'])
  })

  /** The session list lags and the watcher lets `a` go, then takes it again: the terminal call runs unseen. */
  async function cutOff(handlers: Record<string, (params: any) => unknown> = {}) {
    const made = await chat(handlers)
    const { useChat, emit, watch, list } = made
    await useChat.getState().send('go')
    emit('message.start')
    emit('reasoning.delta', { text: 'hmm' })
    list(1, true)
    await useChat.getState().open('b')
    watch.syncWatch([], 'b')
    watch.syncWatch(['a'], 'b')
    await flush()
    emit('tool.start', tool('t2', 'read_file'))
    return made
  }
  const gapPage = () => {
    let reads = 0
    return { 'session.transcript': (p: any) => ({ rows: p.session_id !== 'a' ? [] : (reads += 1) === 1 ? [question] : [question, { role: 'assistant', reasoning: 'hmm', row_id: 4 }, { role: 'tool', name: 'terminal', row_id: 5 }] }) }
  }

  it('a tab that missed events is read again, and what it drew of the turn gives way to the stored rows', async () => {
    const { useChat, emit } = await cutOff(gapPage())
    await useChat.getState().open('a') // the list's message count never moved: the gap alone asks for the read
    await flush()
    emit('tool.start', tool('t3', 'patch'))
    expect(drawn(useChat)).toEqual(['terminal', 'patch'])
    expect(thoughts(useChat)).toEqual(['hmm'])
  })

  it('left again before that read landed, it is read once more', async () => {
    let reads = 0
    const { useChat, of } = await cutOff({ 'session.transcript': p => (p.session_id === 'a' && (reads += 1) === 2 ? new Promise(() => {}) : { rows: [question] }) })
    await useChat.getState().open('a')
    await flush() // the attach has landed, the read has not
    await useChat.getState().open('b')
    await useChat.getState().open('a')
    await flush()
    expect(of('session.transcript').filter(p => p.session_id === 'a')).toHaveLength(3)
  })

  it('when that read fails, what the turn had drawn comes back before what arrived since', async () => {
    let reads = 0
    const { useChat, emit } = await cutOff({ 'session.transcript': p => { if (p.session_id === 'a' && (reads += 1) === 2) throw new Error('busy'); return { rows: [question] } } })
    await useChat.getState().open('a')
    emit('tool.start', tool('t3', 'patch'))
    await flush()
    expect(thoughts(useChat)).toEqual(['hmm'])
    expect(drawn(useChat)).toEqual(['read_file', 'patch'])
  })
})

describe('C4: an answer to a question that was already settled', () => {
  const card = (kind: 'approval' | 'clarify') => ({ kind, promptId: 'p', generation: 3 })
  const notices = (useChat: any) => useChat.getState().rows.filter((r: any) => r.role === 'notice').map((r: any) => r.text)

  it.each(['approval', 'clarify'] as const)('%s: says so', async kind => {
    const { useChat } = await chat({ [`${kind}.respond`]: () => ({ status: 'already_resolved', prompt_id: 'p' }) })
    await useChat.getState().answer(card(kind), 'deny')
    expect(notices(useChat)).toEqual(['Already answered elsewhere, or the first reply was lost. This choice may not be the one Hermes used.'])
  })

  it('an answer that counted says nothing', async () => {
    const { useChat } = await chat({ 'approval.respond': () => ({ status: 'resolved' }) })
    await useChat.getState().answer(card('approval'), 'deny')
    expect(notices(useChat)).toEqual([])
  })
})

describe('C7: Send next by prompt.send_queued_next', () => {
  it('a row that lists send_next goes in one call, whatever it carries and whether or not a reply runs', async () => {
    const { useChat, calls, emit } = await chat()
    await useChat.getState().send('go')
    emit('session.info', { pending: [{ admission_id: 'adm1', input_id: 'q1', status: 'queued', text: 'plum', controls: [] }, { admission_id: 'adm2', input_id: 'q2', status: 'queued', text: 'fig', controls: ['send_next'] }] })
    // Second in line, queued from another window and idle: the old two-step way refused all three.
    useChat.setState(s => ({ turn: { ...s.turn, busy: false } }))
    const before = calls.length
    await useChat.getState().nextQueued('q2')
    expect(calls.slice(before)).toEqual([{ method: 'prompt.send_queued_next', params: { session_id: 'a', admission_id: 'adm2' } }])
    expect(USED_METHODS).toContain('prompt.send_queued_next')
  })

  it('the queue keeps the control only where Hermes lists it', () => {
    const { queue } = applyPending([], [{ admission_id: 'x', status: 'queued', controls: ['send_next'] }, { admission_id: 'y', status: 'queued', controls: ['steer'] }])
    expect(queue.map(e => e.canSendNext)).toEqual([true, undefined])
  })
})

describe('C9: the turn clock', () => {
  it('a message sent after a finished turn starts it now, a typed one and a command alike', async () => {
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const { useChat, emit } = await chat({ 'slash.exec': () => ({ type: 'send', message: 'do it' }) })
    const finish = () => { emit('message.start'); emit('message.complete', { text: 'ok', status: 'complete' }) }
    await useChat.getState().send('first')
    finish()
    now += 60_000
    await useChat.getState().send('second')
    expect(useChat.getState().turn.startedAt).toBe(now)
    finish()
    now += 60_000
    await useChat.getState().send('/goal ship it')
    expect(useChat.getState().turn.startedAt).toBe(now)
  })
})

describe('C10: a silent completion', () => {
  it('leaves no thought behind, and keeps what was done', async () => {
    const { useChat, emit } = await chat()
    emit('message.start')
    emit('tool.start', tool('t1', 'terminal'))
    emit('tool.complete', { tool_id: 't1' })
    emit('reasoning.delta', { text: 'nothing to add' })
    emit('message.complete', { text: '', status: 'complete', silent: true })
    expect(thoughts(useChat)).toEqual([])
    expect(drawn(useChat)).toEqual(['terminal'])
  })

  it('raises no toast', async () => {
    const { watchNotifications } = await import('../src/renderer/shell/notifications')
    let deliver!: (event: unknown) => void
    const notify = vi.fn()
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    vi.stubGlobal('document', { hidden: true, documentElement: { dataset: {} } })
    vi.stubGlobal('window', { gw: { onStatus: () => () => {}, onEvent: (fn: any) => { deliver = fn; return () => {} }, request: async () => ({}) }, shell: { notify } })
    const off = watchNotifications()
    now += 10_000 // past the quiet time of a new connection
    deliver(ev('message.complete', { text: '', status: 'complete', silent: true }, 's1'))
    expect(notify).not.toHaveBeenCalled()
    deliver(ev('message.complete', { text: 'ok', status: 'complete' }, 's2'))
    expect(notify).toHaveBeenCalledTimes(1)
    off()
  })
})

describe('C11: reasoning.started', () => {
  const run = (...events: Array<[string, Record<string, unknown>?]>): TurnState => events.reduce((turn, [type, payload]) => reduceTurn(turn, ev(type, payload)), EMPTY_TURN)

  it('says Thinking before any text of the thought, on the same clock as the thought', () => {
    const opened = run(['message.start'], ['reasoning.started'])
    expect(nowOf(opened)).toMatchObject({ kind: 'thinking', label: 'Thinking', subject: '', key: 'thought:1' })
    expect(nowOf(reduceTurn(opened, ev('reasoning.delta', { text: 'Plan' })))).toMatchObject({ label: 'Thinking', subject: 'Plan', key: 'thought:1' })
    expect(USED_EVENTS).toContain('reasoning.started')
  })

  it('says it again after an action, and only once the block opens', () => {
    const done = run(['message.start'], ['reasoning.started'], ['tool.start', tool('t1', 'terminal')], ['tool.complete', { tool_id: 't1' }])
    expect(nowOf(done)?.label).toBe('Waiting for the model')
    expect(nowOf(reduceTurn(done, ev('reasoning.started')))?.label).toBe('Thinking')
  })

  it('still says it after switching to another tab and back', async () => {
    const { useChat, list, emit } = await chat()
    await useChat.getState().send('go')
    emit('message.start')
    emit('reasoning.started')
    list(1, true)
    await useChat.getState().open('b')
    await useChat.getState().open('a')
    await flush()
    expect(nowOf(useChat.getState().turn)?.label).toBe('Thinking')
  })
})

describe('C14: a slash command refused on a conversation that belongs to a chat app', () => {
  const detail = '/title runs in the telegram chat that owns this session, not from this viewer'
  const refuse = (field: string) => ({ 'slash.exec': () => { throw new Error(JSON.stringify({ gw: { message: 'unsupported_command', data: { reason: 'unsupported_command', field, detail } } })) } })

  it("shows Hermes's sentence in the conversation and in what the message field reports", async () => {
    const { useChat } = await chat(refuse('session_source'))
    await expect(useChat.getState().send('/title x')).rejects.toThrow(detail)
    expect(useChat.getState().error).toBe(`/title failed: ${detail}`)
  })

  it('leaves other details alone: they are written for programs', async () => {
    const { useChat } = await chat(refuse('command'))
    await expect(useChat.getState().send('/title x')).rejects.toThrow(/unsupported_command/)
    expect(useChat.getState().error).toBe('/title failed: unsupported_command')
  })
})
