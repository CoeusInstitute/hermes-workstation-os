import { ChevronLeft, ChevronRight, Copy, GripHorizontal, Info, Star, type LucideIcon, X } from 'lucide-react'
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FloatButtons } from '../ui/floatWindow'
import { keysOf } from '../ui/host'
import { useModalDrag, useModalFocus, useScrimClose } from '../ui/Modal'
import { askAbout } from '../../shared/askText'
import { copyText, type Item, useRowMenu } from '../ui/rowMenu'

/** Catalog artwork, served by main (index.ts, `catalogArtResponse`): the window names an entry and never holds an address. */
export const pluginArt = (name: string): string => `hw-file://catalog/plugin/${encodeURIComponent(name)}`
/** Hermes's own editorial art, read from its checkout. */
export const officialArt = (file: string): string => `hw-file://catalog/art/${encodeURIComponent(file)}`

const WORDS: Record<string, string> = { ai: 'AI', api: 'API', cli: 'CLI', devops: 'DevOps', github: 'GitHub', mcp: 'MCP', mlops: 'MLOps', sdk: 'SDK', ui: 'UI' }
/** Display form of a slug: `software-development` reads `Software Development`; a domain stays as it is. */
export const capLabel = (value: string): string =>
  value.includes('.') ? value : value.split(/[-_/\s]+/).filter(Boolean).map(w => WORDS[w.toLowerCase()] ?? w.charAt(0).toUpperCase() + w.slice(1)).join(' ')

