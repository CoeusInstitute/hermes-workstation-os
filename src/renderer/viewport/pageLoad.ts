/**
 * Page loading & failure classification for Canvas browser tabs (`BrowserTab.tsx`).
 * Pure helpers so Electron `<webview>` navigation/error states stay compact and unit-testable.
 */

/** Delay before showing the Thinking Orb so instant / cached loads never flash. */
export const LOAD_SHOW_DELAY_MS = 250
/** Delay before flagging a load as slow and offering an inline Reload alongside Stop. */
export const LOAD_SLOW_MS = 10_000

export type PageFailureKind = 'load' | 'http' | 'crash' | 'stopped'

export interface PageFailure {
  kind: PageFailureKind
  title: string
  detail: string
  code?: string
  url: string
}

/** True for valid http(s) web URLs with a host; false for empty tabs, error pages, malformed URLs, or external schemes. */
export function isNavigablePageUrl(raw: string | null | undefined): boolean {
  const url = String(raw ?? '').trim()
  if (!url || /^about:/i.test(url) || /^chrome-error:/i.test(url)) return false
  try {
    const parsed = new URL(url)
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.host)
  } catch {
    return false
  }
}

/** Short human-readable host label for loading and error copy. */
export function loadLabelHost(raw: string | null | undefined): string {
  const url = String(raw ?? '').trim()
  if (!url) return ''
  try {
    const parsed = new URL(url)
    if (parsed.host) return parsed.host
  } catch { /* fall through */ }
  return url.replace(/^https?:\/\//i, '').split(/[/?#]/)[0] || url
}

/**
 * Maps a Chromium `did-fail-load` main-frame event to a plain-English failure message.
 * Returns `null` for `ERR_ABORTED` (-3), which happens routinely on redirects, downloads, and user stops.
 */
export function classifyLoadFailure(errorCode: number, errorDescription: string, rawUrl: string): PageFailure | null {
  if (errorCode === -3) return null
  const url = String(rawUrl ?? '').trim()
  const host = loadLabelHost(url) || 'This site'
  const code = (errorDescription || '').trim() || `ERR_${Math.abs(errorCode)}`

  if (errorCode === -105 || errorCode === -137) {
    return { kind: 'load', title: "This site can't be reached", detail: `${host}'s address could not be found. Check the URL for typos or check your connection.`, code, url }
  }
  if (errorCode === -106) {
    return { kind: 'load', title: "You're offline", detail: 'No internet connection is available. Reconnect and try again.', code, url }
  }
  if (errorCode === -102) {
    return { kind: 'load', title: 'Connection refused', detail: `${host} refused the connection. The server or local service may not be running.`, code, url }
  }
  if (errorCode === -118 || errorCode === -7) {
    return { kind: 'load', title: 'Connection timed out', detail: `${host} took too long to respond. The server may be overloaded or unreachable.`, code, url }
  }
  if (errorCode === -100 || errorCode === -101 || errorCode === -103 || errorCode === -104 || errorCode === -109 || errorCode === -21) {
    return { kind: 'load', title: 'Connection interrupted', detail: `The connection to ${host} was interrupted before the page finished loading.`, code, url }
  }
  if (errorCode === -324) {
    return { kind: 'load', title: 'No response from server', detail: `${host} didn't send any data.`, code, url }
  }
  if (errorCode === -310) {
    return { kind: 'load', title: 'Too many redirects', detail: `${host} redirected too many times. Opening the sign-in page directly or clearing site cookies may resolve it.`, code, url }
  }
  if ((errorCode <= -200 && errorCode >= -217) || errorCode === -107 || errorCode === -113 || errorCode === -117 || errorCode === -126 || errorCode === -150) {
    return { kind: 'load', title: "Connection isn't secure", detail: `A security certificate or TLS problem stopped ${host} from loading safely.`, code, url }
  }
  if (errorCode === -20 || errorCode === -27 || errorCode === -30) {
    return { kind: 'load', title: 'Page was blocked from loading', detail: `${host} refused to load in this browser view.`, code, url }
  }
  if (errorCode === -300 || errorCode === -301 || errorCode === -302) {
    return { kind: 'load', title: 'Invalid address', detail: "This address isn't a valid web page URL.", code, url }
  }
  return { kind: 'load', title: "This page couldn't be loaded", detail: `${host} failed to load.`, code, url }
}

/** Plain-English failure for a 4xx/5xx HTTP response that returned an empty body (blank page). */
export function classifyHttpFailure(status: number, statusText: string, rawUrl: string): PageFailure | null {
  if (!Number.isFinite(status) || status < 400) return null
  const url = String(rawUrl ?? '').trim()
  const host = loadLabelHost(url) || 'The server'
  const cleanText = (statusText || '').trim()
  const code = cleanText ? `HTTP ${status} ${cleanText}` : `HTTP ${status}`
  return {
    kind: 'http',
    title: `Page returned HTTP ${status}`,
    detail: `${host} responded with ${code} and no page content.`,
    code,
    url
  }
}

/** Plain-English failure for `render-process-gone`; ignores normal `clean-exit`. */
export function classifyCrashFailure(reason: string | undefined, rawUrl: string): PageFailure | null {
  if (reason === 'clean-exit') return null
  const url = String(rawUrl ?? '').trim()
  const clean = (reason || '').trim()
  return {
    kind: 'crash',
    title: 'This page crashed.',
    detail: clean === 'oom'
      ? 'This tab ran out of memory and closed. Reload to open a fresh copy.'
      : 'The page stopped unexpectedly. Reload to open a fresh copy.',
    code: clean && clean !== 'crashed' ? clean : undefined,
    url
  }
}

/** Shown when the user manually stops loading on a blank canvas so it doesn't sit on an empty white frame. */
export function classifyStoppedFailure(rawUrl: string): PageFailure {
  const url = String(rawUrl ?? '').trim()
  const host = loadLabelHost(url) || 'This page'
  return {
    kind: 'stopped',
    title: 'Loading stopped',
    detail: `${host} was stopped before the page finished loading.`,
    url
  }
}
