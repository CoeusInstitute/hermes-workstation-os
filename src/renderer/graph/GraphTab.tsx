import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, RotateCw } from 'lucide-react'
import { type ImperativePanelHandle, Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels'
import type { GraphData, GraphHealth } from '../../shared/graph-types'
import { useGraphActivity } from './activity'
import { sourceUi } from './colours'
import Globe from './Globe'
import { useGraphData } from './graphStore'
import { knowledgeHeaderPercent } from './knowledge'
import { KnowledgePanel } from './KnowledgePanel'

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; data: GraphData; health: GraphHealth | null }

/** Grace period after leaving the Graph tab before releasing its WebGL context (R3F calls forceContextLoss on unmount). */
export const GLOBE_IDLE_RELEASE_MS = 30_000

export default function GraphTab({ active = true, onOpenNote }: { active?: boolean; onOpenNote?(path: string): void }) {
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [globeMounted, setGlobeMounted] = useState(active)
  const cards = useRef<ImperativePanelHandle>(null)
  const FOLD_KEY = 'hermes-workstation:v1:knowledge-folded'
  const [folded, setFolded] = useState(() => { try { return localStorage.getItem(FOLD_KEY) === '1' } catch { return false } })
  const wrap = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(640)
  const headerPct = knowledgeHeaderPercent(height)
  const remember = (value: boolean) => { setFolded(value); try { localStorage.setItem(FOLD_KEY, value ? '1' : '0') } catch { /* a blocked store only loses the preference */ } }

  const [refresh, setRefresh] = useState<{ busy: boolean; failure: string | null }>({ busy: false, failure: null })
  // `silent` keeps the globe on screen; `diff` marks what the read found new as written by the agent (only a read that follows its write).
  // Resolves to the failure message, null, or undefined when a newer read started meanwhile and this one is dropped.
  const seq = useRef(0)
  const fetchAll = useCallback(async (silent = false, diff = silent): Promise<string | null | undefined> => {
    const mine = ++seq.current
    if (!silent) setLoad({ state: 'loading' })
    try {
      const [data, health] = await Promise.all([window.graph.scan(), window.graph.health().catch(() => null)])
      if (mine !== seq.current) return undefined
      useGraphActivity.getState().setLookup(data.nodes, data.edges, diff)
      useGraphData.getState().set(data)
      setLoad({ state: 'ready', data, health })
      return null
    } catch (error) {
      if (mine !== seq.current) return undefined
      const message = String((error as Error).message ?? error)
      if (!silent) setLoad({ state: 'error', message })
      return message
    }
  }, [])
  // The Refresh button reads without marking anything fresh: the user's own edits are not the agent's writes.
  const rescan = async () => { setRefresh({ busy: true, failure: null }); setRefresh({ busy: false, failure: (await fetchAll(true, false)) ?? null }) }
  useEffect(() => { void fetchAll() }, [fetchAll])
  // A panel restored already folded must not look expanded: fold it once the handle exists.
  useEffect(() => { if (folded) cards.current?.collapse() }, [folded, headerPct])
  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const ro = new ResizeObserver(() => setHeight(el.clientHeight))
    ro.observe(el)
    setHeight(el.clientHeight)
    return () => ro.disconnect()
  }, [])
  // Release the Three.js WebGL context after leaving the Graph tab so ANGLE/D3D11 GPU buffers are freed while browsing.
  useEffect(() => {
    if (active) { setGlobeMounted(true); return }
    const timer = setTimeout(() => setGlobeMounted(false), GLOBE_IDLE_RELEASE_MS)
    return () => clearTimeout(timer)
  }, [active])
  // A note Hermes just wrote changes the graph: reread it shortly after, keeping the globe on screen meanwhile.
  const stale = useGraphActivity(s => s.stale)
  useEffect(() => {
    if (!stale) return
    const timer = setTimeout(() => void fetchAll(true).then(failure => { if (failure !== undefined) setRefresh(r => ({ ...r, failure })) }), 3000)
    return () => clearTimeout(timer)
  }, [stale, fetchAll])
  // Manual Notes-Vault clips rescan the globe without diffing so user-clipped notes are never marked as agent-created.
  useEffect(() => {
    const onRefresh = () => { void fetchAll(false) }
    window.addEventListener('hw:graph-refresh', onRefresh)
    return () => window.removeEventListener('hw:graph-refresh', onRefresh)
  }, [fetchAll])

  const ready = load.state === 'ready' ? load : null
  const missing = ready ? ready.data.stats.missingRoots.map(id => sourceUi(id).label) : []
  return (
    <div ref={wrap} className="h-full min-h-0">
    <PanelGroup direction="vertical" autoSaveId="hermes-workstation:v1:graph-split" className="h-full min-h-0">
      <Panel id="globe" order={1} defaultSize={62} minSize={30}>
        {ready && globeMounted && <Globe data={ready.data} health={ready.health} onOpenNote={onOpenNote} />}
        {load.state === 'loading' && <p className="label p-4">Reading the vaults…</p>}
        {load.state === 'error' && (
          <div role="alert" className="flex items-center gap-3 p-4 text-sm text-rk">
            <span>Could not read the knowledge graph: {load.message}</span>
            <button type="button" className="btn" onClick={() => void fetchAll()}>Retry</button>
          </div>
        )}
      </Panel>
      <PanelResizeHandle className="flex h-[3px] cursor-row-resize bg-ln transition-colors hover:bg-ln2 data-[resize-handle-state=drag]:bg-ac" />
      <Panel id="knowledge" order={2} defaultSize={38} minSize={18} collapsible collapsedSize={headerPct} ref={cards}
        onCollapse={() => remember(true)} onExpand={() => remember(false)}>
        <div className="flex h-full min-h-0 flex-col">
          <div className="flex h-[34px] shrink-0 items-center gap-2 border-b border-ln bg-bg3 px-2">
            <span className="label shrink-0">Knowledge</span>
            <span className="num min-w-0 flex-1 truncate text-xs text-tx3">{ready ? `${ready.data.nodes.filter(n => n.kind === 'note').length} notes · ${ready.data.edges.length.toLocaleString()} links · ${ready.health ? `${ready.health.memory.filter(m => m.chars < m.cap).length}/${ready.health.memory.length} memory files ok` : 'memory n/a'}` : 'reading the vaults…'}</span>
            {missing.length ? <span role="status" className="shrink-0 truncate text-xs text-ng" style={{ maxWidth: '40%' }} title={`Vault folders not found, so not shown on the globe: ${missing.join(', ')}.`}>Not found: {missing.join(', ')}</span> : null}
            {refresh.failure ? <span role="alert" className="shrink-0 truncate text-xs text-rk" style={{ maxWidth: '30%' }} title={refresh.failure}>Refresh failed</span> : null}
            <button type="button" className="icon-btn !h-6 !w-6 shrink-0" aria-label="Rescan vaults and memory" title="Read the vaults and memory again and redraw the globe" disabled={load.state === 'loading' || refresh.busy} onClick={() => void rescan()}>
              <RotateCw size={12} strokeWidth={1.5} className={load.state === 'loading' || refresh.busy ? 'animate-spin' : ''} />
            </button>
            <button type="button" className="icon-btn !h-6 !w-6 shrink-0" aria-label={folded ? 'Expand the knowledge cards' : 'Collapse the knowledge cards'}
              title={folded ? 'Show the knowledge cards under the globe' : 'Hide the knowledge cards under the globe'} onClick={() => { remember(!folded); if (folded) cards.current?.expand(); else cards.current?.collapse() }}>
              {folded ? <ChevronUp size={14} strokeWidth={1.5} /> : <ChevronDown size={14} strokeWidth={1.5} />}
            </button>
          </div>
          <div className="min-h-0 flex-1">{folded ? null : <KnowledgePanel data={ready?.data ?? null} health={ready?.health ?? null} />}</div>
        </div>
      </Panel>
    </PanelGroup>
    </div>
  )
}
