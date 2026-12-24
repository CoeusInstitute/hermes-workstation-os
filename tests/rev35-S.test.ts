import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { leaveQuietWindow } from './quietWindow'
import { bindReply, branchable } from '../src/renderer/chat/history'
import { isGoalStep } from '../src/renderer/chat/transcriptLogic'
import { countdown, every, followUp, hasStanding, parseStanding, standingRows } from '../src/renderer/chat/standing'
import { USED_EVENTS, USED_METHODS } from '../src/shared/used-contract'
import { resetWatch } from '../src/renderer/sessions/watch'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')
const ev = (type: string, payload: Record<string, unknown> = {}, session_id = 'a') => ({ type, session_id, payload }) as any
// Hermes's refusals reach the window as JSON inside the message (main's `gw:request`), then `parseGatewayError` reads them back.
const refusal = (reason: string, detail?: string) => new Error(JSON.stringify({ gw: { message: reason, code: 4001, data: { reason, ...(detail ? { detail } : {}) } } }))

// What `session.control.read` answers (tui_gateway/methods_session_control.py `_snapshot_control`).
const goal = (over: Record<string, unknown> = {}) => ({ title: 'ship the thing', status: 'active', turns_used: 3, max_turns: 20, contract: {}, subgoals: [], gates: [], ...over })
const loop = (over: Record<string, unknown> = {}) => ({ prompt: 'check the build', status: 'active', mode: 'interval', interval_seconds: 300, current_delay: 300, times: 0, until: '', max_ticks: 50, ticks_fired: 2, created_at: 1, last_fired_at: 2, next_due_at: 10_300, awaiting_response: false, deferred_by_goal: false, ...over })
const beat = (over: Record<string, unknown> = {}) => ({ prompt: 'look at the inbox', status: 'active', interval_seconds: 600, created_at: 1000, last_fired_at: 2000, fire_count: 4, ...over })
const control = (parts: { goal?: unknown; loop?: unknown; heartbeat?: unknown } = {}, revision = 'r') => ({ goal: null, loop: null, heartbeat: null, revision, updated_at: 1, ...parts })

async function chatWith(script: Record<string, (params: any) => unknown>) {
  vi.resetModules()
  const calls: Array<[string, any]> = []
  vi.stubGlobal('window', {
    gw: { request: async (method: string, params: any) => { calls.push([method, params]); const answer = script[method]; return answer ? answer(params) : {} } },
    shell: { sessionCost: async () => 0, sessionFigures: async () => ({}) }
  })
  const { useChat, setWorkstationTagBuilder } = await import('../src/renderer/chat/useChat')
  const { useSessions } = await import('../src/renderer/sessions/useSessions')
  setWorkstationTagBuilder(() => '\n\n[workstation-ui: test]')
  const of = (method: string) => calls.filter(([m]) => m === method).map(([, p]) => p)
  return { useChat, useSessions, calls, of }
}
const snapshot = { subscription_id: 'sub1', execution_generation: 3, revision: 5, running: false, pending: [] }
const stored = [
  { role: 'user', text: 'one', row_id: 3 }, { role: 'assistant', text: 'a', row_id: 4 },
  { role: 'user', text: 'two', row_id: 5 }, { role: 'assistant', text: 'b', row_id: 6 }
]
const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const opened = async (extra: Record<string, (params: any) => unknown> = {}) => {
  const made = await chatWith({
    'session.transcript': () => ({ rows: stored }), 'session.resume': () => snapshot, 'prompt.submit': () => ({ status: 'started', admission_id: 'adm0' }),
    'session.control.read': () => ({ control: control({ goal: goal() }) }), 'session.mutate': () => ({ revision: 6, execution_generation: 4, branched_session_id: 'child', copied_messages: 3 }),
    'session.list': () => ({ sessions: [] }), ...extra
  })
  await made.useChat.getState().open('a')
  await flush()
  return made
}

afterEach(() => { vi.unstubAllGlobals(); leaveQuietWindow(); resetWatch() })

