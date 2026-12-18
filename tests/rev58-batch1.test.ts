import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { EMPTY_TURN, reduceTurn } from '../src/renderer/chat/reduceTurn'

const handlers = new Map<string, (...args: any[]) => any>()
const gwCalls: Array<{ method: string; params: Record<string, unknown>; timeout?: number }> = []
let lastGw: (EventEmitter & { request: any; start: any; drain: any; clarifyBatch: boolean }) | null = null

vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: (...args: any[]) => any) => { handlers.set(ch, fn) } }
}))
vi.mock('@hermes/shared/node/gateway-client', () => ({
  GatewayClient: class FakeGatewayClient extends EventEmitter {
    clarifyBatch = true
    request = vi.fn(async (method: string, params: Record<string, unknown>, timeout?: number) => {
      gwCalls.push({ method, params, timeout })
      return { ok: true }
    })
    start = vi.fn()
    drain = vi.fn()
    constructor() { super(); lastGw = this }
  }
}))
vi.mock('../src/main/attach', () => ({ attach: vi.fn(), missingCapabilities: () => [] }))
vi.mock('../src/main/hermesHttp', () => ({ warmTickets: vi.fn() }))

describe('rev 58 batch 1: gateway dropped-socket answers and timeouts', () => {
  beforeEach(() => { handlers.clear(); gwCalls.length = 0; lastGw = null })

  it('keeps an open server request when respond returns false, clears on reconnecting, and re-adds on replay', async () => {
    const win = { isDestroyed: () => false, webContents: { send: vi.fn() } }
    const { startGateway } = await import('../src/main/gateway')
    startGateway(() => win as never, '0.1.0', async () => false)

    let allow = false
    const respond = vi.fn(() => allow)
    lastGw!.emit('request', {
      id: 'req-1',
      method: 'clarify',
      params: { session_id: 's1', questions: [{ qid: 'q1', question: 'Proceed?' }] },
      respond,
      fail: vi.fn()
    })

    const handle = handlers.get('gw:clarify-respond')!
    const event = { sender: win.webContents }
    expect(handle(event, 'req-1', { answers: { q1: 'yes' }, outcome: 'submitted' })).toBe(false)

    // Reconnecting drops the old transport's entry until open_requests replay re-registers the id.
    lastGw!.emit('event', { type: 'gateway.reconnecting' })
    expect(handle(event, 'req-1', { answers: { q1: 'yes' }, outcome: 'submitted' })).toBe(false)

    const replayRespond = vi.fn(() => true)
    lastGw!.emit('request', {
      id: 'req-1',
      method: 'clarify',
      params: { session_id: 's1', questions: [{ qid: 'q1', question: 'Proceed?' }] },
      respond: replayRespond,
      fail: vi.fn()
    })
    expect(handle(event, 'req-1', { answers: { q1: 'yes' }, outcome: 'submitted' })).toBe(true)
    expect(replayRespond).toHaveBeenCalledTimes(1)
    // Settled and deleted on success.
    expect(handle(event, 'req-1', { answers: { q1: 'yes' }, outcome: 'submitted' })).toBe(false)

    // Within one socket lifetime, a retry after respond() flips true also succeeds.
    allow = false
    const retryRespond = vi.fn(() => allow)
    lastGw!.emit('request', { id: 'req-2', method: 'secret', params: { session_id: 's1' }, respond: retryRespond, fail: vi.fn() })
    const serverHandle = handlers.get('gw:server-respond')!
    expect(serverHandle(event, 'req-2', { value: 'abc' })).toBe(false)
    allow = true
    expect(serverHandle(event, 'req-2', { value: 'abc' })).toBe(true)
    expect(retryRespond).toHaveBeenCalledTimes(2)
  })

  it('grants extended RPC timeouts to slash.exec and compress only', async () => {
    const win = { isDestroyed: () => false, webContents: { send: vi.fn() } }
    const { startGateway } = await import('../src/main/gateway')
    startGateway(() => win as never, '0.1.0', async () => false)

    const req = handlers.get('gw:request')!
    const event = { sender: win.webContents }
    await req(event, 'slash.exec', { session_id: 's1', command: '/status' })
    await req(event, 'plugins.manage', { action: 'list' })
    await req(event, 'session.mutate', { session_id: 's1', operation: 'compress' })

    expect(gwCalls.map(c => [c.method, c.timeout])).toEqual([
      ['slash.exec', 600_000],
      ['plugins.manage', undefined],
      ['session.mutate', 660_000]
    ])
  })
})

