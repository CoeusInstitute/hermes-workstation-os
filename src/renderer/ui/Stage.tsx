import { Minus, Plus } from 'lucide-react'
import { type PointerEvent, type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { useHost } from './host'

/** A picture or a video in its box: the wheel zooms where the pointer is, a drag moves it, a double click goes between fitted
 *  and its real size. */

interface Size { w: number; h: number }
/** `scale` null: fitted, and fitted again whenever the box changes. `x` and `y`: how far its middle lies from the box's. */
export interface Look { scale: number | null; x: number; y: number }
export const FITTED: Look = { scale: null, x: 0, y: 0 }
const MOST = 16

/** The whole of it in view, never enlarged. */
export const fitScale = (room: Size, size: Size): number => Math.min(1, room.w / size.w, room.h / size.h)
/** Moved no further than its own edge. */
export function hold(look: Look, room: Size, size: Size): Look {
  if (look.scale === null) return FITTED
  const x = Math.max(0, (size.w * look.scale - room.w) / 2), y = Math.max(0, (size.h * look.scale - room.h) / 2)
  return { scale: look.scale, x: Math.min(x, Math.max(-x, look.x)), y: Math.min(y, Math.max(-y, look.y)) }
}
/** Zoomed to a scale with the point `at` (from the middle of the box) staying where it is. Smaller than fitted is fitted. */
export function zoomTo(look: Look, scale: number, room: Size, size: Size, at = { x: 0, y: 0 }): Look {
  const fit = fitScale(room, size), to = Math.min(MOST, scale), by = to / (look.scale ?? fit)
  if (to <= fit * 1.001) return FITTED
  return hold({ scale: to, x: at.x - (at.x - look.x) * by, y: at.y - (at.y - look.y) * by }, room, size)
}

const PAD = 12
/** On the strip at the foot of a video where its own controls are: a drag there is its seek bar's. */
const onControls = (e: PointerEvent) => (e.target as Element).tagName === 'VIDEO' && e.clientY > (e.target as Element).getBoundingClientRect().bottom - 72
/** `size` null: not known yet, and the child fills the box until it is. `locked`: a drag belongs to what lies on the picture. */
export function Stage({ size, locked = false, children }: { size: Size | null; locked?: boolean; children: ReactNode }) {
  const host = useHost()
  const box = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState<Size>({ w: 0, h: 0 })
  const [look, setLook] = useState(FITTED)
  const from = useRef<{ x: number; y: number; look: Look } | null>(null)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const read = () => setRoom({ w: Math.max(1, el.clientWidth - PAD * 2), h: Math.max(1, el.clientHeight - PAD * 2) })
    read()
    const watch = new host.ResizeObserver(read)
    watch.observe(el)
    return () => watch.disconnect()
  }, [host])
  const ready = size && room.w ? size : null
  const now = ready ? hold(look, room, ready) : FITTED
  const scale = ready ? now.scale ?? fitScale(room, ready) : 1
  const zoom = (by: number, at?: { x: number; y: number }) => { if (ready) setLook(old => { const l = hold(old, room, ready); return zoomTo(l, (l.scale ?? fitScale(room, ready)) * by, room, ready, at) }) }
  const middle = (e: { clientX: number; clientY: number }) => { const b = box.current!.getBoundingClientRect(); return { x: e.clientX - b.x - b.width / 2, y: e.clientY - b.y - b.height / 2 } }
  const end = () => { from.current = null }
  const button = (label: string, icon: ReactNode, act: () => void) => <button type="button" className="icon-btn !h-6 !w-6" aria-label={label} title={`${label} (mouse wheel)`} onClick={act}>{icon}</button>
  return (
    <div ref={box} data-stage={now.scale === null ? 'fit' : now.scale.toFixed(3)} className={`group/stage relative min-h-0 flex-1 touch-none overflow-hidden bg-sunk ${now.scale !== null && !locked ? 'cursor-grab active:cursor-grabbing' : ''}`}
      onWheel={e => zoom(Math.exp(-e.deltaY * 0.002), middle(e))}
      onDoubleClick={e => { if (!ready || locked || (e.target as HTMLElement).closest('button')) return; const fit = fitScale(room, ready); setLook(now.scale === null ? zoomTo(now, fit < 1 ? 1 : 2, room, ready, middle(e)) : FITTED) }}
      onPointerDown={(e: PointerEvent<HTMLDivElement>) => { if (e.button !== 0 || locked || now.scale === null || (e.target as HTMLElement).closest('button') || onControls(e)) return; from.current = { x: e.clientX, y: e.clientY, look: now } }}
      onPointerMove={e => { // captured once it moves: a click alone still plays or stops a video
        const d = from.current
        if (!d || !ready || (!e.currentTarget.hasPointerCapture(e.pointerId) && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 3)) return
        if (!(e.buttons & 1)) { end(); return }
        e.currentTarget.setPointerCapture(e.pointerId)
        setLook(hold({ ...d.look, x: d.look.x + e.clientX - d.x, y: d.look.y + e.clientY - d.y }, room, ready))
      }} onPointerUp={end} onPointerCancel={end}>
      <div className="absolute" style={ready ? { width: ready.w * scale, height: ready.h * scale, left: PAD + room.w / 2 + now.x - (ready.w * scale) / 2, top: PAD + room.h / 2 + now.y - (ready.h * scale) / 2 } : { inset: PAD }}>{children}</div>
      {ready ? (
        <div className={`absolute bottom-2 right-2 flex items-center rounded bg-pop shadow-card transition-opacity focus-within:opacity-100 group-hover/stage:opacity-100 ${now.scale === null ? 'opacity-0' : ''}`}>
          {button('Zoom out', <Minus size={13} strokeWidth={1.5} />, () => zoom(0.8))}
          <button type="button" className="num h-6 w-11 text-center text-xs text-tx2 hover:text-tx" title="Fit it to the panel again (double click)" data-stage-zoom onClick={() => setLook(FITTED)}>{Math.round(scale * 100)}%</button>
          {button('Zoom in', <Plus size={13} strokeWidth={1.5} />, () => zoom(1.25))}
        </div>
      ) : null}
    </div>
  )
}
