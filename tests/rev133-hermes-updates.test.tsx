// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const http = vi.hoisted(() => vi.fn(async (_path: string, _opts?: unknown): Promise<unknown> => ({ ok: true })))
vi.mock('../src/main/hermesHttp', async original => ({ ...(await original<Record<string, unknown>>()), hermesFetchJson: http }))

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { endpoint } from '../src/main/attach'
import { registerHermesApiIpc } from '../src/main/hermesApi'
import { registerSettingsIpc } from '../src/main/settings'
import { Composer } from '../src/renderer/chat/Composer'
import { EMPTY_TURN, reduceTurn } from '../src/renderer/chat/reduceTurn'
import { type Row, useChat, withoutStoredQuestion } from '../src/renderer/chat/useChat'
import { SubAgentWindow, useSubView } from '../src/renderer/context/SubAgentWindow'
import { type SessionRow, toMarkRead, unreadOf } from '../src/renderer/sessions/groupSessions'
import { applyToSession } from '../src/renderer/sessions/rowActions'
import { shareRead } from '../src/renderer/sessions/sessionActions'
import { Sidebar } from '../src/renderer/sessions/Sidebar'
import { useSessions } from '../src/renderer/sessions/useSessions'
import { usePanelControl } from '../src/renderer/shell/panelControl'
import { useTabs } from '../src/renderer/viewport/useTabs'
import { buildFields, filterWritableImport, maskKeys, restoreKeys } from '../src/shared/settings'

// Revision 133: what Hermes 1b8559415c offers and the Workstation did not use yet.
const row = (id: string, over: Partial<SessionRow> = {}): SessionRow => ({ session_id: id, title: id, source: 'local', model: 'm', message_count: 4, running: false, started_at: 1, ...over })
const refusal = (data: Record<string, unknown>) => new Error(JSON.stringify({ gw: { message: String(data.reason), code: 4001, data } }))
let request: ReturnType<typeof vi.fn>

