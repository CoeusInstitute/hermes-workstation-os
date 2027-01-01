import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { runInNewContext } from 'node:vm'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

// Everything under test is imported dynamically: the Electron and child-process fakes below must be in place first.
class Em {
  h: Record<string, Array<(...a: any[]) => unknown>> = {}
  on(e: string, f: (...a: any[]) => unknown) { (this.h[e] ??= []).push(f); return this }
  once(e: string, f: (...a: any[]) => unknown) { return this.on(e, f) }
  emit(e: string, ...a: unknown[]) { return (this.h[e] ?? []).map(f => f(...a)) }
}
const el = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (...a: any[]) => any>(),
  ons: new Map<string, (...a: any[]) => any>(),
  appOn: new Map<string, Array<(...a: any[]) => unknown>>(),
  wins: [] as any[],
  blockers: { start: [] as number[], stop: [] as number[], next: 1 },
  boxes: [] as Array<{ opts: any; resolve: (r: { response: number }) => void }>,
  errorBoxes: [] as string[],
  sync: { count: 0 },
  toasts: [] as unknown[],
  children: [] as any[]
}))

vi.mock('electron', () => {
  class FakeWindow extends Em {
    destroyed = false
    reloads = 0
    webContents: any
    constructor() {
      super()
      const wc: any = new Em()
      wc.send = vi.fn(); wc.reload = () => { this.reloads += 1 }; wc.setWindowOpenHandler = () => {}
      this.webContents = wc
      el.wins.push(this)
    }
    isDestroyed() { return this.destroyed }
    destroy() { this.destroyed = true }
    reload() { this.reloads += 1 }
    loadFile() { return Promise.reject(new Error('load failed: boom')) }
    loadURL() { return Promise.reject(new Error('load failed: boom')) }
    getNormalBounds() { return {} }
    isMaximized() { return false }
    isFocused() { return true }
    close() { this.emit('closed') }
  }
  const app = {
    getPath: () => el.userData, setPath: () => {}, setAppUserModelId: () => {}, requestSingleInstanceLock: () => true, quit: () => {}, getVersion: () => '0',
    isPackaged: false, getAppPath: () => '.',
    on: (e: string, f: (...a: any[]) => unknown) => { (el.appOn.get(e) ?? el.appOn.set(e, []).get(e)!).push(f) },
    whenReady: () => Promise.resolve()
  }
  class Notification { static isSupported = () => true; constructor(o: unknown) { el.toasts.push(o) } on() {} show() {} }
  return {
    app, BrowserWindow: FakeWindow, Menu: { setApplicationMenu: () => {} }, Notification,
    clipboard: { readText: () => 'pasted', writeText: () => {} },
    dialog: {
      showMessageBox: (_w: unknown, opts: any) => new Promise<{ response: number }>(resolve => {
        el.boxes.push({ opts, resolve })
        opts.signal?.addEventListener('abort', () => resolve({ response: opts.cancelId ?? 0 }))
      }),
      showMessageBoxSync: () => { el.sync.count += 1; return 0 },
      showErrorBox: (title: string, text: string) => { el.errorBoxes.push(`${title}|${text}`) },
      showOpenDialog: async () => ({ canceled: true, filePaths: [] })
    },
    ipcMain: { handle: (c: string, f: (...a: any[]) => any) => el.handlers.set(c, f), on: (c: string, f: (...a: any[]) => any) => el.ons.set(c, f) },
    net: { fetch: async () => new Response('') },
    powerSaveBlocker: { start: () => { const id = el.blockers.next++; el.blockers.start.push(id); return id }, stop: (id: number) => { el.blockers.stop.push(id) } },
    protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
    safeStorage: { isEncryptionAvailable: () => true },
    screen: { getAllDisplays: () => [] },
    session: { defaultSession: {}, fromPartition: () => ({}) },
    shell: { openExternal: async () => {}, openPath: async () => '' },
    webContents: { fromId: () => null }
  }
})

vi.mock('@hermes/shared/node/gateway-client', () => ({
  GatewayClient: class extends Em {
    clarifyBatch = false
    start() {}
    drain() {}
    async request() { return {} }
  }
}))

