import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { leaveQuietWindow } from './quietWindow'
import { bindReceipt, explain, lastUser, rewindable } from '../src/renderer/chat/history'
import { applyPending } from '../src/renderer/chat/queue'
import { atItems, atToken, insertReference } from '../src/renderer/chat/mentions'
import { formatDuration, formatStamp } from '../src/renderer/chat/stamp'
import { stepsToRows } from '../src/renderer/chat/transcriptLogic'
import { USED_METHODS } from '../src/shared/used-contract'
import { resetWatch } from '../src/renderer/sessions/watch'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')
const ev = (type: string, payload: Record<string, unknown> = {}, session_id = 'a') => ({ type, session_id, payload }) as any
// Hermes's refusals reach the window as JSON inside the message (main's `gw:request`), then `parseGatewayError` reads them back.
const refusal = (reason: string, detail?: string) => new Error(JSON.stringify({ gw: { message: reason, code: 4001, data: { reason, ...(detail ? { detail } : {}) } } }))

// The real chat store against a scripted gateway: `script` answers each method, `calls` records them.
async function chatWith(script: Record<string, (params: any) => unknown>) {
  vi.resetModules()
  const calls: Array<[string, any]> = []
  vi.stubGlobal('window', {
    gw: { request: async (method: string, params: any) => { calls.push([method, params]); const answer = script[method]; return answer ? answer(params) : {} } },
    shell: { sessionCost: async () => 0, sessionFigures: async () => ({}) }
  })
  const { useChat, setWorkstationTagBuilder } = await import('../src/renderer/chat/useChat')
  setWorkstationTagBuilder(() => '\n\n[workstation-ui: test]')
  const of = (method: string) => calls.filter(([m]) => m === method).map(([, p]) => p)
  return { useChat, calls, of }
}
const snapshot = { subscription_id: 'sub1', execution_generation: 3, revision: 5, running: false, pending: [] }
const stored = [
  { role: 'user', text: 'one\n\n[workstation-ui: old]', row_id: 3 }, { role: 'assistant', text: 'a', row_id: 4 },
  { role: 'user', text: 'two', row_id: 5 }, { role: 'assistant', text: 'b', row_id: 6 }
]
const idleChat = async (extra: Record<string, (params: any) => unknown> = {}, rows: any[] = stored) => {
  let reads = 0
  const made = await chatWith({
    'session.transcript': () => ({ rows: reads++ === 0 ? rows : rows.slice(0, 2) }), 'session.resume': () => snapshot,
    'prompt.submit': () => ({ status: 'started', admission_id: 'adm0' }), 'session.mutate': () => ({ revision: 6, execution_generation: 4, rewound_count: 2 }), ...extra
  })
  await made.useChat.getState().open('a')
  return made
}

afterEach(() => { vi.unstubAllGlobals(); leaveQuietWindow(); resetWatch() })

