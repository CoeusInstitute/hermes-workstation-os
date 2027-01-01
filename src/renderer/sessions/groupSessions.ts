import { isPeerNoiseSession, parsePeerEnvelope, peerDisplayTitle } from '../../shared/peerJobs'

export interface SessionRow {
  session_id: string; title: string; source: string; model: string; message_count: number
  running: boolean; pinned?: boolean; started_at: number; last_active_at?: number
  preview?: string; last_reply?: string; cwd?: string
  /** Hermes's own read state, shared by every device: `last_read_at` is null for a conversation no one marked yet, 0 for one marked unread by hand. Absent on another machine's rows. */
  unread?: boolean; last_read_at?: number | null
  /** Set by the store: the gateway owns this session right now (it came from the live list). */
  live?: boolean
  /** Set by the store: how many sub-agents are working for this session right now. Its own turn may be over. */
  subs?: number
  /** Set by the store: what each running background process of this conversation runs. They outlive the turn that started them. */
  background?: string[]
  /** Peer origin extracted from the first peer message (`from=<name>`). */
  peerFrom?: string
  /** Unwrapped first user prompt body for fallback peer titles. */
  peerBody?: string
  /** True when the peer session is a health check or benchmark ping. */
  peerNoise?: boolean
}
/** `key` is unique within one grouping (it keys the fold state); `hint` is a tooltip for the heading (a folder's whole path). */
export interface SessionGroup { key: string; label: string; rows: SessionRow[]; hint?: string }

export type ListOrder = 'active' | 'created' | 'messages' | 'cost' | 'manual'
export type ListGroup = 'date' | 'folder' | 'source' | 'project' | 'none'
/** One Hermes project (non-archived): its name and the sessions the gateway assigned to it. */
export interface ProjectChoice { id: string; label: string; hint?: string; archived?: boolean; sessionIds?: readonly string[] }
/** The statuses of native Desktop's filter that this window can decide from the list alone (its `draft` is a session with no turn yet: not listed here). */
export type StatusId = 'needs' | 'running' | 'unread' | 'idle'
export const STATUSES: readonly StatusId[] = ['needs', 'running', 'unread', 'idle']
/** What the session list shows and how: one stored object (`hermes-workstation:v1:session-list`). `status` and `folders` are empty for "any"; a folder is the key `folderGroup` makes of a working folder. */
export interface ListPrefs { order: ListOrder; group: ListGroup; status: StatusId[]; folders: string[]; cron: boolean }
export const DEFAULT_PREFS: ListPrefs = { order: 'active', group: 'date', status: [], folders: [], cron: false }
const ORDERS: readonly string[] = ['active', 'created', 'messages', 'cost', 'manual']
const GROUPS: readonly string[] = ['date', 'folder', 'source', 'project', 'none']

/** The stored text as preferences: each field that is missing or not a known value falls back to its default, so an old or edited value never breaks the list. */
export function parsePrefs(raw: string | null | undefined): ListPrefs {
  let o: Record<string, unknown> = {}
  try { const j = JSON.parse(raw ?? ''); if (j && typeof j === 'object') o = j } catch { /* unreadable: defaults */ }
  const d = DEFAULT_PREFS
  return {
    order: ORDERS.includes(o.order as string) ? (o.order as ListOrder) : d.order,
    group: GROUPS.includes(o.group as string) ? (o.group as ListGroup) : d.group,
    // Before revision 36 the only status filter was a boolean `running`: it still reads as Status Running.
    status: Array.isArray(o.status) ? STATUSES.filter(id => (o.status as unknown[]).includes(id)) : o.running === true ? ['running'] : d.status,
    folders: Array.isArray(o.folders) ? o.folders.filter((f): f is string => typeof f === 'string') : d.folders,
    cron: typeof o.cron === 'boolean' ? o.cron : d.cron
  }
}
export const prefsChanged = (p: ListPrefs) => (Object.keys(DEFAULT_PREFS) as Array<keyof ListPrefs>).some(k => JSON.stringify(p[k]) !== JSON.stringify(DEFAULT_PREFS[k]))
export const STATUS_NAMES: Record<StatusId, string> = { needs: 'Needs you', running: 'Running', unread: 'Unread', idle: 'Idle' }
/** The narrowing filters in words, for the Filter button's tooltip: "Running or Unread, 2 folders". */
export const filterSummary = (p: Pick<ListPrefs, 'status' | 'folders'>): string =>
  [p.status.map(id => STATUS_NAMES[id]).join(' or '), p.folders.length ? `${p.folders.length} ${p.folders.length === 1 ? 'folder' : 'folders'}` : ''].filter(Boolean).join(', ')

