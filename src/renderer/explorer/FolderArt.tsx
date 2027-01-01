import { GitBranch, LockKeyhole } from 'lucide-react'
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { type FxEntry, type FxPeek, KIND_NAME, sizeText } from '../../shared/explorer'
import { useHost } from '../ui/host'
import { useAsked } from './asked'
import { EntryIcon, kindKey, pathKey } from './icons'
import { Thumb } from './Thumb'
import { useExplorer } from './useExplorer'

/** A folder that shows what is in it: up to three of its files stand between its back and its flap, and pointing at it for a
 *  moment tells the rest. Windows shows one file and no number. */

const usePeek = (e: FxEntry, on = true) => useAsked<FxPeek>(on && e.dir ? `peek|${e.path}|${e.mtime}` : null, () => window.fx!.peek(e.path))
const many = (n: number, one: string, more: string) => `${n.toLocaleString()} ${n === 1 ? one : more}`

// Where each sheet stands, in parts of the folder's width and height: the first in front, the others behind it and a little lower.
const PLACES: Record<number, Array<[x: number, y: number, w: number]>> = { 1: [[0.09, 0.15, 0.82]], 2: [[0.07, 0.15, 0.5], [0.5, 0.2, 0.43]], 3: [[0.06, 0.15, 0.42], [0.41, 0.19, 0.31], [0.66, 0.23, 0.28]] }
const FLAP = 0.65

export function FolderArt({ e, w, h }: { e: FxEntry; w: number; h: number }) {
  const own = useExplorer(s => Boolean(s.icons[pathKey(e.path)] ?? s.icons[kindKey(e)]))
  const peek = usePeek(e, !own)
  if (own) return <EntryIcon e={e} size={Math.round(h * 0.6)} />
  const fw = Math.round(Math.min(w * 0.98, h * 1.3)), fh = Math.round(fw / 1.32), r = Math.max(4, fw * 0.035)
  const tab = fw * 0.36, top = fh * 0.085, flap = Math.round(fh * FLAP)
  const show = (peek?.show ?? []).slice(0, fw < 150 ? 2 : 3), places = PLACES[show.length] ?? []
  const empty = Boolean(peek && !peek.files && !peek.folders)
  const count = peek ? peek.files + peek.folders : 0
  return (
    <div data-fx-folder={peek === undefined ? 'waiting' : peek === null ? 'closed' : show.length} aria-hidden="true" className="relative shrink-0" style={{ width: fw, height: fh }}>
      <svg width={fw} height={fh} className={`absolute inset-0 ${empty ? 'opacity-45' : ''}`} aria-hidden="true">
        <path d={`M0 ${r} Q0 0 ${r} 0 H${tab - r} Q${tab} 0 ${tab + r * 0.7} ${top * 0.5} L${tab + r * 1.2} ${top * 0.8} Q${tab + r * 1.6} ${top} ${tab + r * 2.4} ${top} H${fw - r} Q${fw} ${top} ${fw} ${top + r} V${fh - r} Q${fw} ${fh} ${fw - r} ${fh} H${r} Q0 ${fh} 0 ${fh - r} Z`} fill="var(--fold-back)" />
      </svg>
      {show.map((x, i) => {
        const [px, py, pw] = places[i], sw = Math.round(fw * pw), sh = Math.round(fh * (0.94 - py)), seen = Math.round(fh * (FLAP - py))
        return <div key={x.path} className="absolute flex items-center justify-center overflow-hidden rounded-sm bg-sf4 shadow-[0_0_0_1px_var(--ln2),0_2px_6px_var(--vig)]" style={{ left: Math.round(fw * px), top: Math.round(fh * py), width: sw, height: sh, zIndex: 3 - i }}><Thumb e={x} px={sw > 90 ? 256 : 96} icon={Math.round(Math.min(sw, seen) * 0.66)} w={sw} h={sh} seen={seen} /></div>
      })}
      <div className="absolute inset-x-0 bottom-0 z-[4] flex items-end gap-1.5 px-2 pb-1 text-xs text-tx" style={{ top: flap, background: empty ? 'color-mix(in oklab, var(--fold-front) 45%, transparent)' : 'var(--fold-front)', borderRadius: r, boxShadow: 'inset 0 1px 0 var(--fold-edge)' }}>
        {fw < 118 || !peek ? peek === null ? <LockKeyhole size={13} strokeWidth={1.5} className="mb-0.5" aria-label="Windows does not let you look inside" /> : null : <><span className="num min-w-0 flex-1 truncate">{empty ? 'Empty' : many(count, 'item', 'items')}</span>{peek.git ? <GitBranch size={13} strokeWidth={1.5} className="mb-0.5 shrink-0" aria-label="Git repository" /> : null}</>}
      </div>
    </div>
  )
}
// ---- pointing at a folder ----

