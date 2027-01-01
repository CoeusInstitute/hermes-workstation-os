/** Shared types, workflow metadata, and pure state/formatting helpers for the Workstation Kanban workbench.
 *  Every colour here is a CSS token reference from tokens.css / shell-tokens.css — zero colour literals. */

export type KanbanStatus =
  | 'triage'
  | 'todo'
  | 'scheduled'
  | 'ready'
  | 'running'
  | 'blocked'
  | 'review'
  | 'done'
  | 'archived'

export type TaskWorkspaceKind = 'scratch' | 'dir' | 'worktree'

export interface KanbanTask {
  id: string
  title: string
  body?: string
  status: KanbanStatus | string
  assignee: string | null
  priority: number
  tenant?: string | null
  created_at: number
  updated_at?: number
  started_at?: number | null
  completed_at?: number | null
  current_run_started_at?: number | null
  worker_pid?: number | null
  last_heartbeat_at?: number | null
  latest_summary?: string | null
  comment_count?: number
  link_counts?: { parents: number; children: number }
  progress?: { done: number; total: number } | null
  warnings?: { count: number; highest_severity: string } | null
  block_kind?: string | null
  block_recurrences?: number
  goal_mode?: boolean
  goal_max_turns?: number | null
  scheduled_until?: number | null
  model_override?: string | null
  provider_override?: string | null
  reasoning_effort?: string | null
}

export interface KanbanTaskFull extends KanbanTask {
  body: string
  created_by?: string | null
  workspace_kind: TaskWorkspaceKind | string
  workspace_path?: string | null
  branch_name?: string | null
  project_id?: string | null
  skills?: string[]
  result?: string | null
  consecutive_failures?: number
  last_failure_error?: string | null
  max_runtime_seconds?: number | null
  completion_contract?: Record<string, unknown> | null
  diagnostics?: Diagnostic[]
}

export interface KanbanColumn {
  status: KanbanStatus | string
  name?: KanbanStatus | string
  count: number
  tasks: KanbanTask[]
}

export interface KanbanBoard {
  columns: KanbanColumn[]
  tenants: string[]
  assignees: string[]
  latest_event_id?: number
  now?: number
  board?: string
}

export interface KanbanRun {
  id: number | string
  task_id: string
  profile: string
  step_key?: string | null
  status: string
  worker_pid?: number | null
  max_runtime_seconds?: number | null
  last_heartbeat_at?: number | null
  started_at: number
  ended_at?: number | null
  outcome?: string | null
  summary?: string | null
  error?: string | null
  metadata?: Record<string, unknown> | null
}

export interface KanbanComment {
  id: number
  task_id: string
  author: string
  body: string
  created_at: number
}

export interface KanbanEvent {
  id: number
  task_id: string
  run_id?: number | string | null
  kind: string
  payload: Record<string, unknown> | null
  created_at: number
}

export interface KanbanAttachment {
  id: number | string
  task_id: string
  filename: string
  stored_path: string
  content_type?: string | null
  size?: number | null
  uploaded_by: string
  created_at: number
}

export interface KanbanLinkTask {
  id: string
  title: string
  status: string
  assignee?: string | null
}

export interface KanbanChildResult {
  id: string
  title: string
  status: string
  assignee?: string | null
  latest_summary?: string | null
  result?: string | null
}

export interface DiagnosticAction {
  kind: string
  label: string
  payload?: Record<string, unknown>
  suggested?: boolean
}

export interface Diagnostic {
  kind: string
  severity: 'critical' | 'error' | 'warning' | 'info' | string
  title: string
  detail: string
  task_id?: string
  run_id?: number | string
  count?: number
  last_seen_at?: number | null
  actions?: DiagnosticAction[]
  data?: Record<string, unknown>
}

export interface KanbanTaskDetail {
  task: KanbanTaskFull
  runs: KanbanRun[]
  comments: KanbanComment[]
  events: KanbanEvent[]
  attachments: KanbanAttachment[]
  links: { parents: string[]; children: string[] }
  /** One row per linked task, archived ones included, so a link always has a title. */
  link_tasks?: KanbanLinkTask[] | null
  child_results?: KanbanChildResult[]
}

export interface BoardMeta {
  slug: string
  name: string
  description?: string
  default_workdir?: string | null
  default_workspace_kind?: string
  project_id?: string | null
  project_profile?: string | null
  project_name?: string | null
  project_owner_missing?: boolean
  counts?: Record<string, number>
  total: number
  created_at?: number
  is_current?: boolean
}

export interface BoardsResponse {
  current: string
  boards: BoardMeta[]
}

export interface KanbanProfile {
  name: string
  model?: string | null
  provider?: string | null
  description?: string
  description_auto?: boolean
  skill_count?: number
  is_default?: boolean
}

export interface KanbanAgentProject {
  id: string
  name: string
  profile: string
  workdir?: string | null
  description?: string | null
}