describe('rev 34, lane S: rewind, edit, retry', () => {
  it('S1: only a user message with a stored id can be gone back to', () => {
    expect(rewindable(stored[0] as any)).toBe(true)
    expect(rewindable({ role: 'user', text: 'live', submission_id: 'k' })).toBe(false) // not stored yet
    expect(rewindable({ role: 'assistant', text: 'a', row_id: 4 })).toBe(false)
    expect(rewindable({ role: 'user', text: 'marker', row_id: 9, display_kind: 'hidden' })).toBe(false)
    expect(rewindable({ role: 'user', text: '  ', row_id: 9 })).toBe(false)
    expect(lastUser([{ role: 'user', text: 'x', row_id: 1 }, { role: 'user', text: 'y' }, { role: 'assistant', text: 'z' }] as any)?.text).toBe('y')
  })

  it('S1: rewind cuts at the row through session.mutate, then shows exactly what is stored', async () => {
    const { useChat, of } = await idleChat()
    const out = await useChat.getState().rewind(useChat.getState().rows[2])
    expect(of('session.mutate')).toEqual([expect.objectContaining({ session_id: 'a', operation: 'rewind', payload: { target_message_id: 5 }, expected_revision: 5, expected_generation: 3, request_id: expect.any(String) })])
    expect(useChat.getState().rows.map(r => r.row_id)).toEqual([3, 4]) // reloaded, not guessed
    expect(out).toEqual({ text: 'two', removed: 2 })
    expect(useChat.getState().generation).toBe(4) // the cut moved the fences; the next stop or steer must carry the new one
    expect(useChat.getState().revision).toBe(6)
  })

  it('S1: rewind answers the text without the old tag, and refuses a running turn, a waiting message and an unsaved row', async () => {
    const { useChat, of } = await idleChat()
    expect((await useChat.getState().rewind(useChat.getState().rows[0])).text).toBe('one')
    await expect(useChat.getState().rewind({ role: 'user', text: 'live', submission_id: 'k' })).rejects.toThrow(/no saved copy/)
    useChat.getState().onEvent(ev('message.start'))
    await expect(useChat.getState().rewind(stored[2] as any)).rejects.toThrow(/still running/)
    useChat.getState().onEvent(ev('message.complete', { text: '' }))
    useChat.setState({ queue: [{ id: 'q', text: 'x', status: 'queued', admissionId: 'm', canSteer: false, canReplace: false, local: false }] })
    await expect(useChat.getState().rewind(stored[2] as any)).rejects.toThrow(/waiting/)
    expect(of('session.mutate')).toHaveLength(1) // only the first rewind reached Hermes
  })

  it('S1: Hermes\'s refusals read as sentences', () => {
    expect(explain(Object.assign(new Error('session_busy'), { data: { reason: 'session_busy' } })).message).toMatch(/still running/)
    expect(explain(Object.assign(new Error('invalid_params'), { data: { reason: 'invalid_params', detail: 'compacted: target user message was summarized when the session was compressed' } })).message).toMatch(/summarized/)
    expect(explain(new Error('plain')).message).toBe('plain')
  })

  it('S2: edit is optimistic, then cuts, then sends the new text under the same id the bubble carries', async () => {
    let cutDone!: (value: unknown) => void
    const { useChat, calls, of } = await idleChat({ 'session.mutate': () => new Promise(resolve => { cutDone = resolve }) })
    useChat.setState({ attachments: [{ name: 'x.txt', size: 1, image: false, refText: '@file:x.txt' }] }) // waiting for the next message
    const edited = useChat.getState().edit(useChat.getState().rows[2], 'two, better')
    await new Promise(resolve => setTimeout(resolve, 0))
    const shown = useChat.getState().rows
    expect(shown.map(r => r.row_id ?? 'new')).toEqual([3, 4, 'new']) // the dropped turn is already gone, the edit is in its place
    expect(shown[2].text).toBe('two, better\n\n[workstation-ui: test]')
    expect(useChat.getState().turn.busy).toBe(true)
    expect(of('prompt.submit')).toHaveLength(0) // the cut comes first
    cutDone({ revision: 6, execution_generation: 4, rewound_count: 2 })
    await edited
    expect(calls.map(([m]) => m).filter(m => m === 'session.mutate' || m === 'prompt.submit')).toEqual(['session.mutate', 'prompt.submit'])
    const sent = of('prompt.submit')[0]
    expect(sent).toMatchObject({ session_id: 'a', text: 'two, better\n\n[workstation-ui: test]', submission_id: shown[2].submission_id })
    expect(sent.queued).toBeUndefined()
    expect(sent.attachments).toBeUndefined()
    expect(useChat.getState().attachments).toHaveLength(1) // the next message's files were not spent on the edit
  })

  it('S2: when Hermes refuses the cut the screen goes back and nothing is sent', async () => {
    const { useChat, of } = await idleChat({ 'session.mutate': () => { throw refusal('session_busy') } })
    const before = useChat.getState().rows
    await expect(useChat.getState().edit(before[2], 'again')).rejects.toThrow(/still running/)
    expect(useChat.getState().rows).toEqual(before)
    expect(useChat.getState().turn.busy).toBe(false)
    expect(useChat.getState().error).toMatch(/still running/)
    expect(of('prompt.submit')).toHaveLength(0)
  })

  it('S2: when the send fails after the cut the screen shows what is stored', async () => {
    const { useChat } = await idleChat({ 'prompt.submit': () => { throw refusal('not_found') } })
    await expect(useChat.getState().edit(useChat.getState().rows[2], 'again')).rejects.toBeTruthy()
    expect(useChat.getState().rows.map(r => r.row_id)).toEqual([3, 4]) // the second transcript read: the cut landed
  })

  it('S2: a command or an empty text cannot be an edit', async () => {
    const { useChat, of } = await idleChat()
    await expect(useChat.getState().edit(stored[2] as any, '/model x')).rejects.toThrow(/command/)
    await expect(useChat.getState().edit(stored[2] as any, '   ')).rejects.toThrow(/empty/)
    expect(of('session.mutate')).toHaveLength(0)
  })

  it('S3: retry runs the last message again, and never an older one when the last has no stored id', async () => {
    const { useChat, of } = await idleChat()
    await useChat.getState().retry()
    expect(of('session.mutate')[0].payload).toEqual({ target_message_id: 5 })
    expect(of('prompt.submit')[0].text).toBe('two\n\n[workstation-ui: test]') // the stored text, with the tag of now
    useChat.getState().onEvent(ev('message.complete', { text: 'again' }))
    await useChat.getState().retry(useChat.getState().rows[0]) // "restore and run again" from an older message: today's tag, not the one it was sent with
    expect(of('session.mutate')[1].payload).toEqual({ target_message_id: 3 })
    expect(of('prompt.submit')[1].text).toBe('one\n\n[workstation-ui: test]')

    const fresh = await idleChat({}, [...stored, { role: 'user', text: 'three' }] as any)
    await expect(fresh.useChat.getState().retry()).rejects.toThrow(/no saved copy/)
    expect(fresh.of('session.mutate')).toHaveLength(0)
  })

  it('S4: the turn\'s receipt gives the sent message its stored id, by its submission id only', async () => {
    const { useChat, of } = await idleChat()
    const send = useChat.getState().send('hello')
    await send
    const key = of('prompt.submit')[0].submission_id
    expect(useChat.getState().rows.at(-1)).toMatchObject({ role: 'user', text: 'hello', submission_id: key })
    useChat.getState().onEvent(ev('message.start'))
    useChat.getState().onEvent(ev('message.delta', { text: 'hi' }))
    useChat.getState().onEvent(ev('message.complete', { text: 'hi', persisted_turn: { user_row_id: 99, submission_id: 'someone-else', row_ids: [99], complete: true } }))
    expect(useChat.getState().rows.find(r => r.submission_id === key)?.row_id).toBeUndefined()
    useChat.getState().onEvent(ev('message.start'))
    useChat.getState().onEvent(ev('message.delta', { text: 'again' }))
    useChat.getState().onEvent(ev('message.complete', { text: 'again', persisted_turn: { user_row_id: 12, submission_id: key, row_ids: [12], complete: false } }))
    const mine = useChat.getState().rows.find(r => r.submission_id === key)!
    expect(mine.row_id).toBe(12)
    expect(rewindable(mine)).toBe(true)
    expect(bindReceipt([mine], { user_row_id: 13, submission_id: key })[0].row_id).toBe(12) // already bound: never moved
  })

  it('S5: rows made in this window carry their time, and the last reply says how long the turn took', async () => {
    const { useChat } = await idleChat()
    const before = Date.now() / 1000
    await useChat.getState().send('hello')
    expect(useChat.getState().rows.at(-1)!.timestamp).toBeGreaterThanOrEqual(before - 1)
    useChat.getState().onEvent(ev('message.start'))
    useChat.getState().onEvent(ev('message.delta', { text: 'one' }))
    useChat.getState().onEvent(ev('tool.start', { tool_id: 't', name: 'x' }))
    useChat.getState().onEvent(ev('tool.complete', { tool_id: 't' }))
    useChat.getState().onEvent(ev('message.delta', { text: 'two' }))
    useChat.getState().onEvent(ev('message.complete', { text: 'two' }))
    const made = useChat.getState().rows.slice(-3)
    expect(made.every(r => typeof r.timestamp === 'number')).toBe(true)
    expect(made.map(r => r.duration_s !== undefined)).toEqual([false, false, true]) // on the last reply only
    expect(made[2].duration_s).toBeGreaterThanOrEqual(1)
  })

  it('S5: the stamp is the time today and the date with it on any other day; a duration reads as Desktop\'s', () => {
    const now = new Date(2026, 10, 27, 15, 30).getTime()
    const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
    const today = new Date(2026, 10, 27, 9, 5)
    expect(formatStamp(today.getTime() / 1000, now)).toBe(clock.format(today))
    const older = new Date(2026, 10, 20, 9, 5)
    expect(formatStamp(older.getTime() / 1000, now)).not.toBe(clock.format(older))
    expect(formatStamp(older.getTime() / 1000, now)).toContain('20')
    expect(formatStamp(new Date(2025, 10, 20, 9, 5).getTime() / 1000, now)).toContain('2025')
    expect(formatStamp(undefined)).toBe('')
    expect(formatStamp(0)).toBe('')
    expect([0.4, 42, 59.6, 65, 600, 3725].map(formatDuration)).toEqual(['0s', '42s', '1:00', '1:05', '10:00', '62:05'])
  })
})

