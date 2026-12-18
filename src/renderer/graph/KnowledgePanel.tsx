import { BookOpen, Pencil } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import type { GNode, GraphData, GraphHealth } from '../../shared/graph-types'
import { useGraphActivity } from './activity'
import { sourceUi } from './colours'
import { changesByDay, recentChanges } from './pulse'
import { isPrivateSource, shownTitle, sourceKey, useGraphView } from './view'

const BUILTIN_ORDER = ['skills', 'memory', 'honcho']
const ICON = { size: 14, strokeWidth: 1.5 }
// Discovered Obsidian vaults appear first (alphabetically), followed by Hermes built-in sources.
const rank = (key: string) => {
  const idx = BUILTIN_ORDER.indexOf(key)
  return idx >= 0 ? 50 + idx : 10
}

function Pane({ label, children }: { label: string; children: ReactNode }) {
  return <section aria-label={label} className="card flex min-h-0 flex-col"><div className="min-h-0 flex-1 overflow-y-auto p-3 text-sm">{children}</div></section>
}

const Dot = ({ source, filled = true }: { source: string; filled?: boolean }) => (
  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: filled ? `var(${sourceUi(source).token})` : 'transparent', boxShadow: `inset 0 0 0 1.5px var(${sourceUi(source).token})` }} />
)

