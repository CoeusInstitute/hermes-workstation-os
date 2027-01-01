import { AlertTriangle, AppWindow, ArrowRightToLine, BookmarkPlus, Bot, Building2, ChevronDown, Clipboard, CopyPlus, Download, ExternalLink, Files, FlaskConical, FolderOpen, FolderTree, Globe, Info, KanbanSquare, Layers, LayoutGrid, Link2, ListX, Mail, MessageSquare, Moon, Orbit, Pin, PinOff, Plus, Puzzle, RefreshCw, RotateCcw, Settings, SquareArrowOutDownLeft, SquareTerminal, Trash2, User, X } from 'lucide-react'
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { BROWSER_PROFILES } from '../../shared/browserProfiles'
import { isRunnable } from '../../shared/canvasFiles'
import { hostOf } from '../../shared/loginFill'
import type { PopoutTab, PopoutWindowSpec } from '../../shared/popout'
import { PluginGate } from '../plugins/PluginGate'
import { PLUGIN_TABS, PLUGINS_CHANGED, pluginTabById, usePluginTabs } from '../plugins/registry'
import { IDLE_SLEEP_MS, MAX_HOT_FILE_TABS, MAX_HOT_PAGE_TABS, canSleepFileTab, canSleepTab, idleFileTabsToSleep, idleTabsToSleep, isTabKeptAwake, isTabSleepHeld, overflowFileTabsToSleep, overflowTabsToSleep, withActive, withoutIds } from './activated'
import { getAgentUseSnapshot, holdMovedTab, isTabPiloted, subscribeAgentUse } from './bridgeHost'
import { BrowserTab } from './BrowserTab'
import { FileIcon } from './fileIcon'
import { openExplorer } from '../explorer/useExplorer'
import { captureLoadoutItems, loadoutItemLabel, restoreLoadoutWindows, type TabLoadout, useLoadouts } from './loadouts'
import { WindowButtons } from '../shell/WindowButtons'
import { askAbout, askPage } from '../../shared/askText'
import { AskRow } from '../ui/ContextMenu'
import { referenceFor } from './projectLogic'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { Menu, menuKeys } from '../ui/Menu'
import { Modal } from '../ui/Modal'
import { TerminalLoader, TerminalSpinner } from '../ui/TerminalLoader'
import { useTwoClick } from '../ui/twoClick'
import { MAIL } from './mail'
import { holdPages } from '../ui/frame'
import { bringUp } from '../ui/host'
import { compactTabMeta } from './tabCompact'
import { canFloatTab, TabFloat, tabFloat } from './TabFloat'
import { terminalFor } from './terminalRegistry'
import { activate, applyLoadout, close, dropIndex, hasClosed, knownFavicon, notClosed, openArtifacts, openCapabilities, openFile, openKanban, openMail, openModelLab, openPlugin, openProject, openTerminal, openWeb, reopenClosed, savers, type Tab, tabProfile, tabTitle, useTabs } from './useTabs'
import { useWorkflowRecord } from './useWorkflowRecord'
import { forCanvas, inExplorer, isMediaPlaying, webviewFor } from './webviews'
import { ipcMessage } from '../ui/ipcMessage'

// Lazy-load heavy optional canvas tabs so neither cold boot nor browser popout windows parse CodeMirror, xterm, settings, chat or plugin views until opened.
const CapabilitiesTab = lazy(() => import('../plugins/CapabilitiesTab').then(m => ({ default: m.CapabilitiesTab })))
const DynamicPluginTab = lazy(() => import('../plugins/DynamicPluginTab').then(m => ({ default: m.DynamicPluginTab })))
const MemoryTab = lazy(() => import('../plugins/MemoryTab').then(m => ({ default: m.MemoryTab })))
const MemoryWikiTab = lazy(() => import('../plugins/MemoryWikiTab').then(m => ({ default: m.MemoryWikiTab })))
const ObsidianTab = lazy(() => import('../plugins/ObsidianTab').then(m => ({ default: m.ObsidianTab })))
const SecurityTab = lazy(() => import('../plugins/SecurityTab').then(m => ({ default: m.SecurityTab })))
const ArtifactsTab = lazy(() => import('./ArtifactsTab').then(m => ({ default: m.ArtifactsTab })))
const ModelLabTab = lazy(() => import('./ModelLabTab').then(m => ({ default: m.ModelLabTab })))
const KanbanTab = lazy(() => import('../kanban/KanbanTab'))
const ChatPane = lazy(() => import('../chat/ChatPane').then(m => ({ default: m.ChatPane })))
const LazyChatTabLabel = lazy(() => import('../chat/ChatPane').then(m => ({ default: m.ChatTabLabel })))
const FileTab = lazy(() => import('./FileTab').then(m => ({ default: m.FileTab })))
const ProjectTab = lazy(() => import('./ProjectTab').then(m => ({ default: m.ProjectTab })))
const SettingsTab = lazy(() => import('../settings/SettingsTab').then(m => ({ default: m.SettingsTab })))
const TerminalTab = lazy(() => import('./TerminalTab').then(m => ({ default: m.TerminalTab })))

function ChatTabLabel({ tab }: { tab: Extract<Tab, { kind: 'chat' }> }) {
  return <Suspense fallback={<span className="max-w-40 truncate">Conversation</span>}><LazyChatTabLabel tab={tab} /></Suspense>
}

/** The private drag type a tab carries, so a file or text dropped on the window is never taken for a tab. */
const TAB_DRAG = 'application/x-hw-tab'

// Resolved `hw-file://favicon/<key>` URLs cached in renderer memory so switching tabs never re-invokes IPC.
const resolvedFavicons = new Map<string, string | null>()

function TabFavicon({ src, pageUrl, fallback, sizeClass = 'h-4 w-4 rounded-[3px]', darkInvert = false, lightInvert = false }: { src?: string; pageUrl?: string; fallback: React.ReactNode; sizeClass?: string; darkInvert?: boolean; lightInvert?: boolean }) {
  const cacheKey = `${src ?? ''}|${pageUrl ?? ''}`
  const [resolved, setResolved] = useState<string | null>(() => (src && resolvedFavicons.has(cacheKey) ? resolvedFavicons.get(cacheKey)! : null))
  const [broken, setBroken] = useState(false)

  useEffect(() => {
    setBroken(false)
    if (!src) { setResolved(null); return }
    if (resolvedFavicons.has(cacheKey)) { setResolved(resolvedFavicons.get(cacheKey)!); return }
    let cancelled = false
    void window.shell?.registerFavicon?.(src, pageUrl)
      .then(url => {
        resolvedFavicons.set(cacheKey, url ?? null)
        if (!cancelled) setResolved(url ?? null)
      })
      .catch(() => {
        resolvedFavicons.set(cacheKey, null)
        if (!cancelled) setResolved(null)
      })
    return () => { cancelled = true }
  }, [src, pageUrl, cacheKey])

  if (!resolved || broken) return <>{fallback}</>
  return <img src={resolved} alt="" className={`${sizeClass} shrink-0 object-contain${darkInvert ? ' tab-icon-dark-invert' : ''}${lightInvert ? ' tab-icon-light-invert' : ''}`} data-tab-favicon onError={() => setBroken(true)} />
}

function TabIcon({ tab, prominent = false, darkInvert = false, lightInvert = false }: { tab: Tab; prominent?: boolean; darkInvert?: boolean; lightInvert?: boolean }) {
  const iconPx = prominent ? 16 : 14
  const faviconClass = prominent ? 'h-5 w-5 rounded-[4px]' : 'h-4 w-4 rounded-[3px]'
  // A page that has not loaded yet (restored, opened behind) borrows its site's icon from the last visit to that host; a mailbox with no address uses its home.
  const icon = tab.kind === 'web' || tab.kind === 'mail' ? tab.favicon ?? knownFavicon(hostOf(tab.url ?? (tab.kind === 'mail' ? MAIL[tab.account].url : ''))) : undefined
  return tab.kind === 'graph' ? <Orbit size={iconPx} strokeWidth={1.6} className="shrink-0 text-tx2" />
    : tab.kind === 'mail' ? <TabFavicon src={icon} pageUrl={tab.url ?? MAIL[tab.account].url} sizeClass={faviconClass} darkInvert={darkInvert} lightInvert={lightInvert} fallback={<Mail size={iconPx} strokeWidth={1.6} className="shrink-0 text-tx2" />} />
      : tab.kind === 'web' ? <TabFavicon src={icon} pageUrl={tab.url} sizeClass={faviconClass} darkInvert={darkInvert} lightInvert={lightInvert} fallback={<Globe size={iconPx} strokeWidth={1.6} className="shrink-0 text-tx2" />} />
        : tab.kind === 'file' ? <FileIcon path={tab.path} size={iconPx} />
          : tab.kind === 'terminal' ? <SquareTerminal size={iconPx} strokeWidth={1.6} className="shrink-0 text-tx2" />
            : tab.kind === 'artifacts' ? <Layers size={iconPx} strokeWidth={1.6} className="shrink-0 text-tx2" />
              : tab.kind === 'project' ? <FolderTree size={iconPx} strokeWidth={1.6} className="shrink-0 text-tx2" />
                : tab.kind === 'chat' ? <MessageSquare size={iconPx} strokeWidth={1.6} className="shrink-0 text-tx2" />
                  : tab.kind === 'capabilities' ? <Puzzle size={iconPx} strokeWidth={1.6} className="shrink-0 text-tx2" />
                    : tab.kind === 'model-lab' ? <FlaskConical size={iconPx} strokeWidth={1.6} className="shrink-0 text-tx2" />
                      : tab.kind === 'kanban' ? <KanbanSquare size={iconPx} strokeWidth={1.6} className="shrink-0 text-tx2" />
                        : tab.kind === 'plugin' ? (() => { const P = pluginTabById(tab.pluginId)?.icon ?? Puzzle; return <P size={iconPx} strokeWidth={1.6} className="shrink-0 text-tx2" /> })()
                        : tab.kind === 'settings' ? <Settings size={iconPx} strokeWidth={1.6} className="shrink-0 text-tx2" /> : null
}

