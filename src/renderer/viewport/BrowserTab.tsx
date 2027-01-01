import type { WebviewTag } from 'electron'
import { AlertTriangle, ArrowLeft, ArrowRight, Bot, Building2, Calendar, ChevronDown, ChevronUp, Clock, ExternalLink, FolderDown, Globe, Hand, KeyRound, LogIn, Mail, MessageSquare, Minus, Plus, RotateCw, Search, Star, Upload, User, Wand2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { BROWSER_PROFILES, partitionForProfile, type BrowserProfile } from '../../shared/browserProfiles'
import { pickBestFavicon } from '../../shared/favicon'
import { hostOf, loginMatches } from '../../shared/loginFill'
import { Orb } from '../context/Orb'
import { GlassSelect } from '../ui/GlassSelect'
import { Menu } from '../ui/Menu'
import { Modal } from '../ui/Modal'
import { setTabSleepHold } from './activated'
import { AnnotateCard, AnnotateControls } from './AnnotateUI'
import { bookmarkKey, useBookmarks } from './bookmarks'
import { BookmarksBar, useBookmarksBar } from './BookmarksBar'
import { getAgentUseSnapshot, subscribeAgentUse, takeOverTab } from './bridgeHost'
import { guardLoginFill } from './pageMarks'
import { buildAddressSuggestions, useBrowserHistory } from './browserHistory'
import { BrowserDock, type DockSection } from './BrowserDock'
import { useLogins } from './logins'
import { MAIL } from './mail'
import { consoleLine, consoleScript, inlineConsoleScript, type ConsoleLine } from './pageConsole'
import {
  classifyCrashFailure,
  classifyLoadFailure,
  classifyStoppedFailure,
  decidePostLoadAction,
  isNavigablePageUrl,
  isTransientHttpStatus,
  LOAD_SHOW_DELAY_MS,
  LOAD_SLOW_MS,
  loadLabelHost,
  PAGE_LOAD_INSPECT_SCRIPT,
  POST_LOAD_BLANK_CHECK_MS,
  type PageFailure,
  type PageLoadInspection
} from './pageLoad'
import { recordSite } from './sites'
import { useWebviewAnnotate } from './useAnnotate'
import { fileUrlPath, openFile, openMail, rememberFavicon, type Tab, tabProfile, useTabs } from './useTabs'
import { forCanvas, inExplorer, registerWebview } from './webviews'

/** Standard Chromium/Edge magnification steps (%), giving clean integer labels on Alt+scroll and Ctrl+/-/0. */
export const ZOOM_STEPS = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300] as const

export function nextZoomPercent(currentPct: number, mode: 'in' | 'out' | 'reset'): number {
  if (mode === 'reset') return 100
  if (mode === 'in') return ZOOM_STEPS.find(step => step > currentPct) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i -= 1) if (ZOOM_STEPS[i] < currentPct) return ZOOM_STEPS[i]
  return ZOOM_STEPS[0]
}

const LOADABLE = /^(https?|file|about):/i
const VALID_SECTIONS = new Set<DockSection>(['bookmarks', 'logins', 'history', 'downloads', 'console'])
type PendingLeave = { kind: 'load'; url: string } | { kind: 'reload' } | { kind: 'back' } | { kind: 'forward' } | null

export function toUrl(text: string): string {
  const t = text.trim()
  if (LOADABLE.test(t)) return t
  if (/^localhost(:|\/|$)/i.test(t)) return `http://${t}`
  if (t.includes('.') && !/\s/.test(t)) return `https://${t}`
  return `https://duckduckgo.com/?q=${encodeURIComponent(t)}`
}

const blankToEmpty = (url: string) => (url === 'about:blank' ? '' : url)
// Electron prefixes an error that crossed IPC with "Error invoking remote method ...".
const ipcMessage = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/** A page in a tab: any web page, or one of the two mailboxes (Outlook on the web, Gmail), which are the same kind of page
 *  with a fixed home and a sign-in note instead of an address field. Both carry the same drawer, autofill/save prompts,
 *  in-page Find, and Hermes tab-bridge integration through this same <webview>. */
