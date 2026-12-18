import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { leaveQuietWindow } from './quietWindow'
import { criterionAdd, criterionClear, criterionRemove, goalDetails, parseStanding, standingRows } from '../src/renderer/chat/standing'
import { USED_METHODS } from '../src/shared/used-contract'
import { resetWatch } from '../src/renderer/sessions/watch'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')
const refusal = (reason: string, detail?: string) => new Error(JSON.stringify({ gw: { message: reason, code: 4001, data: { reason, ...(detail ? { detail } : {}) } } }))

// What `session.control.read` answers for a goal (tui_gateway/methods_session_control.py `_safe_goal_snapshot`).
const goal = (over: Record<string, unknown> = {}) => ({ title: 'ship the thing', status: 'active', turns_used: 3, max_turns: 20, contract: {}, subgoals: [], gates: [], ...over })
const control = (parts: { goal?: unknown } = {}) => ({ goal: null, loop: null, heartbeat: null, revision: 'r', updated_at: 1, ...parts })
const details = (g: Record<string, unknown>) => parseStanding(control({ goal: g }))!.goal && goalDetails(parseStanding(control({ goal: g }))!.goal!)
const row = (g: Record<string, unknown>) => standingRows(parseStanding(control({ goal: g })), 0)[0]

async function opened(script: Record<string, (params: any) => unknown> = {}) {
  vi.resetModules()
  const calls: Array<[string, any]> = []
  const table: Record<string, (params: any) => unknown> = {
    'session.transcript': () => ({ rows: [] }), 'session.resume': () => ({ subscription_id: 's', execution_generation: 3, revision: 5, running: false, pending: [] }),
    'session.control.read': () => ({ control: control({ goal: goal() }) }), 'session.list': () => ({ sessions: [] }), ...script
  }
  vi.stubGlobal('window', {
    gw: { request: async (method: string, params: any) => { calls.push([method, params]); const answer = table[method]; return answer ? answer(params) : {} } },
    shell: { sessionCost: async () => 0, sessionFigures: async () => ({}) }
  })
  const { useChat } = await import('../src/renderer/chat/useChat')
  await useChat.getState().open('a')
  await new Promise(resolve => setTimeout(resolve, 0))
  return { useChat, sent: () => calls.filter(([m]) => m === 'session.control').map(([, p]) => p) }
}
afterEach(() => { vi.unstubAllGlobals(); leaveQuietWindow(); resetWatch() })

describe('rev 36, lane G: what the read says of a goal', () => {
  it('parses the contract, the gates and the wait, and an odd field never breaks the row', () => {
    const g = parseStanding(control({
      goal: goal({
        contract: { outcome: ' tests pass ', verification: '', constraints: 'no new deps', extra: 'x', stop_when: 7 },
        gates: [{ command: 'npm test', timeout_seconds: 600, max_retries: 3, attempts: 1, last_exit_code: 1 }, { command: '' }, 'junk', { command: 'tsc' }],
        wait_barrier: { type: 'pid', target: 4242, reason: 'build' }
      })
    }))!.goal!
    expect(g.contract).toEqual({ outcome: 'tests pass', constraints: 'no new deps' })
    expect(g.gates).toEqual([
      { command: 'npm test', timeout_seconds: 600, max_retries: 3, attempts: 1, last_exit_code: 1 },
      { command: 'tsc', timeout_seconds: 0, max_retries: 0, attempts: 0, last_exit_code: null }
    ])
    expect(g.wait).toEqual({ type: 'pid', target: 4242, reason: 'build' })
    // Fields of another shape, or missing (an older Hermes), leave the goal itself standing.
    const odd = parseStanding(control({ goal: { title: 'g', status: 'active', contract: 'text', gates: { a: 1 }, wait_barrier: 'soon', subgoals: null } }))!.goal!
    expect(odd).toMatchObject({ title: 'g', contract: {}, gates: [], subgoals: [], waiting: false })
    expect(parseStanding(control({ goal: { title: 'g', status: 'active' } }))!.goal).toMatchObject({ contract: {}, gates: [] })
    expect(parseStanding(control({ goal: goal({ wait_barrier: { type: 'until', until_at: 1_800_000_000, reason: 'ci' } }) }))!.goal!.wait).toEqual({ type: 'until', target: 1_800_000_000, reason: 'ci' })
  })

  it('the folded row says how many criteria there are, and only when there are any', () => {
    expect(row(goal()).meta).toBe('Active · turn 3/20')
    expect(row(goal({ subgoals: ['a'] })).meta).toBe('Active · turn 3/20 · 1 criterion')
    expect(row(goal({ subgoals: ['a', 'b', 'c'] })).meta).toBe('Active · turn 3/20 · 3 criteria')
    expect(row(goal({ status: 'paused', last_verdict: 'blocked', subgoals: ['a', 'b'] })).meta).toBe('Blocked · turn 3/20 · 2 criteria')
  })
})