export interface OrchestrationSettings {
  orchestrator_profile: string
  default_assignee: string
  auto_decompose: boolean
  auto_promote_children: boolean
  resolved_orchestrator_profile?: string
  resolved_default_assignee?: string
  active_profile?: string
}

export interface TaskEstimate {
  ok: boolean
  est_tokens?: number | null
  complexity?: string | null
  rationale?: string | null
  model?: string | null
  reason?: string | null
}

export interface WorkerLog {
  task_id: string
  path?: string | null
  exists: boolean
  size_bytes: number
  content: string
  truncated: boolean
}

export interface ActiveWorker {
  run_id: number
  task_id: string
  task_title?: string
  task_status?: string
  task_assignee?: string | null
  profile: string
  worker_pid?: number | null
  started_at: number
  last_heartbeat_at?: number | null
  max_runtime_seconds?: number | null
}

export interface RunInspect {
  run_id: number
  alive: boolean
  pid?: number | null
  reason?: string | null
  status?: string | null
  cpu_percent?: number | null
  memory_rss_bytes?: number | null
  memory_vms_bytes?: number | null
  num_threads?: number | null
  num_fds?: number | null
  cmdline?: string[]
  error?: string | null
}

export interface BoardDiagnosticRow {
  task_id: string
  task_title: string | null
  task_status: string | null
  task_assignee: string | null
  diagnostics: Diagnostic[]
}

export interface BoardDiagnosticsResponse {
  diagnostics: BoardDiagnosticRow[]
  count: number
}

export interface HomeChannel {
  platform: string
  chat_id: string
  thread_id?: string
  name: string
  subscribed?: boolean
}

export interface TaskModelOverride {
  provider: string | null
  model: string | null
  effort: string | null
}

/** The three ways new work can begin. A card with an open parent waits in Todo whichever is asked for. */
export type StartLane = 'triage' | 'ready' | 'scheduled'

export interface KanbanTaskCreateInput {
  title: string
  body?: string
  status?: StartLane
  /** ISO time a `scheduled` card starts by itself; without one it stays on hold until someone starts it. */
  wake_at?: string
  assignee?: string | null
  priority?: number
  tenant?: string | null
  workspace_kind?: string
  workspace_path?: string | null
  project_id?: string | null
  skills?: string[]
  parents?: string[]
  goal_mode?: boolean
  goal_max_turns?: number | null
  max_runtime_seconds?: number | null
  model_override?: string | null
  provider_override?: string | null
  reasoning_effort?: string | null
}

export interface KanbanTaskPatchInput {
  title?: string
  body?: string
  status?: string
  assignee?: string | null
  priority?: number
  result?: string | null
  block_reason?: string | null
  summary?: string | null
  model_override?: string | null
  provider_override?: string | null
  clear_model_override?: boolean
  reasoning_effort?: string | null
  clear_reasoning_effort?: boolean
}

export interface KanbanEventFrame {
  type: 'event' | 'status' | 'error'
  board?: string
  event?: KanbanEvent
  status?: 'live' | 'reconnecting' | 'closed'
  detail?: string
}

/** One dispatcher pass. `spawned` holds `[task, agent, workspace]` rows, not a number. */
export interface DispatchResult {
  spawned?: unknown[]
  promoted?: number
  skipped_unassigned?: string[]
}

