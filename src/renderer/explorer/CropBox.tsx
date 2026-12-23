import { type PointerEvent, useEffect, useRef } from 'react'
import { type Crop, dragCrop } from './imageTools'

/** The crop drawn over the picture: drag its edges, corners or middle, or drag anywhere else for a new one. The arrow keys move
 *  it by a pixel, with Shift they size it; Enter saves, Escape leaves. */
const HANDLES = [['nw', 'left-0 top-0 cursor-nwse-resize'], ['n', 'left-1/2 top-0 cursor-ns-resize'], ['ne', 'left-full top-0 cursor-nesw-resize'], ['e', 'left-full top-1/2 cursor-ew-resize'], ['se', 'left-full top-full cursor-nwse-resize'], ['s', 'left-1/2 top-full cursor-ns-resize'], ['sw', 'left-0 top-full cursor-nesw-resize'], ['w', 'left-0 top-1/2 cursor-ew-resize']] as const
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

export function CropBox({ crop, pixels, onChange, onSave, onCancel }: { crop: Crop; /** The size it is saved from. */ pixels: { w: number; h: number }; onChange(crop: Crop): void; onSave(): void; onCancel(): void }) {
  const box = useRef<HTMLDivElement>(null)
  const drag = useRef<{ handle: string; x: number; y: number; from: Crop } | null>(null)
  useEffect(() => box.current?.focus({ preventScroll: true }), [])
  const at = (e: PointerEvent) => { const b = box.current!.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (e.clientX - b.x) / b.width)), y: Math.min(1, Math.max(0, (e.clientY - b.y) / b.height)) } }
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { handle: (e.target as HTMLElement).dataset.crop ?? 'new', ...at(e), from: crop }
  }
  const move = (e: PointerEvent) => {
    const d = drag.current
    if (!d) return
    const p = at(e)
    if (d.handle !== 'new') { onChange(dragCrop(d.from, d.handle, p.x - d.x, p.y - d.y)); return }
    const w = Math.abs(p.x - d.x), h = Math.abs(p.y - d.y)
    if (w > 0.01 && h > 0.01) onChange({ x: Math.min(p.x, d.x), y: Math.min(p.y, d.y), w, h }) // a click alone makes no crop of nothing
  }
  const end = () => { drag.current = null }
  return (
    <div ref={box} tabIndex={0} role="group" aria-label="Crop. Arrow keys move it, Shift and arrow keys size it, Enter saves, Escape leaves." data-fx-crop className="absolute inset-0 cursor-crosshair touch-none overflow-hidden outline-none"
      onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end}
      onKeyDown={e => {
        const arrow = ARROWS[e.key]
        if (!arrow && e.key !== 'Enter' && e.key !== 'Escape') return
        e.preventDefault(); e.stopPropagation()
        if (arrow) onChange(dragCrop(crop, e.shiftKey ? 'se' : 'move', arrow[0] / pixels.w, arrow[1] / pixels.h)); else if (e.key === 'Enter') onSave(); else onCancel()
      }}>
      <div data-crop="move" className="absolute crop-box cursor-move" style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%` }}>
        {HANDLES.map(([handle, where]) => <span key={handle} data-crop={handle} className={`absolute -ml-2 -mt-2 flex h-4 w-4 items-center justify-center before:pointer-events-none before:h-2 before:w-2 before:rounded-sm crop-handle before:content-[''] ${where}`} />)}
      </div>
    </div>
  )
}
