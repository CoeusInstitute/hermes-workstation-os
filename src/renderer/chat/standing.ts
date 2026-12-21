// Standing work: a goal, a loop and a heartbeat of one conversation, as `session.control.read` and `session.control.update` carry
// them (tui_gateway/methods_session_control.py `_snapshot_control`, gateway/session_ancillary.py `control_snapshot`).
export type ControlAction = 'goal.pause' | 'goal.resume' | 'goal.clear' | 'goal.unwait' | 'goal.edit' | 'subgoal.add' | 'subgoal.remove' | 'subgoal.clear' | 'loop.pause' | 'loop.resume' | 'loop.stop' | 'heartbeat.pause' | 'heartbeat.resume' | 'heartbeat.clear'

export interface Gate { command: string; timeout_seconds: number; max_retries: number; attempts: number; last_exit_code: number | null }
/** What a goal waits for: `target` is a time (unix seconds), a conversation id or a process id, by `type`. */
export interface Wait { type: string; target: string | number; reason: string }
export interface Goal { title: string; status: string; turns_used: number; max_turns: number; subgoals: string[]; contract: Record<string, string>; gates: Gate[]; wait?: Wait; paused_reason?: string; last_verdict?: string; last_reason?: string; wait_reason?: string; waiting: boolean }
export interface Loop { prompt: string; status: string; mode: string; interval_seconds: number; times: number; until: string; max_ticks: number; ticks_fired: number; next_due_at: number; awaiting_response: boolean; deferred_by_goal: boolean; paused_reason?: string; last_stop_reason?: string }
export interface Heartbeat { prompt: string; status: string; interval_seconds: number; created_at: number; last_fired_at: number; fire_count: number }
export interface Standing { goal: Goal | null; loop: Loop | null; heartbeat: Heartbeat | null }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const opt = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

const CONTRACT_FIELDS = ['outcome', 'verification', 'constraints', 'boundaries', 'stop_when']
const parseContract = (v: unknown): Record<string, string> => isObject(v) ? Object.fromEntries(CONTRACT_FIELDS.filter(f => str(v[f]).trim()).map(f => [f, str(v[f]).trim()])) : {}
const parseGates = (v: unknown): Gate[] => Array.isArray(v) ? v.filter(isObject).filter(g => str(g.command)).map(g => ({
  command: str(g.command), timeout_seconds: num(g.timeout_seconds), max_retries: num(g.max_retries), attempts: num(g.attempts), last_exit_code: typeof g.last_exit_code === 'number' ? g.last_exit_code : null
})) : []
const parseWait = (v: unknown): Wait | undefined => isObject(v) ? { type: str(v.type), target: v.type === 'until' ? num(v.until_at) : typeof v.target === 'number' ? v.target : str(v.target), reason: str(v.reason) } : undefined

/** The control snapshot from the wire, or null when it is not one (an event with another shape never clears what is shown). Each part is
 *  kept only when it has the text it is shown by and a status. */
export function parseStanding(raw: unknown): Standing | null {
  if (!isObject(raw) || !('goal' in raw) || !('loop' in raw) || !('heartbeat' in raw)) return null
  const { goal, loop, heartbeat } = raw
  return {
    goal: isObject(goal) && str(goal.title) && str(goal.status) ? {
      title: str(goal.title), status: str(goal.status), turns_used: num(goal.turns_used), max_turns: num(goal.max_turns),
      subgoals: Array.isArray(goal.subgoals) ? goal.subgoals.filter((s): s is string => typeof s === 'string') : [],
      contract: parseContract(goal.contract), gates: parseGates(goal.gates), wait: parseWait(goal.wait_barrier),
      paused_reason: opt(goal.paused_reason), last_verdict: opt(goal.last_verdict), last_reason: opt(goal.last_reason),
      waiting: isObject(goal.wait_barrier), wait_reason: isObject(goal.wait_barrier) ? opt(goal.wait_barrier.reason) : undefined
    } : null,
    loop: isObject(loop) && str(loop.prompt) && str(loop.status) ? {
      prompt: str(loop.prompt), status: str(loop.status), mode: str(loop.mode), interval_seconds: num(loop.interval_seconds), times: num(loop.times), until: str(loop.until),
      max_ticks: num(loop.max_ticks), ticks_fired: num(loop.ticks_fired), next_due_at: num(loop.next_due_at), awaiting_response: loop.awaiting_response === true,
      deferred_by_goal: loop.deferred_by_goal === true, paused_reason: opt(loop.paused_reason), last_stop_reason: opt(loop.last_stop_reason)
    } : null,
    heartbeat: isObject(heartbeat) && str(heartbeat.prompt) && str(heartbeat.status) ? {
      prompt: str(heartbeat.prompt), status: str(heartbeat.status), interval_seconds: num(heartbeat.interval_seconds), created_at: num(heartbeat.created_at),
      last_fired_at: num(heartbeat.last_fired_at), fire_count: num(heartbeat.fire_count)
    } : null
  }
}