export interface KanbanPort {
  board: (board?: string, includeArchived?: boolean) => Promise<KanbanBoard>
  task: (taskId: string, board?: string) => Promise<KanbanTaskDetail>
  createTask: (input: KanbanTaskCreateInput, board?: string) => Promise<{ task: KanbanTaskFull; warning?: string | null }>
  patchTask: (taskId: string, patch: KanbanTaskPatchInput, board?: string) => Promise<{ task: KanbanTaskFull }>
  deleteTask: (taskId: string, board?: string) => Promise<{ ok: boolean }>
  addComment: (taskId: string, body: string, board?: string) => Promise<{ ok: boolean }>
  addLink: (parentId: string, childId: string, board?: string) => Promise<{ ok: boolean; gated?: boolean }>
  deleteLink: (parentId: string, childId: string, board?: string) => Promise<{ ok: boolean }>
  reclaimTask: (taskId: string, reason?: string, board?: string) => Promise<{ ok: boolean }>
  reassignTask: (taskId: string, assignee: string | null, opts?: { reclaim?: boolean; reason?: string }, board?: string) => Promise<{ task: KanbanTaskFull }>
  specifyTask: (taskId: string, board?: string) => Promise<{ ok: boolean; task_id?: string; reason?: string | null; new_title?: string | null }>
  decomposeTask: (taskId: string, board?: string) => Promise<{ ok: boolean; task_id?: string; reason?: string | null; fanout?: boolean; child_ids?: string[]; new_title?: string | null }>
  estimateNew: (input: { title: string; body?: string }) => Promise<TaskEstimate>
  estimateTask: (taskId: string, board?: string) => Promise<TaskEstimate>
  taskLog: (taskId: string, tail?: number, board?: string) => Promise<WorkerLog>
  dispatch: (opts?: { dryRun?: boolean }, board?: string) => Promise<DispatchResult>
  diagnostics: (board?: string) => Promise<BoardDiagnosticsResponse>
  activeWorkers: (board?: string) => Promise<{ workers: ActiveWorker[]; count: number }>
  inspectRun: (runId: number | string, board?: string) => Promise<RunInspect>
  terminateRun: (runId: number | string, reason?: string, board?: string) => Promise<{ ok: boolean }>
  boards: () => Promise<BoardsResponse>
  createBoard: (input: { name: string; slug: string; description?: string; default_workdir?: string | null; project_id?: string | null; project_profile?: string | null }) => Promise<{ board: BoardMeta }>
  updateBoard: (slug: string, patch: { name?: string; description?: string; default_workdir?: string | null; project_id?: string | null; project_profile?: string | null }) => Promise<{ board: BoardMeta }>
  deleteBoard: (slug: string) => Promise<{ result?: unknown; current?: string }>
  exportBoard: (slug: string, suggestedName?: string) => Promise<{ ok: boolean; canceled?: boolean; path?: string; summary?: Record<string, unknown> }>
  importBoard: () => Promise<{ ok: boolean; canceled?: boolean; slug?: string; renamed?: boolean; warnings?: string[] }>
  profiles: () => Promise<{ profiles: KanbanProfile[] }>
  describeProfile: (profileName: string, description: string) => Promise<{ ok: boolean; description?: string }>
  autoDescribeProfile: (profileName: string, overwrite?: boolean) => Promise<{ ok: boolean; description?: string; reason?: string | null }>
  projects: () => Promise<{ projects: KanbanAgentProject[] }>
  getOrchestration: () => Promise<OrchestrationSettings>
  setOrchestration: (settings: Partial<OrchestrationSettings>) => Promise<OrchestrationSettings>
  homeChannels: (taskId?: string, board?: string) => Promise<{ home_channels?: HomeChannel[]; channels?: HomeChannel[] }>
  setHomeSubscribe: (taskId: string, platform: string, subscribe: boolean, board?: string) => Promise<{ ok: boolean }>
  uploadAttachment: (taskId: string, board?: string) => Promise<{ ok: boolean; canceled?: boolean; attachment?: KanbanAttachment }>
  deleteAttachment: (attachmentId: number | string, board?: string) => Promise<{ ok: boolean }>
  saveAttachment: (attachmentId: number | string, suggestedName: string, board?: string) => Promise<{ ok: boolean; canceled?: boolean; path?: string }>
  streamStart: (board?: string, since?: number) => Promise<{ ok: boolean }>
  onEvent: (fn: (frame: KanbanEventFrame) => void) => () => void
}

export interface ColumnMeta {
  label: string
  /** What being in this lane means, in the reader's terms. True to the dispatcher, not to the lane's name. */
  help: string
  /** What an empty lane says when it is a whole column. */
  empty: string
  /** CSS token colour reference, zero colour literals. */
  tone: string
}

export const BOARD_ORDER: KanbanStatus[] = ['triage', 'todo', 'scheduled', 'ready', 'running', 'review', 'blocked', 'done']

export const COLUMN_META: Record<KanbanStatus, ColumnMeta> = {
  triage: { label: 'Triage', help: 'Rough ideas. Hermes writes the plan, splits it if needed, then starts it.', empty: 'No ideas waiting.', tone: 'var(--tx3)' },
  todo: { label: 'Todo', help: 'Waits for other cards. Starts by itself once they are done.', empty: 'Nothing is waiting on other cards.', tone: 'var(--tx2)' },
  scheduled: { label: 'Scheduled', help: 'On hold until its start time, or until you start it.', empty: 'Nothing is on hold.', tone: 'var(--tx3)' },
  ready: { label: 'Ready', help: 'An agent picks these up within a minute.', empty: 'Nothing queued. Cards here start within a minute.', tone: 'var(--g-new)' },
  running: { label: 'Running', help: 'An agent is working on these now.', empty: 'No agent is working.', tone: 'var(--ps)' },
  review: { label: 'Review', help: 'Finished work being checked before it counts as done.', empty: 'Nothing to check.', tone: 'var(--nu)' },
  blocked: { label: 'Blocked', help: 'Stopped until you answer, give access or decide.', empty: 'Nothing needs you.', tone: 'var(--rk)' },
  done: { label: 'Done', help: 'Finished. Cards that waited on these can start.', empty: 'Finished work lands here.', tone: 'var(--ps)' },
  archived: { label: 'Archived', help: 'Off the board, history kept.', empty: 'Nothing archived.', tone: 'var(--tx3)' },
}

/** The board's five columns. Eight equal lanes needed 2,200 px and pushed Blocked off the screen; lanes that belong to
 *  one stage share a column, and every lane keeps Hermes's own name so the user, the CLI and an agent say the same word. */