// The ticket service is a child process: a scripted fake stands in for `hermes gateway tickets --serve`.
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const spawn = () => {
    const child: any = new Em()
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough()
    child.exitCode = null; child.killed = false; child.kill = () => { child.killed = true }
    el.children.push(child)
    return child
  }
  return { ...actual, default: { ...actual, spawn }, spawn }
})

const dir = mkdtempSync(join(tmpdir(), 'hw-audit48a1-'))
el.userData = dir
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const fresh = (name: string) => { const p = join(dir, name); mkdirSync(p, { recursive: true }); return p }
const codec = { available: () => true, encrypt: (p: string) => `enc:${p}`, decrypt: (b: string) => b.replace(/^enc:/, '') }

describe('A1: a failed read never wipes the saved logins', () => {
  it('a file that exists but cannot be read refuses every write and is left alone; reads answer empty', async () => {
    const { saveLogin, removeLogin, addNeverSave, removeNeverSave, importLoginsFromCsvText, listLogins, listNeverSave, isNeverSave, classifyLoginCandidate } = await import('../src/main/logins')
    const file = join(fresh('unreadable'), 'logins.json')
    mkdirSync(file) // reading a directory fails with EISDIR, the same kind of "exists but cannot be read" as a locked file (EBUSY)
    expect(() => saveLogin({ site: 'a.com', username: 'u', password: 'p' }, file, codec)).toThrow(/could not be read/)
    expect(() => removeLogin('x', file)).toThrow(/could not be read/)
    expect(() => addNeverSave('a.com', file)).toThrow(/could not be read/)
    expect(() => removeNeverSave('a.com', file)).toThrow(/could not be read/)
    expect(() => importLoginsFromCsvText('name,url,username,password\nx,https://a.com,u,p\n', file, codec)).toThrow(/could not be read/)
    expect(statSync(file).isDirectory()).toBe(true)
    expect(listLogins(file)).toEqual([])
    expect(listNeverSave(file)).toEqual([])
    expect(isNeverSave('a.com', file)).toBe(false)
    expect(classifyLoginCandidate('a.com', 'u', 'p', file, codec)).toEqual({ kind: 'save' })
  })

  it('a corrupt file is set aside byte for byte, never overwritten', async () => {
    const { saveLogin, listLogins } = await import('../src/main/logins')
    const d = fresh('corrupt')
    const file = join(d, 'logins.json')
    const damaged = '{"version":1,"entries":[{"id":"1","blob":"enc:old"'
    writeFileSync(file, damaged)
    expect(listLogins(file)).toEqual([]) // a read does not move it
    expect(readFileSync(file, 'utf8')).toBe(damaged)
    saveLogin({ site: 'a.com', username: 'u', password: 'p' }, file, codec)
    const aside = readdirSync(d).filter(n => n.startsWith('logins.json.corrupt-'))
    expect(aside).toHaveLength(1)
    expect(readFileSync(join(d, aside[0]), 'utf8')).toBe(damaged)
    expect(listLogins(file).map(l => l.site)).toEqual(['a.com'])
  })

  it('a missing file is an empty store and the first save creates it; a healthy file keeps its entries', async () => {
    const { saveLogin, listLogins } = await import('../src/main/logins')
    const file = join(fresh('missing'), 'logins.json')
    saveLogin({ site: 'a.com', username: 'u', password: 'p' }, file, codec)
    saveLogin({ site: 'b.com', username: 'v', password: 'q' }, file, codec)
    expect(listLogins(file).map(l => l.site)).toEqual(['a.com', 'b.com'])
  })
})

