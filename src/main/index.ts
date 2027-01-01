import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, nativeImage, net, Notification, powerSaveBlocker, protocol, screen, session, shell, webContents, type WebContents } from 'electron'
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { decodeArchiveMediaUrl, decodeMediaUrl, mediaMimeForExt, viewerFor } from '../shared/canvasFiles'
import { pickBounds } from './bounds'
import { hardenWebviews } from './browser'
import { registerClipboardHistoryIpc } from './clipboardHistory'
import { checkedFetch, faviconResponse, registerFaviconUrl, setFaviconDir } from './favicons'
import { assertSafeLocalPath } from './files'
import { initPicker, pickOpen } from './picker'
import { registerUploadIpc } from './uploads'
import { probeAnnotateFrame, type FrameProbeRequest } from './annotateFrame'
import { hermesCheckout, hermesHome } from './attach'
import { readZipBinaryEntry } from './filePreview'
import { registerExplorerIpc, stopExplorer, thumbResponse } from './explorer'
import { fileTypes, handedOver, offerFileTypes, setFileTypes } from './fileTypes'
import { registerFileIpc } from './files-ipc'
import { type GatewayHost, startGateway } from './gateway'
import { registerGraphIpc } from './graph/ipc'
import { catalogArtUrls, registerHermesApiIpc } from './hermesApi'
import { stopTickets } from './hermesHttp'
import { type InstancesController, registerInstancesIpc } from './instances'
import { fillLogin, listLogins, removeLogin, saveLogin } from './logins'
import { allowLeave, noteLink, pageHasUnsaved } from './leaveQuestion'
import { registerLoginOffersIpc } from './loginOffers'
import { askAbout, askLink, askPage, askQuote } from '../shared/askText'
import { executePageMenuAction, hostMenuPayload, type PageMenuClipRequest, type PageMenuDeps, registerPageMenuIpc, setPageMenuPresenter } from './pageMenu'
import { createPageMenuPopup } from './pageMenuPopup'
import { readBookmarksFile } from './bookmarksImport'
import { createFloats } from './floats'
import { createPopouts, type PopoutSlots } from './popouts'
import { registerTabDragIpc } from './tabDrag'
import { BROWSER_PARTITIONS, FILE_PARTITION } from '../shared/browserProfiles'
import { cleanDockItem, cleanPopoutTab, cleanPopoutWindowSpec, cleanRemoteTabs, FAR_ACTIONS, type FarAction, type PopoutTab, type PopoutWindowSpec, type RemoteTab } from '../shared/popout'
import { cleanAnnotatePins } from '../shared/annotate'
import { createAsker } from './windowAsk'
import { invalidateModelCatalog, modelCatalog } from './openrouter'
import { clearModelLabKeyCache, registerModelLabIpc, stopAllModelLabRuns } from './modelLab'
import { registerModelLabRunsIpc } from './modelLabRuns'
import { registerKanbanIpc, restartKanbanStream, stopKanbanStream } from './kanban'
import { registerRapidAskIpc, stopAllRapidAskRuns } from './rapidAsk'
import { desktopRunning, registerOpsIpc } from './ops'
import { opsPulse } from './opsPulse'
import { registerProjectIpc } from './project'
import { capturePreviewContents, type CaptureRect, type CaptureViewport } from './previewCapture'
import { invalidateSettingsCaches, registerSettingsIpc } from './settings'
import { spellCheckAllText } from './spellcheck'
import { pickSpellCheckerLanguage } from './spellLanguage'
import { EMPTY_STORED_FILES } from '../shared/sessionFiles'
import { isPeerNoiseSession, parsePeerEnvelope } from '../shared/peerJobs'
import { hermesFetchJson } from './hermesHttp'
import { readPeerControlAudit, readPeerSessionMeta, readSessionCost, readSessionCostBreakdown, readSessionCosts, readSessionFigures, readSessionFiles } from './stats'
import { profileName, startStreamDeck, streamDeckUrl } from './streamdeck'
import { registerSysInfoIpc } from './sysinfo'
import { startTabBridge } from './tabBridge'
import { registerTerminalIpc, killAllTerminals } from './terminal'
import { getNotesVaultDir, saveClipToNotesVault, setNotesVaultDir } from './vaultClip'
import { registerVoiceIpc, releaseVoiceLease, stopAllVoiceStreams } from './voice'
import { attachPttForwarder, registerVoiceControlIpc, type VoiceControlMainHandle } from './windowsControl'
import { registerWorkflowRecordIpc } from './workflowRecord'

// Hermes Workstation OS targets Windows 11 (x64). Fail loudly if launched on another OS.
if (process.platform !== 'win32') {
  try { dialog.showErrorBox('Windows 11 Required', 'Hermes Workstation OS is built for Windows 11 (x64).') } catch { /* headless */ }
  app.quit()
}

