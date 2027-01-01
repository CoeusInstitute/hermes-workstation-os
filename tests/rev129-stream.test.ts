import { afterEach, describe, expect, it, vi } from 'vitest'
import { leaveQuietWindow } from './quietWindow'
import { seedTurn } from '../src/renderer/chat/reduceTurn'
import { resetWatch } from '../src/renderer/sessions/watch'

// The conversation stream: turns started by another client, joined mid-way, reconnected, stopped and queued.
const ev = (type: string, session = 'a', payload: Record<string, unknown> = {}) => ({ type, session_id: session, payload }) as never
const flush = async () => { for (let i = 0; i < 10; i += 1) await new Promise(resolve => setTimeout(resolve, 0)) }
const stored = [{ role: 'user', text: 'one', row_id: 3 }, { role: 'assistant', text: 'ok', row_id: 4 }]

async function chat(handlers: Record<string, (params: any) => unknown> = {}, opts: { running?: boolean } = {}) {
  vi.resetModules()
  const calls: Array<{ method: string; params: any }> = []
  const base: Record<string, (params: any) => unknown> = {
    'session.transcript': p => ({ rows: p.session_id === 'b' ? [] : stored }),
    'session.resume': p => ({ subscription_id: `sub-${p.session_id}`, execution_generation: 3, revision: 5 }),
    'session.list': () => ({ sessions: [] }),
    'prompt.submit': () => ({ status: 'started', admission_id: 'adm0' }),
    ...handlers
  }
  vi.stubGlobal('window', {
    gw: { request: async (method: string, params: any) => { calls.push({ method, params }); return base[method] ? base[method](params) : {} } },
    shell: { sessionCost: async () => null, sessionFigures: async () => null }, addEventListener: () => {}, dispatchEvent: () => true
  })
  const mod = await import('../src/renderer/chat/useChat')
  const { useSessions } = await import('../src/renderer/sessions/useSessions')
  const { useOpenTabs } = await import('../src/renderer/sessions/openTabs')
  if (opts.running) useSessions.setState({ rows: [{ session_id: 'a', running: true } as never] })
  const { useChat } = mod
  await useChat.getState().open('a')
  await flush()
  const of = (method: string) => calls.filter(c => c.method === method).map(c => c.params)
  const users = () => useChat.getState().rows.filter(r => r.role === 'user').map(r => r.text)
  return { useChat, useSessions, useOpenTabs, mergeLatest: mod.mergeLatest, of, users }
}
const busy = (useChat: any) => useChat.setState((s: any) => ({ subscriptionId: 'sub-a', generation: 3, turn: { ...s.turn, busy: true, phase: 'writing', startedAt: 1 } }))

afterEach(() => { vi.unstubAllGlobals(); leaveQuietWindow(); resetWatch() })

