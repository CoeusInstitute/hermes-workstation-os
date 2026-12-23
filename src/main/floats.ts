import type { BrowserWindow, DidCreateWindowDetails, HandlerDetails, IpcMain, IpcMainEvent, WebContents, WindowOpenHandlerResponse } from 'electron'
import { type FloatEvent, type FloatVerb, placeFloat, readSpec } from '../shared/float'

/**
 * Popups of the Workstation window in windows of their own (revision 120), so they can stand on any screen.
 *
 * - Such a window is an empty page (`about:blank`) the Workstation's page opened and draws into (`ui/floatWindow.tsx`): one renderer, one
 *   store, so nothing of a popup is handed over or reloaded, and Hermes reaches it as before.
 * - It has no preload and is no app window: `fromMainWindow` and `isAppWindow` refuse it. What it asks for is asked by the Workstation's page.
 * - Only the Workstation's own page opens one, only as an empty page and only under a name of this form.
 */
const NAME = /^hw-float:[\w:-]{1,80}$/
const MOST = 16

export interface FloatDeps {
  owner(): BrowserWindow | null
  /** The work areas of the screens, and where the pointer is. */
  screens(): { areas: { x: number; y: number; width: number; height: number }[]; pointer: { x: number; y: number } }
  /** A window is there: main adds what every window of the app gets (menus, voice key, links). */
  opened(win: BrowserWindow, name: string): void
  fromOwner(event: IpcMainEvent): void
  icon?: string
}

export function createFloats(deps: FloatDeps) {
  const open = new Map<string, BrowserWindow>()
  let quitting = false
  const leaving = new Set<string>(), maxed = new Set<string>()
  const live = (name: unknown) => { const w = typeof name === 'string' ? open.get(name) : undefined; return w && !w.isDestroyed() ? w : null }
  const tell = (event: FloatEvent) => { const w = deps.owner(); if (w && !w.isDestroyed()) w.webContents.send('float:event', event) }
  // The page that draws every one of them is the Workstation's: minimised, it would be slowed down and they with it.
  const pace = () => { const w = deps.owner(); if (w && !w.isDestroyed()) w.webContents.setBackgroundThrottling(open.size === 0) }
  const close = (name: string) => { leaving.add(name); live(name)?.destroy() }

  return {
    /** The answer to the Workstation page's `window.open`, or null when it is not for one of these. */
    allow({ url, frameName, features }: Pick<HandlerDetails, 'url' | 'frameName' | 'features'>): WindowOpenHandlerResponse | null {
      if (!frameName.startsWith('hw-float:')) return null
      const owner = deps.owner()
      if (!owner || url !== 'about:blank' || !NAME.test(frameName) || open.has(frameName) || open.size >= MOST) return { action: 'deny' }
      const spec = readSpec(features), { areas, pointer } = deps.screens()
      if (spec.max) maxed.add(frameName)
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          ...placeFloat(spec, areas, pointer, owner.getContentBounds()),
          minWidth: Math.min(spec.minw ?? 280, spec.w), minHeight: Math.min(spec.minh ?? 140, spec.h),
          show: false, frame: false, autoHideMenuBar: true, title: 'Hermes Workstation', ...(deps.icon ? { icon: deps.icon } : {}),
          backgroundColor: '#1e1d1b', // design-check-ignore: pre-paint only, matches --bg in dark-warm
          webPreferences: { preload: undefined, contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: true, backgroundThrottling: false }
        }
      }
    },
    /** `did-create-window` of the Workstation page. */
    adopt(win: BrowserWindow, { frameName: name, options }: Pick<DidCreateWindowDetails, 'frameName' | 'options'>): void {
      if (!NAME.test(name)) return
      open.set(name, win)
      leaving.delete(name)
      pace()
      const { x, y, width, height } = options
      if (x !== undefined && y !== undefined && width && height) win.setBounds({ x, y, width, height }) // again: made for a screen with another scale, it comes out in the first one's size
      if (maxed.delete(name)) win.once('show', () => win.maximize())
      // Asked for and given differ by a pixel or two on a scaled screen: told as asked, or it would grow each time it opens.
      const asked = { x: x ?? 0, y: y ?? 0, width: width ?? 0, height: height ?? 0 }
      const place = () => { if (win.isDestroyed()) return; const now = win.getNormalBounds(); const b = (['x', 'y', 'width', 'height'] as const).every(k => Math.abs(now[k] - asked[k]) <= 3) ? asked : now; tell({ name, type: 'place', place: { x: b.x, y: b.y, w: b.width, h: b.height, ...(win.isMaximized() ? { max: true } : {}) } }) }
      // Not `moved`: Windows' own keys (Win+Shift+arrow, snapping) move a window without it.
      let settle: ReturnType<typeof setTimeout> | undefined
      for (const event of ['move', 'resize', 'maximize', 'unmaximize', 'show'] as const) win.on(event as 'move', () => { clearTimeout(settle); settle = setTimeout(place, 200) })
      win.on('focus', () => tell({ name, type: 'focus' }))
      win.on('blur', () => tell({ name, type: 'blur' }))
      win.on('close', event => { if (leaving.has(name)) return; event.preventDefault(); if (!quitting) tell({ name, type: 'close' }) })
      win.on('closed', () => { if (open.get(name) === win) open.delete(name); if (!leaving.delete(name)) tell({ name, type: 'gone' }); pace() })
      deps.opened(win, name)
    },
    act(name: unknown, verb: unknown): void {
      // No name: the Workstation itself. Quietly, only out of the taskbar so it does not cover the popup that asked. Else focus moves there (Ask in chat).
      if (name === '') {
        const owner = deps.owner()
        if (!owner) return
        if (verb === 'raise') { if (owner.isMinimized()) owner.restore(); owner.show(); owner.focus() }
        else if (verb === 'raise-quiet' && owner.isMinimized()) owner.showInactive()
        return
      }
      const w = live(name)
      if (!w) return
      switch (verb as FloatVerb) {
        case 'show': w.show(); break
        case 'show-quiet': w.showInactive(); break
        case 'raise': if (w.isMinimized()) w.restore(); w.show(); w.focus(); break
        case 'raise-quiet': w.showInactive(); w.moveTop(); break // Hermes brought it up: the keyboard stays where the user is typing
        case 'minimize': w.minimize(); break
        case 'maximize': if (w.isMaximized()) w.unmaximize(); else w.maximize(); break
        case 'close': close(name as string)
      }
    },
    /** The name of the popup window this page belongs to, or null. */
    nameOf(contents: WebContents | null | undefined): string | null {
      if (contents) for (const [name, w] of open) if (!w.isDestroyed() && w.webContents === contents) return name
      return null
    },
    pageOf: (name: unknown): WebContents | null => live(name)?.webContents ?? null,
    focused: (): BrowserWindow | null => [...open.values()].find(w => !w.isDestroyed() && w.isFocused()) ?? null,
    /** While the app quits a popup is not asked to close: it goes with the Workstation, or stays when the quit is called off. */
    setQuitting(on: boolean): void { quitting = on },
    /** The Workstation's page is gone or loads again: nothing draws into them any more. */
    closeAll(): void { for (const name of [...open.keys()]) close(name) },
    register(ipcMain: IpcMain): void { ipcMain.on('float:act', (event, name, verb) => { deps.fromOwner(event); this.act(name, verb) }) }
  }
}
