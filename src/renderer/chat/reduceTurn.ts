import type { GwEvent } from '../../shared/types'
import type { ApprovalBoundary, ApprovalEffect, PromptCacheMiss } from '../../../vendor/hermes-shared/src/gateway-contract.generated'
import { usageFromTick } from '../../../vendor/hermes-shared/src/usage-tick'
import type { ConnectionRequestState, ConnectionTargetRow } from './ConnectionCard'
import { mayHaveRun, savedJob, type SavedJob } from './toolLines'

// Phase names align with the local Stream Deck bridge contract so the orb mapping stays consistent.
export type Phase = 'idle' | 'waiting' | 'thinking' | 'tool' | 'writing' | 'formatting' | 'retrying' | 'expanding'
export interface ToolRow { id: string; name: string; context?: string; status: 'running' | 'done' | 'failed'; durationS?: number; diff?: string; /** An MCP tool's own progress while it runs. */ progress?: { percent?: number; message?: string }; /** A schedule this call saved without a card. */ saved?: SavedJob; /** An app call that may have run although it failed. */ unsure?: boolean }
/** One thing a sub-agent reported: a thought, or a tool call with what it was given. */
export interface SubEntry { kind: 'thought' | 'tool'; text: string; tool?: string; at: number }
export interface SubRow {
  id: string; index: number; goal: string; model?: string; tool?: string; status: string
  /** What it did, in order, as far as the gateway reports it to the parent: the newest `MAX_SUB_LOG` entries. */
  log: SubEntry[]
  startedAt?: number
  /** What it handed back, and what it cost: known once it has finished. */
  summary?: string; seconds?: number; calls?: number; tokensIn?: number; tokensOut?: number; toolCount?: number; costUsd?: number
  filesRead?: string[]; filesWritten?: string[]
}
export const MAX_SUB_LOG = 300
export interface BatchQuestion { qid: string; question: string; choices?: string[]; multiSelect?: boolean }
export type ServerPromptMethod = 'secret' | 'sudo' | 'vault.code' | 'vault.save_login' | 'vault.unlock_prompt'
/** One job of a batched schedule card; `index` is the 1-based number an answer's `include` names. */
export interface ApprovalJob { index: number; name: string; summary: string }
export interface Prompt {
  kind: 'clarify' | 'clarify_batch' | 'approval' | 'server_prompt'; promptId: string; generation: number
  question?: string; choices?: string[]; multiSelect?: boolean; command?: string; description?: string
  runsOn?: string; why?: string; boundary?: ApprovalBoundary; effect?: ApprovalEffect
  approvalKind?: string; jobs?: ApprovalJob[]; fileDiff?: { path: string; diff: string; partial: boolean }
  questions?: BatchQuestion[]; answers?: Record<string, string | null> | null
  serverMethod?: ServerPromptMethod; serverParams?: Record<string, any>
  /** When Hermes stops waiting for the answer (ms), if it said. */
  deadline?: number
}

function approvalDisclosures(p: any): Pick<Prompt, 'runsOn' | 'why' | 'boundary' | 'effect' | 'approvalKind' | 'jobs' | 'fileDiff'> {
  if (!p || typeof p !== 'object') return {}
  const runsOn = typeof p.runs_on === 'string' && p.runs_on.trim() ? p.runs_on.trim() : undefined
  const why = typeof p.why === 'string' && p.why.trim() ? p.why.trim() : undefined
  const boundary = p.boundary && typeof p.boundary === 'object' && typeof p.boundary.host === 'string' && p.boundary.mounts && p.boundary.network
    ? (p.boundary as ApprovalBoundary)
    : undefined
  const effect = p.effect && typeof p.effect === 'object' && (p.effect.action === 'send' || p.effect.action === 'draft' || p.effect.action === 'delete')
    ? (p.effect as ApprovalEffect)
    : undefined
  const approvalKind = typeof p.approval_kind === 'string' && p.approval_kind ? p.approval_kind : undefined
  const jobs: ApprovalJob[] = (Array.isArray(p.jobs) ? p.jobs : []).flatMap((job: any) =>
    Number.isInteger(job?.index) ? [{ index: job.index, name: String(job.name ?? ''), summary: String(job.summary ?? '') }] : [])
  const file = p.file_diff
  const fileDiff = typeof file?.path === 'string' && file.path && typeof file.diff === 'string' && /^@@/m.test(file.diff)
    ? { path: file.path as string, diff: file.diff as string, partial: file.partial === true }
    : undefined
  return { ...(runsOn ? { runsOn } : {}), ...(why ? { why } : {}), ...(boundary ? { boundary } : {}), ...(effect ? { effect } : {}), ...(approvalKind ? { approvalKind } : {}), ...(jobs.length ? { jobs } : {}), ...(fileDiff ? { fileDiff } : {}) }
}
export interface Usage { context_used?: number; context_max?: number; context_percent?: number; calls?: number; cache_hit_pct?: number; active_subagents?: number; avg_tps?: number; cache_warm_until?: number; compressions?: number; cache_miss?: PromptCacheMiss }
/** Which model route is actively serving the current step of the turn: the main agent model, a delegated auxiliary
 *  model (vision, compression, per-turn voice/aux override), a failover fallback model, or Mixture of Agents. */