// The packaged app and a development copy keep separate profile folders, so a development copy can run beside the live app.
protocol.registerSchemesAsPrivileged([
  // `file` stays out (upstream 6596a3b585): its codeCache needs `standard`, which lets every renderer, web tabs included, request file: URLs.
  { scheme: 'hw-file', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])
const customDataDir = (() => {
  const raw = process.env.HERMES_WORKSTATION_DATA_DIR?.trim()
  if (raw === undefined) return null
  if (!raw || !/^[a-z]:[\\/]/i.test(raw)) {
    console.error('HERMES_WORKSTATION_DATA_DIR must be an absolute local drive path; refusing to use the default.')
    process.exit(1)
  }
  return assertSafeLocalPath(raw)
})()
app.setPath(
  'userData',
  customDataDir ?? join(app.getPath('appData'), app.isPackaged ? 'hermes-workstation-os' : 'hermes-workstation-os-dev')
)
app.setAppUserModelId('institute.coeus.hermes-workstation-os') // a toast needs an identity Windows knows
// Keep Chromium's HTTP cache bounded so multi-site browsing never bloats disk or memory-mapped cache segments.
app.commandLine?.appendSwitch('disk-cache-size', String(150 * 1024 * 1024))
// A second launch (a click on the pin while the app runs) must do nothing but focus the first: it used to start its own tab
// bridge and overwrite the token file with a port that died a moment later.
// What it was asked to open goes along: the arguments themselves can arrive changed.
const primary = app.requestSingleInstanceLock({ open: app.isPackaged ? handedOver(process.argv) : [] })
if (!primary) app.quit()
// Files opened with the Workstation from Windows wait here until the window asks for them.
const toOpen: Array<{ path: string; dir: boolean }> = primary && app.isPackaged ? handedOver(process.argv) : []
// Windows starts an associated program in the document's folder, and cmd.exe looks there before PATH: a `hermes.cmd` beside a
// downloaded file would run. The home folder, not this app's own: the gateway outlives the app and would lock the next release.
if (app.isPackaged) process.chdir(app.getPath('home'))

// Nothing reached disk when main threw: keep the last 256 KB of errors in userData/main.log. A rejection is logged and the app goes on;
// an uncaught exception is logged and then shown in Electron's own box (a listener alone would silence it).
const MAIN_LOG_KEEP = 256 * 1024
const note = (kind: string) => (e: unknown) => {
  try {
    const file = join(app.getPath('userData'), 'main.log')
    appendFileSync(file, `${new Date().toISOString()} ${kind} ${String((e as Error)?.stack ?? e)}
`)
    if (statSync(file).size > MAIN_LOG_KEEP * 2) writeFileSync(file, readFileSync(file).subarray(-MAIN_LOG_KEEP))
  } catch { /* nothing left to do */ }
}
process.on('unhandledRejection', note('unhandledRejection'))
process.on('uncaughtException', e => {
  note('uncaughtException')(e)
  try { dialog.showErrorBox('A JavaScript error occurred in the main process', `Uncaught Exception:
${String((e as Error)?.stack ?? e)}`) } catch { /* no dialog available */ }
})

const WINDOW_FILE = join(app.getPath('userData'), 'window.json')
setFaviconDir(join(app.getPath('userData'), 'favicons')) // the icons of visited sites, kept so a tab shows its icon before its page loads

let win: BrowserWindow | null = null
let voiceControlMain: VoiceControlMainHandle | null = null
function resolveNativeDesktopExe(): string {
  const fromEnv = process.env.HERMES_DESKTOP_EXE?.trim()
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  const home = hermesHome()
  const local = process.env.LOCALAPPDATA ?? ''
  const candidates = [
    join(hermesCheckout(home), 'apps', 'desktop', 'release', 'win-unpacked', 'Hermes.exe'),
    join(local, 'hermes', 'hermes-agent', 'apps', 'desktop', 'release', 'win-unpacked', 'Hermes.exe'),
    join(local, 'Programs', 'Hermes', 'Hermes.exe'),
    join(local, 'Programs', 'hermes-desktop', 'Hermes.exe'),
    join(home, 'Hermes.exe')
  ]
  return candidates.find(p => existsSync(p)) ?? candidates[0]
}
const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'])
const MEDIA = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac', '.opus', '.mp4', '.mov', '.webm', '.mkv'])
const MAX_ATTACH = 20 * 1024 * 1024
const MAX_MEDIA_ATTACH = 64 * 1024 * 1024
const MAX_ART = 4 * 1024 * 1024
// Match native Hermes Desktop: no default ApplicationMenu on Windows/Linux so Electron's hidden menu accelerators never hijack webview/editor shortcuts.
if (process.platform !== 'darwin') Menu.setApplicationMenu(null)

// Where the window was last time, unless that place is no longer on a connected display.
function savedWindow() {
  try { return pickBounds(JSON.parse(readFileSync(WINDOW_FILE, 'utf8')), screen.getAllDisplays().map(d => d.workArea)) } catch { return null }
}

let dirtyTabCount = 0
let warmSessions: Array<{ id: string; revision: number | null; generation: number | null; subscriptionId: string | null }> = []
let gatewayRef: GatewayHost | null = null
let instancesCtrl: InstancesController | null = null
let allowDirtyClose = false
let focusSeq = 0
const windowFocusAt = new WeakMap<BrowserWindow, number>()
const noteFocus = (w: BrowserWindow | null) => { if (w && !w.isDestroyed()) windowFocusAt.set(w, ++focusSeq) }
// One blocker while a turn runs: Windows idle-sleep would suspend the gateway mid-turn. Never two, whatever the window sends.
let awakeId: number | null = null
const setAwake = (on: boolean) => {
  if (on && awakeId === null) awakeId = powerSaveBlocker.start('prevent-app-suspension')
  else if (!on && awakeId !== null) { powerSaveBlocker.stop(awakeId); awakeId = null }
}

function fromMainWindow(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): void {
  if (!win || win.isDestroyed() || event.sender !== win.webContents) throw new Error('action is for the workstation window only')
}

// Browser windows of their own (popouts.ts): a canvas browser tab moved out of the Workstation window. They run the same
// renderer in its browser-only mode and are app windows for the browser's own channels only (`fromAppWindow`); every other
// channel keeps `fromMainWindow`.
const POPOUT_FILE = join(app.getPath('userData'), 'popouts.json')
const clampPointToWorkArea = (point: { x: number; y: number }, width: number, height: number) => {
  const wa = screen.getDisplayNearestPoint(point).workArea
  return {
    x: Math.max(wa.x, Math.min(Math.round(point.x), wa.x + wa.width - Math.min(width, wa.width))),
    y: Math.max(wa.y, Math.min(Math.round(point.y), wa.y + wa.height - Math.min(height, wa.height)))
  }
}
const popouts = createPopouts({
  read: () => JSON.parse(readFileSync(POPOUT_FILE, 'utf8')) as PopoutSlots,
  write: slots => writeFileSync(POPOUT_FILE, JSON.stringify(slots)),
  create: (_slot, saved, at, restored) => {
    const place = saved?.bounds ? pickBounds(saved, screen.getAllDisplays().map(d => d.workArea)) : null
    const winW = place?.bounds.width ?? 1280
    const winH = place?.bounds.height ?? 860
    const dragPos = !place && at ? clampPointToWorkArea({ x: at.x - 120, y: at.y - 18 }, winW, winH) : null
    const w = new BrowserWindow({
      width: winW,
      height: winH,
      // Dragged out of a tab strip, the window opens with its own strip under the pointer, clamped to the display work area.
      ...(place ? { x: place.bounds.x, y: place.bounds.y } : dragPos ? { x: dragPos.x, y: dragPos.y } : {}),
      ...(app.isPackaged ? {} : { icon: join(app.getAppPath(), 'build', 'icon.ico') }),
      minWidth: 520,
      minHeight: 360,
      show: false,
      frame: false, // like the Workstation window: its tab strip is the drag area and carries the window buttons
      title: 'Hermes Workstation browser',
      backgroundColor: '#1e1d1b', // design-check-ignore: pre-paint only, matches --bg in dark-warm
      webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: true }
    })
    let allowPopoutDirtyClose = false
    w.on('close', event => {
      if (allowPopoutDirtyClose || popouts.isQuitting()) return
      const dirtyInSlot = (farTabs.get(_slot) ?? []).filter(t => t.dirty).length
      if (dirtyInSlot <= 0) return
      event.preventDefault()
      const choice = dialog.showMessageBoxSync(w, {
        type: 'warning',
        buttons: ['Cancel', 'Discard and close'],
        defaultId: 0,
        cancelId: 0,
        title: 'Unsaved file edits',
        message: `${dirtyInSlot} ${dirtyInSlot === 1 ? 'tab has' : 'tabs have'} unsaved edits.`,
        detail: 'Save your open file tabs first (Ctrl+S), or discard those edits and close this window.'
      })
      if (choice === 1) { allowPopoutDirtyClose = true; w.close() }
    })
    w.once('ready-to-show', () => { if (place?.maximized) w.maximize(); if (restored) w.showInactive(); else w.show() })
    const sendMaximized = () => { if (!w.isDestroyed()) w.webContents.send('win:maximized', w.isMaximized()) }
    w.on('maximize', sendMaximized)
    w.on('unmaximize', sendMaximized)
    w.on('focus', () => { noteFocus(w); if (!w.isDestroyed()) w.webContents.send('win:focus', true) })
    w.on('blur', () => { if (!w.isDestroyed()) w.webContents.send('win:focus', false) })
    // The same refusals as the Workstation window: its own page never navigates and never opens a window by itself.
    w.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) void shell.openExternal(url); return { action: 'deny' } })
    w.webContents.on('will-navigate', event => event.preventDefault())
    // The window's buttons are drawn by its page: if the page dies or hangs, nothing on screen could close the window.
    // A dead page is loaded again (its tabs are stored); one that dies twice within ten seconds takes the window with it.
    let lastCrash = 0
    w.webContents.on('render-process-gone', (_event, details) => {
      farReady.delete(_slot)
      if (details.reason === 'clean-exit' || w.isDestroyed()) return
      if (Date.now() - lastCrash < 10_000) { w.destroy(); return }
      lastCrash = Date.now()
      w.reload()
    })
    w.on('unresponsive', async () => {
      const { response } = await dialog.showMessageBox(w, { type: 'warning', buttons: ['Wait', 'Close window'], defaultId: 0, cancelId: 0, title: 'Browser window is not responding', message: 'This browser window stopped responding.' })
      if (response === 1 && !w.isDestroyed()) w.destroy()
    })
    w.webContents.on('context-menu', (_event, params) => {
      if (w.isDestroyed()) return
      const payload = buildHostContextMenu(params)
      if (payload) w.webContents.send('spell:menu', payload)
    })
    attachPttForwarder(w.webContents, { source: 'popout', slot: _slot }, ev => voiceControlMain?.emitPtt(ev), w)
    return w
  },
  load: (w, query) => {
    if (process.env.ELECTRON_RENDERER_URL) w.loadURL(`${process.env.ELECTRON_RENDERER_URL}?${new URLSearchParams(query)}`).catch(note('loadURL'))
    else w.loadFile(join(__dirname, '../renderer/index.html'), { query }).catch(note('loadFile'))
  },
  opened: (slot, tab) => {
    if (!tab?.id) return
    const seeded = cleanRemoteTabs([{ ...tab, active: true }])
    if (!seeded.length) return
    farTabs.set(slot, seeded)
    if (win && !win.isDestroyed()) win.webContents.send('popout:tabs', Object.fromEntries(farTabs))
  },
  closed: slot => { farReady.delete(slot); if (farTabs.delete(slot)) tellFarTabs() }
})
// Popups of the Workstation window in windows of their own (floats.ts). They are drawn by the Workstation's page and are no app windows.
const floats = createFloats({
  owner: () => win,
  screens: () => ({ areas: screen.getAllDisplays().map(d => d.workArea), pointer: screen.getCursorScreenPoint() }),
  ...(app.isPackaged ? {} : { icon: join(app.getAppPath(), 'build', 'icon.ico') }),
  fromOwner: event => fromMainWindow(event),
  opened: (w, name) => {
    w.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) void shell.openExternal(url); return { action: 'deny' } })
    w.webContents.on('will-navigate', event => event.preventDefault())
    w.webContents.on('context-menu', (_event, params) => { const payload = buildHostContextMenu(params); if (payload) win?.webContents.send('spell:menu', { ...payload, float: name }) })
    attachPttForwarder(w.webContents, { source: 'main' }, ev => voiceControlMain?.emitPtt(ev), w)
  }
})
floats.register(ipcMain)
// What each browser window last said its tabs are (revision 52), in memory only: the Workstation window names them to Hermes.
const farTabs = new Map<string, RemoteTab[]>()
// Slots whose PopoutApp has mounted and reported live tabs (so popout:ask waits briefly during initial window boot instead of racing).
const farReady = new Set<string>()
const farReadyWaiters = new Map<string, Array<() => void>>()
const markFarReady = (slot: string) => {
  farReady.add(slot)
  const list = farReadyWaiters.get(slot)
  if (!list) return
  farReadyWaiters.delete(slot)
  for (const fn of list) fn()
}
const waitFarReady = (slot: string, target: BrowserWindow, timeoutMs = 5_000): Promise<void> => {
  if (farReady.has(slot) || target.isDestroyed()) return Promise.resolve()
  return new Promise(resolve => {
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      clearTimeout(t)
      try { target.removeListener('closed', done) } catch { /* gone */ }
      const cur = farReadyWaiters.get(slot)
      if (cur) {
        const next = cur.filter(fn => fn !== done)
        if (next.length) farReadyWaiters.set(slot, next)
        else farReadyWaiters.delete(slot)
      }
      resolve()
    }
    const t = setTimeout(done, timeoutMs)
    const list = farReadyWaiters.get(slot) ?? []
    list.push(done)
    farReadyWaiters.set(slot, list)
    target.once('closed', done)
  })
}
// Told at most ten times a second: a page that keeps changing its title must not make the Workstation window do the same.
let farTabsTimer: ReturnType<typeof setTimeout> | null = null
const tellFarTabs = () => {
  farTabsTimer ??= setTimeout(() => {
    farTabsTimer = null
    if (win && !win.isDestroyed()) win.webContents.send('popout:tabs', Object.fromEntries(farTabs))
  }, 100)
}
const askWindow = createAsker(ipcMain)
/** The Workstation window or one of its browser windows: who may use the browser's own channels. */
const isAppWindow = (contents: WebContents): boolean => Boolean(win && !win.isDestroyed() && contents === win.webContents) || popouts.isHost(contents)
function fromAppWindow(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): void {
  if (!isAppWindow(event.sender)) throw new Error('action is for a workstation window only')
}