const WAIT = 550
const WIDTH = 300
const COLOURS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)']

function PeekCard({ e, box }: { e: FxEntry; box: DOMRect }) {
  const peek = usePeek(e), host = useHost(), card = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(box.top)
  useEffect(() => { const tall = card.current?.offsetHeight ?? 0; setTop(Math.max(8, Math.min(box.top, host.innerHeight - tall - 8))) }, [peek, box, host])
  if (!peek) return null
  // Beside the tile, so the row above and the one below stay in sight; over the far end of a list's row, where no name is.
  const left = box.right + 8 + WIDTH < host.innerWidth ? box.right + 8 : box.width > WIDTH * 1.5 ? box.right - WIDTH - 8 : Math.max(8, box.left - WIDTH - 8)
  const parts = peek.kinds.slice(0, 4), rest = peek.kinds.slice(4).reduce((n, k) => n + k.count, 0)
  const legend = [...parts.map((k, i) => ({ colour: COLOURS[i], count: k.count, name: many(k.count, ...KIND_NAME[k.kind]) })), ...(rest ? [{ colour: 'var(--series-rest)', count: rest, name: `${rest.toLocaleString()} more` }] : [])]
  return createPortal(
    <div ref={card} role="tooltip" data-fx-peek className="glass-menu pointer-events-none fixed z-[120] rounded-lg p-3" style={{ left, top, width: WIDTH }}>
      <p className="break-words text-sm font-medium text-tx">{e.name}</p>
      <p className="num text-xs text-tx3">{peek.files || peek.folders ? [peek.folders ? many(peek.folders, 'folder', 'folders') : '', peek.files ? `${many(peek.files, 'file', 'files')}, ${sizeText(peek.bytes)}` : ''].filter(Boolean).join(' and ') : 'Empty'}</p>
      {peek.files ? (
        <>
          <div className="mt-2.5 flex h-1.5 gap-px overflow-hidden rounded-full" aria-hidden="true">{legend.map(k => <span key={k.name} style={{ flex: `${k.count} 1 3px`, background: k.colour }} />)}</div>
          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-tx2">{legend.map(k => <span key={k.name} className="num flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm" style={{ background: k.colour }} />{k.name}</span>)}</div>
        </>
      ) : null}
      {peek.newest.length ? (
        <>
          <p className="mb-1 mt-3 text-xs text-tx3">Recently changed</p>
          <ul className="space-y-1">{peek.newest.map(x => <li key={x.path} className="flex h-6 items-center gap-2 text-sm text-tx2"><span className="flex h-6 w-7 shrink-0 items-center justify-center overflow-hidden rounded-sm">{x.dir ? <EntryIcon e={x} size={16} /> : <Thumb e={x} px={96} icon={16} />}</span><span className="min-w-0 flex-1 truncate">{x.name}</span><span className="num shrink-0 text-xs text-tx3">{ago(x.mtime)}</span></li>)}</ul>
        </>
      ) : null}
    </div>, host.document.body)
}
const SPANS: Array<[number, string]> = [[365 * 86_400_000, 'y'], [30 * 86_400_000, 'mo'], [7 * 86_400_000, 'w'], [86_400_000, 'd'], [3_600_000, 'h'], [60_000, 'min']]
export function ago(ms: number, now = Date.now()): string {
  const past = now - ms, span = SPANS.find(([size]) => past >= size)
  return span ? `${Math.floor(past / span[0])} ${span[1]}` : 'now'
}

/** Handlers for a folder's row or tile, and its card once the pointer has rested there. Any press, key, wheel or menu ends it. */
export function usePeekCard(e: FxEntry): { hover: { onMouseEnter?(ev: MouseEvent): void; onMouseLeave?(): void }; card: ReactNode } {
  const host = useHost()
  const [box, setBox] = useState<DOMRect | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const hide = () => { clearTimeout(timer.current); setBox(null) }
  useEffect(() => () => clearTimeout(timer.current), [])
  const [near, setNear] = useState(false)
  useEffect(() => {
    if (!near) return
    const ends = ['mousedown', 'keydown', 'wheel', 'blur', 'dragenter'] as const
    for (const name of ends) host.addEventListener(name, hide, true)
    return () => { for (const name of ends) host.removeEventListener(name, hide, true) }
  }, [near, host])
  if (!e.dir) return { hover: {}, card: null }
  return {
    hover: { onMouseEnter: ev => { const el = ev.currentTarget as HTMLElement; setNear(true); clearTimeout(timer.current); if (!ev.buttons) timer.current = setTimeout(() => setBox(el.getBoundingClientRect()), WAIT) }, onMouseLeave: () => { setNear(false); hide() } },
    card: box ? <PeekCard e={e} box={box} /> : null
  }
}
