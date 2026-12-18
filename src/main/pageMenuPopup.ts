import { BrowserWindow, screen, type IpcMain, type WebContents } from 'electron'
import { join } from 'node:path'
import { pageMenuModel, type PageMenuPayload } from '../shared/pageMenu'

/**
 * Non-focus-stealing glass popup window for `<webview>` right-click menus (`PageMenu`).
 *
 * Why a `focusable: false` BrowserWindow instead of a host-DOM overlay: clicking a host DOM
 * element over an out-of-process `<webview>` moves OS/Chromium focus off the guest, firing `blur`
 * inside Draft.js/X.com/Lexical editors (dropping selection so Copy/Cut/Spell replace silently
 * fail) and dropping Blink focus on `<input>` and nested `<iframe>` fields. A `focusable: false`
 * transparent window shown with `showInactive()` receives clicks without ever blurring the guest.
 */

const PAD = 10 // transparent shadow gutter around `.glass-menu`
const MENU_W = 248
const POPUP_W = MENU_W + PAD * 2

export interface PageMenuPopupController {
  show(host: WebContents, guest: WebContents, payload: PageMenuPayload): void
  hide(): void
  isVisible(): boolean
  destroy(): void
}

function estimateHeight(payload: PageMenuPayload): number {
  const sections = pageMenuModel(payload)
  const items = sections.reduce((sum, s) => sum + s.length, 0)
  const dividers = Math.max(0, sections.length - 1)
  return PAD * 2 + 12 + items * 30 + dividers * 9 + 6
}

function clampToDisplay(anchorX: number, anchorY: number, width: number, height: number): { x: number; y: number; width: number; height: number } {
  const wa = screen.getDisplayNearestPoint({ x: anchorX, y: anchorY }).workArea
  const w = Math.min(width, Math.max(160, wa.width - 16))
  const h = Math.min(height, Math.max(80, wa.height - 16))
  let x = anchorX - PAD
  let y = anchorY - PAD
  if (x + w > wa.x + wa.width) x = anchorX - w + PAD
  if (y + h > wa.y + wa.height) y = anchorY - h + PAD
  x = Math.max(wa.x, Math.min(x, wa.x + wa.width - w))
  y = Math.max(wa.y, Math.min(y, wa.y + wa.height - h))
  return { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) }
}