export interface ActiveRoute {
  kind: 'main' | 'aux' | 'fallback' | 'moa'
  task?: string
  label?: string
  model?: string
  reason?: string
  returnedFrom?: string
  at: number
}
export const MAIN_ROUTE: ActiveRoute = { kind: 'main', at: 0 }
/** True when any sub-agent in the list is still queued or running. */
export const hasLiveSubs = (subs: SubRow[]): boolean => subs.some(s => s.status === 'running' || s.status === 'queued')
/** A prompt that came as a server request (clarify batch, secret, sudo, vault): a session snapshot does not list it, so a re-attach must keep it. */
export const heldRequest = (prompt: Prompt | null | undefined): Prompt | null => (prompt && (prompt.kind === 'clarify_batch' || prompt.kind === 'server_prompt') ? prompt : null)
/** The words of a Hermes notice the user should read as a row of the conversation: a goal/loop verdict, a fallback/restore notice (`status.update`), or a warning/error (`notification.show`). Empty for everything else. */
export function noticeText(ev: GwEvent): string {
  const p = ev.payload ?? {}
  const raw = typeof p.text === 'string' ? p.text.trim() : ''
  const wanted = ev.type === 'status.update'
    ? p.kind === 'goal' || p.kind === 'loop' || p.kind === 'fallback' || (p.kind === 'lifecycle' && /primary model restored/i.test(raw))
    : ev.type === 'notification.show' && (p.level === 'warn' || p.level === 'error')
  return wanted ? raw : ''
}
/** How the gateway took a message sent while a turn was running (`prompt.submit`'s status): into the running turn
 *  (`redirected`, `steered`), queued to run after it, or as a turn of its own (`sent`: the turn had just ended). `sending`
 *  until it answers. */
export type HeldStatus = 'sending' | 'redirected' | 'steered' | 'queued' | 'sent'
/** The live turn in the order it happened: a thought, then a tool, then more thought, then the answer, and any message sent meanwhile. */
export type Step = { kind: 'thought'; text: string } | { kind: 'tool'; id: string } | { kind: 'text'; text: string } | { kind: 'user'; text: string; status: HeldStatus; key: string; /** when it was sent, unix seconds */ at?: number; images?: string[]; files?: string[]; thumbs?: Record<string, string> }
export interface TurnState {
  busy: boolean; phase: Phase; text: string; reasoning: string; wait: string; startedAt: number | null
  /** The harness's own wait line split in two ("( ^_^) mulling..."): shown as-is so the word matches what Hermes prints elsewhere. */
  face: string; verb: string; step: number
  /** How many steps there were when the model last opened a thinking block (`reasoning.started`). */
  opened?: number
  steps: Step[]; tools: ToolRow[]; subs: SubRow[]; todos: { done: number; total: number } | null
  usage: Usage | null; model: string | null; provider: string | null; effort: string | null
  route: ActiveRoute
  /** True while the post-turn background self-improvement review fork is actively running after the turn settled. */
  reviewing: boolean
  /** The request on screen, and the ones behind it: two sub-agents can ask at once, and a card that the next one replaced was denied unseen. */
  prompt: Prompt | null; waiting?: Prompt[]; error: string | null
  /** The turn ended as an error whose text is the reply (how Hermes ends most failed turns): what Copy details gives. */
  failed?: string
  /** Hermes started this turn itself, so no message of the person's stands behind it. */
  byItself?: boolean
  /** A request this window has no card for (its event type), so the turn never appears to hang silently. */
  notice: string | null
  /** Operation id of a pending `connection.request` so the user can settle it (`Continue without connecting`) without waiting 600 s. */
  noticeOp?: string | null
  /** Live `connection.request` / `connection.update` snapshot for the native App-Connect card. */
  connection?: ConnectionRequestState | null
}
export const EMPTY_TURN: TurnState = {
  busy: false, phase: 'idle', text: '', reasoning: '', wait: '', startedAt: null, face: '', verb: '', step: 0, steps: [], tools: [], subs: [], todos: null,
  usage: null, model: null, provider: null, effort: null, route: MAIN_ROUTE, reviewing: false, prompt: null, error: null, notice: null, noticeOp: null, connection: null
}