/** A group with more than this many rows shows its first ones and a "Show N more" row. */
export const GROUP_CAP = 30
export const capRows = (rows: SessionRow[], open: boolean): SessionRow[] => (open || rows.length <= GROUP_CAP ? rows : rows.slice(0, GROUP_CAP))

const DAY = 86_400
const lastActive = (r: SessionRow) => r.last_active_at ?? r.started_at
const ORDER_KEY: Record<Exclude<ListOrder, 'cost' | 'manual'>, (r: SessionRow) => number> = { active: lastActive, created: r => r.started_at, messages: r => r.message_count }

const SOURCE_NAMES: Record<string, string> = {
  gui: 'Desktop & Workstation', local: 'Desktop & Workstation', desktop: 'Desktop & Workstation',
  cli: 'Command line', tui: 'Command line', cron: 'Scheduled runs', tool: 'Sub-agents'
}
/** Where a session was started, as one group: this window and native Desktop both create sessions as `gui` and store them as `local`. */
function sourceGroup(source: string | undefined): { key: string; label: string } {
  const id = (source ?? '').trim().toLowerCase()
  if (!id) return { key: '', label: 'Other' }
  const label = SOURCE_NAMES[id] ?? id.replace(/[_-]+/g, ' ').replace(/^\w/, c => c.toUpperCase())
  return { key: label, label }
}

/** A session's working folder as one group: its last path segment is the heading and the whole path the hover. */
function folderGroup(cwd: string | undefined): { key: string; label: string; hint?: string } {
  const path = (cwd ?? '').trim()
  if (!path) return { key: '', label: 'No folder' }
  const trimmed = path.replace(/[\\/]+$/, '')
  return { key: trimmed.replace(/\\/g, '/').toLowerCase(), label: trimmed.split(/[\\/]/).pop() || path, hint: path }
}

/** Your own order: one array of session ids, kept apart from the preferences so Reset (which only puts Order back to Last active) leaves it alone. */
export const MAX_MANUAL = 500
const cleanIds = (ids: unknown): string[] => (Array.isArray(ids) ? [...new Set(ids.filter((i): i is string => typeof i === 'string' && i !== ''))] : []).slice(0, MAX_MANUAL)
/** The stored text as an order: anything but a list of ids is no order, a repeated id counts once, and no more than MAX_MANUAL are kept. */
export function parseOrder(raw: string | null | undefined): string[] { try { return cleanIds(JSON.parse(raw ?? '')) } catch { return [] } }
/** Drop the ids of sessions that no longer exist. An empty list is a failed or empty load, not proof that nothing exists: it prunes nothing. */
export const pruneOrder = (ids: string[], rows: SessionRow[]): string[] => { if (!rows.length) return ids; const have = new Set(rows.map(r => r.session_id)); return cleanIds(ids.filter(i => have.has(i))) }
/** Where a row stands in the manual order. A session that is not in it (a new one) stands before every other, newest activity first. */
const manualBy = (order: string[]) => {
  const at = new Map(order.map((id, i) => [id, i] as const))
  return (a: SessionRow, b: SessionRow) => (at.get(a.session_id) ?? -1) - (at.get(b.session_id) ?? -1) || lastActive(b) - lastActive(a)
}
export const applyManual = (rows: SessionRow[], order: string[]): SessionRow[] => [...rows].sort(manualBy(order))
/** Move `id` next to `target` (before it, or after it) among the rows on screen, and fold the result into the stored order. The ids the screen does not
 *  show (hidden by a filter, or not on screen) keep their own slots. `visible` is the screen's order, all groups in turn; `stored` the saved one. */
export function moveInOrder(stored: string[], visible: string[], id: string, target: string, after = false): string[] {
  if (id === target || !visible.includes(id) || !visible.includes(target)) return cleanIds(stored)
  const next = visible.filter(v => v !== id)
  next.splice(next.indexOf(target) + (after ? 1 : 0), 0, id)
  const shown = new Set(visible)
  // Rows the order does not know yet stand first, as `applyManual` shows them.
  const kept = cleanIds(stored)
  const base = [...visible.filter(v => !kept.includes(v)), ...kept]
  let i = 0
  return cleanIds(base.map(v => (shown.has(v) ? next[i++] : v)))
}
/** What a drop does: the new stored order, or null when the row would stay where it is. A drag while another order is chosen starts the manual order from the order on
 *  screen (as native Desktop does), so nothing jumps; the rows not on screen then follow, newest first. */