function buildHostContextMenu(params: Electron.ContextMenuParams) {
  const menu = hostMenuPayload(params)
  return menu.word || menu.selectionText?.trim() || menu.isEditable ? menu : null
}

function createWindow() {
  const saved = savedWindow()
  win = new BrowserWindow({
    width: saved?.bounds.width ?? 1680,
    height: saved?.bounds.height ?? 1000,
    ...(saved ? { x: saved.bounds.x, y: saved.bounds.y } : {}),
    ...(app.isPackaged ? {} : { icon: join(app.getAppPath(), 'build', 'icon.ico') }), // the packaged exe carries its own icon
    minWidth: 1100,
    minHeight: 640,
    show: false,
    frame: false, // no title bar: the column header rows are the drag area and carry the window buttons
    title: app.isPackaged ? 'Hermes Workstation' : 'Hermes Workstation [DEV]',
    backgroundColor: '#1e1d1b', // design-check-ignore: pre-paint only, matches --bg in dark-warm
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: true }
  })
  if (!app.isPackaged) win.on('page-title-updated', event => event.preventDefault()) // preserve "Hermes Workstation [DEV]" over index.html <title>
  win.once('ready-to-show', () => { if (saved?.maximized) win?.maximize(); win?.show() })
  const dirtyFarCount = () => {
    let n = 0
    for (const tabs of farTabs.values()) for (const t of tabs) if (t.dirty) n += 1
    return n
  }
  win.on('close', event => {
    if (!win) return
    // Guard against silently discarding unsaved file edits in either main or popped-out windows (A4).
    const totalDirty = dirtyTabCount + dirtyFarCount()
    if (totalDirty > 0 && !allowDirtyClose) {
      event.preventDefault()
      const choice = dialog.showMessageBoxSync(win, {
        type: 'warning',
        buttons: ['Cancel', 'Discard and close'],
        defaultId: 0,
        cancelId: 0,
        title: 'Unsaved file edits',
        message: `${totalDirty} ${totalDirty === 1 ? 'tab has' : 'tabs have'} unsaved edits.`,
        detail: 'Save your open file tabs first (Ctrl+S), or discard those edits and close Hermes Workstation.'
      })
      if (choice === 1) { allowDirtyClose = true; win.close() }
      else { popouts.clearQuitting(); floats.setQuitting(false) } // the quit is off: a browser window closed by hand from now on closes for good
      return
    }
    try { writeFileSync(WINDOW_FILE, JSON.stringify({ bounds: win.getNormalBounds(), maximized: win.isMaximized() })) } catch { /* losing the position is harmless */ }
  })
  win.on('closed', () => {
    // Clean up any unused warm (0-message) sessions only after the window has actually closed (never on a cancelled dirty-edits close prompt).
    const toDiscard = warmSessions.splice(0)
    if (gatewayRef && toDiscard.length) {
      for (const w of toDiscard) {
        void gatewayRef.request('session.mutate', { session_id: w.id, request_id: crypto.randomUUID(), expected_revision: w.revision, expected_generation: w.generation, operation: 'delete', payload: {} })
          .catch(() => {})
          .finally(() => {
            if (w.subscriptionId) void gatewayRef?.request('session.detach', { session_id: w.id, subscription_id: w.subscriptionId }).catch(() => {})
          })
      }
    }
    floats.closeAll()
    win = null; allowDirtyClose = false; dirtyTabCount = 0; setAwake(false)
  })
  // Recover automatically if the renderer crashes or freezes (A2).
  win.webContents.on('render-process-gone', async (_event, details) => {
    const w = win
    if (!w || w.isDestroyed() || details.reason === 'clean-exit') return
    setAwake(false) // the page that held it is gone
    // Async: main also relays the gateway, the shells and the ticket service, and a sync box would stall all of them.
    const { response } = await dialog.showMessageBox(w, {
      type: 'error',
      buttons: ['Reload window', 'Close'],
      defaultId: 0,
      title: 'Hermes Workstation renderer stopped',
      message: `The window process ended unexpectedly (${details.reason}).`
    })
    if (w.isDestroyed()) return
    if (response === 0) w.reload()
    else if (!dirtyFarCount()) w.destroy()
    else {
      dirtyTabCount = 0 // the edits of this window went with its page; those in windows of their own are still there, so the close asks about them
      w.close()
      if (w.isDestroyed()) return
      if (allowDirtyClose) w.destroy()
      else w.reload() // they are kept: a window that works again, not a dead page
    }
  })
  let unresponsiveBox: AbortController | null = null
  win.on('unresponsive', async () => {
    const w = win
    if (!w || w.isDestroyed() || unresponsiveBox) return
    const box = unresponsiveBox = new AbortController()
    try {
      const { response } = await dialog.showMessageBox(w, {
        type: 'warning',
        buttons: ['Wait', 'Reload window'],
        defaultId: 0,
        cancelId: 0,
        title: 'Hermes Workstation is not responding',
        message: 'The window stopped responding.',
        ...(dirtyTabCount ? { detail: `${dirtyTabCount} ${dirtyTabCount === 1 ? 'tab has' : 'tabs have'} unsaved edits. Reloading drops them.` } : {}),
        signal: box.signal
      })
      if (response === 1 && !box.signal.aborted && !w.isDestroyed()) w.reload()
    } finally { if (unresponsiveBox === box) unresponsiveBox = null }
  })
  win.on('responsive', () => unresponsiveBox?.abort())
  const sendMaximized = () => win?.webContents.send('win:maximized', win.isMaximized())
  win.on('maximize', sendMaximized)
  win.on('unmaximize', sendMaximized)
  // Real OS-window focus: clicking into a <webview> blurs the host DOM document without blurring the Electron window.
  win.on('focus', () => win?.webContents.send('win:focus', true))
  win.on('focus', () => noteFocus(win))
  win.on('focus', () => { void clipHistory.sample({ includeImages: true }) })
  win.on('blur', () => win?.webContents.send('win:focus', false))
  // Links never navigate the app window; they open in the default browser.
  win.webContents.setWindowOpenHandler(details => { const float = floats.allow(details); if (float) return float; if (/^https?:/.test(details.url)) void shell.openExternal(details.url); return { action: 'deny' } })
  win.webContents.on('did-create-window', (child, details) => floats.adopt(child, details))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.on('did-navigate', () => floats.closeAll()) // not at the start of one: a navigation that is refused leaves the page, and its popups, as they are
  // A reload (the two below, or a development reload) leaves old shells and voice streams running: end them, the new page starts its own.
  // Not at the start of a navigation: one that is refused (a link in a card) leaves the page, and its shells, as they are.
  win.webContents.on('did-navigate', () => {
    killAllTerminals(); instancesCtrl?.disconnectRemote(); voiceControlMain?.resetOnReload(); stopAllVoiceStreams(); stopAllModelLabRuns(); stopAllRapidAskRuns(); stopKanbanStream(); setAwake(false); workflowRecorder.stopIfActive().catch(note('stopIfActive'))
  })
  win.webContents.on('render-process-gone', () => { floats.closeAll(); stopExplorer(); stopAllVoiceStreams(); stopAllModelLabRuns(); stopAllRapidAskRuns(); stopKanbanStream() })
  // Right-click on selected text, editable fields, or misspelled words in any part of the window (ui/SpellMenu).
  win.webContents.on('context-menu', (_event, params) => {
    const payload = buildHostContextMenu(params)
    if (payload) win?.webContents.send('spell:menu', payload)
  })
  attachPttForwarder(win.webContents, { source: 'main' }, ev => voiceControlMain?.emitPtt(ev), win)
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL).catch(note('loadURL'))
  else win.loadFile(join(__dirname, '../renderer/index.html')).catch(note('loadFile'))
}

