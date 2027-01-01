// @vitest-environment jsdom
// Two requests at once in one conversation (two sub-agents), with approvals on as the official Hermes ships them.
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from '../src/renderer/chat/Composer'
import { EMPTY_TURN, promptsOf, reduceTurn, seedTurn, type TurnState } from '../src/renderer/chat/reduceTurn'
import { clearSessionTabCache, useChat } from '../src/renderer/chat/useChat'
import { resetInstancesStore } from '../src/renderer/sessions/useInstances'
import { canonicalRequest } from '../vendor/hermes-shared/src/gateway-canonical'

const ev = (type: string, payload: Record<string, unknown> = {}) => ({ type, session_id: 's1', payload }) as any
const ask = (id: string, more: Record<string, unknown> = {}) => ev('approval.request', { kind: 'approval', prompt_id: id, execution_generation: 1, command: `rm ${id}`, choices: ['once', 'deny'], ...more })
const ids = (turn: TurnState) => promptsOf(turn).map(p => p.promptId)
const play = (...events: any[]) => events.reduce(reduceTurn, EMPTY_TURN)
const flush = () => act(async () => { for (let i = 0; i < 6; i += 1) await new Promise(resolve => setTimeout(resolve, 0)) })
const notices = () => useChat.getState().rows.filter(r => r.role === 'notice').map(r => r.text)
let answers: Record<string, unknown>

