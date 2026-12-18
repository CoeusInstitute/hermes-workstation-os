import { FileText, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { GNode, GraphData } from '../../shared/graph-types'
import { useGraphActivity } from './activity'
import { sourceUi } from './colours'
import type { Cap } from './layout'
import { tally } from './trace'
import { isPrivateSource, isShown, shownTitle, sourceKey, useGraphView } from './view'

/** What the canvas and the DOM overlay share: the overlay registers elements by key ('v:<source>', 'n:<node id>', 'card'), the canvas places them every frame. */
export interface Bridge { invalidate(): void; reg: Map<string, HTMLElement> }

const link = (reg: Bridge['reg'], key: string) => (el: HTMLElement | null) => { if (el) reg.set(key, el); else reg.delete(key) }
const chip = 'absolute left-0 top-0 whitespace-nowrap will-change-transform'

function Toggle({ label, tip, checked, onChange }: { label: string; tip: string; checked: boolean; onChange(v: boolean): void }) {
  return <label title={tip} className="flex w-fit cursor-pointer items-center gap-2"><input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />{label}</label>
}

function Search({ data }: { data: GraphData }) {
  const [query, setQuery] = useState('')
  const hidden = useGraphView(s => s.hidden)
  const showQuiet = useGraphView(s => s.showQuiet)
  const hidePrivate = useGraphView(s => s.hidePrivate)
  const labels = useGraphView(s => s.labels)
  const rotate = useGraphView(s => s.rotate)
  const follow = useGraphView(s => s.follow)
  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return data.nodes.filter(n => n.kind !== 'core' && isShown(n, { hidden, showQuiet }) && !(hidePrivate && isPrivateSource(sourceKey(n))) && n.title.toLowerCase().includes(q))
      .sort((a, b) => b.degree - a.degree).slice(0, 8)
  }, [data, query, hidden, showQuiet, hidePrivate])
  const pick = (n: GNode) => { const view = useGraphView.getState(); view.select(n.id); view.flyTo(n.id); setQuery('') }

  return (
    <div className="pointer-events-auto absolute left-2 top-2 w-64">
      <input className="input" type="search" placeholder="Find a note, skill or memory" aria-label="Search the globe" value={query}
        onChange={e => setQuery(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && results[0]) pick(results[0]); if (e.key === 'Escape') setQuery('') }} />
      {results.length > 0 ? (
        <ul className="glass-menu mt-1 rounded-lg p-1">
          {results.map(n => <li key={n.id}><button type="button" className="row w-full text-left" onClick={() => pick(n)}><span className="truncate">{n.title}</span></button></li>)}
        </ul>
      ) : (
        <div className="mt-2 flex flex-col gap-1.5 pl-1 text-xs text-tx2">
          <Toggle label="Labels" tip={labels ? 'Hide the names drawn on the globe' : 'Draw the names of sources and notes on the globe'} checked={labels} onChange={v => useGraphView.getState().setPref('labels', v)} />
          <Toggle label="Slow rotation" tip={rotate ? 'Stop the globe turning by itself' : 'Let the globe turn slowly by itself'} checked={rotate} onChange={v => useGraphView.getState().setPref('rotate', v)} />
          <Toggle label="Follow activity" tip={follow ? 'Stop turning the globe to each note Hermes reads or writes' : 'Turn the globe to each note Hermes reads or writes, without zooming'} checked={follow} onChange={v => useGraphView.getState().setPref('follow', v)} />
        </div>
      )}
    </div>
  )
}

