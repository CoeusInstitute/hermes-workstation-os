import { create } from 'zustand'
import { isPeerNoiseSession, parsePeerEnvelope, type PeerAuditMark } from '../../shared/peerJobs'
import { parseGatewayError } from '../chat/useChat'
import { parseProcesses, shortCommand } from '../chat/processes'
import { pruneHeld } from '../chat/queue'
import { otherMachine } from '../chat/remoteFile'
import { useInbox } from '../cron/inboxStore'
import { ipcMessage } from '../ui/ipcMessage'
import { type ActiveSub, DEFAULT_PREFS, type ListPrefs, mergeSessions, parseOrder, parsePrefs, pruneOrder, type SessionRow, subCounts } from './groupSessions'

import type { CronJob } from '../cron/cronLogic'
export type { CronJob }

interface SessionsState {
  rows: SessionRow[]; jobs: CronJob[]; selected: string | null; loading: boolean; error: string | null
  /** A list at its cap (200 live or 200 stored) may merely lack older sessions: "not listed" then proves nothing is gone. */
  truncated: boolean
  /** Rows read past the first 200 through the stored-list route, kept across reloads and merged into `rows`. */
  older: SessionRow[]
  /** A short older page came back: there is nothing more to load. */
  olderDone: boolean
  /** The older route failed or does not exist: hide the button. */
  olderUnavailable: boolean
  olderLoading: boolean
  /** How many stored rows the first load held: where the older pages begin. */
  baseOffset: number
  /** How many rows the older route has answered so far. */
  olderFetched: number
  /** The sub-agents working right now, read with the list from the gateway's own registry. Each row carries its count (`subs`). */
  delegated: ActiveSub[]
  /** Latest successful peer steer/answer audit mark per session from `peerlink/control-audit.jsonl`. */
  peerAudit: Record<string, PeerAuditMark>
  /** Reads which background processes run for these conversations (`background` on their rows). */
  refreshBackground(ids: string[]): Promise<void>
  load(): Promise<void>; /** One read of the list; `load` is the guarded entry. */ loadOnce(): Promise<void>; loadOlder(): Promise<void>; refreshDelegated(): Promise<void>; refreshPeerAudit(): Promise<void>; loadJobs(): Promise<void>; select(id: string | null): void
}

const OLDER_LIMIT = 50

const cleanSessionError = (err: unknown): string => {
  const raw = ipcMessage(err)
  try {
    const j = JSON.parse(raw)
    if (typeof j?.message === 'string') return j.message
  } catch { /* plain text */ }
  return raw
}

/** The conversation that was open, kept so a restart reopens it: a window that comes back with nothing open receives none
 *  of that conversation's events, and the globe and the transcript sit still while its turn runs on. A view preference only;
 *  the conversation itself is read from the gateway again. */
const OPEN_KEY = 'hermes-workstation:v1:open-session'
let reopened = false
const LIST_CAP = 200
/** One list load at a time (a focus, an action and a watcher could overlap, and an older answer could land last); callers during a load share one more load after it. */
let running: Promise<void> | null = null
let queued: Promise<void> | null = null

/** Background processes at work per conversation, what each runs in short form. Hermes answers `process.list` only for a
 *  conversation it holds (a live row). */
const background = new Map<string, string[]>()
/** What each live row showed when its processes were last read: a turn, a sub-agent or a new message can change them. */
const readAt = new Map<string, string>()
/** The newest read per conversation, so a slow answer never lands over a later one. */
const reads = new Map<string, number>()
let jobTimer: ReturnType<typeof setTimeout> | undefined
export const BACKGROUND_POLL_MS = 5_000
/** Only while a conversation has a process running, and only for those: nothing is asked for on a clock otherwise. */
const pollBackground = () => {
  if (jobTimer || !background.size) return
  jobTimer = setTimeout(() => { jobTimer = undefined; void useSessions.getState().refreshBackground([...background.keys()]) }, BACKGROUND_POLL_MS)
}
const withBackground = (row: SessionRow): SessionRow => {
  const jobs = background.get(row.session_id)
  if (jobs) return { ...row, background: jobs }
  if (!row.background) return row
  const { background: _drop, ...rest } = row
  return rest
}

