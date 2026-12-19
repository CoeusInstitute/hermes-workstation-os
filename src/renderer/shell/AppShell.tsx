import { ChevronLeft, ChevronRight } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { type ImperativePanelHandle, Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels'
import { useChat } from '../chat/useChat'
import { usePanelControl } from './panelControl'

// The drag bar between columns, as in the mockup: a visible 3px bar that also carries the collapse grip.
function Handle({ side, collapsed, onToggle }: { side: 'left' | 'right'; collapsed: boolean; onToggle(): void }) {
  // The chevron points the way the column will move: inward to collapse, outward to bring it back.
  const pointsLeft = side === 'left' ? !collapsed : collapsed
  const Icon = pointsLeft ? ChevronLeft : ChevronRight
  return (
    <PanelResizeHandle className="group relative z-30 flex w-[3px] cursor-col-resize items-center justify-center bg-ln/70 transition-colors hover:bg-ln2 data-[resize-handle-state=drag]:bg-ac">
      <button type="button" onClick={onToggle} onDoubleClick={event => event.stopPropagation()} aria-label={`${collapsed ? 'Show' : 'Hide'} ${side === 'left' ? 'sessions' : 'context'} column`}
        title={`${collapsed ? 'Show' : 'Hide'} the ${side === 'left' ? 'sessions column (Ctrl+B)' : 'right column (Ctrl+Alt+B)'}`}
        className={`no-drag absolute flex h-10 w-4 items-center justify-center rounded bg-sf2 text-tx3 shadow-card transition-opacity hover:text-tx focus-visible:opacity-100 group-hover:opacity-100 ${collapsed ? `opacity-100 ${side === 'right' ? 'right-0' : 'left-0'}` : 'opacity-0'}`}>
        <Icon size={12} strokeWidth={1.5} />
      </button>
    </PanelResizeHandle>
  )
}

const toggle = (panel: ImperativePanelHandle | null) => (panel?.isCollapsed() ? panel.expand() : panel?.collapse())

/** `corner`: what must stay on screen when the right column is collapsed to nothing (the window's own buttons: it has no title bar), on the row of that column's header. */
export function AppShell({ left, center, right, corner }: { left: ReactNode; center: ReactNode; right: ReactNode; corner?: ReactNode }) {
  const leftRef = useRef<ImperativePanelHandle>(null)
  const rightRef = useRef<ImperativePanelHandle>(null)
  const [leftCollapsed, setLeftCollapsed] = useState(false)
  const [rightCollapsed, setRightCollapsed] = useState(false)

  useEffect(() => {
    usePanelControl.getState().bind(() => toggle(leftRef.current), () => toggle(rightRef.current), () => rightRef.current?.expand())
  }, [])
  useEffect(() => {
    usePanelControl.getState().sync(leftCollapsed, rightCollapsed)
  }, [leftCollapsed, rightCollapsed])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented || !event.ctrlKey || event.shiftKey || event.metaKey || event.key.toLowerCase() !== 'b') return
      event.preventDefault()
      toggle(event.altKey ? rightRef.current : leftRef.current)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // A question, approval, or app-connect card lives in the conversation column: with that column collapsed nothing would show it (and the window is not hidden, so no notification).
  useEffect(() => useChat.subscribe((state, before) => {
    if (state.turn.prompt && !before.turn.prompt) rightRef.current?.expand()
    if (state.turn.connection && !before.turn.connection) rightRef.current?.expand()
  }), [])

  return (
    // `data-right-collapsed`: the canvas tab strip then ends before the corner (base.css), so nothing of it lies under the window's buttons.
    <div className="relative flex min-h-0 flex-1 flex-col" data-right-collapsed={rightCollapsed && corner ? '' : undefined}>
      {/* Sizes persist in localStorage under this id: a UI preference, the only kind of state the shell owns. */}
      <PanelGroup direction="horizontal" autoSaveId="hermes-workstation:v2:columns" className="min-h-0 flex-1">
        <Panel ref={leftRef} id="left" order={1} defaultSize={16} minSize={11} collapsible collapsedSize={0} className="dock" onCollapse={() => setLeftCollapsed(true)} onExpand={() => setLeftCollapsed(false)}>
          <aside aria-label="Sessions" aria-hidden={leftCollapsed || undefined} {...(leftCollapsed ? { inert: '' as unknown as boolean } : {})} className="h-full min-h-0 overflow-hidden">{left}</aside>
        </Panel>
        <Handle side="left" collapsed={leftCollapsed} onToggle={() => toggle(leftRef.current)} />
        <Panel id="center" order={2} defaultSize={56} minSize={20}>
          <main aria-label="Canvas" className="h-full min-h-0 overflow-hidden">{center}</main>
        </Panel>
        <Handle side="right" collapsed={rightCollapsed} onToggle={() => toggle(rightRef.current)} />
        <Panel ref={rightRef} id="right" order={3} defaultSize={28} minSize={20} collapsible collapsedSize={0} onCollapse={() => setRightCollapsed(true)} onExpand={() => setRightCollapsed(false)}>
          <section aria-label="Context" aria-hidden={rightCollapsed || undefined} {...(rightCollapsed ? { inert: '' as unknown as boolean } : {})} className="h-full min-h-0 overflow-hidden">{right}</section>
        </Panel>
      </PanelGroup>
      {/* Always on screen: collapsed, the right column's header (and the window's buttons in it) is gone. Same row, same size as there. */}
      {rightCollapsed && corner ? <div className="no-drag absolute right-0 top-0 z-40 flex h-[37px] items-center bg-sb pb-px shadow-[inset_0_-1px_0_var(--ln-soft)]">{corner}</div> : null}
    </div>
  )
}
