import { create } from 'zustand'
import { isPeerNoiseSession, parsePeerEnvelope, type PeerAuditMark } from '../../shared/peerJobs'
import { pruneHeld } from '../chat/queue'
import { type ActiveSub, DEFAULT_PREFS, type ListPrefs, mergeSessions, parseOrder, parsePrefs, pruneOrder, type SessionRow, subCounts } from './groupSessions'

import type { CronJob } from '../cron/cronLogic'
export type { CronJob }

interface SessionsState {
  rows: SessionRow[]; jobs: CronJob[]; selected: string | null; loading: boolean; error: string | null
  /** A list at its cap (200 live or 200 stored) may merely lack older sessions: "not listed" then proves nothing is gone. */
  truncated: boolean
  /** The sub-agents working right now, read with the list from the gateway's own registry. Each row carries its count (`subs`). */
  delegated: ActiveSub[]
  /** Latest successful peer steer/answer audit mark per session from `peerlink/control-audit.jsonl`. */
  peerAudit: Record<string, PeerAuditMark>
  load(): Promise<void>; /** One read of the list; `load` is the guarded entry. */ loadOnce(): Promise<void>; refreshDelegated(): Promise<void>; refreshPeerAudit(): Promise<void>; loadJobs(): Promise<void>; select(id: string | null): void
}

const cleanSessionError = (err: unknown): string => {
  const raw = String((err as Error)?.message ?? err)
    .replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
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
      set({ rows, truncated, delegated: delegated.active ?? [], peerAudit: audit ?? {}, loading: false, error: null, ...(last && !get().selected && (truncated || rows.some(r => r.session_id === last)) ? { selected: last } : {}) })
    } catch (error) {
      set({ loading: false, error: cleanSessionError(error) })
    }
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
const AUDIT_REFRESH = new Set(['approval.settled', 'clarify.settled', 'request.cancel'])
// A sub-agent starting or ending changes only which sessions carry the delegated mark: one call, not the whole list.
const SUBAGENT = new Set(['subagent.spawn_requested', 'subagent.start', 'subagent.complete'])

export function watchSessions(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let subTimer: ReturnType<typeof setTimeout> | undefined
  const schedule = () => { clearTimeout(timer); timer = setTimeout(() => void useSessions.getState().load(), 250) }
  const scheduleSubs = () => { clearTimeout(subTimer); subTimer = setTimeout(() => void useSessions.getState().refreshDelegated(), 250) }
  schedule()
  void useSessions.getState().loadJobs()
  const stop = window.gw.onEvent(event => {
    if (REFRESH.has(event.type)) schedule()
    else if (SUBAGENT.has(event.type)) scheduleSubs()
    else if (AUDIT_REFRESH.has(event.type)) void useSessions.getState().refreshPeerAudit()
    if (event.type === 'cron.changed' || event.type === 'gateway.ready') void useSessions.getState().loadJobs()
  })
  // The gateway may have been ready before this window subscribed.
  const stopStatus = window.gw.onStatus(status => { if (status.state === 'ready') { schedule(); void useSessions.getState().loadJobs() } })
  return () => { clearTimeout(timer); clearTimeout(subTimer); stop(); stopStatus() }
}