describe('A10 and D1: the fill script', () => {
  const run = (script: string, origin: string) => {
    const field = { attrs: {} as Record<string, string>, value: '', setAttribute(k: string, v: string) { this.attrs[k] = v }, dispatchEvent() {}, focus() {}, getBoundingClientRect: () => ({ width: 10, height: 10 }), disabled: false }
    class Input { set value(v: string) { field.value = v } }
    const ctx: Record<string, unknown> = {
      location: { origin }, HTMLInputElement: Input, HTMLTextAreaElement: class {}, Event: class { constructor(public type: string) {} },
      getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
      document: { querySelectorAll: (sel: string) => (sel.includes('password') ? [field] : []) }
    }
    return { result: runInNewContext(script, ctx) as { user: boolean; passwords: number } | null, field }
  }
  it('fills the origin main checked, marks every password field it fills as secret', async () => {
    const { fillLoginScript } = await import('../src/shared/loginFill')
    const { result, field } = run(fillLoginScript('u', 'pw', 'https://a.com'), 'https://a.com')
    expect(result?.passwords).toBe(1)
    expect(field.value).toBe('pw')
    expect(field.attrs['data-hw-secret']).toBe('1')
  })
  it('refuses, and touches nothing, when the page moved to another origin', async () => {
    const { fillLoginScript } = await import('../src/shared/loginFill')
    const { result, field } = run(fillLoginScript('u', 'pw', 'https://a.com'), 'https://evil.example')
    expect(result).toBeNull()
    expect(field.value).toBe('')
    expect(field.attrs).toEqual({})
  })
  it('the two-argument form still fills (pass9 calls it that way)', async () => {
    const { fillLoginScript } = await import('../src/shared/loginFill')
    expect(run(fillLoginScript('u', 'pw'), 'https://anywhere.example').result?.passwords).toBe(1)
  })
  it('fillLogin throws when the script answers null, and passes it the origin it matched', async () => {
    const { fillLogin, saveLogin } = await import('../src/main/logins')
    const file = join(fresh('fill'), 'logins.json')
    const saved = saveLogin({ site: 'a.com', username: 'u', password: 'p' }, file, codec)
    let script = ''
    const page = (answer: unknown) => ({ getURL: () => 'https://www.a.com/login', executeJavaScript: async (s: string) => { script = s; return answer } }) as never
    await expect(fillLogin(saved.id, page(null), file, codec)).rejects.toThrow(/page changed before the login was filled/)
    expect(script).toContain('"https://www.a.com"')
    await expect(fillLogin(saved.id, page({ user: true, passwords: 1 }), file, codec)).resolves.toMatchObject({ passwords: 1 })
  })
})

describe('A5 and A11: ticket client', () => {
  it('a refusal object becomes its message; a plain string and a missing error keep working', async () => {
    const { readTicketLine } = await import('../src/main/hermesHttp')
    expect(readTicketLine('{"id":1,"ok":false,"error":{"code":"x","message":"gateway draining"}}')).toEqual({ id: 1, error: 'gateway draining' })
    expect(readTicketLine('{"id":2,"ok":false,"error":"no gateway"}')).toEqual({ id: 2, error: 'no gateway' })
    expect(readTicketLine('{"id":3,"ok":false}')).toEqual({ id: 3, error: 'no ticket' })
    expect(readTicketLine('{"id":4,"ticket":"t","ok":true}')).toEqual({ id: 4, ticket: 't' })
  })

  it('the start-up {type:"error"} line becomes the error of the call that waited, not "ended"', async () => {
    const { hermesFetchJson, stopTickets } = await import('../src/main/hermesHttp')
    const call = hermesFetchJson('/api/config')
    const assertion = expect(call).rejects.toThrow('gateway is draining: update_paused')
    await vi.waitFor(() => expect(el.children.length).toBeGreaterThan(0))
    const child = el.children.at(-1)
    child.stdout.write('{"type":"error","error":{"code":"x","reason_code":"y","message":"gateway is draining: update_paused"}}\n')
    child.emit('exit')
    await assertion
    stopTickets()
  })

  it('safeApiPath checks the decoded, slash-collapsed path', async () => {
    const { safeApiPath } = await import('../src/main/hermesHttp')
    for (const bad of ['/api/env/reveal', '/api/env%2Freveal', '/api/env/%72eveal', '/api//env/reveal', '/api/ENV/reveal', '/api/env//%72eveal?x=1']) expect(() => safeApiPath(bad), bad).toThrow()
    expect(safeApiPath('/api/config?a=1')).toBe('/api/config?a=1')
    expect(safeApiPath('/api/plugins/obsidian-memory/notes/a%5Cb.md')).toBe('/api/plugins/obsidian-memory/notes/a%5Cb.md')
  })
})