/** How the list is ordered, grouped and filtered: a view preference, one stored object. */
const PREFS_KEY = 'hermes-workstation:v1:session-list'
const storedPrefs = (): ListPrefs => { try { return parsePrefs(localStorage.getItem(PREFS_KEY)) } catch { return DEFAULT_PREFS } }
export const useListPrefs = create<{ prefs: ListPrefs; set(patch: Partial<ListPrefs>): void; reset(): void }>(set => {
  const put = (prefs: ListPrefs) => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)) } catch { /* a blocked store only loses the preference */ } return { prefs } }
  return { prefs: storedPrefs(), set: patch => set(s => put({ ...s.prefs, ...patch })), reset: () => set(() => put(DEFAULT_PREFS)) }
})

/** Your own order of the sessions (Order: Manual): ids only, one array, never touched by Reset. */
const ORDER_KEY = 'hermes-workstation:v1:session-order'
const storedOrder = (): string[] => { try { return parseOrder(localStorage.getItem(ORDER_KEY)) } catch { return [] } }
export const useSessionOrder = create<{ ids: string[]; set(ids: string[]): void; prune(rows: SessionRow[]): void }>((set, get) => {
  const put = (ids: string[]) => { try { localStorage.setItem(ORDER_KEY, JSON.stringify(ids)) } catch { /* a blocked store only loses the order */ } set({ ids }) }
  return { ids: storedOrder(), set: put, prune: rows => { const kept = pruneOrder(get().ids, rows); if (kept.length !== get().ids.length) put(kept) } }
})

