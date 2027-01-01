// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement as h } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserTab } from '../src/renderer/viewport/BrowserTab'
import {
  classifyAssetFailure,
  classifyCrashFailure,
  classifyHttpFailure,
  classifyLoadFailure,
  classifyStoppedFailure,
  decidePostLoadAction,
  isNavigablePageUrl,
  LOAD_SHOW_DELAY_MS,
  LOAD_SLOW_MS,
  loadLabelHost,
  PAGE_LOAD_INSPECT_SCRIPT,
  POST_LOAD_BLANK_CHECK_MS,
  TRANSIENT_RETRY_DELAYS_MS,
  type PageLoadInspection
} from '../src/renderer/viewport/pageLoad'
import { useTabs } from '../src/renderer/viewport/useTabs'

const w = window as any
const noop = () => {}

const stubWindow = () => {
  const openUrl = vi.fn(async () => undefined)
  w.viewportKeys = { onShortcut: () => noop }
  w.files = { reveal: async () => {} }
  w.shell = new Proxy({}, {
    get: (_t, k) => {
      if (k === 'openUrl') return openUrl
      if (k === 'logins') return new Proxy({}, { get: () => (k2: unknown) => (typeof k2 === 'function' ? noop : Promise.resolve([])) })
      if (String(k).startsWith('on')) return () => noop
      return async () => undefined
    }
  })
  return { openUrl }
}

const healthyInspection = (overrides: Partial<PageLoadInspection> = {}): PageLoadInspection => ({
  blank: false,
  bareTextError: false,
  failedCriticalCount: 0,
  failedStatus: 0,
  transientAssetFailure: false,
  hasScripts: true,
  hasExternalScripts: true,
  ...overrides
})

const mountTab = (url?: string, opts: { active?: boolean; canGoBack?: boolean; execResult?: unknown; execFn?: () => Promise<unknown> } = {}) => {
  const { openUrl } = stubWindow()
  let curUrl = url ?? 'about:blank'
  let loadingNow = false
  const view = render(h(BrowserTab, { tab: { id: 'tab1', kind: 'web', ...(url ? { url } : {}) } as any, active: opts.active ?? true }))
  const wv = view.container.querySelector('webview') as any
  Object.assign(wv, {
    reload: vi.fn(),
    reloadIgnoringCache: vi.fn(),
    stop: vi.fn(() => { loadingNow = false }),
    goBack: vi.fn(),
    goForward: vi.fn(),
    loadURL: vi.fn(() => Promise.resolve()),
    getTitle: () => 'Page',
    canGoBack: () => Boolean(opts.canGoBack),
    canGoForward: () => false,
    getURL: () => curUrl,
    isLoading: () => loadingNow,
    executeJavaScript: vi.fn(opts.execFn ?? (async () => opts.execResult ?? healthyInspection()))
  })
  return {
    ...view,
    wv,
    openUrl,
    setUrl: (u: string) => { curUrl = u },
    setLoading: (v: boolean) => { loadingNow = v }
  }
}

const fire = (el: Element, type: string, props: object = {}) => act(() => { el.dispatchEvent(Object.assign(new Event(type), props)) })