export function BrowserTab({ tab, active }: { tab: Extract<Tab, { kind: 'web' | 'mail' }>; active: boolean }) {
  const { id } = tab
  const mail = tab.kind === 'mail' ? MAIL[tab.account] : null
  const profile: BrowserProfile = tabProfile(tab)
  const partition = partitionForProfile(profile)
  const pageUrl = tab.url ?? mail?.url ?? 'about:blank'
  const webview = useRef<WebviewTag>(null)
  const paneRef = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const findInput = useRef<HTMLInputElement>(null)
  // A mailbox always starts at its home; a web tab where it was. Switching profile updates `initialSrc` once right before `<webview key={partition}>` remounts (never re-bound during normal navigation).
  const initialSrc = useRef(mail?.url ?? pageUrl)
  const prevPartition = useRef(partition)
  if (prevPartition.current !== partition) {
    prevPartition.current = partition
    initialSrc.current = mail?.url ?? pageUrl
  }
  const [ready, setReady] = useState(false)
  const [contentsId, setContentsId] = useState<number | null>(null)
  const contentsIdRef = useRef<number | null>(null)
  const [leaveAsk, setLeaveAsk] = useState<{ contentsId: number; url: string; again: boolean } | null>(null)
  const pendingLeaveRef = useRef<PendingLeave>(null)
  const [nav, setNav] = useState({ back: false, forward: false })
  const [hoverUrl, setHoverUrl] = useState('')
  const [zoomPct, setZoomPct] = useState(100)
  const [zoomHud, setZoomHud] = useState(false)
  const zoomTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const zoomHover = useRef(false)
  const zoomPctRef = useRef(100)
  zoomPctRef.current = zoomPct

  const scheduleZoomHide = useCallback(() => {
    if (zoomTimer.current) clearTimeout(zoomTimer.current)
    zoomTimer.current = setTimeout(() => {
      if (!zoomHover.current) setZoomHud(false)
    }, 1800)
  }, [])

  useEffect(() => () => { if (zoomTimer.current) clearTimeout(zoomTimer.current) }, [])

  const applyZoom = useCallback((mode: 'in' | 'out' | 'reset') => {
    const wv = webview.current
    if (!ready || !wv) return
    try {
      const curFactor = typeof wv.getZoomFactor === 'function' ? wv.getZoomFactor() : Math.pow(1.2, wv.getZoomLevel())
      const curPct = Math.round(curFactor * 100) || zoomPctRef.current
      const next = nextZoomPercent(curPct, mode)
      if (typeof wv.setZoomFactor === 'function') wv.setZoomFactor(next / 100)
      else wv.setZoomLevel(Math.log(next / 100) / Math.log(1.2))
      setZoomPct(next)
      setZoomHud(true)
      scheduleZoomHide()
    } catch { /* ignore */ }
  }, [ready, scheduleZoomHide])
  const [field, setField] = useState(blankToEmpty(pageUrl))
  const [suggestOpen, setSuggestOpen] = useState(false)
  const [suggestIdx, setSuggestIdx] = useState(-1)
  const [suggestRect, setSuggestRect] = useState<{ left: number; top: number; width: number } | null>(null)
  const [paneSize, setPaneSize] = useState({ width: 800, height: 600 })
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findMatch, setFindMatch] = useState({ active: 0, total: 0 })
  const agentUse = useSyncExternalStore(subscribeAgentUse, getAgentUseSnapshot)[id]
  const agentControlling = agentUse?.mode === 'drive'
  const [takeoverPrompt, setTakeoverPrompt] = useState(false)
  useEffect(() => { if (!agentControlling) setTakeoverPrompt(false) }, [agentControlling])
  useEffect(() => {
    if (!takeoverPrompt) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setTakeoverPrompt(false) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [takeoverPrompt])
  const [selectedFillId, setSelectedFillId] = useState('')
  const [dismissedAutofillUrl, setDismissedAutofillUrl] = useState<string | null>(null)
  const [filledUrl, setFilledUrl] = useState<string | null>(null)
  const [offerUsername, setOfferUsername] = useState('')
  // Page loading orb (delayed past instant loads), automatic transient 502/503/504 & blank-SPA recovery, and canvas failure state.
  const [loadingUrl, setLoadingUrl] = useState<string | null>(() => (isNavigablePageUrl(initialSrc.current) ? initialSrc.current : null))
  const [loadSeq, setLoadSeq] = useState(0)
  const [showLoader, setShowLoader] = useState(false)
  const [slowLoad, setSlowLoad] = useState(false)
  const [retrying, setRetrying] = useState<{ attempt: number; max: number; reason: string } | null>(null)
  const [hasPage, setHasPage] = useState(false)
  const [failure, setFailure] = useState<PageFailure | null>(null)
  const hasPageRef = useRef(false)
  hasPageRef.current = hasPage
  const loadingUrlRef = useRef<string | null>(loadingUrl)
  loadingUrlRef.current = loadingUrl
  const committedNavRef = useRef(true)
  const failedNavRef = useRef(false)
  const httpErrorRef = useRef<{ status: number; statusText: string; url: string } | null>(null)
  const retryCountRef = useRef(0)
  const autoRetryingRef = useRef(false)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const postCheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const inspectSeqRef = useRef(0)
  const pageUrlRef = useRef(pageUrl)
  pageUrlRef.current = pageUrl
  const isLoading = loadingUrl !== null

  const clearRetryTimers = useCallback(() => {
    if (retryTimerRef.current) { clearTimeout(retryTimerRef.current); retryTimerRef.current = null }
    if (postCheckTimerRef.current) { clearTimeout(postCheckTimerRef.current); postCheckTimerRef.current = null }
  }, [])

  const resetRetryState = useCallback(() => {
    clearRetryTimers()
    inspectSeqRef.current += 1
    autoRetryingRef.current = false
    retryCountRef.current = 0
    setRetrying(null)
  }, [clearRetryTimers])

  useEffect(() => {
    setShowLoader(Boolean(retrying))
    setSlowLoad(false)
    if (!isLoading) return
    const showTimer = retrying ? null : setTimeout(() => setShowLoader(true), LOAD_SHOW_DELAY_MS)
    const slowTimer = setTimeout(() => setSlowLoad(true), LOAD_SLOW_MS)
    return () => { if (showTimer) clearTimeout(showTimer); clearTimeout(slowTimer) }
  }, [isLoading, loadSeq, retrying])

  const startLoad = useCallback((url: string, preserveRetry = false) => {
    if (!isNavigablePageUrl(url)) return
    clearRetryTimers()
    inspectSeqRef.current += 1
    if (!preserveRetry) {
      autoRetryingRef.current = false
      retryCountRef.current = 0
      setRetrying(null)
    }
    committedNavRef.current = !hasPageRef.current
    failedNavRef.current = false
    httpErrorRef.current = null
    setFailure(null)
    loadingUrlRef.current = url
    setLoadingUrl(url)
    setLoadSeq(n => n + 1)
  }, [clearRetryTimers])

  const annotate = useWebviewAnnotate(webview, { ready, active, url: pageUrl, title: tab.title ?? '' })
  const resetAnnotateRef = useRef(annotate.resetPage)
  resetAnnotateRef.current = annotate.resetPage
  const toggleAnnotateRef = useRef(annotate.toggle)
  toggleAnnotateRef.current = annotate.toggle
  useEffect(() => {
    if (!active) return
    const onToggle = () => { if (ready && pageUrl !== 'about:blank' && !failure) void toggleAnnotateRef.current() }
    window.addEventListener('hw:annotate-toggle', onToggle)
    return () => window.removeEventListener('hw:annotate-toggle', onToggle)
  }, [active, ready, pageUrl, failure])

  const DOCK_FOLD = 'hermes-workstation:v1:browser-dock-folded'
  const DOCK_TAB = 'hermes-workstation:v1:browser-dock-tab'
  const [dockFolded, setDockFolded] = useState(() => { try { return localStorage.getItem(DOCK_FOLD) === '1' } catch { return true } })
  const barVisible = useBookmarksBar(s => s.visible)
  const setBarVisible = useBookmarksBar(s => s.setVisible)
  const toggleBar = useBookmarksBar(s => s.toggle)
  const [section, setSection] = useState<DockSection>(() => {
    try {
      const saved = localStorage.getItem(DOCK_TAB) as DockSection | null
      return saved && VALID_SECTIONS.has(saved) ? saved : 'bookmarks'
    } catch { return 'bookmarks' }
  })
  const [logs, setLogs] = useState<ConsoleLine[]>([])
  const DOCK_HEIGHT = 'hermes-workstation:v1:browser-dock-height'
  const [dockHeight, setDockHeight] = useState(() => { try { return Number(localStorage.getItem(DOCK_HEIGHT)) || 260 } catch { return 260 } })
  const resizeDock = (value: number) => { setDockHeight(value); try { localStorage.setItem(DOCK_HEIGHT, String(value)) } catch { /* fine */ } }

  const nodes = useBookmarks(s => s.nodes)
  const addFolder = useBookmarks(s => s.addFolder)
  const addLinkNode = useBookmarks(s => s.addLink)
  const renameBookmark = useBookmarks(s => s.rename)
  const removeBookmark = useBookmarks(s => s.remove)
  const moveBookmark = useBookmarks(s => s.move)
  const toggleFolder = useBookmarks(s => s.toggleOpen)

  const logins = useLogins(s => s.items)
  const neverSave = useLogins(s => s.neverSave)
  const loginError = useLogins(s => s.error)
  const importing = useLogins(s => s.importing)
  const lastImport = useLogins(s => s.lastImport)
  const clearImportSummary = useLogins(s => s.clearImportSummary)
  const importCsv = useLogins(s => s.importCsv)
  const saveLoginToStore = useLogins(s => s.save)
  const removeLogin = useLogins(s => s.remove)
  const removeNeverSave = useLogins(s => s.removeNeverSave)
  const refreshLogins = useLogins(s => s.refresh)
  const respondOffer = useLogins(s => s.respondOffer)
  const offer = useLogins(s => (contentsId !== null ? s.offers[contentsId] : undefined))
  const hasPasswordForm = useLogins(s => (contentsId !== null ? Boolean(s.passwordForms[contentsId]) : false))

  const history = useBrowserHistory(s => s.history)
  const removeHistory = useBrowserHistory(s => s.removeVisit)
  const removeDuplicateHistory = useBrowserHistory(s => s.removeDuplicates)
  const clearHistory = useBrowserHistory(s => s.clearHistory)
  const downloads = useBrowserHistory(s => s.downloads)
  const removeDownload = useBrowserHistory(s => s.removeDownload)
  const clearDownloads = useBrowserHistory(s => s.clearDownloads)

  const matching = useMemo(() => logins.filter(l => loginMatches(l.site, pageUrl)), [logins, pageUrl])
  const isBookmarked = useMemo(
    () => Boolean(pageUrl && pageUrl !== 'about:blank' && nodes.some(n => n.kind === 'link' && bookmarkKey(n.url ?? '') === bookmarkKey(pageUrl))),
    [nodes, pageUrl]
  )

  useEffect(() => { setOfferUsername(offer?.username ?? '') }, [offer?.offerId, offer?.username])
  useEffect(() => {
    if (!matching.some(m => m.id === selectedFillId)) setSelectedFillId(matching[0]?.id ?? '')
  }, [matching, selectedFillId])

  useEffect(() => { registerWebview(id, webview.current); return () => registerWebview(id, null) }, [id, partition])
  useEffect(() => setField(blankToEmpty(pageUrl)), [pageUrl])
  // Not while the user is typing in another field: the keyboard is the user's (same test as `focusUnlessTyping` in terminals.ts).
  useEffect(() => {
    const at = document.activeElement as HTMLElement | null
    const typing = at && at !== input.current && (at.tagName === 'TEXTAREA' || at.tagName === 'INPUT' || at.isContentEditable)
    if (active && !mail && pageUrl === 'about:blank' && !typing) input.current?.focus()
  }, [active, mail, pageUrl])

  useEffect(() => {
    const wv = webview.current
    if (!wv) return
    let alive = true
    resetRetryState()
    committedNavRef.current = true
    failedNavRef.current = false
    httpErrorRef.current = null
    setFailure(null)
    hasPageRef.current = false
    setHasPage(false)
    const bootUrl = isNavigablePageUrl(initialSrc.current) ? initialSrc.current : null
    loadingUrlRef.current = bootUrl
    setLoadingUrl(bootUrl)
    if (bootUrl) setLoadSeq(n => n + 1)

    const patch = useTabs.getState().patchTab
    let lastHost = hostOf(pageUrlRef.current)
    const safeUrl = () => { try { return wv.getURL() } catch { return '' } }
    const sync = () => setNav({ back: wv.canGoBack(), forward: wv.canGoForward() })
    const syncZoom = () => {
      try {
        const f = wv.getZoomFactor()
        if (typeof f === 'number' && Number.isFinite(f) && f > 0) setZoomPct(Math.round(f * 100))
      } catch { /* ignore */ }
    }
    const visit = (url: string, clearFavicon = false) => {
      if (LOADABLE.test(url)) {
        const nextHost = hostOf(url)
        const hostChanged = Boolean(clearFavicon && nextHost && lastHost && nextHost !== lastHost)
        if (nextHost) lastHost = nextHost
        patch(id, hostChanged ? { url, favicon: undefined } : { url })
        recordSite(url) // in a browser window of its own too: its tabs are named to Hermes, so the sites used there are as well
        useBrowserHistory.getState().recordVisit(url, wv.getTitle() || url)
      }
    }
    const inspectAfterLoad = (
      expectedUrl: string,
      httpErr: { status: number; statusText: string; url: string } | null,
      postCheckDone: boolean
    ) => {
      const seq = ++inspectSeqRef.current
      void wv.executeJavaScript(PAGE_LOAD_INSPECT_SCRIPT).then(raw => {
        if (!alive || seq !== inspectSeqRef.current || failedNavRef.current || safeUrl() !== expectedUrl) return
        const decision = decidePostLoadAction({
          url: expectedUrl,
          httpError: httpErr && httpErr.url === expectedUrl ? { status: httpErr.status, statusText: httpErr.statusText } : null,
          inspection: raw as PageLoadInspection | null,
          retryCount: retryCountRef.current,
          postCheckDone
        })
        if (decision.kind === 'ok') {
          retryCountRef.current = 0
          autoRetryingRef.current = false
          setRetrying(null)
          loadingUrlRef.current = null
          setLoadingUrl(null)
          hasPageRef.current = true
          setHasPage(true)
          return
        }
        if (decision.kind === 'recheck') {
          loadingUrlRef.current = null
          setLoadingUrl(null)
          hasPageRef.current = true
          setHasPage(true)
          postCheckTimerRef.current = setTimeout(() => {
            postCheckTimerRef.current = null
            if (!alive || seq !== inspectSeqRef.current || failedNavRef.current || loadingUrlRef.current !== null || safeUrl() !== expectedUrl) return
            inspectAfterLoad(expectedUrl, null, true)
          }, POST_LOAD_BLANK_CHECK_MS)
          return
        }
        if (decision.kind === 'retry') {
          retryCountRef.current = decision.attempt
          hasPageRef.current = false
          setHasPage(false)
          setFailure(null)
          loadingUrlRef.current = expectedUrl
          setLoadingUrl(expectedUrl)
          setRetrying({ attempt: decision.attempt, max: decision.maxAttempts, reason: decision.reason })
          retryTimerRef.current = setTimeout(() => {
            retryTimerRef.current = null
            if (!alive || seq !== inspectSeqRef.current || failedNavRef.current) return
            autoRetryingRef.current = true
            // Pure GET for non-hash main-frame 502/503/504 (never re-POSTs); reload() keeps SPA hashes & reuses cached 200 immutable assets.
            if (!decision.bypassCache && httpErr && !expectedUrl.includes('#')) {
              try { wv.loadURL(expectedUrl).catch(() => {}) } catch { try { wv.reload() } catch { /* ignore */ } }
            } else if (decision.bypassCache && typeof wv.reloadIgnoringCache === 'function') {
              try { wv.reloadIgnoringCache() } catch { try { wv.reload() } catch { /* ignore */ } }
            } else {
              try { wv.reload() } catch { /* ignore */ }
            }
          }, decision.delayMs)
          return
        }
        retryCountRef.current = 0
        autoRetryingRef.current = false
        setRetrying(null)
        loadingUrlRef.current = null
        setLoadingUrl(null)
        hasPageRef.current = false
        setHasPage(false)
        setFailure(decision.failure)
        setHoverUrl('')
        resetAnnotateRef.current()
      }).catch(() => {
        if (!alive || seq !== inspectSeqRef.current) return
        retryCountRef.current = 0
        autoRetryingRef.current = false
        setRetrying(null)
        loadingUrlRef.current = null
        setLoadingUrl(null)
        hasPageRef.current = true
        setHasPage(true)
      })
    }
    const finishLoad = (checkAfterLoad: boolean) => {
      // Ignore stale dom-ready / did-finish-load from the previous page while a new main-frame navigation is still provisional.
      if (loadingUrlRef.current !== null && !committedNavRef.current) return
      const cur = safeUrl()
      if (cur.startsWith('chrome-error://') || failedNavRef.current) {
        loadingUrlRef.current = null
        setLoadingUrl(null)
        return
      }
      if (!isNavigablePageUrl(cur)) {
        hasPageRef.current = false
        setHasPage(false)
        // Do not let an initial about:blank dom-ready dismiss a navigation that already started to a real URL.
        if (!loadingUrlRef.current || cur === loadingUrlRef.current) {
          loadingUrlRef.current = null
          setLoadingUrl(null)
        }
        return
      }
      if (!checkAfterLoad) {
        // Hold the loader until did-finish-load when verifying an active retry or a main-frame transient 502/503/504 so the Orb never flickers.
        const pendingTransient = Boolean(httpErrorRef.current && isTransientHttpStatus(httpErrorRef.current.status))
        if (pendingTransient || retryCountRef.current > 0) return
        loadingUrlRef.current = null
        setLoadingUrl(null)
        hasPageRef.current = true
        setHasPage(true)
        return
      }
      const httpErr = httpErrorRef.current
      httpErrorRef.current = null
      if (typeof wv.executeJavaScript !== 'function') {
        retryCountRef.current = 0
        autoRetryingRef.current = false
        setRetrying(null)
        loadingUrlRef.current = null
        setLoadingUrl(null)
        hasPageRef.current = true
        setHasPage(true)
        return
      }
      if (!httpErr && retryCountRef.current === 0) {
        loadingUrlRef.current = null
        setLoadingUrl(null)
        hasPageRef.current = true
        setHasPage(true)
      }
      inspectAfterLoad(cur, httpErr, false)
    }
    const onStartNav = (e: Electron.DidStartNavigationEvent) => {
      if (!e.isMainFrame || e.isInPlace) return
      if (!isNavigablePageUrl(e.url)) return
      const keepRetry = autoRetryingRef.current
      autoRetryingRef.current = false
      startLoad(e.url, keepRetry)
    }
    const onRedirect = (e: Electron.DidRedirectNavigationEvent) => {
      if (!e.isMainFrame || e.isInPlace) return
      if (!isNavigablePageUrl(e.url)) return
      if (loadingUrlRef.current !== null) {
        loadingUrlRef.current = e.url
        setLoadingUrl(e.url)
      }
    }
    const onFrameNavigate = (e: Electron.DidFrameNavigateEvent) => {
      if (!e.isMainFrame) return
      httpErrorRef.current = e.httpResponseCode >= 400 && isNavigablePageUrl(e.url)
        ? { status: e.httpResponseCode, statusText: e.httpStatusText || '', url: e.url }
        : null
    }
    const onReady = () => {
      setReady(true)
      setHoverUrl('')
      try { const cid = wv.getWebContentsId(); contentsIdRef.current = cid; setContentsId(cid) } catch { /* ignore */ }
      sync()
      syncZoom()
      finishLoad(false)
    }
    const onFinishLoad = () => {
      finishLoad(true)
    }
    const onStopLoading = () => {
      const still = typeof wv.isLoading === 'function' ? (() => { try { return wv.isLoading() } catch { return false } })() : false
      if (!still) {
        committedNavRef.current = true
        if (retryTimerRef.current || autoRetryingRef.current || retryCountRef.current > 0) return
        if (httpErrorRef.current && isTransientHttpStatus(httpErrorRef.current.status)) return
        loadingUrlRef.current = null
        setLoadingUrl(null)
      }
    }
    const onFailLoad = (e: Electron.DidFailLoadEvent) => {
      if (!e.isMainFrame) return
      const target = e.validatedURL && !e.validatedURL.startsWith('chrome-error://')
        ? e.validatedURL
        : (loadingUrlRef.current || pageUrlRef.current)
      const next = classifyLoadFailure(e.errorCode, e.errorDescription, target)
      if (!next) return
      resetRetryState()
      committedNavRef.current = true
      failedNavRef.current = true
      httpErrorRef.current = null
      loadingUrlRef.current = null
      setLoadingUrl(null)
      hasPageRef.current = false
      setHasPage(false)
      setFailure(next)
      setHoverUrl('')
      resetAnnotateRef.current()
      if (isNavigablePageUrl(target)) {
        setField(target)
        patch(id, { url: target, favicon: undefined, title: undefined })
      }
      try { sync() } catch { /* ignore */ }
    }
    const onGone = (e: Electron.RenderProcessGoneEvent) => {
      const next = classifyCrashFailure(e.details?.reason, loadingUrlRef.current || pageUrlRef.current)
      if (!next) return
      resetRetryState()
      committedNavRef.current = true
      failedNavRef.current = true
      httpErrorRef.current = null
      loadingUrlRef.current = null
      setLoadingUrl(null)
      hasPageRef.current = false
      setHasPage(false)
      setFailure(next)
      setHoverUrl('')
      resetAnnotateRef.current()
    }
    const onNavigate = (e: Electron.DidNavigateEvent) => {
      if (e.url.startsWith('chrome-error://')) return
      committedNavRef.current = true
      failedNavRef.current = false
      setLeaveAsk(null)
      pendingLeaveRef.current = null
      visit(e.url, true)
      setFailure(null)
      setHoverUrl('')
      setDismissedAutofillUrl(null)
      setFilledUrl(null)
      sync()
      syncZoom()
      resetAnnotateRef.current()
    }
    const onInPage = (e: Electron.DidNavigateInPageEvent) => { if (e.isMainFrame) { visit(e.url); sync() } }
    const onTitle = (e: Electron.PageTitleUpdatedEvent) => {
      patch(id, { title: e.title })
      try {
        const cur = wv.getURL()
        if (LOADABLE.test(cur)) useBrowserHistory.getState().recordVisit(cur, e.title)
      } catch { /* ignore */ }
    }
    const onFavicon = (e: Electron.PageFaviconUpdatedEvent) => {
      const best = pickBestFavicon(e.favicons, safeUrl() || pageUrlRef.current)
      if (best) {
        patch(id, { favicon: best })
        try { rememberFavicon(hostOf(wv.getURL()), best) } catch { /* page already gone */ }
      }
    }
    const onFound = (e: Electron.FoundInPageEvent) => {
      setFindMatch({ active: e.result?.activeMatchOrdinal ?? 0, total: e.result?.matches ?? 0 })
    }
    const onTargetUrl = (e: Electron.UpdateTargetUrlEvent) => setHoverUrl(e.url || '')
    // The page's own console, for the dock: errors and logs while a page is being worked on.
    const onConsole = (e: Electron.ConsoleMessageEvent) => setLogs(list => [...list.slice(-199), consoleLine(e.level, e.message)])
    wv.addEventListener('did-start-navigation', onStartNav)
    wv.addEventListener('did-redirect-navigation', onRedirect)
    wv.addEventListener('did-frame-navigate', onFrameNavigate)
    wv.addEventListener('dom-ready', onReady)
    wv.addEventListener('did-finish-load', onFinishLoad)
    wv.addEventListener('did-stop-loading', onStopLoading)
    wv.addEventListener('did-fail-load', onFailLoad)
    wv.addEventListener('render-process-gone', onGone)
    wv.addEventListener('console-message', onConsole)
    wv.addEventListener('did-navigate', onNavigate)
    wv.addEventListener('did-navigate-in-page', onInPage)
    wv.addEventListener('page-title-updated', onTitle)
    wv.addEventListener('page-favicon-updated', onFavicon)
    wv.addEventListener('found-in-page', onFound)
    wv.addEventListener('update-target-url', onTargetUrl)
    return () => {
      alive = false
      clearRetryTimers()
      inspectSeqRef.current += 1
      setReady(false)
      setContentsId(null)
      contentsIdRef.current = null
      setLeaveAsk(null)
      pendingLeaveRef.current = null
      setHoverUrl('')
      wv.removeEventListener('did-start-navigation', onStartNav)
      wv.removeEventListener('did-redirect-navigation', onRedirect)
      wv.removeEventListener('did-frame-navigate', onFrameNavigate)
      wv.removeEventListener('dom-ready', onReady)
      wv.removeEventListener('did-finish-load', onFinishLoad)
      wv.removeEventListener('did-stop-loading', onStopLoading)
      wv.removeEventListener('did-fail-load', onFailLoad)
      wv.removeEventListener('render-process-gone', onGone)
      wv.removeEventListener('did-navigate', onNavigate)
      wv.removeEventListener('did-navigate-in-page', onInPage)
      wv.removeEventListener('page-title-updated', onTitle)
      wv.removeEventListener('page-favicon-updated', onFavicon)
      wv.removeEventListener('console-message', onConsole)
      wv.removeEventListener('found-in-page', onFound)
      wv.removeEventListener('update-target-url', onTargetUrl)
    }
  }, [id, partition, startLoad, clearRetryTimers, resetRetryState])

  const load = useCallback((url: string) => {
    setSuggestOpen(false)
    setSuggestIdx(-1)
    // A file: address never runs in this signed-in session: it opens as a file tab (own cookie-less partition).
    if (/^file:/i.test(url)) { const path = fileUrlPath(url); if (path) openFile(path); return }
    const wv = webview.current
    if (!wv) return
    if (url !== 'about:blank' && !isNavigablePageUrl(url)) {
      resetRetryState()
      committedNavRef.current = true
      failedNavRef.current = true
      httpErrorRef.current = null
      loadingUrlRef.current = null
      setLoadingUrl(null)
      hasPageRef.current = false
      setHasPage(false)
      setFailure(classifyLoadFailure(-300, 'ERR_INVALID_URL', url))
      setHoverUrl('')
      resetAnnotateRef.current()
      return
    }
    startLoad(url)
    pendingLeaveRef.current = { kind: 'load', url }
    try { wv.loadURL(url).catch(() => {}) } catch { wv.setAttribute('src', url) } // aborted loads (a redirect, a stop) reject; nothing to report
  }, [startLoad, resetRetryState])

  const reloadPage = useCallback(() => {
    const wv = webview.current
    if (!wv) return
    pendingLeaveRef.current = { kind: 'reload' }
    resetRetryState()
    const cur = (() => { try { return wv.getURL() } catch { return '' } })()
    const pending = loadingUrlRef.current
    const sameHashDoc = (u: string) => u === cur && u.includes('#')
    // Crashed tabs must call wv.reload() to spin up a fresh renderer; failed loads and provisional slow targets navigate directly (except same-URL #hash SPAs where loadURL is in-place).
    if (failure && failure.kind !== 'crash' && isNavigablePageUrl(failure.url) && !sameHashDoc(failure.url)) {
      load(failure.url)
      return
    }
    if (pending && isNavigablePageUrl(pending) && (!hasPageRef.current || pending !== cur) && !sameHashDoc(pending)) {
      load(pending)
      return
    }
    const target = failure?.url || pending || pageUrlRef.current
    if (isNavigablePageUrl(target)) startLoad(target)
    else { failedNavRef.current = false; setFailure(null) }
    try { wv.reload() } catch { /* ignore */ }
  }, [failure, load, startLoad, resetRetryState])

  const stopLoading = useCallback(() => {
    const wv = webview.current
    const pending = loadingUrlRef.current
    resetRetryState()
    try { wv?.stop?.() } catch { /* ignore */ }
    committedNavRef.current = true
    loadingUrlRef.current = null
    setLoadingUrl(null)
    if (!hasPageRef.current && pending && isNavigablePageUrl(pending)) {
      failedNavRef.current = true
      setFailure(classifyStoppedFailure(pending))
    }
  }, [resetRetryState])

  const goBackPage = useCallback(() => {
    const wv = webview.current
    if (!wv || !nav.back) return
    pendingLeaveRef.current = { kind: 'back' }
    // Let did-start-navigation / did-navigate clear `failure` atomically so Chromium's chrome-error:// page never flashes.
    try { wv.goBack() } catch { /* ignore */ }
  }, [nav.back])

  const stayOnPage = () => {
    resetRetryState()
    pendingLeaveRef.current = null
    setLeaveAsk(null)
    loadingUrlRef.current = null
    setLoadingUrl(null)
    setFailure(null)
    committedNavRef.current = true
    try { setField(blankToEmpty(webview.current?.getURL() || pageUrlRef.current)) } catch { setField(blankToEmpty(pageUrlRef.current)) }
  }

  /** After Leave: let this one unload through and do the action again once. Where nothing says what the page was about to open, the next press goes through instead. */
  const repeatLeave = (ask: { contentsId: number; url: string }) => {
    const pending = pendingLeaveRef.current
    pendingLeaveRef.current = null
    setLeaveAsk(null)
    const repeat = () => {
      const wv = webview.current
      if (!wv) return
      if (pending?.kind === 'load') { load(pending.url); return }
      if (pending?.kind === 'reload') { try { wv.reload() } catch { /* ignore */ }; return }
      if (pending?.kind === 'back') { try { wv.goBack() } catch { /* ignore */ }; return }
      if (pending?.kind === 'forward') { try { wv.goForward() } catch { /* ignore */ }; return }
      try { void wv.loadURL(ask.url).catch(() => {}) } catch { /* ignore */ }
    }
    if (!pending && !ask.url) { void window.shell.allowLeave?.(ask.contentsId, true); return }
    const allowed = window.shell.allowLeave?.(ask.contentsId)
    if (allowed) void allowed.then(repeat, repeat)
    else repeat()
  }
  const repeatLeaveRef = useRef(repeatLeave)
  repeatLeaveRef.current = repeatLeave

  // A page's own beforeunload question: the agent's navigation goes on by itself; the user is asked.
  useEffect(() => {
    const off = window.shell.onLeaveQuestion?.(question => {
      if (question.contentsId !== contentsIdRef.current) return
      // Only while Hermes drives the page (the shield keeps every other click out then), not for the minute after it read it.
      if (getAgentUseSnapshot()[id]?.mode === 'drive') { repeatLeaveRef.current(question); return }
      setLeaveAsk({ ...question, again: !question.url && !pendingLeaveRef.current })
    })
    return () => off?.()
  }, [id])

  const updateSuggestRect = useCallback(() => {
    const el = input.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const width = Math.min(Math.max(r.width, 320), window.innerWidth - 16)
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8))
    setSuggestRect({ left, top: r.bottom + 4, width })
  }, [])
  const openSuggestions = useCallback(() => {
    if (mail) return
    updateSuggestRect()
    setSuggestOpen(true)
    setSuggestIdx(-1)
  }, [mail, updateSuggestRect])

  // Standard browser shortcuts: Ctrl+F (find), Ctrl+Shift+B (bookmarks bar), Ctrl+L (address bar), Ctrl+R/F5 (reload), Alt+Left/Right (history), Ctrl+=/−/0 (zoom).
  useEffect(() => {
    if (!active) return
    const openFind = () => {
      setFindOpen(true)
      setTimeout(() => { findInput.current?.focus(); findInput.current?.select() }, 0)
    }
    const focusAddress = () => {
      if (mail) return
      input.current?.focus()
      input.current?.select()
      openSuggestions()
    }
    const handleKey = (raw: unknown) => {
      const key = typeof raw === 'string' ? raw : ''
      if (key === 'f') openFind()
      else if (key === 'shift+b' && !mail) toggleBar()
      else if (key === 'l' && !mail) focusAddress()
      else if (key === 'r' && (ready || Boolean(failure))) reloadPage()
      else if (key === 'alt+left' && ready && nav.back) goBackPage()
      else if (key === 'alt+right' && ready && nav.forward) { pendingLeaveRef.current = { kind: 'forward' }; webview.current?.goForward() }
      else if (key === 'zoom+') applyZoom('in')
      else if (key === 'zoom-') applyZoom('out')
      else if (key === 'zoom0') applyZoom('reset')
    }
    const onKey = (e: KeyboardEvent) => {
      if (inExplorer(e)) return
      if (!e.ctrlKey && !e.shiftKey && !e.altKey && e.key === 'F5') { e.preventDefault(); handleKey('r'); return }
      if (e.altKey && !e.ctrlKey && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); handleKey(e.key === 'ArrowLeft' ? 'alt+left' : 'alt+right'); return }
      if (!e.ctrlKey || e.altKey) return
      const lower = e.key.toLowerCase()
      if (e.shiftKey && lower === 'b' && !mail) { e.preventDefault(); handleKey('shift+b'); return }
      if (!e.shiftKey && (lower === 'f' || lower === 'l' || lower === 'r')) { e.preventDefault(); handleKey(lower); return }
      if (lower === '=' || lower === '+') { e.preventDefault(); handleKey('zoom+'); return }
      if (!e.shiftKey && lower === '-') { e.preventDefault(); handleKey('zoom-'); return }
      if (!e.shiftKey && lower === '0') { e.preventDefault(); handleKey('zoom0'); return }
      if (!e.shiftKey && lower === 'p' && ready) { e.preventDefault(); try { void webview.current?.print({ silent: false, printBackground: true }) } catch { /* ignore */ } }
    }
    window.addEventListener('keydown', onKey)
    const off = window.viewportKeys.onShortcut(key => { if (forCanvas()) handleKey(key) })
    return () => { window.removeEventListener('keydown', onKey); off() }
  }, [active, mail, ready, failure, nav.back, nav.forward, applyZoom, reloadPage, goBackPage, openSuggestions, toggleBar])

  const closeFind = () => {
    setFindOpen(false)
    setFindMatch({ active: 0, total: 0 })
    try { if (ready) { webview.current?.stopFindInPage('clearSelection'); webview.current?.focus() } } catch { /* ignore */ }
  }

  // Electron's `findNext` is inverted relative to its name: `true` begins a new search session, `false` steps through matches.
  const runFind = (query: string, forward = true, fresh = true) => {
    setFindQuery(query)
    if (!ready || !webview.current) return
    if (!query) {
      setFindMatch({ active: 0, total: 0 })
      try { webview.current.stopFindInPage('clearSelection') } catch { /* ignore */ }
      return
    }
    try { webview.current.findInPage(query, { forward, findNext: fresh }) } catch { /* ignore */ }
  }

  useEffect(() => { if (!useLogins.getState().loaded) void refreshLogins() }, [refreshLogins])
  useEffect(() => {
    const el = paneRef.current
    if (!el) return
    const measure = () => setPaneSize({ width: el.clientWidth, height: el.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const log = (level: ConsoleLine['level'], text: string) => setLogs(list => [...list.slice(-199), { level, text, at: Date.now() }])
  const fold = (value: boolean) => { setDockFolded(value); try { localStorage.setItem(DOCK_FOLD, value ? '1' : '0') } catch { /* fine */ } }
  const openSection = (next: DockSection) => {
    setSection(next)
    try { localStorage.setItem(DOCK_TAB, next) } catch { /* fine */ }
    if (dockFolded) fold(false)
  }

  const runCode = async (code: string) => {
    const wv = webview.current
    if (!wv) return
    try {
      let parsed = JSON.parse(String(await wv.executeJavaScript(consoleScript(code))))
      // A page whose policy forbids eval (GitHub, most dashboards): the code runs as part of the script, one expression or statements.
      if (!parsed.ok && /Content Security Policy|unsafe-eval/i.test(String(parsed.error))) {
        parsed = JSON.parse(String(await wv.executeJavaScript(inlineConsoleScript(code, 'expression')).catch(() => wv.executeJavaScript(inlineConsoleScript(code, 'statements')))))
      }
      log(parsed.ok ? 'info' : 'error', String(parsed.ok ? parsed.value : parsed.error).slice(0, 4000))
    } catch (error) { log('error', String((error as Error).message ?? error)) }
  }

  // The inspector is a separate window and writes nothing into the console: its count used to climb on every click.
  const inspect = async () => {
    const wv = webview.current
    if (!wv) return
    try {
      const opened = await window.shell.toggleDevTools(wv.getWebContentsId())
      window.dispatchEvent(new CustomEvent('hw:toast', { detail: opened ? 'Inspector opened' : 'Inspector closed' }))
    } catch (error) { window.dispatchEvent(new CustomEvent('hw:toast', { detail: `Inspector: ${ipcMessage(error)}` })) }
  }

  // Saving a page that is already somewhere in the tree moves it instead of duplicating it.
  const savePage = (parentId: string | null): boolean => {
    if (!pageUrl || pageUrl === 'about:blank') return false
    const found = nodes.find(n => n.kind === 'link' && bookmarkKey(n.url ?? '') === bookmarkKey(pageUrl))
    if (found) { if (parentId) moveBookmark(found.id, parentId); return false }
    return addLinkNode(parentId, tab.title ?? pageUrl, pageUrl)
  }

  const toggleStar = () => {
    if (!pageUrl || pageUrl === 'about:blank') return
    if (isBookmarked) {
      openSection('bookmarks')
      return
    }
    if (savePage(null)) {
      window.dispatchEvent(new CustomEvent('hw:toast', { detail: `Bookmarked ${tab.title || hostOf(pageUrl) || pageUrl}` }))
    }
  }

  // One explicit fill, done by the main process and guarded by the C1 script/login boundary:
  // refuses if the bridge scripted this page, checks the page's host in main, writes the password straight
  // into the guest page, and returns counts only. This window never holds the password.
  const fill = async (loginId: string) => {
    const wv = webview.current
    if (!wv) return
    try {
      const r = await guardLoginFill(id, wv, () => window.shell.logins.fill(loginId, wv.getWebContentsId()))
      setFilledUrl(pageUrl)
      log('info', `Filled ${r.username} on ${r.site}: ${r.user ? 'username' : 'no username field'}, ${r.passwords} password field${r.passwords === 1 ? '' : 's'}`)
    } catch (error) {
      log('error', `Not filled: ${ipcMessage(error)}`)
      window.dispatchEvent(new CustomEvent('hw:toast', { detail: `Not filled: ${ipcMessage(error)}` }))
    }
  }

  const saveLogin = async (input: { id?: string; site: string; username: string; password?: string }) => {
    const saved = await saveLoginToStore(input)
    log('info', `Saved a login for ${saved.site}`)
  }

  const handleImportCsv = async () => {
    const summary = await importCsv()
    if (summary && !summary.canceled) {
      window.dispatchEvent(new CustomEvent('hw:toast', { detail: `Imported ${summary.added} new and ${summary.updated} updated logins` }))
    }
  }

  const openBookmarkTab = (url: string, background = false, targetProfile?: BrowserProfile) => {
    if (/^file:/i.test(url)) { load(url); return }
    const prof = targetProfile ?? profile
    if (background) useTabs.getState().openWeb(url, true, false, undefined, prof)
    else useTabs.getState().openWeb(url, false, true, undefined, prof)
  }
  const switchProfile = (next: BrowserProfile) => {
    if (next === profile || mail) return
    initialSrc.current = pageUrl || 'about:blank'
    setReady(false)
    contentsIdRef.current = null
    setContentsId(null)
    setHoverUrl('')
    useTabs.getState().patchTab(id, { profile: next })
    window.dispatchEvent(new CustomEvent('hw:toast', { detail: `Switched tab to ${BROWSER_PROFILES[next].label} profile` }))
  }
  const openInProfile = (url: string, next: BrowserProfile) => {
    useTabs.getState().openWeb(url || 'about:blank', false, true, undefined, next)
  }

  const suggestions = useMemo(
    () => (mail ? [] : buildAddressSuggestions(field, history, nodes, 8)),
    [mail, field, history, nodes]
  )
  useEffect(() => {
    if (!suggestOpen) return
    updateSuggestRect()
    const close = () => { setSuggestOpen(false); setSuggestIdx(-1) }
    const onResize = () => updateSuggestRect()
    window.addEventListener('blur', close)
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('blur', close); window.removeEventListener('resize', onResize) }
  }, [suggestOpen, updateSuggestRect])
  useEffect(() => { if (!active) { setSuggestOpen(false); setSuggestIdx(-1) } }, [active])

  const go = (override?: string) => {
    const picked = override ?? (suggestOpen && suggestIdx >= 0 ? suggestions[suggestIdx]?.url : undefined)
    const target = picked ?? (field.trim() ? toUrl(field) : '')
    if (!target) return
    setSuggestOpen(false)
    setSuggestIdx(-1)
    load(target)
    input.current?.blur()
  }

  const icon = 'btn btn-quiet w-7 justify-center px-0'
  const signingIn = Boolean(mail?.signIn.test(pageUrl))
  const annotateDisabled = !ready || pageUrl === 'about:blank' || Boolean(failure)
  const showAutofillBar = !failure && !offer && hasPasswordForm && matching.length > 0 && dismissedAutofillUrl !== pageUrl && filledUrl !== pageUrl
  const activeFillLogin = matching.find(m => m.id === selectedFillId) ?? matching[0]

  const KeyMenu = (
    <Menu
      title="Saved logins for this page"
      tip={matching.length > 0
        ? `Fill one of ${matching.length} saved ${matching.length === 1 ? 'login' : 'logins'} for ${hostOf(pageUrl)}, or manage logins`
        : 'Manage saved logins or import a browser CSV export'}
      bare
      align="right"
      width={270}
      trigger={`${icon} relative ${matching.length > 0 ? '!text-ac' : ''}`}
      icon={
        <span className="relative inline-flex items-center justify-center">
          <KeyRound size={14} strokeWidth={1.5} />
          {matching.length > 0 ? <span className="absolute -right-1 -top-1 h-1.5 w-1.5 rounded-full bg-ac" /> : null}
        </span>
      }
    >
      {close => (
        <div className="py-1">
          {matching.length > 0 ? (
            <>
              <div className="px-3 py-1 text-xs text-tx3">Saved for {hostOf(pageUrl)}</div>
              {matching.map(l => (
                <button key={l.id} type="button" role="menuitem" className="menu-item" onClick={() => { close(); void fill(l.id) }}>
                  <Wand2 size={13} strokeWidth={1.5} className="shrink-0 text-ac" />
                  <span className="min-w-0 flex-1 truncate">{l.username}</span>
                  <span className="text-xs text-tx3">Fill</span>
                </button>
              ))}
              <div className="divider my-1" />
            </>
          ) : (
            <div className="px-3 py-1.5 text-xs text-tx3">No saved logins match this page</div>
          )}
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openSection('logins') }}>
            <KeyRound size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
            <span className="flex-1">Manage saved logins</span>
            <span className="num text-xs text-tx3">{logins.length}</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openSection('logins'); void handleImportCsv() }}>
            <Upload size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
            <span className="flex-1">Import browser CSV</span>
          </button>
        </div>
      )}
    </Menu>
  )

  // Prevent idle Tab Sleeping from unloading a background tab that holds queued Annotate comments.
  useEffect(() => {
    setTabSleepHold(id, annotate.pins.length > 0 || annotate.annotating)
    return () => setTabSleepHold(id, false)
  }, [id, annotate.pins.length, annotate.annotating])

  const otherProfile: BrowserProfile = profile === 'work' ? 'personal' : 'work'
  const profileMeta = BROWSER_PROFILES[profile]
  const ProfileMenu = (
    <Menu
      title={`Browser profile: ${profileMeta.label}`}
      tip={`${profileMeta.label} profile (${profileMeta.accounts}). Switch profile or open Google / Microsoft apps without signing out.`}
      bare
      align="left"
      width={296}
      trigger="btn btn-quiet h-7 shrink-0 gap-1.5 border border-ln-soft bg-bg2 px-2 text-xs"
      icon={
        <span className="inline-flex items-center gap-1.5" data-browser-profile={profile}>
          <span className={`h-2 w-2 shrink-0 rounded-full ${profile === 'personal' ? 'bg-ps' : 'bg-ac'}`} aria-hidden="true" />
          <span className="text-tx">{profileMeta.label}</span>
        </span>
      }
    >
      {close => (
        <div className="py-1">
          <div className="px-3 py-1">
            <div className="text-xs font-medium text-tx">{profileMeta.label} profile</div>
            <div className="num truncate text-xs text-tx3">{profileMeta.accounts}</div>
          </div>
          <div className="divider my-1" />
          {!mail ? (
            <>
              <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); switchProfile(otherProfile) }}>
                {otherProfile === 'personal' ? <User size={13} strokeWidth={1.5} className="shrink-0 text-ps" /> : <Building2 size={13} strokeWidth={1.5} className="shrink-0 text-ac" />}
                <span className="flex-1">Switch tab to {BROWSER_PROFILES[otherProfile].label}</span>
              </button>
              {pageUrl && pageUrl !== 'about:blank' ? (
                <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openInProfile(pageUrl, otherProfile) }}>
                  <ExternalLink size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
                  <span className="flex-1">Open this page in {BROWSER_PROFILES[otherProfile].label}</span>
                </button>
              ) : null}
              <div className="divider my-1" />
            </>
          ) : null}
          <div className="px-3 py-0.5 text-xs text-tx3">Work</div>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openMail('gmail-work') }}>
            <Mail size={13} strokeWidth={1.5} className="shrink-0 text-ac" />
            <span className="flex-1">Gmail (Work)</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openInProfile('https://calendar.google.com/', 'work') }}>
            <Calendar size={13} strokeWidth={1.5} className="shrink-0 text-ac" />
            <span className="flex-1">Calendar (Work)</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openMail('outlook') }}>
            <Mail size={13} strokeWidth={1.5} className="shrink-0 text-ac" />
            <span className="flex-1">Outlook / M365</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openInProfile('https://teams.microsoft.com/v2/', 'work') }}>
            <MessageSquare size={13} strokeWidth={1.5} className="shrink-0 text-ac" />
            <span className="flex-1">Microsoft Teams</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openInProfile('https://portal.azure.com/', 'work') }}>
            <Building2 size={13} strokeWidth={1.5} className="shrink-0 text-ac" />
            <span className="flex-1">Azure Portal</span>
          </button>
          <div className="divider my-1" />
          <div className="px-3 py-0.5 text-xs text-tx3">Personal</div>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openMail('gmail') }}>
            <Mail size={13} strokeWidth={1.5} className="shrink-0 text-ps" />
            <span className="flex-1">Gmail (Personal)</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openInProfile('https://calendar.google.com/', 'personal') }}>
            <Calendar size={13} strokeWidth={1.5} className="shrink-0 text-ps" />
            <span className="flex-1">Calendar (Personal)</span>
          </button>
        </div>
      )}
    </Menu>
  )

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-sb">
      {mail ? (
        <div className="flex h-9 shrink-0 items-center gap-1.5 px-2 text-xs text-tx3">
          {ProfileMenu}
          <span className="label shrink-0">{mail.label}</span>
          <span className={`min-w-0 flex-1 truncate ${signingIn ? 'text-ng' : 'text-tx2'}`}>{signingIn ? mail.note : tab.title || pageUrl}</span>
          {signingIn ? <LogIn size={12} strokeWidth={1.5} className="shrink-0 text-ng" /> : null}
          {zoomPct !== 100 ? (
            <button
              type="button"
              data-zoom-badge
              className="btn btn-quiet num !h-6 shrink-0 border border-ln bg-sf2 !px-2 text-xs font-medium text-tx hover:bg-sf3"
              title="Page magnification. Click to reset to 100% (Ctrl+0), or hold Alt + mouse scroll to zoom."
              onClick={() => applyZoom('reset')}
            >
              {zoomPct}%
            </button>
          ) : null}
          {KeyMenu}
          <AnnotateControls annotate={annotate} disabled={annotateDisabled} compact />
          {isLoading ? (
            <button className={icon} aria-label="Stop loading" title="Stop loading this page" onClick={stopLoading}><X size={14} strokeWidth={1.5} /></button>
          ) : (
            <button className={icon} aria-label="Reload" title={ready || Boolean(failure) ? 'Reload this page' : 'The page is not ready yet: wait for it to load'} disabled={!ready && !failure} onClick={reloadPage}><RotateCw size={14} strokeWidth={1.5} /></button>
          )}
          <button className={icon} aria-label="Open in the browser" title="Open this page in your default browser" onClick={() => void window.shell.openUrl(pageUrl)}><ExternalLink size={14} strokeWidth={1.5} /></button>
        </div>
      ) : (
        <div className="flex h-9 shrink-0 items-center gap-1 px-2">
          <button className={icon} aria-label="Back" title={!ready ? 'The page is not ready yet: wait for it to load' : nav.back ? 'Go back to the previous page' : 'There is no earlier page in this tab'} disabled={!ready || !nav.back} onClick={() => ready && goBackPage()}><ArrowLeft size={14} strokeWidth={1.5} /></button>
          <button className={icon} aria-label="Forward" title={!ready ? 'The page is not ready yet: wait for it to load' : nav.forward ? 'Go forward to the next page' : 'There is no later page: go back first'} disabled={!ready || !nav.forward} onClick={() => ready && webview.current?.goForward()}><ArrowRight size={14} strokeWidth={1.5} /></button>
          {isLoading ? (
            <button className={icon} aria-label="Stop loading" title="Stop loading this page" onClick={stopLoading}><X size={14} strokeWidth={1.5} /></button>
          ) : (
            <button className={icon} aria-label="Reload" title={ready || Boolean(failure) ? 'Reload this page' : 'The page is not ready yet: wait for it to load'} disabled={!ready && !failure} onClick={reloadPage}><RotateCw size={14} strokeWidth={1.5} /></button>
          )}
          {ProfileMenu}
          <input
            ref={input}
            className="input h-7 min-w-0 flex-1 py-0 text-sm"
            aria-label="Address"
            aria-autocomplete="list"
            aria-expanded={suggestOpen && suggestions.length > 0}
            placeholder="Search or enter address"
            spellCheck={false}
            value={field}
            onFocus={e => { e.currentTarget.select() }}
            onClick={() => { if (!suggestOpen && (field.trim() || suggestions.length > 0)) openSuggestions() }}
            onBlur={() => { setSuggestOpen(false); setSuggestIdx(-1) }}
            onChange={e => {
              setField(e.target.value)
              updateSuggestRect()
              setSuggestOpen(true)
              setSuggestIdx(-1)
            }}
            onKeyDown={e => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                if (!suggestOpen) { openSuggestions(); if (suggestions.length > 0) setSuggestIdx(0) }
                else if (suggestions.length > 0) setSuggestIdx(i => (i + 1) % suggestions.length)
              } else if (e.key === 'ArrowUp') {
                if (!suggestOpen || suggestions.length === 0) return
                e.preventDefault()
                setSuggestIdx(i => (i <= 0 ? suggestions.length - 1 : i - 1))
              } else if (e.key === 'Tab' && suggestOpen && suggestions.length > 0) {
                const chosen = suggestions[suggestIdx >= 0 ? suggestIdx : 0]
                if (chosen && chosen.kind !== 'search') {
                  e.preventDefault()
                  setField(chosen.url)
                  setSuggestIdx(-1)
                }
              } else if (e.key === 'Escape') {
                if (suggestOpen) { e.preventDefault(); setSuggestOpen(false); setSuggestIdx(-1) }
              } else if (e.key === 'Enter') {
                e.preventDefault()
                go()
              }
            }}
          />
          {suggestOpen && suggestRect && suggestions.length > 0 ? createPortal(
            <div
              role="listbox"
              aria-label="Address suggestions"
              data-address-suggestions
              className="menu-panel no-drag fixed z-[108] max-h-[340px] overflow-y-auto py-1"
              style={{ left: suggestRect.left, top: suggestRect.top, width: suggestRect.width }}
              onMouseDown={e => e.preventDefault()}
            >
              {suggestions.map((item, idx) => {
                const selected = idx === suggestIdx
                return (
                  <button
                    key={`${item.kind}:${item.url}:${idx}`}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`menu-item w-full gap-2.5 ${selected ? 'bg-sf3 text-tx' : ''}`}
                    onMouseEnter={() => setSuggestIdx(idx)}
                    onClick={() => go(item.url)}
                  >
                    {item.kind === 'bookmark' ? <Star size={13} strokeWidth={1.5} className="shrink-0 text-ac" />
                      : item.kind === 'history' ? <Clock size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
                        : item.kind === 'search' ? <Search size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
                          : <Globe size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />}
                    <span className="min-w-0 flex-1 truncate text-left text-sm text-tx">{item.title}</span>
                    {item.kind !== 'search' ? (
                      <span className="num max-w-[48%] shrink-0 truncate text-xs text-tx3">{item.url.replace(/^https?:\/\//i, '')}</span>
                    ) : null}
                  </button>
                )
              })}
            </div>,
            document.body
          ) : null}
          {zoomPct !== 100 ? (
            <button
              type="button"
              data-zoom-badge
              className="btn btn-quiet num !h-6 shrink-0 border border-ln bg-sf2 !px-2 text-xs font-medium text-tx hover:bg-sf3"
              title="Page magnification. Click to reset to 100% (Ctrl+0), or hold Alt + mouse scroll to zoom."
              onClick={() => applyZoom('reset')}
            >
              {zoomPct}%
            </button>
          ) : null}
          <button
            type="button"
            className={`${icon} ${isBookmarked ? '!text-ac' : ''}`}
            aria-label={isBookmarked ? 'Open bookmarks for this page' : 'Bookmark this page'}
            title={!pageUrl || pageUrl === 'about:blank' ? 'Open a web page first to bookmark it' : isBookmarked ? 'This page is bookmarked. Open the bookmarks drawer' : 'Bookmark this page'}
            disabled={!pageUrl || pageUrl === 'about:blank'}
            onClick={toggleStar}
          >
            <Star size={14} strokeWidth={1.5} className={isBookmarked ? 'fill-current' : ''} />
          </button>
          <button type="button" className={icon} aria-label="Open the Downloads folder" title="Open the Downloads folder" onClick={() => void window.files.openDownloads().catch(() => {})}>
            <FolderDown size={14} strokeWidth={1.5} />
          </button>
          {KeyMenu}
          {/* Annotate hands its pins to a conversation's message field; from a browser window of its own they go to the Workstation window's (useAnnotate). */}
          <AnnotateControls annotate={annotate} disabled={annotateDisabled} compact={paneSize.width > 0 && paneSize.width < 640} />
        </div>
      )}

      {/* Mount BookmarksBar only on the active tab so hidden background tabs do not keep thousands of duplicate bookmark DOM nodes alive. */}
      {!mail && barVisible && active ? (
        <BookmarksBar
          nodes={nodes}
          pageUrl={pageUrl}
          onOpen={url => openBookmarkTab(url, false)}
          onOpenNewTab={url => openBookmarkTab(url, true)}
          onOpenCurrentTab={load}
          onAddLink={savePage}
          onAddFolder={addFolder}
          onRename={renameBookmark}
          onRemove={removeBookmark}
          onMove={moveBookmark}
          onHide={() => setBarVisible(false)}
        />
      ) : null}

      {offer ? (
        <div data-login-offer={offer.kind} className="flex shrink-0 items-center gap-2 border-t border-ln-soft bg-bg2 px-3 py-1.5 text-xs">
          <KeyRound size={14} strokeWidth={1.5} className="shrink-0 text-ac" />
          <span className="text-tx">
            {offer.kind === 'update'
              ? <>Update saved password for <span className="font-medium">{offer.username}</span> on <span className="font-medium">{offer.site}</span>?</>
              : <>Save login on <span className="font-medium">{offer.site}</span>?</>}
          </span>
          {offer.kind === 'save' ? (
            <input
              className="input h-6 w-44 py-0 text-xs"
              aria-label="Username to save"
              placeholder="Username or email"
              value={offerUsername}
              onChange={e => setOfferUsername(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && offerUsername.trim()) void respondOffer(offer.offerId, 'accept', offerUsername.trim()) }}
            />
          ) : null}
          <span className="flex-1" />
          <button
            type="button"
            className="btn btn-primary !h-6 px-2.5 text-xs"
            disabled={offer.kind === 'save' && !offerUsername.trim()}
            onClick={() => void respondOffer(offer.offerId, 'accept', offer.kind === 'save' ? offerUsername.trim() : undefined)}
          >
            {offer.kind === 'update' ? 'Update' : 'Save'}
          </button>
          {offer.kind === 'save' ? (
            <button type="button" className="btn btn-quiet !h-6 px-2 text-xs" title={`Stop asking to save logins on ${offer.site}`} onClick={() => void respondOffer(offer.offerId, 'never')}>
              Never
            </button>
          ) : null}
          <button type="button" className="icon-btn !h-6 !w-6" aria-label="Dismiss save login prompt" title="Dismiss this login prompt for now" onClick={() => void respondOffer(offer.offerId, 'dismiss')}>
            <X size={13} strokeWidth={1.5} />
          </button>
        </div>
      ) : showAutofillBar && activeFillLogin ? (
        <div data-login-autofill className="flex shrink-0 items-center gap-2 border-t border-ln-soft bg-bg2 px-3 py-1.5 text-xs">
          <KeyRound size={14} strokeWidth={1.5} className="shrink-0 text-ac" />
          <span className="min-w-0 truncate text-tx2">
            Saved login for <span className="text-tx">{hostOf(pageUrl)}</span>
            {matching.length === 1 ? <> ({activeFillLogin.username})</> : null}
          </span>
          {matching.length > 1 ? (
            <div className="w-[200px] shrink-0">
              <GlassSelect
                label="Choose saved account"
                value={activeFillLogin.id}
                onChange={setSelectedFillId}
                className="!h-6 !py-0 !text-xs"
                options={matching.map(m => ({ value: m.id, label: m.username }))}
              />
            </div>
          ) : null}
          <span className="flex-1" />
          <button type="button" className="btn btn-primary !h-6 px-2.5 text-xs" onClick={() => void fill(activeFillLogin.id)}>
            <Wand2 size={12} strokeWidth={1.5} />Fill login
          </button>
          <button type="button" className="icon-btn !h-6 !w-6" aria-label="Dismiss autofill bar" title="Dismiss autofill for this page" onClick={() => setDismissedAutofillUrl(pageUrl)}>
            <X size={13} strokeWidth={1.5} />
          </button>
        </div>
      ) : null}

      <div className="divider" />
      <div
        ref={paneRef}
        className="relative flex min-h-0 flex-1 flex-col"
        onWheel={e => {
          if (!e.altKey || e.ctrlKey || e.metaKey || e.deltaY === 0) return
          e.preventDefault()
          applyZoom(e.deltaY < 0 ? 'in' : 'out')
        }}
      >
        {/* `allowpopups` lets Blink forward `target="_blank"` and `window.open` to main's `setWindowOpenHandler` (which opens links in a new Canvas tab and hardens OAuth popups in the opener's profile). */}
        <webview key={partition} ref={webview} src={initialSrc.current} partition={partition} allowpopups={'true' as unknown as boolean} className="min-h-0 flex-1" data-tab-id={id} />
        {!failure && isLoading && (!hasPage || showLoader) ? (
          <div
            data-page-loader={showLoader ? 'visible' : 'pending'}
            role={showLoader ? 'status' : undefined}
            aria-live={showLoader ? 'polite' : undefined}
            className={hasPage
              ? 'scrim absolute inset-0 z-20 flex flex-col items-center overflow-y-auto p-6'
              : 'absolute inset-0 z-20 flex flex-col items-center overflow-y-auto bg-bg p-6 text-center'}
          >
            {showLoader ? (
              <div className={hasPage
                ? 'glass my-auto flex w-full max-w-sm flex-col items-center gap-3 rounded-lg px-7 py-6 text-center'
                : 'my-auto flex w-full max-w-md flex-col items-center gap-3 text-center'}
              >
                {active ? <Orb loop="vortex" size={hasPage ? 104 : 136} speed={1} /> : null}
                <div className="flex max-w-full flex-col items-center gap-1">
                  <p className="text-base font-medium text-tx">
                    {retrying
                      ? (loadLabelHost(loadingUrl) ? `Retrying ${loadLabelHost(loadingUrl)}` : 'Retrying page')
                      : (loadLabelHost(loadingUrl) ? `Loading ${loadLabelHost(loadingUrl)}` : 'Loading page')}
                  </p>
                  {retrying ? (
                    <p className="text-sm text-ng">
                      Temporary error ({retrying.reason}). Automatic retry {retrying.attempt} of {retrying.max}…
                    </p>
                  ) : slowLoad ? (
                    <p className="text-sm text-ng">Still waiting for a response. You can keep waiting, reload, or stop.</p>
                  ) : null}
                  {loadingUrl ? (
                    <p className="num max-w-full truncate text-xs text-tx2" title={loadingUrl}>{loadingUrl}</p>
                  ) : null}
                </div>
                <div className="mt-1 flex items-center justify-center gap-2">
                  {retrying || slowLoad ? (
                    <button type="button" className="btn btn-primary" onClick={reloadPage}>
                      <RotateCw size={14} strokeWidth={1.5} />{retrying ? 'Retry now' : 'Reload'}
                    </button>
                  ) : null}
                  <button type="button" className="btn btn-secondary" onClick={stopLoading}>
                    <X size={14} strokeWidth={1.5} />Stop
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
        {failure ? (
          <div
            data-page-error={failure.kind}
            role="alert"
            className="absolute inset-0 z-20 flex flex-col items-center overflow-y-auto bg-bg p-6 text-center"
          >
            <div className="card my-auto flex w-full max-w-md flex-col items-center gap-3 border border-ln-soft p-6 text-center">
              <span className="flex h-11 w-11 items-center justify-center rounded-md bg-rks text-rk" aria-hidden="true">
                <AlertTriangle size={20} strokeWidth={1.6} />
              </span>
              <div className="flex max-w-full flex-col items-center gap-1.5">
                <h2 className="text-md font-semibold text-tx">{failure.title}</h2>
                <p className="text-sm text-tx2">{failure.detail}</p>
              </div>
              {isNavigablePageUrl(failure.url) || failure.code ? (
                <div className="flex w-full flex-col items-center gap-1 rounded bg-bg2 px-3 py-2 text-xs">
                  {isNavigablePageUrl(failure.url) ? (
                    <span className="num max-w-full truncate text-tx" title={failure.url}>{failure.url}</span>
                  ) : null}
                  {failure.code ? (
                    <span className="num text-rk">{failure.code}</span>
                  ) : null}
                </div>
              ) : null}
              <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                <button type="button" className="btn btn-primary" onClick={reloadPage}>
                  <RotateCw size={14} strokeWidth={1.5} />
                  {failure.kind === 'crash' ? 'Reload' : 'Try again'}
                </button>
                {nav.back ? (
                  <button type="button" className="btn btn-secondary" onClick={goBackPage}>
                    <ArrowLeft size={14} strokeWidth={1.5} />Go back
                  </button>
                ) : null}
                {isNavigablePageUrl(failure.url) ? (
                  <button type="button" className="btn btn-quiet" onClick={() => void window.shell.openUrl(failure.url)}>
                    <ExternalLink size={14} strokeWidth={1.5} />Open in browser
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
        {zoomHud ? (
          <div
            data-zoom-hud
            role="status"
            aria-live="polite"
            className="zoom-hud glass-menu absolute right-3 top-2 z-30 text-xs"
            onMouseEnter={() => { zoomHover.current = true; if (zoomTimer.current) clearTimeout(zoomTimer.current) }}
            onMouseLeave={() => { zoomHover.current = false; scheduleZoomHide() }}
          >
            <span className="num min-w-[42px] font-medium text-tx">{zoomPct}%</span>
            <button type="button" className="icon-btn !h-6 !w-6" aria-label="Zoom out" title="Zoom out (Alt+Scroll down or Ctrl+-)" onClick={() => applyZoom('out')}><Minus size={12} strokeWidth={1.6} /></button>
            <button type="button" className="icon-btn !h-6 !w-6" aria-label="Zoom in" title="Zoom in (Alt+Scroll up or Ctrl+=)" onClick={() => applyZoom('in')}><Plus size={12} strokeWidth={1.6} /></button>
            {zoomPct !== 100 ? (
              <button type="button" className="btn btn-secondary !h-6 !px-2 text-xs" title="Reset magnification to 100% (Ctrl+0)" onClick={() => applyZoom('reset')}>Reset</button>
            ) : null}
          </div>
        ) : null}
        {findOpen ? (
          <div data-find-bar className="glass-menu absolute right-3 top-2 z-30 flex items-center gap-1 rounded-lg px-2 py-1.5">
            <Search size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
            <input
              ref={findInput}
              className="input h-6 w-48 py-0 text-xs"
              aria-label="Find in page"
              placeholder="Find in page"
              value={findQuery}
              onChange={e => runFind(e.target.value, true, true)}
              onKeyDown={e => {
                if (e.key === 'Escape') { e.preventDefault(); closeFind() }
                if (e.key === 'Enter' && findQuery) { e.preventDefault(); runFind(findQuery, !e.shiftKey, false) }
              }}
            />
            {findQuery ? <span className="num px-1 text-xs text-tx3">{findMatch.total > 0 ? `${findMatch.active}/${findMatch.total}` : '0/0'}</span> : null}
            <button type="button" className="icon-btn !h-6 !w-6" aria-label="Previous match" title="Jump to previous match (Shift+Enter)" disabled={!findQuery} onClick={() => runFind(findQuery, false, false)}><ChevronUp size={13} strokeWidth={1.5} /></button>
            <button type="button" className="icon-btn !h-6 !w-6" aria-label="Next match" title="Jump to next match (Enter)" disabled={!findQuery} onClick={() => runFind(findQuery, true, false)}><ChevronDown size={13} strokeWidth={1.5} /></button>
            <button type="button" className="icon-btn !h-6 !w-6" aria-label="Close find bar" title="Close find in page (Esc)" onClick={closeFind}><X size={13} strokeWidth={1.5} /></button>
          </div>
        ) : null}
        {annotate.draft ? (
          <AnnotateCard
            draft={annotate.draft}
            number={annotate.draftNumber}
            note={annotate.draftNote}
            paneSize={paneSize}
            onChange={annotate.setDraftNote}
            onSave={andFlush => void annotate.saveDraft(andFlush)}
            onCancel={() => void annotate.cancelDraft()}
          />
        ) : null}
        {leaveAsk ? (
          <Modal
            title="Leave this page?"
            subtitle="Unsaved text"
            ariaLabel="Leave this page?"
            icon={<AlertTriangle size={15} strokeWidth={1.6} />}
            scrimClass="absolute inset-0 z-40"
            widthClass="w-[min(410px,92%)]"
            onClose={stayOnPage}
            footer={
              <>
                <button type="button" className="btn btn-secondary" autoFocus onClick={stayOnPage}>Stay</button>
                <button type="button" className="btn btn-danger" onClick={() => repeatLeaveRef.current(leaveAsk)}>Leave</button>
              </>
            }
          >
            <p className="text-tx2">Your text on this page will be lost if you leave.{leaveAsk.again ? ' Press Leave, then press the button on the page again.' : ''}</p>
          </Modal>
        ) : null}
        {agentControlling ? (
          <div
            data-agent-blocker
            role="presentation"
            className="canvas-agent-shield absolute inset-0 z-20 flex flex-col items-center justify-center p-4"
            onMouseDown={e => { e.preventDefault(); e.stopPropagation() }}
            onClick={e => { e.preventDefault(); e.stopPropagation(); setTakeoverPrompt(true) }}
            onContextMenu={e => { e.preventDefault(); e.stopPropagation(); setTakeoverPrompt(true) }}
          >
            <div
              data-agent-banner
              role="status"
              aria-live="polite"
              className="glass-menu absolute left-1/2 top-2.5 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full px-3 py-1 text-xs"
              onMouseDown={e => e.stopPropagation()}
              onClick={e => e.stopPropagation()}
            >
              <span className="canvas-tab-bot-active inline-flex text-[color:var(--g-new)]" aria-hidden="true">
                <Bot size={13} strokeWidth={1.75} />
              </span>
              <span className="font-medium text-tx">Hermes is controlling this tab</span>
              <button
                type="button"
                className="btn btn-primary !h-6 !px-2.5 text-xs"
                onClick={() => { setTakeoverPrompt(false); takeOverTab(id) }}
              >
                <Hand size={12} strokeWidth={1.7} />Take over
              </button>
            </div>
            {takeoverPrompt ? (
              <div
                data-agent-takeover-prompt
                role="dialog"
                aria-modal="true"
                aria-label="Hermes is controlling this tab"
                className="glass-menu z-30 flex w-full max-w-sm flex-col items-center gap-3 rounded-lg p-5 text-center"
                onMouseDown={e => e.stopPropagation()}
                onClick={e => e.stopPropagation()}
              >
                <span className="canvas-tab-bot-active flex h-10 w-10 items-center justify-center rounded-full bg-bg2 text-[color:var(--g-new)]" aria-hidden="true">
                  <Bot size={20} strokeWidth={1.75} />
                </span>
                <div className="flex flex-col gap-1">
                  <h2 className="text-sm font-semibold text-tx">Hermes is controlling this tab</h2>
                  <p className="text-xs text-tx2">
                    Clicking this page can interrupt the agent&apos;s active steps. Take over to stop Hermes from using this tab.
                  </p>
                </div>
                <div className="flex items-center justify-center gap-2">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => { setTakeoverPrompt(false); takeOverTab(id) }}
                  >
                    <Hand size={14} strokeWidth={1.6} />Take over
                  </button>
                  <button
                    type="button"
                    className="btn btn-quiet"
                    onClick={() => setTakeoverPrompt(false)}
                  >
                    Let Hermes continue
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      {/* Mount BrowserDock only on the active tab so hidden background tabs do not retain duplicate bookmark/history DOM trees. */}
      {active ? (
        <BrowserDock
          folded={dockFolded} onFold={fold} section={section}
          onSection={openSection}
          page={{ title: tab.title ?? '', url: pageUrl }}
          height={dockHeight} onHeight={resizeDock}
          nodes={nodes} onAddFolder={addFolder} onAddLink={savePage}
          onRename={renameBookmark} onRemove={removeBookmark} onMove={moveBookmark} onToggleOpen={toggleFolder}
          bookmarksBarVisible={mail ? undefined : barVisible} onToggleBookmarksBar={mail ? undefined : () => toggleBar()}
          onOpen={load}
          onOpenBookmark={openBookmarkTab}
          logs={logs} onRun={runCode} onClear={() => setLogs([])}
          logins={logins} neverSave={neverSave} importing={importing} lastImport={lastImport}
          onClearImport={clearImportSummary} onImportCsv={handleImportCsv}
          onFill={fill} onSaveLogin={saveLogin} onRemoveLogin={removeLogin} onRemoveNeverSave={removeNeverSave}
          history={history} onRemoveHistory={removeHistory} onRemoveDuplicateHistory={removeDuplicateHistory} onClearHistory={clearHistory}
          downloads={downloads} onOpenFile={openFile} onRevealFile={p => void window.files.reveal(p).catch(() => {})}
          onRemoveDownload={removeDownload} onClearDownloads={clearDownloads}
          onInspect={inspect} loginError={loginError}
          hoverUrl={hoverUrl}
          profile={profile}
          onSwitchProfile={mail ? undefined : switchProfile}
          onOpenInProfile={openInProfile}
        />
      ) : null}
    </div>
  )
}