describe('rev 35, lane S: standing work (goal, loop, heartbeat)', () => {
  it('reads only what has the text it is shown by, and ignores a snapshot that is not one', () => {
    expect(parseStanding(null)).toBeNull()
    expect(parseStanding({ goal: null })).toBeNull() // an event of another shape never clears the strip
    expect(parseStanding(control())).toEqual({ goal: null, loop: null, heartbeat: null })
    expect(hasStanding(parseStanding(control()))).toBe(false)
    expect(parseStanding(control({ goal: { status: 'active' } }))?.goal).toBeNull() // no title: nothing to show it by
    const all = parseStanding(control({ goal: goal({ subgoals: ['a', 3, 'b'], wait_barrier: { type: 'pid', target: 4, reason: 'build' } }), loop: loop(), heartbeat: beat() }))!
    expect(all.goal).toMatchObject({ title: 'ship the thing', subgoals: ['a', 'b'], waiting: true, wait_reason: 'build' })
    expect(all.loop?.prompt).toBe('check the build')
    expect(hasStanding(all)).toBe(true)
  })

  it('a goal says its state in words and its turns, and asks for User only when it failed or ran out of turns', () => {
    const row = (g: object) => standingRows(parseStanding(control({ goal: g })), 0)[0]
    expect(row(goal())).toMatchObject({ kind: 'goal', text: 'ship the thing', meta: 'Active · turn 3/20', alert: false })
    expect(row(goal({ status: 'paused', paused_reason: 'you paused it' }))).toMatchObject({ meta: 'Paused · turn 3/20', alert: false })
    expect(row(goal({ status: 'paused', turns_used: 20, paused_reason: 'turn budget exhausted (20/20)' }))).toMatchObject({ meta: 'Paused · turn 20/20', alert: true })
    expect(row(goal({ status: 'paused', last_verdict: 'blocked', last_reason: 'cannot reach the API' }))).toMatchObject({ meta: 'Blocked · turn 3/20', alert: true })
    expect(row(goal({ status: 'active', wait_barrier: { type: 'until', until_at: 9, reason: 'ci' } })).meta).toBe('Waiting · turn 3/20')
    expect(row(goal({ status: 'done', turns_used: 1 }))).toMatchObject({ meta: 'Done · 1 turn', alert: false })
    expect(row(goal({ max_turns: 0, turns_used: 0 })).meta).toBe('Active')
    expect(row(goal({ subgoals: ['tests pass', 'docs written'] })).detail).toMatch(/2 criteria:\n1\. tests pass\n2\. docs written/)
  })

  it('the controls are the ones Desktop has for each state, and only the ones that end the work take two clicks', () => {
    const actions = (parts: object) => standingRows(parseStanding(control(parts)), 0)[0].controls.map(c => `${c.action}${c.confirm ? '!' : ''}`)
    expect(actions({ goal: goal() })).toEqual(['goal.pause', 'goal.clear!'])
    expect(actions({ goal: goal({ status: 'paused' }) })).toEqual(['goal.resume', 'goal.clear!'])
    expect(actions({ goal: goal({ wait_barrier: { type: 'pid', target: 1, reason: '' } }) })).toEqual(['goal.unwait', 'goal.pause', 'goal.clear!'])
    expect(actions({ goal: goal({ status: 'done' }) })).toEqual(['goal.clear']) // a finished goal is dismissed in one click
    expect(actions({ loop: loop() })).toEqual(['loop.pause', 'loop.stop!'])
    expect(actions({ loop: loop({ status: 'paused' }) })).toEqual(['loop.resume', 'loop.stop!'])
    expect(actions({ loop: loop({ status: 'done' }) })).toEqual(['loop.stop']) // a finished loop is only taken off the list
    expect(actions({ heartbeat: beat() })).toEqual(['heartbeat.pause', 'heartbeat.clear!'])
    expect(actions({ heartbeat: beat({ status: 'paused' }) })).toEqual(['heartbeat.resume', 'heartbeat.clear!'])
  })

  it('a loop shows its prompt, its interval and when it next runs; a heartbeat the same', () => {
    const rows = standingRows(parseStanding(control({ goal: goal(), loop: loop({ next_due_at: 10_300 }), heartbeat: beat() })), 10_000_000)
    expect(rows.map(r => r.kind)).toEqual(['goal', 'loop', 'heartbeat'])
    expect(rows[1]).toMatchObject({ text: 'check the build', meta: 'Active · every 5m · 2 runs · next 00:05:00', ticking: true })
    expect(standingRows(parseStanding(control({ loop: loop({ next_due_at: 5 }) })), 10_000_000)[0]).toMatchObject({ meta: 'Active · every 5m · 2 runs · due, waiting for idle', ticking: false })
    expect(standingRows(parseStanding(control({ loop: loop({ mode: 'self_paced', times: 5, ticks_fired: 2 }) })), 0)[0].meta).toMatch(/^Active · self-paced · run 2\/5/)
    expect(standingRows(parseStanding(control({ loop: loop({ deferred_by_goal: true }) })), 0)[0].meta).toBe('Deferred by goal · every 5m · 2 runs')
    expect(standingRows(parseStanding(control({ loop: loop({ status: 'paused', ticks_fired: 50, paused_reason: 'tick budget exhausted (50/50)' }) })), 0)[0]).toMatchObject({ meta: 'Paused · every 5m · 50 runs', alert: true })
    expect(standingRows(parseStanding(control({ heartbeat: beat() })), 2_100_000)[0].meta).toBe('Active · every 10m · next 00:08:20')
    expect(standingRows(parseStanding(control({ heartbeat: beat({ status: 'paused' }) })), 0)[0]).toMatchObject({ meta: 'Paused · every 10m', ticking: false })
    expect([every(7200), every(120), every(90)]).toEqual(['every 2h', 'every 2m', 'every 90s'])
    expect(countdown(100, 99_000_000)).toBe('00:00:00')
    expect(countdown(1e12, 0)).toMatch(/^\d+d \d\d:\d\d:\d\d$/)
  })

  it('a send answer of a control is the text to carry on with, and nothing else is', () => {
    expect(followUp({ type: 'send', message: 'Continue toward the goal', display: '/goal resume' })).toBe('Continue toward the goal')
    expect(followUp({ type: 'exec', output: 'paused' })).toBe('')
    expect(followUp({ type: 'send', message: null })).toBe('')
    expect(followUp(undefined)).toBe('')
  })

  it('opening a conversation reads its standing work without attaching to it', async () => {
    const { useChat, of } = await opened()
    expect(of('session.control.read')).toEqual([{ session_id: 'a' }])
    expect(of('session.resume')).toHaveLength(0)
    expect(useChat.getState().standing?.goal?.title).toBe('ship the thing')
  })

  it('Hermes not holding the conversation live is no error and shows nothing; another conversation starts clean', async () => {
    const { useChat } = await opened({ 'session.control.read': () => { throw refusal('not_found') } })
    expect(useChat.getState().standing).toBeNull()
    expect(useChat.getState().error).toBeNull()
    const second = await opened()
    await second.useChat.getState().open('b')
    await flush()
    expect(second.useChat.getState().standing?.goal?.title).toBe('ship the thing') // read again for b
    second.useChat.getState().open(null)
    expect(second.useChat.getState().standing).toBeNull()
  })

  it('attaching reads it again, because the snapshot says nothing of goals', async () => {
    const { useChat, of } = await opened()
    await useChat.getState().send('hello')
    await flush()
    expect(of('session.resume')).toHaveLength(1)
    expect(of('session.control.read')).toHaveLength(2)
  })

  it('session.control.update keeps it current, an unreadable one changes nothing, and another conversation\'s is ignored', async () => {
    const { useChat } = await opened()
    useChat.getState().onEvent(ev('session.control.update', { control: control({ goal: goal({ status: 'paused', turns_used: 4 }), loop: loop() }) }))
    expect(useChat.getState().standing?.goal).toMatchObject({ status: 'paused', turns_used: 4 })
    expect(useChat.getState().standing?.loop?.prompt).toBe('check the build')
    useChat.getState().onEvent(ev('session.control.update', { nonsense: true }))
    expect(useChat.getState().standing?.goal?.status).toBe('paused')
    useChat.getState().onEvent(ev('session.control.update', { control: control({ goal: goal({ title: 'other' }) }) }, 'b'))
    expect(useChat.getState().standing?.goal?.title).toBe('ship the thing')
    useChat.getState().onEvent(ev('session.control.update', { control: control() })) // cleared elsewhere
    expect(hasStanding(useChat.getState().standing)).toBe(false)
  })

  it('a read that began before an event never lands over it', async () => {
    let answer!: (value: unknown) => void
    const { useChat } = await opened({ 'session.control.read': () => new Promise(resolve => { answer = resolve }) })
    useChat.getState().onEvent(ev('session.control.update', { control: control({ goal: goal({ title: 'newer' }) }) }))
    answer({ control: control({ goal: goal({ title: 'older' }) }) })
    await flush()
    expect(useChat.getState().standing?.goal?.title).toBe('newer')
  })

  it('a control is session.control with the action and no fences, and the answer replaces the state', async () => {
    const { useChat, of } = await opened({ 'session.control': () => ({ control: control({ goal: goal({ status: 'paused' }) }), dispatch: { type: 'exec', output: 'paused', notice: null, message: null, display: null } }) })
    expect(await useChat.getState().control('goal.pause')).toBe('')
    expect(of('session.control')).toEqual([{ session_id: 'a', action: 'goal.pause', args: {} }])
    expect(useChat.getState().standing?.goal?.status).toBe('paused')
    expect(useChat.getState().standingBusy).toBeNull()
  })

  it('resuming a goal sends its next step as a hidden turn, with no bubble and without spending the field\'s attachments', async () => {
    const { useChat, of } = await opened({ 'session.control': () => ({ control: control({ goal: goal() }), dispatch: { type: 'send', message: 'Keep going toward: ship the thing', display: '/goal resume', notice: 'resumed', output: null } }) })
    useChat.setState({ attachments: [{ name: 'x.txt', size: 1, image: false, refText: '@file:x.txt' }] })
    const rowsBefore = useChat.getState().rows.length
    expect(await useChat.getState().control('goal.resume')).toBe('')
    const sent = of('prompt.submit')
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ session_id: 'a', text: 'Keep going toward: ship the thing', submission_id: expect.any(String) })
    expect(sent[0].queued).toBeUndefined()
    expect(sent[0].attachments).toBeUndefined()
    expect(useChat.getState().rows).toHaveLength(rowsBefore)
    expect(useChat.getState().attachments).toHaveLength(1)
  })

  it('resuming a goal while a reply runs sends nothing and says so', async () => {
    const { useChat, of } = await opened({ 'session.control': () => ({ control: control({ goal: goal() }), dispatch: { type: 'send', message: 'Keep going', display: '/goal resume', notice: null, output: null } }) })
    await useChat.getState().send('hello')
    useChat.getState().onEvent(ev('message.start'))
    const before = of('prompt.submit').length
    expect(await useChat.getState().control('goal.resume')).toMatch(/reply is running/)
    expect(of('prompt.submit')).toHaveLength(before)
    expect(useChat.getState().standing?.goal?.status).toBe('active') // the state still follows the answer
  })

  it('a refusal says what Hermes says; a conversation Hermes no longer holds says to send a message; the buttons wait meanwhile', async () => {
    const detail = await opened({ 'session.control': () => { throw refusal('goal_not_active', 'No goal is set for this session.') } })
    await expect(detail.useChat.getState().control('goal.clear')).rejects.toThrow('No goal is set for this session.')
    expect(detail.useChat.getState().standingBusy).toBeNull()
    const gone = await opened({ 'session.control': () => { throw refusal('not_found') } })
    await expect(gone.useChat.getState().control('loop.stop')).rejects.toThrow(/no longer holds this conversation/)
    let finish!: (value: unknown) => void
    const slow = await opened({ 'session.control': () => new Promise(resolve => { finish = resolve }) })
    const first = slow.useChat.getState().control('goal.pause')
    expect(slow.useChat.getState().standingBusy).toBe('goal.pause')
    expect(await slow.useChat.getState().control('goal.clear')).toBe('') // a second click while one runs is dropped
    expect(slow.of('session.control')).toHaveLength(1)
    finish({ control: control(), dispatch: { type: 'exec' } })
    await first
  })

  it('the window may call exactly the control methods and read the update event', () => {
    for (const method of ['session.control.read', 'session.control']) expect(USED_METHODS as readonly string[]).toContain(method)
    expect(USED_EVENTS as readonly string[]).toContain('session.control.update')
  })
})

