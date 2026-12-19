import { AlertTriangle, ChevronLeft, ChevronRight, FileText, MessageSquarePlus, RotateCcw, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { GNode, GraphData, GraphHealth } from '../../shared/graph-types'
import { useGraphActivity } from './activity'
import { sourceUi } from './colours'
import type { Cap } from './layout'
import { tally } from './trace'
import { isPrivateSource, isShown, shownTitle, sourceKey, useGraphView } from './view'

/** What the canvas and the DOM overlay share: the overlay registers elements by key ('v:<source>', 'n:<node id>', 'card'), the canvas places them every frame. */
export interface Bridge { invalidate(): void; reg: Map<string, HTMLElement> }

const link = (reg: Bridge['reg'], key: string) => (el: HTMLElement | null) => { if (el) reg.set(key, el); else reg.delete(key) }
const chip = 'absolute left-0 top-0 whitespace-nowrap will-change-transform'

const normPath = (p: string) => p.replace(/\\/g, '/').toLowerCase()

export function nodeHasAuditIssue(node: GNode, health: GraphHealth | null | undefined): boolean {
  const paths = health?.audit?.issuePaths
  if (!paths?.length || !node.path) return false
  const np = normPath(node.path)
  return paths.some(raw => {
    const clean = normPath(raw)
    if (!clean) return false
    if (clean === np) return true
    // Only match suffix paths when the audit entry includes a parent folder segment (never bare filenames across vaults).
    if (clean.includes('/') && np.endsWith(`/${clean}`)) return true
    return false
  })
}

function Toggle({ label, tip, checked, onChange }: { label: string; tip: string; checked: boolean; onChange(v: boolean): void }) {
  return <label title={tip} className="flex w-fit cursor-pointer items-center gap-2"><input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />{label}</label>
}

function Search({ data, health }: { data: GraphData; health?: GraphHealth | null }) {
  const [query, setQuery] = useState('')
  const hidden = useGraphView(s => s.hidden)
  const showQuiet = useGraphView(s => s.showQuiet)
  const hidePrivate = useGraphView(s => s.hidePrivate)
  const labels = useGraphView(s => s.labels)
  const rotate = useGraphView(s => s.rotate)
  const follow = useGraphView(s => s.follow)
  const healthOverlay = useGraphView(s => s.healthOverlay)
  const isolateNeighbors = useGraphView(s => s.isolateNeighbors)
  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return data.nodes.filter(n => n.kind !== 'core' && isShown(n, { hidden, showQuiet }) && !(hidePrivate && isPrivateSource(sourceKey(n))) && n.title.toLowerCase().includes(q))
      .sort((a, b) => b.degree - a.degree).slice(0, 8)
  }, [data, query, hidden, showQuiet, hidePrivate])
  const pick = (n: GNode) => { const view = useGraphView.getState(); view.select(n.id); view.flyTo(n.id); setQuery('') }

  const healthCounts = useMemo(() => {
    let orphans = 0
    let auditHits = 0
    for (const n of data.nodes) {
      if (n.kind !== 'note' || !isShown(n, { hidden, showQuiet })) continue
      if (n.degree === 0) orphans += 1
      if (nodeHasAuditIssue(n, health)) auditHits += 1
    }
    return { orphans, auditHits }
  }, [data.nodes, hidden, showQuiet, health])

  return (
    <div className="pointer-events-auto absolute left-2 top-2 w-64">
      <div className="flex items-center gap-1">
        <input className="input min-w-0 flex-1" type="search" placeholder="Find a note, skill or memory" aria-label="Search the globe" value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && results[0]) pick(results[0]); if (e.key === 'Escape') setQuery('') }} />
        <button type="button" className="icon-btn !h-8 !w-8 shrink-0 bg-bg/75" aria-label="Reset camera view" title="Reset globe camera to home view (R)"
          onClick={() => useGraphView.getState().resetView()}>
          <RotateCcw size={13} strokeWidth={1.5} />
        </button>
      </div>
      {results.length > 0 ? (
        <ul className="glass-menu mt-1 rounded-lg p-1">
          {results.map(n => <li key={n.id}><button type="button" className="row w-full text-left" onClick={() => pick(n)}><span className="truncate">{n.title}</span></button></li>)}
        </ul>
      ) : (
        <div className="mt-2 flex flex-col gap-1.5 rounded-lg bg-bg/75 px-2.5 py-2 text-xs text-tx2 backdrop-blur-sm">
          <Toggle label="Labels" tip={labels ? 'Hide the names drawn on the globe' : 'Draw the names of sources and notes on the globe'} checked={labels} onChange={v => useGraphView.getState().setPref('labels', v)} />
          <Toggle label="Slow rotation" tip={rotate ? 'Stop the globe turning by itself' : 'Let the globe turn slowly by itself'} checked={rotate} onChange={v => useGraphView.getState().setPref('rotate', v)} />
          <Toggle label="Follow activity" tip={follow ? 'Stop turning the globe to each note Hermes reads or writes' : 'Turn the globe to each note Hermes reads or writes, without zooming'} checked={follow} onChange={v => useGraphView.getState().setPref('follow', v)} />
          <Toggle label="Focus neighbors" tip="When a node is selected, dim unrelated notes outside its direct links" checked={isolateNeighbors} onChange={v => useGraphView.getState().setPref('isolateNeighbors', v)} />
          <Toggle
            label={healthOverlay ? `Health overlay (${healthCounts.orphans} orphan${healthCounts.orphans === 1 ? '' : 's'}${healthCounts.auditHits ? ` · ${healthCounts.auditHits} audit` : ''})` : 'Health overlay'}
            tip="Highlight unlinked orphan notes and audit-flagged notes directly on the globe"
            checked={healthOverlay}
            onChange={v => useGraphView.getState().setPref('healthOverlay', v)}
          />
        </div>
      )}
    </div>
  )
}

