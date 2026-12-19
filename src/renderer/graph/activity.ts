import { create } from 'zustand'
import type { GEdge, GNode } from '../../shared/graph-types'
import type { Touch } from './touches'
import { edgeKey, mark, type Trace } from './trace'
import { sourceKey, useGraphView } from './view'

export interface ActivityItem { at: number; kind: 'read' | 'write'; nodeId: string; title: string; source: string }
export interface ArchivedTurnTrace {
  id: number
  at: number
  trace: Trace
  links: Record<string, number>
  items: ActivityItem[]
}

/** The most nodes one folder touch lights. */
const MAX_LIT = 60
/** Up to this many nodes touched by one call count as touched on their own (each gets a ring); more is a group. */
const SOLO_MAX = 3
const MAX_HISTORY = 12

interface ActivityState {
  /** This turn's reads and writes, newest first. */
  items: ActivityItem[]
  /** What this turn touched. It stays until the next turn is submitted, so the turn can be reviewed after it ends. */
  trace: Trace
  /** Connections that did not exist before this turn, by edge key, with when they were seen. */
  links: Record<string, number>
  /** Ring buffer of the last 12 completed turns for interactive history scrubbing on the 3D globe. */
  history: ArchivedTurnTrace[]
  /** null = showing live/current turn; 0 = most recent archived turn, etc. */
  viewingHistoryIndex: number | null
  /** The turn before, kept only while it fades out. */
  ghost: { trace: Trace; links: Record<string, number>; at: number } | null
  /** A turn is running in the open conversation: the paths pulse. */
  running: boolean
  /** Counts writes that may have changed the graph; the graph tab rereads it when this moves. */
  stale: number
  beginTurn(): void
  setRunning(running: boolean): void
  selectHistory(index: number | null): void
  /** `diff`: this read follows a write by Hermes, so nodes and links it did not hold before are new knowledge. */
  setLookup(nodes: GNode[], edges?: GEdge[], diff?: boolean): void
  touch(kind: 'read' | 'write', target: Touch['target']): void
}

let byId = new Map<string, GNode>()
let edgeKeys = new Set<string>()
let paths: Array<{ path: string; id: string; source: string }> = []

const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

function resolve(target: Touch['target']): string[] {
  const nodes = [...byId.values()]
  if (target.core) return byId.has('core') ? ['core'] : []
  if (target.honcho) {
    // Which conclusions a recall used is not in the event, so the newest ones stand for it; with no Honcho shell the core does.
    const ids = nodes.filter(n => n.kind === 'honcho' && n.id.startsWith(target.honcho === 'card' ? 'honcho:card:' : 'honcho:c:')).map(n => n.id).slice(0, 24)
    return ids.length ? ids : byId.has('core') ? ['core'] : []
  }
  if (target.skill) { const s = target.skill.toLowerCase(); return nodes.filter(n => n.kind === 'skill' && n.title.toLowerCase() === s).map(n => n.id) }
  if (target.memory) return nodes.filter(n => n.kind === 'memory' && n.group === target.memory).map(n => n.id)
  if (!target.path) return []
  const wanted = norm(target.path)
  const rel = wanted.replace(/^\/+/, '')
  const scope = paths.filter(p => !target.vault || p.source === target.vault)
  // A vault-relative path (vault_capture) matches the tail of the absolute path; an absolute one matches whole or as a folder.
  const exact = scope.filter(p => (target.vault ? p.path.endsWith(`/${rel}`) : p.path === wanted))
  if (exact.length) return exact.map(p => p.id).slice(0, 1)
  return scope.filter(p => p.path.startsWith(`${wanted}/`)).map(p => p.id).slice(0, MAX_LIT)
}

let pending: Touch['target'] | null = null
let relighting = false
// While the Graph tab has not scanned yet, retain this turn's touches so opening the tab later still shows what the turn touched.
let queued: Array<{ kind: 'read' | 'write'; target: Touch['target'] }> = []
const MAX_QUEUED = 80

// A new file counts only when it lands in a folder the graph already covers; writes elsewhere (code, scratch files) are not knowledge.
function inKnownFolder(target: Touch['target']): boolean {
  if (!target.path) return false
  const wanted = norm(target.path)
  const dir = wanted.slice(0, wanted.lastIndexOf('/'))
  if (!dir) return false
  return paths.some(p => (target.vault ? p.source === target.vault && p.path.includes(`/${dir}/`) : p.path.startsWith(`${dir}/`)))
}

