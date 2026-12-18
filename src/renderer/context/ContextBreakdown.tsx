import { ArrowDownRight, FileText, GripHorizontal, X } from 'lucide-react'
import { type CSSProperties, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { actionBlock } from '../chat/messageActions'
import { sessionTitle } from '../chat/panes'
import { type CompressResult, useChat } from '../chat/useChat'
import { useSessions } from '../sessions/useSessions'
import { waitsAtHermes } from '../chat/queue'
import { useModalDrag } from '../ui/Modal'
import { TerminalSpinner } from '../ui/TerminalLoader'
import { useTwoClick } from '../ui/twoClick'

interface Category { id: string; label: string; tokens: number }
interface ContextFile { label: string; path: string; chars: number; est_tokens: number; loaded: boolean; status: string }
interface Breakdown {
  categories?: Category[]; context_max?: number; context_used?: number; context_percent?: number
  estimated_total?: number; context_source?: string; context_files?: ContextFile[]
}

const compact = (n?: number) => (n === undefined ? '' : n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))
// The gateway names its own colours for another theme; use this app's tokens instead, strongest category first.
const SWATCH = ['--ac', '--nu', '--ps', '--tx2', '--tx3', '--ng', '--rk']
const PANEL_W = 330

/** The context bar and, on click, what fills the window: category by category, then which rule and memory files were loaded
 *  and which were skipped. Rendered through a body portal clamped to the window so narrow columns never clip it. */