describe('1. a message sent from another client is shown', () => {
  const from = (extra: Record<string, unknown> = {}) => ({ user_text: 'from the phone', user_submission_id: 'p1', ...extra })
  it('adds the question once, with its attachments, and the receipt makes it the message Retry runs', async () => {
    const { useChat, users } = await chat()
    useChat.getState().onEvent(ev('message.start', 'a', from({ user_attachment_refs: ['@image:C:/p.png', '@file:`C:/n n.txt`'] })))
    useChat.getState().onEvent(ev('message.start', 'a', from()))
    expect(users()).toEqual(['one', 'from the phone'])
    expect(useChat.getState().rows.at(-1)).toMatchObject({ submission_id: 'p1', images: ['C:/p.png'], files: ['C:/n n.txt'] })
    useChat.getState().onEvent(ev('message.complete', 'a', { text: 'hi', persisted_turn: { submission_id: 'p1', user_row_id: 40 } }))
    expect(useChat.getState().rows.find(r => r.text === 'from the phone')?.row_id).toBe(40)
  })
  it('adds none for this window\'s own send, nor for a turn with a display_kind', async () => {
    const { useChat, of, users } = await chat()
    await useChat.getState().send('mine')
    useChat.getState().onEvent(ev('message.start', 'a', { user_text: 'mine', user_submission_id: of('prompt.submit')[0].submission_id }))
    useChat.getState().onEvent(ev('message.start', 'a', from({ display_kind: 'internal_notification', user_submission_id: 'p2' })))
    expect(users()).toEqual(['one', 'mine'])
  })
  it('adds none for the goal step this window resumed', async () => {
    const { useChat, of, users } = await chat({ 'session.control': () => ({ dispatch: { type: 'send', message: 'next step' } }) })
    await useChat.getState().control('goal.resume' as never)
    useChat.getState().onEvent(ev('message.start', 'a', { user_text: 'next step', user_submission_id: of('prompt.submit')[0].submission_id }))
    expect(users()).toEqual(['one'])
  })
  it('gives this window\'s queued message one bubble when it starts', async () => {
    const { useChat, of, users } = await chat({ 'prompt.submit': () => ({ status: 'queued', admission_id: 'adm1' }) })
    busy(useChat)
    await useChat.getState().send('waits')
    const id = of('prompt.submit')[0].submission_id
    useChat.getState().onEvent(ev('message.start', 'a', { user_text: 'waits', user_submission_id: id }))
    useChat.getState().onEvent(ev('session.info', 'a', { pending: [{ admission_id: 'adm1', input_id: id, status: 'started', text: 'waits' }] }))
    expect(users()).toEqual(['one', 'waits'])
  })
  it('adds it to a background tab kept in memory', async () => {
    const { useChat, useSessions, useOpenTabs, users } = await chat()
    useOpenTabs.getState().set(['a', 'b'])
    await useChat.getState().open('b')
    useChat.getState().onEvent(ev('message.start', 'a', from()))
    useSessions.setState({ rows: [{ session_id: 'a', running: true } as never] })
    await useChat.getState().open('a')
    expect(users()).toEqual(['one', 'from the phone'])
  })
  it('shows the question of a turn already running when it attaches, once', async () => {
    const resume = () => ({ subscription_id: 's', execution_generation: 3, revision: 5, running: true, pending: [{ admission_id: 'x', input_id: 'p1', status: 'started', text: 'asked elsewhere' }] })
    const first = await chat({ 'session.resume': resume }, { running: true })
    expect(first.users()).toEqual(['one', 'asked elsewhere'])
    const second = await chat({ 'session.resume': resume, 'session.transcript': () => ({ rows: [...stored, { role: 'user', text: 'asked elsewhere', row_id: 5, display_metadata: { submission_id: 'p1' } }] }) }, { running: true })
    expect(second.users()).toEqual(['one', 'asked elsewhere'])
  })
})

describe('2. the turn timer', () => {
  it('runs from when Hermes says the turn started', () => {
    expect(seedTurn({ running: true, turn_started_at: 1000.5 }).startedAt).toBe(1_000_500)
    expect(seedTurn({ running: true, turn_started_at: 0 }).startedAt).toBeGreaterThan(1_000_500)
    expect(seedTurn({ running: false, turn_started_at: 1000 }).startedAt).toBeNull()
  })
})

describe('3. a reply joined mid-stream', () => {
  const join = (useChat: any) => {
    useChat.getState().onEvent(ev('message.delta', 'a', { text: 'second half.' }))
    useChat.getState().onEvent(ev('message.complete', 'a', { text: 'First half, second half.' }))
  }
  const replies = (useChat: any) => useChat.getState().rows.filter((r: any) => r.role === 'assistant').map((r: any) => r.text)
  it('shows the whole final text', async () => {
    const { useChat } = await chat()
    busy(useChat)
    join(useChat)
    expect(replies(useChat)).toEqual(['ok', 'First half, second half.'])
  })
  it('shows it in a background tab too', async () => {
    let reads = 0
    // Only the first read answers: a later merge of the stored page must not stand in for what the tab kept.
    const { useChat, useSessions, useOpenTabs } = await chat({ 'session.transcript': p => (p.session_id === 'b' ? { rows: [] } : reads++ ? new Promise(() => {}) : { rows: stored }) })
    useOpenTabs.getState().set(['a', 'b'])
    await useChat.getState().open('b')
    join(useChat)
    useSessions.setState({ rows: [{ session_id: 'a', running: true } as never] })
    await useChat.getState().open('a')
    expect(replies(useChat)).toEqual(['ok', 'First half, second half.'])
  })
})

