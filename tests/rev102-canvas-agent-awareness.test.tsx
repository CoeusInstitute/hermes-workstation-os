// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChat } from '../src/renderer/chat/useChat'
import {
  TAKEOVER_REFUSAL,
  clearSessionTakeovers,
  handleBridgeRequest,
  handleFarRequest,
  isTabPiloted,
  releaseSessionAgentUse,
  resetAgentUse
} from '../src/renderer/viewport/bridgeHost'
import { registerWebview } from '../src/renderer/viewport/webviews'
import {
  TEXT_SCRIPT,
  clickScript,
  evalScript,
  fillScript,
  hasTextScript,
  inlineEvalScript,
  lookScript,
  snapScript
} from '../src/renderer/viewport/pageScripts'
import { useTabs } from '../src/renderer/viewport/useTabs'
import { Viewport } from '../src/renderer/viewport/Viewport'

const run = (script: string) => (0, eval)(script)

function fakeWebview(url: string, title = 'Portal', body = 'Hello portal') {
  return {
    getURL: () => url,
    getTitle: () => title,
    isLoading: () => false,
    canGoBack: () => false,
    canGoForward: () => false,
    getWebContentsId: () => 42,
    loadURL: vi.fn().mockResolvedValue(undefined),
    goBack: vi.fn(),
    goForward: vi.fn(),
    reload: vi.fn(),
    capturePage: vi.fn(),
    executeJavaScript: vi.fn(async (script: string) => {
      if (script.includes('textDeep') && !script.includes('items')) return body
      if (script.includes('items')) return { title, url, text: body, items: [], more: 0 }
      return { done: true }
    })
  }
}

