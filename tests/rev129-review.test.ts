import { afterEach, describe, expect, it, vi } from 'vitest'
import { leaveQuietWindow } from './quietWindow'
import { resetWatch } from '../src/renderer/sessions/watch'

// Defects the review of revision 129 found: duplicate rows, a vanishing question, a queued skill's body on screen.
const ev = (type: string, session = 'a', payload: Record<string, unknown> = {}) => ({ type, session_id: session, payload }) as never
const flush = async () => { for (let i = 0; i < 10; i += 1) await new Promise(resolve => setTimeout(resolve, 0)) }
const stored = [{ role: 'user', text: 'one', row_id: 3 }, { role: 'assistant', text: 'ok', row_id: 4 }]

async function chat(handlers: Record<string, (params: any) => unknown> = {}) {
  vi.resetModules()
  const calls: Array<{ method: string; params: any }> = []
  const base: Record<string, (params: any) => unknown> = {
    'session.transcript': () => ({ rows: stored }),
    'session.resume': p => ({ subscription_id: `sub-${p.session_id}`, execution_generation: 3, revision: 5 }),
    'session.list': () => ({ sessions: [] }),
    'prompt.submit': () => ({ status: 'queued', admission_id: 'adm1' }),
    ...handlers
  }
  vi.stubGlobal('window', {
    gw: { request: async (method: string, params: any) => { calls.push({ method, params }); return base[method] ? base[method](params) : {} } },
    shell: { sessionCost: async () => null, sessionFigures: async () => null }, addEventListener: () => {}, dispatchEvent: () => true
  })
  const mod = await import('../src/renderer/chat/useChat')
  const { useChat } = mod
  await useChat.getState().open('a')
  await flush()
  const of = (method: string) => calls.filter(c => c.method === method).map(c => c.params)
  const users = () => useChat.getState().rows.filter(r => r.role === 'user').map(r => r.text)
  return { useChat, mergeLatest: mod.mergeLatest, of, users }
}
const busy = (useChat: any) => useChat.setState((s: any) => ({ subscriptionId: 'sub-a', generation: 3, turn: { ...s.turn, busy: true, phase: 'writing', startedAt: 1 } }))

afterEach(() => { vi.unstubAllGlobals(); leaveQuietWindow(); resetWatch() })

describe('queued messages Hermes runs as one turn', () => {
  it('draws each once, not the joined text as well', async () => {
    const { useChat, users } = await chat()
    const waiting = (status: string) => ev('session.info', 'a', { pending: [
      { admission_id: 'x1', input_id: 'p1', status, text: 'msg 1' },
      { admission_id: 'x2', input_id: 'p2', status, text: 'msg 2' }] })
    useChat.getState().onEvent(waiting('queued'))
    useChat.getState().onEvent(ev('message.start', 'a', { user_text: 'msg 1\n\nmsg 2', user_submission_id: 'p1', user_prompt_batch: true }))
    useChat.getState().onEvent(waiting('started'))
    expect(users()).toEqual(['one', 'msg 1', 'msg 2'])
  })
})

describe('a long reply Hermes continued', () => {
  it('does not repeat its first part', async () => {
    const { useChat } = await chat()
    busy(useChat)
    useChat.getState().onEvent(ev('message.delta', 'a', { text: 'First half of it, ' }))
    useChat.getState().onEvent(ev('reasoning.delta', 'a', { text: 'thinking' }))
    useChat.getState().onEvent(ev('message.delta', 'a', { text: 'second half.' }))
    useChat.getState().onEvent(ev('message.complete', 'a', { text: 'First half of it, second half.' }))
    const texts = useChat.getState().rows.filter(r => r.role === 'assistant').map(r => (r.text ?? '').trim()).filter(Boolean)
    expect(texts).toEqual(['ok', 'First half of it,', 'second half.'])
  })
})

describe('the running question on a refresh', () => {
  const rows = [{ role: 'user', text: 'one', row_id: 3 }, { role: 'assistant', text: 'ok', row_id: 4 }, { role: 'user', text: 'two', submission_id: 'p2' }]
  const page = { rows: stored as never }
  it('stays while its turn runs and the stored page does not hold it yet', async () => {
    const { mergeLatest } = await chat()
    const out = mergeLatest({ rows: rows as never, olderCursor: null, turn: { busy: true } }, page)
    expect(out.rows.map(r => r.text)).toEqual(['one', 'ok', 'two'])
  })
  it('is not doubled once the page holds it, and is not kept after the turn', async () => {
    const { mergeLatest } = await chat()
    const holds = { rows: [...stored, { role: 'user', text: 'two', row_id: 5 }] as never }
    expect(mergeLatest({ rows: rows as never, olderCursor: null, turn: { busy: true } }, holds).rows.map(r => r.text)).toEqual(['one', 'ok', 'two'])
    expect(mergeLatest({ rows: rows as never, olderCursor: null, turn: { busy: false } }, page).rows.map(r => r.text)).toEqual(['one', 'ok'])
  })
})

describe('a queued skill command sent into the running reply', () => {
  const skill = { id: 's1', admissionId: 'adm9', text: 'THE WHOLE SKILL BODY', label: '/myskill do', status: 'queued', local: true, canSteer: false }
  it('shows the command, not the skill body', async () => {
    const { useChat, of } = await chat({ 'session.steer': () => ({ status: 'queued' }) })
    busy(useChat)
    useChat.setState({ queue: [skill as never] })
    await useChat.getState().steerQueued('s1')
    expect(of('session.steer')[0].text).toBe('THE WHOLE SKILL BODY')
    expect(useChat.getState().turn.steps.at(-1)).toMatchObject({ kind: 'user', text: '/myskill do' })
  })
})
