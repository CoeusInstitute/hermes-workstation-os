import { beforeEach, describe, expect, it, vi } from 'vitest'

const http = vi.hoisted(() => ({ calls: [] as [string, { method?: string; body?: Record<string, unknown> }][], answer: (_path: string, _opts: unknown): unknown => ({}), dials: [] as { board?: string; since?: number }[] }))
vi.mock('electron', () => ({ dialog: {}, BrowserWindow: class {} }))
vi.mock('../src/main/hermesHttp', () => ({
  hermesFetchJson: vi.fn(async (path: string, opts = {}) => { http.calls.push([path, opts]); return http.answer(path, opts) }),
  hermesFetchBuffer: vi.fn(), hermesUploadFile: vi.fn(),
  mintKanbanEventsDial: vi.fn(async (d: { board?: string; since?: number }) => { http.dials.push(d); return { url: 'ws://x', headers: {} } }),
}))
import { registerKanbanIpc, restartKanbanStream, stopKanbanStream } from '../src/main/kanban'

const handlers = new Map<string, (...a: unknown[]) => Promise<unknown>>()
const frame = { url: 'file:///app' }
const win = { isDestroyed: () => false, webContents: { send: vi.fn(), mainFrame: frame } }
registerKanbanIpc({ handle: (name: string, fn: never) => handlers.set(name, fn) } as never, () => win as never)
const call = (name: string, ...args: unknown[]) => handlers.get(name)!({ sender: win.webContents, senderFrame: frame }, ...args)
const settle = () => new Promise(r => setTimeout(r, 5))

describe('kanban routes in main', () => {
  beforeEach(() => { http.calls.length = 0; http.dials.length = 0; http.answer = () => ({ task: { id: 't_1', status: 'ready' } }) })

  it('creates a held card without its agent, parks it, then gives it the agent', async () => {
    await call('kanban:task-create', { title: 'A', status: 'scheduled', wake_at: '2027-01-04T14:00:00.000Z', assignee: 'default' }, 'b')
    expect(http.calls.map(([, o]) => [o.method, o.body?.assignee, o.body?.status])).toEqual([['POST', undefined, undefined], ['PATCH', undefined, 'scheduled'], ['PATCH', 'default', undefined]])
    expect(http.calls[1][1].body?.block_reason).toBe('SCHEDULED_UNTIL=2027-01-04T14:00:00.000Z')
    await expect(call('kanban:task-create', { title: 'A', status: 'scheduled', wake_at: 'tomorrow' })).rejects.toThrow(/invalid start time/)
  })

  it('never reports a hold that did not happen', async () => {
    http.answer = (_p, o) => { if ((o as { method?: string }).method === 'PATCH') throw new Error('409: no'); return { task: { id: 't_1' } } }
    await expect(call('kanban:task-create', { title: 'A', status: 'scheduled' })).rejects.toThrow(/created but could not be put on hold/)
  })

  it('sets the agent by PATCH, since a body field named profile is refused as a foreign home', async () => {
    await call('kanban:task-reassign', 't_1', 'reviewer', { reclaim: true }, 'b')
    expect(http.calls.map(([p, o]) => `${o.method} ${p.split('/').pop()}`)).toEqual(['POST reclaim?board=b', 'PATCH t_1?board=b'])
    expect(http.calls.every(([, o]) => !('profile' in (o.body ?? {})))).toBe(true)
  })

  it('dials the event stream again after a gateway restart, from the last event seen', async () => {
    const sockets: { onmessage?: (e: { data: string }) => void; close(): void }[] = []
    vi.stubGlobal('WebSocket', class { constructor() { sockets.push(this as never) } close() {} })
    restartKanbanStream(); await settle()
    expect(http.dials).toHaveLength(0) // nobody asked for a stream yet
    await call('kanban:stream-start', 'b', 5); await settle()
    sockets[0].onmessage!({ data: JSON.stringify({ events: [{ id: 9, kind: 'blocked', task_id: 't_1' }], cursor: 9 }) })
    restartKanbanStream(); await settle()
    expect(http.dials).toEqual([{ board: 'b', since: 5 }, { board: 'b', since: 9 }])
    stopKanbanStream(); restartKanbanStream(); await settle()
    expect(http.dials).toHaveLength(2)
    vi.unstubAllGlobals()
  })
})
