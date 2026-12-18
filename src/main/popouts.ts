import type { BrowserWindow, WebContents } from 'electron'
import { freeSlot, isSlot, type PopoutBounds, type PopoutTab, type PopoutWindowSpec } from '../shared/popout'

/**
 * Browser windows of their own (revision 51): a canvas browser tab moved out of the Workstation window into a second
 * window that runs the same renderer in its browser-only mode (`?popout=<slot>`).
 *
 * - A window is named by its slot ('1' to '8'). Its tabs live in the renderer's storage under that slot; its place on screen
 *   lives here, in a small file. A window the user closes gives its slot up; windows still open when the app quits keep
 *   theirs and come back at the next start, each with its tabs.
 * - A browser window is an app window for the browser's own channels only (logins, page menu, favicons, window buttons):
 *   `isHost` is what those channels check. Everything else (terminals, files, settings, the gateway's prompts) stays with
 *   the Workstation window.
 * - A tab in a browser window is still one of Hermes's tabs (revision 52): the window reports its tabs to main, the
 *   Workstation window names them in the prompt tag and the tab bridge, and an action on one is carried out by the window
 *   that holds the page (`index.ts`, `popout:ask`). Who may act is decided in the Workstation window, as for any tab.
 */
export interface SavedPopout { bounds?: { x: number; y: number; width: number; height: number }; maximized?: boolean }
export type PopoutSlots = Record<string, SavedPopout>

export interface PopoutDeps {
  /** Makes the window for a slot (not shown yet), at its saved place or at `at` (a point on screen, for a tab dragged out).
   *  `restored`: it comes back at the app's start, so it must not take the keyboard from the Workstation window. */
  create(slot: string, saved: SavedPopout | undefined, at: { x: number; y: number } | undefined, restored: boolean): BrowserWindow
  /** Loads the renderer into it with this query. */
  load(win: BrowserWindow, query: Record<string, string>): void
  read(): PopoutSlots
  write(slots: PopoutSlots): void
  /** A new browser window just opened with `tab` (before its renderer boots): main can seed its tab list so there is no gap. */
  opened?(slot: string, tab: PopoutTab | null): void
  /** A window is gone (closed by hand, or with the app): what main kept about it can go. */
  closed?(slot: string): void
}

export function createPopouts(deps: PopoutDeps) {
  const open = new Map<string, BrowserWindow>()
  const pendingInit = new Map<string, { tabs: PopoutTab[]; activeIndex: number }>()
  let quitting = false
  const stored = (): PopoutSlots => { try { const s = deps.read(); return s && typeof s === 'object' ? s : {} } catch { return {} } }
  const store = (change: (slots: PopoutSlots) => void) => { const slots = stored(); change(slots); try { deps.write(slots) } catch { /* losing a window's place is harmless */ } }

  function start(slot: string, query: Record<string, string>, at?: { x: number; y: number }, overrideSaved?: SavedPopout): BrowserWindow {
    const win = deps.create(slot, overrideSaved ?? stored()[slot], at, query.fresh !== '1')
    open.set(slot, win)
    store(slots => { slots[slot] = overrideSaved ? { ...overrideSaved } : (slots[slot] ?? {}) }) // listed from the start, so a crash still brings the window back
    win.on('close', () => { if (!win.isDestroyed()) store(slots => { slots[slot] = { bounds: win.getNormalBounds(), maximized: win.isMaximized() } }) })
    win.on('closed', () => {
      open.delete(slot)
      pendingInit.delete(slot)
      if (!quitting) store(slots => { delete slots[slot] }) // closed by hand: its tabs are closed with it
      deps.closed?.(slot)
    })
    deps.load(win, { popout: slot, ...query })
    return win
  }

  return {
    /** A new browser window holding `tab` (or an empty tab). False when every slot is in use. */
    openTab(tab: PopoutTab | null, at?: { x: number; y: number }): boolean {
      const slot = freeSlot(open.keys())
      if (!slot) return false
      start(slot, { fresh: '1', ...(tab ? { tab: JSON.stringify(tab) } : {}) }, at)
      deps.opened?.(slot, tab)
      return true
    },
    /** Restores a multi-tab browser window from a saved loadout at its saved bounds/maximized state. */
    openWindow(spec: PopoutWindowSpec): boolean {
      const slot = freeSlot(open.keys())
      if (!slot) return false
      const saved: SavedPopout | undefined = spec.bounds || spec.maximized ? { ...(spec.bounds ? { bounds: spec.bounds } : {}), ...(spec.maximized ? { maximized: true } : {}) } : undefined
      const serialized = JSON.stringify(spec.tabs)
      const activeIndex = spec.activeIndex ?? 0
      // Keep large loadouts out of the URL query string (Vite's dev server returns HTTP 431 on >8 KB headers).
      if (serialized.length > 2048) {
        pendingInit.set(slot, { tabs: spec.tabs, activeIndex })
        start(slot, { fresh: '1', init: '1' }, undefined, saved)
      } else {
        start(slot, { fresh: '1', tabs: serialized, activeIndex: String(activeIndex) }, undefined, saved)
      }
      deps.opened?.(slot, spec.tabs[activeIndex] ?? spec.tabs[0] ?? null)
      return true
    },
    /** One-shot read of a large loadout's initial tab list for a newly opened popout window. */
    takeInit(slot: string): { tabs: PopoutTab[]; activeIndex: number } | null {
      const payload = pendingInit.get(slot) ?? null
      pendingInit.delete(slot)
      return payload
    },
    isQuitting: (): boolean => quitting,
    /** Live geometry of every open popout window (for saving into a loadout). */
    geometries(): Array<{ slot: string; bounds?: PopoutBounds; maximized?: boolean }> {
      const out: Array<{ slot: string; bounds?: PopoutBounds; maximized?: boolean }> = []
      for (const [slot, win] of open) {
        if (win.isDestroyed()) continue
        out.push({ slot, bounds: win.getNormalBounds(), maximized: win.isMaximized() })
      }
      return out
    },
    /** The windows that were open when the app last quit, each with the tabs its slot stored. */
    restore(): void {
      // One window that cannot be made (a broken saved place) must not stop the others, nor the app's start that follows.
      for (const slot of Object.keys(stored())) if (isSlot(slot) && !open.has(slot)) { try { start(slot, {}) } catch { open.delete(slot) } }
    },
    /** True for the page of a browser window: the sender check of the browser's own channels. */
    isHost(contents: WebContents | null | undefined): boolean {
      if (!contents) return false
      for (const win of open.values()) if (!win.isDestroyed() && win.webContents === contents) return true
      return false
    },
    windows: (): BrowserWindow[] => [...open.values()].filter(win => !win.isDestroyed()),
    /** The slot of the browser window this page belongs to, or null. */
    slotOf(contents: WebContents | null | undefined): string | null {
      if (contents) for (const [slot, win] of open) if (!win.isDestroyed() && win.webContents === contents) return slot
      return null
    },
    windowOf: (slot: string): BrowserWindow | null => { const win = open.get(slot); return win && !win.isDestroyed() ? win : null },
    /** The app is going down: the windows close but keep their slots, so they are back at the next start. */
    closeForQuit(): void {
      quitting = true
      for (const win of [...open.values()]) if (!win.isDestroyed()) win.close()
    },
    setQuitting(): void { quitting = true },
    /** The quit was called off (unsaved edits, Cancel): a window closed by hand after that gives its slot up again. */
    clearQuitting(): void { quitting = false }
  }
}
export type Popouts = ReturnType<typeof createPopouts>