describe('active agent robot badge across all sessions and popouts', () => {
  const cleanups: Array<() => void> = []

  beforeEach(() => {
    resetAgentUse()
    useChat.setState({ sessionId: 'sess-fg' } as never)
    ;(window as any).shell = {
      popout: { open: vi.fn().mockResolvedValue(true), ask: vi.fn().mockResolvedValue({ ok: true }), list: vi.fn().mockResolvedValue([]) },
      logins: { list: vi.fn().mockResolvedValue([]), fill: vi.fn().mockResolvedValue({ ok: true }) },
      favicons: { get: vi.fn().mockResolvedValue(null) },
      onMaximized: vi.fn(() => () => {}),
      isMaximized: vi.fn().mockResolvedValue(false),
      minimize: vi.fn(),
      maximize: vi.fn(),
      close: vi.fn()
    }
    ;(window as any).viewportKeys = { onShortcut: vi.fn(() => () => {}) }
    ;(window as any).files = { preview: vi.fn(), reveal: vi.fn(), read: vi.fn().mockResolvedValue({ text: 'hello' }) }
    ;(window as any).tabs = { onRequest: vi.fn(() => () => {}) }
    useTabs.setState({
      tabs: [
        { id: 'graph', kind: 'graph' },
        { id: 'user-portal', kind: 'web', url: 'https://patient.athenahealth.com/messages', title: 'Messages' },
        { id: 'shared-mail', kind: 'mail', account: 'gmail', url: 'https://mail.google.com/mail/u/0/', title: 'Gmail' }
      ],
      active: 'user-portal',
      owner: {},
      dirty: {},
      warm: {}
    } as never)
  })

  afterEach(() => {
    while (cleanups.length) cleanups.pop()?.()
    resetAgentUse()
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('shows the active robot icon on a user-opened tab when read or driven by foreground or background sessions, and clears on turn completion', async () => {
    render(<Viewport graph={<div />} />)
    // Register mock webviews after Viewport mounts so BrowserTab's jsdom <webview> ref does not overwrite them.
    registerWebview('user-portal', fakeWebview('https://patient.athenahealth.com/messages', 'Messages', 'Lab results ready') as never)
    registerWebview('shared-mail', fakeWebview('https://mail.google.com/mail/u/0/', 'Gmail', 'Inbox') as never)
    cleanups.push(() => registerWebview('user-portal', null), () => registerWebview('shared-mail', null))

    const portalTab = () => document.querySelector('[data-tab-id="user-portal"]')!
    const mailTab = () => document.querySelector('[data-tab-id="shared-mail"]')!

    // Positive control: user-opened tabs start with no robot badge.
    expect(portalTab().querySelector('[data-agent-active="true"]')).toBeNull()
    expect(portalTab().querySelector('[data-owner]')).toBeNull()

    // Direct user voice reflex (`direct-...`) must NOT light up the agent robot icon.
    await act(async () => {
      await handleBridgeRequest({ id: 'direct-1', action: 'act', args: { tab: 'user-portal', action: 'scroll', to: 'bottom' } })
    })
    expect(portalTab().querySelector('[data-agent-active="true"]')).toBeNull()

    // Foreground session reads user-opened portal tab -> robot icon lights up + isTabPiloted protects from sleep.
    await act(async () => {
      await handleBridgeRequest({ id: 'req-fg-1', action: 'read', args: { tab: 'user-portal', session: 'sess-fg' } })
    })
    const fgBot = portalTab().querySelector('[data-agent-active="true"]')
    expect(fgBot).not.toBeNull()
    expect(fgBot?.getAttribute('title')).toBe('Hermes is actively using this tab')
    expect(portalTab().querySelector('[data-owner]')).toBeNull()
    expect(isTabPiloted('user-portal')).toBe(true)

    // Background session simultaneously drives shared mail tab -> BOTH tabs show active robot badges.
    await act(async () => {
      await handleBridgeRequest({ id: 'req-bg-1', action: 'act', args: { tab: 'shared-mail', action: 'snap', session: 'sess-bg' } })
    })
    expect(portalTab().querySelector('[data-agent-active="true"]')).not.toBeNull()
    expect(mailTab().querySelector('[data-agent-active="true"]')).not.toBeNull()

    // Completing sess-fg clears ONLY user-portal's badge; sess-bg's mail badge stays lit!
    act(() => { releaseSessionAgentUse('sess-fg') })
    expect(portalTab().querySelector('[data-agent-active="true"]')).toBeNull()
    expect(mailTab().querySelector('[data-agent-active="true"]')).not.toBeNull()

    // Completing sess-bg clears shared-mail's badge too.
    act(() => { releaseSessionAgentUse('sess-bg') })
    expect(mailTab().querySelector('[data-agent-active="true"]')).toBeNull()
  })

  it('keeps static ownership robot icon on Hermes-opened tabs after active use completes, and expires idle active badges automatically', async () => {
    vi.useFakeTimers()
    render(<Viewport graph={<div />} />)

    let openedId = ''
    await act(async () => {
      const res = await handleBridgeRequest({ id: 'req-open', action: 'open', args: { kind: 'web', url: 'https://example.com', session: 'sess-bg' } }) as { id?: string; tab?: string }
      openedId = res.id ?? res.tab ?? ''
    })
    const botTab = () => document.querySelector(`[data-tab-id="${openedId}"]`)!
    expect(openedId).not.toBe('')
    expect(botTab().querySelector('[data-agent-active="true"]')).not.toBeNull()
    expect(botTab().querySelector('[data-owner]')).not.toBeNull()

    // Advancing past the 60s hold expires active state, while keeping static data-owner badge.
    act(() => { vi.advanceTimersByTime(61_000) })
    expect(botTab().querySelector('[data-agent-active="true"]')).toBeNull()
    expect(botTab().querySelector('[data-owner]')).not.toBeNull()
  })

  it('shows the active robot icon inside popout browser windows served via handleFarRequest', async () => {
    useTabs.setState({
      tabs: [{ id: 'graph', kind: 'graph' }, { id: 'pop-1', kind: 'web', url: 'https://portal.azure.com', title: 'Azure' }],
      active: 'pop-1',
      owner: {}
    } as never)

    render(<Viewport graph={null} popout />)
    registerWebview('pop-1', fakeWebview('https://portal.azure.com', 'Azure', 'Subscriptions') as never)
    cleanups.push(() => registerWebview('pop-1', null))

    const popTab = () => document.querySelector('[data-tab-id="pop-1"]')!
    expect(popTab().querySelector('[data-agent-active="true"]')).toBeNull()

    await act(async () => {
      await handleFarRequest({ id: '', action: 'read', args: { id: 'pop-1' } })
    })
    expect(popTab().querySelector('[data-agent-active="true"]')).not.toBeNull()
    expect(document.querySelector('[data-agent-blocker]')).toBeNull()

    // Driving the popout tab mounts the Take Over blocker inside the popout window.
    await act(async () => {
      await handleFarRequest({ id: '', action: 'act', args: { id: 'pop-1', action: 'click', text: 'Refresh' } })
    })
    expect(document.querySelector('[data-agent-blocker]')).not.toBeNull()
    fireEvent.click(document.querySelector('[data-agent-blocker]')!)
    expect(document.querySelector('[data-agent-takeover-prompt]')).not.toBeNull()

    // Clicking "Take over" inside the popout drops the shield and reports TAKEOVER_REFUSAL back to the main window.
    const takeoverButtons = screen.getAllByRole('button', { name: /Take over/i })
    fireEvent.click(takeoverButtons[takeoverButtons.length - 1])
    expect(document.querySelector('[data-agent-blocker]')).toBeNull()
    await expect(handleFarRequest({ id: '', action: 'act', args: { id: 'pop-1', action: 'click', text: 'Refresh' } })).rejects.toThrow(TAKEOVER_REFUSAL)
  })

  it('mounts a click-intercepting blocker only while actively driving, warns on click, and stops the agent when Take over is clicked', async () => {
    render(<Viewport graph={<div />} />)
    registerWebview('user-portal', fakeWebview('https://patient.athenahealth.com/messages', 'Messages', 'Lab results ready') as never)
    cleanups.push(() => registerWebview('user-portal', null))

    // Passive read lights robot badge WITHOUT blocking user clicks.
    await act(async () => {
      await handleBridgeRequest({ id: 'req-r1', action: 'read', args: { tab: 'user-portal', session: 'sess-fg' } })
    })
    expect(document.querySelector('[data-tab-id="user-portal"] [data-agent-active="true"]')).not.toBeNull()
    expect(document.querySelector('[data-agent-blocker]')).toBeNull()

    // Active drive mounts the click shield and banner, and stays armed through a follow-up verification read.
    await act(async () => {
      await handleBridgeRequest({ id: 'req-c1', action: 'act', args: { tab: 'user-portal', action: 'click', text: 'Inbox', session: 'sess-fg' } })
    })
    expect(document.querySelector('[data-agent-blocker]')).not.toBeNull()
    expect(document.querySelector('[data-agent-banner]')).not.toBeNull()
    await act(async () => {
      await handleBridgeRequest({ id: 'req-r2', action: 'read', args: { tab: 'user-portal', session: 'sess-fg' } })
    })
    expect(document.querySelector('[data-agent-blocker]')).not.toBeNull()

    // Clicking the blocked page opens the warning dialog; "Let Hermes continue" keeps the shield active.
    fireEvent.click(document.querySelector('[data-agent-blocker]')!)
    expect(document.querySelector('[data-agent-takeover-prompt]')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Let Hermes continue/i }))
    expect(document.querySelector('[data-agent-takeover-prompt]')).toBeNull()
    expect(document.querySelector('[data-agent-blocker]')).not.toBeNull()

    // Clicking the page again and choosing "Take over" removes shield & badge and refuses that session's remaining calls.
    fireEvent.click(document.querySelector('[data-agent-blocker]')!)
    const takeoverBtns = screen.getAllByRole('button', { name: /Take over/i })
    fireEvent.click(takeoverBtns[takeoverBtns.length - 1])
    expect(document.querySelector('[data-agent-blocker]')).toBeNull()
    expect(document.querySelector('[data-tab-id="user-portal"] [data-agent-active="true"]')).toBeNull()

    await expect(handleBridgeRequest({ id: 'req-c2', action: 'act', args: { tab: 'user-portal', action: 'click', text: 'Send', session: 'sess-fg' } })).rejects.toThrow(TAKEOVER_REFUSAL)
    await expect(handleBridgeRequest({ id: 'req-r3', action: 'read', args: { tab: 'user-portal', session: 'sess-fg' } })).rejects.toThrow(TAKEOVER_REFUSAL)
    await expect(handleBridgeRequest({ id: 'req-cl', action: 'close', args: { tab: 'user-portal', session: 'sess-fg' } })).rejects.toThrow(TAKEOVER_REFUSAL)

    // Starting a new turn clears the takeover lock so Hermes can resume on the user's next instruction.
    act(() => { clearSessionTakeovers('sess-fg') })
    await act(async () => {
      await handleBridgeRequest({ id: 'req-c3', action: 'act', args: { tab: 'user-portal', action: 'click', text: 'Send', session: 'sess-fg' } })
    })
    expect(document.querySelector('[data-agent-blocker]')).not.toBeNull()

    // Explicit `canvas show` (`activate`) releases the click shield back to read mode (for computer_use handoff) while keeping the robot badge lit.
    await act(async () => {
      await handleBridgeRequest({ id: 'req-show', action: 'activate', args: { tab: 'user-portal', session: 'sess-fg' } })
    })
    expect(document.querySelector('[data-agent-blocker]')).toBeNull()
    expect(document.querySelector('[data-tab-id="user-portal"] [data-agent-active="true"]')).not.toBeNull()
  })
})

