import { createContext, type RefObject, useContext } from 'react'

/** Which window a part of the UI is drawn in. A popup can stand in a window of its own (`floatWindow.tsx`), drawn by this same page: there
 *  `window` and `document` are still the Workstation's. What measures, listens, observes or hangs something on the body asks here. */
export type Host = Window & typeof globalThis
export interface FloatControls { isOut: boolean; moveOut(): void; dock(): void; act(verb: 'minimize' | 'maximize'): void }
export const Here = createContext<{ host: Host; /** '' in the Workstation window itself. */ name: string; float: FloatControls | null }>({ host: globalThis.window as Host, name: '', float: null })
export const useHost = (): Host => useContext(Here).host
/** The window an element stands in now. */
export const hostOf = (el: Node | null | undefined): Host => (el?.ownerDocument?.defaultView ?? window) as Host

/** Every window this page draws into: the Workstation's and those of its popups. */
export const hosts = new Map<string, Host>()
export const everyDocument = (): Document[] => [document, ...[...hosts.values()].map(h => h.document)]
let front = '' // the popup window that has the keyboard, '' for the Workstation window
export const setFront = (name: string, on: boolean): void => { if (on) front = name; else if (front === name) front = '' }
export const frontName = (): string => (hosts.has(front) ? front : '')
/** Listens in every window there is now and in those that open later. Answers how to stop. A window that closes is let go at once: kept here, it would stay in memory. */
const watchers = new Set<{ add(host: Host): void; drop(host: Host): void }>()
export function inEveryWindow(attach: (host: Host) => () => void): () => void {
  const off = new Map<Host, () => void>()
  const watch = { add: (host: Host) => { off.set(host, attach(host)) }, drop: (host: Host) => { off.get(host)?.(); off.delete(host) } }
  for (const host of [window as Host, ...hosts.values()]) watch.add(host)
  watchers.add(watch)
  return () => { watchers.delete(watch); for (const stop of off.values()) stop() }
}
/** The keys of a popup that may move between windows: heard in the window its panel stands in at the time. */
export const keysOf = (panel: RefObject<Element | null>, onKey: (e: KeyboardEvent) => void, capture = true): (() => void) => inEveryWindow(host => {
  const hear = (e: KeyboardEvent) => { if (hostOf(panel.current) === host) onKey(e) }
  host.addEventListener('keydown', hear, capture)
  return () => host.removeEventListener('keydown', hear, capture)
})
/** Brings a popup's own window up. False when it has none, or has the keyboard already. */
export function raiseFloat(name: string, quiet = false): boolean {
  const id = [...hosts.keys()].find(k => k.startsWith(`hw-float:${name}:`))
  if (!id || (!quiet && hosts.get(id)!.document.hasFocus())) return false
  window.floats!.act(id, quiet ? 'raise-quiet' : 'raise')
  return true
}
/** Brings a popup up where it stands, or the Workstation when it stands in there (or none is named). */
export function bringUp(name = ''): void {
  if (name && [...hosts.keys()].some(k => k.startsWith(`hw-float:${name}:`))) raiseFloat(name)
  else window.floats?.act('', 'raise')
}
/** Whether a dialog holds the Workstation. One that stands in a window of its own and waits for no answer does not; one that waits does, wherever it stands. */
export function dialogOpen(selector = '[aria-modal="true"]'): boolean {
  return [...document.querySelectorAll(`${selector}, .scrim`)].some(el => {
    const away = [...el.children].map(c => c.getAttribute('data-float-away')).find(Boolean)
    return away ? away === 'held' : el.matches(selector)
  })
}
/** A popup in a window of its own opened something in the Workstation: that comes back when it is minimised. The keyboard stays where it is. */
export const bringHome = (): void => { if (frontName()) window.floats?.act('', 'raise-quiet') }

/** The popup window an element stands in, by the name main knows it by; none in the Workstation window. */
export const floatNameOf = (el: Node): string | undefined => [...hosts].find(([, h]) => h.document === el.ownerDocument)?.[0]
export function addHost(name: string, host: Host): void { hosts.set(name, host); for (const watch of watchers) watch.add(host) }
export function removeHost(name: string): void {
  const host = hosts.get(name)
  hosts.delete(name)
  setFront(name, false)
  if (host) for (const watch of watchers) watch.drop(host)
}