describe('rev 36, lane G: what the details show in each state', () => {
  it('a goal with no criteria offers to add one and has no contract or gate headings', () => {
    expect(details(goal())).toEqual({ text: 'ship the thing', facts: [{ kind: 'turns', label: 'Turns', text: '3 of 20 used' }], criteria: [], canAdd: true, contract: [], gates: [] })
    expect(details(goal({ max_turns: 0 }))!.facts).toEqual([{ kind: 'turns', label: 'Turns', text: '3 used, no limit' }])
  })

  it('criteria are listed in Hermes\'s order, and a finished goal takes no more', () => {
    expect(details(goal({ subgoals: ['tests pass', 'docs written'] }))).toMatchObject({ criteria: ['tests pass', 'docs written'], canAdd: true })
    expect(details(goal({ status: 'done', subgoals: ['tests pass'] }))).toMatchObject({ criteria: ['tests pass'], canAdd: false })
  })

  it('a gate and the contract are listed read-only, with what Hermes knows of the last run', () => {
    const d = details(goal({
      contract: { stop_when: 'the API is down', outcome: 'green build' },
      gates: [{ command: 'npm test', timeout_seconds: 600, max_retries: 3, attempts: 1, last_exit_code: 1 }, { command: 'tsc --noEmit', timeout_seconds: 60, max_retries: 2, attempts: 0, last_exit_code: null }]
    }))!
    expect(d.gates).toEqual([{ command: 'npm test', meta: '1/3 attempts · 600s timeout · exit 1' }, { command: 'tsc --noEmit', meta: '0/2 attempts · 60s timeout · not run yet' }])
    expect(d.contract).toEqual([{ label: 'Outcome', text: 'green build' }, { label: 'Stop when', text: 'the API is down' }]) // Hermes's order, not the wire's
  })

  it('a blocked goal says its verdict and why, a paused one why it stopped', () => {
    expect(details(goal({ status: 'paused', last_verdict: 'blocked', last_reason: 'cannot reach the API' }))!.facts[0]).toEqual({ kind: 'verdict', label: 'Last verdict', text: 'Blocked: cannot reach the API' })
    const out = details(goal({ status: 'paused', turns_used: 20, paused_reason: 'turn budget exhausted (20/20)', last_verdict: 'continue' }))!
    expect(out.facts.map(f => f.kind)).toEqual(['why', 'verdict', 'turns'])
    expect(out.facts[0].text).toBe('turn budget exhausted (20/20)')
    expect(out.facts[1].text).toBe('Not finished yet')
    expect(details(goal({ last_verdict: 'something-new' }))!.facts[0].text).toBe('something-new') // a verdict Hermes adds later is shown as it is
  })

  it('a waiting goal says what it waits for', () => {
    const wait = (barrier: object) => details(goal({ wait_barrier: barrier }))!.facts.find(f => f.kind === 'wait')?.text
    expect(wait({ type: 'pid', target: 4242, reason: 'build' })).toBe('on process 4242: build')
    expect(wait({ type: 'session', target: 'abc', reason: '' })).toBe('on conversation abc')
    expect(wait({ type: 'until', until_at: 1_800_000_000, reason: 'ci' })).toMatch(/^until \d{1,2}:\d\d.*: ci$/)
    expect(wait({ type: 'future-kind', target: 1, reason: '' })).toBe('for something Hermes did not name')
    expect(details(goal())!.facts.some(f => f.kind === 'wait')).toBe(false)
  })

  it('only a goal row unfolds', () => {
    const rows = standingRows(parseStanding(control({ goal: goal(), loop: { prompt: 'p', status: 'active', mode: 'interval', interval_seconds: 60 }, heartbeat: { prompt: 'h', status: 'active', interval_seconds: 60 } } as any)), 0)
    expect(rows.map(r => [r.kind, r.details !== null])).toEqual([['goal', true], ['loop', false], ['heartbeat', false]])
  })
})