export const useSessions = create<SessionsState>((set, get) => ({
  rows: [],
  jobs: [],
  delegated: [],
  peerAudit: {},
  selected: null,
  loading: true,
  error: null,
  truncated: false,
  older: [],
  olderDone: false,
  olderUnavailable: false,
  olderLoading: false,
  baseOffset: 0,
  olderFetched: 0,
  // The gateway is the only source; nothing is cached between loads. It serves the sidebar as two lists, 200 rows each.
  load: () => {
    if (!running) { running = get().loadOnce().finally(() => { running = null }); return running }
    return queued ??= running.then(() => { queued = null; return get().load() })
  },
  loadOnce: async () => {
    try {
      const [live, stored, delegated, peer, audit] = await Promise.all([
        window.gw.request<{ sessions: SessionRow[] }>('session.list', { limit: LIST_CAP, picker: true }),
        window.gw.request<{ sessions: SessionRow[] }>('session.list', { limit: LIST_CAP, scope: 'stored', picker: true }),
        // Never a reason for the list to fail: without it the rows only lose their sub-agent mark.
        window.gw.request<{ active?: ActiveSub[] }>('delegation.status', {}).catch((): { active?: ActiveSub[] } => ({ active: [] })),
        window.shell?.peerSessions?.().catch(() => ({ sessions: [], meta: {} })) ?? Promise.resolve({ sessions: [], meta: {} }),
        window.shell?.peerAudit?.().catch(() => ({})) ?? Promise.resolve({})
      ])
      const counts = subCounts(delegated.active)
      const peerStored = Array.isArray(peer?.sessions) ? (peer.sessions as unknown as SessionRow[]) : []
      const peerMeta = (peer?.meta ?? {}) as Record<string, { from?: string; firstBody?: string; isNoise: boolean }>
      const rows = mergeSessions(live.sessions, [...stored.sessions, ...peerStored]).map(row => {
        const base = counts[row.session_id] ? { ...row, subs: counts[row.session_id] } : row
        if (base.source !== 'api_server') return base
        const m = peerMeta[base.session_id]
        const env = parsePeerEnvelope(base.preview)
        const peerFrom = m?.from ?? base.peerFrom ?? env.from
        const peerBody = m?.firstBody ?? base.peerBody ?? (env.body || undefined)
        const peerNoise = m ? m.isNoise : (base.peerNoise ?? isPeerNoiseSession({ title: base.title, preview: base.preview, firstMessage: peerBody, kind: env.kind }))
        return {
          ...base,
          ...(peerFrom ? { peerFrom } : {}),
          ...(peerBody ? { peerBody } : {}),
          ...(peerNoise ? { peerNoise: true } : {})
        }
      })
      // Once, on the first list after launch, and only if nothing was picked meanwhile and the conversation still exists.
      let last: string | null = null
      if (!reopened) { reopened = true; try { last = localStorage.getItem(OPEN_KEY) } catch { /* a blocked store only loses the preference */ } }
      const truncated = live.sessions.length >= LIST_CAP || stored.sessions.length >= LIST_CAP
      if (!truncated) useSessionOrder.getState().prune(rows) // the sessions that are gone leave the order
      pruneHeld(rows.map(r => r.session_id)) // and their held messages
      // Older rows stay merged until a full (uncapped) list proves they are all that exists.
      const older = truncated ? get().older : []
      if (!truncated) set({ older: [], olderDone: false, olderFetched: 0, olderUnavailable: false })
      const have = new Set(rows.map(r => r.session_id))
      const withOlder = [...rows, ...older.filter(r => !have.has(r.session_id))]
      // Another machine's processes are not read (nothing shows); back on this one everything is read afresh.
      if (otherMachine()) { background.clear(); readAt.clear() }
      const listed = new Set(withOlder.map(r => r.session_id))
      for (const map of [background, readAt, reads]) for (const id of map.keys()) if (!listed.has(id)) map.delete(id)
      const due = rows.filter(r => r.live && readAt.get(r.session_id) !== `${r.running}|${r.subs ?? 0}|${r.message_count}`)
      for (const r of due) readAt.set(r.session_id, `${r.running}|${r.subs ?? 0}|${r.message_count}`)
      set({ rows: withOlder.map(withBackground), truncated, baseOffset: stored.sessions.length, delegated: delegated.active ?? [], peerAudit: audit ?? {}, loading: false, error: null, ...(last && !get().selected && (truncated || rows.some(r => r.session_id === last)) ? { selected: last } : {}) })
      if (due.length) void get().refreshBackground(due.map(r => r.session_id))
    } catch (error) {
      set({ loading: false, error: cleanSessionError(error) })
    }
  },
  loadOlder: async () => {
    const state = get()
    if (state.olderLoading || state.olderDone || state.olderUnavailable || !state.truncated) return
    set({ olderLoading: true })
    try {
      const fetched = await window.sessionSearch.older(state.baseOffset + state.olderFetched)
      const list = Array.isArray(fetched) ? fetched : []
      set(s => {
        const have = new Set([...s.rows.map(r => r.session_id), ...s.older.map(r => r.session_id)])
        const fresh = (list as SessionRow[]).map(row => ({ ...row, live: false })).filter(row => !have.has(row.session_id))
        return { older: [...s.older, ...fresh], rows: [...s.rows, ...fresh], olderFetched: s.olderFetched + list.length, olderDone: list.length < OLDER_LIMIT, olderLoading: false }
      })
    } catch {
      set({ olderLoading: false, olderUnavailable: true })
    }
  },
  refreshBackground: async ids => {
    if (otherMachine()) return
    await Promise.all(ids.map(async id => {
      const read = (reads.get(id) ?? 0) + 1
      reads.set(id, read)
      let jobs: string[] = []
      try {
        const out = await window.gw.request<{ processes?: unknown }>('process.list', { session_id: id })
        jobs = parseProcesses(out?.processes).filter(p => p.running).map(p => shortCommand(p.command))
      } catch (error) {
        // A conversation Hermes no longer holds has no process it can tell of; any other failure keeps what is shown and
        // the read stamp, so the next list load does not ask again for the same state.
        const reason = (parseGatewayError(error) as Error & { data?: { reason?: string } }).data?.reason ?? (error as { data?: { reason?: string } })?.data?.reason
        if (reason === 'not_found') { background.delete(id); readAt.delete(id); return }
        return
      }
      if (reads.get(id) !== read) return
      if (jobs.length) background.set(id, jobs); else background.delete(id)
    }))
    set(state => {
      let changed = false
      const rows = state.rows.map(row => {
        if (row.background?.join('\n') === background.get(row.session_id)?.join('\n')) return row
        changed = true
        return withBackground(row)
      })
      return changed ? { rows } : state
    })
    pollBackground()
  },
  refreshPeerAudit: async () => {
    try {
      const next = await window.shell?.peerAudit?.()
      if (next && typeof next === 'object') set({ peerAudit: next })
    } catch { /* ignore */ }
  },
  refreshDelegated: async () => {
    try {
      const delegated = await window.gw.request<{ active?: ActiveSub[] }>('delegation.status', {})
      const active = delegated.active ?? []
      const counts = subCounts(active)
      set(state => {
        let changed = false
        const rows = state.rows.map(row => {
          const next = counts[row.session_id]
          if (next === row.subs) return row
          changed = true
          if (next) return { ...row, subs: next }
          const { subs: _drop, ...rest } = row
          return rest
        })
        return changed ? { delegated: active, rows } : { delegated: active }
      })
    } catch { /* list load already reports a broken connection */ }
  },
  loadJobs: () => runLoadJobs(set),
  select: id => {
    set({ selected: id })
    try { if (id) localStorage.setItem(OPEN_KEY, id); else localStorage.removeItem(OPEN_KEY) } catch { /* a blocked store only loses the preference */ }
  }
}))