describe('G1, A4/G3, A13: gateway relay', () => {
  const setup = async () => {
    el.handlers.clear()
    const win = { isDestroyed: () => false, webContents: { send: vi.fn() } }
    const { startGateway } = await import('../src/main/gateway')
    const gw: any = startGateway(() => win as never, '0')
    const events = () => win.webContents.send.mock.calls.filter(c => c[0] === 'gw:event').map(c => c[1])
    return { gw, win, events, status: () => win.webContents.send.mock.calls.filter(c => c[0] === 'gw:status').at(-1)?.[1] }
  }
  const req = (method: string, id = 'r1') => ({ id, method, params: { session_id: 's' }, fail: vi.fn(), decline: vi.fn() })
  beforeEach(() => { vi.useFakeTimers() })
  afterAll(() => { vi.useRealTimers() })

  it('an unsupported request is declined after the grace, not at once, and the notice waits for the same timer', async () => {
    const { gw, events } = await setup()
    const bridge = req('preview.act', 'br') // a Desktop bridge: Desktop answers in milliseconds, so two seconds are enough
    const r = req('theme.pick') // a prompt a person answers in Desktop: the user gets two minutes
    gw.emit('request', bridge); gw.emit('request', r)
    vi.advanceTimersByTime(1900)
    expect(bridge.decline).not.toHaveBeenCalled()
    vi.advanceTimersByTime(200)
    expect(bridge.decline).toHaveBeenCalledTimes(1)
    expect(r.decline).not.toHaveBeenCalled()
    expect(events().some(e => e.type === 'shell.unsupported_request')).toBe(false)
    vi.advanceTimersByTime(117_000)
    expect(r.decline).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(r.decline).toHaveBeenCalledTimes(1)
    expect(events().filter(e => e.type === 'shell.unsupported_request')).toHaveLength(1)
  })

  it('request.cancel and gateway.reconnecting stop a pending decline', async () => {
    const { gw, events } = await setup()
    const a = req('preview.act', 'a'); const b = req('theme.pick', 'b')
    gw.emit('request', a); gw.emit('request', b)
    gw.emit('event', { type: 'request.cancel', payload: { id: 'a' } })
    vi.advanceTimersByTime(121_000)
    expect(a.decline).not.toHaveBeenCalled()
    expect(b.decline).toHaveBeenCalledTimes(1)
    const c = req('theme.pick', 'c')
    gw.emit('request', c)
    gw.emit('event', { type: 'gateway.reconnecting' })
    vi.advanceTimersByTime(121_000)
    expect(c.decline).not.toHaveBeenCalled()
    expect(events().filter(e => e.type === 'shell.unsupported_request')).toHaveLength(1) // only b's
  })

  it('with no native Desktop running nobody else can answer, so the decline goes at once', async () => {
    el.handlers.clear()
    const win = { isDestroyed: () => false, webContents: { send: vi.fn() } }
    const { startGateway } = await import('../src/main/gateway')
    const gw: any = startGateway(() => win as never, '0', async () => false)
    const first = req('preview.act', 'p1')
    gw.emit('request', first) // the first one asks whether Desktop runs and waits meanwhile
    expect(first.decline).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)
    const second = req('preview.act', 'p2')
    gw.emit('request', second)
    expect(second.decline).toHaveBeenCalledTimes(1)
  })

  it('start_timeout shows the real reason; update_paused says Hermes is updating and keeps the status a reconnect', async () => {
    const { gw, status } = await setup()
    gw.emit('event', { type: 'gateway.start_timeout', payload: { stderr_tail: "  'hermes' is not recognized as an internal or external command  " } })
    expect(status()).toEqual({ state: 'down', detail: "'hermes' is not recognized as an internal or external command" })
    gw.emit('event', { type: 'gateway.start_timeout', payload: { stderr_tail: 'gateway draining: update_paused' } })
    expect(status()).toEqual({ state: 'reconnecting', detail: 'Hermes is updating. This window reconnects by itself.' })
    gw.emit('event', { type: 'gateway.start_timeout', payload: {} })
    expect(status().detail).toMatch(/did not start/)
    gw.emit('event', { type: 'gateway.start_timeout', payload: { stderr_tail: 'x'.repeat(1000) } })
    expect(status().detail).toHaveLength(300)
  })

  it('the bridge answers the app window only', async () => {
    const { win } = await setup()
    const alien = { sender: {} }
    const own = { sender: win.webContents }
    for (const channel of ['gw:request', 'gw:clarify-respond', 'gw:server-respond', 'gw:status']) {
      await expect(Promise.resolve().then(() => el.handlers.get(channel)!(alien, 'session.list', {})), channel).rejects.toThrow(/workstation window only/)
    }
    expect(el.handlers.get('gw:status')!(own)).toEqual({ state: 'connecting' })
    expect(el.handlers.get('gw:server-respond')!(own, 'nope', {})).toBe(false)
  })
})