describe('pageScripts Shadow DOM and same-origin iframe traversal + secret protection', () => {
  beforeEach(() => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 120, height: 32, top: 20, bottom: 52, left: 10, right: 130, x: 10, y: 20, toJSON: () => ({})
    } as DOMRect)
    ;(Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = vi.fn()
    if (typeof PointerEvent === 'undefined') {
      ;(globalThis as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = MouseEvent
    }
    const real = window.getComputedStyle.bind(window)
    globalThis.getComputedStyle = ((el: Element) => {
      const own = real(el)
      return { visibility: own.visibility || 'visible', display: own.display || 'block', webkitTextSecurity: 'none' }
    }) as unknown as typeof getComputedStyle
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('reads, snaps, clicks, and fills controls inside nested open Shadow DOM', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const sr1 = host.attachShadow({ mode: 'open' })
    const innerHost = document.createElement('section')
    sr1.appendChild(innerHost)
    const sr2 = innerHost.attachShadow({ mode: 'open' })

    const heading = document.createElement('h1')
    heading.textContent = 'Maine Street Medical Messages'
    const input = document.createElement('input')
    input.type = 'text'
    input.setAttribute('aria-label', 'Reply message')
    const btn = document.createElement('button')
    btn.textContent = 'Send Message'
    let clicked = false
    btn.addEventListener('click', () => { clicked = true })
    sr2.append(heading, input, btn)

    expect(run(TEXT_SCRIPT)).toContain('Maine Street Medical Messages')
    expect(run(hasTextScript('maine street medical'))).toBe(true)

    const snap = run(snapScript(20, 1000))
    expect(snap.text).toContain('Maine Street Medical Messages')
    expect(snap.items.map((i: any) => i.name)).toEqual(expect.arrayContaining(['Reply message', 'Send Message']))

    const look = run(lookScript(20, { filter: 'send' }))
    expect(look.items).toHaveLength(1)
    expect(look.items[0].name).toBe('Send Message')

    const fillRes = run(fillScript({ text: 'Reply message' }, 'Thanks Dr. Smith', false))
    expect(fillRes.done).toBe(true)
    expect(input.value).toBe('Thanks Dr. Smith')

    const clickRes = run(clickScript({ ref: String(look.items[0].n) }))
    expect(clickRes.done).toBe(true)
    expect(clicked).toBe(true)
  })

  it('redacts and refuses JS when a filled password field lives inside an open Shadow DOM (positive security control)', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const sr = host.attachShadow({ mode: 'open' })
    const pwd = document.createElement('input')
    pwd.type = 'password'
    pwd.name = 'portal_password'
    pwd.value = 'SuperSecret123!'
    sr.appendChild(pwd)

    const looked = JSON.stringify(run(lookScript(20)))
    expect(looked).toContain('[redacted]')
    expect(looked).not.toContain('SuperSecret123!')

    const blockedEval = await run(evalScript('1 + 1'))
    expect(blockedEval).toMatchObject({ done: false })
    expect(blockedEval.why).toMatch(/refused/i)

    const blockedInline = await run(inlineEvalScript('1 + 1', 'expression'))
    expect(blockedInline).toMatchObject({ done: false })
    expect(blockedInline.why).toMatch(/refused/i)
  })

  it('reads, snaps, and clicks controls inside an accessible same-origin iframe', () => {
    const iframe = document.createElement('iframe')
    document.body.appendChild(iframe)
    const idoc = iframe.contentDocument!
    idoc.body.innerHTML = '<main><h2>Portal Referral Form</h2><button id="go">Submit Referral</button></main>'
    const btn = idoc.getElementById('go')!
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue({
      width: 100, height: 30, top: 10, bottom: 40, left: 10, right: 110, x: 10, y: 10, toJSON: () => ({})
    } as DOMRect)
    ;(btn as unknown as { scrollIntoView: () => void }).scrollIntoView = vi.fn()
    let clicked = false
    btn.addEventListener('click', () => { clicked = true })

    expect(run(TEXT_SCRIPT)).toContain('Portal Referral Form')
    const snap = run(snapScript(20, 1000))
    expect(snap.text).toContain('Portal Referral Form')
    expect(snap.items.map((i: any) => i.name)).toContain('Submit Referral')
    const res = run(clickScript({ text: 'Submit Referral' }))
    expect(res.done).toBe(true)
    expect(clicked).toBe(true)
  })
})