export function reorderSessions(o: { rows: SessionRow[]; visible: string[]; manualOn: boolean; stored: string[]; id: string; target: string; after: boolean }): string[] | null {
  if (moveInOrder([], o.visible, o.id, o.target, o.after).join() === o.visible.join()) return null
  const shown = new Set(o.visible)
  const base = o.manualOn ? o.stored : applyManual(o.rows.filter(r => !shown.has(r.session_id)), []).map(r => r.session_id)
  return moveInOrder(base, o.visible, o.id, o.target, o.after)
}
/** How far the list scrolls by itself for a drag at `y` (px, up is negative): nothing in the middle, faster the nearer the edge. */
export const edgeScroll = (y: number, top: number, bottom: number, edge = 40, max = 14): number =>
  y < top + edge ? -Math.ceil(Math.min(1, (top + edge - y) / edge) * max) : y > bottom - edge ? Math.ceil(Math.min(1, (y - (bottom - edge)) / edge) * max) : 0
/** The place Alt+ArrowUp / Alt+ArrowDown moves a row to: next to its neighbour in the same group. null at the edge of the group. */
export const stepTarget = (groupIds: string[], id: string, dir: -1 | 1): { target: string; after: boolean } | null => {
  const at = groupIds.indexOf(id)
  const target = at < 0 ? undefined : groupIds[at + dir]
  return target === undefined ? null : { target, after: dir === 1 }
}

/** Two folders can end in the same name (eight are called docs): the parent folder tells them apart. */
function tellApart(groups: Array<{ label: string; hint?: string }>): void {
  const same = new Map<string, number>()
  for (const g of groups) same.set(g.label, (same.get(g.label) ?? 0) + 1)
  for (const g of groups) if (g.hint && same.get(g.label)! > 1) g.label = `${g.label} · ${g.hint.replace(/[\\/]+$/, '').split(/[\\/]/).slice(-2, -1)[0] ?? ''}`.replace(/ · $/, '')
}

/** The values of the Project filter: the working folders of these rows, most sessions first, sessions without a folder last. */
export interface FolderChoice { key: string; label: string; hint?: string; count: number }
export function folderChoices(rows: SessionRow[]): FolderChoice[] {
  const by = new Map<string, FolderChoice>()
  for (const r of rows) {
    const f = folderGroup(r.cwd)
    const c = by.get(f.key) ?? { ...f, count: 0 }
    c.count++
    by.set(f.key, c)
  }
  const out = [...by.values()].sort((a, b) => Number(a.key === '') - Number(b.key === '') || b.count - a.count || a.label.localeCompare(b.label))
  tellApart(out)
  return out
}
/** A stored folder that no loaded row has any more narrows nothing: it would hide every row with no way to see why. */
export const liveFolders = (folders: string[], rows: SessionRow[]): string[] => { const have = new Set(rows.map(r => folderGroup(r.cwd).key)); return folders.filter(f => have.has(f)) }

/** The sessions waiting for an answer: the watched ones whose turn holds a question or approval, and the open one when its own does. */
export const needsYou = (watchedAsking: string[], open: string | null, openAsking: boolean): Set<string> => new Set([...watchedAsking, ...(open && openAsking ? [open] : [])])

/** What counts as read: the open conversation and those open beside it. `seen` is the message count last looked at, per session. */
export const seenNow = (rows: SessionRow[], seen: Record<string, number>, viewing: ReadonlySet<string>, truncated = false): Record<string, number> | null => {
  const fresh = rows.filter(r => viewing.has(r.session_id) && seen[r.session_id] !== r.message_count)
  const live = new Set(rows.map(r => r.session_id))
  // A list at its cap proves nothing is gone, and no list at all proves nothing either; otherwise a deleted session's mark goes at the next look, not only when something else is new.
  const stale = !truncated && rows.length > 0 && Object.keys(seen).some(id => !live.has(id))
  if (!fresh.length && !stale) return null
  const kept = Object.entries(seen).filter(([id]) => truncated || live.has(id)).slice(-499) // pruned so localStorage stays bounded
  return { ...Object.fromEntries(kept), ...Object.fromEntries(fresh.map(r => [r.session_id, r.message_count])) }
}
/** Hermes keeps this row's read state; without it only this window's own message counts say what was read. */
export const readShared = (r: SessionRow): boolean => typeof r.last_read_at === 'number'
/** Rows with messages added since they were last looked at, on any device, other than the ones being looked at now. */
export const unreadOf = (rows: SessionRow[], seen: Record<string, number>, viewing: ReadonlySet<string>): Set<string> =>
  new Set(rows.filter(r => !viewing.has(r.session_id) && (readShared(r) ? r.unread === true : seen[r.session_id] !== undefined && r.message_count > seen[r.session_id])).map(r => r.session_id))