function parseConnectionPayload(raw: any): ConnectionRequestState | null {
  if (!raw || typeof raw !== 'object' || typeof raw.op_id !== 'string' || !raw.op_id) return null
  const targets: ConnectionTargetRow[] = Array.isArray(raw.targets)
    ? raw.targets.filter((t: any) => t && typeof t === 'object' && typeof t.name === 'string')
    : []
  return {
    opId: raw.op_id,
    seq: typeof raw.seq === 'number' ? raw.seq : 0,
    deadlineAt: typeof raw.deadline_at === 'number' ? raw.deadline_at : 0,
    timeoutSeconds: typeof raw.timeout_seconds === 'number' ? raw.timeout_seconds : 0,
    targets,
    ...(raw.display && typeof raw.display === 'object' ? { display: raw.display } : {}),
    ...(raw.settled === true ? { settled: true } : {}),
    ...(typeof raw.settled_by === 'string' ? { settledBy: raw.settled_by } : {})
  }
}

/** Normalises a usage payload from `session.usage` (nested `usage` or canonical top-level tick / off-turn compaction frame), `session.info` or `message.complete`, carrying `prompt_cache_warm_until` onto `cache_warm_until`. */
function readUsage(raw: any, payload?: any): Usage | null {
  const base: Usage | null = raw && typeof raw === 'object'
    ? { ...raw }
    : payload && typeof payload === 'object'
      ? (usageFromTick(payload) as Usage | undefined) ?? null
      : null
  const warm = typeof base?.cache_warm_until === 'number' && Number.isFinite(base.cache_warm_until)
    ? base.cache_warm_until
    : typeof payload?.prompt_cache_warm_until === 'number' && Number.isFinite(payload.prompt_cache_warm_until)
      ? payload.prompt_cache_warm_until
      : undefined
  const comp = typeof base?.compressions === 'number' && Number.isFinite(base.compressions)
    ? base.compressions
    : typeof payload?.compression_count === 'number' && Number.isFinite(payload.compression_count)
      ? payload.compression_count
      : undefined
  if (!base) return warm !== undefined || comp !== undefined ? { ...(warm !== undefined ? { cache_warm_until: warm } : {}), ...(comp !== undefined ? { compressions: comp } : {}) } : null
  return { ...base, ...(warm !== undefined ? { cache_warm_until: warm } : {}), ...(comp !== undefined ? { compressions: comp } : {}) }
}