export const STAGES: { id: string; label: string; lanes: KanbanStatus[] }[] = [
  { id: 'plan', label: 'Plan', lanes: ['triage', 'todo', 'scheduled'] },
  { id: 'ready', label: 'Ready', lanes: ['ready'] },
  { id: 'progress', label: 'In progress', lanes: ['running', 'review'] },
  { id: 'needs', label: 'Needs you', lanes: ['blocked'] },
  { id: 'done', label: 'Done', lanes: ['done'] },
]

export const ACTIVE_FOCUS_COLUMNS = new Set<string>(['ready', 'running', 'blocked', 'review'])
export const DEFAULT_BOARD = 'default'
export const STALE_HEARTBEAT_SECONDS = 120

export function columnMeta(status: string | undefined | null): ColumnMeta {
  const key = typeof status === 'string' && status.trim() ? status.trim() : 'todo'
  return (COLUMN_META as Record<string, ColumnMeta>)[key] ?? { label: key.charAt(0).toUpperCase() + key.slice(1), help: '', empty: 'Empty.', tone: 'var(--tx3)' }
}

/** Moves Hermes accepts from a person (`hermes_cli/kanban_workflow.py`, DEFAULT_WORKFLOW.manual). */
const MANUAL_MOVES: Record<string, string[]> = {
  triage: ['todo', 'ready'],
  todo: ['triage', 'scheduled', 'ready'],
  scheduled: ['triage', 'todo', 'ready'],
  ready: ['triage', 'todo', 'scheduled', 'blocked', 'review', 'done'],
  running: ['triage', 'todo', 'scheduled', 'ready', 'blocked', 'review', 'done'],
  blocked: ['triage', 'todo', 'scheduled', 'ready', 'done'],
  review: ['triage', 'todo', 'ready', 'done'],
  done: ['triage', 'todo', 'ready'],
  archived: ['triage', 'todo', 'ready'],
}

/** Why a card may not be put in a lane, or null when it may. Todo without a parent is refused although Hermes takes it:
 *  the next dispatcher pass promotes such a card to Ready and an agent starts it, the opposite of what the drop meant. */
export function moveRefusal(task: Pick<KanbanTask, 'status' | 'link_counts'>, to: string): string | null {
  const label = (s: string) => columnMeta(s).label
  if (to === task.status) return `It is already in ${label(to)}.`
  if (to === 'archived' || to === 'scheduled') return null
  if (to === 'running') return 'Agents start work themselves. Drop it in Ready to start it.'
  if (to === 'review') return 'A card enters Review when its agent hands in the work.'
  if (to === 'todo' && !task.link_counts?.parents) return 'Todo is for cards that wait on another card. To pause this one, use Scheduled.'
  return MANUAL_MOVES[task.status]?.includes(to) ? null : `A ${label(task.status)} card cannot go straight to ${label(to)}.`
}

/** Parking works from these lanes only; from any other the card takes one step through Todo first. */
export const holdsDirectly = (status: string): boolean => MANUAL_MOVES[status]?.includes('scheduled') ?? false

/** The PATCH that puts a card on hold. The dashboard route has no wake field: Hermes reads the time from this marker. */
export const holdPatch = (wakeAt?: string | null): KanbanTaskPatchInput =>
  ({ status: 'scheduled', block_reason: wakeAt ? `SCHEDULED_UNTIL=${wakeAt}` : 'On hold until started by hand' })

/** Higher runs first in Hermes, so a number alone reads backwards to anyone used to P1 being urgent. */
export const PRIORITIES = [
  { value: 0, label: 'Normal' },
  { value: 1, label: 'Raised' },
  { value: 2, label: 'High' },
  { value: 3, label: 'Urgent' },
]
export const priorityLabel = (p: number): string => PRIORITIES[Math.max(0, Math.min(3, p || 0))].label

const BLOCK_KINDS: Record<string, string> = {
  needs_input: 'Needs your answer',
  capability: 'Needs access or a tool',
  dependency: 'Waits on another card',
  transient: 'Hit a temporary problem',
}

export function formatWhen(epochSec: number, nowSec = Date.now() / 1000): string {
  const at = new Date(epochSec * 1000)
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(nowSec * 1000).setHours(0, 0, 0, 0)) / 86_400_000)
  if (days === 0) return `today ${time}`
  if (days === 1) return `tomorrow ${time}`
  return `${at.toLocaleDateString([], days > 1 && days < 7 ? { weekday: 'short' } : { month: 'short', day: 'numeric' })} ${time}`
}

export interface NoteContext {
  /** `kanban.default_assignee` as the dispatcher reads it. NOT `resolved_default_assignee`, which names the active
   *  profile even when the dispatcher would leave an unassigned card where it is. */
  defaultAgent: string
  autoPlan: boolean
  now: number
}

export interface CardNote {
  text: string
  tone?: 'ps' | 'ng' | 'rk'
  /** The agent's own latest words, when they say something. */
  detail?: string
  /** True when the lane's head already says it, so a board card leaves it out. */
  quiet?: boolean
}