describe('rev 34: entries of one name in the @ list say where they are', () => {
  it('shows the folder a reference sits in, and nothing for a directive', async () => {
    const { atWhere } = await import('../src/renderer/chat/mentions')
    expect(atWhere({ text: '@folder:AppData/Local/copilot/docs/', display: 'docs/' })).toBe('AppData/Local/copilot')
    expect(atWhere({ text: '@file:`My Notes/plan one.md`', display: 'plan one.md' })).toBe('My Notes')
    expect(atWhere({ text: '@file:README.md', display: 'README.md' })).toBe('')
    expect(atWhere({ text: '@diff', display: '@diff' })).toBe('')
  })
})

describe('rev 34, lane S: the queue and steer', () => {
  // A running turn: a message sent into it is held. `message.start` makes the turn busy, the send attaches and learns the fences.
  async function running(extra: Record<string, (params: any) => unknown> = {}) {
    const answers = [{ status: 'started', admission_id: 'adm0' }]
    const made = await idleChat({ 'prompt.submit': () => answers.shift() ?? { status: 'queued', admission_id: 'adm1' }, ...extra })
    await made.useChat.getState().send('first') // writing attaches: the fences and the subscription
    made.useChat.getState().onEvent(ev('message.start'))
    await made.useChat.getState().send('later\n\n[workstation-ui: t]')
    return made
  }
  const listing = (key: string, controls: string[] = ['steer', 'replace']) => ev('session.info', { pending: [
    { admission_id: 'adm0', input_id: 'turn', status: 'started', text: 'running', controls: [] },
    { admission_id: 'adm1', input_id: key, status: 'queued', text: 'later\n\n[workstation-ui: t]', controls }
  ] })

  it('S6: a message sent into a running turn waits as a queue entry Hermes was told to hold, and nowhere else', async () => {
    const { useChat, of } = await running()
    const sent = of('prompt.submit')[1] // [0] is the message that began the turn
    expect(sent.queued).toBe(true) // never a live correction by surprise: steering is its own call
    const [entry] = useChat.getState().queue
    expect(entry).toMatchObject({ id: sent.submission_id, status: 'queued', admissionId: 'adm1', local: true, canSteer: false, canReplace: false })
    expect(useChat.getState().turn.steps).toEqual([]) // no line in the turn: it would become a bubble when the turn ends, before the message ran
    useChat.getState().onEvent(listing(entry.id))
    expect(useChat.getState().queue).toEqual([expect.objectContaining({ id: entry.id, canSteer: true, canReplace: true, text: 'later\n\n[workstation-ui: t]' })]) // the running turn is not in it
  })

  it('S6: a waiting message gets its place in the conversation when its turn starts, once, with the id it will be stored under', async () => {
    const { useChat } = await running()
    const [entry] = useChat.getState().queue
    useChat.getState().onEvent(ev('message.delta', { text: 'done' }))
    useChat.getState().onEvent(ev('message.complete', { text: 'done' }))
    expect(useChat.getState().rows.some(r => r.text?.startsWith('later'))).toBe(false) // it has not run: it is in the queue
    expect(useChat.getState().queue).toHaveLength(1)
    // Hermes then runs it as the next turn: the list no longer holds it and its bubble follows the reply before it
    const started = ev('session.info', { pending: [{ admission_id: 'adm1', input_id: entry.id, status: 'started', text: 'later' }] })
    useChat.getState().onEvent(started)
    expect(useChat.getState().queue).toEqual([])
    expect(useChat.getState().rows.slice(-2).map(r => [r.role, r.text, r.submission_id])).toEqual([['assistant', 'done', undefined], ['user', 'later\n\n[workstation-ui: t]', entry.id]])
    useChat.getState().onEvent(started)
    expect(useChat.getState().rows.filter(r => r.text?.startsWith('later'))).toHaveLength(1) // listed again: still one bubble
    useChat.getState().onEvent(ev('message.start'))
    useChat.getState().onEvent(ev('message.complete', { text: 'ok', persisted_turn: { user_row_id: 40, submission_id: entry.id, row_ids: [40], complete: false } }))
    expect(useChat.getState().rows.find(r => r.submission_id === entry.id)?.row_id).toBe(40)
  })

  it('S6: a message Hermes took at once, or that never arrived, does not wait in the queue', async () => {
    const started = await running({ 'prompt.submit': () => ({ status: 'started', admission_id: 'adm9' }) })
    expect(started.useChat.getState().queue).toEqual([])
    const failed = await idleChat({ 'prompt.submit': () => { throw refusal('queue_full') } })
    failed.useChat.getState().onEvent(ev('message.start'))
    await expect(failed.useChat.getState().send('x')).rejects.toBeTruthy()
    expect(failed.useChat.getState().queue).toEqual([])
    expect(failed.useChat.getState().turn.steps).toEqual([])
  })

  it('S6: the message that starts a turn is listed as queued for an instant and never becomes a queue entry or a second bubble', async () => {
    // Recorded from the live gateway: session.info(queued) -> message.start -> session.info(started), all for the message just sent.
    const { useChat, of } = await idleChat()
    await useChat.getState().send('hello')
    const key = of('prompt.submit')[0].submission_id
    const row = (status: string) => ev('session.info', { pending: [{ admission_id: 'adm0', input_id: key, status, text: 'hello', controls: [], steering: false }] })
    useChat.getState().onEvent(row('queued'))
    expect(useChat.getState().queue).toEqual([])
    useChat.getState().onEvent(ev('message.start'))
    useChat.getState().onEvent(row('started'))
    expect(useChat.getState().queue).toEqual([])
    expect(useChat.getState().rows.filter(r => r.role === 'user' && r.text?.startsWith('hello'))).toHaveLength(1)
  })

  it('S6: the settlement of a cancelled waiting message is not the end of the turn running ahead of it', async () => {
    const { useChat } = await running()
    useChat.getState().onEvent(ev('message.delta', { text: 'working' }))
    const before = useChat.getState()
    // Recorded from the live gateway after prompt.cancel: the list without the entry, then a completion of its own
    // that names the admission and an outcome and carries no status and no execution generation.
    useChat.getState().onEvent(ev('session.info', { pending: [{ admission_id: 'adm0', input_id: 'turn', status: 'started', text: 'first', controls: [] }] }))
    useChat.getState().onEvent({ type: 'message.complete', session_id: 'a', payload: { text: '', content: '', admission_id: 'adm1', outcome: 'cancelled', execution_epoch: 'e' } } as never)
    const after = useChat.getState()
    expect(after.turn.busy).toBe(true)
    expect(after.turn.steps).toEqual(before.turn.steps) // the turn's work is still the live turn, not flushed into rows
    expect(after.rows).toEqual(before.rows) // and the cancelled message left no bubble
    expect(after.queue).toEqual([])
    // The turn's own completion (it has a status) still ends it.
    useChat.getState().onEvent({ type: 'message.complete', session_id: 'a', payload: { text: 'working', admission_id: 'adm0', outcome: 'completed', status: 'complete', execution_generation: 3 } } as never)
    expect(useChat.getState().turn.busy).toBe(false)
  })

  it('S6: removing a queued message cancels its admission and takes its held row away', async () => {
    const { useChat, of } = await running()
    const [entry] = useChat.getState().queue
    await useChat.getState().removeQueued(entry.id)
    expect(of('prompt.cancel')).toEqual([{ session_id: 'a', admission_id: 'adm1' }])
    expect(useChat.getState().queue).toEqual([])
    expect(useChat.getState().turn.steps).toEqual([])
    await expect(useChat.getState().removeQueued('nope')).resolves.toBeUndefined() // gone already
  })

  it('S6: a message Hermes has not answered cannot be cancelled; a lost one is acknowledged under its own generation (revision 36)', async () => {
    const { useChat, of } = await running()
    useChat.setState({ queue: [{ id: 'k', text: 'x', status: 'sending', canSteer: false, canReplace: false, local: true }, { id: 'u', text: 'y', status: 'unknown', admissionId: 'adm7', canSteer: false, canReplace: false, local: false }] })
    await expect(useChat.getState().removeQueued('k')).rejects.toThrow(/not accepted/)
    // Without the generation Hermes listed it under, nothing is sent: the live generation would be the wrong one.
    await expect(useChat.getState().removeQueued('u')).rejects.toThrow(/which turn was lost/)
    expect(of('prompt.resolve_unknown')).toHaveLength(0)
    // Hermes's list carries it: the lost turn is acknowledged, never cancelled, and leaves the queue.
    useChat.getState().onEvent(ev('session.info', { pending: [{ admission_id: 'adm7', input_id: 'u', status: 'unknown', text: 'y', execution_generation: 2 }] }))
    expect(useChat.getState().queue.find(e => e.id === 'u')).toMatchObject({ status: 'unknown', generation: 2 })
    await useChat.getState().removeQueued('u')
    expect(of('prompt.resolve_unknown')).toEqual([{ session_id: 'a', admission_id: 'adm7', execution_generation: 2 }])
    expect(of('prompt.cancel')).toHaveLength(0)
    expect(useChat.getState().queue.some(e => e.id === 'u')).toBe(false)
  })

  it('S6: replacing sends the edit under a new submission id, takes the tag, and moves it to the back', async () => {
    const { useChat, of } = await running({ 'prompt.replace_queued': () => ({ admission_id: 'adm2', status: 'queued' }) })
    const [entry] = useChat.getState().queue
    useChat.getState().onEvent(listing(entry.id))
    await useChat.getState().replaceQueued(entry.id, 'changed')
    const call = of('prompt.replace_queued')[0]
    expect(call).toEqual({ session_id: 'a', admission_id: 'adm1', submission_id: expect.any(String), text: 'changed\n\n[workstation-ui: test]' })
    expect(call.submission_id).not.toBe(entry.id)
    expect(useChat.getState().queue).toEqual([expect.objectContaining({ id: call.submission_id, admissionId: 'adm2', text: 'changed\n\n[workstation-ui: test]', canSteer: false })])
    await expect(useChat.getState().replaceQueued(call.submission_id, '  ')).rejects.toThrow(/cannot be changed|empty/)
  })

  it('S6: where Hermes offers no one-step replace (controls empty, as on this install), an edit is a cancel and a new send at the back', async () => {
    const { useChat, of } = await running({ 'prompt.replace_queued': () => { throw new Error('must not be called') } })
    const [entry] = useChat.getState().queue
    useChat.getState().onEvent(listing(entry.id, []))
    await useChat.getState().replaceQueued(entry.id, 'changed')
    expect(of('prompt.cancel')).toEqual([{ session_id: 'a', admission_id: 'adm1' }])
    const resent = of('prompt.submit').at(-1)
    expect(resent).toMatchObject({ text: 'changed\n\n[workstation-ui: test]', queued: true })
    expect(resent.submission_id).not.toBe(entry.id)
    expect(useChat.getState().queue.map(e => e.id)).toEqual([resent.submission_id])
  })

  it('S6: where Hermes offers no one-step steer, a waiting message is steered with its text and leaves the queue only once the reply has it', async () => {
    const answers: any[] = [{ status: 'rejected', delivered: false }, { status: 'queued' }]
    const { useChat, of } = await running({ 'session.steer': () => answers.shift() })
    const [entry] = useChat.getState().queue
    useChat.getState().onEvent(listing(entry.id, []))
    await expect(useChat.getState().steerQueued(entry.id)).rejects.toThrow(/still waiting/)
    expect(of('prompt.cancel')).toHaveLength(0) // not delivered: the waiting copy stays
    expect(useChat.getState().queue).toHaveLength(1)
    await useChat.getState().steerQueued(entry.id)
    expect(of('session.steer').at(-1)).toMatchObject({ text: 'later' }) // without the prompt tag
    expect(of('prompt.cancel')).toEqual([{ session_id: 'a', admission_id: 'adm1' }])
    expect(useChat.getState().queue).toEqual([])
    expect(useChat.getState().turn.steps.at(-1)).toMatchObject({ kind: 'user', status: 'steered', text: 'later' })
  })

  it('S6: steering a queued message hands its admission to the running turn and shows it as steered', async () => {
    const { useChat, of } = await running({ 'prompt.steer_queued': () => ({ admission_id: 'adm1', status: 'started' }) })
    const [entry] = useChat.getState().queue
    useChat.getState().onEvent(listing(entry.id))
    await useChat.getState().steerQueued(entry.id)
    expect(of('prompt.steer_queued')).toEqual([{ session_id: 'a', admission_id: 'adm1' }])
    expect(useChat.getState().queue).toEqual([])
    expect(useChat.getState().turn.steps).toEqual([expect.objectContaining({ kind: 'user', status: 'steered' })])
    // its text is then part of the turn: it ends up in place, not after it
    useChat.getState().onEvent(ev('message.complete', { text: '' }))
    expect(useChat.getState().rows.at(-1)).toMatchObject({ role: 'user', text: 'later\n\n[workstation-ui: t]' })
  })

  it('S6: a refused steer says why and leaves the message queued', async () => {
    const { useChat } = await running({ 'prompt.steer_queued': () => { throw refusal('steer_unavailable') } })
    const [entry] = useChat.getState().queue
    useChat.getState().onEvent(listing(entry.id))
    await expect(useChat.getState().steerQueued(entry.id)).rejects.toThrow(/stays in the queue/)
    expect(useChat.getState().queue).toHaveLength(1)
    expect(useChat.getState().turn.steps).toHaveLength(0)
  })

  it('S6: steer pushes new text into the running turn with its generation, and says whether it was taken', async () => {
    const answers = [{ status: 'queued', text: 'x', execution_generation: 3 }, { status: 'rejected', delivered: false }, { status: 'rejected' }]
    const { useChat, of } = await running({ 'session.steer': () => answers.shift() })
    expect(await useChat.getState().steer('  use the other file ')).toBe('steered')
    expect(of('session.steer')[0]).toEqual({ session_id: 'a', text: 'use the other file', execution_generation: 3 })
    expect(useChat.getState().turn.steps.at(-1)).toMatchObject({ kind: 'user', text: 'use the other file', status: 'steered' })
    const stepsNow = useChat.getState().turn.steps.length
    expect(await useChat.getState().steer('b')).toBe('undelivered') // no agent saw it: safe to send as a message
    expect(await useChat.getState().steer('c')).toBe('rejected') // may have been delivered: never sent again
    expect(useChat.getState().turn.steps).toHaveLength(stepsNow)
    useChat.getState().onEvent(ev('message.complete', { text: '' }))
    await expect(useChat.getState().steer('d')).rejects.toThrow(/nothing to correct/)
  })

  it('S6: the snapshot of a session opened with waiting messages seeds the queue, and leaving clears it', async () => {
    const { useChat } = await idleChat({ 'session.resume': () => ({ ...snapshot, running: true, pending: [
      { admission_id: 'r0', input_id: 'x0', status: 'started', text: 'running' },
      { admission_id: 'r1', input_id: 'x1', status: 'queued', text: 'one', controls: ['steer', 'replace'] },
      { admission_id: 'r2', status: 'queued', text: 'two', controls: [] },
      { admission_id: 'r3', input_id: 'x3', status: 'started', steering: true, text: 'in transfer' }
    ] }) })
    await useChat.getState().send('hello') // writing attaches
    expect(useChat.getState().queue.map(e => [e.id, e.text, e.canSteer, e.local])).toEqual([['x1', 'one', true, false], ['r2', 'two', false, false]])
    await useChat.getState().open('b')
    expect(useChat.getState().queue).toEqual([])
  })

  it('S6: a message from elsewhere that starts running gets its bubble, once', () => {
    const queue = [{ id: 'x1', text: 'one', status: 'queued' as const, admissionId: 'r1', canSteer: true, canReplace: true, local: false }]
    const next = applyPending(queue, [{ admission_id: 'r1', input_id: 'x1', status: 'started', text: 'one' }])
    expect(next.queue).toEqual([])
    expect(next.started.map(e => e.text)).toEqual(['one'])
    expect(applyPending(queue, [{ admission_id: 'r1', input_id: 'x1', status: 'started', steering: true }]).started).toEqual([]) // a steer in transfer is not a new turn
    expect(applyPending(queue, undefined).queue).toBe(queue)
  })

  it('S6: steps made by stepsToRows keep the id and time a queued message was sent under', () => {
    const rows = stepsToRows([{ kind: 'user', text: 'later', status: 'queued', key: 'k1', at: 1700000000 }], [])
    expect(rows).toEqual([{ role: 'user', text: 'later', submission_id: 'k1', timestamp: 1700000000 }])
  })
})