export const promptsOf = (turn: Pick<TurnState, 'prompt' | 'waiting'>): Prompt[] => [...(turn.prompt ? [turn.prompt] : []), ...(turn.waiting ?? [])]
/** The first of `list` on screen, the rest behind it; the same request twice is one card, the later copy. */
export const withPrompts = (list: Prompt[]): Pick<TurnState, 'prompt' | 'waiting'> => {
  const [prompt = null, ...waiting] = [...new Map(list.map(p => [p.promptId, p])).values()]
  return { prompt, waiting: waiting.length ? waiting : undefined }
}
const ask = (s: TurnState, prompt: Prompt): TurnState => ({ ...s, ...withPrompts([...promptsOf(s), prompt]) })
/** Takes the named requests away. A frame that names none (an older peer's) means the one on screen. */
export const settle = (s: TurnState, ids: unknown[]): TurnState => {
  const named = ids.filter((id): id is string => typeof id === 'string' && id !== '')
  const gone = named.length ? named : [s.prompt?.promptId]
  const left = promptsOf(s).filter(p => !gone.includes(p.promptId))
  return left.length === promptsOf(s).length && s.prompt ? s : { ...s, ...withPrompts(left), notice: null, noticeOp: null }
}
const deadlineOf = (p: any): { deadline?: number } =>
  p?.deadline_at > 0 ? { deadline: p.deadline_at * 1000 } : p?.timeout_s > 0 ? { deadline: Date.now() + p.timeout_s * 1000 } : {}

// A snapshot from session.create or session.resume, folded into the turn state the events will keep updating.
export function seedTurn(snapshot: any): TurnState {
  const info = snapshot?.info ?? {}
  const pending: Prompt[] = (Array.isArray(snapshot?.prompts) ? snapshot.prompts : []).filter((p: any) => p?.prompt_id).map((p: any) => ({
    kind: p.kind === 'approval' ? 'approval' : 'clarify', promptId: p.prompt_id, generation: p.execution_generation ?? snapshot.execution_generation ?? 0,
    question: p.question, choices: p.choices ?? [], ...(p.multi_select ? { multiSelect: true } : {}), command: p.command, description: p.description, ...deadlineOf(p),
    ...(p.kind === 'approval' ? approvalDisclosures(p) : {})
  }))
  return {
    ...EMPTY_TURN,
    busy: Boolean(snapshot?.running),
    phase: snapshot?.running ? 'waiting' : 'idle',
    // When Hermes claimed the turn (unix seconds): a timer joined mid-turn or after a reconnect does not start over.
    startedAt: snapshot?.running ? (snapshot.turn_started_at > 0 ? snapshot.turn_started_at * 1000 : Date.now()) : null,
    model: info.model ?? null,
    provider: info.provider ?? null,
    effort: info.reasoning_effort ?? null,
    usage: readUsage(info.usage, info),
    ...withPrompts(pending),
    connection: parseConnectionPayload(snapshot?.pending_connection)
  }
}

/** Splits the agent's wait line into its face and its verb: "(o_o) mulling..." gives "(o_o)" and "mulling". */
export function parseWait(line: string): { face: string; verb: string } {
  const text = line.trim()
  const m = /([A-Za-z][A-Za-z' -]*?)\s*(?:\.{1,3}|…)?\s*$/.exec(text)
  if (!m || m[1].length > 24) return { face: '', verb: '' }
  return { face: text.slice(0, m.index).trim(), verb: m[1].trim() }
}

const DONE = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'timeout', 'error'])

/** The wait line a sub-agent sends between thoughts ("(o_o) computing..."): it says nothing about what it is doing. */
const isWaitLine = (text: string): boolean => { const wait = parseWait(text); return text.length < 48 && Boolean(wait.face && wait.verb) && /(\.{2,3}|…)\s*$/.test(text) }

function upsertSub(subs: SubRow[], p: any, patch: Partial<SubRow>, entry?: Omit<SubEntry, 'at'>, now = Date.now()): SubRow[] {
  const id = String(p.subagent_id ?? p.task_index)
  const base: SubRow = subs.find(s => s.id === id) ?? { id, index: p.task_index ?? subs.length, goal: p.goal ?? '', model: p.model ?? undefined, status: 'queued', log: [] }
  const last = base.log[base.log.length - 1]
  // The same line twice in a row is one report sent twice (a thought echoed as the reply), not two steps.
  const fresh = entry && entry.text.trim() && !(last && last.kind === entry.kind && last.text === entry.text && last.tool === entry.tool)
  const next: SubRow = { ...base, ...patch, ...(fresh ? { log: [...base.log, { ...entry, at: now }].slice(-MAX_SUB_LOG) } : {}) }
  return subs.some(s => s.id === id) ? subs.map(s => (s.id === id ? next : s)) : [...subs, next]
}