/** What is happening to a card, in one line. The board, the list, the card's own window and `canvas read` all say this. */
export function cardNote(task: KanbanTask, ctx: NoteContext): CardNote {
  const detail = isAdminSummary(task.latest_summary) ? undefined : task.latest_summary!.trim()
  switch (task.status) {
    case 'triage':
      // shortcut: a held card moved out of Triage and back by hand keeps its count and still reads as held; read its events if that matters.
      if ((task.block_recurrences ?? 0) >= 2) return { text: 'Blocked again for the same reason, waiting for you', tone: 'rk', detail }
      return { text: ctx.autoPlan ? 'Hermes plans and starts this next' : 'Waiting for a plan', quiet: true }
    case 'todo': {
      const n = task.link_counts?.parents ?? 0
      return { text: n ? `Waits for ${n} other ${n === 1 ? 'card' : 'cards'}` : 'Moves to Ready within a minute' }
    }
    case 'scheduled': return { text: task.scheduled_until ? `Starts ${formatWhen(task.scheduled_until, ctx.now)}` : 'On hold until you start it' }
    case 'ready': {
      const agent = task.assignee || ctx.defaultAgent
      return agent ? { text: `${agent} starts this next`, quiet: true } : { text: 'No agent, so it will not start', tone: 'ng' }
    }
    case 'running': {
      const beat = task.last_heartbeat_at
      if (beat && ctx.now - beat > STALE_HEARTBEAT_SECONDS) return { text: `No signal for ${formatElapsed(ctx.now - beat)}`, tone: 'ng', detail }
      return { text: `Working for ${formatElapsed(ctx.now - (task.current_run_started_at ?? task.started_at ?? ctx.now))}`, tone: 'ps', detail }
    }
    case 'review': return task.assignee ? { text: 'Being checked', detail, quiet: true } : { text: 'No agent to check it', tone: 'ng', detail }
    case 'blocked': return { text: BLOCK_KINDS[task.block_kind ?? ''] ?? 'Waiting for you', tone: 'rk', detail }
    case 'done': return { text: task.completed_at ? `Finished ${formatAgo(task.completed_at, ctx.now)}` : 'Finished', detail }
    default: return { text: columnMeta(task.status).label, quiet: true }
  }
}

/** Normalizes Hermes's wire shape (`columns: [{ name, tasks }]`) into `{ status, count, tasks }`. */
export function normalizeBoard(raw: KanbanBoard | null | undefined): KanbanBoard | null {
  if (!raw || typeof raw !== 'object') return null
  const cols: KanbanColumn[] = Array.isArray(raw.columns)
    ? raw.columns
        .map(c => {
          const status = (typeof c?.status === 'string' && c.status) || (typeof c?.name === 'string' && c.name) || ''
          if (!status) return null
          const tasks = Array.isArray(c.tasks) ? c.tasks : []
          return { status, name: status, count: tasks.length, tasks } as KanbanColumn
        })
        .filter((c): c is KanbanColumn => c !== null)
    : []
  return {
    ...raw,
    columns: cols,
    tenants: Array.isArray(raw.tenants) ? raw.tenants : [],
    assignees: Array.isArray(raw.assignees) ? raw.assignees : [],
  }
}

export function shortId(id: string): string {
  return id.replace(/^t_/, '').slice(0, 6)
}

