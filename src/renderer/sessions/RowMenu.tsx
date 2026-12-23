import { Archive, Check, Columns2, Copy, Download, GitBranch, Mail, MessageSquarePlus, Pencil, Pin, PinOff, SquareTerminal, Trash2 } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { menuKeys } from '../ui/Menu'
import type { SessionRow } from './groupSessions'
import { menuActions, type RowAction } from './rowActions'

const ICONS: Record<RowAction, typeof Pin> = {
  ask: MessageSquarePlus, beside: Columns2, terminal: SquareTerminal, rename: Pencil, pin: Pin, unpin: PinOff, unread: Mail, read: Check,
  'copy-id': Copy, branch: GitBranch, export: Download, archive: Archive, delete: Trash2
}

/** The right-click menu of a session row: fixed at the pointer, closes on Escape, outside click or a pick; arrows move. */
export function RowMenu({ row, x, y, unread, open, onPick, onClose }: { row: SessionRow; x: number; y: number; unread: boolean; open: boolean; onPick(action: RowAction): void; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose // the list re-renders with a new onClose on every reload: that must not move the focus again
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('button')?.focus()
    const onDown = (event: MouseEvent) => { if (!box.current?.contains(event.target as Node)) close.current() }
    const onBlur = () => close.current() // a click into a canvas page raises no mousedown here, only this
    window.addEventListener('mousedown', onDown)
    window.addEventListener('blur', onBlur)
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('blur', onBlur) }
  }, [row.session_id])
  const entries = menuActions(row, { unread, open })
  // Kept inside the window: 184 wide, and as tall as its rows and dividers.
  const height = entries.reduce((sum, entry) => sum + (entry === 'divider' ? 9 : 32), 8)
  const left = Math.max(4, Math.min(x, window.innerWidth - 188))
  const top = Math.max(4, Math.min(y, window.innerHeight - height - 4))
  return (
    <div ref={box} role="menu" aria-label="Session actions" className="menu-panel fixed z-50 w-46" style={{ left, top, width: 184 }} onKeyDown={event => menuKeys(event, onClose)}>
      {entries.map((entry, index) => {
        if (entry === 'divider') return <div key={`d${index}`} className="divider my-1" />
        const Icon = ICONS[entry.action]
        return (
          <button key={entry.action} type="button" role="menuitem" className={`menu-item ${entry.action === 'delete' ? 'hover:!text-rk focus-visible:!text-rk' : ''}`} onClick={() => onPick(entry.action)}>
            <Icon size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="flex-1">{entry.label}</span>
          </button>
        )
      })}
    </div>
  )
}
