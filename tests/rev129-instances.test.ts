import { createServer } from 'node:http'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// The cloud quick send speaks the canonical events: the stand-in emits what the gateway contract says it does.
vi.mock('@hermes/shared/node/gateway-client', () => ({
  GatewayClient: class extends EventEmitter {
    start() { queueMicrotask(() => this.emit('event', { type: 'gateway.ready' })) }
    drain() {}
    kill() {}
    async request(method: string) {
      if (method === 'session.list') return { sessions: [] }
      if (method === 'session.create') return { session_id: 's1' }
      if (method === 'prompt.submit') queueMicrotask(() => {
        this.emit('event', { type: 'message.delta', session_id: 's1', payload: { text: 'Hello ' } })
        this.emit('event', { type: 'message.complete', session_id: 's1', payload: { text: 'Hello from the cloud', status: 'complete' } })
      })
      return {}
    }
  }
}))
vi.mock('../src/main/hermesHttp', () => ({
  fetchPeerKeyForInstances: async () => 'k',
  sanitizeDetail: (s: string) => s,
  hermesFetchJson: async () => ({ accounts: [{ account: { id: 'a' }, machines: [{ id: 'm-1', name: 'cloudbox', status: 'RUNNING', dashboardUrl: 'https://cloudbox.agents.nousresearch.com' }] }] })
}))

import { mutation } from '../src/renderer/sessions/rowActions'
import { createLanAdapter, mapApiServerMessage, parseCloudMachines, registerInstancesIpc, type DiscoveredRecord } from '../src/main/instances'
import type { GatewayHost } from '../src/main/gateway'

let home = ''
const before = process.env.HERMES_HOME
beforeAll(() => { home = mkdtempSync(join(tmpdir(), 'hw-rev129-')); process.env.HERMES_HOME = home })
afterAll(() => { process.env.HERMES_HOME = before; rmSync(home, { recursive: true, force: true }) })

describe('cloud quick send (item 8)', () => {
  it('returns the reply carried in payload.text', async () => {
    expect(parseCloudMachines({ accounts: [{ account: { id: 'a' }, machines: [{ id: 'm-1', name: 'cloudbox', status: 'RUNNING', dashboardUrl: 'https://cloudbox.agents.nousresearch.com' }] }] })).toHaveLength(1)
    const handlers = new Map<string, (...args: any[]) => any>()
    const sender = {}
    const win = { isDestroyed: () => false, webContents: { send: () => {}, ...sender } } as any
    registerInstancesIpc({ handle: (ch: string, fn: any) => { handlers.set(ch, fn) } } as any, () => win, {} as GatewayHost, '1.0.0')
    const out = await handlers.get('instances:quick-send')!({ sender: win.webContents }, 'cloud:m-1', 'ping')
    expect(out).toMatchObject({ ok: true, reply: 'Hello from the cloud' })
  })
})

describe('LAN history', () => {
  it('keeps what kind of row it is, so a report or a hidden row is not drawn as the user\'s message', () => {
    expect(mapApiServerMessage({ id: 1, role: 'user', content: '', display_kind: 'hidden' }).display_kind).toBe('hidden')
    expect(mapApiServerMessage({ id: 2, role: 'user', content: 'done', display_kind: 'async_delegation_complete' }).display_kind).toBe('async_delegation_complete')
    expect(mapApiServerMessage({ id: 3, role: 'user', content: 'hi', display_kind: 'internal_notification' }).display_kind).toBeUndefined()
    expect(mapApiServerMessage({ id: 4, role: 'user', content: [{ type: 'text', text: 'Look at this' }, { type: 'image_url', image_url: { url: 'data:' } }] }).text).toBe('Look at this')
  })
})