// The window buttons act on the window that pressed them: the Workstation window or a browser window of its own.
const ownWindow = (event: Electron.IpcMainInvokeEvent): BrowserWindow | null => (isAppWindow(event.sender) ? BrowserWindow.fromWebContents(event.sender) : null)
ipcMain.handle('win:minimize', event => ownWindow(event)?.minimize())
ipcMain.handle('win:toggle-maximize', event => { const w = ownWindow(event); return w?.isMaximized() ? w.unmaximize() : w?.maximize() })
ipcMain.handle('win:close', event => ownWindow(event)?.close())
ipcMain.handle('win:is-maximized', event => ownWindow(event)?.isMaximized() ?? false)
ipcMain.handle('win:is-focused', event => ownWindow(event)?.isFocused() ?? false)
// Returns an error text, or an empty string when native Desktop was launched.
ipcMain.handle('app:open-native', event => { fromMainWindow(event); return shell.openPath(resolveNativeDesktopExe()) })
const isLocalInstance = () => !gatewayRef || (gatewayRef.getActiveInstanceId?.() ?? 'local') === 'local'
ipcMain.handle('stats:cost', (event, id: unknown) => { fromMainWindow(event); return isLocalInstance() && typeof id === 'string' ? readSessionCost(id) : null })
ipcMain.handle('stats:cost-breakdown', (event, id: unknown) => { fromMainWindow(event); return isLocalInstance() && typeof id === 'string' ? readSessionCostBreakdown(id) : null })
ipcMain.handle('stats:costs', event => { fromMainWindow(event); return readSessionCosts() })
ipcMain.handle('models:catalog', (event, force?: unknown) => { fromMainWindow(event); return modelCatalog(force === true) })
ipcMain.handle('stats:figures', (event, id: unknown) => { fromMainWindow(event); return isLocalInstance() && typeof id === 'string' ? readSessionFigures(id) : {} })
ipcMain.handle('stats:files', (event, id: unknown) => { fromMainWindow(event); return isLocalInstance() && typeof id === 'string' && id ? readSessionFiles(id) : EMPTY_STORED_FILES })
ipcMain.handle('stats:peer-sessions', async event => {
  fromMainWindow(event)
  if (!isLocalInstance()) return { sessions: [], meta: {} }
  const meta = readPeerSessionMeta()
  try {
    const res = await hermesFetchJson<{ sessions?: Array<Record<string, any>> }>('/api/sessions?source=api_server&limit=100&order=recent', { timeoutMs: 12_000 })
    const rows = Array.isArray(res?.sessions) ? res.sessions : []
    const sessions = rows.filter(r => typeof r?.id === 'string' && r.id).map(r => {
      const id = String(r.id)
      const m = meta[id]
      const preview = typeof r.preview === 'string' ? r.preview : undefined
      const env = parsePeerEnvelope(preview)
      const peerFrom = m?.from ?? env.from
      const peerBody = m?.firstBody ?? (env.body || undefined)
      const peerNoise = m ? m.isNoise : isPeerNoiseSession({ title: r.title, preview, kind: env.kind })
      return {
        session_id: id,
        title: typeof r.title === 'string' ? r.title : '',
        source: 'api_server',
        model: typeof r.model === 'string' ? r.model : '',
        message_count: Number(r.message_count ?? 0) || 0,
        running: false,
        pinned: Boolean(r.pinned),
        started_at: Number(r.started_at ?? 0) || 0,
        ...(Number(r.last_active ?? r.started_at ?? 0) ? { last_active_at: Number(r.last_active ?? r.started_at) } : {}),
        ...(preview ? { preview } : {}),
        ...(typeof r.cwd === 'string' && r.cwd ? { cwd: r.cwd } : {}),
        ...(peerFrom ? { peerFrom } : {}),
        ...(peerBody ? { peerBody } : {}),
        ...(peerNoise ? { peerNoise: true } : {})
      }
    })
    return { sessions, meta }
  } catch {
    return { sessions: [], meta }
  }
})
ipcMain.handle('stats:peer-audit', event => { fromMainWindow(event); return isLocalInstance() ? readPeerControlAudit() : {} })

// Attachments: files chosen in a dialog or dropped on the window; main reads them so the renderer never touches the disk.
async function stagePaths(paths: string[]) {
  const out: Array<{ path: string; name: string; size: number; image: boolean; media?: boolean; base64?: string; error?: string }> = []
  for (const path of paths) {
    const real = await realpath(path)
    if (/^[\\/]{2}/.test(real)) throw new Error('Only local files can be attached')
    const info = await stat(real)
    if (!info.isFile()) throw new Error('Only files can be attached')
    const size = info.size
    const ext = extname(real).toLowerCase()
    const image = IMAGE.has(ext)
    const media = !image && MEDIA.has(ext)
    const limit = media ? MAX_MEDIA_ATTACH : MAX_ATTACH
    if (size > limit) { out.push({ path: real, name: basename(path), size, image, ...(media ? { media: true } : {}), error: `Larger than ${Math.round(limit / (1024 * 1024))} MB` }); continue }
    out.push({ path: real, name: basename(path), size, image, ...(media ? { media: true } : {}), base64: image ? (await readFile(real)).toString('base64') : undefined })
  }
  return out
}

ipcMain.handle('attach:pick', async event => {
  fromMainWindow(event)
  if (!win) return []
  const picked = await pickOpen(win, { title: 'Attach files', properties: ['openFile', 'multiSelections'] })
  return stagePaths(picked.canceled ? [] : picked.filePaths)
})

ipcMain.handle('attach:paths', async (event, paths: unknown) => {
  fromMainWindow(event)
  const list = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string' && p.length > 0) : []
  const out: Array<{ path: string; name: string; size: number; image: boolean; base64?: string; error?: string }> = []
  for (const path of list) {
    // One bad file must not lose the rest of a drop. A network path would start an SMB sign-in on stat, so the guard comes first.
    let safe: string
    try { safe = assertSafeLocalPath(path) } catch { continue }
    try { out.push(...(await stagePaths([safe]))) } catch (error) { out.push({ path, name: basename(path), size: 0, image: false, error: String((error as Error)?.message ?? error) }) }
  }
  return out
})

