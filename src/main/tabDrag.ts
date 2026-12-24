import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import { cleanPopoutTab, pickDropTargetWindow, type DropWindowCandidate, type PopoutBounds, type PopoutDropOutcome, type PopoutTab, type TabTransfer } from '../shared/popout'

/**
 * Main-process coordinator for dragging browser tabs between any two Workstation windows
 * (Popout <-> Popout, Canvas <-> Popout, and Canvas/Popout -> empty desktop).
 *
 * Pure Node (type-only electron imports) so every transfer path and security boundary is unit-tested directly.
 */

export interface AppWindowLike {
  webContents: Pick<WebContents, 'id' | 'send' | 'isDestroyed' | 'once'> & Partial<Pick<WebContents, 'removeListener'>>
  isDestroyed(): boolean
  isVisible(): boolean
  isMinimized(): boolean
  getBounds(): PopoutBounds
  restore(): void
  focus(): void
  setPosition(x: number, y: number): void
}

export interface TabDragDeps {
  isAppWindow(contents: WebContents): boolean
  windowOf(contents: WebContents): AppWindowLike | null
  allWindows(): Array<{ window: AppWindowLike; focusedAt: number; slot: string | null }>
  cursorPoint(): { x: number; y: number }
  openNewPopout(tab: PopoutTab, at: { x: number; y: number }): boolean
  clampPosition(point: { x: number; y: number }, bounds: PopoutBounds): { x: number; y: number }
  onMergedToPopout?(slot: string, tab: PopoutTab): void
}

const cleanInsertIndex = (raw: unknown): number | undefined =>
  typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 500 ? raw : undefined

export function registerTabDragIpc(ipcMain: Pick<IpcMain, 'handle'>, deps: TabDragDeps) {
  let activeDrag: { source: WebContents; tab: PopoutTab; claimed: boolean; onDestroyed: () => void } | null = null

  const clearDrag = () => {
    if (!activeDrag) return
    const prev = activeDrag
    activeDrag = null
    try { prev.source.removeListener?.('destroyed', prev.onDestroyed) } catch { /* already gone */ }
  }

  const clearIfSource = (sender: WebContents) => {
    if (activeDrag && activeDrag.source === sender) clearDrag()
  }

  ipcMain.handle('popout:drag-start', (event: IpcMainInvokeEvent, rawTab: unknown) => {
    if (!deps.isAppWindow(event.sender)) throw new Error('action is for a workstation window only')
    const tab = cleanPopoutTab(rawTab)
    if (!tab) return false
    clearDrag()
    const onDestroyed = () => clearIfSource(event.sender)
    activeDrag = { source: event.sender, tab, claimed: false, onDestroyed }
    event.sender.once('destroyed', onDestroyed)
    return true
  })

  ipcMain.handle('popout:drag-cancel', (event: IpcMainInvokeEvent) => {
    if (!deps.isAppWindow(event.sender)) throw new Error('action is for a workstation window only')
    clearIfSource(event.sender)
    return true
  })

  // Target window's tab strip received an HTML5 `drop` for a tab dragged from another app window.
  ipcMain.handle('popout:claim-drop', (event: IpcMainInvokeEvent, rawTabId: unknown, rawInsertIndex?: unknown) => {
    if (!deps.isAppWindow(event.sender)) throw new Error('action is for a workstation window only')
    const drag = activeDrag
    if (!drag || drag.claimed || drag.source === event.sender) return { ok: false as const }
    if (typeof rawTabId === 'string' && rawTabId && drag.tab.id && drag.tab.id !== rawTabId) return { ok: false as const }
    drag.claimed = true
    const tab = drag.tab
    const insertIndex = cleanInsertIndex(rawInsertIndex)
    const targetEntry = deps.allWindows().find(entry => !entry.window.isDestroyed() && entry.window.webContents === event.sender)
    if (targetEntry?.slot) deps.onMergedToPopout?.(targetEntry.slot, tab)
    if (targetEntry && !targetEntry.window.isDestroyed()) {
      if (targetEntry.window.isMinimized()) targetEntry.window.restore()
      targetEntry.window.focus()
    }
    if (!drag.source.isDestroyed() && tab.id) {
      drag.source.send('popout:tab-transferred', { tabId: tab.id })
    }
    return { ok: true as const, tab, ...(insertIndex !== undefined ? { insertIndex } : {}) }
  })

  // Source window's `dragend`: if the tab was NOT claimed by a target tab strip, either merge into
  // another app window under the cursor, reposition a single-tab popout, or pop out a new window.
  ipcMain.handle('popout:drop-at', (event: IpcMainInvokeEvent, rawTab: unknown, opts?: unknown): { outcome: PopoutDropOutcome } => {
    if (!deps.isAppWindow(event.sender)) throw new Error('action is for a workstation window only')
    const drag = activeDrag
    const wasClaimed = Boolean(drag && drag.source === event.sender && drag.claimed)
    if (drag && drag.source === event.sender) clearDrag()
    if (wasClaimed) return { outcome: 'claimed' }

    const tab = cleanPopoutTab(rawTab)
    if (!tab) return { outcome: 'ignored' }
    const options = opts && typeof opts === 'object' ? opts as { outside?: unknown; above?: unknown; singleTabPopout?: unknown; at?: unknown } : {}
    const point = deps.cursorPoint()

    const candidates: DropWindowCandidate<{ window: AppWindowLike; slot: string | null }>[] = []
    for (const entry of deps.allWindows()) {
      if (entry.window.isDestroyed() || entry.window.webContents === event.sender) continue
      candidates.push({
        window: { window: entry.window, slot: entry.slot },
        bounds: entry.window.getBounds(),
        focusedAt: entry.focusedAt,
        visible: entry.window.isVisible(),
        minimized: entry.window.isMinimized()
      })
    }

    // `above`: let go over its own window, which stands above every other one since the press on the tab. What is behind it takes nothing.
    const hit = options.above === true ? null : pickDropTargetWindow(point, candidates)
    if (hit && !hit.window.isDestroyed()) {
      const transfer: TabTransfer = { tab }
      if (hit.slot) deps.onMergedToPopout?.(hit.slot, tab)
      hit.window.webContents.send('popout:receive-tab', transfer)
      if (hit.window.isMinimized()) hit.window.restore()
      hit.window.focus()
      return { outcome: 'merged' }
    }

    // Not over another app window: only act if the drag actually left the source window.
    if (options.outside !== true) return { outcome: 'ignored' }

    const sourceWin = deps.windowOf(event.sender)
    if (options.singleTabPopout === true && sourceWin && !sourceWin.isDestroyed()) {
      const pos = deps.clampPosition({ x: point.x - 120, y: point.y - 18 }, sourceWin.getBounds())
      sourceWin.setPosition(pos.x, pos.y)
      return { outcome: 'moved' }
    }

    return { outcome: deps.openNewPopout(tab, point) ? 'opened' : 'full' }
  })
}