export function ContextBreakdown({ percent, used, max }: { percent: number | null; used?: number; max?: number }) {
  const sessionId = useChat(s => s.sessionId)
  // A session that is only being read is not held by the gateway, which answers "session not found"; ask only once attached.
  const attached = useChat(s => s.subscriptionId !== null)
  const name = useSessions(s => sessionTitle(s.rows, sessionId ?? ''))
  const busy = useChat(s => s.turn.busy)
  const compressions = useChat(s => s.turn.usage?.compressions ?? 0)
  const waiting = useChat(s => waitsAtHermes(s.queue))
  const [place, setPlace] = useState<CSSProperties | null>(null)
  const [data, setData] = useState<Breakdown | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [compressing, setCompressing] = useState(false)
  const [squeezed, setSqueezed] = useState<CompressResult | null>(null)
  const [squeezeError, setSqueezeError] = useState<string | null>(null)
  const two = useTwoClick()
  const trigger = useRef<HTMLButtonElement>(null)
  const open = place !== null
  const drag = useModalDrag(open)
  const panel = drag.panelRef
  const fill = percent === null ? '' : percent >= 85 ? 'bg-rk' : percent >= 60 ? 'bg-ac' : 'bg-ps'

  const close = () => setPlace(null)
  const toggle = () => {
    if (open || !trigger.current) return close()
    const rect = trigger.current.getBoundingClientRect()
    const left = Math.max(8, Math.min(rect.right - PANEL_W, window.innerWidth - PANEL_W - 8))
    const top = Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - 360))
    setPlace({ position: 'fixed', left, top, width: PANEL_W, maxHeight: Math.max(200, window.innerHeight - top - 12) })
  }

  useEffect(() => { setData(null); setError(null); setSqueezed(null); setSqueezeError(null); setCompressing(false) }, [sessionId])

  // It rewrites what the model sees of the conversation and can take minutes: two clicks, and the button says it is working.
  const blocked = !attached ? 'The session is only being read. Send a message in it first.' : actionBlock(busy, waiting)
  const compress = () => {
    const id = sessionId
    setCompressing(true)
    setSqueezed(null)
    setSqueezeError(null)
    useChat.getState().compress().then(
      out => {
        if (useChat.getState().sessionId !== id) return
        setSqueezed(out)
        // The figures changed: read the breakdown again now (the effect above rereads only when a turn starts or ends).
        void window.gw.request<Breakdown>('session.context_breakdown', { session_id: id }).then(d => { if (useChat.getState().sessionId === id) setData(d) }).catch(e => { if (useChat.getState().sessionId === id) setError(String((e as Error).message)) })
      },
      e => { if (useChat.getState().sessionId === id) setSqueezeError(String((e as Error)?.message ?? e)) }
    ).finally(() => { if (useChat.getState().sessionId === id) setCompressing(false) })
  }

  useEffect(() => {
    if (!open || !sessionId || !attached) return
    let stale = false
    setError(null)
    void window.gw.request<Breakdown>('session.context_breakdown', { session_id: sessionId })
      .then(d => { if (!stale) setData(d) })
      .catch(e => { if (!stale) setError(String((e as Error).message)) })
    return () => { stale = true }
  }, [open, sessionId, attached, busy, compressions]) // a turn starting/ending or an off-turn compaction rereads it

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      const t = event.target as Node
      if (!trigger.current?.contains(t) && !panel.current?.contains(t)) close()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close() }
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)  // a click into a canvas page raises no mousedown here
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey, true); window.removeEventListener('resize', close); window.removeEventListener('blur', close) }
  }, [open, panel])

  const ceiling = data?.context_max || max || 1
  const cats = [...(data?.categories ?? [])].sort((a, b) => b.tokens - a.tokens)
  const files = data?.context_files ?? []
  const loaded = files.filter(f => f.loaded)

  return (
    <div className="relative">
      <button ref={trigger} type="button" className="block w-full text-left" aria-expanded={open} aria-label={`Context window ${percent === null ? 'use unknown' : `${percent}% used`}, open the breakdown`} title={open ? 'Close the context breakdown (Esc)' : 'Show what fills the context window, by kind of content'} onClick={toggle}>
        {/* Square ends, like the tabs: the bar is a rule in a grid of straight edges, not a pill. */}
        <span className="block h-2 w-full overflow-hidden bg-n2">
          {percent !== null ? <span className={`block h-full ${fill}`} style={{ width: `${Math.min(100, Math.max(2, percent))}%` }} /> : null}
        </span>
        <span className="mt-1.5 flex items-baseline justify-between">
          <span className="label">Context{percent === null ? '' : <span className="ml-2 text-tx2">{percent}%</span>}</span>
          <span className={`num text-xs ${max || used ? 'text-tx2' : 'text-tx3'}`}>{max ? `${compact(used)} / ${compact(max)}` : used ? compact(used) : 'n/a'}</span>
        </span>
      </button>
      {place ? createPortal(
        <div ref={panel} className="glass-menu no-drag z-[100] overflow-y-auto rounded-xl p-3" style={{ ...place, ...(drag.style ?? {}) }} role="dialog" aria-label="Context breakdown">
          <div className={`flex items-center gap-2 select-none ${drag.dragging ? 'cursor-grabbing' : 'cursor-grab'}`} title="Drag to move. Double-click to reset." {...drag.handleProps}>
            <span className="flex-1 text-sm font-medium text-tx">Context breakdown</span>
            {(data?.context_max ?? max) ? <span className="num text-xs text-tx2">{compact(data?.context_used ?? used)} / {compact(data?.context_max ?? max)}</span> : <span className="text-xs text-tx2">Not measured yet</span>}
            <GripHorizontal size={13} strokeWidth={1.5} className="modal-grip shrink-0" aria-hidden="true" />
            <button type="button" className="icon-btn !h-6 !w-6 shrink-0" aria-label="Close" title="Close Context breakdown (Esc)" onClick={close}><X size={13} strokeWidth={1.5} /></button>
          </div>
          {error ? <p role="alert" className="mt-2 text-xs text-rk">Breakdown unavailable: {error}</p> : null}
          {!sessionId ? <p className="mt-2 text-xs text-tx2">Open a session to see what fills its context.</p> : null}
          {sessionId && !attached ? <p className="mt-2 text-xs text-tx2">The breakdown appears once a message is sent in this session.</p> : null}
          {sessionId && attached && !data && !error ? <p className="mt-2 text-xs text-tx2">Reading…</p> : null}
          {sessionId ? (
            <div className="mt-2">
              <button type="button" className={`btn btn-secondary w-full justify-center ${two.armed === 'compress' ? '!border-ac !text-ac' : ''}`} disabled={Boolean(blocked) || compressing} aria-busy={compressing}
                title={blocked || (two.armed === 'compress' ? `Click again to compress "${name}". It rewrites what Hermes sees of the conversation and can take minutes.` : `Summarize the older part of "${name}" to free room in the context. Takes a second click. The conversation goes on in the same session.`)}
                onClick={() => { if (two.confirm('compress')) compress() }}>
                {compressing ? <><TerminalSpinner /><span>Compressing…</span></> : two.armed === 'compress' ? 'Compress now? Click again' : 'Compress conversation'}
              </button>
              {squeezed ? <p role="status" className="mt-1 whitespace-pre-line text-xs text-tx2">{squeezed.headline}{squeezed.detail ? `\n${squeezed.detail}` : ''}</p> : null}
              {squeezeError ? <p role="alert" className="mt-1 text-xs text-rk">Could not compress the conversation: {squeezeError}</p> : null}
            </div>
          ) : null}
          {data ? (
            <>
              <div className="mt-2 flex h-2 overflow-hidden bg-n2">
                {cats.map((c, i) => <span key={c.id} style={{ width: `${Math.max(0.5, (c.tokens / ceiling) * 100)}%`, background: `var(${SWATCH[i % SWATCH.length]})` }} title={`${c.label}: ${compact(c.tokens)}`} />)}
              </div>
              <ul className="mt-2 space-y-1">
                {cats.map((c, i) => (
                  <li key={c.id} className="flex items-baseline gap-2 text-xs">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: `var(${SWATCH[i % SWATCH.length]})` }} />
                    <span className="min-w-0 flex-1 truncate text-tx2">{c.label}</span>
                    <span className="num text-tx3">{compact(c.tokens)}</span>
                    <span className="num w-9 text-right text-tx3">{Math.round((c.tokens / ceiling) * 100)}%</span>
                  </li>
                ))}
              </ul>
              <div className="divider my-2" />
              <p className="num text-xs text-tx3">{loaded.length} of {files.length} rule and memory files loaded{data.context_source ? ` · ${data.context_source.replace(/_/g, ' ')}` : ''}</p>
              {files.length > 0 ? (
                <ul className="mt-1 max-h-[170px] space-y-0.5 overflow-y-auto">
                  {files.map(f => (
                    <li key={f.path} className="flex items-center gap-2 text-xs" title={f.path}>
                      <FileText size={11} strokeWidth={1.5} className={f.loaded ? 'shrink-0 text-ps' : 'shrink-0 text-tx3'} />
                      <span className={`min-w-0 flex-1 truncate ${f.loaded ? 'text-tx2' : 'text-tx3'}`}>{f.label}</span>
                      <span className="num shrink-0 text-tx3">{f.loaded ? compact(f.est_tokens) : f.status}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {data.estimated_total && data.context_used && Math.abs(data.estimated_total - data.context_used) > 2000 ? (
                <p className="mt-1 flex items-center gap-1 text-xs text-tx3"><ArrowDownRight size={11} strokeWidth={1.5} />estimate {compact(data.estimated_total)}</p>
              ) : null}
            </>
          ) : null}
        </div>, document.body) : null}
    </div>
  )
}