describe('A2, A12, A13, C18, P1: the main window process', () => {
  const procOn = vi.spyOn(process, 'on')
  const handlers: Record<string, (...a: any[]) => unknown> = {}
  let stopIfActive = vi.fn(() => Promise.reject(new Error('disk full')))
  let win: any

  const load = async () => {
    vi.useRealTimers()
    vi.resetModules()
    el.handlers.clear(); el.ons.clear(); el.appOn.clear(); el.wins.length = 0
    const stub = (path: string, exports: Record<string, unknown>) => vi.doMock(`../src/main/${path}`, () => exports)
    const noop = vi.fn()
    stub('browser', { hardenWebviews: noop }); stub('files', { assertSafeLocalPath: (p: string) => p }); stub('attach', { hermesHome: () => dir })
    stub('files-ipc', { registerFileIpc: noop }); stub('gateway', { startGateway: () => ({}) }); stub('graph/ipc', { registerGraphIpc: noop })
    stub('hermesApi', { catalogArtUrls: new Map(), registerHermesApiIpc: noop }); stub('hermesHttp', { stopTickets: noop, setTicketIdleMs: noop, TICKET_IDLE_MS: 60_000 })
    stub('logins', { fillLogin: noop, listLogins: noop, removeLogin: noop, saveLogin: noop }); stub('loginOffers', { registerLoginOffersIpc: noop })
    stub('openrouter', { modelCatalog: noop }); stub('ops', { registerOpsIpc: noop, desktopRunning: async () => false }); stub('project', { registerProjectIpc: noop })
    stub('previewCapture', { capturePreviewContents: noop }); stub('settings', { registerSettingsIpc: noop })
    stub('stats', { readSessionCost: noop, readSessionCostBreakdown: noop, readSessionCosts: noop, readSessionFigures: noop })
    stub('streamdeck', { profileName: () => 'p', startStreamDeck: () => ({ notifyFocus: noop, stop: noop }), streamDeckUrl: () => '' })
    stub('tabBridge', { startTabBridge: noop }); stub('terminal', { registerTerminalIpc: noop, killAllTerminals: noop }); stub('voice', { registerVoiceIpc: noop, releaseVoiceLease: noop, stopAllVoiceStreams: noop })
    stop = stopIfActive
    stub('workflowRecord', { registerWorkflowRecordIpc: () => ({ stopIfActive: () => stop() }) })
    procOn.mockImplementation(((e: string, f: (...a: any[]) => unknown) => { handlers[e] = f; return process }) as never)
    await import('../src/main/index')
    await vi.waitFor(() => expect(el.wins.length).toBe(1))
    win = el.wins[0]
  }
  let stop = stopIfActive
  const log = () => (existsSync(join(dir, 'main.log')) ? readFileSync(join(dir, 'main.log'), 'utf8') : '')
  const own = () => ({ sender: win.webContents })

  it('loads', async () => {
    stopIfActive = vi.fn(() => Promise.reject(new Error('disk full')))
    await load()
    await vi.waitFor(() => expect(log()).toContain('loadFile')) // a failed load is logged, not an unhandled rejection
  })

  it('A2: a rejection is logged without a dialog; an uncaught exception is logged and still shown in Electron\'s box', () => {
    handlers.unhandledRejection(new Error('rejected somewhere'))
    expect(log()).toMatch(/unhandledRejection Error: rejected somewhere/)
    expect(el.errorBoxes).toHaveLength(0)
    handlers.uncaughtException(new Error('thrown somewhere'))
    expect(log()).toMatch(/uncaughtException Error: thrown somewhere/)
    expect(el.errorBoxes).toHaveLength(1)
    expect(el.errorBoxes[0]).toMatch(/A JavaScript error occurred in the main process\|Uncaught Exception:\nError: thrown somewhere/)
  })

  it('A2: main.log keeps about the last 256 KB', () => {
    const big = new Error('x'); big.stack = 'y'.repeat(300 * 1024)
    handlers.unhandledRejection(big); handlers.unhandledRejection(big)
    expect(statSync(join(dir, 'main.log')).size).toBeLessThanOrEqual(300 * 1024)
  })

  it('A2: quitting with a recorder that cannot save does not raise an unhandled rejection', async () => {
    rmSync(join(dir, 'main.log'), { force: true })
    for (const f of el.appOn.get('will-quit') ?? []) f()
    await vi.waitFor(() => expect(log()).toContain('stopIfActive Error: disk full'))
  })

  it('A12: a renderer crash asks without blocking main, and Reload reloads', async () => {
    el.sync.count = 0; el.boxes.length = 0
    const done = win.webContents.emit('render-process-gone', {}, { reason: 'crashed' })[0] as Promise<void>
    expect(el.boxes).toHaveLength(1)
    expect(el.sync.count).toBe(0)
    el.boxes[0].resolve({ response: 0 })
    await done
    expect(win.reloads).toBe(1)
  })

  it('A12: the not-responding box is async, is not asked twice, and closes itself when the window answers again', async () => {
    el.sync.count = 0; el.boxes.length = 0; win.reloads = 0
    const first = win.emit('unresponsive')[0] as Promise<void>
    win.emit('unresponsive')
    expect(el.boxes).toHaveLength(1)
    expect(el.boxes[0].opts.signal.aborted).toBe(false)
    win.emit('responsive')
    await first
    expect(el.boxes[0].opts.signal.aborted).toBe(true)
    expect(win.reloads).toBe(0) // closed by the window recovering, not an answer
    expect(el.sync.count).toBe(0)
    const again = win.emit('unresponsive')[0] as Promise<void> // a later episode asks again
    expect(el.boxes).toHaveLength(2)
    el.boxes[1].resolve({ response: 1 })
    await again
    expect(win.reloads).toBe(1)
  })

  it('A13 and C18: the file pickers, Desktop launch and notifications are for the app window only', async () => {
    const alien = { sender: {} }
    for (const channel of ['attach:pick', 'attach:paths', 'app:open-native']) await expect(Promise.resolve().then(() => el.handlers.get(channel)!(alien, [])), channel).rejects.toThrow(/workstation window only/)
    await expect(el.handlers.get('attach:paths')!(own(), [])).resolves.toEqual([])
    el.toasts.length = 0
    expect(el.handlers.get('notify:show')!(alien, { title: 'x' })).toBe(false)
    expect(el.toasts).toHaveLength(0)
    expect(el.handlers.get('notify:show')!(own(), { title: 'x' })).toBe(true)
    expect(el.toasts).toHaveLength(1)
  })

  it('P1: one blocker while busy, never two, released on false, on window close and on reload; a stranger cannot hold it', () => {
    el.blockers.start.length = 0; el.blockers.stop.length = 0
    const busy = el.ons.get('app:busy')!
    busy({ sender: {} }, true)
    expect(el.blockers.start).toHaveLength(0)
    busy(own(), true); busy(own(), true)
    expect(el.blockers.start).toHaveLength(1)
    busy(own(), false); busy(own(), false)
    expect(el.blockers.stop).toEqual(el.blockers.start)
    busy(own(), true)
    win.webContents.emit('did-navigate')
    expect(el.blockers.stop).toHaveLength(2)
    busy(own(), true)
    win.close()
    expect(el.blockers.stop).toHaveLength(3)
    expect(el.blockers.start).toHaveLength(3)
    busy(own(), 'yes') // only the boolean true holds it
    expect(el.blockers.start).toHaveLength(3)
  })
})