beforeEach(() => {
  request = vi.fn(async () => ({}))
  const w = window as any
  w.gw = { request, onEvent: () => () => {}, onStatus: () => () => {} }
  w.shell = { copy: vi.fn(async () => true), onFocus: () => () => {}, isFocused: async () => true, pathForFile: () => '' }
  w.voice = { status: vi.fn(async () => ({ available: false })), onEvent: () => () => {} }
  useChat.setState({ sessionId: 's1', rows: [], turn: EMPTY_TURN, loading: false, error: null, attachments: [], queue: [], revision: null })
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('read state shared by every device', () => {
  it('Hermes decides where it keeps the state, this window\'s counts where it does not', () => {
    const rows = [row('read-on-phone', { unread: false, last_read_at: 9 }), row('new-reply', { unread: true, last_read_at: 9 }), row('untracked', { unread: false, last_read_at: null }), row('lan')]
    const seen = { 'read-on-phone': 1, 'new-reply': 4, untracked: 1, lan: 1 }
    expect([...unreadOf(rows, seen, new Set())]).toEqual(['new-reply', 'untracked', 'lan'])
    expect([...unreadOf(rows, seen, new Set(['new-reply']))]).toEqual(['untracked', 'lan'])
  })

  it('reports only what is on screen and settled, once per state', () => {
    const rows = [row('a', { unread: true, last_read_at: 9 }), row('first', { last_read_at: null }), row('busy', { unread: true, last_read_at: 9, running: true }), row('tg', { last_read_at: null, source: 'telegram' }), row('lan'), row('elsewhere', { unread: true, last_read_at: 9 })]
    const viewing = new Set(['a', 'first', 'busy', 'tg', 'lan'])
    const told = new Map<string, string>()
    expect(toMarkRead(rows, viewing, new Set(), told).map(r => r.session_id)).toEqual(['a', 'first'])
    expect(toMarkRead(rows, viewing, viewing, told)).toEqual([]) // the same old list again
    expect(toMarkRead([row('a', { unread: true, last_read_at: 9, message_count: 6 })], viewing, viewing, told)).toHaveLength(1) // a new reply
  })

  it('a conversation marked unread by hand stays so until it is opened again, each time', () => {
    const byHand = [row('a', { unread: true, last_read_at: 0 })], open = new Set(['a']), told = new Map<string, string>()
    expect(toMarkRead(byHand, open, open, told)).toEqual([])
    expect(toMarkRead(byHand, open, new Set(), told)).toHaveLength(1)
    toMarkRead([row('a', { unread: false, last_read_at: 12 })], open, open, told)
    expect(toMarkRead(byHand, open, new Set(), told)).toHaveLength(1)
  })

  it('writes it without attaching, and takes the revision from the refusal', async () => {
    request.mockImplementation(async (_m: string, p: any) => { if (p.expected_revision !== 7) throw refusal({ reason: 'revision_conflict', revision: 7 }); return {} })
    useSessions.setState({ rows: [row('x', { unread: true, last_read_at: 3 })] })
    await shareRead(useSessions.getState().rows[0], true, true)
    expect(request.mock.calls.map(c => c[0])).toEqual(['session.mutate', 'session.mutate'])
    expect(request.mock.calls[1][1]).toMatchObject({ session_id: 'x', expected_revision: 7, operation: 'sidebar', payload: { unread: false } })
    expect(useSessions.getState().rows[0].unread).toBe(false)
  })
})

describe('the session list reports what is on screen', () => {
  const marks = () => request.mock.calls.filter(c => c[0] === 'session.mutate').map(c => c[1].session_id)
  const settle = () => act(async () => { await new Promise(r => setTimeout(r, 60)) })
  const show = async (rows: SessionRow[], selected: string | null) => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    useTabs.setState({ tabs: [], active: 'graph', out: {} })
    useSessions.setState({ rows, selected, jobs: [], delegated: [], loading: false, error: null } as any)
    render(<Sidebar />)
    await settle()
  }
  beforeEach(() => { localStorage.clear(); usePanelControl.setState({ rightCollapsed: false }) })
  afterEach(() => { vi.restoreAllMocks(); useSessions.setState({ rows: [], selected: null }); usePanelControl.setState({ rightCollapsed: false }) })

  it('a refused mark is not sent again until the conversation changes', async () => {
    const stored = [row('hurt', { unread: true, last_read_at: 9 })]
    request.mockImplementation(async (m: string) => { if (m === 'session.mutate') throw refusal({ reason: 'storage_unavailable' }); return m === 'session.list' ? { sessions: stored } : {} })
    await show(stored, 'hurt')
    for (let i = 0; i < 5; i += 1) { act(() => useSessions.setState({ rows: stored.map(r => ({ ...r })) })); await settle() }
    expect(marks()).toEqual(['hurt'])
  })

  it('a folded column and a tab behind another are not on screen', async () => {
    usePanelControl.setState({ rightCollapsed: true })
    const rows = [row('column', { unread: true, last_read_at: 9 }), row('tab', { unread: true, last_read_at: 9 })]
    await show(rows, 'column')
    act(() => useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }, { id: 't', kind: 'chat', sessionId: 'tab' }] as any, active: 'graph' }))
    await settle()
    expect(marks()).toEqual([])
    act(() => useTabs.setState({ active: 't' })); await settle()
    expect(marks()).toEqual(['tab'])
    act(() => usePanelControl.setState({ rightCollapsed: false })); await settle()
    expect(marks()).toEqual(['tab', 'column'])
  })
})

it('a conversation that no longer opens can be deleted; any other action still fails', async () => {
  const sent: any[] = []
  const gone = Object.assign(new Error('x'), { data: { reason: 'storage_unavailable' } })
  const ask = (async (method: string, p: any) => {
    if (method === 'session.resume') throw gone
    sent.push([p.expected_revision, p.expected_generation])
    if (p.expected_revision !== 5) throw Object.assign(new Error('c'), { data: { reason: 'revision_conflict', revision: 5, execution_generation: 2 } })
    return {}
  }) as any
  await applyToSession(ask, 'd', 'delete')
  expect(sent).toEqual([[0, 0], [5, 2]])
  const never = (async (method: string, p: any) => { // its stored revision is 0: only the generation is refused
    if (method === 'session.resume') throw gone
    if (p.expected_generation !== 2) throw Object.assign(new Error('c'), { data: { reason: 'stale_generation', revision: 0, execution_generation: 2 } })
    return { ok: true }
  }) as any
  expect(await applyToSession(never, 'd', 'delete')).toEqual({ ok: true })
  await expect(applyToSession(ask, 'd', 'pin')).rejects.toBe(gone)
})

