// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PREFS, groupSessions, type SessionRow } from '../src/renderer/sessions/groupSessions'
import { useProjects, resetProjects } from '../src/renderer/sessions/useProjects'
import { useListPrefs, useSessions } from '../src/renderer/sessions/useSessions'
import { resetInstancesStore } from '../src/renderer/sessions/useInstances'
import { resetInbox } from '../src/renderer/cron/inboxStore'
import { Sidebar } from '../src/renderer/sessions/Sidebar'

const w = window as unknown as Record<string, any>
const now = () => Date.now() / 1000
const row = (session_id: string, over: Partial<SessionRow> = {}): SessionRow => ({
  session_id, title: session_id, source: 'local', model: 'm', message_count: 2,
  running: false, started_at: now(), last_active_at: now(), ...over
})
const flush = async () => { await act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve() }) }
const resetSessions = () => useSessions.setState({
  rows: [], jobs: [], selected: null, loading: false, error: null, truncated: false,
  older: [], olderDone: false, olderUnavailable: false, olderLoading: false, baseOffset: 0, olderFetched: 0,
  delegated: [], peerAudit: {}
})

let calls: Array<[string, any]> = []
let handlers: Array<(ev: any) => void> = []
let tree: unknown = { projects: [], active_id: null }
let live: SessionRow[] = []

function setup(overrides: Record<string, (params: any) => unknown> = {}) {
  calls = []
  handlers = []
  w.gw = {
    request: async (method: string, params: any) => {
      calls.push([method, params])
      if (overrides[method]) return overrides[method](params)
      if (method === 'session.list') return { sessions: params?.scope === 'stored' ? [] : live }
      if (method === 'delegation.status') return { active: [] }
      if (method === 'cron.manage') return { jobs: [] }
      if (method === 'inbox.list') return { items: [], unread_count: 0 }
      if (method === 'projects.tree') return tree
      return {}
    },
    onEvent: (fn: (ev: any) => void) => { handlers.push(fn); return () => { handlers = handlers.filter(h => h !== fn) } },
    onStatus: () => () => {}
  }
  w.shell = { sessionCosts: async () => ({}), peerSessions: async () => ({ sessions: [], meta: {} }), peerAudit: async () => ({}), copy: async () => true }
  w.files = { pickDirectory: vi.fn(async () => 'C:/Work/Studio') }
  w.viewportKeys = { onShortcut: () => () => {} }
  w.project = { status: async () => ({ repo: false, error: '', none: true }) }
}

beforeEach(() => {
  localStorage.clear()
  resetProjects()
  useListPrefs.getState().reset()
  resetSessions()
  resetInstancesStore()
  resetInbox()
  tree = { projects: [], active_id: null }
  live = []
})
afterEach(() => {
  cleanup()
  resetProjects()
  useListPrefs.getState().reset()
  resetSessions()
  resetInstancesStore()
  resetInbox()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Hermes projects in the session list: grouping', () => {
  it('puts each session under its project, keeps unassigned ones under No project, and leaves archived projects out', () => {
    const rows = [
      row('a', { last_active_at: now() - 1 }),
      row('b', { last_active_at: now() - 2 }),
      row('c', { last_active_at: now() - 3 }),
      row('pinned', { pinned: true, last_active_at: now() - 100 })
    ]
    const projects = [
      { id: 'p_one', label: 'Alpha', sessionIds: ['a'] },
      { id: 'p_two', label: 'Beta', sessionIds: ['b'] },
      { id: 'p_old', label: 'Old', archived: true, sessionIds: ['c'] }
    ]
    const groups = groupSessions(rows, now(), { group: 'project', projects })
    expect(groups.map(g => [g.key, g.label, g.rows.map(r => r.session_id)])).toEqual([
      ['PINNED', 'PINNED', ['pinned']],
      ['p_one', 'Alpha', ['a']],
      ['p_two', 'Beta', ['b']],
      ['', 'No project', ['c']]
    ])
  })

  it('shows an explicit project with no sessions yet, but not when a filter or search hides everything', () => {
    const projects = [
      { id: 'p_one', label: 'Alpha', sessionIds: ['a'] },
      { id: 'p_empty', label: 'Empty', sessionIds: [] }
    ]
    expect(groupSessions([row('a')], now(), { group: 'project', projects }).map(g => g.label)).toEqual(['Alpha', 'Empty'])
    expect(groupSessions([row('a')], now(), { group: 'project', projects, query: 'zzz' }).map(g => g.label)).toEqual([])
  })
})

