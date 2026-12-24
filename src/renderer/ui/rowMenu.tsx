import type { LucideIcon } from 'lucide-react'
import { AppWindow, Copy, ExternalLink, Files, FolderOpen, Info, PanelTop } from 'lucide-react'
import { type MouseEvent, type ReactNode, useState } from 'react'
import { isRunnable } from '../../shared/canvasFiles'
import { openFile } from '../viewport/useTabs'
import { AskRow, ContextMenu, type MenuAt, menuAt, MenuLine, MenuRow } from './ContextMenu'
import { hostOf } from './host'
import { ipcMessage } from './ipcMessage'
import { useTwoClick } from './twoClick'

/** One row: `sure` names what the second click does, for what cannot be taken back. A false one is left out, so a list can hold its conditions. */
export type Item = false | null | undefined | '' | 'line' | { icon?: LucideIcon; label: string; hint?: string; off?: boolean; danger?: boolean; sure?: string; on(): unknown }
interface Shown { at: MenuAt; label: string; ask: string | (() => string); items: Item[] }

const toast = (text: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail: text }))
export const copyText = (text: string, said = 'Copied') => void window.shell.copy(text).then(ok => { if (ok) toast(said) })

/** Whether the pointer is on something with a menu of its own: a link that has opened one, a field, or text that is marked (its menu has Copy). */
function taken(e: MouseEvent): boolean {
  if (e.defaultPrevented) return true
  const el = e.target as HTMLElement
  if (el.closest?.('input, textarea, [contenteditable=true]')) return true
  const marked = hostOf(el).getSelection?.()
  return Boolean(marked && !marked.isCollapsed && marked.rangeCount && marked.toString().trim() && marked.getRangeAt(0).intersectsNode(el))
}

/** The right-click menu of a row, a card or a message: `open` in its `onContextMenu`, `menu` anywhere beside it. Every one has "Ask in chat". */
export function useRowMenu(): { menu: ReactNode; open(e: MouseEvent, label: string, ask: Shown['ask'], items: Item[]): void } {
  const [shown, setShown] = useState<Shown | null>(null)
  const two = useTwoClick()
  const close = () => setShown(null)
  const menu = shown ? (
    <ContextMenu at={shown.at} label={shown.label} onClose={close}>
      {shown.items.map((x, i) => (!x ? null : x === 'line' ? <MenuLine key={i} />
        : <MenuRow key={i} icon={x.icon} hint={x.hint} disabled={x.off} danger={x.danger || Boolean(x.sure)} label={x.sure && two.armed === x.label ? x.sure : x.label}
            onPick={() => { if (x.sure && !two.confirm(x.label)) return; close(); void x.on() }} />))}
      <MenuLine />
      <AskRow text={shown.ask} onClose={close} />
    </ContextMenu>
  ) : null
  return { menu, open: (e, label, ask, items) => { if (!taken(e)) setShown({ at: menuAt(e), label, ask, items }) } }
}

/** What any row that stands for a file or folder on this computer can do with it. */
export function fileItems(path: string, dir = false): Item[] {
  const tell = (error: unknown) => toast(ipcMessage(error))
  return [
    !dir && { icon: PanelTop, label: 'Open in canvas', on: () => openFile(path) },
    !dir && !isRunnable(path) && { icon: ExternalLink, label: 'Open in its own app', on: () => window.files.openExternal(path).catch(tell) },
    !dir && Boolean(window.fx) && { icon: AppWindow, label: 'Open with…', on: () => window.fx!.openWith(path).catch(tell) },
    { icon: FolderOpen, label: dir ? 'Open in the explorer' : 'Show in folder', on: () => window.files.reveal(path).catch(tell) },
    { icon: Copy, label: 'Copy path', on: () => copyText(path, 'Path copied') },
    !dir && { icon: Files, label: 'Copy file', on: () => window.files.copyFile(path).then(ok => { if (ok) toast('File copied') }).catch(tell) },
    Boolean(window.fx) && { icon: Info, label: 'Properties', on: () => window.fx!.properties([path]).catch(tell) }
  ]
}
