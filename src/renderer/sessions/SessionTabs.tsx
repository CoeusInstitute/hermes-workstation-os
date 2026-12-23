import { Archive, ArrowRightToLine, Columns2, Copy, Download, GitBranch, Pencil, Pin, PinOff, Plus, SquareTerminal, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { NEW_SESSION_DRAFT_KEY, useDrafts } from '../chat/drafts'
import { cleanUserPrompt } from '../chat/transcriptLogic'
import { chatTabFor, openBeside, paneStore } from '../chat/panes'
import { useChat } from '../chat/useChat'
import { orbFor } from '../context/orbMap'
import { askAbout } from '../../shared/askText'
import { AskRow } from '../ui/ContextMenu'
import { menuKeys } from '../ui/Menu'
import { askSession } from './rowActions'
import { useTwoClick } from '../ui/twoClick'
import { useTabs } from '../viewport/useTabs'
import { DeleteDialog } from './DeleteDialog'
import { rowLabel, type SessionRow } from './groupSessions'
import { addTab, closeOtherTabs, closeTab, closeTabsToRight, pruneTabs, stepTab, useOpenTabs } from './openTabs'
import { copySessionId, exportSessionWithToast, mutateSession, openSessionBeside, openSessionInTerminal, RenameDialog } from './sessionActions'
import { useSessions } from './useSessions'
import { useWatch } from './watch'

type Mark = '' | 'run' | 'pulse' | 'alert'
const store = useOpenTabs.getState
const MARK = {
  '': { dot: '', label: '' },
  run: { dot: 'bg-ac', label: 'Hermes is working in this session' },
  pulse: { dot: 'animate-pulse bg-ac', label: 'Hermes is working in this session' },
  alert: { dot: 'animate-pulse bg-rk', label: 'Hermes is waiting for you in this session' }
} as const

/** What the sidebar row shows (`useRowOrb` in Sidebar.tsx): the open conversation's own turn, a beside pane's turn, any other's watched turn, then the list's running / sub-agent flags. */
function useMark(id: string, open: boolean): Mark {
  const running = useSessions(s => Boolean(s.rows.find(r => r.session_id === id)?.running))
  const subs = useSessions(s => s.rows.find(r => r.session_id === id)?.subs ?? 0)
  const paneTabId = useTabs(s => (open || !id ? null : s.tabs.find(t => t.kind === 'chat' && t.sessionId === id)?.id ?? null))
  const own = useChat(s => (open && (s.turn.busy || s.turn.prompt) ? (orbFor(s.turn).alert ? 'alert' : 'run') : ''))
  const beside = (paneTabId ? paneStore(paneTabId) : useChat)(s => (paneTabId && (s.turn.busy || s.turn.prompt) ? (orbFor(s.turn).alert ? 'alert' : 'run') : ''))
  const watched = useWatch(s => {
    const t = open || paneTabId ? undefined : s.turns[id]
    if (!t) return ''
    if (t.prompt) return orbFor(t).alert ? 'alert' : 'run'
    return running && t.busy ? (orbFor(t).alert ? 'alert' : 'run') : ''
  })
  return (own || beside || watched || (running || subs ? 'pulse' : '')) as Mark
}

/** `id` null is the new conversation that has no session yet. */
function Tab({ id, active, armed, draftPreview, onOpen, onClose, onContextMenu }: {
  id: string | null; active: boolean; armed: boolean; draftPreview?: string; onOpen(): void; onClose(mark: Mark): void; onContextMenu(x: number, y: number): void
}) {
  const mark = useMark(id ?? '', active)
  const title = useSessions(s => {
    if (id === null) return 'New session'
    const row = s.rows.find(r => r.session_id === id)
    return cleanUserPrompt(row ? rowLabel(row) : '') || 'Untitled'
  })
  const tooltip = id === null && draftPreview ? `New session (unsent draft): ${draftPreview}` : title
  const sibling = (el: HTMLElement, to: 'prev' | 'next' | 'first' | 'last') => {
    const tabs = [...el.parentElement!.children] as HTMLElement[]
    const at = tabs.indexOf(el)
    tabs[to === 'first' ? 0 : to === 'last' ? tabs.length - 1 : (at + (to === 'next' ? 1 : -1) + tabs.length) % tabs.length]?.focus()
  }
  return (
    <div role="tab" tabIndex={active ? 0 : -1} aria-selected={active} data-session-tab={id ?? 'new'} data-mark={mark || undefined} title={tooltip}
      className="tab no-drag group/tab flex min-w-28 max-w-60 flex-1 basis-40 items-center gap-1.5 normal-case"
      onClick={onOpen}
      onContextMenu={e => { e.preventDefault(); onContextMenu(e.clientX, e.clientY) }}
      onMouseDown={e => { if (e.button === 1) e.preventDefault() }} // no autoscroll cursor
      onAuxClick={e => { if (e.button === 1) onClose(mark) }}
      onKeyDown={e => {
        if (e.target !== e.currentTarget) return
        const to = ({ ArrowRight: 'next', ArrowLeft: 'prev', Home: 'first', End: 'last' } as const)[e.key as 'Home']
        if (to) { e.preventDefault(); sibling(e.currentTarget, to) }
        else if (e.key === 'Enter' && e.shiftKey && id !== null) { e.preventDefault(); openBeside(id) }
        else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen() }
        else if (e.key === 'Delete') { e.preventDefault(); onClose(mark) }
      }}>
      {mark ? <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${MARK[mark].dot}`} title={MARK[mark].label} /> : null}
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {/* Open beside: this conversation goes to the canvas, next to the right column. Shown on hover or focus, and on Shift+Enter. */}
      {id !== null ? (
        <button type="button" tabIndex={-1} className="no-drag btn-quiet flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-sm px-0.5 opacity-0 transition-opacity group-focus-within/tab:opacity-100 group-hover/tab:opacity-100" aria-label={`Open ${title} beside`}
          title="Show this conversation in the canvas, next to the one in the right column (Shift+Enter)" onClick={e => { e.stopPropagation(); openBeside(id) }}>
          <Columns2 size={12} strokeWidth={1.5} />
        </button>
      ) : null}
      {/* Closing a tab never ends its session; one still at work asks for a second click, as native Desktop does. */}
      <button type="button" tabIndex={-1} className="no-drag btn-quiet flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-sm px-0.5 text-xs" aria-label={`Close ${title}`}
        title={armed ? 'Click again to close this tab. The session keeps working.' : mark ? 'Close this tab. It takes a second click while the session is working. (Delete)' : 'Close this tab. The session is kept. (Delete)'} onClick={e => { e.stopPropagation(); onClose(mark) }}>
        {armed ? 'Close?' : <X size={12} strokeWidth={1.5} />}
      </button>
    </div>
  )
}

const MENU_ICON = { size: 14, strokeWidth: 1.5, className: 'shrink-0 text-tx3' } as const

/** One tab per open conversation above the transcript; stays visible even with a single session so `+` is always one click away in the right column. */
export function SessionTabs() {
  const ids = useOpenTabs(s => s.ids)
  const { rows, selected, loading, error, truncated } = useSessions()
  const warm = useChat(s => s.warm) // made ahead of its first message: not a conversation yet, so it gets no tab
  const newDraft = useDrafts(s => s.drafts[NEW_SESSION_DRAFT_KEY] ?? '')
  const hasNewDraft = Boolean(newDraft.trim())
  const { armed, confirm } = useTwoClick()
  const strip = useRef<HTMLDivElement>(null)
  const menuBox = useRef<HTMLDivElement>(null)
  const known = useRef<Set<string> | null>(null)
  const [tabMenu, setTabMenu] = useState<{ id: string | null; x: number; y: number } | null>(null)
  const [renaming, setRenaming] = useState<SessionRow | null>(null)
  const [deleting, setDeleting] = useState<SessionRow | null>(null)
  const [actionBusy, setActionBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const current = selected === warm ? null : selected
  const order = [...ids, ...((current === null || hasNewDraft) && !loading ? [null] : [])]
  // A conversation gets its tab when it is opened, and when its session id arrives (null to id is the same conversation, not a switch).
  useEffect(() => { if (current) store().set(addTab(store().ids, current)) }, [current])
  // Once the list has loaded, a deleted or archived session leaves no dead tab.
  useEffect(() => {
    if (loading || error || rows.length === 0) return
    const listed = new Set(rows.map(r => r.session_id))
    if (!truncated) store().set(pruneTabs(store().ids, listed, known.current)) // a list at its cap may merely lack older sessions
    known.current = new Set([...(known.current ?? []), ...listed])
  }, [rows, loading, error, truncated])
  useEffect(() => { strip.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' }) }, [current, order.length])

  // Dismiss the right-click tab menu when the window loses focus (e.g. clicking into a canvas browser tab).
  useEffect(() => {
    if (!tabMenu) return
    menuBox.current?.querySelector<HTMLElement>('button')?.focus()
    const onBlur = () => setTabMenu(null)
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [tabMenu])

  const go = (to: string | null) => useSessions.getState().select(to)
  // A conversation open beside is shown by selecting it in the canvas, which puts the selection back: it is never stepped to or closed onto.
  const here = (list: Array<string | null>) => list.filter(id => !chatTabFor(id))
  const closeDirect = (id: string | null) => {
    if (id === null) {
      useDrafts.getState().clearDraft(NEW_SESSION_DRAFT_KEY)
      if (current === null) go(here(ids).pop() ?? null)
      return
    }
    const next = closeTab(ids.filter(t => t === id || !chatTabFor(t)), id, current)
    store().set(ids.filter(t => t !== id))
    if (next.open !== current) go(next.open)
  }
  const close = (id: string | null, mark: Mark) => {
    // Closing the New session tab while it holds an unsent draft destroys text; ask for a second click (AGENTS two-click rule).
    const needsConfirm = Boolean(mark) || (id === null && hasNewDraft)
    if (needsConfirm && !confirm(id ?? '')) return
    closeDirect(id)
  }
  const closeOthers = (keepId: string | null) => {
    const next = closeOtherTabs(ids, keepId)
    store().set(next.ids)
    if (keepId !== null && chatTabFor(keepId)) return
    if (next.open !== current) go(next.open)
  }
  const closeRight = (anchorId: string) => {
    const next = closeTabsToRight(ids, anchorId, current)
    store().set(next.ids)
    if (next.open !== current) go(next.open)
  }
  const toast = (text: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail: text }))
  const runMutate = async (row: SessionRow, action: 'pin' | 'unpin' | 'rename' | 'branch' | 'archive' | 'delete', title?: string): Promise<boolean> => {
    setActionBusy(true); setActionError('')
    try {
      await mutateSession(row, action, title)
      if (action === 'archive' || action === 'delete') store().set(store().ids.filter(t => t !== row.session_id))
      return true
    } catch (err) {
      const msg = `Could not ${action} "${row.title || 'Untitled'}": ${(err as Error).message}`
      setActionError(msg)
      if (action !== 'rename' && action !== 'delete') toast(msg)
      return false
    } finally { setActionBusy(false) }
  }
  const step = (dir: 1 | -1) => { if (order.length >= 2) go(stepTab(here(order), current, dir)) }
  const stepRef = useRef(step)
  stepRef.current = step
  // Ctrl+Tab / Ctrl+Shift+Tab switches when 2+ tabs exist; strip itself stays visible from 1 tab onward so `+` is always reachable.
  const canStep = order.length >= 2
  const shown = order.length >= 1
  const shownRef = useRef(canStep)
  shownRef.current = canStep
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.metaKey || e.key !== 'Tab' || e.defaultPrevented || !shownRef.current) return
      e.preventDefault()
      stepRef.current(e.shiftKey ? -1 : 1)
    }
    window.addEventListener('keydown', onKey)
    // The same chord pressed inside a page: the guest takes the keys, so main forwards it (`shortcutKey` in browser.ts).
    const off = window.viewportKeys.onShortcut(key => { if (shownRef.current && (key === 'tab' || key === 'shift+tab')) stepRef.current(key === 'tab' ? 1 : -1) })
    return () => { window.removeEventListener('keydown', onKey); off() }
  }, [])

  if (!shown) return null
  const closeMenu = () => setTabMenu(null)
  const menuTargetId = tabMenu?.id ?? null
  const menuRow = menuTargetId ? rows.find(r => r.session_id === menuTargetId) ?? null : null
  const menuIndex = menuTargetId ? ids.indexOf(menuTargetId) : -1
  const hasOthers = menuTargetId === null ? ids.length > 0 : ids.length > 1
  const hasRight = menuTargetId !== null && menuIndex >= 0 && menuIndex < ids.length - 1
  const menuEntriesCount = menuTargetId === null ? (hasOthers ? 2 : 1) : (menuRow ? 14 : 7)
  const menuHeight = menuEntriesCount * 32 + 24

  return (
    <div className="relative z-[11] shrink-0 bg-sb shadow-head">
      <div className="flex h-9" role="tablist" aria-label="Open conversations">
        <div ref={strip} className="flex h-full min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          onWheel={e => { if (e.deltaY && strip.current) strip.current.scrollLeft += e.deltaY }}>
          {order.map(id => (
            <Tab key={id ?? 'new'} id={id} active={id === current} armed={armed === (id ?? '')}
              draftPreview={id === null && hasNewDraft ? newDraft.trim().slice(0, 80) : undefined}
              onOpen={() => go(id)} onClose={mark => close(id, mark)} onContextMenu={(x, y) => setTabMenu({ id, x, y })} />
          ))}
        </div>
        <button type="button" className="icon-btn no-drag mx-1 my-auto !h-6 !w-6 shrink-0" aria-label="New session" title={current === null ? 'You are already in a new session' : 'Start a new conversation in the right column (Ctrl+N)'} disabled={current === null} onClick={() => go(null)}>
          <Plus size={14} strokeWidth={1.5} />
        </button>
      </div>
      <div className="divider" />
      {tabMenu ? (
        <>
          <div className="fixed inset-0 z-[49]" onMouseDown={closeMenu} onContextMenu={e => { e.preventDefault(); closeMenu() }} />
          <div ref={menuBox} role="menu" aria-label="Session tab actions" data-session-tab-menu className="menu-panel fixed z-50 w-52"
            style={{ left: Math.max(4, Math.min(tabMenu.x, window.innerWidth - 212)), top: Math.max(4, Math.min(tabMenu.y + 4, window.innerHeight - menuHeight - 4)) }}
            onKeyDown={e => menuKeys(e, closeMenu)}>
            {(() => {
              const targetRunning = Boolean(menuRow?.running)
              const closeNeedsConfirm = (menuTargetId === null && hasNewDraft) || targetRunning
              const closeArmKey = `menu-close:${menuTargetId ?? 'new'}`
              const closeArmed = armed === closeArmKey
              return (
                <button type="button" role="menuitem" className={`menu-item ${closeArmed ? '!text-rk' : ''}`}
                  title={closeArmed
                    ? 'Click again to close this tab.'
                    : menuTargetId === null && hasNewDraft
                      ? 'Close this new session tab and discard its unsent draft. Takes a second click.'
                      : targetRunning
                        ? 'Close this working session tab. The session keeps working in Hermes. Takes a second click.'
                        : 'Close this tab. The session is kept in Hermes.'}
                  onClick={() => {
                    if (closeNeedsConfirm && !confirm(closeArmKey)) return
                    closeMenu()
                    closeDirect(menuTargetId)
                  }}>
                  <X {...MENU_ICON} /><span className="flex-1 whitespace-nowrap">{closeArmed ? 'Confirm close?' : 'Close tab'}</span>
                </button>
              )
            })()}
            {hasOthers ? (
              <button type="button" role="menuitem" className="menu-item"
                title="Close every other open session tab. The sessions stay in Hermes."
                onClick={() => { closeMenu(); closeOthers(menuTargetId) }}>
                <X {...MENU_ICON} /><span className="flex-1 whitespace-nowrap">Close other tabs</span>
              </button>
            ) : null}
            {hasRight && menuTargetId ? (
              <button type="button" role="menuitem" className="menu-item"
                title="Close every open session tab to the right of this one. The sessions stay in Hermes."
                onClick={() => { closeMenu(); closeRight(menuTargetId) }}>
                <ArrowRightToLine {...MENU_ICON} /><span className="flex-1 whitespace-nowrap">Close tabs to the right</span>
              </button>
            ) : null}
            <div className="divider my-1" />
            <AskRow text={menuTargetId ? askSession(menuTargetId, menuRow?.title) : askAbout('this new session')} onClose={closeMenu} />
            {menuTargetId ? (
              <>
                <button type="button" role="menuitem" className="menu-item" title="Show this conversation in the canvas, next to the right column"
                  onClick={() => { closeMenu(); openSessionBeside(menuTargetId) }}>
                  <Columns2 {...MENU_ICON} /><span className="flex-1 whitespace-nowrap">Open beside</span>
                </button>
                <button type="button" role="menuitem" className="menu-item" title="Open this session in Hermes's terminal interface"
                  onClick={() => { closeMenu(); void openSessionInTerminal(menuTargetId).catch(err => toast(`Could not open in terminal: ${(err as Error).message}`)) }}>
                  <SquareTerminal {...MENU_ICON} /><span className="flex-1 whitespace-nowrap">Open in terminal</span>
                </button>
                <div className="divider my-1" />
                {menuRow ? (
                  <>
                    <button type="button" role="menuitem" className="menu-item" title="Rename this session"
                      onClick={() => { closeMenu(); setActionError(''); setRenaming(menuRow) }}>
                      <Pencil {...MENU_ICON} /><span className="flex-1 whitespace-nowrap">Rename</span>
                    </button>
                    <button type="button" role="menuitem" className="menu-item" title={menuRow.pinned ? 'Unpin this session from the top of the list' : 'Pin this session to the top of the list'}
                      onClick={() => { closeMenu(); void runMutate(menuRow, menuRow.pinned ? 'unpin' : 'pin') }}>
                      {menuRow.pinned ? <PinOff {...MENU_ICON} /> : <Pin {...MENU_ICON} />}
                      <span className="flex-1 whitespace-nowrap">{menuRow.pinned ? 'Unpin' : 'Pin'}</span>
                    </button>
                  </>
                ) : null}
                <button type="button" role="menuitem" className="menu-item" title="Copy this session's id to the clipboard"
                  onClick={() => { closeMenu(); copySessionId(menuTargetId) }}>
                  <Copy {...MENU_ICON} /><span className="flex-1 whitespace-nowrap">Copy ID</span>
                </button>
                {menuRow ? (
                  <>
                    <button type="button" role="menuitem" className="menu-item" title="Create a new session branched from this conversation"
                      onClick={() => { closeMenu(); void runMutate(menuRow, 'branch') }}>
                      <GitBranch {...MENU_ICON} /><span className="flex-1 whitespace-nowrap">Branch</span>
                    </button>
                    <button type="button" role="menuitem" className="menu-item" title="Save this conversation as Markdown or JSON"
                      onClick={() => { closeMenu(); void exportSessionWithToast(menuRow).catch(err => toast(`Could not export: ${(err as Error).message}`)) }}>
                      <Download {...MENU_ICON} /><span className="flex-1 whitespace-nowrap">Export</span>
                    </button>
                    <div className="divider my-1" />
                    <button type="button" role="menuitem" className="menu-item" title="Archive this session and remove its tab"
                      onClick={() => { closeMenu(); void runMutate(menuRow, 'archive') }}>
                      <Archive {...MENU_ICON} /><span className="flex-1 whitespace-nowrap">Archive</span>
                    </button>
                    <button type="button" role="menuitem" className="menu-item hover:!text-rk focus-visible:!text-rk" title="Delete this session from Hermes"
                      onClick={() => { closeMenu(); setActionError(''); setDeleting(menuRow) }}>
                      <Trash2 {...MENU_ICON} /><span className="flex-1 whitespace-nowrap">Delete</span>
                    </button>
                  </>
                ) : null}
              </>
            ) : null}
          </div>
        </>
      ) : null}
      {renaming ? (
        <RenameDialog initial={renaming.title || ''} busy={actionBusy} error={actionError}
          onCancel={() => { setRenaming(null); setActionError('') }}
          onSave={title => { if (title === renaming.title) { setRenaming(null); return } void runMutate(renaming, 'rename', title).then(ok => { if (ok) setRenaming(null) }) }} />
      ) : null}
      {deleting ? (
        <DeleteDialog title={deleting.title || 'Untitled'} busy={actionBusy} error={actionError}
          onKeep={() => { setDeleting(null); setActionError('') }}
          onDelete={() => void runMutate(deleting, 'delete').then(ok => { if (ok) setDeleting(null) })} />
      ) : null}
    </div>
  )
}