describe('rev 36, lane G: the calls', () => {
  it('adding is refused in words when empty or a repeat, and otherwise sends the trimmed text only', () => {
    expect(criterionAdd('   ', ['a'])).toEqual({ refusal: 'Type a criterion first.' })
    expect(criterionAdd('  Tests   PASS ', ['docs', 'tests pass'])).toEqual({ refusal: 'That is already criterion 2.' })
    expect(criterionAdd('  tests pass ', ['docs'])).toEqual({ action: 'subgoal.add', args: { text: 'tests pass' } })
  })

  it('removing counts from 1 as Hermes does, and clearing takes no argument', () => {
    expect(criterionRemove(0)).toEqual({ action: 'subgoal.remove', args: { index: 1 } })
    expect(criterionRemove(2)).toEqual({ action: 'subgoal.remove', args: { index: 3 } })
    expect(criterionClear()).toEqual({ action: 'subgoal.clear', args: {} })
  })

  it('through the store: add, remove and clear are session.control with exactly those arguments, and the answer replaces the strip', async () => {
    let list = ['one', 'two']
    const answer = (params: any) => {
      if (params.action === 'subgoal.add') list = [...list, params.args.text]
      if (params.action === 'subgoal.remove') list = list.filter((_, i) => i !== params.args.index - 1)
      if (params.action === 'subgoal.clear') list = []
      return { control: control({ goal: goal({ subgoals: list }) }), dispatch: { type: 'exec', output: 'ok', notice: null, message: null, display: null } }
    }
    const { useChat, sent } = await opened({ 'session.control': answer })
    const call = (c: { action: any; args: any }) => useChat.getState().control(c.action, c.args)
    const typed = criterionAdd(' three ', list)
    expect(await call(typed as any)).toBe('')
    expect(useChat.getState().standing?.goal?.subgoals).toEqual(['one', 'two', 'three'])
    await call(criterionRemove(0))
    expect(useChat.getState().standing?.goal?.subgoals).toEqual(['two', 'three'])
    await call(criterionClear())
    expect(useChat.getState().standing?.goal?.subgoals).toEqual([])
    expect(sent()).toEqual([
      { session_id: 'a', action: 'subgoal.add', args: { text: 'three' } },
      { session_id: 'a', action: 'subgoal.remove', args: { index: 1 } },
      { session_id: 'a', action: 'subgoal.clear', args: {} }
    ])
  })

  it('a refusal reaches the caller in Hermes\'s words, and the list stays as it was', async () => {
    const { useChat } = await opened({ 'session.control': () => { throw refusal('invalid_params', 'index out of range (1..2)') } })
    await expect(useChat.getState().control('subgoal.remove', { index: 9 })).rejects.toThrow('index out of range (1..2)')
    expect(useChat.getState().standing?.goal?.title).toBe('ship the thing')
    expect(useChat.getState().standingBusy).toBeNull()
    const gone = await opened({ 'session.control': () => { throw refusal('goal_not_active', 'No goal is set for this session.') } })
    await expect(gone.useChat.getState().control('subgoal.add', { text: 'x' })).rejects.toThrow('No goal is set for this session.')
  })

  it('the window may call session.control, and nothing here can change a gate', () => {
    expect(USED_METHODS as readonly string[]).toContain('session.control')
    expect(read('src/renderer/chat/standing.ts') + read('src/renderer/chat/StandingWork.tsx')).not.toMatch(/['\"`]goal\.gate|\/goal gate/)
  })
})

describe('rev 36, lane G: the wiring', () => {
  const strip = read('src/renderer/chat/StandingWork.tsx')
  it('a goal\'s row is a toggle that names what it controls, and the details sit under the row, inside the strip', () => {
    expect(strip).toMatch(/aria-expanded=\{unfolded\} aria-controls=\{DETAILS_ID\}/)
    expect(strip).toMatch(/onClick=\{\(\) => setOpen\(unfolded \? '' : row\.text\)\}/)
    expect(strip).toMatch(/\{note\?\.text \? <p[^\n]*<\/p> : null\}\s*\{unfolded && row\.details \? <GoalDetailsView/) // the refusal line first, then the details
    expect(strip).toContain('max-h-80 overflow-y-auto') // about 12 rows, then it scrolls
    expect(strip).not.toMatch(/\bglass\b|\bscrim\b|role="dialog"/) // never a modal
  })

  it('every change goes through the pure call builders and the one `act`, and the destructive ones take two clicks', () => {
    expect(strip).toContain('criterionAdd(draft, details.criteria)')
    expect(strip).toMatch(/if \(two\.confirm\(id\)\) \{ const call = criterionRemove\(i\); void act\(call\.action, call\.args\) \}/)
    expect(strip).toMatch(/if \(two\.confirm\('criteria:clear'\)\) \{ const call = criterionClear\(\); void act\(call\.action, call\.args\) \}/)
    expect(strip).toMatch(/const id = `remove:\$\{i\}:\$\{text\}`/) // armed on the text too: a list that changed never fires on another criterion
    expect(strip).toMatch(/useChat\.getState\(\)\.control\(action, args\)/)
    expect(strip).toMatch(/!control\.confirm \|\| two\.confirm\(control\.action\)/) // the row's own controls are as before
  })

  it('the field: Enter adds, Escape clears, focus stays for the next one, a refusal is said under it', () => {
    expect(strip).toMatch(/e\.key === 'Escape'\) \{ e\.preventDefault\(\); setDraft\(''\); setHint\(''\) \}/)
    expect(strip).toMatch(/e\.key === 'Enter' && !e\.nativeEvent\.isComposing\) \{ e\.preventDefault\(\); void add\(\) \}/)
    expect(strip).toContain('field.current?.focus()')
    expect(strip).toMatch(/if \('refusal' in call\) \{ setHint\(call\.refusal\); return \}/)
    expect(strip).toMatch(/\{hint \? <p role="alert" className="px-2 pb-1 text-xs text-rk">/)
    expect(strip).toMatch(/\{details\.canAdd \? \(/)
    expect(strip).not.toMatch(/#[0-9a-f]{3,6}|rgb\(/i)
    expect(strip).not.toMatch(/text-\[(1[01]|[0-9])px\]|text-\[0\./) // nothing under 12 px
  })

  it('every control has a name and a tooltip, and the criteria rows are the queue strip\'s', () => {
    for (const name of ['aria-label="New criterion"', 'aria-label="Add criterion"', "'Clear all criteria'"]) expect(strip).toContain(name)
    expect(strip).toMatch(/aria-label=\{armed \? `Click again to remove criterion/)
    expect(strip).toMatch(/className="row text-xs" data-criterion/)
    expect(strip).toMatch(/Contract<\/Heading>/)
    expect(strip).toMatch(/Quality gates<\/Heading>/)
  })
})