// Streamed text extends the last step when it is the same kind, otherwise it starts a new one.
function extend(steps: Step[], kind: 'thought' | 'text', text: string): Step[] {
  if (!text) return steps
  const last = steps[steps.length - 1]
  if (last && last.kind === kind) return [...steps.slice(0, -1), { kind, text: last.text + text }]
  return [...steps, { kind, text }]
}

const VISION_TOOLS = new Set(['vision_analyze', 'video_analyze'])
const backToMain = (route: ActiveRoute, now: number): ActiveRoute =>
  route.kind === 'main' ? route : { kind: 'main', returnedFrom: route.label ?? route.task ?? 'Aux', at: now }
const extractModelSlug = (text: string): string | undefined =>
  /(?:fallback|switched to|using|->|→)\s+([a-z0-9._~-]+\/[a-z0-9._:-]+)/i.exec(text)?.[1]

/** Hermes publishes `message.complete` for a waiting message that was cancelled or steered before it ran as well
 *  (`_settle_cancelled` in gateway/session_authority.py): the payload names that admission and its outcome and carries
 *  no status and no execution generation, so that it is not taken for the end of the turn running ahead of it. */
export const queuedSettlement = (ev: GwEvent): boolean => {
  const p = ev.payload ?? {}
  return ev.type === 'message.complete' && typeof p.admission_id === 'string' && p.status === undefined && p.execution_generation === undefined && ev.execution_generation === undefined
}

