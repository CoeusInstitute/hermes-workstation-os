import { dialogOpen } from '../ui/host'

/** Small window-level rules the shell wires up, kept here so they can be driven without the whole App. */

/** A page asked for a new tab: behind when it says so, or when the click came from a page other than the one in view (`inView`, a webContents id). */
export const opensBehind = (request: { from?: number; background?: boolean }, inView: number | undefined): boolean =>
  request.background === true || (request.from !== undefined && request.from !== inView)

/** Ctrl+N starts a new session unless the chord is not exactly that, repeats, was taken already, or a modal is open (every modal here is `aria-modal`). */
export const newSessionKey = (event: Pick<KeyboardEvent, 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey' | 'repeat' | 'defaultPrevented' | 'key'>): boolean =>
  event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && !event.repeat && !event.defaultPrevented && event.key.toLowerCase() === 'n' && !dialogOpen()

/** Coming back to the window rereads the list, at most once per `gap` ms (every return from a canvas page fires `focus`). */
export function watchFocusReload(load: () => Promise<void>, gap = 2000): () => void {
  let last = -Infinity
  const onFocus = () => { const now = Date.now(); if (now - last < gap) return; last = now; void load() }
  window.addEventListener('focus', onFocus)
  return () => window.removeEventListener('focus', onFocus)
}

/** Tells main (which holds a power-save blocker on it) whether any conversation of this window has a turn running: only when that changes, never per token. */
export function watchBusy(stores: () => ReadonlyArray<{ getState(): { turn: { busy: boolean } } }>, setBusy: (busy: boolean) => void, every = 1000): () => void {
  let sent = false
  const check = () => { const busy = stores().some(store => store.getState().turn.busy); if (busy !== sent) { sent = busy; setBusy(busy) } }
  const timer = setInterval(check, every) // a pane's store can appear at any time; one cheap look a second is simpler than following each
  return () => { clearInterval(timer); if (sent) setBusy(false) }
}