describe('rev 35, lane S: Branch from a message', () => {
  it('only a user or reply message with its stored id can be branched from', () => {
    expect(branchable(stored[0] as any)).toBe(true)
    expect(branchable(stored[1] as any)).toBe(true)
    expect(branchable({ role: 'assistant', text: 'live reply' })).toBe(false)
    expect(branchable({ role: 'tool', text: 'x', row_id: 9 })).toBe(false)
    expect(branchable({ role: 'user', text: 'marker', row_id: 9, display_kind: 'hidden' })).toBe(false)
    expect(branchable({ role: 'assistant', text: '  ', row_id: 9 })).toBe(false)
  })

  it('the turn\'s receipt gives its last reply the stored id, and nothing else', () => {
    const rows = [{ role: 'assistant', text: 'thinking aloud' }, { role: 'tool', name: 'x' }, { role: 'assistant', text: 'the answer' }] as any[]
    expect(bindReply(rows, { final_assistant_row_id: 12 }).map(r => r.row_id)).toEqual([undefined, undefined, 12])
    expect(bindReply(rows, { final_assistant_row_id: null })).toBe(rows)
    expect(bindReply(rows, { final_assistant_row_id: -1 })).toBe(rows)
    expect(bindReply(rows, undefined)).toBe(rows)
    expect(bindReply([{ role: 'assistant', text: 'x', row_id: 3 }] as any, { final_assistant_row_id: 12 })[0].row_id).toBe(3)
  })

  it('a turn that ends in this window leaves its reply branchable', async () => {
    const { useChat } = await opened()
    await useChat.getState().send('three')
    useChat.getState().onEvent(ev('message.start'))
    useChat.getState().onEvent(ev('message.delta', { text: 'answer' }))
    useChat.getState().onEvent(ev('message.complete', { text: 'answer', persisted_turn: { row_ids: [7, 8], complete: true, user_row_id: 7, final_assistant_row_id: 8, submission_id: useChat.getState().rows.at(-1)?.submission_id } }))
    expect(useChat.getState().rows.slice(-2).map(r => [r.role, r.row_id])).toEqual([['user', 7], ['assistant', 8]])
  })

  it('branching from a message is session.mutate branch through its row, then the list is read and the new conversation selected', async () => {
    const { useChat, useSessions, of } = await opened()
    const before = useChat.getState().rows
    const child = await useChat.getState().branch(before[1])
    expect(child).toEqual({ child: 'child', text: '' }) // a reply: the copy ends with it, nothing goes to the message field
    expect(of('session.mutate')).toEqual([expect.objectContaining({ session_id: 'a', operation: 'branch', payload: { through_message_id: 4 }, expected_revision: 5, expected_generation: 3, request_id: expect.any(String) })])
    expect(of('session.list')).toHaveLength(2) // the list is read again (live and stored)
    expect(useSessions.getState().selected).toBe('child')
    expect(useChat.getState().rows).toBe(before) // the original is untouched
    expect(of('session.mutate').filter(p => p.operation !== 'branch')).toHaveLength(0)
  })

  it('a message the user wrote is where the copy turns off: it holds what came before, and the message goes to the message field', async () => {
    const { useChat, useSessions, of } = await opened()
    // Seen live: a copy through the message itself ended on a message nobody answered.
    expect(await useChat.getState().branch(useChat.getState().rows[2])).toEqual({ child: 'child', text: 'two' })
    expect(of('session.mutate')[0].payload).toEqual({ through_message_id: 4 })
    // The first message has nothing before it: a new conversation, and nothing is asked of Hermes.
    expect(await useChat.getState().branch(useChat.getState().rows[0])).toEqual({ child: '', text: 'one' })
    expect(of('session.mutate')).toHaveLength(1)
    expect(useSessions.getState().selected).toBeNull()
  })

  it("Hermes's own prompt for a goal's next step is not drawn as a message of the user's", () => {
    expect(isGoalStep('[Continuing toward your standing goal]\nGoal: x\n\nTake the next step.')).toBe(true)
    expect(isGoalStep('Continuing toward your standing goal')).toBe(false)
    expect(isGoalStep(undefined)).toBe(false)
    expect(read('src/renderer/chat/Transcript.tsx')).toContain("if (row.role === 'user' && isGoalStep(row.text)) return (")
  })

  it('is refused while a reply runs or a message waits, and for a message with no stored id, before anything is asked of Hermes', async () => {
    const { useChat, of } = await opened()
    await expect(useChat.getState().branch({ role: 'assistant', text: 'live' })).rejects.toThrow(/no saved copy/)
    useChat.getState().onEvent(ev('message.start'))
    await expect(useChat.getState().branch(useChat.getState().rows[1])).rejects.toThrow(/still running/)
    useChat.getState().onEvent(ev('message.complete', { text: '' }))
    useChat.setState({ queue: [{ id: 'q', text: 'x', status: 'queued', admissionId: 'm', canSteer: false, canReplace: false, local: false }] })
    await expect(useChat.getState().branch(useChat.getState().rows[1])).rejects.toThrow(/waiting/)
    expect(of('session.mutate')).toHaveLength(0)
  })

  it('Hermes\'s refusal is shown in words, and the conversation stays where it was', async () => {
    const { useChat, useSessions } = await opened({ 'session.mutate': () => { throw refusal('session_busy') } })
    await expect(useChat.getState().branch(useChat.getState().rows[1])).rejects.toThrow(/still running/)
    expect(useSessions.getState().selected).toBeNull()
    const odd = await opened({ 'session.mutate': () => ({ revision: 6 }) })
    await expect(odd.useChat.getState().branch(odd.useChat.getState().rows[1])).rejects.toThrow(/did not say where/)
  })
})

