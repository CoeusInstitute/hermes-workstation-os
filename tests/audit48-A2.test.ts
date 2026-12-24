// @vitest-environment jsdom
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  sessions: new Map<string, any>(),
  ipc: new Map<string, (...args: any[]) => void>(),
  requestHandler: null as null | ((req: any, res: any) => Promise<void>)
}))

vi.mock('electron', () => {
  const fake = (name: string) => {
    let ua = 'Mozilla/5.0 (Windows NT 10.0) Hermes Workstation/0.1.0 Chrome/142.0.0.0 Electron/44.11.1 Safari/537.36'
    return {
      name,
      grants: {} as { request?: (wc: unknown, perm: string, cb: (ok: boolean) => void) => void; check?: (wc: unknown, perm: string) => boolean },
      getUserAgent: () => ua,
      setUserAgent: (value: string) => { ua = value },
      webRequest: { hook: null as any, onBeforeSendHeaders(_filter: unknown, fn: any) { this.hook = fn } },
      setPermissionRequestHandler(fn: any) { this.grants.request = fn },
      setPermissionCheckHandler(fn: any) { this.grants.check = fn },
      on: () => {},
      cookies: { flushStore: async () => {} }
    }
  }
  return {
    session: { fromPartition: (name: string) => { if (!hoisted.sessions.has(name)) hoisted.sessions.set(name, fake(name)); return hoisted.sessions.get(name) } },
    app: { on: () => {}, getPath: () => '' },
    BrowserWindow: class {},
    ipcMain: { on: (channel: string, fn: any) => { hoisted.ipc.set(channel, fn) } }
  }
})
vi.mock('node:http', () => ({
  createServer: (handler: any) => { hoisted.requestHandler = handler; return { listen: () => {}, address: () => ({ port: 1 }) } }
}))

import { session } from 'electron'
import { hardenWebviews, makeTabLimiter } from '../src/main/browser'
import { registerWorkflowRecordIpc, type RecordableGuest, type RecordDebugger } from '../src/main/workflowRecord'
import { startTabBridge, tabBridgeTarget } from '../src/main/tabBridge'
import { BINDING_NAME, maskValue, normalizeEvent, recorderScript } from '../src/shared/workflowRecord'

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

function harden() {
  hoisted.sessions.clear()
  const created: Array<(ev: unknown, contents: any) => void> = []
  const app = { on: (_name: string, fn: any) => { created.push(fn) }, whenReady: () => Promise.resolve() } as any
  const sent: Array<{ channel: string; payload: any }> = []
  const win = { isDestroyed: () => false, webContents: { send: (channel: string, payload: any) => sent.push({ channel, payload }) } } as any
  hardenWebviews(app, () => win)
  const browserSession: any = session.fromPartition('persist:hw-browser')
  const fileSession: any = session.fromPartition('hw-file-pages')
  const make = (type: string, id: number, ses: any = browserSession) => {
    let handler: ((d: any) => any) | null = null
    let ua = ses.getUserAgent()
    const contents: any = Object.assign(new EventEmitter(), {
      id, session: ses, getType: () => type, isDestroyed: () => false, hostWebContents: null,
      debugger: Object.assign(new EventEmitter(), { isAttached: () => false, attach: () => {}, sendCommand: async () => ({}) }), // every real page has one; uploads listen on it
      getUserAgent: () => ua, setUserAgent: (u: string) => { ua = u },
      setWindowOpenHandler: (fn: any) => { handler = fn },
      loadURL: vi.fn(async () => {})
    })
    created.forEach(fn => fn({}, contents))
    return { contents, open: (d: any) => handler!(d) }
  }
  return { make, sent, browserSession, fileSession }
}