export const hasStanding = (s: Standing | null): s is Standing => Boolean(s && (s.goal || s.loop || s.heartbeat))

/** Hermes counts in unix seconds; a value past 1e11 is already milliseconds (as Desktop reads it). */
const ms = (t: number) => (t > 1e11 ? t : t * 1000)

/** Time left as `HH:MM:SS`, with days in front from a day on (Desktop's countdown). */
export function countdown(due: number, now: number): string {
  const left = Math.max(0, Math.ceil((ms(due) - now) / 1000))
  const two = (n: number) => String(n).padStart(2, '0')
  const clock = `${two(Math.floor((left % 86400) / 3600))}:${two(Math.floor((left % 3600) / 60))}:${two(left % 60)}`
  return left >= 86400 ? `${Math.floor(left / 86400)}d ${clock}` : clock
}

export const every = (seconds: number): string => {
  const s = Math.round(seconds)
  return s > 0 && s % 3600 === 0 ? `every ${s / 3600}h` : s > 0 && s % 60 === 0 ? `every ${s / 60}m` : `every ${s}s`
}
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const criteria = (n: number) => `${n} ${n === 1 ? 'criterion' : 'criteria'}`

export interface GoalDetails {
  /** All of the goal's text. */
  text: string
  /** Why it stands as it does, each with the kind that picks its icon. */
  facts: Array<{ kind: 'why' | 'verdict' | 'wait' | 'turns'; label: string; text: string }>
  criteria: string[]
  /** A finished goal takes no more criteria. */
  canAdd: boolean
  /** Hermes's contract for the goal and its quality gates: read-only here, `session.control` refuses to change them. */
  contract: Array<{ label: string; text: string }>
  gates: Array<{ command: string; meta: string }>
}
const VERDICTS: Record<string, string> = { continue: 'Not finished yet', done: 'Done', blocked: 'Blocked', wait: 'Told to wait', skipped: 'Skipped' }
const CONTRACT_LABELS: Record<string, string> = { outcome: 'Outcome', verification: 'Verification', constraints: 'Constraints', boundaries: 'Boundaries', stop_when: 'Stop when' }
const waitWords = (w: Wait): string => `${w.type === 'until' ? `until ${new Date(ms(Number(w.target))).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : w.type === 'session' ? `on conversation ${w.target}` : w.type === 'pid' ? `on process ${w.target}` : ''}${w.reason ? `${w.type ? ': ' : ''}${w.reason}` : ''}`

export function goalDetails(g: Goal): GoalDetails {
  const facts: GoalDetails['facts'] = []
  // Hermes's own word for a pause from a client is `user-paused`: said in words (seen live).
  if (g.paused_reason) facts.push({ kind: 'why', label: 'Why it stopped', text: g.paused_reason === 'user-paused' ? 'You paused it' : g.paused_reason })
  if (g.last_verdict) facts.push({ kind: 'verdict', label: 'Last verdict', text: `${VERDICTS[g.last_verdict] ?? g.last_verdict}${g.last_reason ? `: ${g.last_reason}` : ''}` })
  if (g.waiting && g.wait) facts.push({ kind: 'wait', label: 'Waiting', text: waitWords(g.wait) || 'for something Hermes did not name' })
  facts.push({ kind: 'turns', label: 'Turns', text: g.max_turns > 0 ? `${g.turns_used} of ${g.max_turns} used` : `${g.turns_used} used, no limit` })
  return {
    text: g.title, facts, criteria: g.subgoals, canAdd: g.status !== 'done',
    contract: Object.entries(CONTRACT_LABELS).filter(([f]) => g.contract[f]).map(([f, label]) => ({ label, text: g.contract[f] })),
    gates: g.gates.map(x => ({ command: x.command, meta: [`${x.attempts}/${x.max_retries} attempts`, `${x.timeout_seconds}s timeout`, x.last_exit_code === null ? 'not run yet' : `exit ${x.last_exit_code}`].join(' · ') }))
  }
}

/** The `session.control` call for each criterion change. Hermes numbers criteria from 1 (`index` below 1 is refused); `args` holds only what the action takes. */
export type CriterionCall = { action: 'subgoal.add'; args: { text: string } } | { action: 'subgoal.remove'; args: { index: number } } | { action: 'subgoal.clear'; args: Record<string, never> }
const norm = (t: string) => t.trim().replace(/\s+/g, ' ').toLowerCase()
const same = (a: string, b: string) => norm(a) === norm(b)
/** Adding: the call, or the refusal in words (Hermes itself accepts a repeat, which only makes the judge read it twice). */
export function criterionAdd(text: string, existing: string[]): CriterionCall | { refusal: string } {
  const typed = text.trim()
  if (!typed) return { refusal: 'Type a criterion first.' }
  const at = existing.findIndex(c => same(c, typed))
  return at >= 0 ? { refusal: `That is already criterion ${at + 1}.` } : { action: 'subgoal.add', args: { text: typed } }
}
export const criterionRemove = (position: number): CriterionCall => ({ action: 'subgoal.remove', args: { index: position + 1 } })
export const criterionClear = (): CriterionCall => ({ action: 'subgoal.clear', args: {} })

/** Edits the active goal objective in place without starting a new turn (`goal.edit`, fenced on `expected_title`). */
export type GoalEditCall = { action: 'goal.edit'; args: { text: string; expected_title: string } }
export function goalEdit(text: string, expectedTitle: string): GoalEditCall | { refusal: string } {
  const typed = text.trim()
  if (!typed) return { refusal: 'Type the goal objective first.' }
  if (same(typed, expectedTitle)) return { refusal: 'The goal objective is unchanged.' }
  return { action: 'goal.edit', args: { text: typed, expected_title: expectedTitle } }
}

export interface RowControl { action: ControlAction; label: string; tip: string; icon: 'pause' | 'play' | 'clear'; /** Two clicks: it ends the standing work. */ confirm: boolean }
export interface StandingRow {
  kind: 'goal' | 'loop' | 'heartbeat'
  /** What it is: the goal, the prompt that runs again. */
  text: string
  /** Its state in words: `Active · turn 3/20`. */
  meta: string
  /** Everything about it, for the hover. */
  detail: string
  /** It needs the user: a goal judged unachievable or out of turns, a loop out of runs. */
  alert: boolean
  /** A countdown in `meta` that moves each second. */
  ticking: boolean
  controls: RowControl[]
  /** What a goal's row unfolds to; null for a loop and a heartbeat. */
  details: GoalDetails | null
}

const pause = (action: ControlAction, what: string, tip: string): RowControl => ({ action, label: `Pause ${what}`, tip, icon: 'pause', confirm: false })
const resume = (action: ControlAction, what: string, tip: string, label = `Resume ${what}`): RowControl => ({ action, label, tip, icon: 'play', confirm: false })
const clear = (action: ControlAction, label: string, tip: string, confirm = true): RowControl => ({ action, label, tip, icon: 'clear', confirm })

function goalRow(g: Goal): StandingRow {
  const blocked = g.last_verdict === 'blocked'
  const state = blocked ? 'Blocked' : g.waiting ? 'Waiting' : g.status === 'paused' ? 'Paused' : g.status === 'done' ? 'Done' : 'Active'
  const turns = g.status === 'done' ? plural(g.turns_used, 'turn') : g.max_turns > 0 ? `turn ${g.turns_used}/${g.max_turns}` : g.turns_used > 0 ? `turn ${g.turns_used}` : ''
  const why = g.paused_reason ?? g.last_reason
  const budgetSpent = g.status === 'paused' && g.max_turns > 0 && g.turns_used >= g.max_turns
  const stop = g.status === 'done'
    ? clear('goal.clear', 'Dismiss goal', 'Take this finished goal off the list', false)
    : clear('goal.clear', 'Clear goal', 'Clear this goal. Hermes stops working toward it. Takes a second click.')
  const resumeGoal = budgetSpent
    ? resume('goal.resume', 'goal', `Continue this goal for ${g.max_turns} more turns.`, `Continue +${g.max_turns}`)
    : resume('goal.resume', 'goal', 'Resume this goal. Hermes takes its next step now.')
  const controls = g.waiting ? [resume('goal.unwait', 'goal', 'Stop waiting and carry on with this goal now', 'Resume goal now'), pause('goal.pause', 'goal', 'Pause this goal. Hermes stops working toward it until you resume it.'), stop]
    : g.status === 'active' ? [pause('goal.pause', 'goal', 'Pause this goal. Hermes stops working toward it until you resume it.'), stop]
      : g.status === 'paused' ? [resumeGoal, stop] : [stop]
  return {
    kind: 'goal', text: g.title, meta: [state, turns, g.subgoals.length ? criteria(g.subgoals.length) : ''].filter(Boolean).join(' · '), details: goalDetails(g),
    detail: [`Goal: ${g.title}`, why, g.wait_reason ? `Waiting: ${g.wait_reason}` : '', g.subgoals.length ? `${criteria(g.subgoals.length)}:\n${g.subgoals.map((s, i) => `${i + 1}. ${s}`).join('\n')}` : ''].filter(Boolean).join('\n'),
    alert: blocked || budgetSpent, ticking: false, controls
  }
}

function loopRow(l: Loop, now: number): StandingRow {
  const state = l.deferred_by_goal ? 'Deferred by goal' : l.status === 'paused' ? 'Paused' : l.status === 'done' ? 'Finished' : l.awaiting_response ? 'Active, awaiting reply' : 'Active'
  const cadence = l.mode === 'self_paced' ? 'self-paced' : every(l.interval_seconds)
  const runs = l.times > 0 ? `run ${l.ticks_fired}/${l.times}` : l.ticks_fired > 0 ? plural(l.ticks_fired, 'run') : ''
  const counting = l.status === 'active' && !l.deferred_by_goal && !l.awaiting_response && l.next_due_at > 0
  const next = counting ? (ms(l.next_due_at) <= now ? 'due, waiting for idle' : `next ${countdown(l.next_due_at, now)}`) : ''
  const stop = l.status === 'done' ? clear('loop.stop', 'Dismiss loop', 'Take this finished loop off the list', false) : clear('loop.stop', 'Stop loop', 'Stop this loop for good. Takes a second click.')
  return {
    kind: 'loop', details: null, text: l.prompt, meta: [state, l.status === 'done' ? '' : cadence, runs, next].filter(Boolean).join(' · '),
    detail: [`Runs again: ${l.prompt}`, `${l.mode === 'self_paced' ? 'Self-paced' : every(l.interval_seconds)}`, l.until ? `Until: ${l.until}` : '', l.paused_reason, l.last_stop_reason].filter(Boolean).join('\n'),
    alert: l.status === 'paused' && l.max_ticks > 0 && l.ticks_fired >= l.max_ticks, ticking: counting && !next.startsWith('due'),
    controls: l.status === 'active' ? [pause('loop.pause', 'loop', 'Pause this loop. It stops running until you resume it.'), stop] : l.status === 'paused' ? [resume('loop.resume', 'loop', 'Resume this loop. It runs again on its schedule.'), stop] : [stop]
  }
}

function heartbeatRow(h: Heartbeat, now: number): StandingRow {
  const due = (h.last_fired_at || h.created_at) + h.interval_seconds
  const active = h.status === 'active'
  const next = active ? (ms(due) <= now ? 'due, waiting for idle' : `next ${countdown(due, now)}`) : ''
  return {
    kind: 'heartbeat', details: null, text: h.prompt, meta: [active ? 'Active' : 'Paused', every(h.interval_seconds), next].filter(Boolean).join(' · '),
    detail: [`Heartbeat: ${h.prompt}`, `Fired ${plural(h.fire_count, 'time')}`].join('\n'), alert: false, ticking: active && !next.startsWith('due'),
    controls: [active ? pause('heartbeat.pause', 'heartbeat', 'Pause this heartbeat. It stops re-entering the conversation until you resume it.') : resume('heartbeat.resume', 'heartbeat', 'Resume this heartbeat. It re-enters the conversation on its interval.'),
      clear('heartbeat.clear', 'Clear heartbeat', 'Clear this heartbeat for good. Takes a second click.')]
  }
}

/** One row per goal, loop and heartbeat of the conversation, in that order. */
export function standingRows(s: Standing | null, now: number): StandingRow[] {
  if (!s) return []
  return [...(s.goal ? [goalRow(s.goal)] : []), ...(s.loop ? [loopRow(s.loop, now)] : []), ...(s.heartbeat ? [heartbeatRow(s.heartbeat, now)] : [])]
}

/** What `session.control` answers with a `send` envelope: the text Hermes wants sent to carry on (a resumed goal's next step). Empty for any other answer. */
export const followUp = (dispatch: unknown): string => (isObject(dispatch) && dispatch.type === 'send' && typeof dispatch.message === 'string' ? dispatch.message : '')