function Card({ node, data, health, bridge, onOpenNote }: { node: GNode; data: GraphData; health?: GraphHealth | null; bridge: Bridge; onOpenNote?(path: string): void }) {
  const hidePrivate = useGraphView(s => s.hidePrivate)
  const select = useGraphView(s => s.select)
  const flyTo = useGraphView(s => s.flyTo)
  const viewingIdx = useGraphActivity(s => s.viewingHistoryIndex)
  const history = useGraphActivity(s => s.history)
  const liveTrace = useGraphActivity(s => s.trace)
  const activeTrace = viewingIdx !== null && history[viewingIdx] ? history[viewingIdx].trace : liveTrace
  const touched = activeTrace[node.id]
  const byId = useMemo(() => new Map(data.nodes.map(n => [n.id, n])), [data])
  const linked = useMemo(() => data.edges.flatMap(e => (e.a === node.id ? [e.b] : e.b === node.id ? [e.a] : [])).map(id => byId.get(id)!).filter(Boolean), [data, node, byId])
  const isOrphan = node.kind === 'note' && node.degree === 0
  const hasAudit = nodeHasAuditIssue(node, health)
  const canOpen = Boolean(onOpenNote && node.kind === 'note' && node.path)
  const canAsk = !(hidePrivate && isPrivateSource(sourceKey(node)))

  const askHermes = () => {
    const ref = node.path
      ? (/\s/.test(node.path) ? `@file:"${node.path}" ` : `@file:${node.path} `)
      : `${shownTitle(node, hidePrivate)}: `
    window.dispatchEvent(new CustomEvent('hw:compose', { detail: { text: ref, append: true } }))
  }

  return (
    <div ref={link(bridge.reg, 'card')} className={`${chip} pointer-events-auto w-[290px] glass-menu whitespace-normal rounded-lg p-3 text-sm`} data-globe-card>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 break-words font-medium text-tx">{shownTitle(node, hidePrivate)}</div>
        <button type="button" className="btn btn-quiet h-6 shrink-0 px-1" aria-label="Close card" title="Close this card and deselect the note" onClick={() => select(null)}><X size={14} strokeWidth={1.5} /></button>
      </div>
      <div className="label mt-1">{sourceUi(sourceKey(node)).label} · {node.group}</div>
      {isOrphan || hasAudit ? (
        <div className={`mt-1.5 flex items-center gap-1.5 text-xs ${hasAudit ? 'text-rk' : 'text-ng'}`}>
          <AlertTriangle size={12} strokeWidth={1.6} className="shrink-0" />
          <span>{hasAudit ? 'Flagged in vault health audit' : 'Orphan note (no links yet)'}</span>
        </div>
      ) : null}
      {touched && (
        <div className="num mt-2 text-xs" style={{ color: `var(${touched.kind === 'read' ? '--g-active-ink' : '--g-new'})` }}>
          {viewingIdx !== null ? `Turn -${viewingIdx + 1}` : 'This turn'}: {touched.fresh ? 'created' : touched.kind === 'read' ? 'read' : touched.kind === 'write' ? 'written' : 'linked from a note written'}{touched.count > 1 ? `, ${touched.count} times` : ''}
        </div>
      )}
      <div className="num mt-2 text-xs text-tx2">{node.degree} links{node.mtimeMs ? ` · modified ${new Date(node.mtimeMs).toLocaleDateString()}` : ''}</div>
      {linked.length > 0 && (
        <ul className="mt-2 max-h-[140px] space-y-0.5 overflow-y-auto text-xs text-tx2">
          {linked.slice(0, 10).map(n => (
            <li key={n.id}>
              <button type="button" className="w-full truncate rounded px-1 py-0.5 text-left hover:bg-sf2 hover:text-tx"
                title={`Fly to ${shownTitle(n, hidePrivate)}`}
                onClick={() => { select(n.id); flyTo(n.id) }}>
                {shownTitle(n, hidePrivate)}
              </button>
            </li>
          ))}
          {linked.length > 10 && <li className="px-1 text-tx3">and {linked.length - 10} more</li>}
        </ul>
      )}
      {canOpen || canAsk ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-ln/60 pt-2">
          {canOpen ? (
            <button type="button" className="btn btn-quiet !h-7 text-xs" onClick={() => onOpenNote!(node.path!)}>
              <FileText size={13} strokeWidth={1.5} />Open note
            </button>
          ) : null}
          {canAsk ? (
            <button type="button" className="btn btn-quiet !h-7 text-xs" title="Stage this note into the message box to ask Hermes about it" onClick={askHermes}>
              <MessageSquarePlus size={13} strokeWidth={1.5} />Ask Hermes
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** What the current (or scrubbed historical) turn touched, in the globe's own colours, plus history scrubber pills. */
function TurnTrace() {
  const liveTrace = useGraphActivity(s => s.trace)
  const liveLinks = useGraphActivity(s => s.links)
  const liveItems = useGraphActivity(s => s.items)
  const history = useGraphActivity(s => s.history)
  const viewingIdx = useGraphActivity(s => s.viewingHistoryIndex)
  const selectHistory = useGraphActivity(s => s.selectHistory)
  const running = useGraphActivity(s => s.running)

  const active = viewingIdx !== null && history[viewingIdx] ? history[viewingIdx] : { trace: liveTrace, links: liveLinks, items: liveItems, at: 0 }
  const t = useMemo(() => tally(active.trace, active.links, active.items), [active.trace, active.links, active.items])
  if (!t.nodes && history.length === 0) return null
  const made = [t.writes && count(t.writes, 'write'), t.fresh && `${t.fresh} new`, t.links && count(t.links, 'new link')].filter(Boolean).join(' · ')
  const canOlder = viewingIdx === null ? history.length > 0 : viewingIdx < history.length - 1
  const canNewer = viewingIdx !== null

  return (
    <div className="pointer-events-auto absolute right-2 top-2 flex items-center gap-2 rounded-md bg-bg/80 px-2 py-1 font-mono text-xs text-tx2 shadow-card" role="group" aria-label="What this turn touched" data-globe-trace>
      {history.length > 0 ? (
        <div className="flex items-center gap-0.5 pr-1">
          <button type="button" className="icon-btn !h-5 !w-5" disabled={!canOlder} aria-label="Older turn trace" title="View an earlier turn on the globe"
            onClick={() => selectHistory(viewingIdx === null ? 0 : viewingIdx + 1)}>
            <ChevronLeft size={12} strokeWidth={1.6} />
          </button>
          <button type="button" className="flex items-center gap-1 rounded px-1.5 py-0.5 text-xs enabled:hover:bg-sf2"
            disabled={viewingIdx === null}
            title={viewingIdx !== null ? 'Return to live current turn' : 'Showing current turn'}
            onClick={() => selectHistory(null)}>
            {viewingIdx === null && running ? <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-tx2" /> : null}
            <span>{viewingIdx !== null ? `Turn -${viewingIdx + 1}` : running ? 'Live' : 'This turn'}</span>
          </button>
          <button type="button" className="icon-btn !h-5 !w-5" disabled={!canNewer} aria-label="Newer turn trace" title="Step forward toward current turn"
            onClick={() => selectHistory(viewingIdx === null || viewingIdx <= 0 ? null : viewingIdx - 1)}>
            <ChevronRight size={12} strokeWidth={1.6} />
          </button>
        </div>
      ) : (
        <span className="label flex items-center gap-1.5">{running && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-tx2" />}{running ? 'This turn · live' : 'This turn'}</span>
      )}
      {t.reads > 0 && <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: 'var(--g-active)' }} />{count(t.reads, 'read')}</span>}
      {made && <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: 'var(--g-new)' }} />{made}</span>}
      {t.nodes > 0 && <span className="text-tx3">{count(t.nodes, 'node')} lit</span>}
    </div>
  )
}

export function GlobeOverlay({ data, health, caps, labelIds, bridge, onOpenNote }: { data: GraphData; health?: GraphHealth | null; caps: Cap[]; labelIds: string[]; bridge: Bridge; onOpenNote?(path: string): void }) {
  const hidden = useGraphView(s => s.hidden)
  const hidePrivate = useGraphView(s => s.hidePrivate)
  const selectedId = useGraphView(s => s.selectedId)
  const showLabels = useGraphView(s => s.labels)
  const viewingIdx = useGraphActivity(s => s.viewingHistoryIndex)
  const history = useGraphActivity(s => s.history)
  const liveTrace = useGraphActivity(s => s.trace)
  const trace = viewingIdx !== null && history[viewingIdx] ? history[viewingIdx].trace : liveTrace
  const byId = useMemo(() => new Map(data.nodes.map(n => [n.id, n])), [data])
  const selected = selectedId ? byId.get(selectedId) : undefined
  // A name wears the colour of its node's mark, so the labels of a turn read as part of its figure.
  const ink = (id: string) => (trace[id] ? { color: `var(${trace[id].kind === 'read' ? '--g-active-ink' : '--g-new'})` } : undefined)
  // The canvas renders on demand, so newly mounted labels need one frame to be placed.
  useEffect(() => bridge.invalidate())

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      {caps.filter(c => showLabels && !hidden.includes(c.source)).map(c => (
        <span key={c.source} ref={link(bridge.reg, `v:${c.source}`)} className={`${chip} font-mono text-base uppercase tracking-[0.08em] text-tx2`}>{sourceUi(c.source).label}</span>
      ))}
      {labelIds.map(id => byId.get(id)).filter((n): n is GNode => !!n).map(n => (
        <span key={n.id} ref={link(bridge.reg, `n:${n.id}`)} style={ink(n.id)} className={`${chip} rounded-sm bg-bg/70 px-1 font-mono text-xs text-tx2`}>{shownTitle(n, hidePrivate)}</span>
      ))}
      <Search data={data} health={health} />
      <TurnTrace />
      {selected && <Card node={selected} data={data} health={health} bridge={bridge} onOpenNote={onOpenNote} />}
    </div>
  )
}
