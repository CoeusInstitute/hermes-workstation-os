import { X } from 'lucide-react'
import { type ReactNode, useEffect, useLayoutEffect, useRef } from 'react'
import { FloatButtons, useFloat } from '../ui/floatWindow'
import { bringHome } from '../ui/host'
import { activate, floatName, type Tab, useTabs } from './useTabs'

/** Canvas tabs that can stand in a window of their own without being a page or a file: what the tab holds is carried over as it is
 *  (`ui/floatWindow.tsx`), so a shell keeps running, a draft stays and Hermes reaches it as before. Pages and files have browser windows
 *  (`main/popouts.ts`). The graph, Settings, Artifacts and Capabilities stay in the canvas. */
const CAN = new Set<Tab['kind']>(['terminal', 'kanban', 'model-lab', 'project', 'chat', 'plugin'])
export const canFloatTab = (tab: Tab | undefined): boolean => Boolean(tab && CAN.has(tab.kind))

interface Handle { moveOut(): void; dropped(e: { clientX: number; clientY: number }): boolean; dock(): void }
const handles = new Map<string, Handle>()
/** The way to a tab's window: out by the menu, out where it was let go, and back. */
export const tabFloat = (id: string): Handle | undefined => handles.get(id)

export function TabFloat({ tab, title, icon, onClose, children }: { tab: Tab; title: ReactNode; /** The window's name in the taskbar. */ icon: ReactNode; onClose(): void; children: ReactNode }) {
  const { id } = tab
  const name = typeof title === 'string' ? title : 'Conversation'
  const float = useFloat({
    name: floatName(id), title: `${name} - Hermes Workstation`, open: true, min: { w: 420, h: 280 }, onClose,
    onPlace: place => { if (!place && useTabs.getState().out[id]) { useTabs.getState().setOut(id, false); activate(id); bringHome() } },
    size: r => ({ width: Math.min(1180, r.width || 1000), height: Math.min(860, r.height || 700) })
  })
  const now = useRef(float)
  now.current = float
  useLayoutEffect(() => { if (float.isOut) useTabs.getState().setOut(id, true) }, [id, float.isOut])
  useEffect(() => {
    const load = () => useTabs.getState().warmUp(id) // one that was never shown has nothing in it yet
    handles.set(id, { moveOut: () => { load(); now.current.moveOut() }, dropped: e => { load(); return now.current.dropped(e, { x: 90, y: 16 }, true) }, dock: () => now.current.dock() })
    return () => { handles.delete(id) }
  }, [id])
  return <>{float.wrap(
    <div className={`flex h-full min-h-0 flex-col ${float.isOut ? 'no-drag bg-bg' : ''}`} data-tab-window={float.isOut ? id : undefined}>
      {float.isOut ? (
        <div className="modal-head shrink-0 !gap-2 !px-3 !py-1.5" title="Drag to move">
          {icon}<span className="min-w-0 flex-1 truncate text-sm font-medium text-tx">{title}</span>
          <FloatButtons />
          <button type="button" className="icon-btn icon-btn-close !h-7 !w-7" aria-label={`Close ${name}`} title="Close this tab" onClick={onClose}><X size={14} strokeWidth={1.5} /></button>
        </div>
      ) : null}
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  )}</>
}