export function createPageMenuPopup(
  ipcMain: Pick<IpcMain, 'handle' | 'on'>,
  isHost: (sender: WebContents) => boolean,
  onPick: (host: WebContents, guest: WebContents, actionId: string) => boolean
): PageMenuPopupController {
  let popup: BrowserWindow | null = null
  let readyPromise: Promise<void> | null = null
  let resolveReady: (() => void) | null = null
  let visible = false
  let token = 0
  let active: { host: WebContents; hostWin: BrowserWindow; guest: WebContents; anchorX: number; anchorY: number; cleanup: () => void } | null = null

  const detachActive = () => {
    if (!active) return
    const prev = active
    active = null
    try { prev.cleanup() } catch { /* window already gone */ }
  }

  const hide = () => {
    token += 1
    visible = false
    detachActive()
    if (popup && !popup.isDestroyed()) {
      popup.webContents.send('page-menu-popup:hide')
      popup.hide()
    }
  }

  const ensurePopup = (): Promise<void> => {
    if (popup && !popup.isDestroyed() && readyPromise) return readyPromise
    const win = new BrowserWindow({
      width: POPUP_W,
      height: 180,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000', // design-check-ignore: transparent popup window surface
      focusable: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false
      }
    })
    win.setAlwaysOnTop(true, 'pop-up-menu')
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', event => event.preventDefault())
    const recoverPopup = () => { if (popup === win) destroy() }
    win.webContents.on('render-process-gone', recoverPopup)
    win.webContents.on('did-fail-load', recoverPopup)
    win.on('closed', () => {
      if (popup === win) { popup = null; readyPromise = null; resolveReady = null; visible = false; detachActive() }
    })
    popup = win
    readyPromise = new Promise<void>(resolve => {
      resolveReady = resolve
    })
    const url = process.env.ELECTRON_RENDERER_URL
    if (url) void win.loadURL(`${url}${url.includes('?') ? '&' : '?'}pageMenu=1`).catch(recoverPopup)
    else void win.loadFile(join(__dirname, '../renderer/index.html'), { query: { pageMenu: '1' } }).catch(recoverPopup)
    return readyPromise
  }

  ipcMain.on('page-menu-popup:ready', event => {
    if (!popup || popup.isDestroyed() || event.sender !== popup.webContents) return
    resolveReady?.()
    resolveReady = null
  })

  // Trust boundary: ONLY the popup window itself may invoke a pick or report its rendered height, and only for the active token.
  ipcMain.handle('page-menu-popup:pick', (event, pickToken: unknown, actionId: unknown) => {
    if (!popup || popup.isDestroyed() || event.sender !== popup.webContents) throw new Error('forbidden')
    if (pickToken !== token || !active || typeof actionId !== 'string') return false
    const { host, guest } = active
    hide()
    if (host.isDestroyed() || guest.isDestroyed()) return false
    return onPick(host, guest, actionId)
  })

  ipcMain.on('page-menu-popup:size', (event, sizeToken: unknown, height: unknown) => {
    if (!popup || popup.isDestroyed() || event.sender !== popup.webContents) return
    if (sizeToken !== token || !visible || !active) return
    const h = typeof height === 'number' && Number.isFinite(height) ? Math.ceil(height) + PAD * 2 : 0
    if (h < 40 || h > 1200) return
    const next = clampToDisplay(active.anchorX, active.anchorY, POPUP_W, h)
    popup.setBounds(next)
  })

  ipcMain.on('page-menu-popup:dismiss', event => {
    if (isHost(event.sender) || (popup && !popup.isDestroyed() && event.sender === popup.webContents)) hide()
  })

  const show = (host: WebContents, guest: WebContents, payload: PageMenuPayload) => {
    const hostWin = BrowserWindow.fromWebContents(host)
    if (!hostWin || hostWin.isDestroyed() || guest.isDestroyed()) return
    detachActive()
    const myToken = ++token
    const content = hostWin.getContentBounds()
    const anchorX = content.x + Math.round(payload.x)
    const anchorY = content.y + Math.round(payload.y)
    const bounds = clampToDisplay(anchorX, anchorY, POPUP_W, estimateHeight(payload))

    const onHide = () => { if (token === myToken) hide() }
    const onNav = (details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
      if (details.isMainFrame && !details.isSameDocument) onHide()
    }
    hostWin.on('blur', onHide)
    hostWin.on('move', onHide)
    hostWin.on('resize', onHide)
    hostWin.on('minimize', onHide)
    hostWin.on('close', onHide)
    guest.on('did-start-navigation', onNav)
    guest.once('destroyed', onHide)
    active = {
      host,
      hostWin,
      guest,
      anchorX,
      anchorY,
      cleanup: () => {
        if (!hostWin.isDestroyed()) {
          hostWin.removeListener('blur', onHide)
          hostWin.removeListener('move', onHide)
          hostWin.removeListener('resize', onHide)
          hostWin.removeListener('minimize', onHide)
          hostWin.removeListener('close', onHide)
        }
        if (!guest.isDestroyed()) {
          guest.removeListener('did-start-navigation', onNav)
          guest.removeListener('destroyed', onHide)
        }
      }
    }

    void ensurePopup().then(() => {
      if (token !== myToken || !popup || popup.isDestroyed() || hostWin.isDestroyed() || guest.isDestroyed()) return
      popup.setBounds(bounds)
      popup.webContents.send('page-menu-popup:show', { token: myToken, payload })
      visible = true
      popup.setAlwaysOnTop(true, 'pop-up-menu')
      popup.showInactive()
      popup.moveTop()
    })
  }

  const destroy = () => {
    hide()
    resolveReady?.()
    resolveReady = null
    if (popup && !popup.isDestroyed()) popup.destroy()
    popup = null
    readyPromise = null
  }

  return { show, hide, isVisible: () => visible, destroy }
}