describe('rev 58 batch 1: reduceTurn zero-calls usage replace', () => {
  it('replaces stale cache_warm_until on a complete session.usage tick with calls: 0', () => {
    const warm = reduceTurn(EMPTY_TURN, {
      type: 'session.usage',
      payload: { usage: { calls: 2, context_used: 1200, context_max: 100000, cache_warm_until: 1900000000 } }
    })
    expect(warm.usage?.cache_warm_until).toBe(1900000000)

    // Partial tick (calls omitted or null) merges and keeps existing cache_warm_until.
    const partial = reduceTurn(warm, {
      type: 'session.usage',
      payload: { usage: { cache_hit_pct: 80 } }
    })
    expect(partial.usage?.cache_warm_until).toBe(1900000000)
    expect(partial.usage?.cache_hit_pct).toBe(80)

    // Complete tick with calls: 0 (cold session) replaces and drops stale cache_warm_until.
    const cold = reduceTurn(partial, {
      type: 'session.usage',
      payload: { usage: { calls: 0, context_used: 0, context_max: 100000 } }
    })
    expect(cold.usage?.calls).toBe(0)
    expect(cold.usage?.cache_warm_until).toBeUndefined()
  })
})

describe('rev 58 batch 1: preview.open/close safety and notification.clear scoping', () => {
  it('ignores malformed file: URLs so they never open in a webview', async () => {
    const { useTabs } = await import('../src/renderer/viewport/useTabs')
    const { openPreview } = await import('../src/renderer/chat/panes')
    useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {}, fresh: {}, rev: {}, owner: {}, warm: {} })

    openPreview('file://host/share/a%', false, 's1')
    openPreview('FILE:///C:/bad%ZZpath.html', false, 's1')
    expect(useTabs.getState().tabs).toHaveLength(1)
  })

  it('scopes preview.close to the owning session, matches backslash/case variants, and spares user and dirty tabs', async () => {
    const { useTabs } = await import('../src/renderer/viewport/useTabs')
    const { openPreview, closePreview } = await import('../src/renderer/chat/panes')
    useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {}, fresh: {}, rev: {}, owner: {}, warm: {} })

    // User opens their own web tab and file tab first.
    const userWebId = useTabs.getState().openWeb('https://outlook.office.com/mail/')
    useTabs.getState().openFile('C:/Users/user/notes.md')

    // Session s1 opens a web preview, a file preview, and re-opens the user's file; session s2 opens its own web preview.
    openPreview('http://127.0.0.1:4173/demo.html', false, 's1')
    openPreview('C:/Users/user/Report.html', false, 's1')
    openPreview('C:/Users/user/notes.md', false, 's1')
    openPreview('http://127.0.0.1:5174/other.html', true, 's2')
    expect(useTabs.getState().tabs).toHaveLength(6)

    const reportTab = useTabs.getState().tabs.find(t => t.kind === 'file' && t.path.endsWith('Report.html'))!
    useTabs.getState().setDirty(reportTab.id, true)

    // Session s1 closes all its previews: s1's clean web preview closes; user tabs, s1's dirty file, and s2's preview stay.
    closePreview('', 's1')
    const remaining = useTabs.getState().tabs
    expect(remaining.some(t => t.id === userWebId)).toBe(true)
    expect(remaining.some(t => t.kind === 'file' && t.path.endsWith('notes.md'))).toBe(true)
    expect(remaining.some(t => t.id === reportTab.id)).toBe(true)
    expect(remaining.some(t => t.kind === 'web' && t.url === 'http://127.0.0.1:5174/other.html')).toBe(true)
    expect(remaining.some(t => t.kind === 'web' && t.url === 'http://127.0.0.1:4173/demo.html')).toBe(false)

    // Session s2 cannot close s1's report tab even after it becomes clean.
    useTabs.getState().setDirty(reportTab.id, false)
    closePreview('c:\\users\\user\\report.html', 's2')
    expect(useTabs.getState().tabs.some(t => t.id === reportTab.id)).toBe(true)

    // Session s1 closes its own report tab via backslash/lowercase path variant.
    closePreview('c:\\users\\user\\report.html', 's1')
    expect(useTabs.getState().tabs.some(t => t.id === reportTab.id)).toBe(false)
  })

  it('notification.clear honors session vs account scope and ignores missing/empty keys', async () => {
    const { createChat } = await import('../src/renderer/chat/useChat')
    const sA = createChat('main')
    const sB = createChat('pane')
    sA.setState({ sessionId: 'sess-a', rows: [] })
    sB.setState({ sessionId: 'sess-b', rows: [] })

    sA.getState().onEvent({ type: 'notification.show', session_id: 'sess-a', payload: { key: 'credits', level: 'warn', text: 'Low credits' } })
    sB.getState().onEvent({ type: 'notification.show', session_id: 'sess-b', payload: { key: 'credits', level: 'warn', text: 'Low credits' } })
    expect(sA.getState().rows).toHaveLength(1)
    expect(sB.getState().rows).toHaveLength(1)

    // Missing/empty key is a no-op.
    sA.getState().onEvent({ type: 'notification.clear', session_id: 'sess-a', payload: { key: '' } })
    sA.getState().onEvent({ type: 'notification.clear', session_id: 'sess-a', payload: {} })
    expect(sA.getState().rows).toHaveLength(1)

    // Session-scoped clear for sess-a leaves sess-b untouched.
    sA.getState().onEvent({ type: 'notification.clear', session_id: 'sess-a', payload: { key: 'credits', scope: 'session' } })
    sB.getState().onEvent({ type: 'notification.clear', session_id: 'sess-a', payload: { key: 'credits', scope: 'session' } })
    expect(sA.getState().rows).toHaveLength(0)
    expect(sB.getState().rows).toHaveLength(1)

    // Account-scoped clear withdraws remaining notices across all sessions.
    sA.getState().onEvent({ type: 'notification.show', session_id: 'sess-a', payload: { key: 'credits', level: 'warn', text: 'Low credits again' } })
    sA.getState().onEvent({ type: 'notification.clear', session_id: 'sess-a', payload: { key: 'credits', scope: 'account' } })
    sB.getState().onEvent({ type: 'notification.clear', session_id: 'sess-a', payload: { key: 'credits', scope: 'account' } })
    expect(sA.getState().rows).toHaveLength(0)
    expect(sB.getState().rows).toHaveLength(0)
  })

  it('runSlash drops notices if the user switched conversations while slash.exec was in flight', async () => {
    let resolveSlash!: (value: any) => void
    const pending = new Promise(resolve => { resolveSlash = resolve })
    ;(globalThis as any).window = {
      ...(globalThis as any).window,
      gw: {
        request: vi.fn((method: string) => {
          if (method === 'slash.exec') return pending
          if (method === 'session.resume') return Promise.resolve({ subscription_id: 'sub1', execution_generation: 1, revision: 1, running: false, info: {} })
          return Promise.resolve({})
        })
      },
      shell: { sessionCost: vi.fn(async () => null), sessionFigures: vi.fn(async () => ({})) }
    }
    const { createChat } = await import('../src/renderer/chat/useChat')
    const store = createChat('main')
    store.setState({ sessionId: 'sess-1', subscriptionId: 'sub1', rows: [] })

    const run = store.getState().send('/status')
    // Switch away before slash.exec answers.
    store.setState({ sessionId: 'sess-2', subscriptionId: 'sub2', rows: [] })
    resolveSlash({ type: 'exec', output: 'Status for sess-1' })
    await run
    expect(store.getState().rows).toEqual([])
  })
})