/** The rows being looked at that Hermes should hear were read. `before` is what was on screen already: a conversation marked unread by hand elsewhere
 *  stays so until it is opened again. `told` keeps the state each row was last reported at, so a list older than the write is not answered with another. */
export function toMarkRead(rows: SessionRow[], viewing: ReadonlySet<string>, before: ReadonlySet<string>, told: Map<string, string>): SessionRow[] {
  return rows.filter(r => {
    const id = r.session_id
    if (readShared(r) && !r.unread) told.delete(id)
    const due = r.last_read_at === null ? r.source === 'local' && r.message_count > 0 : readShared(r) && r.unread === true && (r.last_read_at !== 0 || !before.has(id))
    const state = `${r.last_read_at}:${r.message_count}`
    if (!due || !viewing.has(id) || r.running || told.get(id) === state) return false
    told.set(id, state)
    return true
  })
}

/** What a row is, as one status, in Desktop's order of priority: a question waiting, then at work (its own turn or sub-agents), then unread,
 *  then a background process still running, else idle. */
export interface Marks { needs?: ReadonlySet<string>; unread?: ReadonlySet<string> }
export const statusOf = (r: SessionRow, m: Marks): StatusId => (m.needs?.has(r.session_id) ? 'needs' : r.running || r.subs ? 'running' : m.unread?.has(r.session_id) ? 'unread' : r.background ? 'running' : 'idle')

export type SessionDotState = 'alert' | 'error' | 'working' | 'done' | 'idle'
/** Status dot state for a sidebar session row: red for alert/error, pulsing blue while a model or a background process works, green when done and not yet selected, else idle. */
export function sessionDotState(input: { alert: boolean; errored: boolean; working: boolean; done: boolean }): SessionDotState {
  if (input.alert) return 'alert'
  if (input.errored) return 'error'
  if (input.working) return 'working'
  if (input.done) return 'done'
  return 'idle'
}
export interface Filters extends Marks { statuses?: StatusId[]; folders?: string[] }
/** The Status and Project filters: several values of one filter are alternatives, the two filters both have to hold. Pinned rows are filtered too. */
export const matchesFilters = (r: SessionRow, f: Filters): boolean =>
  (!f.statuses?.length || f.statuses.includes(statusOf(r, f)) || Boolean(r.background && f.statuses.includes('running'))) && (!f.folders?.length || f.folders.includes(folderGroup(r.cwd).key))
