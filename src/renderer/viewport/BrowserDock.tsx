import {
  ChevronDown, ChevronRight, ChevronUp, Clock, Code2, Copy, Download, ExternalLink, Folder,
  FolderOpen, FolderPlus, KeyRound, Layers, Link2, Loader, Pencil, Play, Plus, Search,
  ShieldCheck, Terminal, Trash2, Upload, UserCheck, Wand2, X
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BROWSER_PROFILES, type BrowserProfile } from '../../shared/browserProfiles'
import type { CsvImportSummary, PublicLogin } from '../../shared/types'
import { hostOf, loginMatches } from '../../shared/loginFill'
import { askAbout, askLink } from '../../shared/askText'
import { AskRow } from '../ui/ContextMenu'
import { ipcMessage } from '../ui/ipcMessage'
import { useTwoClick } from '../ui/twoClick'
import { countImported, type ImportedBookmark } from '../../shared/bookmarksHtml'
import { bookmarkKey, type BookmarkNode, useBookmarks } from './bookmarks'
import { countDuplicateHistory, historyGroupLabel, type DownloadEntry, type HistoryEntry } from './browserHistory'
import type { ConsoleLine } from './pageConsole'

export type DockSection = 'bookmarks' | 'logins' | 'history' | 'downloads' | 'console'
/** Cursor distance (px) from the bottom edge of the browser pane that slides the collapsed dock bar up. */
export const DOCK_PEEK_PX = 10
type BarMenuTarget = DockSection | 'devtools' | 'bar'
type ConsoleFilter = 'all' | 'error' | 'warn' | 'info'
const LEVEL: Record<ConsoleLine['level'], string> = { debug: 'text-tx3', info: 'text-tx2', warn: 'text-ng', error: 'text-rk' }
const ICON = { size: 13, strokeWidth: 1.5 }

interface MenuState { x: number; y: number; node: BookmarkNode | null }
interface BarMenuState { x: number; y: number; target: BarMenuTarget }

function shortTime(ts: number, includeDate = false): string {
  try {
    const d = new Date(ts)
    const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    return includeDate ? `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} · ${t}` : t
  } catch { return '' }
}

function monogram(site: string): string {
  const clean = site.replace(/^www\./i, '').trim()
  return (clean[0] ?? '?').toUpperCase()
}

function loginBucket(site: string): string {
  const ch = monogram(site)
  return ch >= 'A' && ch <= 'Z' ? ch : '#'
}

/** The drawer under a web or mail page: Bookmarks, Logins (with CSV import & edit), History, Downloads, Console, and DevTools.
 *  Collapsed, the bar stays completely hidden and slides up as a 32 px overlay only when the cursor comes within 10 px of
 *  the bottom edge of the browser pane; expanded, each section uses a horizontal-first multi-column workbench layout. */