/** 1234 reads 1.2k. */
export const compact = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1).replace(/\.0$/, '')}k` : String(n))

const TINTS = ['var(--ac)', 'var(--nu)', 'var(--ps)', 'var(--ng)']
/** One of four token hues per kind, the same one every time, so a category keeps its colour across shelves. */
export function capTint(key: string): CSSProperties {
  let hash = 0
  for (const ch of key) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return { '--cap-tint': TINTS[hash % TINTS.length] } as CSSProperties
}

export function Stars({ count }: { count: number | null | undefined }) {
  return typeof count === 'number' && count > 0 ? (
    <span className="num inline-flex shrink-0 items-center gap-1 text-xs text-tx3" title={`${count} GitHub stars`}>
      <Star size={11} strokeWidth={1.5} />{compact(count)}
    </span>
  ) : null
}

/** The picture of a card: its artwork, or the kind's icon on a tinted field when there is none or it fails to load. */
function Art({ src, icon: Icon, tintKey, wide }: { src?: string | null; icon: LucideIcon; tintKey: string; wide?: boolean }) {
  const [failed, setFailed] = useState(false)
  const shape = `cap-art ${wide ? 'cap-art-wide' : ''}`
  return src && !failed ? (
    <div className={shape}><img alt="" loading="lazy" decoding="async" src={src} onError={() => setFailed(true)} /></div>
  ) : (
    <div className={`${shape} cap-art-blank`} style={capTint(tintKey)}><Icon size={wide ? 56 : 40} strokeWidth={1.1} /></div>
  )
}

export interface CapCardProps {
  title: string
  /** Names that are identifiers (a skill, an MCP server) are set in the mono face. */
  mono?: boolean
  by?: string
  description?: string
  icon: LucideIcon
  /** What decides the tint: the category or kind. */
  tintKey: string
  /** A string or null makes a pictured card (null draws the icon field); leave it out for a compact card with an icon tile. */
  art?: string | null
  /** State and facts, left of the footer. */
  chips?: ReactNode
  /** The card's own controls, right of the footer. */
  action?: ReactNode
  /** A line under the description: an error, a test result. */
  note?: ReactNode
  /** Opens the detail. Without it the title is plain text: a card never carries a control that does nothing. */
  onOpen?: () => void
  /** Switched off: the picture is dimmed. */
  off?: boolean
  /** Rows of its right-click menu, between Details and Copy name. */
  items?: Item[]
}

export function CapCard({ title, mono, by, description, icon: Icon, tintKey, art, chips, action, note, onOpen, off, items = [] }: CapCardProps) {
  const actions = useRowMenu()
  const pictured = art !== undefined
  const face = `block max-w-full truncate text-left text-base font-medium text-tx ${mono ? 'num' : ''}`
  return (
    <article className="cap-card" data-cap-card data-off={off || undefined} onContextMenu={e => actions.open(e, title, askAbout(`"${title}" in Capabilities`), [onOpen && { icon: Info, label: 'Details', on: onOpen }, ...items, { icon: Copy, label: 'Copy name', on: () => copyText(title) }, Boolean(description) && { icon: Copy, label: 'Copy description', on: () => copyText(description!) }])}>
      {actions.menu}
      {pictured ? <Art key={art ?? 'blank'} src={art} icon={Icon} tintKey={tintKey} /> : null}
      <div className="flex min-h-0 flex-1 flex-col gap-2 p-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          {pictured ? null : <span className="cap-icon" style={capTint(tintKey)}><Icon size={16} strokeWidth={1.5} /></span>}
          <div className="min-w-0 flex-1">
            {onOpen
              ? <button type="button" className={`cap-open ${face}`} title={title} aria-haspopup="dialog" onClick={onOpen}>{title}</button>
              : <span className={face} title={title}>{title}</span>}
            {by ? <p className="truncate text-xs text-tx3" title={by}>{by}</p> : null}
          </div>
        </div>
        {/* A fixed number of lines, filled or not: every card of a shelf then has one height and the footers share a row. */}
        <p className={`${pictured ? 'line-clamp-3 h-[54px]' : 'line-clamp-2 h-9 [text-wrap:balance]'} text-xs leading-[18px] text-tx2 [overflow-wrap:anywhere]`} title={description}>{description}</p>
        {note ? <div className="cap-act">{note}</div> : null}
        {chips || action ? (
          <div className="mt-auto flex min-w-0 items-center gap-2 pt-1">
            <div className="flex h-[18px] min-w-0 flex-1 flex-wrap items-center gap-1.5 overflow-hidden">{chips}</div>
            {action ? <div className="cap-act flex shrink-0 items-center gap-1">{action}</div> : null}
          </div>
        ) : null}
      </div>
    </article>
  )
}

/** The wide card of the featured slider: copy on the left, artwork fading in on the right. */
export function HeroCard({ title, by, description, art, chips, action, onOpen }: {
  title: string; by?: string; description?: string; art?: string | null; chips?: ReactNode; action?: ReactNode; onOpen(): void
}) {
  const [failedArt, setFailedArt] = useState<string | null>(null)
  const failed = Boolean(art && failedArt === art)
  return (
    <article className="cap-hero" data-cap-hero>
      {art && !failed ? <img className="cap-hero-art" alt="" decoding="async" src={art} data-editorial={art.includes('://catalog/art/') || undefined} onError={() => setFailedArt(art)} /> : null}
      {by ? <p className="truncate text-xs text-tx2">{by}</p> : null}
      <button type="button" className="cap-open truncate text-left text-[26px] font-semibold leading-8 text-tx" title={title} aria-haspopup="dialog" onClick={onOpen}>{title}</button>
      {description ? <p className="line-clamp-4 text-sm leading-[21px] text-tx2">{description}</p> : null}
      <div className="flex min-w-0 items-center gap-2 pt-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">{chips}</div>
        {action ? <div className="cap-act flex shrink-0 items-center gap-1">{action}</div> : null}
      </div>
    </article>
  )
}

/** The featured picks as slides: previous, next and one dot each. It moves only when asked: looping motion in this
 *  window is kept for the orbs and the graph (docs/areas/design-system.md, rule 8). One pick is shown bare. */
export function Slider({ label, slides }: { label: string; slides: ReactNode[] }) {
  const track = useRef<HTMLDivElement>(null)
  const [picked, setIndex] = useState(0)
  const count = slides.length
  const index = Math.min(picked, Math.max(0, count - 1))
  // While a slide requested by a button is on its way, the track's scroll position still names the slide it left.
  const moving = useRef(false)
  const moveTimer = useRef<number | null>(null)
  const go = (next: number) => {
    const node = track.current
    if (!node || !count) return
    const target = (next + count) % count
    moving.current = true
    if (moveTimer.current !== null) window.clearTimeout(moveTimer.current)
    moveTimer.current = window.setTimeout(() => { moving.current = false; moveTimer.current = null }, 700) // scrollend does not fire when the track is already there
    node.scrollTo({ left: target * node.clientWidth, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    setIndex(target)
  }
  if (count < 2) return <>{slides[0] ?? null}</>
  return (
    <div role="region" aria-roledescription="carousel" aria-label={label} data-cap-slider>
      {/* A swipe or a trackpad scroll moves the track by itself: keep the dots honest. */}
      <div className="cap-track" ref={track} onScrollEnd={() => { moving.current = false }}
        onScroll={e => { const w = e.currentTarget.clientWidth; if (w && !moving.current) setIndex(Math.round(e.currentTarget.scrollLeft / w)) }}>
        {slides.map((slide, i) => (
          <div key={i} role="group" aria-roledescription="slide" aria-label={`${i + 1} of ${count}`} inert={i !== index}>{slide}</div>
        ))}
      </div>
      <div className="flex items-center justify-center gap-3 pt-3">
        <button type="button" className="icon-btn !h-6 !w-6" aria-label="Previous featured" title="Show the previous featured pick" onClick={() => go(index - 1)}><ChevronLeft size={14} /></button>
        <div className="flex items-center gap-1.5">
          {slides.map((_, i) => (
            <button key={i} type="button" className="cap-dot" aria-label={`Featured ${i + 1} of ${count}`} title={`Show featured pick ${i + 1} of ${count}`} aria-current={i === index} onClick={() => go(i)} />
          ))}
        </div>
        <button type="button" className="icon-btn !h-6 !w-6" aria-label="Next featured" title="Show the next featured pick" onClick={() => go(index + 1)}><ChevronRight size={14} /></button>
      </div>
    </div>
  )
}

/** One shelf: a heading with what it holds, an optional way to see the rest, then its cards. */
export function Shelf({ title, count, blurb, more, children }: { title: string; count?: number; blurb?: string; more?: ReactNode; children: ReactNode }) {
  return (
    <section data-cap-shelf={title}>
      <header className="mb-3 flex items-end gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="flex items-baseline gap-2 text-lg font-semibold text-tx">
            <span className="truncate">{title}</span>
            {typeof count === 'number' ? <span className="num text-xs font-normal text-tx3">{count}</span> : null}
          </h3>
          {blurb ? <p className="mt-0.5 truncate text-xs text-tx3">{blurb}</p> : null}
        </div>
        {more}
      </header>
      {children}
    </section>
  )
}

/** A filter chip: pressed is the one in force. */
export function Chip({ on, count, onClick, children }: { on: boolean; count?: number; onClick(): void; children: ReactNode }) {
  return (
    <button type="button" className="cap-chip" aria-pressed={on} onClick={onClick}>
      <span>{children}</span>
      {typeof count === 'number' ? <span className="num text-tx3">{count}</span> : null}
    </button>
  )
}

/** The detail of one card: glass over the scrim, its picture on top, closed by Escape, the cross or a click outside. */
export function CapModal({ title, by, icon, tintKey, art, onClose, children }: {
  title: string; by?: string; icon: LucideIcon; tintKey: string; art?: string | null; onClose(): void; children: ReactNode
}) {
  const Icon = icon
  const drag = useModalDrag(true, 'window', { title, onClose })
  const pane = drag.panelRef
  useModalFocus(pane, true)
  const scrimHandlers = useScrimClose(onClose, true)
  useEffect(() => {
    // Capture phase, and nothing after it: a second Escape listener must not close something else as well.
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); onClose() }
    }
    return keysOf(pane, onKey)
  }, [onClose, pane])
  return createPortal(
    <div className="scrim fixed inset-0 z-[95] flex items-start justify-center pt-[6vh]" role="dialog" aria-modal="true" aria-label={title} data-cap-modal {...scrimHandlers}>
      {drag.wrap(<div ref={pane} tabIndex={-1} style={drag.style} className="modal-card glass no-drag flex max-h-[88vh] w-[min(860px,94vw)] flex-col overflow-hidden outline-none">
        <div className="min-h-0 flex-1 overflow-y-auto">
          {art ? <Art key={art} src={art} icon={Icon} tintKey={tintKey} wide /> : null}
          <div className={`flex items-center gap-3 px-5 pt-4 select-none ${drag.dragging ? 'cursor-grabbing' : 'cursor-grab'}`} title="Drag to move this dialog, also out to another screen. Double-click to re-center." {...drag.handleProps}>
            <span className="cap-icon" style={capTint(tintKey)}><Icon size={16} strokeWidth={1.5} /></span>
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-lg font-semibold text-tx" title={title}>{title}</h2>
              {by ? <p className="truncate text-xs text-tx2">{by}</p> : null}
            </div>
            <GripHorizontal size={14} strokeWidth={1.5} className="modal-grip shrink-0" aria-hidden="true" />
            <FloatButtons />
            <button type="button" className="icon-btn" aria-label="Close" title="Close this detail (Esc)" autoFocus onClick={onClose}><X size={15} strokeWidth={1.5} /></button>
          </div>
          <div className="space-y-3 px-5 pb-5 pt-3">{children}</div>
        </div>
      </div>)}
    </div>,
    document.body
  )
}