export function reduceTurn(s: TurnState, ev: GwEvent, now: number = Date.now()): TurnState {
  const p = ev.payload ?? {}
  switch (ev.type) {
    case 'message.start':
      // A new turn clears the stream but keeps what outlives a turn: usage, model, and children still live (running or queued).
      return { ...EMPTY_TURN, byItself: Boolean(p.display_kind || p.automation) || undefined, usage: s.usage, model: s.model, provider: s.provider, effort: s.effort, todos: s.todos, subs: s.subs.filter(x => !DONE.has(x.status)), route: { kind: 'main', at: now }, busy: true, phase: 'waiting', startedAt: now }
    case 'reasoning.delta': {
      const route = s.route.kind === 'moa' || (s.route.kind === 'aux' && s.route.task === 'compression') ? backToMain(s.route, now) : s.route
      return { ...s, busy: true, phase: 'thinking', route, reasoning: s.reasoning + (p.text ?? ''), steps: extend(s.steps, 'thought', p.text ?? '') }
    }
    // Claude sends the block's text seconds later, or never: this is all that says the model is at work.
    case 'reasoning.started': return { ...s, busy: true, phase: 'thinking', opened: s.steps.length }
    case 'thinking.delta': {
      // The agent's wait line ("mulling..."), not reasoning. Only a reconnect or retry line means the provider stalled.
      const wait = String(p.text ?? '')
      if (/reconnect|retry/i.test(wait)) return { ...s, wait, phase: 'retrying' }
      // An empty line only clears the ticker; the last verb stays so the word does not flicker between lines.
      const parsed = wait ? parseWait(wait) : { face: s.face, verb: s.verb }
      return { ...s, wait, ...parsed, phase: !wait && s.phase === 'retrying' ? 'waiting' : s.phase }
    }
    case 'agent.step': return { ...s, step: Number(p.iteration ?? s.step + 1) }
    case 'tool.generating': return { ...s, phase: 'formatting' }
    case 'tool.start': {
      const name = String(p.name ?? '')
      const route = VISION_TOOLS.has(name)
        ? { kind: 'aux' as const, task: 'vision', label: 'Vision', at: now }
        : s.route.kind === 'aux' && s.route.task === 'compression' ? backToMain(s.route, now) : s.route
      return { ...s, busy: true, phase: 'tool', route, tools: [...s.tools, { id: p.tool_id, name, context: p.context ?? p.preview ?? undefined, status: 'running' }], steps: [...s.steps, { kind: 'tool', id: p.tool_id }] }
    }
    case 'tool.complete': {
      const tools = s.tools.map((t): ToolRow => {
        if (t.id !== p.tool_id) return t
        const saved = savedJob(t.name, p.result), unsure = mayHaveRun(t.name, p.result)
        return { ...t, status: p.is_error ? 'failed' : 'done', durationS: p.duration_s ?? undefined, diff: p.inline_diff ?? undefined, ...(saved ? { saved } : {}), ...(unsure ? { unsure } : {}) }
      })
      const stillRunning = tools.some(t => t.status === 'running')
      const stillVision = tools.some(t => t.status === 'running' && VISION_TOOLS.has(t.name))
      const route = s.route.kind === 'aux' && s.route.task === 'vision' && !stillVision ? backToMain(s.route, now) : s.route
      return { ...s, phase: stillRunning ? 'tool' : 'thinking', notice: null, route, tools }
    }
    case 'review.summary':
      return s.reviewing ? { ...s, reviewing: false } : s
    case 'status.update': {
      const kind = String(p.kind ?? '')
      const text = String(p.text ?? '')
      if (kind === 'compacting') return { ...s, route: { kind: 'aux', task: 'compression', label: 'Compression', at: now } }
      if (kind === 'compacted') return { ...s, route: backToMain(s.route, now) }
      if (kind === 'fallback') return { ...s, route: { kind: 'fallback', task: 'fallback', label: 'Fallback', model: extractModelSlug(text), reason: text.trim() || undefined, at: now } }
      if (kind === 'lifecycle' && /primary model restored/i.test(text)) return { ...s, route: backToMain(s.route, now) }
      if (kind === 'review_start') return { ...s, reviewing: true }
      if (kind === 'review_end') return { ...s, reviewing: false }
      return s
    }
    case 'moa.progress':
    case 'moa.phase':
    case 'moa.aggregating': {
      const agg = ev.type === 'moa.aggregating' || p.phase === 'aggregator'
      const model = String(p.aggregator || p.label || '') || undefined
      return { ...s, route: { kind: 'moa', task: 'moa', label: agg ? 'MoA Aggregator' : 'MoA Reference', model, at: now } }
    }
    case 'message.delta': {
      const route = s.route.kind === 'moa' || (s.route.kind === 'aux' && s.route.task === 'compression') ? backToMain(s.route, now) : s.route
      return { ...s, busy: true, phase: 'writing', route, text: s.text + (p.text ?? ''), steps: extend(s.steps, 'text', p.text ?? '') }
    }
    case 'message.complete': {
      if (queuedSettlement(ev)) return s
      const settle: ToolRow['status'] = p.status && p.status !== 'complete' ? 'failed' : 'done'
      return {
        ...s, busy: false, phase: 'idle', wait: '', face: '', verb: '', prompt: null, waiting: undefined, connection: null, notice: null, noticeOp: null,
        tools: s.tools.some(t => t.status === 'running') ? s.tools.map(t => (t.status === 'running' ? { ...t, status: settle } : t)) : s.tools,
        route: backToMain(s.route, now), usage: readUsage(p.usage, p) ?? s.usage,
        failed: p.status === 'error' ? [p.error_surface?.code ?? p.failure_reason, p.error || p.text].filter(Boolean).join(': ') || 'Hermes reported an error' : undefined
      }
    }
    case 'session.usage': {
      let route = s.route
      const fb = typeof p.fallback_model === 'string' && p.fallback_model.trim() ? p.fallback_model.trim() : ''
      const runningModel = typeof p.model === 'string' && p.model.trim() ? p.model.trim() : ''
      if (fb) {
        route = { kind: 'fallback', task: 'fallback', label: 'Fallback', model: fb, reason: s.route.kind === 'fallback' ? s.route.reason : undefined, at: now }
      } else if (runningModel && s.model && runningModel !== s.model && s.route.kind === 'main') {
        route = { kind: 'aux', task: 'turn_override', label: 'Aux model', model: runningModel, at: now }
      } else if (s.route.kind === 'fallback' || (s.route.task === 'turn_override' && (!runningModel || runningModel === s.model))) {
        route = backToMain(s.route, now)
      }
      const nextUsage = readUsage(p.usage, p)
      // A complete tick carries `calls` (even 0 on a cold session), replacing stale cache/plan fields; a partial tick omits `calls` and merges.
      const mergedUsage = nextUsage ? (s.usage && nextUsage.calls == null ? { ...s.usage, ...nextUsage } : nextUsage) : s.usage
      return { ...s, usage: mergedUsage, route }
    }
    case 'session.info': {
      const nextUsage = readUsage(p.usage, p)
      const merged = nextUsage?.context_max
        ? nextUsage
        : nextUsage && s.usage
          ? { ...s.usage, ...(nextUsage.cache_warm_until !== undefined ? { cache_warm_until: nextUsage.cache_warm_until } : {}) }
          : s.usage ?? nextUsage ?? null
      return { ...s, model: p.model ?? s.model, provider: p.provider ?? s.provider, effort: p.reasoning_effort ?? s.effort, usage: merged }
    }
    case 'todo.updated': {
      const live = (Array.isArray(p.todos) ? p.todos : []).filter((t: any) => t && t.status !== 'cancelled')
      return { ...s, todos: live.length ? { done: live.filter((t: any) => t.status === 'completed').length, total: live.length } : null }
    }
    case 'subagent.spawn_requested': return { ...s, phase: 'expanding', subs: upsertSub(s.subs, p, { status: 'queued' }) }
    case 'subagent.start': return { ...s, subs: upsertSub(s.subs, p, { status: 'running', startedAt: now }) }
    case 'subagent.thinking': {
      const text = String(p.text ?? '')
      return { ...s, subs: upsertSub(s.subs, p, { status: 'running' }, text && !isWaitLine(text) ? { kind: 'thought', text } : undefined, now) }
    }
    case 'subagent.tool': return { ...s, subs: upsertSub(s.subs, p, { status: 'running', ...(p.tool_name ? { tool: p.tool_name } : {}) }, p.tool_name ? { kind: 'tool', tool: String(p.tool_name), text: String(p.tool_preview ?? p.tool_name) } : undefined, now) }
    // The batched names repeat what each `subagent.tool` already said.
    case 'subagent.progress': return { ...s, subs: upsertSub(s.subs, p, { status: 'running', ...(p.tool_name ? { tool: p.tool_name } : {}) }) }
    case 'subagent.complete':
      return { ...s, subs: upsertSub(s.subs, p, {
        status: p.status ?? 'completed', summary: p.summary ?? p.text ?? undefined, seconds: p.duration_seconds ?? undefined, calls: p.api_calls ?? undefined,
        tokensIn: p.input_tokens ?? undefined, tokensOut: p.output_tokens ?? undefined, toolCount: p.tool_count ?? undefined,
        costUsd: typeof p.cost_usd === 'number' && Number.isFinite(p.cost_usd) ? p.cost_usd : undefined,
        filesRead: Array.isArray(p.files_read) ? p.files_read : undefined, filesWritten: Array.isArray(p.files_written) ? p.files_written : undefined
      }) }
    case 'clarify.request':
      return ask(s, { kind: 'clarify', promptId: p.prompt_id, generation: p.execution_generation ?? ev.execution_generation ?? 0, question: p.question, choices: p.choices ?? [], ...(p.multi_select ? { multiSelect: true } : {}), ...deadlineOf(p) })
    case 'clarify_batch.request': {
      const qs: BatchQuestion[] = Array.isArray(p.questions)
        ? p.questions.map((q: any, i: number) => ({
            qid: String(q?.qid ?? `q${i}`),
            question: String(q?.question ?? ''),
            choices: Array.isArray(q?.choices) ? q.choices.map(String) : [],
            ...(q?.multi_select ? { multiSelect: true } : {})
          }))
        : []
      return ask(s, { kind: 'clarify_batch', promptId: String(p.request_id || p.prompt_id || 'batch'), generation: p.execution_generation ?? ev.execution_generation ?? 0, questions: qs, answers: p.answers ?? null })
    }
    case 'approval.request':
      return ask(s, { kind: 'approval', promptId: p.prompt_id, generation: p.execution_generation ?? ev.execution_generation ?? 0, command: p.command, description: p.description, choices: p.choices ?? [], ...deadlineOf(p), ...approvalDisclosures(p) })
    case 'server_prompt.request':
      return ask(s, {
        kind: 'server_prompt',
        promptId: String(p.request_id ?? ''),
        generation: p.execution_generation ?? ev.execution_generation ?? 0,
        serverMethod: p.method as ServerPromptMethod,
        serverParams: p
      })
    case 'message.interim': {
      const chunk = typeof p.text === 'string' ? p.text : ''
      if (p.already_streamed || !chunk) return s
      const sep = s.steps[s.steps.length - 1]?.kind === 'text' ? `\n\n${chunk}` : chunk
      return { ...s, busy: true, phase: 'writing', text: s.text ? `${s.text}\n\n${chunk}` : chunk, steps: extend(s.steps, 'text', sep) }
    }
    case 'connection.request': {
      const parsed = parseConnectionPayload(p)
      if (!parsed) return { ...s, notice: 'connection.request', noticeOp: typeof p.op_id === 'string' ? p.op_id : null }
      if (s.connection && s.connection.opId === parsed.opId && parsed.seq < s.connection.seq) return s
      return { ...s, connection: parsed, notice: null, noticeOp: parsed.opId }
    }
    case 'connection.settled': {
      if (!s.connection) return s
      if (typeof p.op_id === 'string' && p.op_id && p.op_id !== s.connection.opId) return s
      return { ...s, connection: null, notice: null, noticeOp: null }
    }
    case 'connection.update': {
      if (!s.connection) return s
      if (typeof p.op_id === 'string' && p.op_id && p.op_id !== s.connection.opId) return s
      if (p.settled) return { ...s, connection: null, notice: null, noticeOp: null }
      const parsed = parseConnectionPayload(p)
      if (!parsed || parsed.opId !== s.connection.opId) return s
      if (parsed.seq < s.connection.seq) return s
      return {
        ...s,
        connection: {
          ...s.connection,
          ...parsed,
          display: parsed.display ?? s.connection.display,
          timeoutSeconds: parsed.timeoutSeconds || s.connection.timeoutSeconds
        },
        notice: null,
        noticeOp: parsed.opId
      }
    }
    case 'clarify.settled':
    case 'clarify_batch.settled':
    case 'approval.settled': return settle(s, [p.prompt_id ?? p.request_id])
    case 'approval.cancelled': return settle(s, Array.isArray(p.request_ids) ? p.request_ids : [])
    // Hermes names the withdrawn request as `{id, method, reason}`: a cancel for another request (a preview typing, an older card) leaves this card up.
    case 'request.cancel': return settle(s, [p.id])
    case 'error':
      return {
        ...s,
        busy: false,
        phase: 'idle',
        reviewing: false,
        prompt: null,
        waiting: undefined,
        connection: null,
        notice: null,
        noticeOp: null,
        text: '',
        reasoning: '',
        steps: [],
        tools: s.tools.map(t => (t.status === 'running' ? { ...t, status: 'failed' as const } : t)),
        error: p.message ?? 'Unknown gateway error'
      }
    case 'reasoning.available': {
      const text = String(p.text ?? '')
      // The first 500 characters of a thought that may have been streamed already: never two copies.
      if (!text || s.reasoning.includes(text)) return s.opened === undefined ? s : { ...s, opened: undefined }
      return { ...s, busy: true, phase: 'thinking', opened: undefined, reasoning: s.reasoning + text, steps: extend(s.steps, 'thought', text) }
    }
    case 'tool.progress': {
      const percent = typeof p.percent === 'number' && Number.isFinite(p.percent)
        ? Math.max(0, Math.min(100, Math.round(p.percent)))
        : typeof p.progress === 'number' && typeof p.total === 'number' && p.total > 0
          ? Math.max(0, Math.min(100, Math.round((p.progress / p.total) * 100)))
          : undefined
      const message = typeof p.message === 'string' && p.message.trim() ? p.message.trim() : undefined
      if (percent === undefined && !message) return s
      return { ...s, tools: s.tools.map(t => (t.id === p.tool_id && t.status === 'running' ? { ...t, progress: { ...(percent !== undefined ? { percent } : {}), ...(message ? { message } : {}) } } : t)) }
    }
    default: return ev.type.endsWith('.request') ? { ...s, notice: ev.type, noticeOp: null } : s
  }
}