export function BrowserDock({
  page, folded, onFold, section, onSection, height, onHeight,
  nodes, onAddFolder, onAddLink, onRename, onRemove, onMove, onToggleOpen, onOpen, onOpenBookmark,
  bookmarksBarVisible, onToggleBookmarksBar,
  logs, onRun, onClear,
  logins, neverSave, importing, lastImport, onClearImport, onImportCsv,
  onFill, onSaveLogin, onRemoveLogin, onRemoveNeverSave,
  history, onRemoveHistory, onRemoveDuplicateHistory, onClearHistory,
  downloads, onOpenFile, onRevealFile, onRemoveDownload, onClearDownloads,
  onInspect, loginError,
  hoverUrl, profile, onSwitchProfile, onOpenInProfile
}: {
  page: { title: string; url: string }
  folded: boolean; onFold(value: boolean): void; section: DockSection; onSection(section: DockSection): void
  height: number; onHeight(value: number): void
  nodes: BookmarkNode[]; onAddFolder(parentId: string | null, title?: string): string; onAddLink(parentId: string | null): boolean
  onRename(id: string, title: string): void; onRemove(id: string): void; onMove(id: string, parentId: string | null, beforeId?: string | null): void
  onToggleOpen(id: string): void; onOpen(url: string): void; onOpenBookmark?(url: string, background?: boolean, profile?: BrowserProfile): void
  bookmarksBarVisible?: boolean; onToggleBookmarksBar?(): void
  logs: ConsoleLine[]; onRun(code: string): Promise<void>; onClear(): void
  logins: PublicLogin[]; neverSave: string[]; importing: boolean; lastImport: CsvImportSummary | null
  onClearImport(): void; onImportCsv(): Promise<void>
  onFill(id: string): Promise<void>
  onSaveLogin(input: { id?: string; site: string; username: string; password?: string }): Promise<void>
  onRemoveLogin(id: string): void
  onRemoveNeverSave(site: string): Promise<void>
  history: HistoryEntry[]; onRemoveHistory(id: string): void; onRemoveDuplicateHistory?(): number; onClearHistory(): void
  downloads: DownloadEntry[]; onOpenFile(path: string): void; onRevealFile(path: string): void; onRemoveDownload(id: string): void; onClearDownloads(): void
  onInspect(): void; loginError: string | null
  hoverUrl?: string
  profile?: BrowserProfile
  onSwitchProfile?(next: BrowserProfile): void
  onOpenInProfile?(url: string, next: BrowserProfile): void
}) {
  const [code, setCode] = useState('')
  const [consoleFilter, setConsoleFilter] = useState<ConsoleFilter>('all')
  const [formOpen, setFormOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [site, setSite] = useState(hostOf(page.url))
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [loginQuery, setLoginQuery] = useState('')
  const [loginLetter, setLoginLetter] = useState<string>('ALL')
  const [bookmarkQuery, setBookmarkQuery] = useState('')
  const [selectedFolder, setSelectedFolder] = useState<string>('all')
  // Collapsed dock auto-peek state: hidden until cursor comes within DOCK_PEEK_PX (10 px) of the browser pane bottom.
  const [peek, setPeek] = useState(false)
  const peekTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Another browser's export, read by main and waiting for the user's choice; then one line that says what was done (or why not).
  const [incoming, setIncoming] = useState<{ filename: string; items: ImportedBookmark[] } | null>(null)
  const [importNote, setImportNote] = useState<{ text: string; failed?: boolean } | null>(null)
  const counted = (items: readonly ImportedBookmark[]) => { const { links, folders } = countImported(items); return `${links} ${links === 1 ? 'bookmark' : 'bookmarks'} in ${folders} ${folders === 1 ? 'folder' : 'folders'}` }
  const importBookmarks = async () => {
    // A new pick takes the place of a choice that was waiting, so what is on the line is always about the last file.
    setIncoming(null)
    setImportNote(null)
    try {
      const read = await window.shell.bookmarks.importHtml()
      if (read.canceled) return
      const picked = { filename: read.filename ?? 'the file', items: read.items }
      // Nothing saved (read now, not when the dialog opened: another window may have saved one meanwhile): there is nothing to choose between.
      if (useBookmarks.getState().nodes.length === 0) finishImport(picked, 'replace')
      else setIncoming(picked)
    } catch (error) {
      setImportNote({ text: ipcMessage(error), failed: true })
    }
  }
  const finishImport = (read: { filename: string; items: ImportedBookmark[] }, mode: 'replace' | 'add') => {
    setIncoming(null)
    try {
      useBookmarks.getState().importAll(read.items, mode)
    } catch (error) {
      // The list is kept in the window's storage; when that refuses it (full), say so instead of leaving the choice up.
      setImportNote({ text: `The bookmarks could not be stored: ${ipcMessage(error)}`, failed: true })
      return
    }
    setBookmarkQuery('')
    setSelectedFolder('all')
    setImportNote({ text: `${counted(read.items)} from ${read.filename} ${mode === 'replace' ? 'are your bookmarks now' : 'are in the folder Imported'}.` })
  }
  const [historyQuery, setHistoryQuery] = useState('')
  const [neverOpen, setNeverOpen] = useState(false)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [barMenu, setBarMenu] = useState<BarMenuState | null>(null)
  // A bookmark, a folder with all it holds, a saved login, or history clear: each goes on a second click.
  const two = useTwoClick()
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<{ id: string; into: boolean } | 'root' | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const resize = useRef<{ y: number; h: number } | null>(null)
  const duplicateHistoryCount = useMemo(() => countDuplicateHistory(history), [history])
  const toast = (detail: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail }))
  const runRemoveDuplicates = () => {
    if (!onRemoveDuplicateHistory) return
    const removed = onRemoveDuplicateHistory()
    toast(removed > 0 ? `Removed ${removed} duplicate ${removed === 1 ? 'history entry' : 'history entries'}` : 'No duplicate history entries found')
  }

  const clearPeekTimer = useCallback(() => {
    if (peekTimer.current) { clearTimeout(peekTimer.current); peekTimer.current = null }
  }, [])
  const openPeek = useCallback(() => { clearPeekTimer(); setPeek(true) }, [clearPeekTimer])
  const scheduleHidePeek = useCallback(() => {
    clearPeekTimer()
    peekTimer.current = setTimeout(() => setPeek(false), 180)
  }, [clearPeekTimer])

  useEffect(() => {
    if (!folded) { clearPeekTimer(); setPeek(false); return }
    // Fallback window mousemove check alongside the 10px bottom sensor overlay above the guest webview.
    const onMoveWin = (e: MouseEvent) => {
      const parent = box.current?.parentElement
      if (!parent) return
      const rect = parent.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const insideX = e.clientX >= rect.left && e.clientX <= rect.right
      if (insideX && e.clientY >= rect.bottom - DOCK_PEEK_PX && e.clientY <= rect.bottom + 2) {
        openPeek()
      } else if (!insideX || e.clientY < rect.bottom - 44) {
        if (!barMenu) scheduleHidePeek()
      }
    }
    window.addEventListener('mousemove', onMoveWin, { passive: true })
    return () => { window.removeEventListener('mousemove', onMoveWin); clearPeekTimer() }
  }, [folded, barMenu, openPeek, scheduleHidePeek, clearPeekTimer])

  const allFolders = useMemo(() => {
    const byParent = new Map<string | null, BookmarkNode[]>()
    for (const n of nodes) {
      if (n.kind !== 'folder') continue
      const list = byParent.get(n.parentId) ?? []
      list.push(n)
      byParent.set(n.parentId, list)
    }
    for (const list of byParent.values()) list.sort((a, b) => a.order - b.order)
    const out: Array<{ node: BookmarkNode; depth: number }> = []
    const walk = (parentId: string | null, depth: number) => {
      for (const f of byParent.get(parentId) ?? []) {
        out.push({ node: f, depth })
        walk(f.id, depth + 1)
      }
    }
    walk(null, 0)
    return out
  }, [nodes])
  const folderNameById = useMemo(() => new Map(nodes.filter(n => n.kind === 'folder').map(n => [n.id, n.title])), [nodes])
  // Keep selectedFolder valid if a folder is deleted.
  useEffect(() => {
    if (selectedFolder !== 'all' && selectedFolder !== 'unfiled' && !folderNameById.has(selectedFolder)) setSelectedFolder('all')
  }, [selectedFolder, folderNameById])

  const folderCounts = useMemo(() => {
    const counts = new Map<string, number>()
    const childrenByParent = new Map<string | null, BookmarkNode[]>()
    for (const n of nodes) {
      const list = childrenByParent.get(n.parentId) ?? []
      list.push(n)
      childrenByParent.set(n.parentId, list)
    }
    const countSubtree = (id: string): number => {
      const cached = counts.get(id)
      if (cached !== undefined) return cached
      let total = 0
      for (const child of childrenByParent.get(id) ?? []) {
        total += child.kind === 'link' ? 1 : countSubtree(child.id)
      }
      counts.set(id, total)
      return total
    }
    for (const n of nodes) if (n.kind === 'folder') countSubtree(n.id)
    return counts
  }, [nodes])

  const unfiledLinks = useMemo(() => nodes.filter(n => n.kind === 'link' && n.parentId === null).sort((a, b) => a.order - b.order), [nodes])
  const allLinks = useMemo(() => {
    // Walk every folder (including collapsed ones) so "All bookmarks" and search never hide closed folders.
    const folderOrder = new Map<string | null, number>([[null, 0]])
    allFolders.forEach(({ node }, i) => folderOrder.set(node.id, i + 1))
    return nodes
      .filter(n => n.kind === 'link')
      .sort((a, b) => (folderOrder.get(a.parentId) ?? 999) - (folderOrder.get(b.parentId) ?? 999) || a.order - b.order)
  }, [nodes, allFolders])

  const visibleBookmarks = useMemo(() => {
    const q = bookmarkQuery.trim().toLowerCase()
    if (q) {
      const matchedLinks = allLinks.filter(n => n.title.toLowerCase().includes(q) || (n.url ?? '').toLowerCase().includes(q))
      const matchedFolders = allFolders.filter(({ node }) => node.title.toLowerCase().includes(q)).map(({ node }) => node)
      return [...matchedFolders, ...matchedLinks].map(node => ({ node, depth: 0 }))
    }
    if (selectedFolder === 'all') return allLinks.map(node => ({ node, depth: 0 }))
    if (selectedFolder === 'unfiled') return unfiledLinks.map(node => ({ node, depth: 0 }))
    // Direct children of the selected folder (subfolders first, then links).
    const direct = nodes.filter(n => n.parentId === selectedFolder).sort((a, b) => a.order - b.order)
    return [...direct.filter(n => n.kind === 'folder'), ...direct.filter(n => n.kind === 'link')].map(node => ({ node, depth: 0 }))
  }, [allLinks, allFolders, nodes, unfiledLinks, bookmarkQuery, selectedFolder])

  const links = useMemo(() => nodes.filter(n => n.kind === 'link').length, [nodes])
  const saved = nodes.some(n => n.kind === 'link' && bookmarkKey(n.url ?? '') === bookmarkKey(page.url))
  const matching = useMemo(() => logins.filter(l => loginMatches(l.site, page.url)), [logins, page.url])
  const matchingIds = useMemo(() => new Set(matching.map(l => l.id)), [matching])

  const otherLoginsBase = useMemo(() => {
    const q = loginQuery.trim().toLowerCase()
    const matchFn = (l: PublicLogin) => !q || l.site.toLowerCase().includes(q) || l.username.toLowerCase().includes(q)
    return {
      forPage: matching.filter(matchFn),
      others: logins.filter(l => !matchingIds.has(l.id) && matchFn(l))
    }
  }, [logins, matching, matchingIds, loginQuery])

  const availableLetters = useMemo(() => {
    const set = new Set<string>()
    for (const l of otherLoginsBase.others) set.add(loginBucket(l.site))
    const alpha = [...set].filter(c => c !== '#').sort()
    return set.has('#') ? ['#', ...alpha] : alpha
  }, [otherLoginsBase.others])

  useEffect(() => {
    if (loginLetter !== 'ALL' && !availableLetters.includes(loginLetter)) setLoginLetter('ALL')
  }, [loginLetter, availableLetters])

  const filteredLogins = useMemo(() => ({
    forPage: otherLoginsBase.forPage,
    others: loginLetter === 'ALL'
      ? otherLoginsBase.others
      : otherLoginsBase.others.filter(l => loginBucket(l.site) === loginLetter)
  }), [otherLoginsBase, loginLetter])

  const historyGroups = useMemo(() => {
    const q = historyQuery.trim().toLowerCase()
    const filtered = q
      ? history.filter(h => h.title.toLowerCase().includes(q) || h.url.toLowerCase().includes(q))
      : history
    const groups: Array<{ label: 'Today' | 'Yesterday' | 'Earlier'; items: HistoryEntry[] }> = []
    for (const entry of filtered) {
      const label = historyGroupLabel(entry.at)
      const last = groups[groups.length - 1]
      if (last && last.label === label) last.items.push(entry)
      else groups.push({ label, items: [entry] })
    }
    return groups
  }, [history, historyQuery])

  const filteredLogs = useMemo(() => {
    if (consoleFilter === 'all') return logs
    if (consoleFilter === 'info') return logs.filter(l => l.level === 'info' || l.level === 'debug')
    return logs.filter(l => l.level === consoleFilter)
  }, [logs, consoleFilter])

  const logCounts = useMemo(() => ({
    error: logs.filter(l => l.level === 'error').length,
    warn: logs.filter(l => l.level === 'warn').length,
    info: logs.filter(l => l.level === 'info' || l.level === 'debug').length
  }), [logs])

  useEffect(() => {
    if (!menu && !barMenu) return
    const close = () => { setMenu(null); setBarMenu(null) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close() } }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', esc, true)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc, true); window.removeEventListener('resize', close); window.removeEventListener('blur', close) }
  }, [menu, barMenu])

  const tabs: Array<{ id: DockSection; label: string; icon: React.ReactNode; count?: number; highlight?: boolean }> = [
    { id: 'bookmarks', label: 'Bookmarks', icon: <Folder {...ICON} />, count: links || undefined },
    { id: 'logins', label: 'Logins', icon: <KeyRound {...ICON} />, count: logins.length || undefined, highlight: matching.length > 0 },
    { id: 'history', label: 'History', icon: <Clock {...ICON} />, count: history.length || undefined },
    { id: 'downloads', label: 'Downloads', icon: <Download {...ICON} />, count: downloads.length || undefined },
    { id: 'console', label: 'Console', icon: <Terminal {...ICON} />, count: logs.length || undefined }
  ]

  // Saving a page that is already saved moves it into the folder (done by `onAddLink`); it never loads the page again.
  const savePage = (parentId: string | null) => { if (page.url) onAddLink(parentId) }
  const startRename = (node: BookmarkNode) => setRenaming({ id: node.id, value: node.title })

  const openAddForm = () => {
    setEditingId(null)
    setSite(hostOf(page.url))
    setUsername('')
    setPassword('')
    setFormOpen(true)
  }

  const openEditForm = (login: PublicLogin) => {
    setEditingId(login.id)
    setSite(login.site)
    setUsername(login.username)
    setPassword('')
    setFormOpen(true)
  }

  const closeForm = () => {
    setFormOpen(false)
    setEditingId(null)
    setUsername('')
    setPassword('')
  }
  // The typed password does not outlive a look elsewhere: switching section or folding the drawer drops it (site and name stay).
  useEffect(() => { if (section !== 'logins' || folded) setPassword('') }, [section, folded])

  const drop = (onto: { parentId: string | null; beforeId: string | null }) => {
    if (dragging) onMove(dragging, onto.parentId, onto.beforeId)
    setDragging(null)
    setDropTarget(null)
  }

  const menuLeft = menu ? Math.max(8, Math.min(menu.x, window.innerWidth - 216)) : 0
  const menuRows = !menu ? 0 : menu.node?.kind === 'link' ? (onOpenInProfile ? 7 : 5) : menu.node?.kind === 'folder' ? 5 : 3
  const menuHeight = menuRows * 32 + 24
  const menuTop = menu ? Math.max(8, Math.min(menu.y, window.innerHeight - menuHeight - 8)) : 0
  const ContextMenu = menu ? createPortal(
    <div role="menu" className="menu-panel no-drag fixed z-[105] w-52 py-1" style={{ left: menuLeft, top: menuTop }} onMouseDown={e => e.stopPropagation()}>
      <AskRow text={menu.node?.url ? askLink(menu.node.title, menu.node.url) : askAbout(menu.node ? `my bookmark folder "${menu.node.title}"` : 'my bookmarks')} onClose={() => setMenu(null)} />
      {menu.node?.kind === 'folder' ? (
        <>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { onAddFolder(menu.node!.id); setMenu(null) }}><FolderPlus {...ICON} />New folder inside</button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { savePage(menu.node!.id); setMenu(null) }}><Link2 {...ICON} />Save this page here</button>
          <div className="divider my-1" />
        </>
      ) : null}
      {menu.node?.kind === 'link' ? (
        <>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { (onOpenBookmark ?? onOpen)(menu.node!.url!); setMenu(null) }}><ExternalLink {...ICON} />Open in new tab</button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { onOpen(menu.node!.url!); setMenu(null) }}><Link2 {...ICON} />Open in this tab</button>
          {onOpenInProfile ? (
            <>
              <button type="button" role="menuitem" className="menu-item" onClick={() => { onOpenInProfile(menu.node!.url!, 'work'); setMenu(null) }}><UserCheck {...ICON} />Open in Work tab</button>
              <button type="button" role="menuitem" className="menu-item" onClick={() => { onOpenInProfile(menu.node!.url!, 'personal'); setMenu(null) }}><UserCheck {...ICON} />Open in Personal tab</button>
            </>
          ) : null}
          <div className="divider my-1" />
        </>
      ) : null}
      {menu.node ? (
        <>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { startRename(menu.node!); setMenu(null) }}><Pencil {...ICON} />Rename</button>
          <button type="button" role="menuitem" className={`menu-item ${two.armed === `rm:${menu.node.id}` ? '!text-rk' : ''}`} title={two.armed === `rm:${menu.node.id}` ? undefined : `Delete this ${menu.node.kind === 'folder' ? 'folder and everything in it' : 'bookmark'}. Takes a second click.`} onClick={() => { if (two.confirm(`rm:${menu.node!.id}`)) { onRemove(menu.node!.id); setMenu(null) } }}><Trash2 {...ICON} />{two.armed === `rm:${menu.node.id}` ? 'Click again to delete' : `Delete${menu.node.kind === 'folder' ? ' folder and contents' : ''}`}</button>
        </>
      ) : (
        <>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { onAddFolder(null, 'New folder'); setMenu(null) }}><FolderPlus {...ICON} />New folder</button>
          <button type="button" role="menuitem" className="menu-item" disabled={!page.url || page.url === 'about:blank' || saved} onClick={() => { savePage(null); setMenu(null) }}><Link2 {...ICON} />Save this page</button>
        </>
      )}
    </div>, document.body) : null

  const barMenuLeft = barMenu ? Math.max(8, Math.min(barMenu.x, window.innerWidth - 236)) : 0
  const barMenuBottom = barMenu ? Math.max(36, window.innerHeight - barMenu.y + 4) : 36
  const openBarMenu = (e: React.MouseEvent, target: BarMenuTarget) => {
    e.preventDefault()
    e.stopPropagation()
    setMenu(null)
    setBarMenu({ x: e.clientX, y: e.clientY, target })
  }
  const latestDownload = downloads.find(d => !d.failed && d.path)
  const otherProfile: BrowserProfile = profile === 'personal' ? 'work' : 'personal'
  const BarContextMenu = barMenu ? createPortal(
    <div role="menu" aria-label="Browser bar actions" data-dock-bar-menu={barMenu.target} className="menu-panel no-drag fixed z-[106] w-56 py-1"
      style={{ left: barMenuLeft, bottom: barMenuBottom }} onMouseDown={e => e.stopPropagation()}>
      <AskRow text={askAbout(barMenu.target === 'bar' ? 'the browser bar of the canvas' : `my browser ${barMenu.target === 'logins' ? 'saved logins' : barMenu.target}`)} onClose={() => setBarMenu(null)} />
      {barMenu.target === 'bookmarks' ? (
        <>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { onSection('bookmarks'); if (folded) onFold(false); setBarMenu(null) }}><Folder {...ICON} />Open Bookmarks</button>
          {onToggleBookmarksBar ? <button type="button" role="menuitem" className="menu-item" onClick={() => { onToggleBookmarksBar(); setBarMenu(null) }}><Layers {...ICON} />{bookmarksBarVisible ? 'Hide bookmarks bar' : 'Show bookmarks bar'}</button> : null}
          <button type="button" role="menuitem" className="menu-item" disabled={!page.url || page.url === 'about:blank' || saved} onClick={() => { savePage(null); setBarMenu(null) }}><Link2 {...ICON} />{saved ? 'Page already bookmarked' : 'Bookmark this page'}</button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { onSection('bookmarks'); if (folded) onFold(false); const id = onAddFolder(null); setRenaming({ id, value: 'New folder' }); setBarMenu(null) }}><FolderPlus {...ICON} />New bookmark folder</button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { onSection('bookmarks'); if (folded) onFold(false); setBarMenu(null); void importBookmarks() }}><Upload {...ICON} />Import bookmarks HTML</button>
        </>
      ) : null}
      {barMenu.target === 'logins' ? (
        <>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { onSection('logins'); if (folded) onFold(false); setBarMenu(null) }}><KeyRound {...ICON} />Open Logins</button>
          {matching[0] ? <button type="button" role="menuitem" className="menu-item" onClick={() => { setBarMenu(null); void onFill(matching[0].id) }}><Wand2 {...ICON} />Fill {matching[0].username}</button> : null}
          <button type="button" role="menuitem" className="menu-item" onClick={() => { onSection('logins'); if (folded) onFold(false); openAddForm(); setBarMenu(null) }}><Plus {...ICON} />Add login for this site</button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { onSection('logins'); if (folded) onFold(false); setBarMenu(null); void onImportCsv() }}><Upload {...ICON} />Import logins CSV</button>
        </>
      ) : null}
      {barMenu.target === 'history' ? (
        <>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { onSection('history'); if (folded) onFold(false); setBarMenu(null) }}><Clock {...ICON} />Open History</button>
          {onRemoveDuplicateHistory ? (
            <button type="button" role="menuitem" className={`menu-item ${two.armed === 'dedupe-history-bar' ? '!text-rk' : ''}`} disabled={duplicateHistoryCount === 0}
              onClick={() => { if (two.confirm('dedupe-history-bar')) { runRemoveDuplicates(); setBarMenu(null) } }}>
              <Layers {...ICON} />
              <span className="flex-1">{two.armed === 'dedupe-history-bar' ? 'Click again to remove' : 'Remove duplicates'}</span>
              {duplicateHistoryCount > 0 ? <span className="num text-xs text-tx3">{duplicateHistoryCount}</span> : null}
            </button>
          ) : null}
          <div className="divider my-1" />
          <button type="button" role="menuitem" className={`menu-item ${two.armed === 'clear-history-bar' ? '!text-rk' : ''}`} disabled={history.length === 0}
            onClick={() => { if (two.confirm('clear-history-bar')) { onClearHistory(); setBarMenu(null) } }}>
            <Trash2 {...ICON} />{two.armed === 'clear-history-bar' ? 'Click again to clear history' : 'Clear history'}
          </button>
        </>
      ) : null}
      {barMenu.target === 'downloads' ? (
        <>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { onSection('downloads'); if (folded) onFold(false); setBarMenu(null) }}><Download {...ICON} />Open Downloads</button>
          {latestDownload ? <button type="button" role="menuitem" className="menu-item" onClick={() => { onRevealFile(latestDownload.path); setBarMenu(null) }}><FolderOpen {...ICON} />Reveal latest in Explorer</button> : null}
          <div className="divider my-1" />
          <button type="button" role="menuitem" className={`menu-item ${two.armed === 'clear-downloads-bar' ? '!text-rk' : ''}`} disabled={downloads.length === 0}
            onClick={() => { if (two.confirm('clear-downloads-bar')) { onClearDownloads(); setBarMenu(null) } }}>
            <Trash2 {...ICON} />{two.armed === 'clear-downloads-bar' ? 'Click again to clear list' : 'Clear downloads list'}
          </button>
        </>
      ) : null}
      {barMenu.target === 'console' ? (
        <>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { onSection('console'); if (folded) onFold(false); setBarMenu(null) }}><Terminal {...ICON} />Open Console</button>
          <button type="button" role="menuitem" className="menu-item" disabled={logs.length === 0} onClick={() => { onClear(); setBarMenu(null) }}><Trash2 {...ICON} />Clear console messages</button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { onInspect(); setBarMenu(null) }}><Code2 {...ICON} />Open Chromium DevTools</button>
        </>
      ) : null}
      {barMenu.target === 'devtools' || barMenu.target === 'bar' ? (
        <>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { onInspect(); setBarMenu(null) }}><Code2 {...ICON} />Toggle Chromium DevTools</button>
          {hoverUrl || (page.url && page.url !== 'about:blank') ? (
            <button type="button" role="menuitem" className="menu-item" onClick={() => { const u = hoverUrl || page.url; void window.shell?.copy?.(u).then(ok => { if (ok) toast('URL copied') }); setBarMenu(null) }}>
              <Copy {...ICON} />{hoverUrl ? 'Copy hovered link URL' : 'Copy page URL'}
            </button>
          ) : null}
          {profile && onSwitchProfile ? (
            <button type="button" role="menuitem" className="menu-item" onClick={() => { onSwitchProfile(otherProfile); setBarMenu(null) }}>
              <UserCheck {...ICON} />Switch tab to {BROWSER_PROFILES[otherProfile].label}
            </button>
          ) : null}
          {onToggleBookmarksBar ? (
            <button type="button" role="menuitem" className="menu-item" onClick={() => { onToggleBookmarksBar(); setBarMenu(null) }}>
              <Layers {...ICON} />{bookmarksBarVisible ? 'Hide bookmarks bar' : 'Show bookmarks bar'}
            </button>
          ) : null}
        </>
      ) : null}
      <div className="divider my-1" />
      <button type="button" role="menuitem" className="menu-item" onClick={() => { onFold(!folded); setBarMenu(null) }}>
        {folded ? <ChevronUp {...ICON} /> : <ChevronDown {...ICON} />}{folded ? 'Expand browser drawer' : 'Collapse browser drawer'}
      </button>
    </div>, document.body) : null

  const renderLoginCard = (l: PublicLogin, highlight: boolean) => {
    const can = loginMatches(l.site, page.url)
    return (
      <li
        key={l.id}
        className={`group flex items-center gap-2 rounded-md border px-2.5 py-1.5 transition-colors ${highlight ? 'border-ac/40 bg-ac/10' : 'border-ln-soft bg-bg2/45 hover:border-ln hover:bg-bg2'}`}
      >
        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border text-xs font-medium ${highlight ? 'border-ac/40 bg-bg text-ac' : 'border-ln-soft bg-bg text-tx2'}`} aria-hidden="true">
          {monogram(l.site)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-medium text-tx" title={l.site}>{l.site}</span>
          <span className="num block truncate text-xs text-tx3" title={l.username}>{l.username}</span>
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          {can ? (
            <button type="button" className="btn btn-quiet !h-6 px-2 text-xs !text-ac" title="Fill this login's username and password on the page" onClick={() => void onFill(l.id)}>
              <Wand2 {...ICON} />Fill
            </button>
          ) : (
            <button type="button" className="icon-btn !h-6 !w-6 opacity-0 group-hover:opacity-100 focus:opacity-100" aria-label={`Open ${l.site}`} title={`Open ${l.site} in this browser tab`} onClick={() => onOpen(`https://${l.site}`)}>
              <ExternalLink {...ICON} />
            </button>
          )}
          <button type="button" className="icon-btn !h-6 !w-6 opacity-0 group-hover:opacity-100 focus:opacity-100" aria-label={`Edit the login for ${l.site}`} title="Edit this login's site, username or password" onClick={() => openEditForm(l)}>
            <Pencil {...ICON} />
          </button>
          <button
            type="button"
            className={`icon-btn !h-6 ${two.armed === `login:${l.id}` ? '!w-auto px-1.5 !text-rk opacity-100' : '!w-6 opacity-0 group-hover:opacity-100 focus:opacity-100'}`}
            aria-label={two.armed === `login:${l.id}` ? `Click again to remove the login for ${l.site}` : `Remove the login for ${l.site}`}
            title={two.armed === `login:${l.id}` ? 'Click again to delete this saved login. It cannot be brought back.' : 'Delete this saved login and its password. Takes a second click.'}
            onClick={() => { if (two.confirm(`login:${l.id}`)) onRemoveLogin(l.id) }}
          >
            {two.armed === `login:${l.id}` ? <span className="text-xs">Remove?</span> : <Trash2 {...ICON} />}
          </button>
        </div>
      </li>
    )
  }

  const renderBookmarkNode = (node: BookmarkNode, mode: 'rail' | 'card', depth = 0) => {
    const isDrop = dropTarget !== 'root' && dropTarget?.id === node.id
    const into = isDrop && dropTarget?.into
    const isSelected = mode === 'rail' && selectedFolder === node.id
    const folderLabel = node.parentId ? folderNameById.get(node.parentId) : null
    return (
      <div key={`${mode}:${node.id}`}
        role="button" tabIndex={0} aria-expanded={node.kind === 'folder' ? (mode === 'rail' ? isSelected : node.open !== false) : undefined}
        onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.currentTarget.click() } }}
        draggable={!renaming || renaming.id !== node.id}
        onDragStart={e => { setDragging(node.id); e.dataTransfer.effectAllowed = 'move' }}
        onDragEnd={() => { setDragging(null); setDropTarget(null) }}
        onDragOver={e => { e.preventDefault(); e.stopPropagation(); if (dragging && dragging !== node.id) setDropTarget({ id: node.id, into: node.kind === 'folder' }) }}
        onDrop={e => {
          e.stopPropagation()
          if (node.kind === 'folder' && dropTarget !== 'root' && dropTarget?.into) drop({ parentId: node.id, beforeId: null })
          else drop({ parentId: node.parentId, beforeId: node.id })
        }}
        onContextMenu={e => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY, node }) }}
        onClick={e => {
          if (node.kind === 'folder') {
            setSelectedFolder(node.id)
            setBookmarkQuery('')
            if (mode === 'rail' && node.open === false) onToggleOpen(node.id)
            return
          }
          if (!node.url) return
          if (onOpenBookmark) onOpenBookmark(node.url, e.ctrlKey || e.metaKey)
          else onOpen(node.url)
        }}
        onAuxClick={e => {
          if (e.button === 1 && node.kind === 'link' && node.url) {
            e.preventDefault()
            if (onOpenBookmark) onOpenBookmark(node.url, true)
            else onOpen(node.url)
          }
        }}
        className={mode === 'rail'
          ? `group flex h-7 cursor-default items-center gap-1.5 rounded-md pr-1.5 text-xs transition-colors ${into ? 'bg-ac/15 shadow-[inset_0_0_0_1px_var(--ac)]' : isDrop ? 'shadow-[inset_0_-2px_0_var(--ac)]' : isSelected ? 'bg-sf2 font-medium text-tx' : 'text-tx2 hover:bg-bg2 hover:text-tx'} ${dragging === node.id ? 'opacity-50' : ''}`
          : `group flex min-h-[44px] cursor-default items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs transition-colors ${into ? 'border-ac bg-ac/15' : isDrop ? 'border-ln shadow-[inset_0_-2px_0_var(--ac)]' : 'border-ln-soft bg-bg2/45 hover:border-ln hover:bg-bg2'} ${dragging === node.id ? 'opacity-50' : ''}`}
        style={mode === 'rail' ? { paddingLeft: 8 + depth * 12 } : undefined}
      >
        {node.kind === 'folder'
          ? <Folder {...ICON} className={`shrink-0 ${isSelected ? 'text-ac' : 'text-tx3'}`} />
          : <Link2 {...ICON} className="shrink-0 text-tx3" />}
        {renaming?.id === node.id ? (
          <input autoFocus className="input h-6 min-w-0 flex-1 py-0 text-xs" value={renaming.value} aria-label="Rename" onFocus={e => e.currentTarget.select()}
            onChange={e => setRenaming({ id: node.id, value: e.target.value })} onClick={e => e.stopPropagation()}
            onBlur={() => { onRename(node.id, renaming.value); setRenaming(null) }}
            onKeyDown={e => { if (e.key === 'Enter') { onRename(node.id, renaming.value); setRenaming(null) } if (e.key === 'Escape') setRenaming(null) }} />
        ) : mode === 'rail' ? (
          <>
            <span className="min-w-0 flex-1 truncate" title={node.title}>{node.title}</span>
            <span className="num shrink-0 text-xs text-tx3">{folderCounts.get(node.id) ?? 0}</span>
          </>
        ) : (
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium text-tx" title={node.title}>{node.title}</span>
            <span className="num flex items-center gap-1.5 truncate text-xs text-tx3">
              {node.kind === 'link' ? (
                <>
                  <span className="truncate">{hostOf(node.url ?? '')}</span>
                  {(selectedFolder === 'all' || bookmarkQuery.trim()) && folderLabel ? (
                    <span className="shrink-0 rounded bg-bg px-1 text-tx3">{folderLabel}</span>
                  ) : null}
                </>
              ) : (
                <span>{folderCounts.get(node.id) ?? 0} {(folderCounts.get(node.id) ?? 0) === 1 ? 'item' : 'items'}</span>
              )}
            </span>
          </span>
        )}
        <span className={`shrink-0 gap-0.5 group-hover:flex ${two.armed === `rm:${node.id}` ? 'flex' : 'hidden'}`}>
          {node.kind === 'folder' ? <button type="button" className="icon-btn !h-6 !w-6" aria-label={`New folder in ${node.title}`} title="Create a new folder inside this folder" onClick={e => { e.stopPropagation(); const id = onAddFolder(node.id); setRenaming({ id, value: 'New folder' }) }}><FolderPlus {...ICON} /></button> : null}
          <button type="button" className={`icon-btn !h-6 ${two.armed === `rm:${node.id}` ? '!w-auto px-1.5 !text-rk' : '!w-6'}`} aria-label={two.armed === `rm:${node.id}` ? `Click again to delete ${node.title}` : `Delete ${node.title}`} title={two.armed === `rm:${node.id}` ? 'Click again to delete it. It cannot be brought back.' : node.kind === 'folder' ? 'Delete this folder and what it holds. Takes a second click.' : 'Delete this bookmark. Takes a second click.'} onClick={e => { e.stopPropagation(); if (two.confirm(`rm:${node.id}`)) onRemove(node.id) }}>{two.armed === `rm:${node.id}` ? <span className="text-xs">Delete?</span> : <Trash2 {...ICON} />}</button>
        </span>
      </div>
    )
  }

  const renderHistoryItem = (item: HistoryEntry, includeDate = false) => (
    <li key={item.id} className="group flex items-center gap-1.5 rounded-md border border-ln-soft bg-bg2/45 px-2.5 py-1.5 transition-colors hover:border-ln hover:bg-bg2">
      <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => onOpen(item.url)} title={`Open ${item.url} in this tab`}>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-medium text-tx">{item.title}</span>
          <span className="num flex items-center gap-1.5 text-xs text-tx3">
            <span className="min-w-0 flex-1 truncate">{hostOf(item.url)}</span>
            <span className="shrink-0">{shortTime(item.at, includeDate)}</span>
          </span>
        </span>
      </button>
      <button
        type="button"
        className={`icon-btn !h-6 shrink-0 ${two.armed === `hist:${item.id}` ? '!w-auto px-1.5 !text-rk opacity-100' : '!w-6 opacity-0 group-hover:opacity-100 focus:opacity-100'}`}
        aria-label={two.armed === `hist:${item.id}` ? `Click again to remove ${item.title} from history` : `Remove ${item.title} from history`}
        title={two.armed === `hist:${item.id}` ? 'Click again to remove this visit from browsing history' : 'Remove this page from browsing history. Takes a second click.'}
        onClick={() => { if (two.confirm(`hist:${item.id}`)) onRemoveHistory(item.id) }}
      >
        {two.armed === `hist:${item.id}` ? <span className="text-xs">Remove?</span> : <X size={12} strokeWidth={1.5} />}
      </button>
    </li>
  )

  const dockVisible = !folded || peek || Boolean(barMenu)

  return (
    <>
      {/* 10 px transparent bottom-edge hover sensor (sits above guest webview) so the hidden collapsed bar slides up cleanly. */}
      {folded ? (
        <div
          data-dock-peek-zone
          aria-hidden="true"
          className="pointer-events-auto absolute inset-x-0 bottom-0 z-[24] h-[10px]"
          onMouseEnter={openPeek}
          onMouseMove={openPeek}
        />
      ) : null}
      {/* Tiny centered bottom "slide up" visual affordance when the browser drawer is auto-hidden so users immediately discover the hover drawer. */}
      {folded && !dockVisible ? (
        <button
          type="button"
          data-dock-peek-cue
          aria-label="Slide up browser drawer"
          title="Hover or click to open the browser drawer (Bookmarks, Logins, History, Downloads, Console)"
          className="no-drag pointer-events-auto absolute bottom-0 left-1/2 z-[25] flex h-[18px] -translate-x-1/2 items-center justify-center rounded-t-lg border-x border-t border-ln2 bg-sf2 px-4 text-tx shadow-2 transition-colors hover:bg-sf3"
          onMouseEnter={openPeek}
          onClick={() => { setPeek(false); onFold(false) }}
        >
          <ChevronUp size={13} strokeWidth={2} aria-hidden="true" />
        </button>
      ) : null}
      {/* High-contrast bottom-left link destination pill when hovering links while the collapsed dock is hidden. */}
      {folded && !dockVisible && hoverUrl ? (
        <span data-hover-url className="num pointer-events-none absolute bottom-2 left-2.5 z-[26] inline-flex max-w-[58%] items-center gap-1.5 rounded-md border border-ln2 bg-sf2 px-2.5 py-1 text-xs font-medium text-tx shadow-2" title={hoverUrl}>
          <Link2 size={11} strokeWidth={1.6} className="shrink-0 text-ac" aria-hidden="true" />
          <span className="min-w-0 truncate">{hoverUrl}</span>
        </span>
      ) : null}
      <div
        ref={box}
        data-browser-dock
        data-dock-state={folded ? (dockVisible ? 'peek' : 'hidden') : 'open'}
        onMouseEnter={folded ? openPeek : undefined}
        onMouseLeave={folded && !barMenu ? scheduleHidePeek : undefined}
        className={folded
          ? `absolute inset-x-0 bottom-0 z-[25] border-t border-ln bg-sb shadow-head transition-transform duration-150 ease-out ${dockVisible ? 'translate-y-0' : 'pointer-events-none translate-y-full'}`
          : 'relative shrink-0 border-t border-ln bg-sb'}
        style={{ height: folded ? 32 : Math.min(height, Math.max(140, Math.round(window.innerHeight * 0.65))) + 32 }}
      >
        {folded ? null : (
          <div
            className="group/resize absolute -top-1 left-0 right-0 z-10 flex h-2.5 cursor-row-resize items-center justify-center"
            title="Drag up or down to resize the browser drawer"
            aria-hidden="true"
            // The drawer resizes by dragging its top edge; the handle keeps the pointer (capture) when it passes over the page's webview.
            onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); resize.current = { y: e.clientY, h: height }; e.preventDefault() }}
            onPointerMove={e => { if (resize.current) onHeight(Math.max(160, Math.min(window.innerHeight * 0.65, resize.current.h + (resize.current.y - e.clientY)))) }}
            onPointerUp={() => { resize.current = null }}
            onLostPointerCapture={() => { resize.current = null }}
          >
            <span className="h-[3px] w-9 rounded-full bg-ln2 transition-colors group-hover/resize:bg-ac" />
          </div>
        )}
        <div className={`flex h-8 items-center gap-0.5 px-2 ${folded ? '' : 'border-b border-ln-soft'}`} onContextMenu={e => openBarMenu(e, 'bar')}>
          {/* The section tabs scroll when the canvas is narrow; the hovered link URL, DevTools and fold buttons stay visible. */}
          <div className="flex h-full min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" onWheel={e => { if (e.deltaY) e.currentTarget.scrollLeft += e.deltaY }}>
          {tabs.map(t => {
            const active = section === t.id && !folded
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => { onSection(t.id); if (folded) onFold(false) }}
                onContextMenu={e => openBarMenu(e, t.id)}
                aria-pressed={active}
                className={`flex h-full shrink-0 items-center gap-1.5 px-2.5 text-xs ${active ? 'font-medium text-tx shadow-[inset_0_-2px_0_var(--ac)]' : 'text-tx2 hover:bg-bg2 hover:text-tx'}`}
              >
                {t.icon}
                <span>{t.label}</span>
                {t.highlight ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-ac" aria-hidden="true" /> : null}
                {t.count ? <span className="num text-tx3">{t.count}</span> : null}
              </button>
            )
          })}
          </div>
          {hoverUrl && dockVisible ? (
            <span data-hover-url className="num min-w-0 max-w-[44%] shrink truncate rounded bg-bg2 px-2 py-0.5 text-xs text-tx2" title={hoverUrl}>
              {hoverUrl}
            </span>
          ) : null}
          <button type="button" className="flex h-full shrink-0 items-center gap-1.5 px-2 text-xs text-tx2 hover:bg-bg2 hover:text-tx" title="Open or close Chromium DevTools for this page in a separate window" onClick={onInspect} onContextMenu={e => openBarMenu(e, 'devtools')}><Code2 {...ICON} />DevTools</button>
          <button type="button" className="icon-btn !h-6 !w-6 shrink-0" aria-label={folded ? 'Expand the browser drawer' : 'Collapse the browser drawer'} title={folded ? 'Expand the browser drawer for bookmarks, logins, history, downloads and console' : 'Hide the browser drawer (hover bottom edge to bring back)'} onClick={() => { setPeek(false); onFold(!folded) }} onContextMenu={e => openBarMenu(e, 'bar')}>
            {folded ? <ChevronUp {...ICON} /> : <ChevronDown {...ICON} />}
          </button>
        </div>

        {folded ? null : (
          <div
            className="h-[calc(100%-32px)] overflow-hidden bg-bg"
            onContextMenu={e => {
              if (section !== 'bookmarks') return
              e.preventDefault()
              setMenu({ x: e.clientX, y: e.clientY, node: null })
            }}
          >
            {section === 'bookmarks' ? (
              <div className="flex h-full flex-col" onDragOver={e => { e.preventDefault(); if (!dropTarget) setDropTarget('root') }} onDrop={() => drop({ parentId: null, beforeId: null })}>
                <div className="flex h-10 shrink-0 items-center gap-2 border-b border-ln-soft bg-bg2 px-3">
                  <div className="relative flex min-w-0 w-full max-w-[360px] items-center">
                    <Search size={13} strokeWidth={1.5} className="pointer-events-none absolute left-2.5 text-tx3" />
                    <input
                      className="input h-7 w-full py-0 pl-8 pr-7 text-xs"
                      aria-label="Filter bookmarks"
                      placeholder="Filter bookmarks by title or site"
                      value={bookmarkQuery}
                      onChange={e => setBookmarkQuery(e.target.value)}
                    />
                    {bookmarkQuery ? (
                      <button type="button" className="icon-btn absolute right-1 !h-5 !w-5" aria-label="Clear bookmark filter" title="Clear the bookmark filter" onClick={() => setBookmarkQuery('')}><X size={12} strokeWidth={1.5} /></button>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    className="btn btn-quiet !h-7 shrink-0 px-2.5 text-xs"
                    disabled={!page.url || page.url === 'about:blank' || saved}
                    title={!page.url || page.url === 'about:blank' ? 'Open a web page first, then bookmark it' : saved ? 'This page is already bookmarked' : 'Save this page to your bookmarks'}
                    onClick={() => onAddLink(selectedFolder !== 'all' && selectedFolder !== 'unfiled' ? selectedFolder : null)}
                  >
                    <Link2 {...ICON} />{saved ? 'Bookmarked' : 'Save page'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-quiet !h-7 shrink-0 px-2.5 text-xs"
                    title="Create a new top-level bookmark folder"
                    onClick={() => { const id = onAddFolder(null); setRenaming({ id, value: 'New folder' }) }}
                  >
                    <FolderPlus {...ICON} />Folder
                  </button>
                  <button
                    type="button"
                    className="btn btn-quiet !h-7 shrink-0 px-2.5 text-xs"
                    title="Import bookmarks from the HTML file another browser exports (Edge: Favorites, the three dots, Export favorites). You choose whether they replace yours or are added"
                    onClick={() => void importBookmarks()}
                  >
                    <Upload {...ICON} />Import
                  </button>
                  {onToggleBookmarksBar ? (
                    <button
                      type="button"
                      className="btn btn-quiet !h-7 shrink-0 px-2.5 text-xs"
                      title={bookmarksBarVisible ? 'Hide the horizontal bookmarks bar under the address bar (Ctrl+Shift+B)' : 'Show the horizontal bookmarks bar under the address bar (Ctrl+Shift+B)'}
                      onClick={onToggleBookmarksBar}
                    >
                      <Layers {...ICON} />{bookmarksBarVisible ? 'Hide bar' : 'Show bar'}
                    </button>
                  ) : null}
                  <span className="num ml-auto hidden shrink-0 text-xs text-tx3 md:inline">
                    {visibleBookmarks.length} shown · {links} total
                  </span>
                </div>
                {incoming ? (
                  <div role="status" data-bookmark-import className="flex shrink-0 items-center gap-2 border-b border-ln-soft bg-bg2 px-3 py-1.5 text-xs text-tx2">
                    <Upload size={13} strokeWidth={1.5} className="shrink-0 text-ac" />
                    <span className="min-w-0 flex-1 truncate" title={incoming.filename}>
                      {counted(incoming.items)} in {incoming.filename}
                    </span>
                    <button type="button" className="btn btn-quiet !h-6 shrink-0 px-2 text-xs" title="Keep your bookmarks and put these in a new folder named Imported" onClick={() => finishImport(incoming, 'add')}>Add to mine</button>
                    <button
                      type="button"
                      className="btn btn-quiet !h-6 shrink-0 px-2 text-xs !text-rk"
                      title={two.armed === 'replace-bookmarks' ? `Click again to remove your ${links} ${links === 1 ? 'bookmark' : 'bookmarks'} and use these instead. It cannot be undone.` : `Remove your ${links} ${links === 1 ? 'bookmark' : 'bookmarks'} and use these instead, organised as in the file. Takes a second click.`}
                      onClick={() => { if (two.confirm('replace-bookmarks')) finishImport(incoming, 'replace') }}
                    >
                      {two.armed === 'replace-bookmarks' ? 'Click again to replace' : 'Replace mine'}
                    </button>
                    <button type="button" className="icon-btn !h-5 !w-5 shrink-0" aria-label="Cancel the import" title="Leave your bookmarks as they are" onClick={() => setIncoming(null)}><X size={12} strokeWidth={1.5} /></button>
                  </div>
                ) : importNote ? (
                  <div role={importNote.failed ? 'alert' : 'status'} data-bookmark-import className={`flex shrink-0 items-center gap-2 border-b border-ln-soft px-3 py-1.5 text-xs ${importNote.failed ? 'bg-rks text-rk' : 'bg-bg2 text-tx2'}`}>
                    <span className="min-w-0 flex-1 truncate" title={importNote.text}>{importNote.text}</span>
                    <button type="button" className="icon-btn !h-5 !w-5 shrink-0" aria-label="Dismiss" title="Dismiss this line" onClick={() => setImportNote(null)}><X size={12} strokeWidth={1.5} /></button>
                  </div>
                ) : null}
                {nodes.length === 0 ? (
                  <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
                    <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-ln bg-bg2 text-tx3"><Folder size={16} strokeWidth={1.5} /></span>
                    <div className="space-y-0.5">
                      <p className="text-sm font-medium text-tx">No bookmarks yet</p>
                      <p className="text-xs text-tx3">Save the page you are viewing or create folders to organize daily sites.</p>
                    </div>
                    <div className="mt-1 flex items-center gap-2">
                      <button type="button" className="btn btn-primary !h-7 px-3 text-xs" disabled={!page.url || page.url === 'about:blank'} onClick={() => onAddLink(null)}><Link2 {...ICON} />Save this page</button>
                      <button type="button" className="btn btn-quiet !h-7 px-3 text-xs" onClick={() => { const id = onAddFolder(null); setRenaming({ id, value: 'New folder' }) }}><FolderPlus {...ICON} />New folder</button>
                    </div>
                  </div>
                ) : (
                  <div className="flex min-h-0 flex-1 overflow-hidden">
                    {allFolders.length > 0 ? (
                      <aside aria-label="Bookmark folders" className="w-[220px] shrink-0 overflow-y-auto border-r border-ln-soft bg-bg2/35 p-1.5">
                        <div className="space-y-0.5">
                          <button
                            type="button"
                            onClick={() => { setSelectedFolder('all'); setBookmarkQuery('') }}
                            className={`flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-xs transition-colors ${selectedFolder === 'all' && !bookmarkQuery.trim() ? 'is-sel font-medium text-tx' : 'text-tx2 hover:bg-bg2 hover:text-tx'}`}
                          >
                            <Layers {...ICON} className="shrink-0 text-tx3" />
                            <span className="min-w-0 flex-1 truncate text-left">All bookmarks</span>
                            <span className="num text-xs text-tx3">{links}</span>
                          </button>
                          {unfiledLinks.length > 0 ? (
                            <button
                              type="button"
                              onClick={() => { setSelectedFolder('unfiled'); setBookmarkQuery('') }}
                              className={`flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-xs transition-colors ${selectedFolder === 'unfiled' && !bookmarkQuery.trim() ? 'is-sel font-medium text-tx' : 'text-tx2 hover:bg-bg2 hover:text-tx'}`}
                            >
                              <Link2 {...ICON} className="shrink-0 text-tx3" />
                              <span className="min-w-0 flex-1 truncate text-left">Unfiled</span>
                              <span className="num text-xs text-tx3">{unfiledLinks.length}</span>
                            </button>
                          ) : null}
                          <div className="divider my-1" />
                          {allFolders.map(({ node, depth }) => renderBookmarkNode(node, 'rail', depth))}
                        </div>
                      </aside>
                    ) : null}
                    <div className="min-w-0 flex-1 overflow-y-auto p-2" data-dock-grid="bookmarks">
                      {visibleBookmarks.length === 0 ? (
                        <p className="px-3 py-4 text-center text-xs text-tx3">
                          {bookmarkQuery.trim() ? <>No bookmarks match &ldquo;{bookmarkQuery}&rdquo;.</> : 'This folder is empty. Drag bookmarks here or click Save page.'}
                        </p>
                      ) : (
                        <div className="grid grid-cols-[repeat(auto-fill,minmax(235px,1fr))] gap-1.5">
                          {visibleBookmarks.map(({ node }) => renderBookmarkNode(node, 'card'))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            ) : null}

            {section === 'logins' ? (
              <div className="flex h-full flex-col">
                <div className="flex h-10 shrink-0 items-center gap-2 border-b border-ln-soft bg-bg2 px-3">
                  <div className="relative flex min-w-0 w-full max-w-[340px] items-center">
                    <Search size={13} strokeWidth={1.5} className="pointer-events-none absolute left-2.5 text-tx3" />
                    <input
                      className="input h-7 w-full py-0 pl-8 pr-7 text-xs"
                      aria-label="Search saved logins"
                      placeholder="Search saved sites or usernames"
                      value={loginQuery}
                      onChange={e => setLoginQuery(e.target.value)}
                    />
                    {loginQuery ? (
                      <button type="button" className="icon-btn absolute right-1 !h-5 !w-5" aria-label="Clear login search" title="Clear the login search" onClick={() => setLoginQuery('')}><X size={12} strokeWidth={1.5} /></button>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    className="btn btn-quiet !h-7 shrink-0 px-2.5 text-xs"
                    disabled={importing}
                    title="Import logins from a Chrome, Edge, Brave, Firefox, Safari or Bitwarden CSV export. Parsed and encrypted locally in Windows DPAPI"
                    onClick={() => void onImportCsv()}
                  >
                    {importing ? <Loader size={13} strokeWidth={1.5} className="animate-spin" /> : <Upload {...ICON} />}
                    Import CSV
                  </button>
                  <button
                    type="button"
                    className="btn btn-quiet !h-7 shrink-0 px-2.5 text-xs"
                    title={formOpen ? 'Close the login form' : 'Add a saved login manually'}
                    onClick={() => (formOpen ? closeForm() : openAddForm())}
                  >
                    {formOpen ? <X {...ICON} /> : <Plus {...ICON} />}
                    {formOpen ? 'Cancel' : 'Add login'}
                  </button>
                  {availableLetters.length > 3 ? (
                    <div className="ml-auto hidden min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:flex" aria-label="Jump to logins by letter">
                      <button
                        type="button"
                        onClick={() => setLoginLetter('ALL')}
                        className={`rounded px-1.5 py-0.5 text-xs ${loginLetter === 'ALL' ? 'bg-sf2 font-medium text-tx' : 'text-tx3 hover:bg-bg hover:text-tx'}`}
                      >
                        All
                      </button>
                      {availableLetters.map(ch => (
                        <button
                          key={ch}
                          type="button"
                          onClick={() => setLoginLetter(cur => (cur === ch ? 'ALL' : ch))}
                          className={`num rounded px-1 py-0.5 text-xs ${loginLetter === ch ? 'bg-sf2 font-medium text-ac' : 'text-tx3 hover:bg-bg hover:text-tx'}`}
                        >
                          {ch}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>

                {formOpen ? (
                  <form className="grid shrink-0 grid-cols-[1fr_1fr_1fr_auto] items-center gap-2 border-b border-ln-soft bg-bg2 px-3 py-2" onSubmit={e => { e.preventDefault(); void save().catch(() => setPassword('')) }}>
                    <input className="input h-7 py-0 text-xs" aria-label="Site" placeholder="Site (e.g. github.com)" value={site} onChange={e => setSite(e.target.value)} />
                    <input className="input h-7 py-0 text-xs" aria-label="Username" placeholder="Username or email" value={username} onChange={e => setUsername(e.target.value)} />
                    <input className="input h-7 py-0 text-xs" aria-label="Password" placeholder={editingId ? 'New password (optional)' : 'Password'} type="password" value={password} onChange={e => setPassword(e.target.value)} />
                    <button type="submit" className="btn btn-primary !h-7 px-3 text-xs" disabled={!site.trim() || !username.trim() || (!editingId && !password)}>
                      {editingId ? 'Update' : 'Save'}
                    </button>
                  </form>
                ) : null}

                {lastImport && !lastImport.canceled ? (
                  <div role="status" className="flex shrink-0 items-center gap-2 border-b border-ln-soft bg-bg2 px-3 py-1.5 text-xs text-tx2">
                    <ShieldCheck size={13} strokeWidth={1.5} className="shrink-0 text-ac" />
                    <span className="min-w-0 flex-1">
                      Imported from {lastImport.filename || lastImport.format || 'CSV'}: <span className="num text-tx">{lastImport.added}</span> added
                      {lastImport.updated ? <>, <span className="num text-tx">{lastImport.updated}</span> updated</> : null}
                      {lastImport.unchanged ? <>, <span className="num">{lastImport.unchanged}</span> unchanged</> : null}
                      {lastImport.skipped ? <>, <span className="num">{lastImport.skipped}</span> skipped</> : null}
                      . Delete the unencrypted CSV export when finished.
                    </span>
                    <button type="button" className="icon-btn !h-5 !w-5" aria-label="Dismiss import summary" title="Dismiss this import summary" onClick={onClearImport}><X size={12} strokeWidth={1.5} /></button>
                  </div>
                ) : null}

                {loginError ? <p role="alert" className="shrink-0 border-b border-ln-soft bg-rks px-3 py-1.5 text-xs text-rk">{loginError}</p> : null}

                {logins.length === 0 ? (
                  <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 px-4 text-center">
                    <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-ln bg-bg2 text-tx2">
                      <KeyRound size={18} strokeWidth={1.5} />
                    </span>
                    <div className="max-w-md space-y-1">
                      <p className="text-sm font-medium text-tx">No saved logins yet</p>
                      <p className="text-xs text-tx3">Import a CSV export from Chrome, Edge, Firefox, Safari or Bitwarden, or sign into sites in the canvas and Workstation will offer to save them.</p>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2">
                      <button type="button" className="btn btn-primary !h-7 px-3 text-xs" disabled={importing} onClick={() => void onImportCsv()}>
                        {importing ? <Loader size={13} strokeWidth={1.5} className="animate-spin" /> : <Upload {...ICON} />}
                        Import browser CSV
                      </button>
                      <button type="button" className="btn btn-quiet !h-7 px-3 text-xs" onClick={openAddForm}>
                        <Plus {...ICON} />Add a login
                      </button>
                    </div>
                  </div>
                ) : filteredLogins.forPage.length === 0 && filteredLogins.others.length === 0 ? (
                  <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4 text-center text-xs text-tx3">
                    No saved logins match &ldquo;{loginQuery || loginLetter}&rdquo;.
                  </div>
                ) : (
                  <div className="flex min-h-0 flex-1 overflow-hidden">
                    {/* Pinned left spotlight rail for logins matching the active page so Fill is always 1 click away. */}
                    {filteredLogins.forPage.length > 0 ? (
                      <aside aria-label="Logins matching this page" className="w-[310px] shrink-0 overflow-y-auto border-r border-ln-soft bg-bg2/30 p-2">
                        <p className="px-1 pb-1.5 text-xs font-medium text-ac">Matches this page ({filteredLogins.forPage.length})</p>
                        <ul className="space-y-1.5">{filteredLogins.forPage.map(l => renderLoginCard(l, true))}</ul>
                      </aside>
                    ) : null}
                    <div className="min-w-0 flex-1 overflow-y-auto p-2" data-dock-grid="logins">
                      {filteredLogins.others.length > 0 ? (
                        <div>
                          {filteredLogins.forPage.length > 0 ? (
                            <p className="px-1 pb-1.5 text-xs font-medium text-tx3">
                              Other saved logins ({filteredLogins.others.length}{loginLetter !== 'ALL' ? ` starting with ${loginLetter}` : ''})
                            </p>
                          ) : null}
                          <ul className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-1.5">
                            {filteredLogins.others.map(l => renderLoginCard(l, false))}
                          </ul>
                        </div>
                      ) : null}
                      {neverSave.length > 0 ? (
                        <div className="mt-3 border-t border-ln-soft pt-2">
                          <button type="button" className="flex w-full items-center gap-1.5 px-1 py-1 text-xs text-tx3 hover:text-tx2" onClick={() => setNeverOpen(v => !v)}>
                            {neverOpen ? <ChevronDown size={12} strokeWidth={1.5} /> : <ChevronRight size={12} strokeWidth={1.5} />}
                            Never ask to save on {neverSave.length} {neverSave.length === 1 ? 'site' : 'sites'}
                          </button>
                          {neverOpen ? (
                            <div className="mt-1 flex flex-wrap gap-1.5 px-1 pb-1">
                              {neverSave.map(s => (
                                <span key={s} className="inline-flex items-center gap-1 rounded border border-ln-soft bg-bg2 px-2 py-0.5 text-xs text-tx2">
                                  {s}
                                  <button type="button" className="icon-btn !h-4 !w-4" aria-label={`Allow save prompts on ${s}`} title={`Allow save login prompts on ${s} again`} onClick={() => void onRemoveNeverSave(s)}><X size={11} strokeWidth={1.5} /></button>
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </div>
                )}

                <div className="flex h-6 shrink-0 items-center gap-1.5 border-t border-ln-soft bg-sb px-3 text-xs text-tx3">
                  <ShieldCheck size={12} strokeWidth={1.5} className="shrink-0 text-tx3" />
                  <span className="truncate">Encrypted by Windows DPAPI · Passwords stay in main and are never sent to Hermes</span>
                </div>
              </div>
            ) : null}

            {section === 'history' ? (
              <div className="flex h-full flex-col">
                <div className="flex h-10 shrink-0 items-center gap-2 border-b border-ln-soft bg-bg2 px-3">
                  <div className="relative flex min-w-0 w-full max-w-[360px] items-center">
                    <Search size={13} strokeWidth={1.5} className="pointer-events-none absolute left-2.5 text-tx3" />
                    <input
                      className="input h-7 w-full py-0 pl-8 pr-7 text-xs"
                      aria-label="Filter history"
                      placeholder="Search browsing history"
                      value={historyQuery}
                      onChange={e => setHistoryQuery(e.target.value)}
                    />
                    {historyQuery ? (
                      <button type="button" className="icon-btn absolute right-1 !h-5 !w-5" aria-label="Clear history search" title="Clear the history filter" onClick={() => setHistoryQuery('')}><X size={12} strokeWidth={1.5} /></button>
                    ) : null}
                  </div>
                  {onRemoveDuplicateHistory ? (
                    <button
                      type="button"
                      className="btn btn-quiet !h-7 shrink-0 px-2.5 text-xs"
                      disabled={duplicateHistoryCount === 0}
                      title={duplicateHistoryCount > 0 ? `Remove ${duplicateHistoryCount} duplicate history ${duplicateHistoryCount === 1 ? 'entry' : 'entries'}, keeping the newest visit per URL` : 'No duplicate URLs in browsing history'}
                      onClick={runRemoveDuplicates}
                    >
                      <Layers {...ICON} />Remove duplicates{duplicateHistoryCount > 0 ? ` (${duplicateHistoryCount})` : ''}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={`btn btn-quiet !h-7 shrink-0 px-2.5 text-xs ${two.armed === 'clear-history' ? '!text-rk' : ''}`}
                    disabled={history.length === 0}
                    title={two.armed === 'clear-history' ? 'Click again to clear browsing history' : 'Clear saved browsing history. Takes a second click.'}
                    onClick={() => { if (two.confirm('clear-history')) onClearHistory() }}
                  >
                    <Trash2 {...ICON} />{two.armed === 'clear-history' ? 'Clear all?' : 'Clear history'}
                  </button>
                </div>
                <div className="min-h-0 flex-1 overflow-hidden" data-dock-grid="history">
                  {history.length === 0 ? (
                    <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
                      <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-ln bg-bg2 text-tx3"><Clock size={16} strokeWidth={1.5} /></span>
                      <p className="text-sm font-medium text-tx">No browsing history yet</p>
                      <p className="text-xs text-tx3">Pages you visit in the canvas browser appear here for quick reopening.</p>
                    </div>
                  ) : historyGroups.length === 0 ? (
                    <p className="px-3 py-4 text-center text-xs text-tx3">No history matches &ldquo;{historyQuery}&rdquo;.</p>
                  ) : historyGroups.length === 1 ? (
                    <div className="h-full overflow-y-auto p-2">
                      <p className="px-1 pb-1.5 text-xs font-medium text-tx3">{historyGroups[0].label} ({historyGroups[0].items.length})</p>
                      <ul className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-1.5">
                        {historyGroups[0].items.map(item => renderHistoryItem(item, historyGroups[0].label === 'Earlier'))}
                      </ul>
                    </div>
                  ) : (
                    /* Proportional horizontal time columns (Today | Yesterday | Earlier): small buckets stay slim while dense buckets expand into multi-column grids. */
                    <div
                      className="grid h-full min-h-0 divide-x divide-ln-soft"
                      style={{ gridTemplateColumns: historyGroups.map(g => `minmax(240px, ${g.items.length > 35 ? 3 : g.items.length > 8 ? 2 : 1}fr)`).join(' ') }}
                    >
                      {historyGroups.map(group => {
                        const multiCol = group.items.length > 12
                        return (
                          <div key={group.label} className="flex min-h-0 min-w-0 flex-col">
                            <div className="flex h-7 shrink-0 items-center justify-between border-b border-ln-soft bg-bg2/40 px-3 text-xs font-medium text-tx3">
                              <span>{group.label}</span>
                              <span className="num">{group.items.length}</span>
                            </div>
                            <ul className={`min-h-0 flex-1 overflow-y-auto p-1.5 pb-3 ${multiCol ? 'grid auto-rows-max grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-1.5' : 'space-y-1'}`}>
                              {group.items.map(item => renderHistoryItem(item, group.label === 'Earlier'))}
                            </ul>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>
            ) : null}

            {section === 'downloads' ? (
              <div className="flex h-full flex-col">
                <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-ln-soft bg-bg2 px-3">
                  <span className="text-xs text-tx2">{downloads.length === 0 ? 'Recent browser downloads' : `${downloads.length} ${downloads.length === 1 ? 'download' : 'downloads'} in this list`}</span>
                  <button
                    type="button"
                    className={`btn btn-quiet !h-7 px-2.5 text-xs ${two.armed === 'clear-downloads' ? '!text-rk' : ''}`}
                    disabled={downloads.length === 0}
                    title={two.armed === 'clear-downloads' ? 'Click again to clear the downloads list. Files on disk are kept.' : 'Clear the downloads list. Files on disk are not deleted. Takes a second click.'}
                    onClick={() => { if (two.confirm('clear-downloads')) onClearDownloads() }}
                  >
                    <Trash2 {...ICON} />{two.armed === 'clear-downloads' ? 'Clear list?' : 'Clear list'}
                  </button>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto p-2" data-dock-grid="downloads">
                  {downloads.length === 0 ? (
                    <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
                      <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-ln bg-bg2 text-tx3"><Download size={16} strokeWidth={1.5} /></span>
                      <p className="text-sm font-medium text-tx">No downloads yet</p>
                      <p className="text-xs text-tx3">Files downloaded from web or mail tabs appear here so you can open them in the canvas or Explorer.</p>
                    </div>
                  ) : (
                    <ul className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-2">
                      {downloads.map(d => (
                        <li key={d.id} className="group flex items-center gap-2.5 rounded-md border border-ln-soft bg-bg2/45 px-2.5 py-2 transition-colors hover:border-ln hover:bg-bg2">
                          <Download size={14} strokeWidth={1.5} className={`shrink-0 ${d.failed ? 'text-rk' : 'text-tx3'}`} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-xs font-medium text-tx" title={d.filename}>{d.filename}</span>
                            <span className={`num block truncate text-xs ${d.failed ? 'text-rk' : 'text-tx3'}`} title={d.path}>
                              {d.failed ? 'Download failed' : d.path} · {shortTime(d.at)}
                            </span>
                          </span>
                          {!d.failed && d.path ? (
                            <div className="flex shrink-0 items-center gap-0.5">
                              <button type="button" className="btn btn-quiet !h-6 px-2 text-xs" title="Open this downloaded file in a canvas tab" onClick={() => onOpenFile(d.path)}>Open</button>
                              <button type="button" className="icon-btn !h-6 !w-6" aria-label={`Show ${d.filename} in folder`} title="Show this downloaded file in File Explorer" onClick={() => onRevealFile(d.path)}><FolderOpen {...ICON} /></button>
                            </div>
                          ) : null}
                          <button type="button" className="icon-btn !h-6 !w-6 opacity-0 group-hover:opacity-100 focus:opacity-100" aria-label={`Remove ${d.filename} from downloads list`} title="Remove this entry from the downloads list" onClick={() => onRemoveDownload(d.id)}><X size={12} strokeWidth={1.5} /></button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            ) : null}

            {section === 'console' ? (
              <div className="flex h-full min-h-0" data-dock-grid="console">
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                  <div className="flex h-9 shrink-0 items-center gap-1 border-b border-ln-soft bg-bg2 px-3">
                    {([
                      ['all', `All (${logs.length})`],
                      ['error', `Errors (${logCounts.error})`],
                      ['warn', `Warnings (${logCounts.warn})`],
                      ['info', `Info (${logCounts.info})`]
                    ] as Array<[ConsoleFilter, string]>).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setConsoleFilter(id)}
                        className={`rounded px-2 py-0.5 text-xs ${consoleFilter === id ? 'bg-sf2 font-medium text-tx' : 'text-tx3 hover:bg-bg hover:text-tx'}`}
                      >
                        {label}
                      </button>
                    ))}
                    <button type="button" className="icon-btn ml-auto !h-6 !w-6" aria-label="Clear the console" title="Clear the messages in this console" onClick={onClear}><Trash2 {...ICON} /></button>
                  </div>
                  <div className="min-h-0 flex-1 divide-y divide-ln-soft overflow-y-auto px-3 py-2 pb-4">
                    {filteredLogs.length === 0 ? (
                      <p className="py-2 text-xs text-tx3">
                        {logs.length === 0 ? 'Messages from the page appear here. Type on the right to run JavaScript in it.' : `No ${consoleFilter} messages in this page console.`}
                      </p>
                    ) : null}
                    {filteredLogs.map((line, i) => (
                      <div key={i} className="num flex items-start gap-2.5 py-1.5 text-xs">
                        <span className={`mt-0.5 inline-flex w-12 shrink-0 justify-center rounded bg-bg2 px-1 py-0.5 text-xs uppercase ${LEVEL[line.level]}`}>{line.level}</span>
                        <span className={`min-w-0 flex-1 break-words whitespace-pre-wrap ${line.level === 'error' ? 'text-rk' : 'text-tx2'}`}>{line.text.replace(/%c/g, '')}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="flex w-[36%] min-w-[260px] max-w-[520px] shrink-0 flex-col border-l border-ln-soft bg-bg2/35">
                  <div className="flex h-9 shrink-0 items-center justify-between border-b border-ln-soft bg-bg2 px-3">
                    <span className="text-xs font-medium text-tx2">Evaluate JavaScript</span>
                    <button
                      type="button"
                      className="btn btn-quiet !h-6 px-2 text-xs !text-ac"
                      aria-label="Run"
                      title={code.trim() ? 'Run this code in the page you are looking at (Enter)' : 'Type some JavaScript first, then run it in the page'}
                      disabled={!code.trim()}
                      onClick={() => { const c = code; setCode(''); void onRun(c) }}
                    >
                      <Play {...ICON} />Run
                    </button>
                  </div>
                  <textarea
                    className="num min-h-0 flex-1 resize-none bg-transparent p-2.5 text-xs text-tx outline-none placeholder:text-tx3"
                    placeholder="JavaScript in this page (Enter to run, Shift+Enter for newline)"
                    value={code}
                    spellCheck={false}
                    aria-label="Run JavaScript in this page"
                    onChange={e => setCode(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && !e.shiftKey && code.trim()) {
                        e.preventDefault()
                        const c = code
                        setCode('')
                        void onRun(c)
                      }
                    }}
                  />
                </div>
              </div>
            ) : null}
          </div>
        )}
        {ContextMenu}
        {BarContextMenu}
      </div>
    </>
  )

  async function save() {
    await onSaveLogin({
      ...(editingId ? { id: editingId } : {}),
      site: site.trim() || hostOf(page.url),
      username: username.trim(),
      ...(password ? { password } : {})
    })
    closeForm()
  }
}
