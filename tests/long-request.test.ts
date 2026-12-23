// A scheduled job run from this window can take longer than the 300 s Node's `fetch` waits for an answer to start: it was
// shown as "<job>: fetch failed" while the job was still running. Such calls go over `node:http`, and must fail as `fetch` does.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { longFetch } from '../src/main/hermesHttp'

let server: Server | null = null
afterEach(() => { vi.unstubAllGlobals(); server?.closeAllConnections(); server?.close(); server = null })

const serve = async (handler: Parameters<typeof createServer>[1]) => {
  server = createServer(handler)
  await new Promise<void>(done => server!.listen(0, '127.0.0.1', done))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/x`
}
const post = (url: string, ms = 5_000, body?: string) => longFetch(url, { method: 'POST', headers: { 'X-Probe': '1' }, signal: AbortSignal.timeout(ms), ...(body ? { body } : {}) })

describe('a long call to Hermes', () => {
  it('sends method, headers and body without fetch and reads the status and answer', async () => {
    const url = await serve((req, res) => {
      let body = ''
      req.on('data', chunk => { body += chunk })
      req.on('end', () => { res.writeHead(409, { 'content-type': 'application/json' }); res.end(JSON.stringify({ method: req.method, probe: req.headers['x-probe'], body })) })
    })
    vi.stubGlobal('fetch', () => { throw new Error('fetch must not be used') })
    const res = await post(url, 5_000, 'héllo')
    expect([res.status, res.ok, res.headers.get('content-type')]).toEqual([409, false, 'application/json'])
    expect(await res.json()).toEqual({ method: 'POST', probe: '1', body: 'héllo' })
  })

  it('fails as fetch does: a timeout by name, a refused connection by its code', async () => {
    const silent = await serve(() => {})
    await expect(post(silent, 50)).rejects.toMatchObject({ name: 'TimeoutError' })
    server!.closeAllConnections()
    await new Promise(done => server!.close(done))
    server = null
    await expect(post(silent)).rejects.toMatchObject({ message: 'fetch failed', cause: { code: 'ECONNREFUSED' } })
  })
})
