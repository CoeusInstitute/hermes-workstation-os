import { Check, ChevronRight, type LucideIcon, MessageSquarePlus } from 'lucide-react'
import { type ReactNode, useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { askInChat } from './askInChat'
import { useHost } from './host'
import { menuKeys } from './Menu'

/** `up`: the menu ends at `y` instead of starting there, for a button at the bottom of the canvas. */
export interface MenuAt { x: number; y: number; up?: boolean }
export const menuAt = (e: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number }): MenuAt => {
  e.preventDefault()
  e.stopPropagation()
  return { x: e.clientX, y: e.clientY }
}

/** A menu at the pointer: measured before it is painted, so it always lies inside the window however many rows it has. */
export function ContextMenu({ at, label, onClose, children }: { at: MenuAt; label: string; onClose(): void; children: ReactNode }) {
  const host = useHost()
  const box = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.left = `${Math.max(8, Math.min(at.x, host.innerWidth - el.offsetWidth - 8))}px`
    el.style.top = `${Math.max(8, Math.min(at.up ? at.y - el.offsetHeight : at.y, host.innerHeight - el.offsetHeight - 8))}px`
  })
  useEffect(() => {
    const doc = host.document, back = doc.activeElement as HTMLElement | null
    box.current?.focus()
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) close.current() }
    const gone = () => close.current()
    host.addEventListener('mousedown', away, true)
    host.addEventListener('wheel', away, true)
    host.addEventListener('resize', gone)
    host.addEventListener('blur', gone) // a click into a canvas page raises no mousedown here, only this
    return () => {
      host.removeEventListener('mousedown', away, true)
      host.removeEventListener('wheel', away, true)
      host.removeEventListener('resize', gone)
      host.removeEventListener('blur', gone)
      if (!doc.activeElement || doc.activeElement === doc.body) back?.focus?.()
    }
  }, [host])
  return createPortal(
    <div ref={box} role="menu" tabIndex={-1} aria-label={label} data-kanban-menu className="menu-panel no-drag fixed z-[110] w-60 overflow-y-auto outline-none"
      style={{ maxHeight: 'calc(100vh - 16px)' }} onContextMenu={e => e.preventDefault()}
      onKeyDown={e => { e.stopPropagation(); menuKeys(e, onClose) }}>
      {children}
    </div>, host.document.body)
}

export function MenuRow({ icon: Icon, dot, label, hint, danger, current, more, disabled, onPick }: {
  icon?: LucideIcon; dot?: string; label: string; hint?: string; danger?: boolean; current?: boolean; more?: boolean; disabled?: boolean; onPick(): void
}) {
  return (
    <button type="button" role="menuitem" className={`menu-item ${danger ? 'hover:!text-rk focus-visible:!text-rk' : ''}`} aria-current={current || undefined} disabled={disabled} onClick={onPick}>
      {Icon ? <Icon size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /> : null}
      {dot ? <span className="mx-[3px] h-2 w-2 shrink-0 rounded-full" style={{ background: dot }} /> : null}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint ? <span className="shrink-0 text-xs text-tx3">{hint}</span> : null}
      {current ? <Check size={13} strokeWidth={1.8} className="shrink-0 text-ac" /> : null}
      {more ? <ChevronRight size={13} strokeWidth={1.5} className="shrink-0 text-tx3" /> : null}
    </button>
  )
}
/** In every right-click menu: what was clicked goes into the message field, for a question typed or spoken after it. */
export const AskRow = ({ text, onClose }: { text: string | (() => string); onClose(): void }) => <MenuRow icon={MessageSquarePlus} label="Ask in chat" onPick={() => { onClose(); askInChat(typeof text === 'string' ? text : text()) }} />
export const MenuLine = () => <div className="divider my-1" />
