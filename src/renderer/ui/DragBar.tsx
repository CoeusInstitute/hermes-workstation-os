import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { PanelResizeHandle } from 'react-resizable-panels'
import { holdPages } from './frame'

const ICONS = { left: ChevronLeft, right: ChevronRight, up: ChevronUp, down: ChevronDown }
// Hidden, the panel has no width left, so the grip moves to the inner side of the bar, the way the panel comes back.
const EDGE = { right: 'left-0', left: 'right-0', up: 'bottom-0', down: 'top-0' }

export interface DragGrip { /** The way the panel will move. */ points: keyof typeof ICONS; hidden: boolean; label: string; title: string; onToggle(): void }

const bar = (row: boolean) => `group relative z-30 flex items-center justify-center bg-ln/70 transition-colors hover:bg-ln2 focus-visible:bg-ln2 data-[resize-handle-state=drag]:bg-ac ${row ? 'h-[3px] cursor-row-resize' : 'w-[3px] cursor-col-resize'}`
function Grip({ grip, row = false }: { grip: DragGrip; row?: boolean }) {
  const Icon = ICONS[grip.points]
  return (
    <button type="button" onClick={grip.onToggle} onKeyDownCapture={event => { if (event.key === 'Enter') event.stopPropagation() }} onDoubleClick={event => event.stopPropagation()} aria-label={grip.label} title={grip.title}
      className={`no-drag absolute flex items-center justify-center rounded bg-sf2 text-tx3 shadow-card transition-opacity hover:text-tx focus-visible:opacity-100 group-hover:opacity-100 ${row ? 'h-4 w-10' : 'h-10 w-4'} ${grip.hidden ? `opacity-100 ${EDGE[grip.points]}` : 'opacity-0'}`}>
      <Icon size={12} strokeWidth={1.5} />
    </button>
  )
}

/** The drag bar between two panels, the same everywhere in the window: a visible 3 px bar, lighter under the pointer, accent
 *  while it is dragged. `grip` adds the tab that hides the panel beside it and stays in view while that panel is hidden.
 *  `row`: between panels that lie above each other. The bar itself takes Enter for the panel before it, so the grip keeps its own. */
export function DragBar({ label, row = false, grip, onDragging }: { label?: string; row?: boolean; grip?: DragGrip; onDragging?(dragging: boolean): void }) {
  return <PanelResizeHandle aria-label={label} onDragging={onDragging} className={bar(row)}>{grip ? <Grip grip={grip} row={row} /> : null}</PanelResizeHandle>
}

/** The same bar beside a panel whose width is kept in pixels, in a floating window. `onDrag` gets the way from where the drag
 *  began; `onEnd` comes only after a real move. The arrow keys move it, a double click lets the panel size itself again. */
export function EdgeBar({ label, title, grip, onStart, onDrag, onEnd, onReset }: { label: string; title?: string; grip?: DragGrip; onStart(): void; onDrag(dx: number): void; onEnd(): void; onReset(): void }) {
  const from = useRef<{ x: number; moved: boolean; grip: boolean } | null>(null)
  useEffect(() => () => { if (from.current) holdPages(false) }, [])
  const pressed = useRef(false) // the press on the grip is answered below, not by the click that may follow it
  const done = (event: React.PointerEvent<HTMLElement>) => {
    const d = from.current
    from.current = null
    holdPages(false)
    delete event.currentTarget.dataset.resizeHandleState
    if (d?.moved) onEnd(); else if (d?.grip && event.type === 'pointerup') grip?.onToggle()
    setTimeout(() => { pressed.current = false })
  }
  return (
    <div role="separator" aria-orientation="vertical" aria-label={label} title={title} tabIndex={0} className={`${bar(false)} shrink-0 touch-none outline-none`}
      onPointerDown={event => {
        if (event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId) // a drag may begin on the grip too, as on the bars between docked panels
        event.currentTarget.dataset.resizeHandleState = 'drag'
        pressed.current = Boolean((event.target as HTMLElement).closest('button'))
        from.current = { x: event.clientX, moved: false, grip: pressed.current }
        holdPages(true)
        onStart()
      }}
      onPointerMove={event => { const d = from.current; if (!d || (!d.moved && Math.abs(event.clientX - d.x) < 2)) return; d.moved = true; onDrag(event.clientX - d.x) }}
      onPointerUp={done} onPointerCancel={done} onLostPointerCapture={done} onDoubleClick={onReset}
      onKeyDown={event => { const dx = event.key === 'ArrowLeft' ? -24 : event.key === 'ArrowRight' ? 24 : 0; if (!dx) return; event.preventDefault(); event.stopPropagation(); onStart(); onDrag(dx); onEnd() }}>
      {grip ? <Grip grip={{ ...grip, onToggle: () => { if (!pressed.current) grip.onToggle() } }} /> : null}
    </div>
  )
}
