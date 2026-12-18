import { useEffect } from 'react'
import { cleanPopoutTab, type RemoteTab } from '../shared/popout'
import { opensBehind } from './shell/signals'
import { Toast } from './shell/Toast'
import './ui/appearance'
import { BrowserPrompts } from './ui/BrowserPrompts'
import { ErrorBoundary } from './ui/ErrorBoundary'
import { PageMenu } from './ui/PageMenu'
import { SpellMenu } from './ui/SpellMenu'
import { Tooltips } from './ui/Tooltips'
import { handleFarRequest } from './viewport/bridgeHost'
import { watchDownloads } from './viewport/downloadNotice'
import { watchLoginEvents } from './viewport/logins'
import { POPOUT_SLOT, tabTitle, useTabs } from './viewport/useTabs'
import { Viewport } from './viewport/Viewport'
import { subscribeViewState, viewStateFor, webviewFor } from './viewport/webviews'

function applyPopoutMultiTabs(rawTabs: unknown[], rawActiveIndex: number): boolean {
  const valid = rawTabs.map(cleanPopoutTab).filter((t): t is NonNullable<typeof t> => Boolean(t))
  if (valid.length === 0) return false
  // Reset this slot's stored tabs cleanly to the loadout window's exact saved tab list and order.
  useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {}, fresh: {}, rev: {}, owner: {}, warm: {} })
  const createdIds: string[] = []
  for (const tab of valid) {
    const id = tab.kind === 'web'
      ? useTabs.getState().openWeb(tab.url, true, true, tab.id, tab.profile)
      : tab.kind === 'mail'
        ? useTabs.getState().openMail(tab.account, true, tab.id)
        : useTabs.getState().openFile(tab.path, true, tab.id ?? crypto.randomUUID())
    if (tab.kind !== 'file' && (tab.title || tab.favicon)) useTabs.getState().patchTab(id, { ...(tab.title ? { title: tab.title } : {}), ...(tab.favicon ? { favicon: tab.favicon } : {}) })
    if (tab.owner) useTabs.getState().own(id, tab.owner)
    createdIds.push(id)
  }
  const activeIdx = Number.isInteger(rawActiveIndex) && rawActiveIndex >= 0 && rawActiveIndex < createdIds.length ? rawActiveIndex : 0
  if (createdIds[activeIdx]) useTabs.getState().activate(createdIds[activeIdx])
  return true
}

let pendingIpcInit = false

// A new popout window starts with the tab it was opened for (browser or file, or an empty tab); a window that came back at the app's start has
// the tabs its slot stored. The address then keeps only the slot, so a reload of this window does not open the first tab again.
if (POPOUT_SLOT) {
  const query = new URLSearchParams(location.search)
  if (query.get('fresh') === '1') {
    const tabs = useTabs.getState()
    const rawMulti = query.get('tabs')
    let openedMulti = false
    if (query.get('init') === '1') {
      pendingIpcInit = true
      openedMulti = true
    } else if (rawMulti) {
      try {
        const parsed = JSON.parse(rawMulti)
        if (Array.isArray(parsed)) openedMulti = applyPopoutMultiTabs(parsed, Number(query.get('activeIndex') ?? 0))
      } catch { /* fall through to single-tab boot */ }
    }
    if (!openedMulti) {
      let tab: ReturnType<typeof cleanPopoutTab> = null
      try { tab = cleanPopoutTab(JSON.parse(query.get('tab') ?? 'null')) } catch { /* an empty tab then */ }
      const id = !tab
        ? tabs.openWeb('about:blank')
        : tab.kind === 'web'
          ? tabs.openWeb(tab.url, false, true, tab.id, tab.profile)
          : tab.kind === 'mail'
            ? tabs.openMail(tab.account, false, tab.id)
            : tabs.openFile(tab.path, false, tab.id ?? crypto.randomUUID())
      if (tab && tab.kind !== 'file' && (tab.title || tab.favicon)) tabs.patchTab(id, { ...(tab.title ? { title: tab.title } : {}), ...(tab.favicon ? { favicon: tab.favicon } : {}) })
      if (tab?.owner) tabs.own(id, tab.owner)
    }
    history.replaceState(null, '', `${location.pathname}?popout=${POPOUT_SLOT}`)
  }
}