ipcMain.on('app:busy', (event, busy: unknown) => {
  try { fromMainWindow(event); setAwake(busy === true) } catch { /* not the app window */ }
})
ipcMain.on('tabs:dirty-count', (event, count: unknown) => {
  try { fromMainWindow(event); dirtyTabCount = Math.max(0, Number(count) || 0) } catch { /* ignore */ }
})
ipcMain.on('tabs:warm-sessions', (event, list: unknown) => {
  try {
    fromMainWindow(event)
    if (!Array.isArray(list)) { warmSessions = []; return }
    warmSessions = list
      .filter((w): w is { id: string; revision?: unknown; generation?: unknown; subscriptionId?: unknown } => Boolean(w && typeof w === 'object' && typeof (w as any).id === 'string' && (w as any).id))
      .slice(0, 8)
      .map(w => ({
        id: w.id,
        revision: typeof w.revision === 'number' ? w.revision : null,
        generation: typeof w.generation === 'number' ? w.generation : null,
        subscriptionId: typeof w.subscriptionId === 'string' ? w.subscriptionId : null
      }))
  } catch { /* ignore */ }
})
ipcMain.handle('url:open', (event, url: unknown) => { fromAppWindow(event); return /^(?:https?:\/\/|obsidian:\/\/open\?)/i.test(String(url)) ? shell.openExternal(String(url)) : Promise.resolve() })
ipcMain.handle('logins:list', event => { fromAppWindow(event); return listLogins() })
ipcMain.handle('logins:save', (event, input: unknown) => { fromAppWindow(event); return saveLogin((input ?? {}) as Record<string, unknown>) })
ipcMain.handle('logins:remove', (event, id: unknown) => { fromAppWindow(event); return typeof id === 'string' ? removeLogin(id) : false })
// A guest page of this window, by its id: the only kind of page a fill or the inspector may touch.
// `host` is the window that asked (the Workstation window unless a browser window of its own is named): a window reaches only its own pages.
const guestPage = (id: unknown, host: WebContents | undefined = win?.webContents) => {
  const page = typeof id === 'number' ? webContents.fromId(id) : null
  // A page in one of the Workstation's popup windows is the Workstation's own page too.
  const own = page && (page.hostWebContents === host || (host === win?.webContents && floats.nameOf(page.hostWebContents)))
  if (!page || page.getType() !== 'webview' || !host || !own) throw new Error('that page is not open')
  return page
}
// The fill runs here: the password goes from the keystore into the guest page and never reaches the window.
ipcMain.handle('logins:fill', (event, id: unknown, contentsId: unknown) => { fromAppWindow(event); return fillLogin(String(id), guestPage(contentsId, event.sender)) })
// Whether the built-in PDF viewer has read its file. It fits the page only then, and undoes any zoom set before (8.8 s for 147 MB).
// A question for a password, and a viewer that no longer keeps this count, both answer yes: what waits must never cover them for good.
ipcMain.handle('file:pdf-ready', async (event, id: unknown): Promise<boolean> => {
  fromAppWindow(event)
  const viewer = guestPage(id, event.sender).mainFrame.framesInSubtree.find(f => f.url.startsWith('chrome-extension://'))
  if (!viewer) return false
  return Boolean(await viewer.executeJavaScript('(() => { const v = document.querySelector("pdf-viewer"); return !v ? false : v.showPasswordDialog_ === true || typeof v.loadProgress_ !== "number" || v.loadProgress_ >= 100 || v.loadProgress_ < 0 })()').catch(() => true))
})
// The page inspector of a guest page: open it, or close it.
ipcMain.handle('webview:devtools', (event, id: unknown) => {
  fromAppWindow(event)
  const contents = guestPage(id, event.sender)
  if (contents.isDevToolsOpened()) { contents.closeDevTools(); return false }
  contents.openDevTools({ mode: 'detach' }) // a separate window: reliable inside a webview, and visible over the app
  return true
})
// DPR-safe cropped screenshot of a guest page for visual annotations; an app window asks, for a page it holds itself.
ipcMain.handle('webview:capture-crop', (event, id: unknown, rect: unknown, viewport: unknown) => {
  fromAppWindow(event)
  return capturePreviewContents(guestPage(id, event.sender), rect as Partial<CaptureRect> | undefined, viewport as Partial<CaptureViewport> | undefined)
})
// Cross-origin iframe inspection, element picking, and wheel scrolling for Annotate; an app window asks, for a page it holds itself.
ipcMain.handle('webview:annotate-frame', (event, id: unknown, req: unknown) => {
  fromAppWindow(event)
  return probeAnnotateFrame(guestPage(id, event.sender), req as FrameProbeRequest)
})

const clipHistory = registerClipboardHistoryIpc(
  ipcMain,
  fromMainWindow,
  clipboard,
  items => new ClipboardItem(items),
  buf => nativeImage.createFromBuffer(buf),
  entries => { if (win && !win.isDestroyed()) win.webContents.send('clipboard:history-changed', entries) }
)

ipcMain.handle('clipboard:write', async (event, text: unknown) => { fromAppWindow(event); if (typeof text !== 'string') return false; await clipboard.writeText(text); clipHistory.recordText(text); return true })

// Standard Chromium edit verbs for host UI inputs/selections and local file pages.
const EDIT_ACTIONS = new Set(['cut', 'copy', 'paste', 'delete', 'selectAll'])
ipcMain.handle('edit:action', (event, action: unknown, contentsId?: unknown) => {
  fromAppWindow(event)
  if (typeof action !== 'string' || !EDIT_ACTIONS.has(action)) return
  const target = spellTarget(contentsId, event.sender)
  if (action === 'cut') target.cut()
  else if (action === 'copy') target.copy()
  else if (action === 'paste') target.paste()
  else if (action === 'delete') target.delete()
  else if (action === 'selectAll') target.selectAll()
  if (action === 'cut' || action === 'copy') setTimeout(() => { void clipHistory.sample({ includeImages: true }) }, 60)
})

// The chosen correction replaces the misspelled word under the caret in either the app window or a canvas <webview>;
// "add to dictionary" updates both the window and browser sessions so learned words stick everywhere.
// A name instead of a number: the popup window (floats.ts) the click was in.
const spellTarget = (contentsId: unknown, host: WebContents) => (typeof contentsId === 'number' ? guestPage(contentsId, host) : (typeof contentsId === 'string' && host === win?.webContents && floats.pageOf(contentsId)) || host)
ipcMain.handle('spell:replace', (event, word: unknown, contentsId?: unknown) => {
  if (!isAppWindow(event.sender) || typeof word !== 'string' || word.length > 100) return
  spellTarget(contentsId, event.sender).replaceMisspelling(word)
})
const learnWord = (target: WebContents, word: string): boolean => {
  const ok = target.session.addWordToSpellCheckerDictionary(word)
  // A learned word sticks everywhere: the app windows' own session and both browser profiles.
  for (const other of [session.defaultSession, session.fromPartition('persist:hw-browser')]) if (other !== target.session) other.addWordToSpellCheckerDictionary(word)
  const personal = session.fromPartition('persist:hw-browser-personal')
  if (personal !== target.session) personal.addWordToSpellCheckerDictionary(word)
  return ok
}
ipcMain.handle('spell:learn', (event, word: unknown, contentsId?: unknown) => {
  if (!isAppWindow(event.sender) || typeof word !== 'string' || word.length > 100) return false
  return learnWord(spellTarget(contentsId, event.sender), word)
})
ipcMain.handle('spell:check-all', (event, text: unknown, sessionId?: unknown) => {
  if (!isAppWindow(event.sender)) throw new Error('forbidden')
  return spellCheckAllText(text, sessionId, gatewayRef)
})
const onPageMenuClipboard = () => { setTimeout(() => { void clipHistory.sample({ includeImages: true }) }, 60) }
const openPageMenuWindow = (url: string, profile?: 'work' | 'personal') => popouts.openTab({ kind: 'web', url, ...(profile === 'personal' ? { profile } : {}) })
const NOTES_VAULT_CFG = join(app.getPath('userData'), 'notes-vault.json')
try {
  const savedDir = JSON.parse(readFileSync(NOTES_VAULT_CFG, 'utf8'))?.dir
  if (typeof savedDir === 'string' && savedDir.trim()) setNotesVaultDir(savedDir)
} catch { /* use default OneDrive/Documents/Notes-Vault */ }

const notifyVaultClipped = (target: WebContents | undefined, result: unknown) => {
  if (win && !win.isDestroyed()) win.webContents.send('vault:clipped', result)
  if (target && !target.isDestroyed() && target !== win?.webContents) target.send('vault:clipped', result)
}

const execGuestWithTimeout = (contents: WebContents, code: string, ms = 1500): Promise<unknown> =>
  Promise.race([
    contents.executeJavaScript(code, true).catch(() => ''),
    new Promise<string>(resolve => setTimeout(() => resolve(''), ms))
  ])