beforeEach(() => {
  vi.useFakeTimers()
  useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }, { id: 'tab1', kind: 'web', url: 'https://initial.example/' }], active: 'tab1', dirty: {} })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('pageLoad pure helpers', () => {
  it('accepts only valid http(s) URLs with a host and rejects blank, malformed, error, file and external schemes', () => {
    expect(isNavigablePageUrl('https://openrouter.ai/models')).toBe(true)
    expect(isNavigablePageUrl('http://localhost:3000')).toBe(true)
    expect(isNavigablePageUrl('https://')).toBe(false)
    expect(isNavigablePageUrl('http://')).toBe(false)
    expect(isNavigablePageUrl('file:///C:/test.html')).toBe(false)
    expect(isNavigablePageUrl('about:blank')).toBe(false)
    expect(isNavigablePageUrl('chrome-error://chromewebdata/')).toBe(false)
    expect(isNavigablePageUrl('mailto:test@example.com')).toBe(false)
    expect(isNavigablePageUrl('javascript:void(0)')).toBe(false)
    expect(isNavigablePageUrl('')).toBe(false)
  })

  it('extracts concise display hosts', () => {
    expect(loadLabelHost('https://portal.azure.com/#home')).toBe('portal.azure.com')
    expect(loadLabelHost('http://localhost:5173/app')).toBe('localhost:5173')
  })

  it('maps Chromium net errors cleanly and ignores ERR_ABORTED (-3)', () => {
    expect(classifyLoadFailure(-3, 'ERR_ABORTED', 'https://a.example/')).toBeNull()
    expect(classifyLoadFailure(-105, 'ERR_NAME_NOT_RESOLVED', 'https://nope.invalid/')?.title).toBe("This site can't be reached")
    expect(classifyLoadFailure(-106, 'ERR_INTERNET_DISCONNECTED', 'https://a.example/')?.title).toBe("You're offline")
    expect(classifyLoadFailure(-102, 'ERR_CONNECTION_REFUSED', 'http://localhost:9999/')?.title).toBe('Connection refused')
    expect(classifyLoadFailure(-118, 'ERR_CONNECTION_TIMED_OUT', 'https://slow.example/')?.title).toBe('Connection timed out')
    expect(classifyLoadFailure(-202, 'ERR_CERT_AUTHORITY_INVALID', 'https://badcert.example/')?.title).toBe("Connection isn't secure")
    expect(classifyLoadFailure(-27, 'ERR_BLOCKED_BY_RESPONSE', 'https://blocked.example/')?.title).toBe('Page was blocked from loading')
    expect(classifyLoadFailure(-310, 'ERR_TOO_MANY_REDIRECTS', 'https://loop.example/')?.title).toBe('Too many redirects')
    expect(classifyLoadFailure(-324, 'ERR_EMPTY_RESPONSE', 'https://empty.example/')?.title).toBe('No response from server')
    expect(classifyLoadFailure(-300, 'ERR_INVALID_URL', 'https://')?.title).toBe('Invalid address')
    expect(classifyLoadFailure(-999, 'ERR_SOMETHING_NEW', 'https://x.example/')).toMatchObject({ title: "This page couldn't be loaded", code: 'ERR_SOMETHING_NEW' })
  })

  it('classifies HTTP error responses, asset failures, crashes and stopped loads', () => {
    expect(classifyHttpFailure(200, 'OK', 'https://a.example/')).toBeNull()
    expect(classifyHttpFailure(502, 'Bad Gateway', 'https://a.example/')).toMatchObject({ kind: 'http', title: 'Page returned HTTP 502', code: 'HTTP 502 Bad Gateway' })
    expect(classifyAssetFailure(503, 6, 'https://cloud-agent-demo.agents.nousresearch.com/')).toMatchObject({
      kind: 'http',
      title: 'Page assets failed to load',
      code: 'HTTP 503 (6 assets)'
    })
    expect(classifyAssetFailure(0, 1, 'https://app.example/')).toMatchObject({
      kind: 'http',
      code: 'network error (1 asset)'
    })
    expect(classifyCrashFailure('clean-exit', 'https://a.example/')).toBeNull()
    expect(classifyCrashFailure('oom', 'https://a.example/')).toMatchObject({ kind: 'crash', title: 'This page crashed.', code: 'oom' })
    expect(classifyStoppedFailure('https://slow.example/')).toMatchObject({ kind: 'stopped', title: 'Loading stopped' })
  })

  it('decides post-load retries for transient 502/503/504 and blank SPAs while sparing Cloudflare challenges and healthy pages', () => {
    const blank503Spa = healthyInspection({ blank: true, failedCriticalCount: 6, failedStatus: 503, transientAssetFailure: true })
    expect(decidePostLoadAction({ url: 'https://agent.example/', httpError: null, inspection: blank503Spa, retryCount: 0, postCheckDone: false })).toEqual({
      kind: 'retry',
      delayMs: TRANSIENT_RETRY_DELAYS_MS[0],
      attempt: 1,
      maxAttempts: TRANSIENT_RETRY_DELAYS_MS.length,
      reason: 'HTTP 503',
      bypassCache: false
    })
    expect(decidePostLoadAction({ url: 'https://agent.example/', httpError: null, inspection: blank503Spa, retryCount: TRANSIENT_RETRY_DELAYS_MS.length - 1, postCheckDone: false })).toMatchObject({
      kind: 'retry',
      bypassCache: true
    })
    expect(decidePostLoadAction({ url: 'https://agent.example/', httpError: null, inspection: blank503Spa, retryCount: TRANSIENT_RETRY_DELAYS_MS.length, postCheckDone: false })).toMatchObject({
      kind: 'fail',
      failure: { title: 'Page assets failed to load', code: 'HTTP 503 (6 assets)' }
    })

    // Permanent asset 404 fails immediately with no retry.
    const blank404Spa = healthyInspection({ blank: true, failedCriticalCount: 1, failedStatus: 404, transientAssetFailure: false })
    expect(decidePostLoadAction({ url: 'https://broken.example/', httpError: null, inspection: blank404Spa, retryCount: 0, postCheckDone: false })).toMatchObject({
      kind: 'fail',
      failure: { code: 'HTTP 404 (1 asset)' }
    })

    // Blank SPA with zero failed assets yet schedules one delayed recheck, then settles as ok if still zero.
    const hydratingSpa = healthyInspection({ blank: true, failedCriticalCount: 0 })
    expect(decidePostLoadAction({ url: 'https://slow-spa.example/', httpError: null, inspection: hydratingSpa, retryCount: 0, postCheckDone: false })).toEqual({ kind: 'recheck' })
    expect(decidePostLoadAction({ url: 'https://slow-spa.example/', httpError: null, inspection: hydratingSpa, retryCount: 0, postCheckDone: true })).toEqual({ kind: 'ok' })

    // Cloudflare 503 challenge carries text and scripts -> never auto-reloaded.
    const cfChallenge = healthyInspection({ blank: false, bareTextError: false, hasScripts: true })
    expect(decidePostLoadAction({ url: 'https://protected.example/', httpError: { status: 503, statusText: 'Service Unavailable' }, inspection: cfChallenge, retryCount: 0, postCheckDone: false })).toEqual({ kind: 'ok' })

    // Bare non-scripted proxy 503 text stub -> auto-retries, then leaves server text if retries exhaust.
    const proxyStub = healthyInspection({ blank: false, bareTextError: true, hasScripts: false, hasExternalScripts: false })
    expect(decidePostLoadAction({ url: 'https://waking.example/', httpError: { status: 503, statusText: 'Service Unavailable' }, inspection: proxyStub, retryCount: 0, postCheckDone: false })).toMatchObject({ kind: 'retry', reason: 'HTTP 503' })
    expect(decidePostLoadAction({ url: 'https://waking.example/', httpError: { status: 503, statusText: 'Service Unavailable' }, inspection: proxyStub, retryCount: TRANSIENT_RETRY_DELAYS_MS.length, postCheckDone: false })).toEqual({ kind: 'ok' })

    // Non-transient empty HTTP 500 fails immediately without retry.
    const emptyNoScripts = healthyInspection({ blank: true, bareTextError: true, hasScripts: false, hasExternalScripts: false })
    expect(decidePostLoadAction({ url: 'https://api.example/err', httpError: { status: 500, statusText: 'Internal Server Error' }, inspection: emptyNoScripts, retryCount: 0, postCheckDone: false })).toMatchObject({
      kind: 'fail',
      failure: { title: 'Page returned HTTP 500' }
    })
  })
})