/** This window's tabs (web, mail, and popped-out files) as the Workstation window is told of them: what names a tab to Hermes, nothing typed into a page. */
const reported = (): RemoteTab[] => {
  const state = useTabs.getState()
  const out: RemoteTab[] = []
  for (const t of state.tabs) {
    const owner = state.owner[t.id]
    if (t.kind === 'web') out.push({ id: t.id, kind: 'web', url: t.url || 'about:blank', title: t.title, active: t.id === state.active, ...(owner ? { owner } : {}), ...(t.profile === 'personal' ? { profile: t.profile } : {}) })
    else if (t.kind === 'mail') out.push({ id: t.id, kind: 'mail', account: t.account, url: t.url, title: t.title, active: t.id === state.active, ...(owner ? { owner } : {}), ...(t.profile === 'personal' ? { profile: t.profile } : {}) })
    else if (t.kind === 'file') {
      const viewNote = viewStateFor(t.id)?.note
      out.push({
        id: t.id, kind: 'file', path: t.path, title: tabTitle(t), active: t.id === state.active,
        ...(owner ? { owner } : {}), ...(viewNote ? { viewNote } : {}), ...(state.dirty[t.id] ? { dirty: true } : {})
      })
    }
  }
  return out
}

/** A popped-out window of its own (revisions 51 & 99): the canvas's tab strip with browser and file tabs and nothing else. No conversation and no
 *  gateway feed here. Its tabs are still Hermes's: it tells the Workstation window what they are (including live slide/sheet state), and acts on one
 *  of them when that window asks for Hermes; comments made on a page here go to that window's message field. */
export function PopoutApp() {
  // Large multi-tab loadouts deliver their initial tabs via one-shot IPC instead of the URL query string.
  useEffect(() => {
    if (!pendingIpcInit) return
    pendingIpcInit = false
    void window.shell.popout.takeInit?.().then(init => {
      if (init && Array.isArray(init.tabs) && applyPopoutMultiTabs(init.tabs, init.activeIndex)) return
      if (useTabs.getState().tabs.every(t => t.kind === 'graph')) useTabs.getState().openWeb('about:blank')
    }).catch(() => {
      if (useTabs.getState().tabs.every(t => t.kind === 'graph')) useTabs.getState().openWeb('about:blank')
    })
  }, [])

  // The tabs are reported at the start, on store change, and whenever a file viewer reports a new slide/sheet viewState; the same list is not sent twice.
  useEffect(() => {
    let last = ''
    const tell = () => { const list = reported(); const text = JSON.stringify(list); if (text !== last) { last = text; window.shell.popout.tabs(list) } }
    tell()
    const offTabs = useTabs.subscribe(tell)
    const offView = subscribeViewState(tell)
    return () => { offTabs(); offView() }
  }, [])
  useEffect(() => window.shell.popout.onAsk(request => handleFarRequest({ id: '', action: request.action, args: request.args })), [])
  // A tab dragged from the Workstation canvas or another floating window merges into this window.
  useEffect(() => window.shell.popout.onReceiveTab?.(transfer => {
    useTabs.getState().receiveTab(transfer.tab, transfer.insertIndex)
  }) ?? (() => {}), [])
  // A link that asks for a new tab opens it in this window.
  useEffect(() => window.shell.onBrowserOpenTab(request => {
    let inView: number | undefined
    try { inView = webviewFor(useTabs.getState().active)?.getWebContentsId() } catch { /* not attached yet */ }
    useTabs.getState().openWeb(request.url, opensBehind(request, inView), request.always === true, undefined, request.profile)
  }), [])
  useEffect(() => watchLoginEvents(), [])
  // A download started in this window says so here (and is listed in every window: the list is shared).
  useEffect(() => watchDownloads(), [])
  // The taskbar and Alt+Tab name the window by the tab in view.
  const title = useTabs(s => { const tab = s.tabs.find(t => t.id === s.active); return tab && tab.kind !== 'graph' ? tabTitle(tab) : '' })
  useEffect(() => { document.title = title ? `${title} - Hermes Workstation` : 'Hermes Workstation browser' }, [title])
  return (
    <div className="flex h-full flex-col bg-bg">
      {/* No boundary of its own: the strip holds the window's buttons, so a render error goes to the root boundary, whose fallback draws them (main.tsx). */}
      <Viewport graph={null} popout />
      <ErrorBoundary name="Notices" quiet><Toast /></ErrorBoundary>
      <ErrorBoundary name="Browser prompts" quiet><BrowserPrompts /></ErrorBoundary>
      <ErrorBoundary name="Spelling menu" quiet><SpellMenu /></ErrorBoundary>
      <ErrorBoundary name="Page menu" quiet><PageMenu /></ErrorBoundary>
      <ErrorBoundary name="Tooltips" quiet><Tooltips /></ErrorBoundary>
    </div>
  )
}