describe('keys inside a list of routes', () => {
  const stored = [{ provider: 'openrouter', model: 'a' }, { provider: 'custom', model: 'b', api_key: 'sk-secret-1', key_env: 'MY_KEY', extra: { headers: { Authorization: 'Bearer zzz' } } }]
  it('never reach the window, and come back in any order', () => {
    const field = buildFields({ fallback_providers: { type: 'list' } }, {}, { fallback_providers: stored }).find(f => f.key === 'fallback_providers')!
    expect(JSON.stringify(field.value)).not.toMatch(/sk-secret|zzz/)
    expect(field).toMatchObject({ secret: false, value: [stored[0], { provider: 'custom', key_env: 'MY_KEY' }] })
    const shown = field.value as unknown[]
    expect(restoreKeys([shown[1], shown[0]], stored)).toEqual([stored[1], stored[0]])
    expect(restoreKeys(maskKeys(['a', 'b'], 'x'), [])).toEqual(['a', 'b'])
    expect(() => restoreKeys(shown, [stored[0]])).toThrow(/changed since it was loaded/)
  })
  it('stay in their own field: anywhere else they would come back as plain text', () => {
    const shown = maskKeys(stored, 'fallback_providers') as Array<Record<string, any>>
    expect(() => restoreKeys([{ model: shown[1].api_key }], stored)).toThrow(/its own field/)
    expect(() => restoreKeys([{ Authorization: shown[1].extra.headers.Authorization }], stored)).toThrow(/its own field/)
  })
  it('a long model name is no key', () => {
    const name = 'Qwen3-Coder-480B-A35B-Instruct'
    expect(maskKeys([{ model: name, note: name }, { model: 'sk-pasted-here' }], 'r')).toEqual([{ model: name, note: '«stored key: 0/note»' }, { model: '«stored key: 1/model»' }])
  })
  it('are put back by main for a list and for a group, whatever else was changed', async () => {
    const home = mkdtempSync(join(tmpdir(), 'hw-settings-')), before = { ...endpoint }
    writeFileSync(join(home, 'config.yaml'), 'fallback_providers:\n  - {provider: custom, model: b, api_key: sk-secret-1}\nroutes:\n  one: {url: u, api_key: sk-secret-2}\n')
    Object.assign(endpoint, { home, apiOrigin: 'http://127.0.0.1:1' })
    vi.stubGlobal('fetch', async (url: string) => ({ ok: true, json: async () => (url.endsWith('schema') ? { fields: { fallback_providers: { type: 'list' }, routes: { type: 'json' } } } : {}) }))
    try {
      const handlers = new Map<string, (...args: unknown[]) => Promise<any>>(), webContents = {}, event = { sender: webContents }
      registerSettingsIpc({ handle: (c: string, fn: any) => handlers.set(c, fn) } as never, { request: async () => ({}) } as never, () => ({ isDestroyed: () => false, webContents }) as never)
      const { fields } = await handlers.get('settings:load')!(event)
      expect(JSON.stringify(fields)).not.toContain('sk-secret')
      const value = (key: string) => fields.find((f: any) => f.key === key).value
      http.mockClear(); http.mockResolvedValue({ ok: true })
      await handlers.get('settings:set')!(event, 'fallback_providers', [{ ...value('fallback_providers')[0], model: 'c' }])
      await handlers.get('settings:set')!(event, 'routes', { one: { ...value('routes').one, url: 'v' } })
      expect(http.mock.calls.filter(c => c[0] === '/api/config').map(c => (c[1] as any).body.config)).toEqual([
        { fallback_providers: [{ provider: 'custom', model: 'c', api_key: 'sk-secret-1' }] }, { routes: { one: { url: 'v', api_key: 'sk-secret-2' } } }])
    } finally { Object.assign(endpoint, before); vi.unstubAllGlobals(); rmSync(home, { recursive: true, force: true }) }
  })
  it('a new Hermes without a config.yaml shows its defaults, and a broken file is still said', async () => {
    const home = mkdtempSync(join(tmpdir(), 'hw-settings-')), before = { ...endpoint }
    Object.assign(endpoint, { home, apiOrigin: 'http://127.0.0.1:1' })
    vi.stubGlobal('fetch', async (url: string) => ({ ok: true, json: async () => (url.endsWith('schema') ? { fields: { timezone: { type: 'string' } } } : { timezone: 'UTC' }) }))
    try {
      const handlers = new Map<string, (...args: unknown[]) => Promise<any>>(), webContents = {}, event = { sender: webContents }
      registerSettingsIpc({ handle: (c: string, fn: any) => handlers.set(c, fn) } as never, { request: async () => ({}) } as never, () => ({ isDestroyed: () => false, webContents }) as never)
      expect((await handlers.get('settings:load')!(event, true)).fields.find((f: any) => f.key === 'timezone').value).toBe('UTC')
      writeFileSync(join(home, 'config.yaml'), 'timezone: [')
      await expect(handlers.get('settings:load')!(event, true)).rejects.toThrow(/could not be read/)
    } finally { Object.assign(endpoint, before); vi.unstubAllGlobals(); rmSync(home, { recursive: true, force: true }) }
  })
  it('an exported list with a blanked key is not imported over the real one', () => {
    const fields = [{ key: 'fallback_providers', secret: false, known: true, type: 'list' as const }]
    expect(filterWritableImport({ fallback_providers: [{ provider: 'c', api_key: '[REDACTED]' }] }, fields)).toEqual({ safe: {}, skipped: 1 })
    expect(filterWritableImport({ fallback_providers: [{ provider: 'c' }] }, fields).safe).toEqual({ fallback_providers: [{ provider: 'c' }] })
  })
})

