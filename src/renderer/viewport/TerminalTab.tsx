import '@xterm/xterm/css/xterm.css'
import { AppWindow, ClipboardPaste, Copy, Eraser, PanelTop, SquareTerminal, TextSelect } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useAppearance } from '../ui/appearance'
import { askAbout, askQuote } from '../../shared/askText'
import { AskRow } from '../ui/ContextMenu'
import { menuKeys } from '../ui/Menu'
import { type LiveTerminal, mountTerminal } from './terminals'
import { useHost } from '../ui/host'
import { copyText } from '../ui/rowMenu'
import { tabFloat } from './TabFloat'
import { openTerminal } from './useTabs'

const ICON = { size: 14, strokeWidth: 1.5, className: 'shrink-0 text-tx3' } as const

/** A Windows PowerShell in a tab. Copy and paste live on the keys every console uses and on the right-click menu. */
export function TerminalTab({ tab, active }: { tab: { id: string; cwd?: string }; active: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const terminal = useRef<LiveTerminal | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; selection: boolean } | null>(null)
  const appearance = useAppearance()
  const win = useHost()
  const stood = useRef(win)

  useEffect(() => {
    const mounted = mountTerminal(tab.id, host.current!)
    terminal.current = mounted
    return () => { terminal.current = null; mounted.dispose() } // closing the tab ends its shell
  }, [tab.id])
  useEffect(() => { terminal.current?.retheme() }, [appearance])
  useEffect(() => { if (active) terminal.current?.show() }, [active])
  useEffect(() => { if (stood.current !== win) { stood.current = win; terminal.current?.moved() } }, [win]) // it went into a window of its own, or came back

  useEffect(() => {
    if (!menu) return
    panel.current?.querySelector<HTMLElement>('[role=menuitem]:not(:disabled)')?.focus()
    const onDown = (event: MouseEvent) => { if (!panel.current?.contains(event.target as Node)) setMenu(null) }
    win.addEventListener('mousedown', onDown)
    return () => win.removeEventListener('mousedown', onDown)
  }, [menu, win])

  // The keyboard goes back to the shell after every pick, and after Escape.
  const done = (action?: (t: LiveTerminal) => void) => {
    setMenu(null)
    const t = terminal.current
    if (!t) return
    action?.(t)
    t.focus()
  }
  const item = (label: string, hint: string, icon: React.ReactNode, action: (t: LiveTerminal) => void, disabled = false) => (
    <button type="button" role="menuitem" className="menu-item" disabled={disabled} title={disabled ? 'Select some text in the terminal first' : undefined} onClick={() => done(action)}>
      {icon}<span className="flex-1">{label}</span>{hint ? <span className="num shrink-0 text-xs text-tx3">{hint}</span> : null}
    </button>
  )

  return (
    <div className="h-full bg-sunk">
      <div ref={host} className="term-host h-full" data-terminal={tab.id}
        onContextMenu={e => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, selection: terminal.current?.hasSelection() ?? false }) }} />
      {menu ? (
        // 224 x about 290: kept inside the window.
        <div ref={panel} role="menu" aria-label="Terminal actions" className="menu-panel fixed z-50 w-56"
          style={{ left: Math.max(4, Math.min(menu.x, win.innerWidth - 228)), top: Math.max(4, Math.min(menu.y, win.innerHeight - 300)) }}
          onKeyDown={e => menuKeys(e, () => done())}>
          {item('Copy', 'Ctrl+C', <Copy {...ICON} />, t => t.copy(), !menu.selection)}
          {item('Paste', 'Ctrl+V', <ClipboardPaste {...ICON} />, t => t.paste())}
          <AskRow text={() => { const t = terminal.current, said = t?.selection().trim() || t?.text().trim().split('\n').slice(-30).join('\n'); return said ? askQuote(said, 'my terminal') : askAbout('my terminal') }} onClose={() => setMenu(null)} />
          <div className="divider my-1" />
          {item('Select all', '', <TextSelect {...ICON} />, t => t.selectAll())}
          {item('Clear', '', <Eraser {...ICON} />, t => t.clear())}
          <div className="divider my-1" />
          {item('Copy all output', '', <Copy {...ICON} />, t => copyText(t.text().trimEnd()))}
          {item('New terminal', '', <SquareTerminal {...ICON} />, () => { openTerminal(tab.cwd) })}
          {tabFloat(tab.id) ? (win === window ? item('Move to new window', '', <AppWindow {...ICON} />, () => tabFloat(tab.id)?.moveOut()) : item('Back to the canvas', '', <PanelTop {...ICON} />, () => tabFloat(tab.id)?.dock())) : null}
        </div>
      ) : null}
    </div>
  )
}
