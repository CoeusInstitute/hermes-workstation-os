import { beforeEach, describe, expect, it } from 'vitest'
import { EMPTY_TURN, seedTurn, type TurnState } from '../src/renderer/chat/reduceTurn'
import { orbFor } from '../src/renderer/context/orbMap'
import { adoptWatch, claimWatched, MAX_WATCHED, releaseWatch, resetWatch, syncWatch, useWatch, watchEvent } from '../src/renderer/sessions/watch'

// A gateway that records what it was asked and answers a resume with a running snapshot.
const calls: Array<{ method: string; params: any }> = []
const gw = { request: async (method: string, params: any) => { calls.push({ method, params }); return method === 'session.resume' ? { subscription_id: `sub-${params.session_id}`, running: true } : {} } }
;(globalThis as any).window = { ...(globalThis as any).window, gw }
const settle = () => new Promise(resolve => setTimeout(resolve, 0))
const of = (method: string) => calls.filter(c => c.method === method).map(c => c.params.session_id)
const busy: TurnState = { ...EMPTY_TURN, busy: true, phase: 'tool', tools: [{ id: 't1', name: 'terminal', status: 'running' }] }

beforeEach(() => { calls.length = 0; resetWatch() })

describe('watching the sessions that run elsewhere', () => {
  it('attaches to every running session except the one that is open, up to the limit', async () => {
    syncWatch(['a', 'b', 'open'], 'open')
    await settle()
    expect(of('session.resume')).toEqual(['a', 'b'])
    expect(Object.keys(useWatch.getState().turns).sort()).toEqual(['a', 'b'])
    expect(orbFor(useWatch.getState().turns.a).word).toBe('Thinking') // attached mid-turn: waiting until its first event says more
    calls.length = 0
    syncWatch(Array.from({ length: MAX_WATCHED + 5 }, (_x, i) => `s${i}`), null)
    await settle()
    expect(of('session.resume')).toHaveLength(MAX_WATCHED)
  })

  it('follows a watched session through its events, keeping only what the orb needs', async () => {
    syncWatch(['a'], null)
    await settle()
    watchEvent({ type: 'tool.start', session_id: 'a', payload: { tool_id: 't1', name: 'web_search', args: {} } } as any)
    expect(orbFor(useWatch.getState().turns.a).word).toBe('Searching')
    watchEvent({ type: 'message.delta', session_id: 'a', payload: { text: 'a long answer '.repeat(100) } } as any)
    expect(useWatch.getState().turns.a.text).toBe('')
    expect(useWatch.getState().turns.a.steps).toEqual([])
    watchEvent({ type: 'message.delta', session_id: 'other', payload: { text: 'x' } } as any) // not watched: ignored
    expect(Object.keys(useWatch.getState().turns)).toEqual(['a'])
  })

  it('lets go of a session whose turn is over', async () => {
    syncWatch(['a', 'b'], null)
    await settle()
    syncWatch(['b'], null)
    expect(of('session.detach')).toEqual(['a'])
    expect(useWatch.getState().turns.a).toBeUndefined()
  })

  it('hands a watched session to the conversation that opens it, without detaching the subscription they share', async () => {
    syncWatch(['a'], null)
    await settle()
    watchEvent({ type: 'tool.start', session_id: 'a', payload: { tool_id: 't1', name: 'terminal', args: {} } } as any)
    syncWatch(['a'], 'a') // the user clicked it
    expect(of('session.detach')).toEqual([])
    expect(useWatch.getState().turns.a).toBeUndefined()
    // The conversation attaches a moment later (it reads the transcript first) and still gets the orb as it was.
    expect(releaseWatch('a')?.phase).toBe('tool')
    expect(releaseWatch('a')).toBeUndefined() // once
  })

  it('takes over a conversation left in mid-turn, with its orb as it was, and gives it back when reopened', async () => {
    adoptWatch('a', 'sub-a', { ...busy, text: 'streamed so far', steps: [{ kind: 'text', text: 'streamed so far' }] })
    expect(orbFor(useWatch.getState().turns.a).word).toBe('Computing')
    expect(useWatch.getState().turns.a.text).toBe('')
    syncWatch(['a'], 'b') // already held: no second attach
    await settle()
    expect(of('session.resume')).toEqual([])
    const handed = releaseWatch('a')
    expect(handed?.phase).toBe('tool')
    expect(useWatch.getState().turns.a).toBeUndefined()
    syncWatch([], 'a')
    expect(of('session.detach')).toEqual([])
  })

  it('keeps an adopted session alive while background sub-agents still run, and reclaims its subscription on reopen', async () => {
    const withSub: TurnState = { ...EMPTY_TURN, busy: false, subs: [{ id: 'sa-0-1', index: 0, goal: 'Build', status: 'running', log: [] }] }
    adoptWatch('a', 'sub-a', withSub)
    syncWatch([], 'b') // parent turn is idle, but sub-agent is still running: must NOT detach
    expect(of('session.detach')).toEqual([])
    watchEvent({ type: 'subagent.tool', session_id: 'a', payload: { subagent_id: 'sa-0-1', tool_name: 'terminal', tool_preview: 'npm test' } } as any)
    const claimed = claimWatched('a')
    expect(claimed?.subscription).toBe('sub-a')
    expect(claimed?.turn.subs[0].tool).toBe('terminal')
  })

  it('does not keep a subscription for a session dropped while it was still attaching', async () => {
    syncWatch(['a'], null)
    syncWatch([], null) // the list changed before the resume answered
    await settle()
    expect(of('session.detach')).toEqual(['a'])
    expect(useWatch.getState().turns.a).toBeUndefined()
  })
})

describe('a snapshot becomes a turn', () => {
  it('running is waiting, idle is idle, and a pending question is carried', () => {
    expect(seedTurn({ running: true }).phase).toBe('waiting')
    expect(seedTurn({ running: false }).busy).toBe(false)
    const asked = seedTurn({ running: true, prompts: [{ prompt_id: 'p1', kind: 'clarify', question: 'Which one?', choices: ['A', 'B'] }] })
    expect(orbFor(asked)).toMatchObject({ word: 'Answer', alert: true })
  })
})
