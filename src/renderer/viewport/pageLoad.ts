/**
 * Page loading & failure classification for Canvas browser tabs (`BrowserTab.tsx`).
 * Pure helpers so Electron `<webview>` navigation/error states stay compact and unit-testable.
 */

/** Delay before showing the Thinking Orb so instant / cached loads never flash. */
export const LOAD_SHOW_DELAY_MS = 250
/** Delay before flagging a load as slow and offering an inline Reload alongside Stop. */
export const LOAD_SLOW_MS = 10_000
/** Escalating delays (ms) for automatic retries on transient cold-wake / 502-503-504 failures. */
export const TRANSIENT_RETRY_DELAYS_MS = [1_500, 3_000, 5_000] as const
/** Single post-load grace window (ms) to catch blank SPAs whose dynamic `import()` chunk failed after `load`. */
export const POST_LOAD_BLANK_CHECK_MS = 1_200

const TRANSIENT_HTTP_STATUSES = new Set([502, 503, 504])
export const isTransientHttpStatus = (status: number): boolean => TRANSIENT_HTTP_STATUSES.has(status)

export interface PageLoadInspection {
  blank: boolean
  bareTextError: boolean
  failedCriticalCount: number
  failedStatus: number
  transientAssetFailure: boolean
  hasScripts: boolean
  hasExternalScripts: boolean
}

export type PostLoadDecision =
  | { kind: 'ok' }
  | { kind: 'recheck' }
  | { kind: 'retry'; delayMs: number; attempt: number; maxAttempts: number; reason: string; bypassCache: boolean }
  | { kind: 'fail'; failure: PageFailure }

/**
 * Read-only guest DOM + PerformanceResourceTiming probe run at `did-finish-load` (zero eval/Trusted-Types sinks).
 * Detects blank empty-HTTP responses, bare non-scripted 502/503/504 proxy stubs, and blank SPA shells whose
 * critical `<script>` / `<link rel="stylesheet">` / module chunks failed (e.g. scale-to-zero cold-wake 503 bursts).
 */
export const PAGE_LOAD_INSPECT_SCRIPT = `(() => {
  const body = document.body
  const text = body && typeof body.innerText === 'string' ? body.innerText.trim() : ''
  const visible = window.innerWidth > 0 && window.innerHeight > 0
  const mediaSel = 'img,svg,canvas,video,iframe,embed,object,input,textarea,button,pre'
  const hasVisibleEl = !text && Boolean(body && (visible
    ? Array.from(body.querySelectorAll(mediaSel)).some(el => {
        const r = el.getBoundingClientRect()
        return r.width > 0 && r.height > 0
      })
    : body.querySelector(mediaSel)))
  const blank = !text && !hasVisibleEl
  const hasScripts = Boolean(document.querySelector('script'))
  const hasExternalScripts = Boolean(document.querySelector('script[src]'))
  const hasMediaOrNav = Boolean(body && body.querySelector('img,svg,canvas,video,iframe,embed,object,form,input,a[href]'))
  const bareTextError = !hasScripts && !hasMediaOrNav && text.length <= 600
  let failedCriticalCount = 0
  let failedStatus = 0
  let transientAssetFailure = false
  if (blank && typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
    const originPrefix = location.origin && location.origin !== 'null' ? location.origin + '/' : ''
    const critical = new Set()
    for (const s of document.querySelectorAll('script[src]')) {
      if (s.src) critical.add(s.src)
    }
    for (const l of document.querySelectorAll('link[href]')) {
      const rel = (l.rel || '').toLowerCase()
      if (/\\b(?:stylesheet|modulepreload)\\b/.test(rel) && l.href) critical.add(l.href)
    }
    for (const entry of performance.getEntriesByType('resource')) {
      const name = typeof entry.name === 'string' ? entry.name : ''
      if (!name) continue
      const sameOrigin = Boolean(originPrefix && name.startsWith(originPrefix))
      const isCritical = critical.has(name) || (sameOrigin && (entry.initiatorType === 'script' || /\\.(?:m?js|css)(?:[?#]|$)/i.test(name)))
      if (!isCritical) continue
      const st = typeof entry.responseStatus === 'number' ? entry.responseStatus : -1
      const emptySameOriginNetFail = st === 0 && sameOrigin && entry.transferSize === 0 && entry.decodedBodySize === 0
      if (st >= 400 || emptySameOriginNetFail) {
        failedCriticalCount += 1
        if (st === 502 || st === 503 || st === 504 || st === 429 || emptySameOriginNetFail) transientAssetFailure = true
        if (st >= 500 || (st >= 400 && failedStatus < 500)) failedStatus = st
      }
    }
  }
  return { blank, bareTextError, failedCriticalCount, failedStatus, transientAssetFailure, hasScripts, hasExternalScripts }
})()`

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