describe('Hermes projects in the session list: sidebar', () => {
  const t = {
    projects: [
      { id: 'p_one', label: 'Alpha', path: 'C:/Work/Alpha', isAuto: false, sessionIds: ['a', 'quiet'] },
      { id: 'p_old', label: 'Old', archived: true, isAuto: false, sessionIds: ['b'] },
      { id: 'C:/Work/Repo', label: 'Repo', isAuto: true, sessionIds: ['c'] }
    ],
    active_id: 'p_one'
  }

  it('keeps the default view flat and makes no projects.tree call', async () => {
    live = [row('a')]
    setup()
    render(createElement(Sidebar))
    await flush()
    expect(calls.filter(([m]) => m === 'projects.tree')).toHaveLength(0)
    expect(document.querySelector('[data-project-group]')).toBeNull()
  })

  it('reads projects.tree once when the grouping is on, shows project names, no archived ones, and No project', async () => {
    tree = t
    live = [row('a'), row('b'), row('c')]
    useListPrefs.getState().set({ group: 'project' })
    setup()
    const { container } = render(createElement(Sidebar))
    await act(async () => { await useSessions.getState().load(); await flush() })

    expect(calls.filter(([m]) => m === 'projects.tree')).toHaveLength(1)
    expect(container.querySelector('[data-project-group="p_one"]')?.textContent).toContain('Alpha')
    expect(container.querySelector('[data-project-group="p_one"]')?.textContent).toContain('a')
    expect(screen.queryByText('Old')).toBeNull()
    expect(screen.queryByText('Repo')).toBeNull()
    expect(screen.getByText('No project')).toBeTruthy()
    const noProject = [...container.querySelectorAll('section')].find(s => s.textContent?.includes('No project'))!
    expect(noProject.textContent).toContain('b')
    expect(noProject.textContent).toContain('c')
  })

  it('never hides a running or waiting session when its project is folded', async () => {
    tree = { projects: [{ id: 'p_one', label: 'Alpha', isAuto: false, sessionIds: ['quiet', 'busy', 'waiting'] }], active_id: null }
    live = [row('quiet'), row('busy', { running: true }), row('waiting')]
    useListPrefs.getState().set({ group: 'project' })
    setup()
    const { container } = render(createElement(Sidebar))
    await act(async () => { await useSessions.getState().load(); await flush() })
    const { useWatch } = await import('../src/renderer/sessions/watch')
    const { EMPTY_TURN } = await import('../src/renderer/chat/reduceTurn')
    act(() => useWatch.setState({ turns: { waiting: { ...EMPTY_TURN, busy: true, prompt: { kind: 'approval', promptId: 'p1', generation: 1 } } } }))
    fireEvent.click(container.querySelector('[data-fold="project:p_one"]')!)
    expect(container.querySelector('[data-session="quiet"]')).toBeNull()
    expect(container.querySelector('[data-session="busy"]')).toBeTruthy()
    expect(container.querySelector('[data-session="waiting"]')).toBeTruthy()
  })

  it('refreshes on projects.changed and reconnect, all coalesced into one call', async () => {
    vi.useFakeTimers()
    tree = t
    live = [row('a')]
    useListPrefs.getState().set({ group: 'project' })
    setup()
    render(createElement(Sidebar))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(calls.filter(([m]) => m === 'projects.tree')).toHaveLength(1)

    act(() => { for (const h of handlers) h({ type: 'projects.changed' }); for (const h of handlers) h({ type: 'projects.changed' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(calls.filter(([m]) => m === 'projects.tree')).toHaveLength(2)

    act(() => { for (const h of handlers) h({ type: 'gateway.ready' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(calls.filter(([m]) => m === 'projects.tree')).toHaveLength(3)
  })

  it('hides the whole feature when projects.tree answers -32601', async () => {
    live = [row('a')]
    useListPrefs.getState().set({ group: 'project' })
    setup({ 'projects.tree': () => { throw Object.assign(new Error('method not found'), { code: -32601 }) } })
    render(createElement(Sidebar))
    await act(async () => { await useSessions.getState().load(); await flush() })
    await waitFor(() => expect(useProjects.getState().available).toBe(false))
    expect(useListPrefs.getState().prefs.group).toBe('date')
    expect(document.querySelector('[data-project-group]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Order, group and filter sessions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Group/ }))
    expect(screen.queryByRole('menuitem', { name: /Hermes project/ })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: /New project from folder/ })).toBeNull()
  })

  it('renames, archives and deletes from the project heading menu, deletes on the second click, and says files stay', async () => {
    tree = t
    live = [row('a')]
    useListPrefs.getState().set({ group: 'project' })
    setup()
    const { container } = render(createElement(Sidebar))
    await act(async () => { await useSessions.getState().load(); await flush() })
    const head = () => container.querySelector('[data-project-group="p_one"] > div')!

    fireEvent.contextMenu(head(), { clientX: 20, clientY: 20 })
    fireEvent.click(screen.getByRole('menuitem', { name: /Rename project/ }))
    const input = screen.getByLabelText('Project name') as HTMLInputElement
    expect(input.value).toBe('Alpha')
    fireEvent.change(input, { target: { value: 'Alpha Two' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await flush()
    expect(calls.find(([m]) => m === 'projects.update')?.[1]).toEqual({ id: 'p_one', name: 'Alpha Two' })
    expect(screen.queryByLabelText('Project name')).toBeNull()

    fireEvent.contextMenu(head(), { clientX: 20, clientY: 20 })
    fireEvent.click(screen.getByRole('menuitem', { name: /Archive project/ }))
    await flush()
    expect(calls.find(([m]) => m === 'projects.archive')?.[1]).toEqual({ id: 'p_one' })

    fireEvent.contextMenu(head(), { clientX: 20, clientY: 20 })
    const del = screen.getByRole('menuitem', { name: /Delete project/ })
    expect(del.textContent).toContain('Sessions and files stay')
    fireEvent.click(del)
    expect(calls.some(([m]) => m === 'projects.delete')).toBe(false)
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1000)
    fireEvent.click(screen.getByRole('menuitem', { name: /Click again: sessions and files stay/ }))
    later.mockRestore()
    await flush()
    expect(calls.find(([m]) => m === 'projects.delete')?.[1]).toEqual({ id: 'p_one' })
  })

  it('creates a project from a chosen folder through one entry in the Filter menu', async () => {
    tree = t
    live = [row('a')]
    useListPrefs.getState().set({ group: 'project' })
    setup()
    render(createElement(Sidebar))
    await act(async () => { await useSessions.getState().load(); await flush() })
    fireEvent.click(screen.getByRole('button', { name: /Order, group and filter sessions/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Group/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'New project from folder…' }))
    await flush()
    expect(w.files.pickDirectory).toHaveBeenCalled()
    expect(calls.find(([m]) => m === 'projects.create')?.[1]).toEqual({ name: 'Studio', folders: ['C:/Work/Studio'] })
  })
})

describe('Hermes projects: contract', () => {
  it('lists the new methods at the end of USED_METHODS and the event at the end of USED_EVENTS', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync('src/shared/used-contract.ts', 'utf8')
    expect(src).toMatch(/'subagent\.tail',\s*'projects\.tree', 'projects\.create', 'projects\.update', 'projects\.archive', 'projects\.delete'/)
    expect(src).toMatch(/'notice',\s*'projects\.changed'/)
  })
})
