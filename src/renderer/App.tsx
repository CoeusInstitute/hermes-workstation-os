import { ChevronDown, ChevronUp } from 'lucide-react'
import { Suspense, lazy, useEffect, useState } from 'react'
import { Maintenance } from './backend/Maintenance'
import { useOps, watchOps } from './backend/ops'
import { Composer } from './chat/Composer'
import { focusCompose } from './chat/ChatContext'
import { BackgroundWork } from './chat/BackgroundWork'
import { useModelCatalog } from './chat/ModelMenus'
import { useSlashCatalog } from './chat/slashCatalog'
import { StandingWork } from './chat/StandingWork'
import { watchStreamDeck } from './chat/streamdeck'
import { VoiceControlOverlay } from './chat/VoiceControlOverlay'
import { watchVoiceControl } from './chat/voiceControlEngine'
import { RapidAskWindow } from './chat/RapidAskWindow'
import { ExplorerWindows } from './explorer/Explorer'
import { explorerLine } from './explorer/explorerBridge'
import { FilePickers } from './explorer/FilePicker'
import { revealFolder } from './explorer/useExplorer'
import { useRapidAsk } from './chat/useRapidAsk'
import { SubAgentWindow } from './context/SubAgentWindow'
import { CronPanel } from './cron/CronPanel'
import { Palette, usePalette } from './palette/Palette'
import { PLUGINS_CHANGED, invalidatePluginCatalogCache } from './plugins/registry'
import { watchNotifications } from './shell/notifications'
import { Toast } from './shell/Toast'
import { clearSessionTakeovers, handleBridgeRequest, pilotTabs, releaseSessionAgentUse, setRemoteTabs } from './viewport/bridgeHost'
import { knownSites } from './viewport/sites'
import { stageAnnotations } from './viewport/useAnnotate'
import { Transcript } from './chat/Transcript'
import { workstationTag } from './chat/transcriptLogic'
import { setWorkstationTagBuilder, useChat } from './chat/useChat'
import { coalesceDeltas } from './chat/coalesce'
import { closePreview, deliverEvent, liveStores, openBeside, openPreview, routeSelection, watchPanes } from './chat/panes'
import { StatusBlock } from './context/StatusBlock'
import { useStatusPanel } from './context/statusPanel'
import { useGraphActivity } from './graph/activity'
import { touches } from './graph/touches'
import { SessionTabs } from './sessions/SessionTabs'
import { Sidebar } from './sessions/Sidebar'
import { useSessions } from './sessions/useSessions'
import { useInstances, watchInstances } from './sessions/useInstances'
import { resetWatch, watchEvent } from './sessions/watch'
import { useSettings } from './settings/useSettings'
import { BrowserPrompts } from './ui/BrowserPrompts'
import { ErrorBoundary } from './ui/ErrorBoundary'
import { askInChat } from './ui/askInChat'
import { bringUp, inEveryWindow } from './ui/host'
import { PageMenu } from './ui/PageMenu'
import { watchPasteTarget } from './ui/pasteTarget'
import { SpellMenu } from './ui/SpellMenu'
import { Tooltips } from './ui/Tooltips'
import { AppShell } from './shell/AppShell'
import { StatusBar } from './shell/StatusBar'
import { useStatusBarPrefs } from './shell/statusBarPrefs'
import { WindowButtons } from './shell/WindowButtons'
import { ConnectionBanner } from './shell/ConnectionBanner'
import { opensBehind, watchBusy, watchFocusReload } from './shell/signals'
import { watchDownloads } from './viewport/downloadNotice'
import { watchLoginEvents } from './viewport/logins'
import { watchTurns } from './viewport/projectTurn'
import { openFile, openKanban, openSettings, useTabs } from './viewport/useTabs'
import { useKanbanStore } from './kanban/useKanbanStore'
import { webviewFor } from './viewport/webviews'
import { watchWorkflowRecord } from './viewport/useWorkflowRecord'
import { Viewport } from './viewport/Viewport'

const GraphTab = lazy(() => import('./graph/GraphTab'))