/** Plain-English failure when an SPA / HTML shell returns HTTP 200 but required scripts or stylesheets fail and leave the page blank. */
export function classifyAssetFailure(failedStatus: number, failedCount: number, rawUrl: string): PageFailure {
  const url = String(rawUrl ?? '').trim()
  const host = loadLabelHost(url) || 'This site'
  const countLabel = failedCount === 1 ? '1 asset' : `${failedCount} assets`
  const reason = failedStatus >= 400 ? `HTTP ${failedStatus}` : 'network error'
  return {
    kind: 'http',
    title: 'Page assets failed to load',
    detail: `${host} loaded a blank shell because required script or style files failed (${reason}). Reload to try again.`,
    code: `${reason} (${countLabel})`,
    url
  }
}

const isInspection = (value: unknown): value is PageLoadInspection =>
  Boolean(value && typeof value === 'object' && typeof (value as PageLoadInspection).blank === 'boolean')

/**
 * Decides what `BrowserTab` should do after `did-finish-load` (or the single post-load blank check):
 * - Auto-retry transient main-frame `502`/`503`/`504` responses that have no scripts/media (empty or bare proxy stubs),
 *   never touching Cloudflare challenges or custom interactive error pages.
 * - Auto-retry blank SPA shells whose critical scripts/stylesheets failed transiently (`502`/`503`/`504`/`429` or
 *   same-origin transport `0`), e.g. scale-to-zero cloud apps returning partial 503 bursts while waking up.
 * - Schedule one delayed recheck if a page with `<script src>` is still blank at `load` with zero failed assets yet
 *   (catching dynamically imported chunks that fail right after `load`).
 * - Surface a clean failure card once permanent errors occur or retries are exhausted, never leaving a silent blank screen.
 */
export function decidePostLoadAction(input: {
  url: string
  httpError: { status: number; statusText: string } | null
  inspection: PageLoadInspection | null | undefined
  retryCount: number
  postCheckDone: boolean
}): PostLoadDecision {
  const { url, httpError, inspection, retryCount, postCheckDone } = input
  if (!isInspection(inspection)) return { kind: 'ok' }

  const maxAttempts = TRANSIENT_RETRY_DELAYS_MS.length
  const canRetry = retryCount < maxAttempts
  const nextRetry = (reason: string): PostLoadDecision => ({
    kind: 'retry',
    delayMs: TRANSIENT_RETRY_DELAYS_MS[retryCount],
    attempt: retryCount + 1,
    maxAttempts,
    reason,
    bypassCache: retryCount + 1 === maxAttempts
  })

  if (httpError && httpError.status >= 400) {
    const emptyNoScripts = inspection.blank && !inspection.hasScripts
    if (isTransientHttpStatus(httpError.status) && (emptyNoScripts || inspection.bareTextError)) {
      if (canRetry) return nextRetry(`HTTP ${httpError.status}`)
      if (emptyNoScripts) {
        const failure = classifyHttpFailure(httpError.status, httpError.statusText, url)
        if (failure) return { kind: 'fail', failure }
      }
      return { kind: 'ok' }
    }
    if (emptyNoScripts) {
      const failure = classifyHttpFailure(httpError.status, httpError.statusText, url)
      if (failure) return { kind: 'fail', failure }
    }
    // Fall through: if a 4xx/5xx SPA page also had failed critical scripts leaving it blank, let asset handling recover/report it.
    if (!inspection.blank || inspection.failedCriticalCount === 0) return { kind: 'ok' }
  }

  if (!inspection.blank) return { kind: 'ok' }

  if (inspection.failedCriticalCount > 0) {
    const reason = inspection.failedStatus >= 400 ? `HTTP ${inspection.failedStatus}` : 'asset load failed'
    if (inspection.transientAssetFailure && canRetry) return nextRetry(reason)
    return { kind: 'fail', failure: classifyAssetFailure(inspection.failedStatus, inspection.failedCriticalCount, url) }
  }

  if (inspection.hasExternalScripts && !postCheckDone) return { kind: 'recheck' }
  return { kind: 'ok' }
}
