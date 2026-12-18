import { afterEach, describe, expect, it, vi } from 'vitest'

class Em {
  h: Record<string, Array<(...a: any[]) => unknown>> = {}
  on(e: string, f: (...a: any[]) => unknown) { (this.h[e] ??= []).push(f); return this }
  once(e: string, f: (...a: any[]) => unknown) { return this.on(e, f) }
  emit(e: string, ...a: unknown[]) { return (this.h[e] ?? []).map(f => f(...a)) }
}

const GOOD_DESCRIBE = {
  capabilities: ['session-transcript-v1', 'session-list-picker-v1', 'event-replay-v1', 'session-client-v1'],
  session_create: { sources: ['gui'] }
}

describe('openrouter catalogue invalidation & offline fallback', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

  it('quotes only complete endpoint prices and never labels a reseller fallback as pinned', async () => {
    vi.doMock('node:fs/promises', () => ({ readFile: async () => JSON.stringify({ models: { 'vendor/model': { only: ['vendor'] } } }) }))
    try {
      const market = { id: 'vendor/model', pricing: { prompt: '0.00000003', completion: '0.00000005' } }
      const fetcher = vi.fn(async (url: string) => url.endsWith('/endpoints')
        ? { ok: false, status: 503, json: async () => ({}) }
        : { ok: true, status: 200, json: async () => ({ data: [market] }) })
      vi.stubGlobal('fetch', fetcher)
      const { modelCatalog } = await import('../src/main/openrouter')
      const failed = await modelCatalog(true)
      expect(failed.models[0].pinUnavailable).toBe(true)
      expect(fetcher).toHaveBeenCalledWith('https://openrouter.ai/api/v1/models/vendor/model/endpoints', expect.anything())
      fetcher.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: [market] }) })
        .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: { endpoints: [
          { tag: 'vendor', pricing: { prompt: '0.000003' } },
          { tag: 'vendor/us', pricing: { prompt: '0.000001', completion: '0.000002' } }
        ] } }) })
      expect((await modelCatalog(true)).models[0]).toMatchObject({ in: 1, out: 2, pinnedProvider: 'vendor' })
    } finally { vi.doUnmock('node:fs/promises') }
  })

  it('refetches live after invalidateModelCatalog() and keeps the last good list when offline', async () => {
    let call = 0
    const fetchMock = vi.fn(async () => {
      call += 1
      if (call === 1) return { ok: true, status: 200, json: async () => ({ data: [{ id: 'vendor/model-v1', name: 'V1' }] }) }
      if (call === 2) return { ok: true, status: 200, json: async () => ({ data: [{ id: 'vendor/model-v2', name: 'V2' }] }) }
      throw new Error('offline')
    })
    vi.stubGlobal('fetch', fetchMock)

    const { modelCatalog, invalidateModelCatalog } = await import('../src/main/openrouter')
    const first = await modelCatalog()
    expect(first.models.map(m => m.id)).toEqual(['vendor/model-v1'])
    // Negative control: normal call within TTL reuses cache without hitting network.
    const cached = await modelCatalog()
    expect(cached.models.map(m => m.id)).toEqual(['vendor/model-v1'])
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Gateway restart invalidation forces a live fetch.
    invalidateModelCatalog()
    const fresh = await modelCatalog()
    expect(fresh.models.map(m => m.id)).toEqual(['vendor/model-v2'])
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // If the refreshed fetch fails offline, last good models survive and force=true bypasses backoff.
    invalidateModelCatalog()
    const offline = await modelCatalog()
    expect(offline.error).toBe('offline')
    expect(offline.models.map(m => m.id)).toEqual(['vendor/model-v2'])
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // Negative control: non-forced call within 60 s backoff does not re-hit network.
    await modelCatalog()
    expect(fetchMock).toHaveBeenCalledTimes(3)
    // Forced call bypasses failure backoff.
    await modelCatalog(true)
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })
})

describe('parseAttach instanceId tracking', () => {
  it('stores endpoint.instanceId alongside apiOrigin, codeSha, and home', async () => {
    vi.resetModules()
    const { endpoint, parseAttach } = await import('../src/main/attach')
    const grant = parseAttach(JSON.stringify({
      url: 'ws://127.0.0.1:8642/api/ws',
      protocols: ['hermes-gateway-v1'],
      endpoint: { api_origin: 'http://127.0.0.1:8642', code_sha: 'abc123', profile_id: 'C:/hermes', instance_id: 'inst-1' }
    }))
    expect(grant.instance_id).toBe('inst-1')
    expect(endpoint.instanceId).toBe('inst-1')
  })
})

describe('gateway restart triggers onRestart before signalling ready', () => {
  afterEach(() => { vi.resetModules(); vi.restoreAllMocks() })

  it('runs onRestart before gw:status ready on reconnect or instance_id change, and skips on initial/same-instance ready', async () => {
    const order: string[] = []
    let describeReply: Record<string, unknown> = { ...GOOD_DESCRIBE, instance_id: 'gw-boot-1' }

    vi.doMock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
    vi.doMock('@hermes/shared/node/gateway-client', () => ({
      GatewayClient: class extends Em {
        clarifyBatch = false
        start() {}
        drain() {}
        async request() { return describeReply }
      }
    }))
    vi.doMock('../src/main/hermesHttp', () => ({ warmTickets: vi.fn() }))

    const onRestart = vi.fn(() => { order.push('onRestart') })
    const send = vi.fn((ch: string, val: any) => {
      if (ch === 'gw:status') order.push(`status:${val.state}`)
    })
    const win = { isDestroyed: () => false, webContents: { send } }

    const { startGateway } = await import('../src/main/gateway')
    const gw: any = startGateway(() => win as never, '0', async () => false, onRestart)

    // 1. Initial gateway.ready — negative control: no restart invalidation yet.
    gw.emit('event', { type: 'gateway.ready', payload: {} })
    await vi.waitFor(() => expect(order).toContain('status:ready'))
    expect(onRestart).not.toHaveBeenCalled()

    // 2. Duplicate gateway.ready with SAME instance_id and no drop — negative control.
    order.length = 0
    gw.emit('event', { type: 'gateway.ready', payload: {} })
    await vi.waitFor(() => expect(order).toContain('status:ready'))
    expect(onRestart).not.toHaveBeenCalled()

    // 3. Gateway restarts via reconnecting -> ready with new instance_id.
    order.length = 0
    describeReply = { ...GOOD_DESCRIBE, instance_id: 'gw-boot-2' }
    gw.emit('event', { type: 'gateway.reconnecting', payload: {} })
    gw.emit('event', { type: 'gateway.ready', payload: {} })
    await vi.waitFor(() => expect(order).toContain('status:ready'))
    expect(onRestart).toHaveBeenCalledTimes(1)
    // Main caches MUST be invalidated BEFORE the renderer receives status:ready.
    expect(order.indexOf('onRestart')).toBeLessThan(order.indexOf('status:ready'))

    // 4. Direct instance_id swap without an intermediate reconnecting event still triggers onRestart before ready.
    order.length = 0
    describeReply = { ...GOOD_DESCRIBE, instance_id: 'gw-boot-3' }
    gw.emit('event', { type: 'gateway.ready', payload: {} })
    await vi.waitFor(() => expect(order).toContain('status:ready'))
    expect(onRestart).toHaveBeenCalledTimes(2)
    expect(order.indexOf('onRestart')).toBeLessThan(order.indexOf('status:ready'))
  })
})