/** What a row is called: its title, else the start of its first message. Hermes cuts that preview at 60 characters, which can leave the workstation tag open, so the tag is dropped from its first bracket on. */
export const rowLabel = (r: { title?: string; preview?: string; source?: string; peerFrom?: string; peerBody?: string }): string => {
  if (r.source === 'api_server' || /^\[PEERLINK\b/i.test(r.preview ?? '') || /^\[PEERLINK\b/i.test(r.title ?? '')) {
    return peerDisplayTitle({ title: r.title, preview: r.preview, firstMessage: r.peerBody, peerFrom: r.peerFrom })
  }
  return r.title || (r.preview ?? '').replace(/\s*\[workstation-ui:[\s\S]*$/, '')
}
const isNoisePeer = (r: SessionRow): boolean =>
  r.source === 'api_server' && (r.peerNoise ?? isPeerNoiseSession({ title: r.title, preview: r.preview, firstMessage: r.peerBody }))
const matchesQuery = (r: SessionRow, query: string | undefined): boolean =>
  !query || `${r.title ?? ''} ${rowLabel(r)} ${r.peerFrom ?? ''} ${r.model ?? ''} ${r.session_id}`.toLowerCase().includes(query.trim().toLowerCase())
/** How many rows the list would show but for the Status and Project filters (scheduled runs and the search are not counted: they are their own switches). */
export const hiddenByFilters = (rows: SessionRow[], o: Filters & { includeCron?: boolean; query?: string }): number =>
  rows.filter(r => (o.includeCron || r.source !== 'cron') && !isNoisePeer(r) && matchesQuery(r, o.query) && !matchesFilters(r, o)).length

/** The gateway serves the sidebar as two lists (live and stored) that do not overlap by design; live wins on a clash. */
export function mergeSessions(live: SessionRow[], stored: SessionRow[]): SessionRow[] {
  const seen = new Set<string>()
  const out: SessionRow[] = []
  for (const [rows, isLive] of [[live, true], [stored, false]] as const) {
    for (const r of rows) {
      if (seen.has(r.session_id)) continue
      seen.add(r.session_id)
      out.push({ ...r, live: isLive })
    }
  }
  return out
}

/** Pinned rows first, then the rest grouped (`opts.group`, by date by default) and ordered (`opts.order`, last active by default).
 *  Date buckets follow the order's own clock: created sessions are bucketed by when they began, the others by their last activity. */
export function groupSessions(rows: SessionRow[], nowSeconds: number, opts: Filters & { includeCron?: boolean; query?: string; order?: ListOrder; group?: ListGroup; costs?: Record<string, number>; manual?: string[]; projects?: readonly ProjectChoice[] } = {}): SessionGroup[] {
  const order = opts.order ?? 'active'
  const byFigure = order === 'messages' || order === 'cost' || order === 'manual'
  // A ranking by a figure (or your own order) cut up by date dividers is not a ranking: it runs through one list, as in native Desktop.
  const group = byFigure && (opts.group ?? 'date') === 'date' ? 'none' : opts.group ?? 'date'
  const rank = order === 'cost' ? (r: SessionRow) => opts.costs?.[r.session_id] ?? 0 : order === 'manual' ? () => 0 : ORDER_KEY[order]
  const midnight = new Date(nowSeconds * 1000)
  midnight.setHours(0, 0, 0, 0)
  const today = midnight.getTime() / 1000
  // shortcut: fixed 24 h days, so a row within an hour of midnight can land one bucket off on the two DST days a year.
  const weekStart = today - ((midnight.getDay() + 6) % 7) * DAY // Monday
  const stamp = order === 'created' ? (r: SessionRow) => r.started_at : lastActive
  const buckets: Array<[string, (r: SessionRow) => boolean]> = [
    ['PINNED', r => Boolean(r.pinned)],
    ['TODAY', r => stamp(r) >= today],
    ['YESTERDAY', r => stamp(r) >= today - DAY],
    ['EARLIER THIS WEEK', r => stamp(r) >= weekStart],
    ['LAST WEEK', r => stamp(r) >= weekStart - 7 * DAY],
    ['OLDER', () => true]
  ]
  const pinned: SessionGroup = { key: 'PINNED', label: 'PINNED', rows: [] }
  const dated: SessionGroup[] = buckets.slice(1).map(([label]) => ({ key: label, label, rows: [] }))
  const named = new Map<string, SessionGroup>()
  const projectList = group === 'project' ? (opts.projects ?? []).filter(p => p.id && !p.archived) : []
  const projectIds = new Set(projectList.map(p => p.id))
  const projectBySession = new Map<string, ProjectChoice>()
  if (group === 'project') {
    for (const p of projectList) for (const id of p.sessionIds ?? []) if (!projectBySession.has(id)) projectBySession.set(id, p)
    for (const p of projectList) named.set(p.id, { key: p.id, label: p.label || 'Project', ...(p.hint ? { hint: p.hint } : {}), rows: [] })
  }
  for (const r of rows) {
    if (!opts.includeCron && r.source === 'cron') continue
    if (!r.pinned && r.source === 'api_server') continue
    if (!matchesFilters(r, opts) || !matchesQuery(r, opts.query)) continue
    if (r.pinned) { pinned.rows.push(r); continue }
    if (group === 'date') { dated[buckets.findIndex(([, test], i) => i > 0 && test(r)) - 1].rows.push(r); continue }
    const found = group === 'project'
      ? (() => { const p = projectBySession.get(r.session_id); return p ? { key: p.id, label: p.label || 'Project', hint: p.hint } : { key: '', label: 'No project' } })()
      : group === 'folder' ? folderGroup(r.cwd) : group === 'source' ? sourceGroup(r.source) : { key: 'all', label: 'ALL SESSIONS' } as { key: string; label: string; hint?: string }
    const g = named.get(found.key) ?? { ...found, rows: [] }
    named.set(found.key, g)
    g.rows.push(r)
  }
  // Ties (message counts repeat) fall back to the newest activity.
  const byRank = order === 'manual' ? manualBy(opts.manual ?? []) : (a: SessionRow, b: SessionRow) => rank(b) - rank(a) || lastActive(b) - lastActive(a)
  const rest = group === 'date' ? dated : [...named.values()]
  for (const g of [pinned, ...rest]) g.rows.sort(byRank)
  // The group holding the session that leads the order comes first; sessions with no folder, source or project come last.
  if (group !== 'date') rest.sort((a, b) => Number(a.key === '') - Number(b.key === '') || Number(!a.rows.length) - Number(!b.rows.length) || (a.rows[0] && b.rows[0] ? byRank(a.rows[0], b.rows[0]) : a.label.localeCompare(b.label)))
  if (group === 'folder') tellApart(rest)
  const keepEmpty = group === 'project' && !opts.query?.trim() && !opts.statuses?.length && !opts.folders?.length
  return [pinned, ...rest].filter(g => g.rows.length > 0 || (keepEmpty && g !== pinned && projectIds.has(g.key)))
}

/** Unpinned peer (`api_server`) sessions, excluding health checks and benchmark pings, filtered and sorted newest-first for the quiet bottom group. */
export function peerJobRows(rows: SessionRow[], opts: Filters & { query?: string; order?: ListOrder; costs?: Record<string, number>; manual?: string[] } = {}): SessionRow[] {
  const order = opts.order ?? 'active'
  const rank = order === 'cost' ? (r: SessionRow) => opts.costs?.[r.session_id] ?? 0 : order === 'manual' ? () => 0 : ORDER_KEY[order]
  const byRank = order === 'manual' ? manualBy(opts.manual ?? []) : (a: SessionRow, b: SessionRow) => rank(b) - rank(a) || lastActive(b) - lastActive(a)
  return rows
    .filter(r => !r.pinned && r.source === 'api_server' && !isNoisePeer(r) && matchesFilters(r, opts) && matchesQuery(r, opts.query))
    .sort(byRank)
}

/** Concise comma-separated origin names (`cloud-box`, ...) for the Peer jobs group header. */
export function peerOriginSummary(rows: SessionRow[]): string {
  const names: string[] = []
  const seen = new Set<string>()
  for (const r of rows) {
    const raw = (r.peerFrom ?? parsePeerEnvelope(r.peerBody ?? r.preview).from ?? '').trim()
    if (raw && !seen.has(raw)) { seen.add(raw); names.push(raw) }
  }
  if (names.length === 0) return ''
  return names.length <= 2 ? names.join(', ') : `${names[0]} +${names.length - 1}`
}

/** "in 9 min", "in 19 hr", "in 3 d", or "due" for a time that has passed. */
export function timeUntil(iso: string, nowMs: number): string {
  const minutes = Math.round((new Date(iso).getTime() - nowMs) / 60_000)
  if (!Number.isFinite(minutes) || minutes <= 0) return 'due'
  if (minutes < 60) return `in ${minutes} min`
  if (minutes < 48 * 60) return `in ${Math.round(minutes / 60)} hr`
  return `in ${Math.round(minutes / 1440)} d`
}

export function age(seconds: number, nowSeconds: number): string {
  const d = Math.max(0, nowSeconds - seconds)
  return d < 3600 ? `${Math.max(1, Math.round(d / 60))}m` : d < 86_400 ? `${Math.round(d / 3600)}h` : `${Math.round(d / 86_400)}d`
}

/** How many sub-agents are working for each session, from the gateway's list of live sub-agents (`delegation.status`).
 *  A session can be waiting, its own turn over, while its sub-agents work on: that is still an active session. */
export interface ActiveSub { subagent_id: string; owner_agent_session_id?: string | null; goal?: string | null; model?: string | null; status?: string | null; last_tool?: string | null }
export function subCounts(active: Array<{ owner_agent_session_id?: string | null }> | undefined): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const sub of active ?? []) if (sub?.owner_agent_session_id) counts[sub.owner_agent_session_id] = (counts[sub.owner_agent_session_id] ?? 0) + 1
  return counts
}