it('no part of a delegation route\'s key reaches the window, and Hermes still knows to keep it', async () => {
  const handlers = new Map<string, (...args: unknown[]) => Promise<any>>(), webContents = {}, event = { sender: webContents }
  registerSettingsIpc({ handle: (c: string, fn: any) => handlers.set(c, fn) } as never, { request: async () => ({}) } as never, () => ({ isDestroyed: () => false, webContents }) as never)
  http.mockResolvedValue({ model_map: { options: [{ name: 'a', api_key: '«redacted:sk-1...wxyz»' }, { name: 'b' }] } })
  expect(await handlers.get('settings:delegation-get')!(event)).toEqual({ model_map: { options: [{ name: 'a', api_key: '«redacted»' }, { name: 'b' }] } })
})

it('says which MCP servers are signed in, and signs one out by its path', async () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>(), webContents = {}, event = { sender: webContents }
  registerHermesApiIpc({ handle: (c: string, fn: (...args: unknown[]) => unknown) => handlers.set(c, fn) } as never, () => ({ isDestroyed: () => false, webContents }) as never)
  http.mockImplementation(async path => {
    if (path === '/api/mcp/servers') return { servers: [{ name: 'p/stripe', auth: 'oauth' }, { name: 'old', auth: 'oauth' }, { name: 'plain', auth: null }] }
    if (path === '/api/mcp/servers/p/stripe/auth') return { stored: true }
    if (path.endsWith('/sign-out')) return { ok: true }
    throw new Error('404')
  })
  expect(await handlers.get('cap:mcp-list')!(event)).toEqual({ servers: [{ name: 'p/stripe', auth: 'oauth', signed_in: true }, { name: 'old', auth: 'oauth' }, { name: 'plain', auth: null }] })
  await handlers.get('cap:mcp-sign-out')!(event, 'p/stripe')
  expect(http).toHaveBeenLastCalledWith('/api/mcp/servers/p/stripe/sign-out', expect.objectContaining({ method: 'POST' }))
  await expect((async () => handlers.get('cap:mcp-sign-out')!(event, '../x'))()).rejects.toThrow(/invalid MCP server name/)
})