describe('5. a refresh leaves no hole', () => {
  const rows = (...list: Array<[string, number?]>) => list.map(([role, row_id]) => ({ role, ...(row_id ? { row_id } : {}) })) as never
  it('takes only the newest page when the kept part has tool rows without an id', async () => {
    const { mergeLatest } = await chat()
    const out = mergeLatest({ rows: rows(['user', 1], ['tool'], ['assistant', 2], ['user', 3]), olderCursor: null }, { rows: rows(['user', 3], ['assistant', 4]), next_cursor: 'c' })
    expect(out).toMatchObject({ rows: [{ row_id: 3 }, { row_id: 4 }], olderCursor: 'c' })
    expect(out.rows).toHaveLength(2)
  })
  it('takes only the newest page when it does not reach what is on screen', async () => {
    const { mergeLatest } = await chat()
    const out = mergeLatest({ rows: rows(['user', 1], ['assistant', 2]), olderCursor: null }, { rows: rows(['user', 300], ['assistant', 301]), next_cursor: 'c' })
    expect(out).toMatchObject({ olderCursor: 'c' })
    expect(out.rows.map(r => r.row_id)).toEqual([300, 301])
  })
})

describe('6. sub-agents after a gateway restart', () => {
  const two = async (status: () => unknown) => {
    const made = await chat({ 'delegation.status': status })
    busy(made.useChat)
    for (const id of ['gone', 'alive']) made.useChat.getState().onEvent(ev('subagent.start', 'a', { subagent_id: id }))
    await made.useChat.getState().recover()
    return made.useChat.getState().turn.subs.map(s => s.id)
  }
  it('drops the running ones Hermes no longer lists', async () => {
    expect(await two(() => ({ active: [{ subagent_id: 'alive' }] }))).toEqual(['alive'])
  })
  it('keeps them when the list cannot be read', async () => {
    expect(await two(() => { throw new Error('down') })).toEqual(['gone', 'alive'])
  })
})

describe('7. a skill command sent while a reply runs', () => {
  it('waits in the queue under the command\'s name', async () => {
    const { useChat, of, users } = await chat({ 'slash.exec': () => ({ type: 'skill', message: 'EXPANDED SKILL' }), 'prompt.submit': () => ({ status: 'queued', admission_id: 'adm1' }) })
    busy(useChat)
    await useChat.getState().send('/myskill do it')
    expect(of('prompt.submit')[0]).toMatchObject({ queued: true, text: 'EXPANDED SKILL' })
    expect(users()).toEqual(['one'])
    const id = of('prompt.submit')[0].submission_id
    useChat.getState().onEvent(ev('session.info', 'a', { pending: [{ admission_id: 'adm1', input_id: id, status: 'queued', text: 'EXPANDED SKILL' }] }))
    expect(useChat.getState().queue).toMatchObject([{ label: '/myskill do it', text: 'EXPANDED SKILL' }])
    useChat.getState().onEvent(ev('session.info', 'a', { pending: [{ admission_id: 'adm1', input_id: id, status: 'started', text: 'EXPANDED SKILL' }] }))
    expect(users()).toEqual(['one', '/myskill do it'])
  })
})

describe('8. Stop asks Hermes to hold its queue', () => {
  const stopped = async (resume: Record<string, unknown>, info?: Record<string, unknown>) => {
    const made = await chat({ 'session.resume': () => ({ subscription_id: 's', execution_generation: 3, revision: 5, ...resume }) })
    await made.useChat.getState().send('go')
    if (info) made.useChat.getState().onEvent(ev('session.info', 'a', info))
    await made.useChat.getState().stop()
    return made.of('session.interrupt')[0]
  }
  it('when the snapshot or an update says the owner can', async () => {
    expect(await stopped({ queue_held: false })).toMatchObject({ hold_queue: true })
    expect(await stopped({}, { pending: [], queue_held: false })).toMatchObject({ hold_queue: true })
  })
  it('never to an owner that does not', async () => {
    expect(await stopped({})).not.toHaveProperty('hold_queue')
  })
})