describe('rev 34, lane S: compress', () => {
  const applied = { revision: 8, execution_generation: 9, operation: 'compress', target_session_id: 'a', previous_target_session_id: 'a', message_count: 8, summary: { headline: 'Compressed: 20 → 8 messages', token_line: 'Approx request size: ~9,000 → ~3,000 tokens', note: null, noop: false } }

  it('C1: compresses through session.mutate, then reads the conversation again and keeps the new fences', async () => {
    let resumes = 0
    const attached = { info: { usage: { context_used: 3000, context_max: 100000 } } }
    const { useChat, of, calls } = await idleChat({
      'session.mutate': () => applied,
      'session.resume': () => (resumes++ === 0 ? { ...snapshot, ...attached } : { ...snapshot, revision: 8, execution_generation: 9, ...attached })
    })
    await useChat.getState().send('warm up the attach')
    useChat.getState().onEvent(ev('message.complete', { text: 'ok' }))
    const reads = of('session.transcript').length
    const result = await useChat.getState().compress('keep the api notes')
    expect(of('session.mutate')).toEqual([expect.objectContaining({ session_id: 'a', operation: 'compress', payload: { focus: 'keep the api notes' }, expected_generation: 3, expected_revision: 5 })])
    expect(result).toEqual({ headline: 'Compressed: 20 → 8 messages', detail: 'Approx request size: ~9,000 → ~3,000 tokens', noop: false, aborted: false })
    expect(of('session.resume')).toHaveLength(2) // attached again: the snapshot's figures and fences
    expect(of('session.transcript').length).toBe(reads + 1)
    expect(calls.map(([m]) => m).slice(-3)).toEqual(['session.mutate', 'session.resume', 'session.transcript'])
    expect(useChat.getState().generation).toBe(9) // a stop or a steer after it must carry the new generation
    expect(useChat.getState().turn.usage?.context_used).toBe(3000)
    expect(useChat.getState().sessionId).toBe('a')
  })

  it('C1: nothing to compress changes nothing on screen and reads nothing again', async () => {
    const { useChat, of } = await idleChat({ 'session.mutate': () => ({ session_id: 'a', operation: 'compress', status: 'noop', summary: { noop: true, headline: 'No changes from compression: 4 messages', token_line: 'Approx request size: ~900 tokens (unchanged)' } }) })
    const result = await useChat.getState().compress()
    expect(of('session.mutate')[0].payload).toEqual({})
    expect(result).toMatchObject({ noop: true, headline: 'No changes from compression: 4 messages' })
    expect(of('session.transcript')).toHaveLength(1)
    expect(of('session.resume')).toHaveLength(1) // only the attach that writing needs
    expect(useChat.getState().revision).toBe(5)
  })

  it('C1: refuses a running turn or a waiting message before asking Hermes, and says what Hermes refuses', async () => {
    const { useChat, of } = await idleChat()
    useChat.getState().onEvent(ev('message.start'))
    await expect(useChat.getState().compress()).rejects.toThrow(/still running/)
    useChat.getState().onEvent(ev('message.complete', { text: '' }))
    useChat.setState({ queue: [{ id: 'q', text: 'x', status: 'queued', admissionId: 'm', canSteer: false, canReplace: false, local: false }] })
    await expect(useChat.getState().compress()).rejects.toThrow(/waiting/)
    expect(of('session.mutate')).toHaveLength(0)
    const refused = await idleChat({ 'session.mutate': () => { throw refusal('session_busy') } })
    await expect(refused.useChat.getState().compress()).rejects.toThrow(/still running/)
  })

  it('C1: a compression gets the long timeout the shared client lacks', () => {
    expect(read('src/main/gateway.ts')).toMatch(/method === 'session\.mutate' && base\.operation === 'compress'\)\s*return 660_000/)
  })
})