beforeEach(() => {
  clearSessionTabCache()
  resetInstancesStore()
  answers = {}
  useChat.setState({ sessionId: 's1', rows: [], turn: EMPTY_TURN, loading: false, error: null, attachments: [], queue: [] })
  const w = window as any
  w.gw = { request: vi.fn(async (method: string) => { const out = answers[method]; if (out instanceof Error) throw out; return out ?? {} }), respondClarify: vi.fn(async () => true), respondServerRequest: vi.fn(async () => true), onEvent: () => () => {}, onStatus: () => () => {} }
  w.shell = { copy: vi.fn(), openUrl: vi.fn(), openNative: vi.fn(), pickAttachments: vi.fn(async () => []), attachPaths: vi.fn(async () => []), pathForFile: () => '', notify: vi.fn(), sessionCost: async () => null, sessionFigures: async () => null, sessionFiles: async () => null }
  w.voice = { status: vi.fn(async () => ({ available: false })), onEvent: () => () => {} }
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('requests wait behind each other', () => {
  it('a second one waits behind the first, and an answer brings it up', () => {
    const both = play(ask('p1'), ask('p2'), ask('p3'))
    expect(ids(both)).toEqual(['p1', 'p2', 'p3'])
    expect(ids(reduceTurn(both, ev('approval.settled', { prompt_id: 'p1' })))).toEqual(['p2', 'p3'])
    // Answered in another window, out of order: the one on screen stays.
    expect(ids(reduceTurn(both, ev('approval.settled', { prompt_id: 'p2' })))).toEqual(['p1', 'p3'])
  })
  it('the same request again is one card, and another kind waits too', () => {
    const turn = play(ask('p1'), ask('p1', { description: 'again' }), ev('server_prompt.request', { request_id: 'srq-1', method: 'sudo' }))
    expect(ids(turn)).toEqual(['p1', 'srq-1'])
    expect(turn.prompt?.description).toBe('again')
  })
  it('a cancel or a settle of something else leaves every card; one that names nothing means the one on screen', () => {
    const both = play(ask('p1'), ask('p2'))
    expect(ids(reduceTurn(both, ev('request.cancel', { id: 'srq-9' })))).toEqual(['p1', 'p2'])
    expect(ids(reduceTurn(both, ev('approval.settled', { prompt_id: 'old' })))).toEqual(['p1', 'p2'])
    expect(ids(reduceTurn(both, ev('approval.settled')))).toEqual(['p2'])
    expect(ids(reduceTurn(both, ev('approval.cancelled', { request_ids: ['p1', 'p2'], reason: 'interrupt' })))).toEqual([])
  })
  it('opening the conversation shows every request its snapshot lists', () => {
    const turn = seedTurn({ running: true, execution_generation: 4, prompts: [{ kind: 'approval', prompt_id: 'p1', command: 'a', choices: ['once'] }, { kind: 'clarify', prompt_id: 'c1', question: 'Which?', choices: ['x'] }] })
    expect(promptsOf(turn).map(p => [p.kind, p.promptId, p.generation])).toEqual([['approval', 'p1', 4], ['clarify', 'c1', 4]])
  })
  it('says how many wait', () => {
    useChat.setState({ turn: play(ask('p1'), ask('p2'), ask('p3')) })
    render(<Composer />)
    expect(screen.getByText('2 more requests wait behind this one.')).toBeTruthy()
  })
})

describe('the end of a turn', () => {
  const end = async () => { act(() => useChat.getState().onEvent(ev('message.complete', { text: 'ok', status: 'complete' }))); await flush() }
  it('keeps a request Hermes still waits on and drops the rest', async () => {
    answers['approval.pending'] = { approvals: [{ request_id: 'p2' }] }
    useChat.setState({ turn: play(ask('p1'), ask('p2')) })
    await end()
    expect(ids(useChat.getState().turn)).toEqual(['p2'])
  })
  it('drops them all when Hermes cannot say, and asks nothing when nothing was open', async () => {
    answers['approval.pending'] = new Error('method not found')
    useChat.setState({ turn: play(ask('p1')) })
    await end()
    expect(useChat.getState().turn.prompt).toBeNull()
    vi.mocked(window.gw.request).mockClear()
    await end()
    expect(vi.mocked(window.gw.request).mock.calls.map(c => c[0])).not.toContain('approval.pending')
  })
})

describe('an answer', () => {
  it('to a question card brings up what waits behind it', async () => {
    useChat.setState({ turn: play(ev('clarify_batch.request', { request_id: 'srq-1', questions: [{ qid: 'q', question: 'Which?' }] }), ask('p1')) })
    await act(() => useChat.getState().answerBatch('srq-1', { answers: {} } as any))
    expect(ids(useChat.getState().turn)).toEqual(['p1'])
  })
  it('that comes too late takes the card away', async () => {
    answers['approval.respond'] = { status: 'already_resolved' }
    useChat.setState({ turn: play(ask('p1'), ask('p2')) })
    await act(() => useChat.getState().answer(useChat.getState().turn.prompt!, 'once'))
    expect(ids(useChat.getState().turn)).toEqual(['p2'])
  })
  it('nobody gave in time is said, one that was given is not', () => {
    act(() => { useChat.getState().onEvent(ask('p1', { deadline_at: Date.now() / 1000 - 1 })); useChat.getState().onEvent(ask('p2', { timeout_s: 300 })) })
    act(() => useChat.getState().onEvent(ev('approval.settled', { prompt_id: 'p2' })))
    expect(notices()).toEqual([])
    act(() => useChat.getState().onEvent(ev('approval.settled', { prompt_id: 'p1' })))
    expect(notices()).toEqual(['Nobody answered in time, so Hermes took it as a no: rm p1'])
  })
})

it('a new conversation is asked for only with what Hermes accepts (a scan and a quick send were refused before they left)', () => {
  const contract = { sources: ['gui'], parameters: ['cwd', 'model', 'request_id', 'source', 'title'] }
  const create = (params: Record<string, unknown>) => () => canonicalRequest('session.create', params, contract as any, undefined, { source: 'gui' })
  expect(create({ title: 'Bot Chat', hidden: true })).toThrow()
  expect(create({ cwd: 'C:/x', title: 'Scan', profile: 'default' })).toThrow()
  expect(create({ cwd: 'C:/x', title: 'Scan' })).not.toThrow()
})