function ago(ms: number) {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000))
  return m < 1 ? 'now' : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`
}

const focus = (id: string) => { useGraphView.getState().select(id); useGraphView.getState().flyTo(id) }

// Bar colour by how full the file is: calm, then caution, then attention.
const fill = (ratio: number) => (ratio >= 0.9 ? 'bg-rk' : ratio >= 0.75 ? 'bg-ng' : 'bg-tx3')

/** What the globe holds, source by source (click a dot to hide or show it), then how full the two always-loaded memory files are. */
function Sources({ data, health }: { data: GraphData | null; health: GraphHealth | null }) {
  const hidden = useGraphView(s => s.hidden)
  if (!data) return <p className="text-tx3">Loading…</p>
  const rows = Object.entries(data.stats.perSource).sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
  return (
    <>
      <div className="label flex items-center gap-2 px-1 pb-1"><span className="flex-1">Source</span><span className="w-12 text-right">Nodes</span><span className="w-12 text-right">Links</span><span className="w-12 text-right">24 h</span></div>
      <ul>
        {rows.map(([key, s]) => {
          const off = hidden.includes(key)
          const label = sourceUi(key).label
          return (
            <li key={key}>
              <button type="button" className={`row w-full text-left ${off ? 'text-tx3' : ''}`} aria-pressed={!off} title={`${off ? 'Show' : 'Hide'} ${label} on the globe`} onClick={() => useGraphView.getState().toggleSource(key)}>
                <Dot source={key} filled={!off} />
                <span className="min-w-0 flex-1 truncate">{label}</span>
                <span className="num w-12 text-right">{s.nodes}</span>
                <span className="num w-12 text-right text-tx3">{s.edges}</span>
                <span className={`num w-12 text-right ${s.changedToday ? 'text-tx2' : 'text-tx3'}`}>{s.changedToday}</span>
              </button>
            </li>
          )
        })}
      </ul>
      <div className="divider my-3" />
      <div className="space-y-3 px-1">
        {health ? health.memory.map(m => {
          const ratio = m.cap > 0 ? m.chars / m.cap : 0
          return (
          <div key={m.file} title={`${Math.round(ratio * 100)}% of the size limit`}>
            <div className="num flex justify-between text-xs"><span className="text-tx2">{m.file}</span><span className="text-tx3">{m.chars.toLocaleString()} / {m.cap.toLocaleString()}</span></div>
            <div className="mt-1.5 h-1.5 rounded-full bg-sunk"><div className={`h-full rounded-full ${fill(ratio)}`} style={{ width: `${Math.min(100, ratio * 100)}%` }} /></div>
          </div>
          )
        }) : <p className="text-tx3">Memory sizes unavailable.</p>}
      </div>
    </>
  )
}

const CHART_PX = 72

/** Where knowledge is growing: what changed on each of the last 14 days, by source, then the newest changes (click to fly there). */
function Pulse({ data }: { data: GraphData | null }) {
  const hidden = useGraphView(s => s.hidden)
  const hidePrivate = useGraphView(s => s.hidePrivate)
  const shown = useMemo(() => (data ? data.nodes.filter(n => !hidden.includes(sourceKey(n))) : []), [data, hidden])
  const days = useMemo(() => changesByDay(shown, Date.now()), [shown])
  const recent = useMemo(() => recentChanges(shown), [shown])
  if (!data) return <p className="text-tx3">Loading…</p>
  const max = Math.max(1, ...days.map(d => d.total))
  const total = days.reduce((sum, d) => sum + d.total, 0)
  const title = (n: GNode) => shownTitle(n, hidePrivate)
  return (
    <>
      <div className="flex items-baseline justify-between px-1"><span className="label">Changed, last 14 days</span><span className="num text-xs text-tx2">{total.toLocaleString()}</span></div>
      <div className="mt-2 flex items-end gap-1 px-1" style={{ height: CHART_PX }} role="img" aria-label={`${total} knowledge changes in the last 14 days`}>
        {days.map(d => (
          <div key={d.start} className="flex min-w-0 flex-1 flex-col-reverse overflow-hidden rounded-sm bg-sunk" style={{ height: d.total ? Math.max(3, Math.round((d.total / max) * CHART_PX)) : 2 }}
            title={`${new Date(d.start).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}: ${d.total ? Object.entries(d.counts).sort(([a], [b]) => rank(a) - rank(b)).map(([k, c]) => `${sourceUi(k).label} ${c}`).join(', ') : 'no changes'}`}>
            {Object.entries(d.counts).sort(([a], [b]) => rank(a) - rank(b)).map(([k, c]) => <div key={k} style={{ flexGrow: c, background: `var(${sourceUi(k).token})` }} />)}
          </div>
        ))}
      </div>
      <div className="num mt-1 flex justify-between px-1 text-xs text-tx3"><span>{new Date(days[0].start).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span><span>today</span></div>
      <div className="divider my-3" />
      <div className="label px-1 pb-1">Newest</div>
      <ul>
        {recent.map(n => (
          <li key={n.id}>
            <button type="button" className="row w-full text-left" title={`Fly the globe to ${title(n)} and open its card`} onClick={() => focus(n.id)}>
              <Dot source={sourceKey(n)} />
              <span className="min-w-0 flex-1 truncate">{title(n)}</span>
              <span className="num shrink-0 text-xs text-tx3">{ago(n.mtimeMs!)}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}

function Activity({ data }: { data: GraphData | null }) {
  // The whole turn, newest first: the written record of what is lit on the globe. It empties when the next prompt is sent.
  const items = useGraphActivity(s => s.items)
  const hidden = useGraphView(s => s.hidden)
  const hidePrivate = useGraphView(s => s.hidePrivate)
  // The best-connected nodes: where most of the knowledge meets. Bars are relative to the top one.
  const hubs = useMemo(() => (data ? data.nodes.filter(n => n.kind !== 'core' && !n.quiet && !hidden.includes(sourceKey(n))).sort((a, b) => b.degree - a.degree).slice(0, 8) : []), [data, hidden])
  const top = Math.max(1, hubs[0]?.degree ?? 1)
  return (
    <>
      <div className="label flex items-baseline justify-between px-1 pb-1"><span>This turn</span>{items.length > 0 && <span className="num text-xs text-tx2">{items.length}</span>}</div>
      {items.length === 0 ? <p className="px-1 text-tx3">Notes, skills and memories light up here as Hermes reads and writes them, and stay until the next prompt.</p> : (
        <ul>
          {items.map(item => (
            <li key={`${item.at}:${item.nodeId}:${item.kind}`}>
              <button type="button" className="row w-full text-left" title={`Fly the globe to ${isPrivateSource(item.source) && hidePrivate ? 'Private note' : item.title} and open its card`} onClick={() => focus(item.nodeId)}>
                <span className="num shrink-0 text-xs text-tx3">{new Date(item.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
                {item.kind === 'read' ? <BookOpen {...ICON} aria-label="Read" className="shrink-0" style={{ color: 'var(--g-active)' }} /> : <Pencil {...ICON} aria-label="Write" className="shrink-0" style={{ color: 'var(--g-new)' }} />}
                <span className="min-w-0 flex-1 truncate">{isPrivateSource(item.source) && hidePrivate ? 'Private note' : item.title}</span>
                <Dot source={item.source} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="divider my-3" />
      <div className="label px-1 pb-1">Most connected</div>
      <ul>
        {hubs.map(n => (
          <li key={n.id}>
            <button type="button" className="row w-full text-left" title={`Fly the globe to ${shownTitle(n, hidePrivate)} and open its card`} onClick={() => focus(n.id)}>
              <Dot source={sourceKey(n)} />
              <span className="min-w-0 flex-1 truncate">{shownTitle(n, hidePrivate)}</span>
              <span className="h-1.5 w-16 shrink-0 rounded-full bg-sunk"><span className="block h-full rounded-full bg-tx3" style={{ width: `${Math.max(6, (n.degree / top) * 100)}%` }} /></span>
              <span className="num w-8 shrink-0 text-right text-xs text-tx3">{n.degree}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}

export function KnowledgePanel({ data, health }: { data: GraphData | null; health: GraphHealth | null }) {
  return (
    <div className="know-panel h-full min-h-0">
      <div className="know-grid grid h-full min-h-0 gap-2 p-2">
        <Pane label="Sources"><Sources data={data} health={health} /></Pane>
        <Pane label="Knowledge pulse"><Pulse data={data} /></Pane>
        <Pane label="Activity"><Activity data={data} /></Pane>
      </div>
    </div>
  )
}