describe('rev 34, lane S: @ references', () => {
  it('M1: complete.path is asked for the word with the @, in the open session, with strings only', async () => {
    const { useChat, of } = await idleChat({ 'complete.path': () => ({ items: [
      { text: '@file:src/main.ts', display: 'main.ts', meta: '' }, { text: '@folder:src/', display: 'src/', meta: 'dir' }, { text: '@diff', display: '@diff', meta: 'git diff' }, { display: 'no text' }
    ] }) })
    const items = await useChat.getState().completeAt('ma')
    expect(of('complete.path')).toEqual([{ session_id: 'a', word: '@ma' }]) // Hermes refuses any other key or a non-string
    expect(items).toEqual([
      { text: '@file:src/main.ts', display: 'main.ts', kind: 'file', meta: '' }, { text: '@folder:src/', display: 'src/', kind: 'folder', meta: 'dir' }, { text: '@diff', display: '@diff', kind: 'other', meta: 'git diff' }
    ])
    expect(of('session.resume')).toHaveLength(1) // Hermes lists folders for a session it holds
  })

  it('M1: an unanswerable list is empty, never an error', async () => {
    const { useChat } = await idleChat({ 'complete.path': () => { throw refusal('not_found') } })
    expect(await useChat.getState().completeAt('x')).toEqual([])
    const none = await chatWith({})
    expect(await none.useChat.getState().completeAt('x')).toEqual([]) // no conversation yet, and none is made for it
    expect(none.calls).toEqual([])
    expect(atItems(undefined)).toEqual([])
  })

  it('M1: the @ being typed is found at the caret, and a chosen reference replaces it', () => {
    expect(atToken('look at @src/ma', 15)).toEqual({ query: 'src/ma', start: 8 })
    expect(atToken('mail me@work', 12)).toBeNull() // an @ inside a word is not a reference
    expect(atToken('@', 1)).toEqual({ query: '', start: 0 })
    expect(atToken('look at @src and more', 12)).toEqual({ query: 'src', start: 8 })
    const file = insertReference('look at @src/ma and more', 15, '@file:src/main.ts')
    expect(file).toEqual({ draft: 'look at @file:src/main.ts and more', caret: 25, done: true }) // the space after is already there
    expect(insertReference('see @mai', 8, '@file:src/main.ts')).toEqual({ draft: 'see @file:src/main.ts ', caret: 22, done: true })
  })

  it('M1: a folder or a bare kind stays open for more typing, and a value with a space is quoted as Hermes reads it', () => {
    expect(insertReference('@sr', 3, '@folder:src/')).toEqual({ draft: '@folder:src/', caret: 12, done: false })
    expect(insertReference('@', 1, '@file:')).toEqual({ draft: '@file:', caret: 6, done: false })
    expect(insertReference('@my', 3, '@file:my docs/a.txt').draft).toBe('@file:`my docs/a.txt` ')
    expect(insertReference('@x', 2, '@file:a `b` c.txt').draft).toBe('@file:"a `b` c.txt" ')
    expect(insertReference('@d', 2, '@diff')).toEqual({ draft: '@diff ', caret: 6, done: true })
    expect(insertReference('hello', 5, '@file:a.txt').draft).toBe('hello @file:a.txt ') // no @ typed: put at the caret
  })
})

describe('rev 34, lane S: contract', () => {
  it('K1: every method the new actions call is listed, and nothing else was added', () => {
    for (const method of ['complete.path', 'session.steer', 'prompt.cancel', 'prompt.steer_queued', 'prompt.replace_queued', 'session.mutate']) expect(USED_METHODS).toContain(method)
    expect(USED_METHODS).not.toContain('session.rewind') // Hermes has no such method: a rewind is a session.mutate operation
    expect(USED_METHODS).not.toContain('session.compress')
  })
})
