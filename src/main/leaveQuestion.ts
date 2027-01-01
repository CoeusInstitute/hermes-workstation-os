import type { WebContents } from 'electron'

/** A page that refuses to leave (its own beforeunload handler): keep the page, tell the window, and let the one
 *  answered navigation through. Closing a tab asks the page first without navigating it away. */

interface LeaveState {
  allowedUntil: number
  /** The link pressed last. Chromium asks the page before it names the target of the navigation, so the page's own preload reports it. */
  link: { at: number; url: string } | null
}

const states = new WeakMap<object, LeaveState>()

/** How long an answered Leave waits for its repeated navigation to reach the page. */
export const LEAVE_GRACE_MS = 2_000
/** The same where the target is not known (a page's own script, a form): the press has to be made again by hand. */
export const LEAVE_AGAIN_MS = 15_000
/** How long a press on a link may take to start its navigation. */
const LINK_MS = 5_000
/** A page that does not answer whether it has unsaved text is let go: it must not hold the tab or the app. */
export const UNSAVED_ANSWER_MS = 1_000

/** `url` is empty when nothing says where the page was going. */
export function watchLeaveQuestion(guest: WebContents, ask: (question: { contentsId: number; url: string }) => void): void {
  const state: LeaveState = { allowedUntil: 0, link: null }
  states.set(guest, state)
  guest.on('did-start-navigation', (details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
    if (details.isMainFrame) state.link = null
  })
  guest.on('will-prevent-unload', event => {
    const allowed = Date.now() < state.allowedUntil
    const link = state.link && Date.now() - state.link.at < LINK_MS ? state.link.url : ''
    state.allowedUntil = 0
    state.link = null
    if (allowed) { event.preventDefault(); return }
    ask({ contentsId: guest.id, url: link })
  })
}

/** A link was pressed in this page. */
export function noteLink(guest: WebContents, url: unknown): void {
  const state = states.get(guest)
  if (state && typeof url === 'string' && /^https?:/i.test(url)) state.link = { at: Date.now(), url }
}

/** Lets the next unload of this page through once, for a navigation the user answered with Leave. */
export function allowLeave(guest: WebContents, again = false): void {
  const state = states.get(guest)
  if (state) state.allowedUntil = Date.now() + (again ? LEAVE_AGAIN_MS : LEAVE_GRACE_MS)
}

// Mirrors Hermes Desktop's check: a page the user never touched may not object, as in any browser.
const ASK_FRAME = `(() => {
  if (!navigator.userActivation || !navigator.userActivation.hasBeenActive) return false
  const event = document.createEvent('BeforeUnloadEvent')
  event.initEvent('beforeunload', false, true)
  window.dispatchEvent(event)
  return event.defaultPrevented || !!event.returnValue
})()`

/** Whether any frame of the page holds unsaved text, asked without navigating it away. */
export async function pageHasUnsaved(guest: WebContents, timeoutMs = UNSAVED_ANSWER_MS): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const frames = guest.isDestroyed() || guest.isCrashed() ? [] : guest.mainFrame.framesInSubtree
    const answers = Promise.all(frames.map(frame => frame.executeJavaScript(ASK_FRAME).then(value => value === true, () => false))).then(all => all.includes(true))
    const late = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), timeoutMs) })
    return await Promise.race([answers, late])
  } catch {
    return false
  } finally {
    if (timer) clearTimeout(timer)
  }
}