export function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${m % 60}m`
  const d = Math.floor(h / 24)
  return `${d}d ${h % 24}h`
}

export function formatAgo(epochSec?: number | null, nowSec = Date.now() / 1000): string {
  if (!epochSec || !Number.isFinite(epochSec)) return ''
  const diff = Math.max(0, Math.floor(nowSec - epochSec))
  if (diff < 15) return 'just now'
  if (diff < 60) return `${diff}s ago`
  const m = Math.floor(diff / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.floor(h / 24)
  return `${d}d ago`
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Housekeeping lines Hermes stores as a run's summary; they say nothing about the work. */
export function isAdminSummary(summary?: string | null): boolean {
  return /^(|claimed|reclaimed|released|marked done by hand|approved by hand|on hold until started by hand|scheduled_until=.*|status changed to \w+ \(dashboard\/direct\))$/i.test((summary ?? '').trim())
}

/** Hermes refuses to finish a card that records no outcome. The agent's own last words are that outcome; sending anything
 *  else would replace them as the result the card shows. On a blocked card they are its question, which is no outcome. */
export function outcome(task: Pick<KanbanTask, 'status' | 'latest_summary'>, otherwise: string): string {
  return task.status === 'blocked' || isAdminSummary(task.latest_summary) ? otherwise : (task.latest_summary ?? '').trim()
}

export function errorDetail(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Request failed')
  const cleaned = raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, '').trim()
  const jsonStart = cleaned.indexOf('{')
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(cleaned.slice(jsonStart)) as { detail?: unknown; error?: unknown }
      if (typeof parsed.detail === 'string' && parsed.detail.trim()) return parsed.detail.trim()
      if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error.trim()
    } catch { /* fall through */ }
  }
  return cleaned || 'Request failed'
}

export function overridePatch(next: TaskModelOverride): Partial<KanbanTaskPatchInput> {
  const out: Partial<KanbanTaskPatchInput> = {}
  if (next.model) {
    out.model_override = next.model
    out.provider_override = next.provider ?? null
  } else {
    out.clear_model_override = true
  }
  if (next.effort) out.reasoning_effort = next.effort
  else out.clear_reasoning_effort = true
  return out
}

export function overrideCreateFields(next: TaskModelOverride): Partial<KanbanTaskCreateInput> {
  const out: Partial<KanbanTaskCreateInput> = {}
  if (next.model) {
    out.model_override = next.model
    if (next.provider) out.provider_override = next.provider
  }
  if (next.effort) out.reasoning_effort = next.effort
  return out
}

/** Events about a worker's process rather than its work. Shown, they bury the history of a long run. */
export const QUIET_EVENTS = new Set(['heartbeat', 'claim_extended', 'pid_alive', 'worker_registered', 'owner_admitted', 'worker_bound', 'worker_result', 'tip_scratch_workspace'])

export function eventProse(ev: KanbanEvent): string {
  const p = ev.payload ?? {}
  const str = (k: string) => (typeof p[k] === 'string' ? (p[k] as string).trim() : '')
  const lane = (k: string) => (str(k) ? columnMeta(str(k)).label : '')
  const why = (k = 'reason') => (str(k) ? `: ${str(k).slice(0, 160)}` : '')
  const missing = Array.isArray(p.missing_artifacts) && p.missing_artifacts.length ? ` (file not found: ${p.missing_artifacts.join(', ')})` : ''
  switch (ev.kind) {
    case 'created': return `Created${lane('status') ? ` in ${lane('status')}` : ''}${str('by') ? ` by ${str('by')}` : ''}`
    case 'status': return `Moved to ${lane('status') || 'another lane'}${str('reason') === 'parent_reopened' ? ' because a card it waits on was reopened' : why()}`
    case 'assigned': return str('assignee') ? `Assigned to ${str('assignee')}` : 'Agent removed'
    case 'claimed': return str('source_status') === 'review' ? 'A reviewer picked it up' : 'An agent picked it up'
    case 'spawned': return 'Agent started'
    case 'completed': return `Finished${why('summary')}${missing}`
    case 'blocked': return str('reason') === 'initial_status' ? 'Created on hold, waiting for a go-ahead' : `Blocked${why()}`
    case 'unblocked': return `Unblocked${lane('status') ? `, back to ${lane('status')}` : ''}`
    case 'block_loop_detected': return `Blocked again for the same reason, so it went back to Triage${why()}`
    case 'dependency_wait': return 'Waits for another card'
    case 'review_requested': return `Handed in for review${str('reviewer') ? ` by ${str('reviewer')}` : ''}${missing}`
    case 'changes_requested': return `Reviewer asked for changes${why()}`
    case 'review_reopened': return 'Sent back for changes'
    case 'crashed': return `Agent crashed${why('error')}`
    case 'timed_out': return 'Agent ran out of time'
    case 'gave_up': return `Stopped after too many failures${why('error')}`
    case 'reclaimed': return `Taken back from its agent${why()}`
    case 'scheduled': return typeof p.scheduled_until === 'number' ? `On hold until ${formatWhen(p.scheduled_until)}` : 'Put on hold'
    case 'promoted':
    case 'promoted_manual': return 'Moved to Ready'
    case 'reprioritized': return `Priority set to ${priorityLabel(Number(p.priority))}`
    case 'commented': return `Note from ${str('author') || 'someone'}`
    case 'decomposed': return `Split into ${Array.isArray(p.child_ids) ? p.child_ids.length : 'several'} cards`
    case 'specified': return 'Plan written by Hermes'
    case 'attached': return `File added${why('filename')}`
    case 'attachment_removed': return `File removed${why('filename')}`
    case 'edited': return 'Details changed'
    case 'completion_blocked_empty_result': return 'Could not finish: no result was given'
    case 'linked': return 'Linked to another card'
    case 'unlinked': return 'Link removed'
    default: return `${ev.kind.charAt(0).toUpperCase()}${ev.kind.slice(1).replace(/_/g, ' ')}${why()}`
  }
}

export type KanbanSort = 'dispatch' | 'priority' | 'newest' | 'oldest'

export interface KanbanFilters {
  search: string
  assignee: string
  tenant: string
  archived: boolean
  focusActive: boolean
  sort: KanbanSort
}

export const DEFAULT_KANBAN_FILTERS: KanbanFilters = {
  search: '',
  assignee: '',
  tenant: '',
  archived: false,
  focusActive: false,
  sort: 'dispatch',
}

export function sortTasks(tasks: KanbanTask[], sort: KanbanSort): KanbanTask[] {
  if (sort === 'dispatch') return tasks
  const list = [...tasks]
  if (sort === 'priority') {
    list.sort((a, b) => (b.priority - a.priority) || (a.created_at - b.created_at))
  } else if (sort === 'newest') {
    list.sort((a, b) => (b.created_at - a.created_at))
  } else if (sort === 'oldest') {
    list.sort((a, b) => (a.created_at - b.created_at))
  }
  return list
}

export function filterAndSortBoard(board: KanbanBoard | null, filters: KanbanFilters): KanbanColumn[] {
  const norm = normalizeBoard(board)
  if (!norm) return []
  const q = filters.search.trim().toLowerCase()
  const byStatus = new Map<string, KanbanColumn>()
  for (const col of norm.columns) byStatus.set(col.status, col)

  const statuses: string[] = [...BOARD_ORDER]
  if (filters.archived) statuses.push('archived')
  for (const col of norm.columns) {
    if (col.status && !statuses.includes(col.status) && (col.status !== 'archived' || filters.archived)) {
      statuses.push(col.status)
    }
  }

  return statuses
    .filter(status => !filters.focusActive || ACTIVE_FOCUS_COLUMNS.has(status))
    .map(status => {
      const src = byStatus.get(status)?.tasks ?? []
      const filtered = src.filter(t => {
        if (filters.assignee) {
          if (filters.assignee === '__unassigned__') {
            if (t.assignee) return false
          } else if (t.assignee !== filters.assignee) {
            return false
          }
        }
        if (filters.tenant && (t.tenant ?? '') !== filters.tenant) return false
        if (q) {
          const hay = `${t.id} ${shortId(t.id)} ${t.title} ${t.body ?? ''} ${t.latest_summary ?? ''} ${t.assignee ?? ''} ${t.tenant ?? ''}`.toLowerCase()
          if (!hay.includes(q)) return false
        }
        return true
      })
      const sorted = sortTasks(filtered, filters.sort)
      return { status, count: sorted.length, tasks: sorted }
    })
}

export function moveCardOptimistic(board: KanbanBoard, taskId: string, toStatus: string): KanbanBoard {
  let moved: KanbanTask | null = null
  const stripped = board.columns.map(col => {
    const rest = col.tasks.filter(t => {
      if (t.id === taskId) { moved = { ...t, status: toStatus }; return false }
      return true
    })
    return rest.length === col.tasks.length ? col : { ...col, tasks: rest, count: rest.length }
  })
  if (!moved) return board
  let placed = false
  const columns = stripped.map(col => {
    if (col.status !== toStatus) return col
    placed = true
    const next = [moved!, ...col.tasks]
    return { ...col, tasks: next, count: next.length }
  })
  if (!placed) columns.push({ status: toStatus, count: 1, tasks: [moved] })
  return { ...board, columns }
}

export function removeCardOptimistic(board: KanbanBoard, taskId: string): KanbanBoard {
  return {
    ...board,
    columns: board.columns.map(col => {
      const rest = col.tasks.filter(t => t.id !== taskId)
      return rest.length === col.tasks.length ? col : { ...col, tasks: rest, count: rest.length }
    }),
  }
}

export interface KanbanCounts {
  total: number
  running: number
  ready: number
  blocked: number
  review: number
  warnings: number
}

export function computeBoardCounts(board: KanbanBoard | null): KanbanCounts {
  const out: KanbanCounts = { total: 0, running: 0, ready: 0, blocked: 0, review: 0, warnings: 0 }
  const norm = normalizeBoard(board)
  if (!norm) return out
  for (const col of norm.columns) {
    if (col.status === 'archived') continue
    const n = col.tasks.length
    out.total += n
    if (col.status === 'running') out.running += n
    else if (col.status === 'ready') out.ready += n
    else if (col.status === 'blocked') out.blocked += n
    else if (col.status === 'review') out.review += n
    for (const t of col.tasks) {
      if (t.warnings && t.warnings.count > 0) out.warnings += t.warnings.count
    }
  }
  return out
}

export const TERMINAL_NOTIFY_KINDS: Record<string, { tone: 'ok' | 'warn' | 'err'; title: string }> = {
  completed: { tone: 'ok', title: 'Finished' },
  blocked: { tone: 'warn', title: 'Needs you' },
  block_loop_detected: { tone: 'warn', title: 'Blocked again' },
  timed_out: { tone: 'warn', title: 'Ran out of time' },
  crashed: { tone: 'err', title: 'Agent crashed' },
  gave_up: { tone: 'err', title: 'Gave up after repeated failures' },
}

export function slugifyBoardName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
}

/** What a session agent gets from `canvas read` on the Kanban tab: the view on screen, each card with the same note
 *  the card shows, and the open card in full, so "this card" needs no second call. */
export function formatKanbanReadSummary(opts: {
  boardSlug: string
  boardMeta?: BoardMeta | null
  board: KanbanBoard | null
  filters: KanbanFilters
  openTaskId: string | null
  openDetail?: KanbanTaskDetail | null
  selectedIds?: readonly string[]
  streamState: string
  notes: NoteContext
}): string {
  const { boardSlug, boardMeta, board, filters, openTaskId, openDetail, selectedIds = [], streamState, notes } = opts
  const lines: string[] = []
  const name = boardMeta?.name ? `${boardMeta.name} (${boardSlug})` : boardSlug || DEFAULT_BOARD
  lines.push(`Kanban tab, board: ${name} | live updates: ${streamState === 'live' ? 'on' : 'off'}`)
  if (boardMeta?.project_name) lines.push(`Project: ${boardMeta.project_name} (${boardMeta.project_profile ?? 'default'})`)
  if (boardMeta?.default_workdir) lines.push(`Workdir: ${boardMeta.default_workdir}`)
  const shown = activeFilters(filters)
  if (shown.length) lines.push(`Filtered view, other cards are hidden: ${shown.map(f => f.text).join(', ')}`)
  if (selectedIds.length) lines.push(`Selected in UI: ${selectedIds.join(', ')}`)
  if (openTaskId) lines.push(`Open card: ${openTaskId}`)
  if (!board) return [...lines, 'The board has not loaded yet.'].join('\n')

  const cols = filterAndSortBoard(board, filters)
  lines.push(`Lanes: ${cols.map(c => `${c.status}:${c.count}`).join('  ')}`)
  if (!cols.some(c => c.count)) lines.push(shown.length ? 'No card matches the filter.' : 'The board is empty.')
  for (const col of cols) {
    if (!col.count) continue
    lines.push('', `[${col.status}]`)
    for (const t of col.tasks.slice(0, 15)) {
      const bits = [t.id, t.assignee ? `@${t.assignee}` : 'no agent']
      if (t.priority > 0) bits.push(priorityLabel(t.priority).toLowerCase())
      if (t.tenant) bits.push(`#${t.tenant}`)
      if (t.progress?.total) bits.push(`${t.progress.done}/${t.progress.total} parts done`)
      if (t.warnings?.count) bits.push(`${t.warnings.count} problems`)
      const note = cardNote(t, notes)
      lines.push(`- ${t.title} (${bits.join(', ')}): ${note.text}${note.detail ? `. ${note.detail.slice(0, 160)}` : ''}`)
    }
    if (col.tasks.length > 15) lines.push(`  and ${col.tasks.length - 15} more; list them with hermes kanban --board ${boardSlug} list --status ${col.status}`)
  }
  if (openDetail) lines.push('', '[open card in full]', formatTaskForChat(openDetail, boardSlug))
  return lines.join('\n')
}