describe('LAN peer approvals and replies (item 7)', () => {
  const jobs = [{ index: 1, name: 'a', summary: 'daily' }, { index: 2, name: 'b', summary: 'weekly' }]
  const fileDiff = { path: 'C:/x/AGENTS.md', diff: '@@ -1 +1 @@\n-a\n+b', partial: false }

  async function peer() {
    const posts: any[] = []
    const server = createServer((req, res) => {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', () => {
        const url = req.url ?? ''
        if (req.method === 'PATCH') { posts.push({ url, ...JSON.parse(body) }); res.end('{}'); return }
        if (url.startsWith('/api/peerlink/v1/sessions/')) { posts.push(JSON.parse(body)); res.end(JSON.stringify({ status: 'resolved' })); return }
        if (url.startsWith('/api/peerlink/v1/state')) {
          res.end(JSON.stringify({ object: 'peerlink.state', cursor: 'c', sessions: [{ session_id: 'l1', state: 'waiting', generation: 3, prompts: [
            { kind: 'approval', prompt_id: 'p1', execution_generation: 3, approval_kind: 'schedule', jobs, description: 'd', command: 'c', choices: ['once', 'deny'], file_diff: fileDiff }
          ] }] }))
          return
        }
        if (url.includes('/messages')) { posts.push(url); res.end(JSON.stringify({ data: [], pagination: { next_cursor: 'older2' } })); return }
        if (url.endsWith('/chat/stream')) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' })
          res.end('event: assistant.delta\ndata: {"delta":"hi"}\n\nevent: tool.progress\ndata: {"delta":"hm"}\n\nevent: assistant.completed\ndata: {"content":"hi"}\n\n')
          return
        }
        res.end(JSON.stringify(url === '/api/sessions/l1' ? { session: { id: 'l1' } } : { data: [] }))
      })
    })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    const rec: Extract<DiscoveredRecord, { kind: 'lan' }> = { kind: 'lan', id: 'lan:p', name: 'PEER', peerName: 'p', url: `http://127.0.0.1:${(server.address() as any).port}`, envKey: 'K', detail: '', reachable: true }
    const events: any[] = []
    let ready!: () => void
    const up = new Promise<void>(r => { ready = r })
    const host = { emitRemoteStatus: () => {}, emitRemoteEvent: (_: string, ev: any) => { events.push(ev); if (ev.type === 'gateway.ready') ready() } } as unknown as GatewayHost
    const adapter = createLanAdapter(rec, host, () => {}, undefined, { resolveKey: async () => 'k', pollWaitS: 0 })
    await up
    return { adapter, posts, events, close: () => { adapter.dispose(); server.closeAllConnections(); server.close() } }
  }

  it('carries the card’s jobs, kind and diff to the window and the ticked jobs back', async () => {
    const { adapter, posts, close } = await peer()
    const resumed = await adapter.request('session.resume', { session_id: 'l1' }) as any
    expect(resumed.prompts[0]).toMatchObject({ approval_kind: 'schedule', jobs, file_diff: fileDiff })
    await adapter.request('approval.respond', { session_id: 'l1', prompt_id: 'p1', execution_generation: 3, choice: 'once', include: [2] })
    expect(posts[0]).toMatchObject({ choice: 'once', include: [2] })
    await adapter.request('approval.respond', { session_id: 'l1', prompt_id: 'p1', execution_generation: 3, choice: 'deny', include: [2] })
    expect(posts[1].choice).toBe('deny')
    expect('include' in posts[1]).toBe(false)
    await adapter.request('session.resume', { session_id: 'l1' })
    await adapter.respondRequest('p1', { choice: 'once', include: [1] })
    expect(posts[2]).toMatchObject({ choice: 'once', include: [1] })
    close()
  })

  it('pins and unpins with what the window sends for it', async () => {
    const { adapter, posts, close } = await peer()
    for (const action of ['pin', 'unpin'] as const) await adapter.request('session.mutate', { session_id: 'l1', ...mutation(action) })
    expect(posts).toEqual([{ url: '/api/sessions/l1', pinned: true }, { url: '/api/sessions/l1', pinned: false }])
    close()
  })

  it('asks the peer for older rows with the cursor the window sends', async () => {
    const { adapter, posts, close } = await peer()
    const page = await adapter.request('session.transcript', { session_id: 'l1', limit: 200, order: 'latest', cursor: 'older1' }) as any
    expect(posts[0]).toContain('before_cursor=older1')
    expect(page.next_cursor).toBe('older2')
    close()
  })

  it('streams the peer’s reply as payload.text, which is what the window reads', async () => {
    const { adapter, events, close } = await peer()
    await adapter.request('prompt.submit', { session_id: 'l1', text: 'go' })
    await vi.waitFor(() => expect(events.some(e => e.type === 'message.complete')).toBe(true))
    const of = (type: string) => events.find(e => e.type === type)?.payload.text
    expect([of('message.delta'), of('reasoning.delta'), of('message.complete')]).toEqual(['hi', 'hm', 'hi'])
    close()
  })
})