function ContextColumn() {
  const collapsed = useStatusPanel(s => s.collapsed)
  const toggle = useStatusPanel(s => s.toggle)
  const selected = useSessions(s => s.selected) // a render error of one conversation must not outlive a change to another
  return (
    <div className="flex h-full min-h-0 flex-col" onMouseDownCapture={() => focusCompose(useChat)}>
      <div className="relative z-10 shrink-0 bg-sb shadow-head">
        <div className="drag-region flex h-[37px] items-center justify-end gap-2 pb-px pl-3 shadow-[inset_0_-1px_0_var(--ln-soft)]">
          <span className="label">Session metrics</span>
          <button type="button" className="no-drag icon-btn !h-6 !w-6" aria-label={collapsed ? 'Expand the context panel' : 'Collapse the context panel'}
            title={collapsed ? 'Show the session metrics' : 'Hide the session metrics'} onClick={toggle}>
            {collapsed ? <ChevronDown size={14} strokeWidth={1.5} /> : <ChevronUp size={14} strokeWidth={1.5} />}
          </button>
          <WindowButtons />
        </div>
        <ErrorBoundary name="Session metrics" resetKey={selected} quiet><StatusBlock /></ErrorBoundary>
      </div>
      <ErrorBoundary name="Session tabs" resetKey={selected} quiet><SessionTabs /></ErrorBoundary>
      <ErrorBoundary name="Conversation" resetKey={selected}><Transcript /></ErrorBoundary>
      <ErrorBoundary name="Background processes" resetKey={selected} quiet><BackgroundWork /></ErrorBoundary>
      <ErrorBoundary name="Standing work" resetKey={selected} quiet><StandingWork /></ErrorBoundary>
      <ErrorBoundary name="Message field" resetKey={selected}><Composer /></ErrorBoundary>
    </div>
  )
}