it('stops one sub-agent on the second click, and offers it only while there is one to stop', async () => {
  vi.useFakeTimers()
  request.mockResolvedValue({ found: true })
  const sub = { id: 'sa-0-x', index: 0, goal: 'g', status: 'running', log: [] }
  const put = (over: object) => act(() => { useChat.setState({ turn: { ...EMPTY_TURN, subs: [{ ...sub, ...over }] } as any }) })
  put({})
  render(<SubAgentWindow />)
  act(() => useSubView.getState().open('sa-0-x'))
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
  expect(request).not.toHaveBeenCalledWith('subagent.interrupt', expect.anything())
  act(() => { vi.advanceTimersByTime(700) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop it?' })) })
  expect(request).toHaveBeenCalledWith('subagent.interrupt', { session_id: 's1', subagent_id: 'sa-0-x' })
  put({ status: 'completed' })
  expect(screen.queryByRole('button', { name: /^Stop/ })).toBeNull()
})

it('a paid video asks with its price, not with its placeholder command', () => {
  useChat.setState({ turn: reduceTurn(EMPTY_TURN, { type: 'approval.request', payload: { prompt_id: 'v', execution_generation: 1, approval_kind: 'spend', command: '<video_generate> x', description: 'Kling 3, 10 s: $2.80', choices: ['once', 'deny'] } } as any) })
  render(<Composer />)
  expect(screen.getByText('Start this paid video?')).toBeTruthy()
  expect(screen.getByText('Kling 3, 10 s: $2.80')).toBeTruthy()
  expect(screen.queryByText(/<video_generate>/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Allow' })).toBeTruthy()
})

it('a turn longer than a page opens with its question, and stops looking after two more pages', async () => {
  const tools = (from: number) => [{ role: 'tool', name: 't', row_id: from }]
  const pages: Record<string, unknown> = { first: { rows: tools(90), next_cursor: 'c1' }, c1: { rows: tools(50), next_cursor: 'c2' }, c2: { rows: [{ role: 'user', text: 'q', row_id: 9 }], next_cursor: 'c3' } }
  request.mockImplementation(async (m: string, p: any) => (m === 'session.transcript' ? pages[p.cursor ?? 'first'] : {}))
  await useChat.getState().open('long')
  await vi.waitFor(() => expect(useChat.getState().rows.map(r => r.row_id)).toEqual([9, 50, 90]))
  expect(request.mock.calls.filter(c => c[0] === 'session.transcript')).toHaveLength(3)
})

it('the question of a running turn stands once, when an older page brings its stored row', async () => {
  const live: Row = { role: 'user', text: 'go on', submission_id: 'k' }, tool: Row = { role: 'tool', text: '', row_id: 90 }
  const at = (over: Partial<Row>): Row => ({ role: 'user', text: 'go on', row_id: 9, ...over })
  expect(withoutStoredQuestion([tool, live], [at({ display_metadata: { submission_id: 'k' } })])).toEqual([tool])
  expect(withoutStoredQuestion([tool, live], [at({})])).toEqual([tool])
  // The same words of an earlier turn are not this question.
  expect(withoutStoredQuestion([tool, live], [at({ display_metadata: { submission_id: 'older' } })])).toEqual([tool, live])
  expect(withoutStoredQuestion([at({ text: 'later', row_id: 50 }), live], [at({})])).toHaveLength(2)

  const pages: Record<string, unknown> = { first: { rows: [tool], next_cursor: 'c1' }, c1: { rows: [{ role: 'tool', row_id: 50 }], next_cursor: 'c2' }, c2: { rows: [at({ display_metadata: { submission_id: 'k' } })], next_cursor: null } }
  request.mockImplementation(async (m: string, p: any) => {
    if (m === 'session.transcript') { await new Promise(r => setTimeout(r, 20)); return pages[p.cursor ?? 'first'] }
    return m === 'session.resume' ? { subscription_id: 's', running: true, revision: 1, execution_generation: 1, pending: [{ status: 'started', text: 'go on', input_id: 'k' }] } : {}
  })
  useSessions.setState({ rows: [row('busy', { running: true })] })
  await useChat.getState().open('busy')
  await vi.waitFor(() => expect(useChat.getState().rows.map(r => r.row_id ?? 'live')).toEqual([9, 50, 90]))
})