/** A tab that can take a window of its own is drawn through it; the others stand in the canvas as they are. */
function Floating({ tab, on, onClose, children }: { tab: Tab; on: boolean; onClose(): void; children: React.ReactNode }) {
  return on ? <TabFloat tab={tab} title={tab.kind === 'chat' ? <ChatTabLabel tab={tab} /> : tabTitle(tab)} icon={<TabIcon tab={tab} />} onClose={onClose}>{children}</TabFloat> : <>{children}</>
}

type PageTab = Extract<Tab, { kind: 'web' | 'mail' }>
type PopoutableTab = Extract<Tab, { kind: 'web' | 'mail' | 'file' }>
const isPageTab = (tab: Tab | undefined): tab is PageTab => tab?.kind === 'web' || tab?.kind === 'mail'
const isPopoutableTab = (tab: Tab | undefined): tab is PopoutableTab => isPageTab(tab) || tab?.kind === 'file'

/** The canvas, or with `popout` the whole of a popped-out window of its own (revisions 51 & 99): the same strip with
 *  browser and file tabs, a plain new-tab button, a button that hands the tab in view back to the canvas, and the window's own buttons. */
export function Viewport({ graph, popout = false }: { graph: React.ReactNode | ((active: boolean) => React.ReactNode); popout?: boolean }) {
  const { tabs: allTabs, active, dirty, fresh, out } = useTabs()
  // A popout window shows browser and file tabs only (its store still starts with the graph entry, which is never drawn there).
  const tabs = useMemo(() => (popout ? allTabs.filter(isPopoutableTab) : allTabs), [allTabs, popout])
  // What the strip shows: a tab in a window of its own is there, not here (`TabFloat.tsx`).
  const stripTabs = useMemo(() => tabs.filter(t => !out[t.id]), [tabs, out])
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; id: string } | null>(null)
  useEffect(() => { if (tabMenu) document.querySelector<HTMLElement>('[data-tab-menu] [role=menuitem]')?.focus() }, [tabMenu]) // Escape and the arrows work at once, whatever row is first
  const loadouts = useLoadouts(s => s.loadouts)
  const saveLoadout = useLoadouts(s => s.save)
  const removeLoadout = useLoadouts(s => s.remove)
  const dynamicPlugins = usePluginTabs(s => s.dynamicTabs)
  const pluginStatus = usePluginTabs(s => s.status)
  const pluginsLoaded = usePluginTabs(s => s.loaded)
  const [asking, setAsking] = useState<string | null>(null)

  // Discover installed plugin tab manifests + mount status on boot, when gateway becomes ready, and whenever plugins change.
  useEffect(() => {
    if (popout) return
    void usePluginTabs.getState().refresh()
    const onChanged = () => void usePluginTabs.getState().refresh(true)
    const offGw = window.gw?.onEvent?.(ev => {
      if (ev.type === 'gateway.ready') void usePluginTabs.getState().refresh(true)
    }) ?? (() => {})
    window.addEventListener(PLUGINS_CHANGED, onChanged)
    return () => {
      window.removeEventListener(PLUGINS_CHANGED, onChanged)
      offGw()
    }
  }, [popout])

  // Notify the user in the active window (main OR popout) whenever a clip lands in Notes-Vault, and trigger a non-diff Globe refresh.
  useEffect(() => {
    if (!window.vaultClip?.onClipped) return
    return window.vaultClip.onClipped(res => {
      if (!res?.ok) {
        toast(`Could not clip to Notes-Vault: ${res?.error || 'unknown error'}`)
        return
      }
      if (!popout) window.dispatchEvent(new CustomEvent('hw:graph-refresh'))
      toast(`${res.appended ? 'Appended to' : 'Added to'} Notes-Vault · ${res.folder}/${res.title}`)
    })
  }, [popout])

  const visiblePluginTabs = useMemo(() => {
    const builtins = PLUGIN_TABS.filter(p => !p.hideWhenUninstalled || (pluginsLoaded && pluginStatus[p.backendId] === true))
    return [...builtins, ...dynamicPlugins]
  }, [dynamicPlugins, pluginStatus, pluginsLoaded])
  const [savingLoadout, setSavingLoadout] = useState(false)
  const [loadoutName, setLoadoutName] = useState('')
  const [loadoutWindows, setLoadoutWindows] = useState<PopoutWindowSpec[]>([])
  const [capturingWindows, setCapturingWindows] = useState(false)
  const [restoringLoadout, setRestoringLoadout] = useState<string | null>(null)
  const [overflowed, setOverflowed] = useState(false)
  // Tab drag: the dragged tab's id lives in a ref (it is read on every dragover and must not wait for a render); only the insertion mark is state.
  const dragId = useRef<string | null>(null)
  const pressedButton = useRef(false)
  const [mark, setMark] = useState<{ id: string; after: boolean } | null>(null)
  const two = useTwoClick()
  const plus = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const saveableItems = useMemo(() => captureLoadoutItems(tabs), [tabs])
  const activeTabObj = tabs.find(t => t.id === active)
  const activeTitle = activeTabObj ? tabTitle(activeTabObj) : ''
  const order = tabs.map(t => t.id).join(' ')

  // Detect tab strip overflow so narrow widths stay readable via horizontal scroll + tab switcher dropdown.
  useEffect(() => {
    const el = strip.current
    if (!el) return
    const check = () => setOverflowed(el.scrollWidth > el.clientWidth + 4)
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [tabs.length, activeTitle])

  // Always keep the active tab's full width — especially its right-edge Close (`×`) button — inside the visible strip
  // whenever tabs open, the overflow chevron mounts, the window resizes, or the active tab's title finishes loading.
  useEffect(() => {
    const el = strip.current
    if (!el) return
    const reveal = () => {
      const current = el.querySelector<HTMLElement>('[aria-selected="true"]')
      if (!current) return
      const left = current.offsetLeft
      const right = left + current.offsetWidth
      if (right > el.scrollLeft + el.clientWidth) {
        el.scrollLeft = right - el.clientWidth
      } else if (left < el.scrollLeft) {
        el.scrollLeft = left
      }
    }
    const raf = requestAnimationFrame(reveal)
    const ro = new ResizeObserver(reveal)
    ro.observe(el)
    const current = el.querySelector<HTMLElement>('[aria-selected="true"]')
    if (current) ro.observe(current)
    return () => { cancelAnimationFrame(raf); ro.disconnect() }
  }, [active, tabs.length, order, overflowed, activeTitle])

  // Unsaved file tabs and a terminal that is running something ask first; a page asks when it holds unsaved text; everything else closes at once.
  const requestClose = (id: string) => {
    const tab = useTabs.getState().tabs.find(t => t.id === id)
    if (tab && (tab.kind === 'web' || tab.kind === 'mail') && window.shell.pageUnsaved) {
      let contentsId: number | null = null
      try { contentsId = webviewFor(id)?.getWebContentsId() ?? null } catch { /* page not attached yet */ }
      if (contentsId !== null) {
        void window.shell.pageUnsaved(contentsId).then(unsaved => {
          if (!useTabs.getState().tabs.some(t => t.id === id)) return
          if (!unsaved) { close(id); return }
          if (useTabs.getState().out[id]) { tabFloat(id)?.dock(); bringUp() }
          activate(id); setAsking(id)
        }, () => { if (useTabs.getState().tabs.some(t => t.id === id)) close(id) })
        return
      }
    }
    if (!useTabs.getState().dirty[id] && !terminalFor(id)?.busy()) return close(id)
    if (useTabs.getState().out[id]) { tabFloat(id)?.dock(); bringUp() } // the question stands here
    activate(id); setAsking(id)
  }

  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set([active]))
  const lastActiveAt = useRef<Record<string, number>>({ [active]: Date.now() })
  const prevActive = useRef(active)
  useEffect(() => {
    const now = Date.now()
    if (prevActive.current !== active) {
      lastActiveAt.current[prevActive.current] = now
      prevActive.current = active
    }
    lastActiveAt.current[active] = now
    setSeen(s => withActive(s, active))
  }, [active])
  // A tab is loaded once it has been shown, or when Hermes opened it behind the tab in view and needs its page.
  const warm = useTabs(st => st.warm)
  const owner = useTabs(st => st.owner)
  const activeAgentTabs = useSyncExternalStore(subscribeAgentUse, getAgentUseSnapshot)
  const recordingTabId = useWorkflowRecord(st => st.tabId)
  const mounted = (id: string) => seen.has(id) || id === active || Boolean(warm[id]) || Boolean(out[id])
  const inView = (id: string) => id === active || Boolean(out[id])
  // Record when background tabs are warmed by Hermes so they also become eligible for idle sleep once unused.
  const prevWarm = useRef<Record<string, boolean>>({})
  useEffect(() => {
    const now = Date.now()
    for (const [id, on] of Object.entries(warm)) {
      if (on && !prevWarm.current[id]) lastActiveAt.current[id] = now
    }
    prevWarm.current = warm
  }, [warm])
  const sleepTabs = useCallback((ids: readonly string[]) => {
    if (!ids.length) return
    setSeen(s => withoutIds(s, ids))
    useTabs.getState().coolDown(ids)
  }, [])
  const isAudible = (id: string) => {
    try { return Boolean(webviewFor(id)?.isCurrentlyAudible?.()) } catch { return false }
  }
  const isPinnedTab = (id: string) => {
    const t = sleepStateRef.current.tabs.find(tab => tab.id === id)
    return Boolean(t && isTabKeptAwake(t))
  }
  useEffect(() => {
    if (popout) return
    const onSleepInactive = () => {
      const cur = sleepStateRef.current
      const guard = { active: cur.active, recordingTabId: cur.recordingTabId, isAudible, isPinned: isPinnedTab, isPiloted: isTabPiloted, isHeld: isTabSleepHeld }
      const fileGuard = { active: cur.active, isDirty: (id: string) => Boolean(useTabs.getState().dirty[id]), isPlaying: isMediaPlaying, isPiloted: isTabPiloted, isHeld: isTabSleepHeld }
      const ids = cur.tabs.filter(t => (cur.seen.has(t.id) || Boolean(cur.warm[t.id])) && (canSleepTab(t, guard) || canSleepFileTab(t, fileGuard))).map(t => t.id)
      if (ids.length) sleepTabs(ids)
      window.dispatchEvent(new CustomEvent('hw:sleep-inactive-done', { detail: { count: ids.length } }))
    }
    window.addEventListener('hw:sleep-inactive-tabs', onSleepInactive)
    return () => window.removeEventListener('hw:sleep-inactive-tabs', onSleepInactive)
  }, [popout, sleepTabs])
  // Unmount idle background web/mail & clean file tabs after 12 min and cap simultaneously mounted pages (MAX_HOT_PAGE_TABS)
  // and file viewers (MAX_HOT_FILE_TABS) so visited SPAs, PDFs, videos, and large decks never bloat RAM across a workday.
  const sleepStateRef = useRef({ tabs, seen, active, recordingTabId, warm })
  sleepStateRef.current = { tabs, seen, active, recordingTabId, warm }
  const backgroundMountedSleepable = tabs.filter(t => (isPageTab(t) || t.kind === 'file') && t.id !== active && mounted(t.id)).length
  const WARM_GRACE_MS = 60_000
  useEffect(() => {
    const cur = sleepStateRef.current
    const now = Date.now()
    const isMountedNow = (id: string) => cur.seen.has(id) || id === cur.active || Boolean(cur.warm[id])
    // Protect tabs freshly warmed by bridge read-only commands (`canvas read/look/snap/wait/shot`) or quiet background opens so they are never self-evicted before loading.
    const isHeldOrFreshWarm = (id: string) => isTabSleepHeld(id) || (Boolean(cur.warm[id]) && now - (lastActiveAt.current[id] ?? now) < WARM_GRACE_MS)
    const overflow = overflowTabsToSleep(cur.tabs, isMountedNow, lastActiveAt.current, MAX_HOT_PAGE_TABS, {
      active: cur.active,
      recordingTabId: cur.recordingTabId,
      isAudible,
      isPiloted: isTabPiloted,
      isHeld: isHeldOrFreshWarm,
      isPinned: isPinnedTab
    })
    const fileOverflow = overflowFileTabsToSleep(cur.tabs, isMountedNow, lastActiveAt.current, MAX_HOT_FILE_TABS, {
      active: cur.active,
      isDirty: (id: string) => Boolean(useTabs.getState().dirty[id]),
      isPlaying: isMediaPlaying,
      isPiloted: isTabPiloted,
      isHeld: isHeldOrFreshWarm
    })
    const toSleep = [...overflow, ...fileOverflow]
    if (toSleep.length) sleepTabs(toSleep)
  }, [active, seen, warm, tabs, recordingTabId, sleepTabs])
  useEffect(() => {
    if (backgroundMountedSleepable === 0) return
    const timer = setInterval(() => {
      const cur = sleepStateRef.current
      const now = Date.now()
      const isMountedNow = (id: string) => cur.seen.has(id) || id === cur.active || Boolean(cur.warm[id])
      const stale = idleTabsToSleep(cur.tabs, isMountedNow, lastActiveAt.current, now, IDLE_SLEEP_MS, {
        active: cur.active,
        recordingTabId: cur.recordingTabId,
        isAudible,
        isPiloted: isTabPiloted,
        isHeld: isTabSleepHeld,
        isPinned: isPinnedTab
      })
      const staleFiles = idleFileTabsToSleep(cur.tabs, isMountedNow, lastActiveAt.current, now, IDLE_SLEEP_MS, {
        active: cur.active,
        isDirty: (id: string) => Boolean(useTabs.getState().dirty[id]),
        isPlaying: isMediaPlaying,
        isPiloted: isTabPiloted,
        isHeld: isTabSleepHeld
      })
      const allStale = [...stale, ...staleFiles]
      if (allStale.length) sleepTabs(allStale)
    }, 60_000)
    return () => clearInterval(timer)
  }, [backgroundMountedSleepable, sleepTabs])

  // A browser window with no tab left closes, as a browser does; one whose tab in view went shows the nearest that is left.
  useEffect(() => {
    if (!popout) return
    if (tabs.length === 0) { void window.shell.close(); return }
    if (!tabs.some(t => t.id === active)) activate(tabs[0].id) // only closing the first tab leaves none in view (the store falls back to its graph entry): its neighbour is the new first
  }, [popout, tabs, active])

  // A tab as it crosses to another window of the app: where it is, how it looks in the strip, its id and session owner, so Hermes's number and rights hold.
  const travelling = (tab: PopoutableTab): PopoutTab => {
    const owner = useTabs.getState().owner[tab.id]
    if (tab.kind === 'file') return { kind: 'file', path: tab.path, title: tabTitle(tab), id: tab.id, ...(owner ? { owner } : {}) }
    const profile = tabProfile(tab)
    return tab.kind === 'web'
      ? { kind: 'web', url: tab.url || 'about:blank', title: tab.title, favicon: tab.favicon, id: tab.id, ...(owner ? { owner } : {}), ...(profile === 'personal' ? { profile } : {}) }
      : { kind: 'mail', account: tab.account, url: tab.url, title: tab.title, favicon: tab.favicon, id: tab.id, ...(owner ? { owner } : {}), ...(profile === 'personal' ? { profile } : {}) }
  }
  // A browser or file tab leaves for a window of its own. Unsaved file edits must be saved before crossing windows so nothing is lost.
  const moveToWindow = async (tab: Tab | undefined, at?: { x: number; y: number }) => {
    if (!isPopoutableTab(tab)) return
    if (tab.kind === 'file' && useTabs.getState().dirty[tab.id]) {
      toast('Save your edits first before moving this file to a new window.')
      return
    }
    holdMovedTab(tab.id)
    const ok = await window.shell.popout.open(travelling(tab), at).catch(() => false)
    if (ok) { close(tab.id); notClosed(tab.id) }
    else toast('This tab was not moved to a window of its own. At most eight popout windows can be open.')
  }
  // From a popout window, back into the Workstation's canvas.
  const moveToCanvas = async (tab: Tab | undefined) => {
    if (!isPopoutableTab(tab)) return
    if (tab.kind === 'file' && useTabs.getState().dirty[tab.id]) {
      toast('Save your edits first before moving this file back into the canvas.')
      return
    }
    const ok = await window.shell.popout.dock(travelling(tab)).catch(() => false)
    if (ok) { close(tab.id); notClosed(tab.id) }
    else toast('This tab was not moved: the Workstation window did not take it.')
  }
  // Completes a dragged browser or file tab that was not dropped onto a tab strip: merges into another open window under the cursor,
  // repositions a single-tab popout window on empty desktop, or pops out into a new window.
  const finishTabDrag = async (tab: PopoutableTab, outside: boolean, above = false) => {
    if (tab.kind === 'file' && useTabs.getState().dirty[tab.id]) {
      if (outside) toast('Save your edits first before moving this file to another window.')
      return
    }
    const dropAt = window.shell.popout.dropAt
    if (!dropAt) {
      if (outside) void moveToWindow(tab)
      return
    }
    const pageCount = useTabs.getState().tabs.filter(t => t.kind !== 'graph').length
    const res = await dropAt(travelling(tab), { outside, above, singleTabPopout: Boolean(popout && pageCount === 1) }).catch(() => ({ outcome: 'ignored' as const }))
    if (res.outcome === 'merged' || res.outcome === 'opened') {
      holdMovedTab(tab.id)
      close(tab.id); notClosed(tab.id)
    } else if (res.outcome === 'claimed') {
      if (useTabs.getState().tabs.some(t => t.id === tab.id)) {
        holdMovedTab(tab.id)
        close(tab.id); notClosed(tab.id)
      }
    } else if (res.outcome === 'full') {
      toast('This tab was not moved to a window of its own. At most eight popout windows can be open.')
    }
  }
  // When another window's tab strip claims our dragged tab on drop, close our copy (closing a 1-tab popout window automatically).
  useEffect(() => window.shell.popout.onTabTransferred?.(({ tabId }) => {
    dragId.current = null
    setMark(null)
    holdPages(false) // the tab goes before its `dragend` comes
    holdMovedTab(tabId)
    close(tabId); notClosed(tabId)
  }) ?? (() => {}), [])

  // Same actions for the window's keydown and for keys the main process forwards from a focused web page.
  const shortcut = (key: string) => {
    if (key === 't') plus.current?.querySelector('button')?.click() // the menu owns its open state; Ctrl+T presses its button
    if (key === 'w' && useTabs.getState().active !== 'graph') requestClose(useTabs.getState().active)
  }
  // Chromium's Ctrl+Shift+PageUp / PageDown: the tab in view one place left / right (the graph stays first, `move` clamps).
  const moveActive = (by: -1 | 1) => { const { tabs: all, active: id, move } = useTabs.getState(); move(id, all.findIndex(t => t.id === id) + by) }
  // In a popout browser window (no session strip), Ctrl+Tab / Ctrl+Shift+Tab cycles the browser tabs like Edge/Chrome.
  const stepPopoutTab = (by: -1 | 1) => {
    if (!popout) return
    const list = useTabs.getState().tabs.filter(t => t.kind !== 'graph')
    if (list.length < 2) return
    const idx = list.findIndex(t => t.id === useTabs.getState().active)
    const next = list[((idx < 0 ? 0 : idx) + by + list.length) % list.length]
    if (next) activate(next.id)
  }
  const shortcutRef = useRef(shortcut)
  shortcutRef.current = shortcut
  const moveActiveRef = useRef(moveActive)
  moveActiveRef.current = moveActive
  const stepPopoutRef = useRef(stepPopoutTab)
  stepPopoutRef.current = stepPopoutTab

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.altKey && e.key === 'Tab' && popout) { e.preventDefault(); stepPopoutRef.current(e.shiftKey ? -1 : 1); return }
      if (e.ctrlKey && e.shiftKey && !e.altKey && (e.key === 'PageUp' || e.key === 'PageDown')) { e.preventDefault(); if (!inExplorer(e)) moveActiveRef.current(e.key === 'PageUp' ? -1 : 1); return }
      if (!e.ctrlKey || e.shiftKey || e.altKey) return
      const key = e.key.toLowerCase()
      if (key === 't' || key === 'w') { e.preventDefault(); if (!inExplorer(e)) shortcutRef.current(key) }
    }
    window.addEventListener('keydown', onKey)
    const off = window.viewportKeys.onShortcut(key => { if ((key === 't' || key === 'w') && forCanvas()) shortcutRef.current(key) }) // 'tab' is the conversation strip's in Workstation
    const offMove = window.viewportKeys.onShortcut(key => { if ((key === 'shift+pageup' || key === 'shift+pagedown') && forCanvas()) moveActiveRef.current(key === 'shift+pageup' ? -1 : 1) })
    const offCycle = popout ? window.viewportKeys.onShortcut(key => { if (key === 'tab' || key === 'shift+tab') stepPopoutRef.current(key === 'shift+tab' ? -1 : 1) }) : () => {}
    return () => { window.removeEventListener('keydown', onKey); off(); offMove(); offCycle() }
  }, [popout])

  const pickFiles = () => { window.files.pick().then(paths => paths.forEach(path => openFile(path))).catch(() => {}) }

  // One row of the new-tab menu: icon, name, and for a mailbox its address at the right in the quiet colour.
  const ICON = { size: 14, strokeWidth: 1.5, className: 'shrink-0 text-tx3' } as const
  const entry = (close: () => void, icon: React.ReactNode, label: string, open: () => void, detail?: string, first = false) => (
    <button type="button" role="menuitem" className="menu-item" autoFocus={first} onClick={() => { close(); open() }}>
      {icon}<span className="flex-1 whitespace-nowrap">{label}</span>{detail ? <span className="min-w-0 truncate text-xs text-tx3">{detail}</span> : null}
    </button>
  )

  const saveAndClose = async (id: string) => {
    setAsking(null)
    if (await savers.get(id)?.()) close(id)
  }

  const toast = (detail: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail }))

  const launchLoadout = (loadout: TabLoadout) => {
    const { opened, existing } = applyLoadout(loadout.items, loadout.activeIndex)
    if (!loadout.windows?.length) {
      if (opened === 0 && existing > 0) toast(`Restored ${loadout.name} tab layout`)
      else if (existing > 0) toast(`Opened ${loadout.name} (${opened} opened, ${existing} repositioned)`)
      else toast(`Opened ${loadout.name} (${opened} ${opened === 1 ? 'tab' : 'tabs'})`)
      return
    }
    setRestoringLoadout(loadout.name)
    void restoreLoadoutWindows(loadout.windows).then(({ windowsOpened, windowsExisting }) => {
      const parts: string[] = []
      if (opened > 0) parts.push(`${opened} ${opened === 1 ? 'tab' : 'tabs'}`)
      if (windowsOpened > 0) parts.push(`${windowsOpened} browser ${windowsOpened === 1 ? 'window' : 'windows'}`)
      if (parts.length > 0) toast(`Opened ${loadout.name} (${parts.join(' · ')})`)
      else if (existing > 0 || windowsExisting > 0) toast(`Restored ${loadout.name} layout`)
    }).finally(() => setRestoringLoadout(null))
  }

  const openSaveLoadoutDialog = () => {
    setLoadoutName('')
    setLoadoutWindows([])
    setSavingLoadout(true)
    if (!popout && window.shell?.popout?.layoutSnapshot) {
      setCapturingWindows(true)
      void window.shell.popout.layoutSnapshot()
        .then(list => setLoadoutWindows(Array.isArray(list) ? list : []))
        .catch(() => setLoadoutWindows([]))
        .finally(() => setCapturingWindows(false))
    }
  }

  const commitLoadout = async () => {
    let windows = loadoutWindows
    if (!popout && window.shell?.popout?.layoutSnapshot) {
      setCapturingWindows(true)
      try { windows = await window.shell.popout.layoutSnapshot() } catch { /* keep previewed snapshot */ }
      finally { setCapturingWindows(false) }
    }
    const saved = saveLoadout(loadoutName, tabs, undefined, { activeId: active, windows })
    if (!saved) return
    setSavingLoadout(false)
    setLoadoutName('')
    setLoadoutWindows([])
    const winNote = saved.windows?.length ? ` + ${saved.windows.length} browser ${saved.windows.length === 1 ? 'window' : 'windows'}` : ''
    toast(`Saved loadout "${saved.name}" (${saved.items.length} ${saved.items.length === 1 ? 'tab' : 'tabs'}${winNote})`)
  }

  const existingNameMatch = loadouts.some(l => l.name.toLowerCase() === loadoutName.trim().toLowerCase())
  const confirmOverwriteLoadout = () => {
    if (existingNameMatch && !two.confirm(`overwrite-loadout:${loadoutName.trim().toLowerCase()}`)) return
    void commitLoadout()
  }

  const onTailDragOver = (e: React.DragEvent) => {
    if (!popout && !dragId.current && !e.dataTransfer.types.includes(TAB_DRAG) && e.dataTransfer.types.includes('Files')) {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
      return
    }
    if (dragId.current || !e.dataTransfer.types.includes(TAB_DRAG)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    const last = stripTabs[stripTabs.length - 1]
    if (last) setMark(m => (m?.id === last.id && m.after ? m : { id: last.id, after: true }))
  }
  const onTailDrop = (e: React.DragEvent) => {
    if (!popout && !dragId.current && !e.dataTransfer.types.includes(TAB_DRAG) && e.dataTransfer.files?.length) {
      e.preventDefault()
      for (const file of Array.from(e.dataTransfer.files)) {
        const path = window.shell?.pathForFile?.(file)
        if (path) openFile(path)
      }
      return
    }
    if (dragId.current || !e.dataTransfer.types.includes(TAB_DRAG)) return
    e.preventDefault()
    setMark(null)
    const transferredId = e.dataTransfer.getData(TAB_DRAG)
    void window.shell.popout.claimDrop?.(transferredId).then(res => {
      if (res?.ok && res.tab) useTabs.getState().receiveTab(res.tab, res.insertIndex)
    }).catch(() => {})
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <div className="drag-region relative z-10 flex h-9 shrink-0 items-center bg-sb" role="tablist" aria-label="Canvas tabs">
        {/* Strip sizes to its tabs (shrinking when they overflow) so the new-tab button sits right beside the last tab and the remaining space drags the window. */}
        <div ref={strip} className="flex h-full min-w-0 shrink items-center gap-[5px] overflow-x-auto px-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          onWheel={e => { if (e.deltaY && strip.current) strip.current.scrollLeft += e.deltaY }}
          onDragOver={onTailDragOver}
          onDrop={onTailDrop}
          onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setMark(null) }}>
          {stripTabs.map(tab => {
            const title = tabTitle(tab)
            const compactMeta = compactTabMeta(tab)
            const compact = compactMeta?.label ?? null
            const shownLabel = compact ?? title
            const sleeping = isPageTab(tab) && !mounted(tab.id)
            const keptAwake = isPageTab(tab) && isTabKeptAwake(tab)
            const isActive = tab.id === active
            const tipBase = compact && title.toLowerCase() !== compact.toLowerCase() ? `${compact} (${title})` : title
            const tipText = sleeping
              ? `${tipBase} (sleeping to save memory. Click to wake)`
              : isActive && tab.kind !== 'graph'
                ? `${tipBase}${keptAwake ? ' (kept awake)' : ''}. Drag a tab to move it, or press Ctrl+Shift+PageUp or PageDown`
                : keptAwake
                  ? `${tipBase} (kept awake)`
                  : tipBase
            return (
              <div
                key={tab.id}
                role="tab"
                tabIndex={isActive ? 0 : -1}
                aria-selected={isActive}
                className={`canvas-tab group/tab no-drag ${compact ? 'shrink-0 gap-1.5' : tab.kind === 'graph' ? 'shrink-0 gap-2 !px-2.5' : 'min-w-[96px] max-w-[188px] flex-1 basis-[156px] gap-1.5 normal-case'} ${mark?.id === tab.id ? (mark.after ? '!rounded-none shadow-[inset_-2px_0_0_var(--ac)]' : '!rounded-none shadow-[inset_2px_0_0_var(--ac)]') : ''}`}
                data-kind={tab.kind}
                data-tab-id={tab.id}
                data-compact-tab={compact ?? undefined}
                data-sleeping={sleeping ? 'true' : undefined}
                draggable={tab.kind !== 'graph'}
                onDragStart={e => {
                  if (pressedButton.current) { e.preventDefault(); return } // the Close button is a click, never a drag
                  dragId.current = tab.id
                  holdPages(true) // a page under the pointer must not take the drop
                  e.dataTransfer.setData(TAB_DRAG, tab.id)
                  e.dataTransfer.effectAllowed = 'move'
                  if (isPopoutableTab(tab) && !(tab.kind === 'file' && useTabs.getState().dirty[tab.id])) void window.shell.popout.dragStart?.(travelling(tab)).catch(() => {})
                }}
                onDragOver={e => {
                  if (dragId.current === tab.id || !e.dataTransfer.types.includes(TAB_DRAG)) return // files and other drops are handled elsewhere
                  e.preventDefault()
                  e.stopPropagation()
                  e.dataTransfer.dropEffect = 'move'
                  const box = e.currentTarget.getBoundingClientRect()
                  const after = tab.kind === 'graph' || e.clientX > box.left + box.width / 2 // nothing goes before the graph
                  setMark(m => (m?.id === tab.id && m.after === after ? m : { id: tab.id, after }))
                }}
                onDrop={e => {
                  // Places are counted in the store's own list: a browser window draws only its page tabs, but its store still starts with the graph entry.
                  const all = useTabs.getState().tabs
                  const from = all.findIndex(t => t.id === dragId.current)
                  const over = all.findIndex(t => t.id === tab.id)
                  if (over < 0 || !e.dataTransfer.types.includes(TAB_DRAG)) return
                  e.preventDefault()
                  e.stopPropagation()
                  const box = e.currentTarget.getBoundingClientRect()
                  const after = tab.kind === 'graph' || e.clientX > box.left + box.width / 2
                  if (dragId.current) {
                    if (from >= 1) useTabs.getState().move(all[from].id, dropIndex(from, over, after))
                    dragId.current = null
                    setMark(null)
                    void window.shell.popout.dragCancel?.().catch(() => {})
                    return
                  }
                  // Cross-window drop: claim the tab from the source window and insert it at this exact slot.
                  const insertAt = Math.max(1, over + (after ? 1 : 0))
                  const transferredId = e.dataTransfer.getData(TAB_DRAG)
                  setMark(null)
                  void window.shell.popout.claimDrop?.(transferredId, insertAt).then(res => {
                    if (res?.ok && res.tab) useTabs.getState().receiveTab(res.tab, res.insertIndex ?? insertAt)
                  }).catch(() => {})
                }}
                // Let go off the strip, over the canvas or outside the window, a tab goes into a window of its own there. A page or file merges into another open window under the pointer.
                onDragEnd={e => {
                  dragId.current = null
                  setMark(null)
                  holdPages(false)
                  const outside = e.clientX < 0 || e.clientY < 0 || e.clientX > window.innerWidth || e.clientY > window.innerHeight
                  // Well clear of the strip, so a sloppy reorder stays one. A popout's only tab is that window already.
                  const row = e.currentTarget.closest('[role=tablist]')?.getBoundingClientRect(), clear = 44
                  const off = !outside && Boolean(row && (e.clientY > row.bottom + clear || e.clientX > row.right + clear || e.clientX < row.left - clear)) && !(popout && stripTabs.length === 1)
                  // Only call dropAt when no HTML5 tab strip accepted the drop (dropEffect === 'none'); when dropEffect === 'move',
                  // the target window's onDrop claims activeDrag directly so we must not race-cancel it here.
                  if (isPopoutableTab(tab) && e.dataTransfer.dropEffect === 'none') {
                    void finishTabDrag(tab, outside || off, off)
                  } else if (!popout && canFloatTab(tab) && e.dataTransfer.dropEffect === 'none' && (outside || off)) tabFloat(tab.id)?.dropped(e)
                }}
                onContextMenu={e => { e.preventDefault(); setTabMenu({ x: e.clientX, y: e.clientY, id: tab.id }) }}
                onClick={() => activate(tab.id)}
                onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); activate(tab.id) }
                  else if (e.target === e.currentTarget && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                    const siblings = [...(e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])]
                    const at = siblings.indexOf(e.currentTarget)
                    const next = siblings[(at + (e.key === 'ArrowRight' ? 1 : -1) + siblings.length) % siblings.length]
                    if (!next) return
                    e.preventDefault()
                    const id = next.getAttribute('data-tab-id')
                    if (id) activate(id)
                    next.focus()
                  } }}
                onMouseDown={e => { pressedButton.current = Boolean((e.target as HTMLElement).closest('button')); if (e.button === 1) e.preventDefault() }} // no autoscroll cursor
                onAuxClick={e => { if (e.button === 1 && tab.kind !== 'graph') requestClose(tab.id) }}
              >
                {dirty[tab.id] ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-tx2" title="This file has unsaved changes. Closing the tab asks first." /> : null}
                {/* The same steady green as a session that finished since it was last looked at. */}
                {fresh[tab.id] && !isActive ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-ps" title="New from Hermes. The dot goes when you open this tab." data-fresh /> : null}
                {recordingTabId === tab.id ? <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-rk" title="Recording a browser workflow in this tab" data-recording /> : null}
                {isPageTab(tab) && tabProfile(tab) === 'personal' ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-ps" title={`Personal profile (${BROWSER_PROFILES.personal.accounts})`} data-tab-profile="personal" /> : null}
                <TabIcon tab={tab} prominent={Boolean(compact || tab.kind === 'graph')} darkInvert={Boolean(compactMeta?.darkInvert)} lightInvert={Boolean(compactMeta?.lightInvert)} />
                {tab.kind === 'chat' ? <ChatTabLabel tab={tab} /> : <span className={`${compact ? 'whitespace-nowrap' : 'min-w-0 flex-1 truncate'} ${sleeping ? 'text-tx3' : ''}`} title={tipText}>{shownLabel}</span>}
                {/* Robot badge: shown whenever any agent session is actively using this tab (read or drive, in canvas or popout) and on tabs Hermes opened. */}
                {(() => {
                  const agentActive = Boolean(activeAgentTabs[tab.id])
                  const agentOwned = Boolean(owner[tab.id])
                  if (!agentActive && !agentOwned) return null
                  const botTitle = agentActive
                    ? (agentOwned ? 'Hermes is actively using this tab (opened by Hermes)' : 'Hermes is actively using this tab')
                    : 'Hermes opened this tab'
                  return (
                    <span
                      title={botTitle}
                      data-owner={agentOwned ? '' : undefined}
                      data-agent-active={agentActive ? 'true' : undefined}
                      className={`inline-flex shrink-0 text-[color:var(--g-new)] ${agentActive ? 'canvas-tab-bot-active' : ''}`}
                    >
                      <Bot size={agentActive ? 13 : 11} strokeWidth={agentActive ? 1.75 : 1.5} />
                    </span>
                  )
                })()}
                {tab.kind === 'graph' ? null : (
                  <button
                    className={`no-drag btn-quiet ml-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-sm transition-opacity ${isActive ? 'opacity-75 hover:opacity-100' : 'opacity-0 focus-visible:opacity-100 group-hover/tab:opacity-100'}`}
                    aria-label={`Close ${title}`}
                    title={`Close this tab${dirty[tab.id] ? '. It has unsaved changes, so you are asked first.' : ''}${isActive ? ' (Ctrl+W)' : ''}`}
                    onClick={e => { e.stopPropagation(); requestClose(tab.id) }}
                  >
                    <X size={12} strokeWidth={1.6} />
                  </button>
                )}
              </div>
            )
          })}
        </div>
        {overflowed ? (
          <div className="shrink-0 pl-0.5">
            <Menu bare icon={<ChevronDown size={14} strokeWidth={1.5} />} title="All open tabs" tip="Switch to or close any open tab from a list" align="right" width={296}>
              {closeMenu => (
                <div className="max-h-80 overflow-y-auto py-0.5">
                  {tabs.map(tab => {
                    const title = tabTitle(tab)
                    return (
                      <div key={tab.id} className="group flex items-center gap-0.5 pr-1">
                        <button type="button" role="menuitem" className="menu-item min-w-0 flex-1" aria-current={tab.id === active}
                          onClick={() => { closeMenu(); activate(tab.id) }}>
                          <TabIcon tab={tab} />
                          <span className={`min-w-0 flex-1 truncate ${tab.id === active ? 'text-ac' : ''}`}>{title}</span>
                          {activeAgentTabs[tab.id] || owner[tab.id] ? (
                            <span
                              title={activeAgentTabs[tab.id] ? 'Hermes is actively using this tab' : 'Hermes opened this tab'}
                              data-agent-active={activeAgentTabs[tab.id] ? 'true' : undefined}
                              className={`inline-flex shrink-0 text-[color:var(--g-new)] ${activeAgentTabs[tab.id] ? 'canvas-tab-bot-active' : ''}`}
                            >
                              <Bot size={12} strokeWidth={activeAgentTabs[tab.id] ? 1.75 : 1.5} />
                            </span>
                          ) : null}
                        </button>
                        {tab.kind === 'graph' ? null : (
                          <button
                            type="button"
                            className="icon-btn !h-6 !w-6 shrink-0 text-tx3 hover:text-tx"
                            aria-label={`Close ${title} from tab list`}
                            title={`Close ${title}`}
                            onClick={() => requestClose(tab.id)}
                          >
                            <X size={12} strokeWidth={1.5} />
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </Menu>
          </div>
        ) : null}
        {popout ? (
          <>
            <span className="h-3.5 w-px shrink-0 bg-ln-soft" aria-hidden="true" />
            <div ref={plus} className="no-drag shrink-0 px-1.5">
              <button type="button" className="icon-btn !h-7 !w-7 rounded-[6px]" aria-label="New tab" title="Open a new browser tab in this window (Ctrl+T)" onClick={() => openWeb('about:blank')}><Plus size={15} strokeWidth={1.6} /></button>
            </div>
            {/* Always a piece of bare strip to move the window by, however many tabs there are. */}
            <div className="min-w-8 flex-1 self-stretch" onDragOver={onTailDragOver} onDragLeave={() => setMark(null)} onDrop={onTailDrop} />
            <button type="button" className="no-drag icon-btn !h-6 !w-6 shrink-0" aria-label="Move tab back into the canvas" title="Move the tab in view back into the Workstation's canvas. Its page loads again there." onClick={() => void moveToCanvas(tabs.find(t => t.id === active))}>
              <SquareArrowOutDownLeft size={14} strokeWidth={1.5} />
            </button>
            <span className="mx-1.5 h-4 w-px shrink-0 bg-ln" aria-hidden="true" />
            <div className="shrink-0"><WindowButtons popout /></div>
          </>
        ) : (
        <>
        <span className="h-3.5 w-px shrink-0 bg-ln-soft" aria-hidden="true" />
        <div ref={plus} className="no-drag shrink-0 px-1.5">
          {/* Through ui/Menu: its panel is fixed to the window, so it is as wide as its longest row and never cut by the column. */}
          <Menu bare trigger="icon-btn !h-7 !w-7 rounded-[6px]" icon={<Plus size={15} strokeWidth={1.6} />} title="New tab (Ctrl+T)" tip="Open a new tab, a saved tab loadout, a terminal, mail or a tool (Ctrl+T)" align="left" width={320}>
            {close => (
              <div className="max-h-[min(76vh,580px)] overflow-y-auto">
                {entry(close, <Building2 {...ICON} />, 'Browser tab (Work)', () => openWeb('about:blank', 'work'), 'Isolated work session', true)}
                {entry(close, <User {...ICON} />, 'Browser tab (Personal)', () => openWeb('about:blank', 'personal'), 'Isolated personal session')}
                {entry(close, <AppWindow {...ICON} />, 'Browser window', () => { void window.shell.popout.open(null).then(ok => { if (!ok) toast('No new browser window was opened. At most eight can be open.') }).catch(() => {}) }, 'its own window')}
                {entry(close, <SquareTerminal {...ICON} />, 'PowerShell terminal', openTerminal)}
                <div className="divider my-1" />
                {entry(close, <FolderOpen {...ICON} />, 'File explorer', () => void openExplorer(), 'Ctrl+Shift+E')}
                {entry(close, <Layers {...ICON} />, 'Artifacts', openArtifacts, 'files, images, links')}
                {entry(close, <FolderTree {...ICON} />, 'Project', openProject, 'files, changes')}
                {entry(close, <KanbanSquare {...ICON} />, 'Kanban', openKanban, 'tasks, agents, boards')}
                {entry(close, <FlaskConical {...ICON} />, 'Model Lab', openModelLab, 'compare, telemetry')}
                {entry(close, <Puzzle {...ICON} />, 'Capabilities', () => openCapabilities(), 'skills, plugins, MCP')}
                {visiblePluginTabs.map(p => {
                  const Icon = p.icon
                  return <div key={p.id}>{entry(close, <Icon {...ICON} />, p.title, () => openPlugin(p.id))}</div>
                })}
                <div className="divider my-1" />
                {entry(close, <Mail {...ICON} />, MAIL.outlook.label, () => openMail('outlook'), MAIL.outlook.address)}
                {entry(close, <Mail {...ICON} />, MAIL['gmail-work'].label, () => openMail('gmail-work'), MAIL['gmail-work'].address)}
                {entry(close, <Mail {...ICON} />, MAIL.gmail.label, () => openMail('gmail'), MAIL.gmail.address)}
                <div className="divider my-1" />
                <div className="px-2.5 pb-0.5 pt-1 text-xs text-tx3">Tab loadouts</div>
                {loadouts.map(loadout => {
                  const armKey = `loadout:${loadout.id}`
                  const armed = two.armed === armKey
                  const armedUpdate = two.armed === `loadout-update:${loadout.id}`
                  const countText = `${loadout.items.length} ${loadout.items.length === 1 ? 'tab' : 'tabs'}`
                  return (
                    <div key={loadout.id} className="group flex items-center gap-0.5 pr-1" data-loadout-row={loadout.id}>
                      <button
                        type="button"
                        role="menuitem"
                        className="menu-item min-w-0 flex-1"
                        title={`Open all ${countText} in ${loadout.name}. Tabs already open are kept`}
                        onClick={() => { close(); launchLoadout(loadout) }}
                      >
                        <LayoutGrid size={14} strokeWidth={1.5} className="shrink-0 text-ac" />
                        <span className="min-w-0 flex-1 truncate">{loadout.name}</span>
                        <span className="num shrink-0 text-xs text-tx3">{countText}</span>
                      </button>
                      <button
                        type="button"
                        className={`icon-btn !h-6 shrink-0 ${armedUpdate ? '!w-auto px-1.5 !text-rk opacity-100' : '!w-6 opacity-0 group-hover:opacity-100 focus:opacity-100'}`}
                        disabled={saveableItems.length === 0}
                        aria-label={armedUpdate ? `Click again to replace ${loadout.name}` : `Update ${loadout.name} from current tabs`}
                        title={saveableItems.length === 0 ? 'Open at least one tab beside Graph to update this loadout' : armedUpdate ? `Click again to replace ${loadout.name} with the open tabs and browser windows` : `Replace ${loadout.name} with the ${saveableItems.length} open canvas tabs and any popped-out browser windows. Takes a second click.`}
                        onClick={() => {
                          if (!two.confirm(`loadout-update:${loadout.id}`)) return
                          const finish = (windows: PopoutWindowSpec[]) => {
                            const updated = saveLoadout(loadout.name, tabs, loadout.id, { activeId: active, windows })
                            if (updated) {
                              const wn = updated.windows?.length ? ` + ${updated.windows.length} ${updated.windows.length === 1 ? 'window' : 'windows'}` : ''
                              toast(`Updated "${updated.name}" (${updated.items.length} ${updated.items.length === 1 ? 'tab' : 'tabs'}${wn})`)
                            }
                          }
                          if (window.shell?.popout?.layoutSnapshot) void window.shell.popout.layoutSnapshot().catch(() => []).then(finish)
                          else finish([])
                        }}
                      >
                        {armedUpdate ? <span className="text-xs">Replace?</span> : <RefreshCw size={12} strokeWidth={1.5} />}
                      </button>
                      <button
                        type="button"
                        className={`icon-btn !h-6 shrink-0 ${armed ? '!w-auto px-1.5 !text-rk opacity-100' : '!w-6 opacity-0 group-hover:opacity-100 focus:opacity-100'}`}
                        aria-label={armed ? `Click again to delete ${loadout.name}` : `Delete ${loadout.name}`}
                        title={armed ? 'Click again to delete this saved tab loadout' : `Delete ${loadout.name}. Takes a second click.`}
                        onClick={() => {
                          if (two.confirm(armKey)) {
                            removeLoadout(loadout.id)
                            toast(`Deleted loadout "${loadout.name}"`)
                          }
                        }}
                      >
                        {armed ? <span className="text-xs">Delete?</span> : <Trash2 size={12} strokeWidth={1.5} />}
                      </button>
                    </div>
                  )
                })}
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  disabled={saveableItems.length === 0}
                  title={saveableItems.length === 0 ? 'Save open canvas tabs and popped-out windows as a one-click loadout. Open at least one tab beside Graph first' : `Save the ${saveableItems.length} open canvas ${saveableItems.length === 1 ? 'tab' : 'tabs'} (and any popped-out browser windows) as a reusable loadout`}
                  onClick={() => { close(); openSaveLoadoutDialog() }}
                >
                  <BookmarkPlus {...ICON} />
                  <span className="flex-1 whitespace-nowrap">Save current tabs as loadout...</span>
                  {saveableItems.length > 0 ? <span className="num shrink-0 text-xs text-tx3">{saveableItems.length} {saveableItems.length === 1 ? 'tab' : 'tabs'}</span> : null}
                </button>
                <div className="divider my-1" />
                {entry(close, <FolderOpen {...ICON} />, 'Open file...', pickFiles)}
              </div>
            )}
          </Menu>
        </div>
        <div className="min-w-8 flex-1 self-stretch" onDragOver={onTailDragOver} onDragLeave={() => setMark(null)} onDrop={onTailDrop} />
        </>
        )}
      </div>
      <div className="divider" />
      {tabMenu ? (() => {
        const tab = tabs.find(t => t.id === tabMenu.id)
        const done = () => setTabMenu(null)
        const manualSleepGuard = { active, recordingTabId, isAudible, isPiloted: isTabPiloted, isHeld: isTabSleepHeld }
        const autoSleepGuard = { ...manualSleepGuard, isPinned: isPinnedTab }
        const fileSleepGuard = { active, isDirty: (id: string) => Boolean(useTabs.getState().dirty[id]), isPlaying: isMediaPlaying, isPiloted: isTabPiloted, isHeld: isTabSleepHeld }
        const canSleepThis = Boolean(tab && mounted(tab.id) && (canSleepTab(tab, manualSleepGuard) || canSleepFileTab(tab, fileSleepGuard)))
        const sleepableOthers = tabs.filter(t => mounted(t.id) && (canSleepTab(t, autoSleepGuard) || canSleepFileTab(t, fileSleepGuard)))
        const tabKeptAwake = Boolean(tab && isPageTab(tab) && isTabKeptAwake(tab))
        const row = (icon: React.ReactNode, label: string, title: string, act: () => void) => (
          <button type="button" role="menuitem" className="menu-item" title={title} onClick={() => { done(); act() }}>{icon}<span className="flex-1 whitespace-nowrap">{label}</span></button>
        )
        return (
          <>
            {/* A page under the pointer takes its own clicks: this layer is what a click beside the menu lands on. */}
            <div className="fixed inset-0 z-[49]" onMouseDown={done} onContextMenu={e => { e.preventDefault(); done() }} />
            <div role="menu" aria-label="Tab actions" data-tab-menu className="menu-panel fixed z-50 w-60 overflow-y-auto"
              ref={el => { if (el) { el.style.maxHeight = `${window.innerHeight - 16}px`; el.style.top = `${Math.max(8, Math.min(tabMenu.y + 6, window.innerHeight - el.offsetHeight - 8))}px` } }}
              style={{ left: Math.max(4, Math.min(tabMenu.x, window.innerWidth - 244)), top: tabMenu.y + 6 }}
              onKeyDown={e => menuKeys(e, done)}>
              {isPopoutableTab(tab) ? row(<AppWindow {...ICON} />, 'Move to new window', 'Move this tab into a window of its own. Dragging the tab out of the window does the same.', () => void moveToWindow(tab)) : null}
              {!popout && tab && canFloatTab(tab) ? row(<AppWindow {...ICON} />, 'Move to new window', 'Put this tab in a window of its own, for any screen. What runs in it goes on. Dragging the tab out of the window does the same.', () => tabFloat(tab.id)?.moveOut()) : null}
              {tab ? <AskRow text={tab.kind === 'web' && /^https?:/.test(tab.url) ? askPage(tabTitle(tab), tab.url) : tab.kind === 'file' ? referenceFor(tab.path, false) : askAbout(`the ${tabTitle(tab)} tab in the canvas`)} onClose={done} /> : null}
              {popout ? row(<SquareArrowOutDownLeft {...ICON} />, 'Move back into the canvas', "Move this tab back into the Workstation's canvas.", () => void moveToCanvas(tab)) : null}
              {tab?.kind === 'file' ? (
                <>
                  <div className="divider my-1" />
                  {isRunnable(tab.path) ? null : row(<ExternalLink {...ICON} />, 'Open in its own app', 'Open this file in the default Windows app.', () => void window.files.openExternal(tab.path).catch(() => {}))}
                  {row(<FolderOpen {...ICON} />, 'Reveal in Explorer', 'Show this file in File Explorer.', () => void window.files.reveal(tab.path).catch(() => {}))}
                  {row(<Clipboard {...ICON} />, 'Copy path', 'Copy the full path of this file.', () => void window.shell.copy(tab.path))}
                  {window.fx ? row(<ExternalLink {...ICON} />, 'Open with…', 'Choose a program for this file.', () => void window.fx!.openWith(tab.path).catch(e => toast(ipcMessage(e)))) : null}
                  {row(<Files {...ICON} />, 'Copy file', 'Copy the file itself, to paste it in a folder or a mail.', () => void window.files.copyFile(tab.path).then(ok => { if (ok) toast('File copied') }).catch(e => toast(ipcMessage(e))))}
                  {row(<Download {...ICON} />, 'Save a copy…', 'Save a copy of this file in another folder.', () => void window.files.saveCopy(tab.path).then(saved => { if (saved) toast('Saved copy') }).catch(e => toast(ipcMessage(e))))}
                  {window.fx ? row(<Info {...ICON} />, 'Properties', "Show Windows' properties of this file.", () => void window.fx!.properties([tab.path]).catch(e => toast(ipcMessage(e)))) : null}
                </>
              ) : null}
              {tab && isPageTab(tab) ? (
                <>
                  <div className="divider my-1" />
                  {mounted(tab.id) ? row(<RefreshCw {...ICON} />, 'Reload', 'Load this page again.', () => { try { webviewFor(tab.id)?.reload() } catch { /* it has not loaded yet */ } }) : null}
                  {/^https?:/.test(tab.url ?? '') ? (
                    <>
                      {tab.kind === 'web' ? row(<CopyPlus {...ICON} />, 'Duplicate tab', 'Open this page in another tab.', () => { useTabs.getState().openWeb(tab.url, false, true, undefined, tabProfile(tab)) }) : null}
                      {row(<Link2 {...ICON} />, 'Copy address', "Copy this page's address.", () => void window.shell.copy(tab.url!).then(ok => { if (ok) toast('Address copied') }))}
                      {row(<ExternalLink {...ICON} />, 'Open in default browser', 'Open this page in the browser Windows uses.', () => void window.shell.openUrl(tab.url!))}
                    </>
                  ) : null}
                </>
              ) : null}
              {tab?.kind === 'terminal' ? row(<CopyPlus {...ICON} />, 'New terminal here', 'Open another PowerShell in the same starting folder.', () => { openTerminal(tab.cwd) }) : null}
              {tab?.kind === 'web' ? (() => {
                const other = tabProfile(tab) === 'work' ? 'personal' : 'work'
                const label = BROWSER_PROFILES[other].label
                return (
                  <>
                    <div className="divider my-1" />
                    {row(other === 'personal' ? <User {...ICON} /> : <Building2 {...ICON} />, `Switch to ${label} profile`, `Reload this tab inside the ${label} profile (${BROWSER_PROFILES[other].accounts}).`, () => { useTabs.getState().patchTab(tab.id, { profile: other }); toast(`Switched tab to ${label} profile`) })}
                    {tab.url && tab.url !== 'about:blank' ? row(<Globe {...ICON} />, `Open copy in ${label}`, `Keep this tab and open ${tab.url} in a new ${label} tab.`, () => { useTabs.getState().openWeb(tab.url, false, true, undefined, other) }) : null}
                  </>
                )
              })() : null}
              {tab && isPageTab(tab) ? row(
                tabKeptAwake ? <PinOff {...ICON} /> : <Pin {...ICON} />,
                tabKeptAwake ? 'Allow tab to sleep' : 'Keep tab awake',
                tabKeptAwake ? 'Allow automatic idle and hot-tab memory sleeping on this tab.' : 'Keep this tab loaded in memory even when idle or when other tabs open.',
                () => {
                  useTabs.getState().patchTab(tab.id, { keepAwake: !tabKeptAwake })
                  toast(tabKeptAwake ? `${tabTitle(tab)} can now sleep when idle` : `Keeping ${tabTitle(tab)} awake`)
                }
              ) : null}
              {canSleepThis && tab ? row(<Moon {...ICON} />, 'Sleep tab', 'Unload this background tab to free RAM while keeping it in your strip.', () => { sleepTabs([tab.id]); toast(`Slept ${tabTitle(tab)}`) }) : null}
              {sleepableOthers.length > 0 ? row(<Moon {...ICON} />, `Sleep inactive tabs (${sleepableOthers.length})`, 'Unload background tabs (excluding kept-awake, dirty, and playing tabs) to free RAM.', () => { sleepTabs(sleepableOthers.map(t => t.id)); toast(`Slept ${sleepableOthers.length} inactive ${sleepableOthers.length === 1 ? 'tab' : 'tabs'}`) }) : null}
              {tab?.kind === 'graph' ? null : <div className="divider my-1" />}
              {tab?.kind === 'graph' ? null : row(<X {...ICON} />, 'Close tab', 'Close this tab', () => requestClose(tabMenu.id))}
              {(() => {
                // Tabs that would ask (unsaved edits, a busy terminal) stay: a row that closes many never throws anything away.
                const at = stripTabs.findIndex(t => t.id === tabMenu.id), idle = (t: Tab) => t.kind !== 'graph' && !dirty[t.id] && !terminalFor(t.id)?.busy()
                const others = stripTabs.filter(t => t.id !== tabMenu.id && idle(t)), right = stripTabs.slice(at + 1).filter(idle)
                const shut = (list: Tab[]) => () => { activate(tabMenu.id); for (const t of list) close(t.id) }
                return (
                  <>
                    {others.length ? row(<ListX {...ICON} />, `Close other tabs (${others.length})`, 'Close every tab but this one. Tabs with unsaved edits or a running command stay.', shut(others)) : null}
                    {right.length && right.length < others.length ? row(<ArrowRightToLine {...ICON} />, `Close tabs to the right (${right.length})`, 'Close the tabs after this one. Tabs with unsaved edits or a running command stay.', shut(right)) : null}
                    {hasClosed() ? row(<RotateCcw {...ICON} />, 'Reopen closed tab', 'Open the tab that was closed last.', reopenClosed) : null}
                  </>
                )
              })()}
            </div>
          </>
        )
      })() : null}
      {tabs.map(tab => (
        <div key={tab.id} role="tabpanel" hidden={tab.id !== active} className="min-h-0 flex-1">
          <div className="h-full">
            <Floating tab={tab} on={!popout && canFloatTab(tab)} onClose={() => requestClose(tab.id)}>
            <ErrorBoundary name={tabTitle(tab)}>
              <Suspense fallback={null}>
              {tab.kind === 'graph' ? (mounted(tab.id) ? (typeof graph === 'function' ? graph(tab.id === active) : graph) : null)
                // A file is read when its tab is first shown: one opened behind the tab in view waits, like a page.
                : tab.kind === 'file' ? (mounted(tab.id) ? <FileTab tab={tab} active={tab.id === active} /> : null)
                // Settings reads Hermes's configuration when first shown, not at start for a tab that was merely left open.
                : tab.kind === 'settings' ? (mounted(tab.id) ? <SettingsTab /> : null)
                : tab.kind === 'artifacts' ? (mounted(tab.id) ? <ArtifactsTab /> : null)
                : tab.kind === 'project' ? (mounted(tab.id) ? <ProjectTab active={inView(tab.id)} /> : null)
                : tab.kind === 'chat' ? (mounted(tab.id) ? <ChatPane tab={tab} active={inView(tab.id)} /> : null)
                : tab.kind === 'capabilities' ? (mounted(tab.id) ? <CapabilitiesTab initialTab={tab.section} /> : null)
                : tab.kind === 'model-lab' ? (mounted(tab.id) ? <ModelLabTab /> : null)
                : tab.kind === 'kanban' ? (mounted(tab.id) ? <KanbanTab active={inView(tab.id)} /> : null)
                : tab.kind === 'plugin' ? (mounted(tab.id) ? (() => {
                  const def = pluginTabById(tab.pluginId)
                  const builtinView = tab.pluginId === 'memory-wiki' ? <MemoryWikiTab />
                    : tab.pluginId === 'memory' ? <MemoryTab />
                      : tab.pluginId === 'obsidian' ? <ObsidianTab active={inView(tab.id)} />
                        : tab.pluginId === 'security' ? <SecurityTab /> : null
                  const view = builtinView ?? (def?.manifest ? <DynamicPluginTab manifest={def.manifest} /> : null)
                  // A tab kept from an older build, or a registry entry with no view here, is never drawn as another plugin's page.
                  if (def && view) return <PluginGate def={def}>{view}</PluginGate>
                  if (!pluginsLoaded) return <p className="px-6 py-10 text-center text-sm text-tx3">Loading plugin tab…</p>
                  return <p className="px-6 py-10 text-center text-sm text-tx3">This Workstation has no view for the plugin tab "{tab.pluginId}". Close the tab.</p>
                })() : null)
                  // A terminal's shell starts when the tab is first shown, like a page, and then keeps running while hidden.
                  : tab.kind === 'terminal' ? (mounted(tab.id) ? <TerminalTab tab={tab} active={inView(tab.id)} /> : null)
                  : mounted(tab.id) ? <BrowserTab tab={tab} active={tab.id === active} /> : null}
              </Suspense>
            </ErrorBoundary>
            </Floating>
          </div>
        </div>
      ))}
      {restoringLoadout ? (
        <div className="pointer-events-none absolute right-3 top-11 z-30 w-72">
          <TerminalLoader label={`Restoring ${restoringLoadout}`} />
        </div>
      ) : null}
      {asking ? (
        tabs.find(t => t.id === asking)?.kind === 'terminal' ? (
          <Modal
            title="Running terminal"
            subtitle="Active shell process"
            ariaLabel="Running terminal"
            tone="danger"
            icon={<AlertTriangle size={15} strokeWidth={1.6} />}
            scrimClass="absolute inset-0 z-30"
            widthClass="w-[min(410px,92%)]"
            onClose={() => setAsking(null)}
            footer={
              <>
                <button type="button" className="btn btn-secondary" autoFocus onClick={() => setAsking(null)}>Keep it open</button>
                <button type="button" className="btn btn-danger" onClick={() => { close(asking); setAsking(null) }}>Close and end it</button>
              </>
            }
          >
            <p className="text-tx2">
              <span className="font-medium text-tx">{tabTitle(tabs.find(t => t.id === asking) ?? tabs[0])}</span> is still running something. Closing it ends the shell and what runs in it.
            </p>
          </Modal>
        ) : tabs.find(t => t.id === asking)?.kind === 'web' || tabs.find(t => t.id === asking)?.kind === 'mail' ? (
          <Modal
            title="Leave this page?"
            subtitle="Unsaved text"
            ariaLabel="Leave this page?"
            icon={<AlertTriangle size={15} strokeWidth={1.6} />}
            scrimClass="absolute inset-0 z-30"
            widthClass="w-[min(410px,92%)]"
            onClose={() => setAsking(null)}
            footer={
              <>
                <button type="button" className="btn btn-secondary" autoFocus onClick={() => setAsking(null)}>Stay</button>
                <button type="button" className="btn btn-danger" onClick={() => { close(asking); setAsking(null) }}>Leave</button>
              </>
            }
          >
            <p className="text-tx2">Your text on this page will be lost if you leave.</p>
          </Modal>
        ) : (
          <Modal
            title="Unsaved changes"
            subtitle="File has modified edits"
            ariaLabel="Unsaved changes"
            icon={<AlertTriangle size={15} strokeWidth={1.6} />}
            scrimClass="absolute inset-0 z-30"
            widthClass="w-[min(430px,92%)]"
            onClose={() => setAsking(null)}
            footer={
              <>
                <button type="button" className="btn btn-secondary" autoFocus onClick={() => setAsking(null)}>Keep editing</button>
                <button type="button" className="btn btn-danger" onClick={() => { close(asking); setAsking(null) }}>Discard changes</button>
                <button type="button" className="btn btn-primary" onClick={() => void saveAndClose(asking)}>Save and close</button>
              </>
            }
          >
            <p className="text-tx2">
              <span className="font-medium text-tx">{tabTitle(tabs.find(t => t.id === asking) ?? tabs[0])}</span> has unsaved changes.
            </p>
          </Modal>
        )
      ) : null}
      {savingLoadout ? (
        <Modal
          title="Save tab loadout"
          subtitle="Rail order, profiles & browser windows"
          ariaLabel="Save tab loadout"
          icon={<LayoutGrid size={15} strokeWidth={1.6} />}
          scrimClass="absolute inset-0 z-30"
          widthClass="w-[min(460px,94%)]"
          asForm
          closeDisabled={capturingWindows}
          dataAttr={{ 'data-loadout-dialog': true }}
          onClose={() => setSavingLoadout(false)}
          onSubmit={confirmOverwriteLoadout}
          footer={
            <>
              <button type="button" className="btn btn-secondary" disabled={capturingWindows} onClick={() => setSavingLoadout(false)}>Cancel</button>
              <button type="submit" className={`btn ${existingNameMatch && two.armed === `overwrite-loadout:${loadoutName.trim().toLowerCase()}` ? 'btn-danger' : 'btn-primary'}`} disabled={capturingWindows || !loadoutName.trim() || (saveableItems.length === 0 && loadoutWindows.length === 0)}>
                {capturingWindows ? <><TerminalSpinner /><span>Capturing…</span></> : existingNameMatch ? (two.armed === `overwrite-loadout:${loadoutName.trim().toLowerCase()}` ? 'Confirm overwrite' : 'Update loadout') : 'Save loadout'}
              </button>
            </>
          }
        >
          <input
            autoFocus
            className="input h-9 w-full text-sm"
            aria-label="Loadout name"
            placeholder="Name this loadout (e.g. Daily Dev, Research, Morning Ops)"
            value={loadoutName}
            disabled={capturingWindows}
            onChange={e => setLoadoutName(e.target.value)}
          />
          {capturingWindows ? <TerminalLoader className="mt-3" label="Flushing sessions & capturing windows" /> : null}
          <div className="mt-3 rounded-lg border border-ln-soft bg-tx/[0.04] p-2.5">
            <p className="mb-1.5 text-xs text-tx3">
              {saveableItems.length} canvas {saveableItems.length === 1 ? 'tab' : 'tabs'} (exact rail order)
              {loadoutWindows.length > 0 ? ` · ${loadoutWindows.length} popped-out ${loadoutWindows.length === 1 ? 'window' : 'windows'}` : ''}
            </p>
            <ul className="max-h-36 space-y-1 overflow-y-auto text-xs text-tx2">
              {saveableItems.map((item, i) => (
                <li key={i} className="flex items-center gap-1.5 truncate">
                  <span className="num w-4 shrink-0 text-tx3">{i + 1}.</span>
                  <span className="min-w-0 flex-1 truncate text-tx">{loadoutItemLabel(item)}</span>
                  <span className="shrink-0 text-tx3">{item.kind}</span>
                </li>
              ))}
            </ul>
            {loadoutWindows.length > 0 ? (
              <div className="mt-2 border-t border-ln-soft pt-2">
                <p className="mb-1 text-xs text-tx3">Popped-out browser windows</p>
                <ul className="max-h-24 space-y-1 overflow-y-auto text-xs text-tx2">
                  {loadoutWindows.map((w, idx) => (
                    <li key={w.slot ?? idx} className="flex items-center gap-1.5 truncate">
                      <AppWindow size={12} strokeWidth={1.5} className="shrink-0 text-ac" />
                      <span className="min-w-0 flex-1 truncate text-tx">
                        Window {idx + 1}: {w.tabs.length} {w.tabs.length === 1 ? 'tab' : 'tabs'}
                        {w.maximized ? ' (maximized)' : w.bounds ? ` (${w.bounds.width}×${w.bounds.height})` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </Modal>
      ) : null}
    </div>
  )
}