export function App() {
  // One event feed for the open conversation; the session picked in the sidebar is the conversation that is open.
  useEffect(() => {
    // Streamed text comes through once a frame; everything else at once, behind the text that came before it.
    const feed = coalesceDeltas(ev => {
      const wasBusy = useChat.getState().turn.busy
      watchEvent(ev) // a turn running in a conversation that is not open: its row in the session list mirrors its orb
      deliverEvent(ev) // every live store (the right column's and each pane's) takes the event; each ignores other sessions'
      if (ev.type === 'message.start' && typeof ev.session_id === 'string') clearSessionTakeovers(ev.session_id)
      if ((ev.type === 'message.complete' || ev.type === 'error') && typeof ev.session_id === 'string') releaseSessionAgentUse(ev.session_id)
      if (ev.type === 'subagent.complete') {
        const cid = typeof ev.payload?.child_session_id === 'string' ? ev.payload.child_session_id : typeof ev.payload?.session_id === 'string' ? ev.payload.session_id : ''
        if (cid) releaseSessionAgentUse(cid)
      }
      if (ev.session_id !== useChat.getState().sessionId) return
      // What the agent reads and writes lights up on the globe; a page it opens lands in a browser tab.
      if (ev.type === 'tool.start') for (const t of touches(String(ev.payload?.name ?? ''), ev.payload?.args)) useGraphActivity.getState().touch(t.kind, t.target)
      // The globe keeps a turn's trace until the next prompt. A prompt sent from this window clears it at once (useChat submit);
      // this covers a prompt sent to the same conversation from somewhere else. A background result re-entering is not a prompt.
      if (ev.type === 'message.start' && !wasBusy && !ev.payload?.display_kind) useGraphActivity.getState().beginTurn()
      if (ev.type === 'preview.open' && typeof ev.payload?.url === 'string') openPreview(ev.payload.url, false, ev.session_id ?? '')
      if (ev.type === 'preview.close') closePreview(typeof ev.payload?.url === 'string' ? ev.payload.url : '', ev.session_id ?? '')
    })
    const off = window.gw.onEvent(feed.push)
    return () => { off(); feed.dispose() }
  }, [])
  // The globe's paths pulse while the open conversation's turn runs; another conversation's trace is not this one's.
  useEffect(() => useChat.subscribe((state, before) => {
    const globe = useGraphActivity.getState()
    if (before.sessionId && state.sessionId !== before.sessionId) globe.beginTurn()
    globe.setRunning(state.turn.busy)
  }), [])
  useEffect(() => {
    let rows = useSessions.getState().rows
    return useSessions.subscribe(state => {
      if (!routeSelection(state.selected)) void useChat.getState().open(state.selected) // one open beside is shown there instead
      if (state.rows !== rows) { rows = state.rows; for (const store of liveStores()) store.getState().watch() } // the list was reloaded
    })
  }, [])
  // The canvas tabs of conversations: a closed tab lets its store go, a session that no longer exists closes its tab.
  useEffect(() => watchPanes(), [])
  // A dropped connection takes the open conversation's subscription with it; restore it once the gateway is back.
  // Also prime configured auxiliary model names once ready, and refresh all UI dropdown catalogues on every gateway restart.
  useEffect(() => {
    let wasReady = false
    let dropped = false
    const primeSettings = () => { const s = useSettings.getState(); if (!s.loaded && !s.loading) void s.load() }
    const refreshCatalogs = () => {
      useModelCatalog.getState().refresh()
      void useSlashCatalog.getState().refresh()
      void useSettings.getState().load(true)
      invalidatePluginCatalogCache()
      void useOps.getState().checkUpdates(false)
      window.dispatchEvent(new Event(PLUGINS_CHANGED))
    }
    void window.gw.status().then(status => {
      if (status.state === 'ready') { wasReady = true; primeSettings(); useModelCatalog.getState().ensure(); void useSlashCatalog.getState().ensure(); void useKanbanStore.getState().primeCounts() }
    })
    return window.gw.onStatus(status => {
      if (status.state === 'reconnecting' || status.state === 'down') { dropped = true; resetWatch() }
      else if (status.state === 'ready') {
        if (wasReady) {
          if (!dropped) return // initial onStatus('ready') after status() already resolved ready on cold boot
          dropped = false
          for (const store of liveStores()) void store.getState().recover()
          refreshCatalogs()
          void useKanbanStore.getState().primeCounts()
        } else {
          wasReady = true
          primeSettings()
          useModelCatalog.getState().ensure()
          void useSlashCatalog.getState().ensure()
          void useKanbanStore.getState().primeCounts()
          if (dropped) { dropped = false; for (const store of liveStores()) void store.getState().recover() }
        }
      }
    })
  }, [])
  // Coming back to this window (for example from native Desktop) rereads the list, so work done elsewhere shows up.
  useEffect(() => watchFocusReload(() => useSessions.getState().load()), [])
  // Keep-awake: main holds a power-save blocker while any conversation of this window has a turn running.
  useEffect(() => watchBusy(liveStores, busy => window.shell.setBusy(busy)), [])
  // Record HEAD when each turn starts so Project -> Changes -> "Last turn" works even before ProjectTab is first opened.
  useEffect(() => (window.project ? watchTurns(useChat, id => useSessions.getState().rows.find(r => r.session_id === id)?.cwd, cwd => window.project.head(cwd)) : undefined), [])
  // Ctrl+K (or Cmd+K) opens the palette, Ctrl+, opens Settings, Ctrl+\ opens beside, and Ctrl+Shift+S toggles the bottom status bar.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey) return
      if (event.shiftKey) {
        if (event.key.toLowerCase() === 's') { event.preventDefault(); useStatusBarPrefs.getState().toggleVisible() }
        return
      }
      if (event.key.toLowerCase() === 'k') { event.preventDefault(); usePalette.getState().toggle() }
      if (event.key === ',') { event.preventDefault(); openSettings() }
      // Ctrl+\ opens the right column's conversation beside it, in the canvas.
      if (event.key === '\\') { const open = useChat.getState().sessionId; if (open) { event.preventDefault(); openBeside(open) } }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // Ctrl+Shift+Q opens or closes Rapid Response, from the windows of its own and of the explorer as well.
  useEffect(() => inEveryWindow(host => {
    const onKey = (event: KeyboardEvent) => { if (!event.repeat && !event.defaultPrevented && (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'q') { event.preventDefault(); useRapidAsk.getState().toggleWindow() } }
    host.addEventListener('keydown', onKey)
    return () => host.removeEventListener('keydown', onKey)
  }), [])
  // Notifications: a reply or a scheduled job that finished while the window was out of sight; clicking one opens its session.
  useEffect(() => watchNotifications(), [])
  // Stream Deck bridge: streams focused conversation metadata to main and runs the deck's four key commands.
  useEffect(() => watchStreamDeck(), [])
  // Fast Left Alt Voice Control: GPU Whisper startup warm-up, universal Left Alt capture, and 5-lane direct/Hermes routing.
  useEffect(() => watchVoiceControl(), [])
  // Browser workflow recorder: tracks live captured steps and unexpected tab-close stops.
  useEffect(() => watchWorkflowRecord(), [])
  // Browser login manager: receives password-free save/update offers and password-form presence from main.
  useEffect(() => watchLoginEvents(), [])
  // Track last focused editable input, terminal, or browser page so the StatusBar Clipboard Paste action lands cleanly.
  useEffect(() => watchPasteTarget(), [])
  // The maintenance operation running in main (a doctor, a backup), followed from the moment the window exists.
  useEffect(() => watchOps(), [])
  // Connected Hermes instances (local workstation, Nous Cloud machines, home-network peers).
  useEffect(() => watchInstances(), [])
  useEffect(() => window.shell.onAskInChat?.(askInChat) ?? (() => {}), [])
  // "Show in folder", from any window of the app, opens in the Workstation's own explorer.
  useEffect(() => window.files?.onReveal?.(({ dir, select }) => bringUp(`fx:${revealFolder(dir, select)}`)) ?? (() => {}), [])
  // Opened with the Workstation from Windows: a file in the canvas, a folder in the explorer.
  useEffect(() => {
    const take = () => void window.files?.handedOver?.().then(list => { for (const { path, dir } of list) { if (dir) bringUp(`fx:${revealFolder(path)}`); else openFile(path) } }).catch(() => {})
    take()
    return window.files?.onHandedOver?.(take) ?? (() => {})
  }, [])
  useEffect(() => window.shell.onNotifyOpen(id => { if (id) useSessions.getState().select(id) }), [])
  // Browser/mail downloads announce themselves with a quick button to open the file straight in the canvas (D2).
  useEffect(() => watchDownloads(), [])
  // D1: links targeting a new window inside Outlook/Gmail/Browser tabs open a new Canvas browser tab instead of replacing the page.
  // Behind (not activated) when asked to, or when the click came from a page other than the one in view.
  useEffect(() => window.shell.onBrowserOpenTab(request => {
    let inView: number | undefined
    try { inView = webviewFor(useTabs.getState().active)?.getWebContentsId() } catch { /* not attached yet */ }
    useTabs.getState().openWeb(request.url, opensBehind(request, inView), request.always === true, undefined, request.profile)
  }), [])
  // A popout window hands a tab back (or a file one of its pages asked to open): it opens here, in view, preserving tab id & owner.
  useEffect(() => window.shell.popout.onDocked(item => {
    if (item.kind === 'file' && !item.id) { openFile(item.path); return }
    useTabs.getState().receiveTab(item)
  }), [])
  // A tab dragged from a floating browser window onto this Workstation window merges into the canvas.
  useEffect(() => window.shell.popout.onReceiveTab?.(transfer => {
    useTabs.getState().receiveTab(transfer.tab, transfer.insertIndex)
  }) ?? (() => {}), [])
  // The tabs of the browser windows of their own, so Hermes is told of them and can act on them (see bridgeHost.ts).
  useEffect(() => {
    void window.shell.popout.allTabs().then(setRemoteTabs).catch(() => {})
    return window.shell.popout.onTabs(setRemoteTabs)
  }, [])
  // Comments made on a page in a browser window arrive here: they go into the message field as comments made in the canvas do.
  useEffect(() => window.shell.popout.onHandoff(request => stageAnnotations(request.pins, request.url)), [])
  // Sync unused warm sessions to main so `win.on('closed')` deletes them reliably only after any unsaved-edits close check is confirmed (never on Cancel or dropped during `beforeunload`).
  useEffect(() => {
    const syncWarm = () => {
      const list = liveStores()
        .map(s => s.getState())
        .filter(s => Boolean(s.warm))
        .map(s => ({ id: s.warm as string, revision: s.revision, generation: s.generation, subscriptionId: s.subscriptionId }))
      window.shell.setWarmSessions?.(list)
    }
    syncWarm()
    return useChat.subscribe((s, prev) => {
      if (s.warm !== prev.warm || s.revision !== prev.revision || s.generation !== prev.generation || s.subscriptionId !== prev.subscriptionId) syncWarm()
    })
  }, [])
  // Hermes drives this window's tabs over a loopback channel; every command runs here, where the tabs are.
  useEffect(() => window.tabs.onRequest(request => handleBridgeRequest(request)), [])
  // Expanded slash commands (/skill ...) also carry the Workstation surface tag when talking to the local workstation instance.
  useEffect(() => {
    setWorkstationTagBuilder(() => (useInstances.getState().activeId === 'local' ? workstationTag(pilotTabs(), knownSites().map(site => site.host), explorerLine()) : ''))
    return () => setWorkstationTagBuilder(null)
  }, [])

  // Global Kanban quick-create shortcut (Ctrl+Alt+N, matching native Desktop parity).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        openKanban()
        useKanbanStore.getState().requestNewTask('ready')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Sync dirty file tab count to main so closing the window asks before discarding unsaved edits (A4).
  const dirtyCount = useTabs(s => Object.values(s.dirty).filter(Boolean).length)
  useEffect(() => { window.shell.setDirtyCount(dirtyCount) }, [dirtyCount])
  const selected = useSessions(s => s.selected)
  const paletteOpen = usePalette(s => s.open) // each opening starts the palette afresh, so one failed render is not the end of Ctrl+K

  return (
    <div className="flex h-full flex-col">
      <ConnectionBanner />
      <AppShell
        left={<ErrorBoundary name="Sidebar"><Sidebar /></ErrorBoundary>}
        center={<ErrorBoundary name="Canvas"><Viewport graph={active => <Suspense fallback={<p className="label p-4">Loading knowledge globe…</p>}><GraphTab active={active} onOpenNote={openFile} /></Suspense>} /></ErrorBoundary>}
        right={<ContextColumn />}
        corner={<WindowButtons />}
      />
      <ErrorBoundary name="Status bar" quiet><StatusBar /></ErrorBoundary>
      <ErrorBoundary name="Palette" resetKey={paletteOpen} quiet><Palette /></ErrorBoundary>
      <ErrorBoundary name="Scheduled jobs" resetKey={selected} quiet><CronPanel /></ErrorBoundary>
      <ErrorBoundary name="Maintenance" resetKey={selected} quiet><Maintenance /></ErrorBoundary>
      <ErrorBoundary name="Sub-agent window" resetKey={selected} quiet><SubAgentWindow /></ErrorBoundary>
      <ErrorBoundary name="Explorer" quiet><ExplorerWindows /></ErrorBoundary>
      <ErrorBoundary name="File picker" quiet><FilePickers /></ErrorBoundary>
      <ErrorBoundary name="Rapid response" quiet><RapidAskWindow /></ErrorBoundary>
      <ErrorBoundary name="Notices" resetKey={selected} quiet><Toast /></ErrorBoundary>
      <ErrorBoundary name="Voice control" quiet><VoiceControlOverlay /></ErrorBoundary>
      <ErrorBoundary name="Browser prompts" quiet><BrowserPrompts /></ErrorBoundary>
      <ErrorBoundary name="Spelling menu" resetKey={selected} quiet><SpellMenu /></ErrorBoundary>
      <ErrorBoundary name="Page menu" resetKey={selected} quiet><PageMenu /></ErrorBoundary>
      <ErrorBoundary name="Tooltips" resetKey={selected} quiet><Tooltips /></ErrorBoundary>
    </div>
  )
}