let historySeq = 0

export const useGraphActivity = create<ActivityState>((set, get) => ({
  items: [],
  trace: {},
  links: {},
  history: [],
  viewingHistoryIndex: null,
  ghost: null,
  running: false,
  stale: 0,
  selectHistory: index => {
    const h = get().history
    if (index === null || index < 0 || index >= h.length) set({ viewingHistoryIndex: null })
    else set({ viewingHistoryIndex: index })
  },
  beginTurn: () => {
    queued = []
    const { trace, links, items, history } = get()
    if (Object.keys(trace).length || Object.keys(links).length) {
      const archived: ArchivedTurnTrace = { id: ++historySeq, at: Date.now(), trace, links, items }
      const nextHistory = [archived, ...history].slice(0, MAX_HISTORY)
      set({ ghost: { trace, links, at: Date.now() }, trace: {}, links: {}, items: [], history: nextHistory, viewingHistoryIndex: null })
    } else if (items.length || get().viewingHistoryIndex !== null) {
      set({ items: [], viewingHistoryIndex: null })
    }
  },
  setRunning: running => { if (get().running !== running) set({ running }) },
  setLookup: (nodes, edges = [], diff = false) => {
    const before = byId
    const beforeEdges = edgeKeys
    byId = new Map(nodes.map(n => [n.id, n]))
    edgeKeys = new Set(edges.map(e => edgeKey(e.a, e.b)))
    paths = nodes.filter(n => n.path).map(n => ({ path: norm(n.path!), id: n.id, source: n.source }))
    // Replay touches captured before the Graph tab first mounted and scanned the vaults.
    if (queued.length) {
      const backlog = queued
      queued = []
      relighting = true
      for (const item of backlog) get().touch(item.kind, item.target)
      relighting = false
    }
    // A note that was written before it existed in the graph is lit now that it does.
    const waiting = pending
    pending = null
    if (waiting && resolve(waiting).length) { relighting = true; get().touch('write', waiting); relighting = false }
    if (!diff || !before.size) return
    const now = Date.now()
    const trace = { ...get().trace }
    const links = { ...get().links }
    let changed = false
    // A handful of new nodes each get a mark of their own; a crowd of them (a Honcho sync) is one group.
    // Honcho nodes come and go with a slow answer, not with an agent write (a honcho_conclude lights the shell through touch).
    const born = nodes.filter(n => !before.has(n.id) && n.kind !== 'core' && n.kind !== 'honcho')
    for (const n of born) {
      trace[n.id] = { ...(trace[n.id] ?? mark(undefined, 'write', now, born.length <= SOLO_MAX)), kind: 'write', fresh: true }
      changed = true
    }
    for (const e of edges) {
      // A new node's link to the core is already drawn as its spoke.
      if (e.a === 'core' || e.b === 'core' || beforeEdges.has(edgeKey(e.a, e.b))) continue
      links[edgeKey(e.a, e.b)] = now
      for (const id of [e.a, e.b]) trace[id] ??= mark(undefined, 'linked', now, false)
      changed = true
    }
    if (changed) set({ trace, links })
  },
  touch: (kind, target) => {
    if (!byId.size) {
      if (queued.length < MAX_QUEUED) queued.push({ kind, target })
      return
    }
    const ids = resolve(target)
    if (!ids.length) {
      if (kind === 'write' && inKnownFolder(target)) { pending = target; set({ stale: get().stale + 1 }) }
      return
    }
    const first = byId.get(ids[0])!
    const now = Date.now()
    const title = target.honcho ? (target.honcho === 'card' ? 'Honcho peer card' : 'Honcho memory') : ids.length === 1 ? first.title : (target.memory ?? target.path?.split(/[\\/]/).filter(Boolean).pop() ?? first.title)
    const trace = { ...get().trace }
    for (const id of ids) trace[id] = mark(trace[id], kind, now, ids.length <= SOLO_MAX)
    set({ items: [{ at: now, kind, nodeId: first.id, title, source: sourceKey(first) }, ...get().items].slice(0, 80), trace, ...(kind === 'write' && !relighting ? { stale: get().stale + 1 } : {}) })
    // Following turns the globe toward the node and never moves the camera closer: a zoom on every read hides the rest of the turn.
    if (useGraphView.getState().follow) useGraphView.getState().flyTo(first.id, false)
  }
}))
