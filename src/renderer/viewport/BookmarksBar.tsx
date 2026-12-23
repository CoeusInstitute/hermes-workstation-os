import {
  ChevronRight, ChevronsRight, ExternalLink, Folder, FolderPlus, Globe, Link2, Pencil, Plus, Trash2
} from 'lucide-react'
import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { hostOf } from '../../shared/loginFill'
import { askAbout, askLink } from '../../shared/askText'
import { AskRow } from '../ui/ContextMenu'
import { Modal } from '../ui/Modal'
import { useTwoClick } from '../ui/twoClick'
import { bookmarkKey, childrenOf, type BookmarkNode } from './bookmarks'

const BAR_KEY = 'hermes-workstation:v1:bookmarks-bar'
const readBarVisible = (): boolean => { try { return localStorage.getItem(BAR_KEY) !== '0' } catch { return true } }
/** Generous dropdown width so long Microsoft/Azure/cloud bookmark titles and hosts stay legible without heavy clipping. */
export const BOOKMARK_DROPDOWN_WIDTH = 480
export const BOOKMARK_FLYOUT_WIDTH = 420
const fitWidth = (preferred: number) => Math.min(preferred, Math.max(260, window.innerWidth - 24))

/** Shared across every open browser tab so toggling Ctrl+Shift+B updates all tabs at once. */
export const useBookmarksBar = create<{ visible: boolean; setVisible(v: boolean): void; toggle(): void }>((set, get) => ({
  visible: readBarVisible(),
  setVisible: visible => {
    try { localStorage.setItem(BAR_KEY, visible ? '1' : '0') } catch { /* fine */ }
    set({ visible })
  },
  toggle: () => get().setVisible(!get().visible)
}))

const ICON = { size: 13, strokeWidth: 1.5 }

/**
 * Pure overflow calculation for the horizontal bookmarks bar: returns how many prefix root items
 * fit completely inside `availableWidth` without clipping, reserving space for the `»` overflow
 * trigger whenever at least one item cannot fit.
 */
export function computeVisibleCount(
  widths: readonly number[],
  availableWidth: number,
  overflowBtnWidth = 28,
  gap = 2
): number {
  if (widths.length === 0) return 0
  if (availableWidth <= 0) return 0
  let total = 0
  for (let i = 0; i < widths.length; i += 1) {
    total += widths[i] + (i > 0 ? gap : 0)
  }
  if (total <= availableWidth) return widths.length

  const budget = Math.max(0, availableWidth - overflowBtnWidth - gap)
  let used = 0
  let fit = 0
  for (let i = 0; i < widths.length; i += 1) {
    const next = widths[i] + (i > 0 ? gap : 0)
    if (used + next > budget) break
    used += next
    fit += 1
  }
  return fit
}

interface PopupAnchor {
  id: string | 'overflow'
  rect: { left: number; right: number; top: number; bottom: number }
}

interface SubmenuAnchor {
  id: string
  rect: { left: number; right: number; top: number; bottom: number }
}

interface ContextState {
  x: number
  y: number
  node: BookmarkNode | null
}

function clampDropdown(rect: { left: number; bottom: number }, width: number, maxHeight = 420): CSSProperties {
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
  const spaceBelow = window.innerHeight - rect.bottom - 12
  const top = spaceBelow >= 160 ? rect.bottom + 4 : Math.max(8, rect.bottom - Math.min(maxHeight, window.innerHeight - 24))
  return { position: 'fixed', left, top, width }
}

function clampFlyout(rect: { left: number; right: number; top: number }, width: number): CSSProperties {
  const fitsRight = rect.right + 6 + width <= window.innerWidth - 8
  const left = fitsRight ? rect.right + 4 : Math.max(8, rect.left - width - 4)
  const top = Math.max(8, Math.min(rect.top - 4, window.innerHeight - 240))
  return { position: 'fixed', left, top, width }
}