function Card({ node, data, bridge, onOpenNote }: { node: GNode; data: GraphData; bridge: Bridge; onOpenNote?(path: string): void }) {
  const hidePrivate = useGraphView(s => s.hidePrivate)
  const select = useGraphView(s => s.select)
  const touched = useGraphActivity(s => s.trace[node.id])
  const byId = useMemo(() => new Map(data.nodes.map(n => [n.id, n])), [data])
  const linked = useMemo(() => data.edges.flatMap(e => (e.a === node.id ? [e.b] : e.b === node.id ? [e.a] : [])).map(id => byId.get(id)!).filter(Boolean), [data, node, byId])
  return (
    <div ref={link(bridge.reg, 'card')} className={`${chip} pointer-events-auto w-[280px] glass-menu whitespace-normal rounded-lg p-3 text-sm`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 break-words font-medium text-tx">{shownTitle(node, hidePrivate)}</div>
        <button type="button" className="btn btn-quiet h-6 shrink-0 px-1" aria-label="Close card" title="Close this card and deselect the note" onClick={() => select(null)}><X size={14} strokeWidth={1.5} /></button>
      </div>
      <div className="label mt-1">{sourceUi(sourceKey(node)).label} · {node.group}</div>
      {touched && (
        <div className="num mt-2" style={{ color: `var(${touched.kind === 'read' ? '--g-active-ink' : '--g-new'})` }}>
          This turn: {touched.fresh ? 'created' : touched.kind === 'read' ? 'read' : touched.kind === 'write' ? 'written' : 'linked from a note written'}{touched.count > 1 ? `, ${touched.count} times` : ''}
        </div>
      )}
      <div className="num mt-2 text-tx2">{node.degree} links{node.mtimeMs ? ` · modified ${new Date(node.mtimeMs).toLocaleDateString()}` : ''}</div>
      {linked.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-tx2">
          {linked.slice(0, 8).map(n => <li key={n.id} className="truncate">{shownTitle(n, hidePrivate)}</li>)}
          {linked.length > 8 && <li className="text-tx3">and {linked.length - 8} more</li>}
        </ul>
      )}
      {onOpenNote && node.kind === 'note' && node.path && (
        <button type="button" className="btn btn-quiet mt-2 -ml-2" onClick={() => onOpenNote(node.path!)}><FileText size={14} strokeWidth={1.5} />Open note</button>
      )}
    </div>
  )
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** What the turn has touched so far, in the globe's own colours: the key to the lit figure, and the proof that it is this turn's.
 *  It stays after the turn ends and goes when the next prompt is sent. */
function TurnTrace() {
  const trace = useGraphActivity(s => s.trace)
  const links = useGraphActivity(s => s.links)
  const items = useGraphActivity(s => s.items)
  const running = useGraphActivity(s => s.running)
  const t = useMemo(() => tally(trace, links, items), [trace, links, items])
  if (!t.nodes) return null
  const made = [t.writes && count(t.writes, 'write'), t.fresh && `${t.fresh} new`, t.links && count(t.links, 'new link')].filter(Boolean).join(' · ')
  return (
    <div className="absolute right-2 top-2 flex items-center gap-3 rounded-sm bg-bg/70 px-2 py-1 font-mono text-xs text-tx2" role="group" aria-label="What this turn touched">
      <span className="label flex items-center gap-1.5">{running && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-tx2" />}{running ? 'This turn · live' : 'This turn'}</span>
      {t.reads > 0 && <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: 'var(--g-active)' }} />{count(t.reads, 'read')}</span>}
      {made && <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: 'var(--g-new)' }} />{made}</span>}
      <span className="text-tx3">{count(t.nodes, 'node')} lit</span>
    </div>
  )
}

export function GlobeOverlay({ data, caps, labelIds, bridge, onOpenNote }: { data: GraphData; caps: Cap[]; labelIds: string[]; bridge: Bridge; onOpenNote?(path: string): void }) {
  const hidden = useGraphView(s => s.hidden)
  const hidePrivate = useGraphView(s => s.hidePrivate)
  const selectedId = useGraphView(s => s.selectedId)
  const showLabels = useGraphView(s => s.labels)
  const trace = useGraphActivity(s => s.trace)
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
      <Search data={data} />
      <TurnTrace />
      {selected && <Card node={selected} data={data} bridge={bridge} onOpenNote={onOpenNote} />}
    </div>
  )
}