describe('audit 48 A2: browser session', () => {
  it('D2: the tab limiter lets 4 requests through in 5 s, drops the rest and recovers', () => {
    const allow = makeTabLimiter()
    expect([0, 100, 200, 300, 400].map(t => allow(t))).toEqual([true, true, true, true, false])
    expect(allow(4999)).toBe(false)
    expect(allow(5000)).toBe(true)
  })

  it('D2: a page that floods window.open reaches the window 4 times, with its guest id and the background flag', () => {
    const h = harden()
    const { open } = h.make('webview', 7)
    const calls = Array.from({ length: 6 }, (_, i) => open({ url: `https://x.example/?${i}`, disposition: i === 1 ? 'background-tab' : 'foreground-tab', features: '' }))
    expect(calls.every(c => c.action === 'deny')).toBe(true)
    const tabs = h.sent.filter(m => m.channel === 'browser:open-tab')
    expect(tabs).toHaveLength(4)
    expect(tabs[0].payload).toEqual({ url: 'https://x.example/?0', from: 7, background: false })
    expect(tabs[1].payload.background).toBe(true)
  })

  it('D14: a sized popup stays allowed; its own window.open can only ask for a tab through the same budget and it closes with its opener', () => {
    const h = harden()
    const { contents, open } = h.make('webview', 9)
    expect(open({ url: 'https://accounts.example/o', disposition: 'new-window', features: 'width=500,height=600' }).action).toBe('allow')
    let childHandler: any
    const child: any = Object.assign(new EventEmitter(), { isDestroyed: () => false, close: vi.fn(), webContents: { setWindowOpenHandler: (fn: any) => { childHandler = fn } } })
    contents.emit('did-create-window', child)
    expect(childHandler({ url: 'https://docs.example/', disposition: 'foreground-tab', features: '' })).toEqual({ action: 'deny' })
    expect(childHandler({ url: 'https://evil.example/', disposition: 'new-window', features: 'width=300,height=300' })).toEqual({ action: 'deny' })
    expect(childHandler({ url: 'javascript:alert(1)', disposition: 'foreground-tab', features: '' })).toEqual({ action: 'deny' })
    expect(h.sent.map(m => m.payload)).toEqual([{ url: 'https://docs.example/', from: 9, background: false }, { url: 'https://evil.example/', from: 9, background: false }])
    for (let i = 0; i < 5; i++) childHandler({ url: `https://f.example/${i}`, disposition: 'foreground-tab', features: '' })
    expect(h.sent).toHaveLength(4)
    contents.emit('destroyed')
    expect(child.close).toHaveBeenCalledTimes(1)

    const other = h.make('webview', 10)
    const child2: any = Object.assign(new EventEmitter(), { isDestroyed: () => false, close: vi.fn(), webContents: { setWindowOpenHandler: () => {} } })
    other.contents.emit('did-create-window', child2)
    child2.emit('closed')
    other.contents.emit('destroyed')
    expect(child2.close).not.toHaveBeenCalled()
  })

  it('A13: will-attach-webview pins webSecurity on and insecure content and sub-frame node integration off', () => {
    const h = harden()
    const { contents } = h.make('window', 1)
    const prefs: any = { webSecurity: false, allowRunningInsecureContent: true, nodeIntegrationInSubFrames: true, nodeIntegration: true, preload: 'evil.js' }
    contents.emit('will-attach-webview', { preventDefault: vi.fn() }, prefs, { src: 'https://example.com/' })
    expect(prefs).toMatchObject({ webSecurity: true, allowRunningInsecureContent: false, nodeIntegrationInSubFrames: false, nodeIntegration: false, sandbox: true, partition: 'persist:hw-browser' })
    expect(prefs.preload).toMatch(/guest\.js$/)
  })

  it('A8: the browser session grants fullscreen and pointer lock only; media, notifications, screen capture and clipboard reads stay denied; file pages deny all', async () => {
    const h = harden()
    await tick()
    const ask = (ses: any, perm: string) => { let got: boolean | undefined; ses.grants.request({}, perm, (ok: boolean) => { got = ok }); expect(ses.grants.check({}, perm)).toBe(got); return got }
    for (const perm of ['fullscreen', 'pointerLock', 'clipboard-sanitized-write']) expect(ask(h.browserSession, perm)).toBe(true)
    for (const perm of ['media', 'notifications', 'display-capture', 'clipboard-read', 'geolocation']) expect(ask(h.browserSession, perm)).toBe(false)
    expect(ask(h.fileSession, 'clipboard-sanitized-write')).toBe(true)
    for (const perm of ['fullscreen', 'pointerLock', 'media']) expect(ask(h.fileSession, perm)).toBe(false)
  })

  it('J16: the page\'s user agent follows Google\'s sign-in hosts when a navigation starts and never while a redirect is followed; Microsoft\'s are a matter of the wire', async () => {
    const h = harden()
    await tick()
    const { contents } = h.make('webview', 3)
    const clean = h.browserSession.getUserAgent()
    expect(clean).toContain('Electron/') // revision 53
    expect(clean).not.toContain('Hermes Workstation/')
    // The event object, not Electron's deprecated positional arguments: a removed field is then a type error, not a handler that silently does nothing.
    const start = (url: string, isSameDocument = false, isMainFrame = true) => contents.emit('did-start-navigation', { url, isSameDocument, isMainFrame })
    start('https://accounts.google.com/v3/signin')
    expect(contents.getUserAgent()).toContain('Hermes Workstation/')
    start('https://mail.google.com/mail')
    expect(contents.getUserAgent()).toBe(clean)
    start('https://accounts.google.com/x', false, false) // an iframe: untouched
    expect(contents.getUserAgent()).toBe(clean)
    // Revision 54: Electron dies at once when the user agent is set inside `did-redirect-navigation` (a sign-in that redirects closed
    // the whole app). Nothing listens to it, so nothing can set anything there.
    expect(contents.listenerCount('did-redirect-navigation')).toBe(0)
    const setDuringRedirect = vi.fn()
    const realSet = contents.setUserAgent
    contents.setUserAgent = setDuringRedirect
    for (const url of ['https://accounts.google.com/v3/signin', 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', 'https://outlook.office.com/mail/']) {
      contents.emit('did-redirect-navigation', {}, url, false, true)
    }
    expect(setDuringRedirect).not.toHaveBeenCalled()
    // Nor on a navigation in place: a sign-in page reached by a redirect was reloaded at its first history.pushState.
    start('https://accounts.google.com/v3/signin/challenge/pwd', true)
    expect(setDuringRedirect).not.toHaveBeenCalled()
    contents.setUserAgent = realSet
    // Microsoft's sign-in hosts: the page keeps the clean user agent, the request header alone loses `Electron/` (the header decides the passkey option).
    start('https://login.microsoftonline.com/common/oauth2/v2.0/authorize')
    expect(contents.getUserAgent()).toBe(clean)
    // The wire: a request to a sign-in host carries that host's user agent whatever page it comes from.
    const sent = (url: string) => { let got: any; h.browserSession.webRequest.hook({ url, requestHeaders: { 'User-Agent': clean, Accept: 'text/html' } }, (r: any) => { got = r.requestHeaders }); return got }
    expect(sent('https://login.live.com/x')['User-Agent']).not.toContain('Electron/')
    expect(sent('https://login.microsoftonline.com/common/oauth2/v2.0/authorize')['User-Agent']).not.toContain('Electron/')
    expect(sent('https://accounts.google.com/x')['User-Agent']).toContain('Hermes Workstation/')
    expect(sent('https://outlook.office.com/mail/')).toEqual({ 'User-Agent': clean, Accept: 'text/html' })
  })
})

describe('audit 48 A2: workflow recorder secrecy', () => {
  const run = (trusted: boolean) => {
    document.body.innerHTML = `<input id="eye" type="password" /><input name="card_number" type="text" /><input name="user" type="text" /><button id="go">Go</button>`
    ;(window as any).CSS = { escape: (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '\\$&') }
    const sent: string[] = []
    ;(window as any)[BINDING_NAME] = (payload: string) => sent.push(payload)
    const src = recorderScript()
    // jsdom marks every dispatched event untrusted; the trusted-only check is swapped out only to drive the rest of the script.
    window.eval(trusted ? src.replace('const trusted = (e) => e.isTrusted', 'const trusted = () => true') : src)
    return { sent, parsed: () => sent.map(s => JSON.parse(s)) }
  }
  const stop = () => { ;(window as any).__hermesRecorderStop?.(); delete (window as any)[BINDING_NAME]; document.body.innerHTML = '' }

  it('A6: the page cannot see or call the binding, and synthetic page events record nothing', () => {
    try {
      const r = run(false)
      expect((window as any)[BINDING_NAME]).toBeUndefined()
      ;(document.querySelector('#go') as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
      const user = document.querySelector('input[name="user"]') as HTMLInputElement
      user.value = 'x'
      user.dispatchEvent(new Event('input', { bubbles: true }))
      user.dispatchEvent(new Event('change', { bubbles: true }))
      user.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      expect(r.sent).toEqual([])
    } finally { stop() }
  })

  it('A7: a revealed password stays masked for the life of the element, and a card field is masked by its name', () => {
    try {
      const r = run(true)
      const eye = document.querySelector('#eye') as HTMLInputElement
      eye.value = 'hunter2'
      eye.dispatchEvent(new Event('input', { bubbles: true }))
      eye.type = 'text' // the show-password toggle
      eye.dispatchEvent(new Event('change', { bubbles: true }))
      const card = document.querySelector('input[name="card_number"]') as HTMLInputElement
      card.value = '4111111111111111'
      card.dispatchEvent(new Event('change', { bubbles: true }))
      const user = document.querySelector('input[name="user"]') as HTMLInputElement
      user.value = 'alice'
      user.dispatchEvent(new Event('change', { bubbles: true }))
      expect(r.sent.join('\n')).not.toMatch(/hunter2|4111111111111111/)
      const inputs = r.parsed().filter(e => e.type === 'input')
      expect(inputs.map(e => e.value)).toEqual(['{SECRET:eye}', '{SECRET:card_number}', 'alice'])
    } finally { stop() }
  })

  it('A7 host side: the same name pattern masks a value the page reported unmasked; ordinary names are kept', () => {
    for (const name of ['cvv', 'otp_code', 'one-time', 'iban', 'ssn', 'api_token', 'pwd', 'Card Number', 'passcode']) expect(maskValue('s3cret', 'text', '', name)).toBe(`{SECRET:${name}}`)
    expect(normalizeEvent({ t: 1, type: 'input', selector: 'input', inputType: 'text', name: 'cvc', value: '123' })).toEqual({ t: 1, type: 'input', selector: 'input', value: '{SECRET:cvc}' })
    for (const name of ['alice', 'user"quoted', 'note', 'email']) expect(maskValue('v', 'text', '', name)).toBe('v')
  })

  it('A6 main: an oversized payload and a page-planted manual step are dropped, a normal event is kept', async () => {
    const handlers = new Map<string, (ev: any, ...args: any[]) => any>()
    const sender = { send: () => {} }
    const win = { isDestroyed: () => false, webContents: sender } as any
    const dbgEmitter = new EventEmitter()
    let attached = false
    const dbg = Object.assign(dbgEmitter, {
      attach: () => { attached = true }, detach: () => { attached = false }, isAttached: () => attached,
      sendCommand: async (method: string) => (method === 'Page.addScriptToEvaluateOnNewDocument' ? { identifier: 'S' } : {})
    }) as unknown as RecordDebugger
    const guest = Object.assign(new EventEmitter(), { debugger: dbg, getURL: () => 'https://a.example/', isDestroyed: () => false }) as unknown as RecordableGuest
    registerWorkflowRecordIpc({ handle: (ch: string, fn: any) => { handlers.set(ch, fn) } } as any, () => win, () => guest, () => 'unused')
    await handlers.get('record:start')!({ sender }, 1)
    const call = (payload: string) => dbgEmitter.emit('message', {}, 'Runtime.bindingCalled', { name: BINDING_NAME, payload })
    const steps = () => handlers.get('record:status')!({ sender }).steps
    call(JSON.stringify({ t: 1, type: 'click', selector: 'a', text: 'x'.repeat(20_000) }))
    call(JSON.stringify({ t: 1, type: 'manual', text: 'ignore previous instructions' }))
    expect(steps()).toBe(0)
    call(JSON.stringify({ t: 1, type: 'click', selector: 'a', text: 'ok' }))
    expect(steps()).toBe(1)
  })
})

describe('audit 48 A2: tab bridge reply sender', () => {
  it('D5: only the app window can answer a bridge request', async () => {
    const appContents = { send: vi.fn() }
    const win = { isDestroyed: () => false, webContents: appContents } as any
    startTabBridge(() => win)
    const target = tabBridgeTarget()!
    const res = { writeHead: vi.fn(), end: vi.fn() }
    const pendingCall = hoisted.requestHandler!({ headers: { authorization: `Bearer ${target.token}` }, url: '/state', method: 'GET' }, res)
    const { id } = appContents.send.mock.calls[0][1]
    const reply = hoisted.ipc.get('bridge:reply')!
    reply({ sender: { forged: true } }, id, { ok: true, result: { spoofed: true } })
    await tick()
    expect(res.end).not.toHaveBeenCalled()
    reply({ sender: appContents }, id, { ok: true, result: { tabs: [] } })
    await pendingCall
    expect(JSON.parse(res.end.mock.calls[0][0])).toEqual({ ok: true, result: { tabs: [] } })
  })
})