describe('rev 35, lane S: the wiring', () => {
  const transcript = read('src/renderer/chat/Transcript.tsx')
  const strip = read('src/renderer/chat/StandingWork.tsx')
  it('Branch from here is on a message of User\'s next to Edit, Retry and Rewind, and on a reply\'s action line, disabled with the reason while busy', () => {
    expect(transcript).toMatch(/Rewind to here[\s\S]*?<BranchButton row=\{row\} dead=\{dead\} block=\{block\} run=\{run\} \/>[\s\S]*?Copy this message/)
    expect(transcript).toMatch(/<BranchButton row=\{row\} dead=\{Boolean\(block\) \|\| working\} block=\{block\} run=\{run\} fade \/>[\s\S]*?<SpeakButton text=\{row\.text\} \/><CopyButton/)
    expect(transcript).toMatch(/aria-label="Branch from here"\s+title=\{block \|\| \(row\.role === 'user' \? 'Open a new conversation from everything before this message/)
    expect(transcript).toContain("window.dispatchEvent(new CustomEvent('hw:compose', { detail: out.text }))")
    expect(transcript.match(/branchable\(row\)/g)).toHaveLength(4) // each has its button and its row in the right-click menu
    expect(transcript).toMatch(/error \? <p role="alert" className="text-xs text-rk">\{error\}<\/p>/) // the failure sits under the reply, as under a message of the user's
  })

  it('the strip is mounted above the message field, in the queue strip\'s classes, and ends work only on a second click', () => {
    expect(read('src/renderer/App.tsx')).toMatch(/<StandingWork \/><\/ErrorBoundary>\s*<ErrorBoundary name="Message field" resetKey=\{selected\}><Composer \/><\/ErrorBoundary>/) // audit 36: the Composer has a boundary of its own
    const queue = read('src/renderer/chat/Composer.tsx')
    for (const cls of ['rounded-md bg-sf2 p-1', 'row w-full cursor-pointer text-xs', 'icon-btn !h-6 !w-6 shrink-0', 'px-2 pb-1 text-xs']) {
      expect(queue).toContain(cls)
      expect(strip).toContain(cls)
    }
    expect(strip).toMatch(/!control\.confirm \|\| two\.confirm\(control\.action\)/)
    expect(strip).toContain('hermes-workstation:v1:standing-folded')
    expect(strip).toMatch(/KIND_ICON = \{ goal: Target, loop: Repeat, heartbeat: HeartPulse \}/)
    expect(strip).toMatch(/row\.alert \? 'text-rk' : 'text-tx3'/)
    expect(strip).not.toMatch(/#[0-9a-f]{3,6}|rgb\(/i)
  })
})