/** Recursive cascading folder menu (like Chrome/Edge bookmarks bar dropdowns). */
function FolderPopup({
  folderId,
  nodes,
  style,
  pageUrl,
  saved,
  depth = 0,
  onOpen,
  onOpenNewTab,
  onAddLink,
  onAddFolder,
  onContext,
  onDragNode,
  onCloseAll
}: {
  folderId: string | 'overflow'
  nodes: BookmarkNode[]
  style: CSSProperties
  pageUrl: string
  saved: boolean
  depth?: number
  onOpen(url: string): void
  onOpenNewTab(url: string): void
  onAddLink(parentId: string | null): boolean
  onAddFolder(parentId: string | null, title?: string): string
  onContext(e: React.MouseEvent, node: BookmarkNode | null): void
  onDragNode(id: string | null): void
  onCloseAll(): void
}) {
  const [sub, setSub] = useState<SubmenuAnchor | null>(null)
  const items = useMemo(
    () => (folderId === 'overflow' ? [] : childrenOf(nodes, folderId)),
    [nodes, folderId]
  )
  const hasPage = Boolean(pageUrl && pageUrl !== 'about:blank')

  return (
    <>
      <div
        role="menu"
        data-bm-menu={folderId}
        className="menu-panel no-drag fixed z-[105] max-h-[min(70vh,420px)] overflow-y-auto py-1"
        style={style}
        onMouseDown={e => e.stopPropagation()}
      >
        {items.length === 0 ? (
          <div className="px-3 py-1.5 text-xs text-tx3">Empty folder</div>
        ) : (
          items.map(item => (
            item.kind === 'folder' ? (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={sub?.id === item.id}
                draggable
                onDragStart={e => { onDragNode(item.id); e.dataTransfer.effectAllowed = 'move' }}
                onDragEnd={() => onDragNode(null)}
                className={`menu-item ${sub?.id === item.id ? 'bg-tx/[0.08] text-tx' : ''}`}
                onMouseEnter={e => {
                  const r = e.currentTarget.getBoundingClientRect()
                  setSub({ id: item.id, rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom } })
                }}
                onClick={e => {
                  const r = e.currentTarget.getBoundingClientRect()
                  setSub(prev => (prev?.id === item.id ? null : { id: item.id, rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom } }))
                }}
                onContextMenu={e => onContext(e, item)}
              >
                <Folder {...ICON} className="shrink-0 text-tx3" />
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
                <span className="num text-xs text-tx3">{childrenOf(nodes, item.id).length || ''}</span>
                <ChevronRight size={12} strokeWidth={1.5} className="shrink-0 text-tx3" />
              </button>
            ) : (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                draggable
                onDragStart={e => { onDragNode(item.id); e.dataTransfer.effectAllowed = 'move' }}
                onDragEnd={() => onDragNode(null)}
                className="menu-item"
                title={`Open ${item.title} (${hostOf(item.url ?? '')}) in a new tab. Ctrl+click or middle-click to open in background`}
                onMouseEnter={() => { if (sub) setSub(null) }}
                onClick={e => {
                  if (!item.url) return
                  if (e.ctrlKey || e.metaKey) onOpenNewTab(item.url)
                  else onOpen(item.url)
                  onCloseAll()
                }}
                onAuxClick={e => {
                  if (e.button === 1 && item.url) {
                    e.preventDefault()
                    onOpenNewTab(item.url)
                    onCloseAll()
                  }
                }}
                onContextMenu={e => onContext(e, item)}
              >
                <Globe {...ICON} className="shrink-0 text-tx3" />
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
                <span className="num max-w-[215px] shrink-0 truncate text-xs text-tx3">{hostOf(item.url ?? '')}</span>
              </button>
            )
          ))
        )}
        {folderId !== 'overflow' ? (
          <>
            <div className="divider my-1" />
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              disabled={!hasPage}
              onClick={() => { onAddLink(folderId); onCloseAll() }}
            >
              <Link2 {...ICON} className="shrink-0 text-tx3" />
              <span className="flex-1">{saved ? 'Move this page here' : 'Save this page here'}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => { onAddFolder(folderId, 'New folder'); onCloseAll() }}
            >
              <FolderPlus {...ICON} className="shrink-0 text-tx3" />
              <span className="flex-1">New folder inside</span>
            </button>
          </>
        ) : null}
      </div>
      {sub && depth < 4 ? (
        <FolderPopup
          folderId={sub.id}
          nodes={nodes}
          style={clampFlyout(sub.rect, fitWidth(BOOKMARK_FLYOUT_WIDTH))}
          pageUrl={pageUrl}
          saved={saved}
          depth={depth + 1}
          onOpen={onOpen}
          onOpenNewTab={onOpenNewTab}
          onAddLink={onAddLink}
          onAddFolder={onAddFolder}
          onContext={onContext}
          onDragNode={onDragNode}
          onCloseAll={onCloseAll}
        />
      ) : null}
    </>
  )
}