describe('BrowserTab Thinking Orb loader and failure states', () => {
  it('does not flash the Thinking Orb for an instant load (< 250 ms)', () => {
    const { container, wv } = mountTab('https://fast.example/')
    expect(container.querySelector('[data-page-loader="pending"]')).not.toBeNull()
    expect(screen.queryByRole('status')).toBeNull()

    act(() => { vi.advanceTimersByTime(100) })
    fire(wv, 'dom-ready')
    act(() => { vi.advanceTimersByTime(LOAD_SHOW_DELAY_MS + 100) })

    expect(container.querySelector('[data-page-loader]')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('shows the Thinking Orb on the canvas blank page once loading passes the instant delay, updates on redirect and slow wait, and clears on dom-ready', () => {
    const { container, wv } = mountTab('https://slow.example/app')
    act(() => { vi.advanceTimersByTime(LOAD_SHOW_DELAY_MS) })

    const loader = container.querySelector('[data-page-loader="visible"]')
    expect(loader).not.toBeNull()
    expect(loader!.className).toContain('bg-bg')
    expect(loader!.className).toContain('overflow-y-auto')
    expect(loader!.querySelector('.orb')).not.toBeNull()
    expect(screen.getByRole('status').textContent).toContain('Loading slow.example')

    // Server redirect updates the displayed host without resetting the visible loader.
    fire(wv, 'did-redirect-navigation', { url: 'https://login.slow.example/auth', isMainFrame: true, isInPlace: false })
    expect(screen.getByRole('status').textContent).toContain('Loading login.slow.example')

    // Past 10 s: slow notice and inline Reload appear alongside Stop.
    act(() => { vi.advanceTimersByTime(LOAD_SLOW_MS) })
    expect(screen.getByRole('status').textContent).toContain('Still waiting for a response')
    expect(screen.getByRole('button', { name: /^Reload$/ })).not.toBeNull()

    fire(wv, 'dom-ready')
    expect(container.querySelector('[data-page-loader]')).toBeNull()
  })

  it('leaves an idle about:blank tab clean and ignores stale about:blank dom-ready once a real URL starts loading', () => {
    const { container, wv, setUrl } = mountTab()
    act(() => { vi.advanceTimersByTime(LOAD_SHOW_DELAY_MS + 100) })
    expect(container.querySelector('[data-page-loader]')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()

    // User enters a slow URL before about:blank finishes its own dom-ready.
    const field = screen.getByLabelText('Address')
    fireEvent.change(field, { target: { value: 'https://portal.azure.com/' } })
    fireEvent.keyDown(field, { key: 'Enter' })

    fire(wv, 'dom-ready') // curUrl is still about:blank: must not dismiss the pending load
    act(() => { vi.advanceTimersByTime(LOAD_SHOW_DELAY_MS) })
    expect(container.querySelector('[data-page-loader="visible"]')).not.toBeNull()
    expect(screen.getByRole('status').textContent).toContain('Loading portal.azure.com')

    setUrl('https://portal.azure.com/')
    fire(wv, 'did-navigate', { url: 'https://portal.azure.com/' })
    fire(wv, 'dom-ready')
    expect(container.querySelector('[data-page-loader]')).toBeNull()
  })

  it('ignores subframe loads, in-page SPA navigations, and ERR_ABORTED (-3)', () => {
    const { container, wv } = mountTab('https://app.example/')
    fire(wv, 'dom-ready')

    fire(wv, 'did-start-navigation', { url: 'https://ads.example/frame', isMainFrame: false, isInPlace: false })
    fire(wv, 'did-start-navigation', { url: 'https://app.example/#section', isMainFrame: true, isInPlace: true })
    act(() => { vi.advanceTimersByTime(LOAD_SHOW_DELAY_MS + 100) })
    expect(container.querySelector('[data-page-loader]')).toBeNull()

    fire(wv, 'did-fail-load', { isMainFrame: false, errorCode: -105, errorDescription: 'ERR_NAME_NOT_RESOLVED', validatedURL: 'https://ads.example/frame' })
    fire(wv, 'did-fail-load', { isMainFrame: true, errorCode: -3, errorDescription: 'ERR_ABORTED', validatedURL: 'https://app.example/' })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows the canvas fail screen on main-frame did-fail-load, survives Electron 44 dom-ready/did-finish-load on the failed URL, syncs address/tab, and wires Try again, Go back and Open in browser', () => {
    const { container, wv, openUrl, setUrl } = mountTab('https://good.example/', { canGoBack: true })
    fire(wv, 'dom-ready')

    // User clicks a broken link: Electron 44 reports the failed https:// URL on did-fail-load AND subsequent dom-ready/did-finish-load.
    setUrl('https://broken.invalid/')
    fire(wv, 'did-fail-load', { isMainFrame: true, errorCode: -105, errorDescription: 'ERR_NAME_NOT_RESOLVED', validatedURL: 'https://broken.invalid/' })
    fire(wv, 'dom-ready')
    fire(wv, 'did-finish-load')

    const alert = screen.getByRole('alert')
    expect(container.querySelector('[data-page-error="load"]')).toBe(alert)
    expect(alert.className).toContain('overflow-y-auto')
    expect(alert.textContent).toContain("This site can't be reached")
    expect(alert.textContent).toContain('ERR_NAME_NOT_RESOLVED')
    expect(alert.textContent).toContain('https://broken.invalid/')
    // Address bar and tab URL reflect the failed address rather than the stale previous page.
    expect((screen.getByLabelText('Address') as HTMLInputElement).value).toBe('https://broken.invalid/')
    const synced = useTabs.getState().tabs.find(t => t.id === 'tab1')
    expect(synced && 'url' in synced ? synced.url : null).toBe('https://broken.invalid/')

    fireEvent.click(screen.getByRole('button', { name: /Open in browser/i }))
    expect(openUrl).toHaveBeenCalledWith('https://broken.invalid/')

    // Go back delegates to wv.goBack() and waits for did-start-navigation/did-navigate to clear failure atomically (no chrome-error:// flash).
    fireEvent.click(screen.getByRole('button', { name: /Go back/i }))
    expect(wv.goBack).toHaveBeenCalled()
    expect(screen.queryByRole('alert')).not.toBeNull()
    fire(wv, 'did-start-navigation', { url: 'https://good.example/', isMainFrame: true, isInPlace: false })
    expect(screen.queryByRole('alert')).toBeNull()

    // Trigger failure again and retry via Try again.
    fire(wv, 'did-fail-load', { isMainFrame: true, errorCode: -118, errorDescription: 'ERR_CONNECTION_TIMED_OUT', validatedURL: 'https://broken.invalid/' })
    expect(screen.getByRole('alert').textContent).toContain('Connection timed out')
    fireEvent.click(screen.getByRole('button', { name: /Try again/i }))
    expect(wv.loadURL).toHaveBeenCalledWith('https://broken.invalid/')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('catches empty HTTP 500 responses immediately at did-finish-load while leaving SPA / custom 404 pages untouched', async () => {
    const emptyNoScripts = healthyInspection({ blank: true, bareTextError: true, hasScripts: false, hasExternalScripts: false })
    const empty = mountTab('https://api.example/down', { execResult: emptyNoScripts })
    fire(empty.wv, 'did-frame-navigate', { url: 'https://api.example/down', httpResponseCode: 500, httpStatusText: 'Internal Server Error', isMainFrame: true })
    // Must not trigger on dom-ready (SPAs have not hydrated yet); triggers on did-finish-load.
    fire(empty.wv, 'dom-ready')
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('alert')).toBeNull()

    fire(empty.wv, 'did-finish-load')
    await act(async () => { await Promise.resolve() })
    expect(empty.wv.executeJavaScript).toHaveBeenCalledWith(PAGE_LOAD_INSPECT_SCRIPT)
    expect(screen.getByRole('alert').textContent).toContain('Page returned HTTP 500')
    empty.unmount()

    const custom404 = mountTab('https://github.com/missing-repo', { execResult: healthyInspection({ blank: false }) })
    fire(custom404.wv, 'did-frame-navigate', { url: 'https://github.com/missing-repo', httpResponseCode: 404, httpStatusText: 'Not Found', isMainFrame: true })
    fire(custom404.wv, 'dom-ready')
    fire(custom404.wv, 'did-finish-load')
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('auto-retries blank SPAs whose critical scripts returned HTTP 503 (e.g. waking cloud apps), recovers cleanly, and preserves #hash reloads', async () => {
    let attempt = 0
    const view = mountTab('https://cloud-agent-demo.agents.nousresearch.com/#/capabilities', {
      execFn: async () => {
        attempt += 1
        return attempt === 1
          ? healthyInspection({ blank: true, failedCriticalCount: 6, failedStatus: 503, transientAssetFailure: true })
          : healthyInspection({ blank: false })
      }
    })

    fire(view.wv, 'dom-ready')
    fire(view.wv, 'did-finish-load')
    await act(async () => { await Promise.resolve() })

    // Shows immediate retry loader with Retry now & Stop while waiting to reload.
    expect(screen.getByRole('status').textContent).toContain('Retrying cloud-agent-demo.agents.nousresearch.com')
    expect(screen.getByRole('status').textContent).toContain('HTTP 503')
    expect(screen.getByRole('button', { name: /Retry now/i })).not.toBeNull()
    expect(view.wv.reload).not.toHaveBeenCalled()

    // Automatic retry fires after the first backoff delay using wv.reload() (preserving #/capabilities & cached 200 immutable assets).
    act(() => { vi.advanceTimersByTime(TRANSIENT_RETRY_DELAYS_MS[0]) })
    expect(view.wv.reload).toHaveBeenCalledTimes(1)
    expect(view.wv.loadURL).not.toHaveBeenCalled()

    // Retry navigation starts, commits, and renders cleanly -> loader clears with zero alert.
    fire(view.wv, 'did-start-navigation', { url: 'https://cloud-agent-demo.agents.nousresearch.com/#/capabilities', isMainFrame: true, isInPlace: false })
    fire(view.wv, 'dom-ready')
    fire(view.wv, 'did-finish-load')
    await act(async () => { await Promise.resolve() })
    expect(view.container.querySelector('[data-page-loader]')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    view.unmount()
  })

  it('catches blank SPAs whose dynamic import chunk fails after load via the single post-load recheck', async () => {
    let call = 0
    const view = mountTab('https://app.example/', {
      execFn: async () => {
        call += 1
        if (call === 1) return healthyInspection({ blank: true, failedCriticalCount: 0, hasExternalScripts: true })
        if (call === 2) return healthyInspection({ blank: true, failedCriticalCount: 1, failedStatus: 503, transientAssetFailure: true })
        return healthyInspection({ blank: false })
      }
    })

    fire(view.wv, 'dom-ready')
    fire(view.wv, 'did-finish-load')
    await act(async () => { await Promise.resolve() })
    // No loader flash during healthy hydration grace window.
    expect(view.container.querySelector('[data-page-loader]')).toBeNull()

    // Post-load check detects the late dynamic-import 503 and schedules automatic retry.
    await act(async () => {
      vi.advanceTimersByTime(POST_LOAD_BLANK_CHECK_MS)
      await Promise.resolve()
    })
    expect(screen.getByRole('status').textContent).toContain('Retrying app.example')
    act(() => { vi.advanceTimersByTime(TRANSIENT_RETRY_DELAYS_MS[0]) })
    expect(view.wv.reload).toHaveBeenCalledTimes(1)
    view.unmount()
  })

  it('bounds transient retries, bypasses cache on the final retry, and surfaces a failure card without infinite loops', async () => {
    const empty503 = healthyInspection({ blank: true, bareTextError: true, hasScripts: false, hasExternalScripts: false })
    const view = mountTab('https://cold.example/', { execResult: empty503 })

    for (let i = 0; i < TRANSIENT_RETRY_DELAYS_MS.length; i += 1) {
      fire(view.wv, 'did-frame-navigate', { url: 'https://cold.example/', httpResponseCode: 503, httpStatusText: 'Service Unavailable', isMainFrame: true })
      fire(view.wv, 'dom-ready')
      fire(view.wv, 'did-finish-load')
      await act(async () => { await Promise.resolve() })
      expect(screen.getByRole('status').textContent).toContain(`retry ${i + 1} of ${TRANSIENT_RETRY_DELAYS_MS.length}`)

      act(() => { vi.advanceTimersByTime(TRANSIENT_RETRY_DELAYS_MS[i]) })
      fire(view.wv, 'did-start-navigation', { url: 'https://cold.example/', isMainFrame: true, isInPlace: false })
    }

    // First two retries use pure GET loadURL; final attempt bypasses HTTP cache.
    expect(view.wv.loadURL).toHaveBeenCalledTimes(TRANSIENT_RETRY_DELAYS_MS.length - 1)
    expect(view.wv.reloadIgnoringCache).toHaveBeenCalledTimes(1)

    // Fourth consecutive 503 stops retrying and shows the canvas failure card.
    fire(view.wv, 'did-frame-navigate', { url: 'https://cold.example/', httpResponseCode: 503, httpStatusText: 'Service Unavailable', isMainFrame: true })
    fire(view.wv, 'dom-ready')
    fire(view.wv, 'did-finish-load')
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole('alert').textContent).toContain('Page returned HTTP 503')

    // No further timers fire after exhaustion.
    act(() => { vi.advanceTimersByTime(30_000) })
    expect(view.wv.loadURL).toHaveBeenCalledTimes(TRANSIENT_RETRY_DELAYS_MS.length - 1)
    expect(view.wv.reloadIgnoringCache).toHaveBeenCalledTimes(1)
    view.unmount()
  })

  it('cancels pending automatic retry immediately when Stop is clicked', async () => {
    const blank503Spa = healthyInspection({ blank: true, failedCriticalCount: 2, failedStatus: 503, transientAssetFailure: true })
    const view = mountTab('https://cold-spa.example/#/chat', { execResult: blank503Spa })
    fire(view.wv, 'dom-ready')
    fire(view.wv, 'did-finish-load')
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole('status').textContent).toContain('Retrying cold-spa.example')

    fireEvent.click(screen.getByRole('button', { name: /^Stop$/ }))
    expect(screen.getByRole('alert').textContent).toContain('Loading stopped')
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(view.wv.reload).not.toHaveBeenCalled()
    expect(view.wv.loadURL).not.toHaveBeenCalled()
    view.unmount()
  })

  it('uses wv.reload() when clicking Retry now on a same-URL #hash SPA so Chromium performs a full document reload', async () => {
    const blank503Spa = healthyInspection({ blank: true, failedCriticalCount: 3, failedStatus: 503, transientAssetFailure: true })
    const view = mountTab('https://cloud-agent-demo.agents.nousresearch.com/#/capabilities', { execResult: blank503Spa })
    fire(view.wv, 'dom-ready')
    fire(view.wv, 'did-finish-load')
    await act(async () => { await Promise.resolve() })

    fireEvent.click(screen.getByRole('button', { name: /Retry now/i }))
    expect(view.wv.reload).toHaveBeenCalledTimes(1)
    expect(view.wv.loadURL).not.toHaveBeenCalled()
    view.unmount()
  })

  it('keeps the loader alive when the previous page fires a stale did-finish-load mid-navigation, and slow-load Reload retries the pending URL instead of reloading the old page', () => {
    const { container, wv, setUrl } = mountTab('https://a.example/')
    fire(wv, 'dom-ready')

    // User clicks a slow link to Page B while Page A still has a trailing subresource.
    fire(wv, 'did-start-navigation', { url: 'https://b.example/slow', isMainFrame: true, isInPlace: false })
    act(() => { vi.advanceTimersByTime(LOAD_SHOW_DELAY_MS) })
    expect(container.querySelector('[data-page-loader="visible"]')).not.toBeNull()

    // Stale did-finish-load from Page A arrives while Page B has not committed yet: must NOT drop the Thinking Orb!
    fire(wv, 'did-finish-load')
    expect(container.querySelector('[data-page-loader="visible"]')).not.toBeNull()

    // After 10 s, clicking inline Reload retries https://b.example/slow via loadURL (NOT wv.reload() back to Page A), and resets the slow timer!
    act(() => { vi.advanceTimersByTime(LOAD_SLOW_MS) })
    expect(screen.getByRole('status').textContent).toContain('Still waiting for a response')
    fireEvent.click(screen.getByRole('button', { name: /^Reload$/ }))
    expect(wv.loadURL).toHaveBeenCalledWith('https://b.example/slow')
    expect(wv.reload).not.toHaveBeenCalled()
    // Back-to-back retry resets showLoader & slowLoad timers cleanly instead of flashing the slow warning at 0 ms.
    expect(screen.queryByRole('status')).toBeNull()
    act(() => { vi.advanceTimersByTime(LOAD_SHOW_DELAY_MS) })
    expect(screen.getByRole('status').textContent).not.toContain('Still waiting for a response')

    // Once Page B commits and finishes dom-ready, loader clears cleanly.
    setUrl('https://b.example/slow')
    fire(wv, 'did-navigate', { url: 'https://b.example/slow' })
    fire(wv, 'dom-ready')
    expect(container.querySelector('[data-page-loader]')).toBeNull()
  })

  it('rejects malformed http(s) URLs cleanly without sticking the loader or rendering a dead Open in browser button', () => {
    const { container } = mountTab()
    const field = screen.getByLabelText('Address')
    fireEvent.change(field, { target: { value: 'https://' } })
    fireEvent.keyDown(field, { key: 'Enter' })

    expect(container.querySelector('[data-page-loader]')).toBeNull()
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('Invalid address')
    expect(alert.textContent).toContain('ERR_INVALID_URL')
    expect(screen.queryByRole('button', { name: /Open in browser/i })).toBeNull()
  })

  it('stops a slow blank load into a retryable stopped state, and stops an in-flight navigation over a loaded page cleanly', () => {
    // 1. Blank page stopped -> shows retryable stopped message instead of empty white canvas.
    const blank = mountTab('https://hung.example/')
    act(() => { vi.advanceTimersByTime(LOAD_SHOW_DELAY_MS) })
    fireEvent.click(screen.getByRole('button', { name: /^Stop$/ }))
    expect(blank.wv.stop).toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('Loading stopped')
    blank.unmount()

    // 2. Loaded page navigating slowly -> glass overlay over scrim; Stop returns to the loaded page with no error.
    const loaded = mountTab('https://a.example/')
    fire(loaded.wv, 'dom-ready')
    fire(loaded.wv, 'did-start-navigation', { url: 'https://b.example/', isMainFrame: true, isInPlace: false })
    act(() => { vi.advanceTimersByTime(LOAD_SHOW_DELAY_MS) })
    const overlay = loaded.container.querySelector('[data-page-loader="visible"]')!
    expect(overlay.className).toContain('scrim')
    expect(overlay.querySelector('.glass')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^Stop$/ }))
    expect(loaded.wv.stop).toHaveBeenCalled()
    expect(loaded.container.querySelector('[data-page-loader]')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('skips mounting the Thinking Orb while a tab is inactive in the background', () => {
    const { container } = mountTab('https://bg.example/', { active: false })
    act(() => { vi.advanceTimersByTime(LOAD_SHOW_DELAY_MS) })
    expect(container.querySelector('[data-page-loader="visible"]')).not.toBeNull()
    expect(container.querySelector('.orb')).toBeNull()
  })
})