const onPageMenuClip = (req: PageMenuClipRequest) => {
  void (async () => {
    try {
      const pageUrl = req.contents.isDestroyed() ? '' : req.contents.getURL()
      const pageTitle = req.contents.isDestroyed() ? '' : req.contents.getTitle()
      let clipText = req.kind === 'selection' ? req.selectionFallback : ''
      if (!req.contents.isDestroyed() && req.kind === 'selection') {
        const live = await execGuestWithTimeout(req.contents, 'String(window.getSelection?.()?.toString?.() || "").slice(0, 32000)')
        if (typeof live === 'string' && live.trim()) clipText = live
      } else if (!req.contents.isDestroyed() && req.kind === 'page') {
        const snippet = await execGuestWithTimeout(
          req.contents,
          '(() => { const m = document.querySelector("meta[name=description],meta[property=\'og:description\']"); if (m && m.content) return String(m.content).slice(0, 1200); const p = document.querySelector("article p, main p, p"); return p ? String(p.innerText || "").slice(0, 1200) : ""; })()'
        )
        clipText = typeof snippet === 'string' ? snippet : ''
      }
      const res = await saveClipToNotesVault({
        kind: req.kind,
        text: clipText,
        url: pageUrl,
        title: pageTitle,
        linkUrl: req.linkURL,
        linkText: req.linkText,
        profile: req.profile
      })
      notifyVaultClipped(req.host, res)
    } catch (error) {
      notifyVaultClipped(req.host, { ok: false, path: '', relativePath: '', vaultDir: getNotesVaultDir(), folder: '', title: '', appended: false, error: String((error as Error)?.message ?? error) })
    }
  })()
}

/** "Ask in chat" from a page or from a browser window of its own: the text goes into the Workstation's message field and switches focus there. */
function askInChat(text: string): boolean {
  if (!win || win.isDestroyed() || !text.trim()) return false
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  win.webContents.focus() // the click was in a page: the window alone would leave the keyboard there
  win.webContents.send('chat:ask', text.slice(0, 32_000))
  return true
}
ipcMain.handle('chat:ask', (event, text: unknown) => { fromAppWindow(event); return typeof text === 'string' && askInChat(text) })
const onPageMenuAsk: PageMenuDeps['onAsk'] = (kind, contents, rec) => {
  const title = contents.getTitle(), url = contents.getURL()
  if (kind === 'link') return askInChat(askLink(rec.linkText, rec.linkURL))
  if (kind === 'image') return askInChat(askAbout(`the image ${rec.srcURL} on ${url}`))
  if (kind === 'page') return askInChat(askPage(title, url))
  return askInChat(askQuote(rec.selectionText, `"${title}" (${url})`))
}

ipcMain.handle('vault:clip', async (event, input: unknown) => {
  fromAppWindow(event)
  const raw = (input ?? {}) as Record<string, unknown>
  const kind = raw.kind === 'selection' || raw.kind === 'link' || raw.kind === 'page' || raw.kind === 'chat' ? raw.kind : 'selection'
  try {
    const res = await saveClipToNotesVault({
      kind,
      text: typeof raw.text === 'string' ? raw.text : undefined,
      url: typeof raw.url === 'string' ? raw.url : undefined,
      title: typeof raw.title === 'string' ? raw.title : undefined,
      file: typeof raw.file === 'string' ? raw.file.slice(0, 1024) : undefined,
      linkUrl: typeof raw.linkUrl === 'string' ? raw.linkUrl : undefined,
      linkText: typeof raw.linkText === 'string' ? raw.linkText : undefined,
      profile: raw.profile === 'personal' ? 'personal' : raw.profile === 'work' ? 'work' : undefined,
      folder: typeof raw.folder === 'string' ? raw.folder : undefined,
      tags: Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === 'string').slice(0, 12) : undefined
    })
    notifyVaultClipped(event.sender, res)
    return res
  } catch (error) {
    const failed = { ok: false, path: '', relativePath: '', vaultDir: getNotesVaultDir(), folder: '', title: '', appended: false, error: String((error as Error)?.message ?? error) }
    notifyVaultClipped(event.sender, failed)
    return failed
  }
})

// The right-click menu of a browser tab's page: drawn in a non-focus-stealing popup window (`pageMenuPopup.ts`) so clicks never blur the guest `<webview>`.
registerPageMenuIpc(ipcMain, isAppWindow, guestPage, clipboard, learnWord, openPageMenuWindow, onPageMenuClipboard, onPageMenuClip, onPageMenuAsk)
const pageMenuPopup = createPageMenuPopup(ipcMain, isAppWindow, (host, guest, actionId) =>
  executePageMenuAction(host, guest, actionId, { clipboard, learnWord, openWindow: openPageMenuWindow, onClipboard: onPageMenuClipboard, onClip: onPageMenuClip, onAsk: onPageMenuAsk })
)
setPageMenuPresenter((host, guest, payload) => {
  pageMenuPopup.show(host as WebContents, guest as WebContents, payload)
})
ipcMain.on('guest:pointer-down', event => {
  const sender = event.sender
  if (!sender || sender.isDestroyed() || sender.getType() !== 'webview') return
  if (pageMenuPopup.isVisible()) pageMenuPopup.hide()
})
ipcMain.handle('favicon:register', (event, url: unknown, pageUrl: unknown) => {
  fromAppWindow(event)
  return typeof url === 'string' ? registerFaviconUrl(url, typeof pageUrl === 'string' ? pageUrl : null) : null
})
// A page that refused to leave: the window answers Leave or Stay, and asks whether closing a tab would lose text.
ipcMain.on('guest:link', (event, url: unknown) => noteLink(event.sender, url)) // kept only for a page this window watches
ipcMain.handle('browser:leave-allow', (event, contentsId: unknown, again: unknown) => {
  fromAppWindow(event)
  allowLeave(guestPage(contentsId, event.sender), again === true)
  return true
})
ipcMain.handle('browser:page-unsaved', (event, contentsId: unknown) => {
  fromAppWindow(event)
  return pageHasUnsaved(guestPage(contentsId, event.sender))
})

// Paste in a terminal tab. Only the app window asks: a guest page has no IPC, and the check keeps it so.
ipcMain.handle('clipboard:read', event => (event.sender === win?.webContents ? clipboard.readText() : ''))

const toasts = new Set<Notification>()
const flashingWindows = new WeakSet<BrowserWindow>()
const flashUntilFocused = (target: BrowserWindow) => {
  if (flashingWindows.has(target)) return
  flashingWindows.add(target)
  target.flashFrame(true)
  target.once('focus', () => {
    flashingWindows.delete(target)
    if (!target.isDestroyed()) target.flashFrame(false)
  })
}
ipcMain.handle('notify:show', (event, payload: unknown) => {
  if (event.sender !== win?.webContents) return false
  const n = payload as { title?: unknown; body?: unknown; sessionId?: unknown; silent?: unknown } | null
  if (!n || typeof n.title !== 'string' || !Notification.isSupported()) return false
  const toast = new Notification({ title: n.title.slice(0, 120), body: String(n.body ?? '').slice(0, 220), silent: n.silent === true })
  toasts.add(toast) // Windows may collect a toast nobody holds before its click arrives
  toast.on('close', () => toasts.delete(toast))
  toast.on('click', () => {
    toasts.delete(toast)
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    win.webContents.send('notify:open', typeof n.sessionId === 'string' ? n.sessionId : null)
  })
  toast.show()
  if (win && !win.isDestroyed() && !win.isFocused()) flashUntilFocused(win)
  return true
})

// Another browser's bookmark export, picked by the user in the drawer of any app window. Main reads and parses it: the window
// gets titles and addresses, never the file's text. The dialog opens over the window that asked.
ipcMain.handle('bookmarks:import-html', async event => {
  fromAppWindow(event)
  const owner = BrowserWindow.fromWebContents(event.sender)
  if (!owner) return { canceled: true, items: [] }
  const picked = await pickOpen(owner, { title: 'Import bookmarks (the HTML file a browser exports)', filters: [{ name: 'Bookmark files', extensions: ['html', 'htm'] }, { name: 'All files', extensions: ['*'] }], properties: ['openFile'] })
  return picked.canceled || !picked.filePaths[0] ? { canceled: true, items: [] } : readBookmarksFile(picked.filePaths[0])
})