/**
 * Chromium-style horizontal bookmarks bar mounted directly beneath the address bar.
 * Displays root folders and links on a single compact 30 px row with hover-switching
 * folder dropdowns, cascading subfolders, automatic `»` overflow menu, drag-and-drop
 * reordering/filing, middle/Ctrl-click new-tab opening, and right-click management.
 */
export function BookmarksBar({
  nodes,
  pageUrl,
  onOpen,
  onOpenNewTab,
  onOpenCurrentTab,
  onAddLink,
  onAddFolder,
  onRename,
  onRemove,
  onMove,
  onHide
}: {
  nodes: BookmarkNode[]
  pageUrl: string
  onOpen(url: string): void
  onOpenNewTab(url: string): void
  onOpenCurrentTab?(url: string): void
  onAddLink(parentId: string | null): boolean
  onAddFolder(parentId: string | null, title?: string): string
  onRename(id: string, title: string): void
  onRemove(id: string): void
  onMove(id: string, parentId: string | null, beforeId?: string | null): void
  onHide(): void
}) {
  const roots = useMemo(() => childrenOf(nodes, null), [nodes])
  const stripRef = useRef<HTMLDivElement>(null)
  const [visibleCount, setVisibleCount] = useState(roots.length)
  const [openPopup, setOpenPopup] = useState<PopupAnchor | null>(null)
  const [overflowSub, setOverflowSub] = useState<SubmenuAnchor | null>(null)
  const [context, setContext] = useState<ContextState | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<{ id: string; into: boolean } | 'bar' | null>(null)
  const two = useTwoClick()

  const hasPage = Boolean(pageUrl && pageUrl !== 'about:blank')
  const saved = useMemo(
    () => Boolean(hasPage && nodes.some(n => n.kind === 'link' && bookmarkKey(n.url ?? '') === bookmarkKey(pageUrl))),
    [hasPage, nodes, pageUrl]
  )

  // Measure root item widths directly in the bar so overflow adjusts smoothly on resize without clipping half-labels.
  useLayoutEffect(() => {
    const strip = stripRef.current
    if (!strip) return
    const measure = () => {
      const els = [...strip.querySelectorAll<HTMLElement>('[data-bm-root]')]
      const widths = els.map(el => Math.ceil(el.getBoundingClientRect().width))
      const avail = strip.clientWidth
      const next = computeVisibleCount(widths, avail, 28, 2)
      setVisibleCount(prev => (prev === next ? prev : next))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(strip)
    return () => ro.disconnect()
  }, [roots])

  useEffect(() => {
    if (!openPopup && !context) return
    const closeAll = () => { setOpenPopup(null); setOverflowSub(null); setContext(null) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); closeAll() } }
    window.addEventListener('mousedown', closeAll)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', closeAll)
    window.addEventListener('blur', closeAll)
    return () => {
      window.removeEventListener('mousedown', closeAll)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', closeAll)
      window.removeEventListener('blur', closeAll)
    }
  }, [openPopup, context])

  const overflowItems = roots.slice(visibleCount)
  const closePopups = () => { setOpenPopup(null); setOverflowSub(null) }

  const openFolderAt = (id: string | 'overflow', el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    setContext(null)
    setOverflowSub(null)
    setOpenPopup({ id, rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom } })
  }

  const openContext = (e: React.MouseEvent, node: BookmarkNode | null) => {
    e.preventDefault()
    e.stopPropagation()
    setOpenPopup(null)
    setOverflowSub(null)
    setContext({ x: e.clientX, y: e.clientY, node })
  }

  const drop = (onto: { parentId: string | null; beforeId: string | null }) => {
    if (dragging) onMove(dragging, onto.parentId, onto.beforeId)
    setDragging(null)
    setDropTarget(null)
  }

  const createFolderAndRename = (parentId: string | null) => {
    const id = onAddFolder(parentId, 'New folder')
    setRenaming({ id, value: 'New folder' })
  }

  const menuLeft = context ? Math.max(8, Math.min(context.x, window.innerWidth - 224)) : 0
  const menuTop = context ? Math.max(8, Math.min(context.y, window.innerHeight - 242)) : 0

  return (
    <div
      data-bookmarks-bar
      className="flex h-[30px] shrink-0 items-center gap-0.5 border-t border-ln-soft bg-sb px-2"
      onContextMenu={e => openContext(e, null)}
      onDragOver={e => { if (dragging) { e.preventDefault(); if (!dropTarget) setDropTarget('bar') } }}
      onDrop={() => drop({ parentId: null, beforeId: null })}
    >
      {roots.length === 0 ? (
        <div className="flex min-w-0 flex-1 items-center gap-2 text-xs text-tx3">
          <span className="truncate">Bookmarks bar</span>
          <button
            type="button"
            className="btn btn-quiet !h-5 px-1.5 text-xs"
            disabled={!hasPage}
            title={hasPage ? 'Save the current page to the bookmarks bar' : 'Open a web page first to bookmark it'}
            onClick={() => onAddLink(null)}
          >
            <Plus size={12} strokeWidth={1.5} />Save page
          </button>
          <button
            type="button"
            className="btn btn-quiet !h-5 px-1.5 text-xs"
            title="Create a new bookmark folder on the bookmarks bar"
            onClick={() => createFolderAndRename(null)}
          >
            <FolderPlus size={12} strokeWidth={1.5} />New folder
          </button>
        </div>
      ) : (
        <div ref={stripRef} className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden">
          {roots.map((node, idx) => {
            const hidden = idx >= visibleCount
            const isOpen = openPopup?.id === node.id
            const isDrop = dropTarget !== 'bar' && dropTarget?.id === node.id
            const into = isDrop && dropTarget?.into
            const host = node.kind === 'link' ? hostOf(node.url ?? '') : ''

            return (
              <button
                key={node.id}
                type="button"
                data-bm-root={node.id}
                data-bm-kind={node.kind}
                aria-hidden={hidden || undefined}
                aria-label={hidden ? `Open ${node.title} bookmark` : undefined}
                tabIndex={hidden ? -1 : 0}
                aria-haspopup={node.kind === 'folder' ? 'menu' : undefined}
                aria-expanded={node.kind === 'folder' ? isOpen : undefined}
                draggable={!hidden}
                onDragStart={e => { setDragging(node.id); e.dataTransfer.effectAllowed = 'move' }}
                onDragEnd={() => { setDragging(null); setDropTarget(null) }}
                onDragOver={e => {
                  if (!dragging || dragging === node.id) return
                  e.preventDefault()
                  e.stopPropagation()
                  setDropTarget({ id: node.id, into: node.kind === 'folder' })
                }}
                onDrop={e => {
                  e.stopPropagation()
                  if (node.kind === 'folder' && dropTarget !== 'bar' && dropTarget?.into) drop({ parentId: node.id, beforeId: null })
                  else drop({ parentId: null, beforeId: node.id })
                }}
                title={hidden ? undefined : node.kind === 'folder'
                  ? `Open ${node.title} bookmarks folder`
                  : `Open ${node.title}${host ? ` (${host})` : ''} in a new tab. Ctrl+click or middle-click to open in background`}
                className={`flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs ${
                  hidden
                    ? 'invisible pointer-events-none'
                    : isOpen
                      ? 'bg-sf3 text-tx'
                      : into
                        ? 'bg-ac/15 text-tx shadow-[inset_0_0_0_1px_var(--ac)]'
                        : isDrop
                          ? '!rounded-none text-tx shadow-[inset_2px_0_0_var(--ac)]'
                          : 'text-tx2 hover:bg-bg2 hover:text-tx'
                }`}
                onMouseEnter={e => {
                  // Standard Chromium bookmarks bar behavior: when a folder menu is already open, hovering another folder switches to it immediately.
                  if (!hidden && openPopup && node.kind === 'folder' && openPopup.id !== node.id) {
                    openFolderAt(node.id, e.currentTarget)
                  }
                }}
                onClick={e => {
                  e.stopPropagation()
                  if (node.kind === 'folder') {
                    if (isOpen) closePopups()
                    else openFolderAt(node.id, e.currentTarget)
                  } else if (node.url) {
                    closePopups()
                    if (e.ctrlKey || e.metaKey) onOpenNewTab(node.url)
                    else onOpen(node.url)
                  }
                }}
                onAuxClick={e => {
                  if (e.button === 1 && node.kind === 'link' && node.url) {
                    e.preventDefault()
                    closePopups()
                    onOpenNewTab(node.url)
                  }
                }}
                onContextMenu={e => openContext(e, node)}
              >
                {node.kind === 'folder'
                  ? <Folder {...ICON} className="shrink-0 text-tx3" />
                  : <Globe {...ICON} className="shrink-0 text-tx3" />}
                <span className="max-w-[152px] truncate">{node.title}</span>
              </button>
            )
          })}
        </div>
      )}

      {overflowItems.length > 0 ? (
        <button
          type="button"
          data-bm-overflow
          aria-label="More bookmarks"
          aria-haspopup="menu"
          aria-expanded={openPopup?.id === 'overflow'}
          title={`Show ${overflowItems.length} more ${overflowItems.length === 1 ? 'bookmark' : 'bookmarks'} that did not fit on the bar`}
          className={`icon-btn !h-6 !w-6 shrink-0 ${openPopup?.id === 'overflow' ? '!bg-sf3 !text-tx' : ''}`}
          onClick={e => {
            e.stopPropagation()
            if (openPopup?.id === 'overflow') closePopups()
            else openFolderAt('overflow', e.currentTarget)
          }}
        >
          <ChevronsRight size={14} strokeWidth={1.5} />
        </button>
      ) : null}

      {openPopup && openPopup.id !== 'overflow' ? createPortal(
        <FolderPopup
          folderId={openPopup.id}
          nodes={nodes}
          style={clampDropdown(openPopup.rect, fitWidth(BOOKMARK_DROPDOWN_WIDTH))}
          pageUrl={pageUrl}
          saved={saved}
          onOpen={onOpen}
          onOpenNewTab={onOpenNewTab}
          onAddLink={onAddLink}
          onAddFolder={(parentId, title) => {
            const id = onAddFolder(parentId, title)
            setRenaming({ id, value: title ?? 'New folder' })
            return id
          }}
          onContext={openContext}
          onDragNode={setDragging}
          onCloseAll={closePopups}
        />,
        document.body
      ) : null}

      {openPopup && openPopup.id === 'overflow' ? createPortal(
        <>
          <div
            role="menu"
            data-bm-menu="overflow"
            className="menu-panel no-drag fixed z-[105] max-h-[min(70vh,420px)] overflow-y-auto py-1"
            style={(() => { const w = fitWidth(BOOKMARK_DROPDOWN_WIDTH); return clampDropdown({ left: openPopup.rect.right - w, bottom: openPopup.rect.bottom }, w) })()}
            onMouseDown={e => e.stopPropagation()}
          >
            {overflowItems.map(item => (
              item.kind === 'folder' ? (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={overflowSub?.id === item.id}
                  className={`menu-item ${overflowSub?.id === item.id ? 'bg-tx/[0.08] text-tx' : ''}`}
                  onMouseEnter={e => {
                    const r = e.currentTarget.getBoundingClientRect()
                    setOverflowSub({ id: item.id, rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom } })
                  }}
                  onClick={e => {
                    const r = e.currentTarget.getBoundingClientRect()
                    setOverflowSub(prev => (prev?.id === item.id ? null : { id: item.id, rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom } }))
                  }}
                  onContextMenu={e => openContext(e, item)}
                >
                  <Folder {...ICON} className="shrink-0 text-tx3" />
                  <span className="min-w-0 flex-1 truncate">{item.title}</span>
                  <span className="num text-xs text-tx3">{childrenOf(nodes, item.id).length || ''}</span>
                  <ChevronRight size={12} strokeWidth={1.5} className="shrink-0 text-tx3" />
                </button>
              ) : (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onMouseEnter={() => { if (overflowSub) setOverflowSub(null) }}
                  onClick={e => {
                    if (!item.url) return
                    if (e.ctrlKey || e.metaKey) onOpenNewTab(item.url)
                    else onOpen(item.url)
                    closePopups()
                  }}
                  onAuxClick={e => {
                    if (e.button === 1 && item.url) {
                      e.preventDefault()
                      onOpenNewTab(item.url)
                      closePopups()
                    }
                  }}
                  onContextMenu={e => openContext(e, item)}
                >
                  <Globe {...ICON} className="shrink-0 text-tx3" />
                  <span className="min-w-0 flex-1 truncate">{item.title}</span>
                  <span className="num max-w-[215px] shrink-0 truncate text-xs text-tx3">{hostOf(item.url ?? '')}</span>
                </button>
              )
            ))}
          </div>
          {overflowSub ? (
            <FolderPopup
              folderId={overflowSub.id}
              nodes={nodes}
              style={clampFlyout(overflowSub.rect, fitWidth(BOOKMARK_FLYOUT_WIDTH))}
              pageUrl={pageUrl}
              saved={saved}
              depth={1}
              onOpen={onOpen}
              onOpenNewTab={onOpenNewTab}
              onAddLink={onAddLink}
              onAddFolder={(parentId, title) => {
                const id = onAddFolder(parentId, title)
                setRenaming({ id, value: title ?? 'New folder' })
                return id
              }}
              onContext={openContext}
              onDragNode={setDragging}
              onCloseAll={closePopups}
            />
          ) : null}
        </>,
        document.body
      ) : null}

      {context ? createPortal(
        <div role="menu" className="menu-panel no-drag fixed z-[106] w-56 py-1" style={{ left: menuLeft, top: menuTop }} onMouseDown={e => e.stopPropagation()}>
          <AskRow text={context.node?.url ? askLink(context.node.title, context.node.url) : askAbout(context.node ? `my bookmark folder "${context.node.title}"` : 'my bookmarks')} onClose={() => setContext(null)} />
          {context.node?.kind === 'folder' ? (
            <>
              <button type="button" role="menuitem" className="menu-item" disabled={!hasPage} onClick={() => { onAddLink(context.node!.id); setContext(null) }}><Link2 {...ICON} />{saved ? 'Move this page here' : 'Save this page here'}</button>
              <button type="button" role="menuitem" className="menu-item" onClick={() => { createFolderAndRename(context.node!.id); setContext(null) }}><FolderPlus {...ICON} />New folder inside</button>
              <div className="divider my-1" />
            </>
          ) : null}
          {context.node?.kind === 'link' && context.node.url ? (
            <>
              <button type="button" role="menuitem" className="menu-item" onClick={() => { onOpen(context.node!.url!); setContext(null) }}><ExternalLink {...ICON} />Open in new tab</button>
              <button type="button" role="menuitem" className="menu-item" onClick={() => { onOpenNewTab(context.node!.url!); setContext(null) }}><ExternalLink {...ICON} />Open in background tab</button>
              {onOpenCurrentTab ? (
                <button type="button" role="menuitem" className="menu-item" onClick={() => { onOpenCurrentTab(context.node!.url!); setContext(null) }}><Globe {...ICON} />Open in this tab</button>
              ) : null}
              <div className="divider my-1" />
            </>
          ) : null}
          {context.node ? (
            <>
              <button type="button" role="menuitem" className="menu-item" onClick={() => { setRenaming({ id: context.node!.id, value: context.node!.title }); setContext(null) }}><Pencil {...ICON} />Rename</button>
              <button
                type="button"
                role="menuitem"
                className={`menu-item ${two.armed === `bmbar:${context.node.id}` ? '!text-rk' : ''}`}
                title={two.armed === `bmbar:${context.node.id}` ? undefined : `Delete this ${context.node.kind === 'folder' ? 'folder and everything in it' : 'bookmark'}. Takes a second click.`}
                onClick={() => { if (two.confirm(`bmbar:${context.node!.id}`)) { onRemove(context.node!.id); setContext(null) } }}
              >
                <Trash2 {...ICON} />
                {two.armed === `bmbar:${context.node.id}` ? 'Click again to delete' : `Delete${context.node.kind === 'folder' ? ' folder and contents' : ''}`}
              </button>
            </>
          ) : (
            <>
              <button type="button" role="menuitem" className="menu-item" disabled={!hasPage || saved} onClick={() => { onAddLink(null); setContext(null) }}><Link2 {...ICON} />Save this page</button>
              <button type="button" role="menuitem" className="menu-item" onClick={() => { createFolderAndRename(null); setContext(null) }}><FolderPlus {...ICON} />New folder</button>
              <div className="divider my-1" />
              <button type="button" role="menuitem" className="menu-item" onClick={() => { onHide(); setContext(null) }}>Hide bookmarks bar<span className="ml-auto text-xs text-tx3">Ctrl+Shift+B</span></button>
            </>
          )}
        </div>,
        document.body
      ) : null}

      {renaming ? createPortal(
        <Modal
          title="Rename bookmark"
          icon={<Pencil size={14} strokeWidth={1.6} />}
          scrimClass="fixed inset-0 z-[110]"
          widthClass="w-[min(380px,92vw)]"
          asForm
          onClose={() => setRenaming(null)}
          onSubmit={() => {
            if (renaming.value.trim()) onRename(renaming.id, renaming.value.trim())
            setRenaming(null)
          }}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setRenaming(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={!renaming.value.trim()}>Save</button>
            </>
          }
        >
          <input
            autoFocus
            className="input h-9 w-full text-sm"
            aria-label="Bookmark name"
            value={renaming.value}
            onFocus={e => e.currentTarget.select()}
            onChange={e => setRenaming({ id: renaming.id, value: e.target.value })}
          />
        </Modal>,
        document.body
      ) : null}
    </div>
  )
}
