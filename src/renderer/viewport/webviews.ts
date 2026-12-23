import type { WebviewTag } from 'electron'
import type { FileViewState } from '../../shared/fileObservation'
import { everyDocument } from '../ui/host'

/** The live <webview> of each web or mail tab, by tab id. The tab bridge reads and acts through these elements, so Hermes
 *  drives exactly what the window shows. A tab that has never been opened has no element (its page never loaded). */
const live = new Map<string, WebviewTag>()

export const registerWebview = (id: string, element: WebviewTag | null): void => {
  if (element) live.set(id, element)
  else live.delete(id)
}

export const webviewFor = (id: string): WebviewTag | undefined => live.get(id)

/** Restores host DOM focus to the `<webview>` owning `contentsId`: clicking a host-drawn menu over an out-of-process
 *  guest blurs the guest even when mousedown is prevented, causing replaceMisspelling/cut/copy/paste/selectAll to miss.
 *  shortcut: focuses the guest's top frame only (Electron WebFrameMain has no focus() API for nested iframes), upgrade if Electron exposes subframe focus or if page menus move to a non-focus-stealing surface. */
export function webviewByContentsId(contentsId: number | undefined): WebviewTag | null {
  if (typeof contentsId !== 'number' || typeof document === 'undefined') return null
  for (const doc of everyDocument()) for (const wv of doc.querySelectorAll<WebviewTag>('webview')) {
    try { if (wv.getWebContentsId() === contentsId) return wv } catch { /* webview not attached yet */ }
  }
  return null
}
export function focusWebviewByContentsId(contentsId: number | undefined): boolean {
  const wv = webviewByContentsId(contentsId)
  wv?.focus()
  return Boolean(wv)
}
/** Whether a key pressed inside a page is for the canvas. One pressed in a page of the explorer's preview is not: Ctrl+R there reloaded the tab
 *  behind it. Focus elsewhere in the explorer does not count: the wheel zooms the page under the pointer whatever has the focus. */
export const forCanvas = (): boolean => !document.activeElement?.closest('[data-fx-window] webview')
/** Whether a key was pressed in an explorer window, outside its pages. Ctrl+W in its text editor closed the canvas tab behind it. */
export const inExplorer = (e: Event): boolean => Boolean((e.target as Element | null)?.closest?.('[data-fx-window]')) // by shape: what was made in a popup's own window is no `Element` of this one, back here too

/** What a file tab's viewer last reported about what it is showing ("image 1024 x 768", "could not be shown"), by tab id.
 *  The tab bridge passes it on, so Hermes can check that a file it opened is really on screen before saying so. */
const shown = new Map<string, string>()
export const reportShown = (id: string, status: string | null): void => { if (status) shown.set(id, status); else shown.delete(id) }
export const shownStatus = (id: string): string | undefined => shown.get(id)

/** Live structured state reported by rich file viewers (active PPTX slide, active XLSX sheet, image/video dimensions & duration). */
const viewStates = new Map<string, FileViewState>()
const viewStateListeners = new Set<() => void>()
export const reportViewState = (id: string, state: FileViewState | null): void => {
  if (state) viewStates.set(id, state)
  else viewStates.delete(id)
  for (const fn of viewStateListeners) fn()
}
export const viewStateFor = (id: string): FileViewState | undefined => viewStates.get(id)
export const subscribeViewState = (listener: () => void): (() => void) => {
  viewStateListeners.add(listener)
  return () => { viewStateListeners.delete(listener) }
}

/** Tracks file tabs actively playing audio/video so background tab sleeping never cuts off playback. */
const playingMedia = new Set<string>()
export const setMediaPlaying = (id: string, playing: boolean): void => { if (playing) playingMedia.add(id); else playingMedia.delete(id) }
export const isMediaPlaying = (id: string): boolean => playingMedia.has(id)
