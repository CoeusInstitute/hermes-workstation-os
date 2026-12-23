import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'
import { useHost } from './host'

/** Where an open panel sits on screen, beside its button. Pure, so the clamping is testable. The panel is fixed to the
 *  window, never to a column, and is kept 8 px inside the window's left edge. */
export function panelPlace(button: { top: number; bottom: number; left: number; right: number }, view: { width: number; height: number },
  width: number, up: boolean, align: 'left' | 'right'): CSSProperties {
  const left = Math.max(8, Math.min(align === 'right' ? button.right - width : button.left, view.width - width - 8))
  const avail = up ? button.top - 12 : view.height - button.bottom - 12
  return { position: 'fixed', left, width, maxHeight: Math.max(120, Math.floor(avail)), ...(up ? { bottom: view.height - button.top + 4 } : { top: button.bottom + 4 }) }
}

/** Keys inside an open menu panel: the arrows walk its items (skipping disabled ones) and Escape closes it. */
export function menuKeys(event: { key: string; currentTarget: Element; preventDefault(): void }, close: () => void): void {
  if (event.key === 'Escape') { event.preventDefault(); return close() }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role=menuitem]:not(:disabled), [role=menuitemcheckbox]:not(:disabled), [role=menuitemradio]:not(:disabled), [role=option]:not(:disabled)')]
  if (!items.length) return
  event.preventDefault()
  const down = event.key === 'ArrowDown'
  const at = items.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLElement)
  items[at < 0 ? (down ? 0 : items.length - 1) : (at + (down ? 1 : -1) + items.length) % items.length].focus()
}

/** A dropdown button whose panel opens upward or downward, closes on Escape, on an outside click and when the window
 *  resizes. The panel is drawn in a portal on the page body: inside its column it was cut off by the column's
 *  `overflow-hidden`, which no z-index can escape (the composer's model list slid under the viewport). */
export function Menu({ label, icon, title, tip, children, up = false, align = 'right', width = 260, bare = false, trigger, flipHeight, disabled = false, className }: {
  label?: ReactNode; icon?: ReactNode; title: string; /** What the tooltip says, when the name (`title`, also the control's accessible name) is not enough. */ tip?: string; up?: boolean; align?: 'left' | 'right'; width?: number; bare?: boolean
  /** Classes for a button that is neither of the two standard ones (such as status-bar triggers). No chevron then. */
  trigger?: string
  /** If opening downward would clip a panel of this height below the viewport, open upward instead. */
  flipHeight?: number
  disabled?: boolean
  className?: string
  children: (close: () => void) => ReactNode
}) {
  const host = useHost()
  const [place, setPlace] = useState<CSSProperties | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const byKey = useRef(false)
  const open = place !== null
  // Focus that is inside the panel goes back to the trigger, so a keyboard user is not dropped on the page body.
  const close = () => { if (panel.current?.contains(host.document.activeElement)) button.current?.focus(); setPlace(null) }
  const toggle = () => {
    if (disabled) return
    if (open || !box.current) return close()
    const rect = box.current.getBoundingClientRect()
    const view = { width: host.innerWidth, height: host.innerHeight }
    const openUp = up || Boolean(flipHeight && rect.bottom + flipHeight + 12 > view.height && rect.top > view.height - rect.bottom)
    setPlace(panelPlace(rect, view, width, openUp, align))
  }

  // Opened from the keyboard: the first enabled row takes focus. A mouse open leaves focus alone (no ring).
  useEffect(() => {
    if (open && byKey.current) panel.current?.querySelector<HTMLElement>('[role=menuitem]:not(:disabled)')?.focus()
    byKey.current = false
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); close() } }
    // The panel is outside the button's box now, so a click inside either one is not an outside click.
    const onDown = (event: MouseEvent) => { const t = event.target as Node; if (!box.current?.contains(t) && !panel.current?.contains(t)) close() }
    host.addEventListener('keydown', onKey, true)
    host.addEventListener('mousedown', onDown)
    host.addEventListener('resize', close)
    host.addEventListener('blur', close) // a click into a canvas page raises no mousedown here, only this
    return () => { host.removeEventListener('keydown', onKey, true); host.removeEventListener('mousedown', onDown); host.removeEventListener('resize', close); host.removeEventListener('blur', close) }
  }, [open, host])

  return (
    <div ref={box} className={`relative no-drag ${className ?? ''}`}>
      <button ref={button} type="button" className={trigger ?? (bare ? 'icon-btn' : 'menu-btn')} disabled={disabled} aria-haspopup="menu" aria-expanded={open} aria-label={title} title={tip ?? title}
        onClick={event => { byKey.current = event.detail === 0; toggle() }}
        onKeyDown={event => { if (event.key === 'ArrowDown' && !open) { event.preventDefault(); byKey.current = true; toggle() } }}>
        {icon}
        {label}
        {bare || trigger ? null : <ChevronDown size={14} strokeWidth={1.5} className="shrink-0 text-tx3" />}
      </button>
      {place ? createPortal(
        <div ref={panel} role="menu" className="menu-panel no-drag z-[100] overflow-y-auto" style={place} onKeyDown={event => menuKeys(event, close)}>
          {children(close)}
        </div>, host.document.body) : null}
    </div>
  )
}