// A browser tab leaves for a window of its own. Any app window may ask (a browser window can split again); the tab is
// reduced to an address or a mailbox by main, and a point on screen places the new window (a tab dragged out).
ipcMain.handle('popout:open', (event, tab: unknown, at: unknown) => {
  fromAppWindow(event)
  const clean = tab == null ? null : cleanPopoutTab(tab)
  if (tab != null && !clean) return false
  const p = at as { x?: unknown; y?: unknown } | null | undefined
  const onScreen = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 100_000 // a point on some display, not a number that breaks the window's creation
  const point = onScreen(p?.x) && onScreen(p?.y) ? { x: p.x, y: p.y } : undefined
  return popouts.openTab(clean, point)
})
// Restores a saved multi-tab browser window from a saved loadout at its saved bounds & maximized state.
ipcMain.handle('popout:open-window', (event, spec: unknown) => {
  fromMainWindow(event)
  const clean = cleanPopoutWindowSpec(spec)
  if (!clean) return false
  return popouts.openWindow(clean)
})
ipcMain.handle('popout:take-init', event => {
  const slot = popouts.slotOf(event.sender)
  return slot ? popouts.takeInit(slot) : null
})
// Captures every open browser window's geometry + ordered tabs (with Work/Personal profiles) and flushes browser cookie jars to disk so saved loadouts preserve logged-in state cleanly.
ipcMain.handle('popout:layout-snapshot', async event => {
  fromMainWindow(event)
  await Promise.all(BROWSER_PARTITIONS.map(p => session.fromPartition(p).cookies.flushStore().catch(() => {})))
  const out: PopoutWindowSpec[] = []
  for (const geo of popouts.geometries()) {
    const rawTabs = farTabs.get(geo.slot) ?? []
    const tabs: PopoutTab[] = []
    let activeIndex = 0
    for (const rt of rawTabs) {
      const clean = cleanPopoutTab(rt)
      if (!clean) continue
      if (rt.active) activeIndex = tabs.length
      tabs.push(clean)
    }
    if (tabs.length > 0) {
      out.push({ slot: geo.slot, ...(geo.bounds ? { bounds: geo.bounds } : {}), ...(geo.maximized ? { maximized: true } : {}), tabs, activeIndex })
    }
  }
  return out
})
// Guest <webview> Alt + mouse wheel zoom forwarding (from isolated zero-global preload/guest.ts).
ipcMain.on('guest:zoom-wheel', (event, dir: unknown) => {
  if (dir !== 'in' && dir !== 'out') return
  const sender = event.sender
  if (!sender || sender.isDestroyed() || sender.getType() !== 'webview') return
  const host = sender.hostWebContents
  if (!host || host.isDestroyed() || !isAppWindow(host)) return
  voiceControlMain?.cancelPtt()
  host.send('viewport:shortcut', dir === 'in' ? 'zoom+' : 'zoom-')
})
// A browser window hands a tab back to the canvas (or a file one of its pages asked to open). Only a browser window may.
ipcMain.handle('popout:dock', (event, item: unknown) => {
  if (!popouts.isHost(event.sender)) throw new Error('only a browser window can hand a tab back to the canvas')
  const clean = cleanDockItem(item)
  if (!clean || !win || win.isDestroyed()) return false
  win.webContents.send('popout:docked', clean)
  if (win.isMinimized()) win.restore()
  win.focus()
  return true
})
// Cross-window tab drag & merge: Popout <-> Popout, Canvas <-> Popout, or drag to empty desktop.
registerTabDragIpc(ipcMain, {
  isAppWindow,
  windowOf: contents => BrowserWindow.fromWebContents(contents),
  allWindows: () => [
    ...(win && !win.isDestroyed() ? [{ window: win, focusedAt: windowFocusAt.get(win) ?? 0, slot: null }] : []),
    ...popouts.windows().map(w => ({ window: w, focusedAt: windowFocusAt.get(w) ?? 0, slot: popouts.slotOf(w.webContents) }))
  ],
  cursorPoint: () => screen.getCursorScreenPoint(),
  openNewPopout: (tab, at) => popouts.openTab(tab, at),
  clampPosition: (point, bounds) => {
    const wa = screen.getDisplayNearestPoint(point).workArea
    const x = Math.max(wa.x, Math.min(Math.round(point.x), wa.x + wa.width - Math.min(bounds.width, wa.width)))
    const y = Math.max(wa.y, Math.min(Math.round(point.y), wa.y + wa.height - Math.min(bounds.height, wa.height)))
    return { x, y }
  },
  onMergedToPopout: (slot, tab) => {
    if (!tab.id) return
    const existing = farTabs.get(slot) ?? []
    if (existing.some(t => t.id === tab.id)) return
    const seeded = cleanRemoteTabs([{ ...tab, active: true }])
    if (!seeded.length) return
    farTabs.set(slot, [...existing.map(t => ({ ...t, active: undefined })), ...seeded])
    tellFarTabs()
  }
})
// A browser window says what its tabs are, whenever they change. Only a browser window's own page is heard, for its own slot.
ipcMain.on('popout:tabs', (event, tabs: unknown) => {
  const slot = popouts.slotOf(event.sender)
  if (!slot) return
  farTabs.set(slot, cleanRemoteTabs(tabs))
  markFarReady(slot)
  tellFarTabs()
})
ipcMain.handle('popout:tabs-all', event => { fromMainWindow(event); return Object.fromEntries(farTabs) })
// The Workstation window asks a browser window to act on one of its tabs, for Hermes (the tab bridge). Only the Workstation
// window may ask, only the page actions of the bridge, and only of a tab that window reported. Who may act was decided there.
ipcMain.handle('popout:ask', async (event, slot: unknown, request: unknown) => {
  fromMainWindow(event)
  const r = request as { action?: unknown; args?: unknown } | null
  const action = FAR_ACTIONS.find(a => a === r?.action) as FarAction | undefined
  const args = r?.args && typeof r.args === 'object' ? r.args as Record<string, unknown> : {}
  const target = typeof slot === 'string' ? popouts.windowOf(slot) : null
  if (!action || !target || !farTabs.get(slot as string)?.some(tab => tab.id === args.id)) throw new Error('that tab is no longer open in a browser window')
  await waitFarReady(slot as string, target)
  if (target.isDestroyed()) throw new Error('that tab is no longer open in a browser window')
  const answer = await askWindow(target.webContents, 'popout:ask', { action, args })
  if (!answer.ok) throw new Error(answer.error)
  // Shown is shown: the window comes to the top of the others, without taking the keyboard from where the user is typing.
  if (action === 'activate' && !target.isDestroyed()) {
    if (target.isMinimized()) target.restore()
    target.showInactive()
    target.moveTop()
  }
  return answer.result
})
// Comments made on a page in a browser window go into the message field of the conversation open in the Workstation
// window. Only a browser window may hand them over; the shape is checked here and nothing is half taken.
ipcMain.handle('popout:handoff', async (event, pins: unknown, url: unknown) => {
  if (!popouts.isHost(event.sender)) throw new Error('only a browser window hands comments to the Workstation window')
  const clean = cleanAnnotatePins(pins)
  if (typeof clean === 'string') throw new Error(`These comments were not handed over: ${clean}.`)
  if (!win || win.isDestroyed()) throw new Error('the Workstation window is not open')
  // Each screenshot is staged in turn by the Workstation window: a full batch gets the time that takes, so a slow one is
  // never called failed while it is still being added (a second try would add it twice).
  const answer = await askWindow(win.webContents, 'popout:handoff', { pins: clean, url: typeof url === 'string' ? url.slice(0, 8192) : '' }, 180_000)
  if (!answer.ok) throw new Error(answer.error)
  // The comments are in the message field now: that is where the user goes next.
  if (win.isMinimized()) win.restore()
  win.focus()
  return answer.result
})
app.on('before-quit', () => { popouts.setQuitting(); floats.setQuitting(true) })