/** The filters in force, as removable chips for the user and as text for an agent. */
export function activeFilters(f: KanbanFilters): { key: keyof KanbanFilters; text: string }[] {
  const out: { key: keyof KanbanFilters; text: string }[] = []
  if (f.search.trim()) out.push({ key: 'search', text: `"${f.search.trim()}"` })
  if (f.assignee) out.push({ key: 'assignee', text: f.assignee === '__unassigned__' ? 'no agent' : `@${f.assignee}` })
  if (f.tenant) out.push({ key: 'tenant', text: `#${f.tenant}` })
  if (f.focusActive) out.push({ key: 'focusActive', text: 'active work only' })
  return out
}

/** One card as a brief: what "Discuss with Hermes" puts in the message field, and what `canvas read` adds for an open card. */
export function formatTaskForChat(detail: KanbanTaskDetail, boardSlug: string): string {
  const { task } = detail
  const lines = [
    `Kanban card \`${task.id}\` on board \`${boardSlug || DEFAULT_BOARD}\``,
    `**${task.title}**`,
    `Lane: ${task.status} | Agent: ${task.assignee ?? 'none'} | Priority: ${priorityLabel(task.priority)}`,
  ]
  if (task.workspace_path) lines.push(`Workspace: ${task.workspace_path}`)
  const link = (id: string) => { const t = detail.link_tasks?.find(x => x.id === id); return `${id}${t ? ` ${t.title} [${t.status}]` : ''}` }
  if (detail.links?.parents?.length) lines.push(`Waits on: ${detail.links.parents.map(link).join('; ')}`)
  if (detail.links?.children?.length) lines.push(`Holds up: ${detail.links.children.map(link).join('; ')}`)
  if (task.body?.trim()) lines.push('', task.body.trim().slice(0, 1200))
  if (task.diagnostics?.length) lines.push('', 'Problems:', ...task.diagnostics.slice(0, 4).map(d => `- [${d.severity}] ${d.title}: ${d.detail}`))
  if (!isAdminSummary(task.latest_summary)) lines.push('', `Latest from the agent: ${task.latest_summary!.trim().slice(0, 600)}`)
  if (detail.comments?.length) lines.push('', 'Last notes:', ...detail.comments.slice(-3).map(c => `- ${c.author}: ${c.body.trim().slice(0, 400)}`))
  if (task.result?.trim()) lines.push('', 'Result:', task.result.trim().slice(0, 600))
  return lines.join('\n')
}