let loadingJobs: Promise<void> | null = null

/** Single-flight scheduled-job refresh so concurrent `cron.changed` listeners share one gateway RPC. */
function runLoadJobs(set: (partial: Partial<SessionsState>) => void): Promise<void> {
  if (loadingJobs) return loadingJobs
  loadingJobs = (async () => {
    try {
      // Request disabled jobs too so pausing a job in CronPanel keeps it visible and resumable.
      const out = await window.gw.request<{ jobs?: CronJob[] }>('cron.manage', { action: 'list', include_disabled: true })
      set({ jobs: out.jobs ?? [] })
    } catch { /* the session list already reports a broken connection */ }
    finally { loadingJobs = null }
  })()
  return loadingJobs
}
const REFRESH = new Set(['gateway.ready', 'sessions.changed', 'session.title', 'message.complete'])
const INBOX_REFRESH = new Set(['cron.changed', 'sessions.changed'])
const AUDIT_REFRESH = new Set(['approval.settled', 'clarify.settled', 'request.cancel'])
// A sub-agent starting or ending changes only which sessions carry the delegated mark: one call, not the whole list.
const SUBAGENT = new Set(['subagent.spawn_requested', 'subagent.start', 'subagent.complete'])

export function watchSessions(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let subTimer: ReturnType<typeof setTimeout> | undefined
  let inboxTimer: ReturnType<typeof setTimeout> | undefined
  const schedule = () => { clearTimeout(timer); timer = setTimeout(() => void useSessions.getState().load(), 250) }
  const scheduleSubs = () => { clearTimeout(subTimer); subTimer = setTimeout(() => void useSessions.getState().refreshDelegated(), 250) }
  const scheduleInbox = () => { clearTimeout(inboxTimer); inboxTimer = setTimeout(() => void useInbox.getState().load(), 250) }
  schedule()
  void useSessions.getState().loadJobs()
  void useInbox.getState().load()
  const stop = window.gw.onEvent(event => {
    if (event.type === 'gateway.ready') readAt.clear() // a new connection: read every live row again
    // A turn starts and ends background processes through these; the list's own reload covers conversations not attached here.
    if (event.session_id && (event.type === 'subagent.complete' || (event.type === 'tool.complete' && /terminal|process|tool_call/.test(String(event.payload?.name))))) void useSessions.getState().refreshBackground([event.session_id])
    if (REFRESH.has(event.type)) schedule()
    else if (SUBAGENT.has(event.type)) scheduleSubs()
    else if (AUDIT_REFRESH.has(event.type)) void useSessions.getState().refreshPeerAudit()
    if (INBOX_REFRESH.has(event.type)) scheduleInbox()
    if (event.type === 'cron.changed' || event.type === 'gateway.ready') void useSessions.getState().loadJobs()
  })
  // The gateway may have been ready before this window subscribed.
  const stopStatus = window.gw.onStatus(status => { if (status.state === 'ready') { readAt.clear(); schedule(); void useSessions.getState().loadJobs(); void useInbox.getState().load() } })
  return () => { clearTimeout(timer); clearTimeout(subTimer); clearTimeout(inboxTimer); clearTimeout(jobTimer); jobTimer = undefined; stop(); stopStatus() }
}