app.on('second-instance', (_event, _argv, _cwd, data) => {
  const open = (data as { open?: unknown } | null)?.open
  if (Array.isArray(open)) toOpen.push(...handedOver(['', ...open.map(o => String((o as { path?: unknown })?.path ?? ''))]))
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.focus()
  if (toOpen.length) win.webContents.send('file:handed-over')
  else win.webContents.send('update:ended') // Hermes's updater opens this app when it is done: it is asked how that went
})
ipcMain.handle('file:handed-over', event => { fromMainWindow(event); return toOpen.splice(0) })
ipcMain.handle('file-types:get', event => { fromMainWindow(event); return fileTypes(process.execPath, app.isPackaged) })
ipcMain.handle('file-types:set', async (event, on: unknown) => { fromMainWindow(event); if (!app.isPackaged) throw new Error('A development copy is not offered to Windows.'); await setFileTypes(process.execPath, on === true); return fileTypes(process.execPath, true) })
// Windows lets only the user choose, in its own Settings, on the page of this program.
ipcMain.handle('file-types:choose', event => { fromMainWindow(event); return shell.openExternal(`ms-settings:defaultapps?registeredAppUser=${encodeURIComponent('Hermes Workstation')}`) })
if (primary && app.isPackaged) void app.whenReady().then(() => offerFileTypes(process.execPath)).catch(note('file types'))
hardenWebviews(app, () => win, isAppWindow, undefined, ev => voiceControlMain?.emitPtt(ev), c => popouts.slotOf(c), () => {
  if (!pageMenuPopup.isVisible()) return false
  pageMenuPopup.hide()
  return true
}, c => floats.nameOf(c))?.registerIpc(ipcMain)
registerGraphIpc(ipcMain, fromMainWindow)
registerFileIpc(ipcMain, () => win, isAppWindow)
initPicker(ipcMain, () => win)
registerUploadIpc(ipcMain)
registerExplorerIpc(ipcMain, () => win, () => floats.focused())
registerTerminalIpc(ipcMain, () => win)
registerSysInfoIpc(ipcMain, fromMainWindow)
const workflowRecorder = registerWorkflowRecordIpc(ipcMain, () => win, guestPage, () => join(app.getPath('userData'), 'recordings'))
registerLoginOffersIpc(ipcMain, app, () => win, { isHost: isAppWindow, windowOf: contents => BrowserWindow.fromWebContents(contents), hosts: () => [...(win && !win.isDestroyed() ? [win.webContents] : []), ...popouts.windows().map(w => w.webContents)] })
registerHermesApiIpc(ipcMain, () => win, async line => {
  if (!win || win.isDestroyed()) return false
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning', buttons: ['Add server', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
    title: 'Add a local MCP server', message: 'Hermes will run this command each time it connects to the server:',
    detail: `${line}\n\nIt runs with your Windows account's rights. Add it only if you know what it does.`
  })
  return response === 0
}, () => gatewayRef?.getRemoteAdapter()?.searchSessions ?? null)
app.on('will-quit', () => { pageMenuPopup.destroy(); instancesCtrl?.disconnectRemote(); clipHistory.stop(); voiceControlMain?.stop(); releaseVoiceLease(); stopAllVoiceStreams(); stopAllModelLabRuns(); stopAllRapidAskRuns(); stopKanbanStream(); stopTickets(); setAwake(false); workflowRecorder.stopIfActive().catch(note('stopIfActive')) })
/** Catalog artwork for the Capabilities cards, without opening the window's CSP to remote images:
 *  `hw-file://catalog/plugin/<entry name>` is the art of an entry in the catalog Hermes last answered (main holds the
 *  address, https on a GitHub host only), `hw-file://catalog/art/<file>.jpg` is Hermes's own editorial art in its checkout. */
async function catalogArtResponse(rawUrl: string): Promise<Response> {
  const [kind, id = ''] = new URL(rawUrl).pathname.replace(/^\/+/, '').split('/').map(decodeURIComponent)
  if (kind === 'art' && /^[\w-]+\.jpg$/.test(id)) {
    return net.fetch(pathToFileURL(join(hermesCheckout(hermesHome()), 'website', 'static', 'img', 'catalog', id)).href)
  }
  const url = kind === 'plugin' ? catalogArtUrls.get(id) : undefined
  if (!url) return new Response('Not found', { status: 404 })
  // No redirect is followed, so the host that answers is the GitHub host that was checked when the catalog was read.
  // (Electron's net.fetch leaves `res.url` empty, so the final address cannot be checked afterwards: measured 2026-11-27.)
  const res = await net.fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal: AbortSignal.timeout(20_000) })
  const type = res.headers.get('content-type') ?? ''
  // A card needs a thumbnail, not a download: cap both declared and streamed bytes so chunked responses cannot bypass MAX_ART.
  if (!res.ok || !type.startsWith('image/') || Number(res.headers.get('content-length') ?? 0) > MAX_ART) return new Response('Not found', { status: 404 })
  if (!res.body) return new Response('Not found', { status: 404 })
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_ART) { await reader.cancel().catch(() => {}); return new Response('Not found', { status: 404 }) }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  if (total === 0) return new Response('Not found', { status: 404 })
  return new Response(Buffer.concat(chunks, total), { headers: { 'content-type': type, 'cache-control': 'max-age=86400' } })
}

app.whenReady().then(() => {
  if (!primary) return
  // Read-only local media/image handler so ImageView, MediaView and hover previews work identically in dev & packaged builds.
  protocol.handle('hw-file', async request => {
    const host = new URL(request.url).hostname
    if (host === 'thumb') return thumbResponse(request.url).catch(() => new Response(null, { status: 404 }))
    if (host === 'catalog') return catalogArtResponse(request.url).catch(() => new Response('Not found', { status: 404 }))
    if (host === 'favicon') {
      const ses = session.fromPartition('persist:hw-browser')
      return faviconResponse(request.url, checkedFetch(u => net.request({ url: u, session: ses, redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer' }))).catch(() => new Response('Not found', { status: 404 }))
    }
    if (host === 'archive') {
      const parsed = decodeArchiveMediaUrl(request.url)
      if (!parsed) return new Response('Forbidden', { status: 403 })
      const asset = await readZipBinaryEntry(parsed.path, parsed.entry).catch(() => null)
      if (!asset) return new Response('Not found', { status: 404 })
      return new Response(new Uint8Array(asset.buffer), { headers: { 'content-type': asset.mime, 'cache-control': 'no-store' } })
    }
    const rawPath = decodeMediaUrl(request.url)
    let filePath: string
    try { filePath = assertSafeLocalPath(rawPath) } catch { return new Response('Forbidden', { status: 403 }) }
    const kind = viewerFor(filePath)
    if (kind !== 'image' && kind !== 'media') return new Response('Forbidden', { status: 403 })
    try {
      const real = await realpath(filePath)
      if (/^[\\/]{2}/.test(real)) return new Response('Forbidden', { status: 403 })
      const realKind = viewerFor(real)
      if (realKind !== 'image' && realKind !== 'media') return new Response('Forbidden', { status: 403 })
      const info = await stat(real)
      if (!info.isFile()) return new Response('Not found', { status: 404 })
      const res = await net.fetch(pathToFileURL(real).href, { headers: request.headers })
      const ct = res.headers.get('content-type') ?? ''
      const wantedMime = mediaMimeForExt(real)
      if (wantedMime && (!ct || ct === 'application/octet-stream')) {
        const headers = new Headers(res.headers)
        headers.set('content-type', wantedMime)
        return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
      }
      return res
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
  // Chromium checks nothing on Windows until it is told a language. It may fetch that language's word list from Google once; no text is sent.
  for (const ses of [session.defaultSession, ...BROWSER_PARTITIONS.map(p => session.fromPartition(p)), session.fromPartition(FILE_PARTITION)]) {
    try {
      const language = pickSpellCheckerLanguage(ses.availableSpellCheckerLanguages, app.getPreferredSystemLanguages(), app.getLocale())
      if (language) ses.setSpellCheckerLanguages([language])
    } catch { /* no spell checker in this build */ }
  }
  createWindow()
  clipHistory.start()
  // The Workstation window is the app: when it closes, destroy hidden auxiliary windows (pageMenuPopup, voice HUD) and close popouts so window-all-closed fires cleanly.
  win?.on('closed', () => { pageMenuPopup.destroy(); instancesCtrl?.disconnectRemote(); voiceControlMain?.stop(); stopAllVoiceStreams(); stopAllModelLabRuns(); stopAllRapidAskRuns(); stopKanbanStream(); popouts.closeForQuit() })
  popouts.restore()
  const gateway = startGateway(() => win, app.getVersion(), desktopRunning, () => {
    stopAllVoiceStreams()
    stopTickets()
    invalidateModelCatalog()
    invalidateSettingsCaches()
    opsPulse.invalidate()
    clearModelLabKeyCache()
    restartKanbanStream() // after stopTickets: it needs a ticket of the new process
  })
  gatewayRef = gateway
  instancesCtrl = registerInstancesIpc(ipcMain, () => win, gateway, app.getVersion())
  registerSettingsIpc(ipcMain, gateway, () => win)
  registerOpsIpc(ipcMain, () => win, gateway)
  registerModelLabIpc(ipcMain, () => win)
  registerModelLabRunsIpc(ipcMain, () => win)
  registerRapidAskIpc(ipcMain, () => win)
  registerKanbanIpc(ipcMain, () => win)
  registerProjectIpc(ipcMain, () => win, gateway)
  registerVoiceIpc(ipcMain, () => win, gateway)
  voiceControlMain = registerVoiceControlIpc(
    ipcMain,
    () => win,
    () => Boolean((win && !win.isDestroyed() && win.isFocused()) || popouts.windows().some(w => w.isFocused()) || floats.focused())
  )
  startTabBridge(() => win)
  const streamDeck = startStreamDeck({
    ipcMain,
    getWindow: () => win,
    getProfile: () => profileName(hermesHome()),
    url: streamDeckUrl(app.isPackaged)
  })
  win?.on('focus', () => streamDeck.notifyFocus())
  app.on('will-quit', () => streamDeck.stop())
})
app.on('window-all-closed', () => app.quit())
