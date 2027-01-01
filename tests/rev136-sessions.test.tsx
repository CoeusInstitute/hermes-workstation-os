// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fetched = vi.fn(async (_path: string, _opts?: unknown): Promise<unknown> => ({}))
vi.mock('../src/main/hermesHttp', () => ({
  hermesFetchJson: (path: string, opts?: unknown) => fetched(path, opts),
  safeApiPath: (p: string) => p,
  stopTickets: () => {}
}))
vi.mock('electron', () => ({ app: {} }))

import { cronEditable, cronFields, registerOpsIpc } from '../src/main/ops'
import { registerHermesApiIpc } from '../src/main/hermesApi'
import { deliveryTargets, formOf, formNewJob, formUpdates, NEW_JOB, toggleDelivery } from '../src/renderer/cron/cronLogic'
import { CronPanel, useCronPanel } from '../src/renderer/cron/CronPanel'
import { resetInbox, useInbox } from '../src/renderer/cron/inboxStore'
import { InboxSection } from '../src/renderer/cron/InboxSection'
import { usePalette } from '../src/renderer/palette/Palette'
import { Palette } from '../src/renderer/palette/Palette'
import { Sidebar } from '../src/renderer/sessions/Sidebar'
import { useListPrefs, useSessions } from '../src/renderer/sessions/useSessions'
import { SessionImportSubpage } from '../src/renderer/settings/SessionImportSubpage'
import { useTabs } from '../src/renderer/viewport/useTabs'
import { Viewport } from '../src/renderer/viewport/Viewport'

const w = window as unknown as Record<string, any>
const flush = async () => { await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve() }) }
const settle = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve() }
const row = (session_id: string, over: Record<string, unknown> = {}) => ({
  session_id, title: session_id, source: 'local', model: 'm', message_count: 2,
  running: false, started_at: Date.now() / 1000, last_active_at: Date.now() / 1000, ...over
})
const olderRow = (id: string, over: Record<string, unknown> = {}) => ({
  session_id: id, title: id, source: 'local', model: 'm', message_count: 2,
  started_at: Date.now() / 1000 - 1000, last_active_at: Date.now() / 1000 - 1000, ...over
})
const resetSessions = () => useSessions.setState({
  rows: [], jobs: [], selected: null, loading: false, error: null, truncated: false,
  older: [], olderDone: false, olderUnavailable: false, olderLoading: false, baseOffset: 0, olderFetched: 0,
  delegated: [], peerAudit: {}
})

afterEach(() => {
  cleanup()
  useCronPanel.setState({ open: false })
  usePalette.setState({ open: false, from: null })
  useListPrefs.getState().reset()
  resetInbox()
  resetSessions()
  try { localStorage.clear() } catch { /* ignore */ }
})
beforeEach(() => {
  fetched.mockReset(); fetched.mockImplementation(async () => ({}))
  Element.prototype.scrollIntoView = vi.fn()
})

describe('C1 Inbox', () => {
  const item = { session_id: 'inbox-1', job_id: 'abcdef123456', job_name: 'Morning brief', delivered_at: Date.now() / 1000 - 120, preview: 'Your daily brief', unread: true, running: false }

  it('shows an unread mark on the collapsed header, opens the run and marks it read', async () => {
    const calls: Array<[string, any]> = []
    let items = [item]
    w.gw = {
      request: async (method: string, params: any) => {
        calls.push([method, params])
        if (method === 'inbox.list') return { items, unread_count: items.filter(i => i.unread).length }
        if (method === 'inbox.read') { items = items.map(i => (i.session_id === params.session_id ? { ...i, unread: false } : i)); return { session_id: params.session_id, unread: false } }
        return {}
      },
      onEvent: () => () => {}, onStatus: () => () => {}
    }
    const { container } = render(createElement(InboxSection, { collapsible: true, showEmpty: true }))
    await flush()
    expect(container.querySelector('[data-inbox-unread]')?.textContent).toBe('1')
    expect(container.querySelector('[data-inbox-item]')).toBeNull() // folded: the badge is visible without opening anything
    fireEvent.click(screen.getByRole('button', { name: /Inbox/ }))
    expect(screen.getByText('Morning brief')).toBeTruthy()
    fireEvent.click(container.querySelector('[data-inbox-item="inbox-1"]')!)
    await flush()
    expect(useSessions.getState().selected).toBe('inbox-1')
    expect(calls.find(([m]) => m === 'inbox.read')?.[1]).toEqual({ session_id: 'inbox-1', read: true })
    expect(useInbox.getState().unread).toBe(0)
    expect(container.querySelector('[data-inbox-unread]')).toBeNull()
  })

  it('hides itself when the gateway has no Inbox method', async () => {
    w.gw = {
      request: async () => { throw Object.assign(new Error('method not found'), { code: -32601 }) },
      onEvent: () => () => {}, onStatus: () => () => {}
    }
    const { container } = render(createElement(InboxSection, { collapsible: true, showEmpty: true }))
    await flush()
    expect(container.querySelector('[data-inbox]')).toBeNull()
  })

  it('the scheduled jobs dialog lists Inbox items and flips "Show scheduled runs in the list"', async () => {
    w.gw = {
      request: async (method: string) => (method === 'inbox.list' ? { items: [item], unread_count: 1 } : method === 'cron.manage' ? { jobs: [] } : {}),
      onEvent: () => () => {}, onStatus: () => () => {}
    }
    w.ops = {
      cronRunning: async () => [], cronLive: async () => [], onCronDone: () => () => {}, cronRun: vi.fn(), cronCancel: async () => true,
      cronRuns: async () => [], cronTargets: async () => [{ id: 'local', name: 'Local (save only)', ready: true }],
      cronJob: vi.fn(), cronUpdate: vi.fn(), cronCreate: vi.fn(), cronBlueprints: async () => []
    }
    useCronPanel.setState({ open: true })
    render(createElement(CronPanel))
    await flush()
    expect(screen.getByText('Morning brief')).toBeTruthy()
    const toggle = screen.getByRole('checkbox', { name: /Show scheduled runs in the list/ }) as HTMLInputElement
    expect(toggle.checked).toBe(false)
    fireEvent.click(toggle)
    expect(useListPrefs.getState().prefs.cron).toBe(true)
  })
})

describe('C2 scheduled-job model, provider, run limit and remember last run', () => {
  const stored = {
    id: 'cc679b8d74f4', name: 'Brief', prompt: 'Do it', schedule: { expr: '0 9 * * *' }, deliver: 'telegram',
    model: 'anthropic/claude-sonnet-5.5', provider: 'openrouter', repeat: { times: 3, completed: 1 },
    context_from: ['other-job', 'self'], skills: []
  }
  const orig = formOf(cronEditable(stored))

  it('reads the advanced fields into the form', () => {
    expect(orig).toMatchObject({ model: 'anthropic/claude-sonnet-5.5', provider: 'openrouter', repeat: '3', remember: true, contextFrom: ['other-job', 'self'] })
  })

  it('an edit sends only the field that changed, and clearing the model clears the provider too', () => {
    expect(formUpdates(orig, { ...orig })).toEqual({})
    expect(formUpdates(orig, { ...orig, repeat: '5' })).toEqual({ repeat: 5 })
    expect(formUpdates(orig, { ...orig, repeat: '' })).toEqual({ repeat: null })
    expect(formUpdates(orig, { ...orig, model: '' })).toEqual({ model: null, provider: null })
    expect(formUpdates(orig, { ...orig, provider: '' })).toEqual({ provider: null })
    expect(formUpdates(orig, { ...orig, model: 'openai/gpt-5' })).toEqual({ model: 'openai/gpt-5' })
  })

  it('remember last run toggles self while keeping other jobs in the chain', () => {
    expect(formUpdates(orig, { ...orig, remember: false })).toEqual({ context_from: ['other-job'] })
    const onlySelf = { ...orig, contextFrom: ['self'] }
    expect(formUpdates(onlySelf, { ...onlySelf, remember: false })).toEqual({ context_from: null })
    const off = { ...orig, remember: false, contextFrom: ['other-job'] }
    expect(formUpdates(off, { ...off, remember: true })).toEqual({ context_from: ['other-job', 'self'] })
  })

  it('main accepts these fields and rejects bad shapes', () => {
    expect(cronFields({ model: null, provider: 'openrouter', repeat: 4, context_from: ['self'] }))
      .toEqual({ model: null, provider: 'openrouter', repeat: 4, context_from: ['self'] })
    expect(() => cronFields({ repeat: 0 })).toThrow('above zero')
    expect(() => cronFields({ repeat: 1.5 })).toThrow('above zero')
    expect(() => cronFields({ repeat: '3' })).toThrow('above zero')
    expect(() => cronFields({ context_from: 'self' })).toThrow('list of job names')
    expect(() => cronFields({ model: 7 })).toThrow('must be text')
  })

  it('the edit form shows the new controls and saves a cleared model as null', async () => {
    const cronUpdate = vi.fn(async () => cronEditable(stored))
    w.gw = { request: async () => ({ jobs: [{ job_id: 'cc679b8d74f4', name: 'Brief', schedule: '0 9 * * *', enabled: true, state: 'scheduled' }] }), onEvent: () => () => {}, onStatus: () => () => {} }
    w.ops = {
      cronRunning: async () => [], cronLive: async () => [], onCronDone: () => () => {}, cronRun: vi.fn(), cronCancel: async () => true,
      cronRuns: async () => [], cronTargets: async () => [{ id: 'local', name: 'Local (save only)', ready: true }, { id: 'telegram', name: 'Telegram', ready: true }],
      cronJob: vi.fn(async () => cronEditable(stored)), cronUpdate, cronCreate: vi.fn(), cronBlueprints: async () => []
    }
    useCronPanel.setState({ open: true })
    render(createElement(CronPanel))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Edit Brief' }))
    await flush()
    expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe('anthropic/claude-sonnet-5.5')
    expect((screen.getByLabelText('Run limit') as HTMLInputElement).value).toBe('3')
    expect((screen.getByRole('checkbox', { name: 'Remember last run' }) as HTMLInputElement).checked).toBe(true)
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await flush()
    expect(cronUpdate).toHaveBeenCalledWith('cc679b8d74f4', { model: null, provider: null })
  })
})

describe('C7 Load older sessions', () => {
  it('appends older rows without duplicates, keeps them on reload, and stops after a short page', async () => {
    const live = Array.from({ length: 200 }, (_, i) => row(`live-${i}`, { message_count: i }))
    const stored = Array.from({ length: 200 }, (_, i) => row(`stored-${i}`, { message_count: i }))
    const offsets: number[] = []
    let page = 0
    w.gw = {
      request: async (method: string, params: any) => {
        if (method === 'session.list') return { sessions: params.scope === 'stored' ? stored : live }
        if (method === 'delegation.status') return { active: [] }
        return {}
      },
      onEvent: () => () => {}, onStatus: () => () => {}
    }
    w.shell = { peerSessions: async () => ({ sessions: [], meta: {} }), peerAudit: async () => ({}) }
    w.sessionSearch = {
      find: async () => [],
      older: async (offset: number) => {
        offsets.push(offset)
        if (page++ === 0) return [olderRow('live-0'), ...Array.from({ length: 49 }, (_, i) => olderRow(`old-${i}`))]
        if (page === 2) return [olderRow('old-0'), olderRow('old-49'), olderRow('old-50')]
        return []
      }
    }
    await useSessions.getState().load()
    expect(useSessions.getState().rows).toHaveLength(400)
    expect(useSessions.getState().truncated).toBe(true)
    await useSessions.getState().loadOlder()
    const first = useSessions.getState()
    expect(offsets).toEqual([200])
    expect(first.rows).toHaveLength(449) // live-0 was already there and is not doubled
    expect(first.rows.filter(r => r.session_id === 'live-0')).toHaveLength(1)
    expect(first.older.some(r => r.session_id === 'old-0')).toBe(true)
    expect(first.olderDone).toBe(false)
    await useSessions.getState().loadOlder()
    const second = useSessions.getState()
    expect(offsets).toEqual([200, 250])
    expect(second.rows).toHaveLength(451) // old-0 and old-49 deduped, old-50 added
    expect(second.olderDone).toBe(true)
    await useSessions.getState().loadOlder()
    expect(offsets).toEqual([200, 250]) // a short page does not ask again
    await useSessions.getState().load()
    const reloaded = useSessions.getState()
    expect(reloaded.rows).toHaveLength(451) // older rows stay merged across a reload
    expect(new Set(reloaded.rows.map(r => r.session_id)).size).toBe(451)
  })

  it('main maps the REST rows to the sidebar shape and refuses another sender', async () => {
    const handlers = new Map<string, (...args: unknown[]) => any>()
    const webContents = { send: vi.fn() }
    const event = { sender: webContents }
    registerHermesApiIpc({ handle: (c: string, fn: (...a: unknown[]) => unknown) => handlers.set(c, fn) } as never, () => ({ isDestroyed: () => false, webContents }) as never)
    fetched.mockResolvedValueOnce({ sessions: [
      { id: 'old-1', title: 'Old chat', source: 'local', model: 'm', message_count: 4, started_at: 10, last_active: 20, preview: 'hey', cwd: 'C:\\w', pinned: true, unread: true, last_read_at: 0 },
      { id: 7 }, { title: 'no id' }
    ] })
    const out = await handlers.get('sessions:older')!(event, 200)
    expect(fetched.mock.calls[0]?.[0]).toBe('/api/sessions?limit=50&offset=200&order=recent&archived=exclude')
    expect(out).toEqual([{
      session_id: 'old-1', title: 'Old chat', source: 'local', model: 'm', message_count: 4, started_at: 10,
      last_active_at: 20, preview: 'hey', cwd: 'C:\\w', pinned: true, unread: true, last_read_at: 0
    }])
    await expect(Promise.resolve().then(() => handlers.get('sessions:older')!({ sender: {} }, 0))).rejects.toThrow('workstation window only')
    await expect(Promise.resolve().then(() => handlers.get('sessions:older')!(event, -1))).rejects.toThrow('session offset')
  })
})

describe('G2-6 background read failure', () => {
  it('does not ask again on every list load, and clears a row Hermes no longer holds', async () => {
    let processCalls = 0
    let fail = true
    w.gw = {
      request: async (method: string, params: any) => {
        if (method === 'session.list') return { sessions: [row('bg-1', { live: true, running: false })] }
        if (method === 'delegation.status') return { active: [] }
        if (method === 'process.list') {
          processCalls += 1
          if (fail) throw Object.assign(new Error('gateway busy'), { data: { reason: 'busy' } })
          return { processes: [{ session_id: 'p', command: 'python job.py', status: 'running' }] }
        }
        return {}
      },
      onEvent: () => () => {}, onStatus: () => () => {}
    }
    // process.list fails in a way other than not_found, twice through two list loads: only one ask.
    await useSessions.getState().load().catch(() => {})
    await settle()
    await useSessions.getState().load()
    await settle()
    expect(processCalls).toBe(1)

    // Now the row has a known background process; a not_found answer (data.reason, even without the old JSON substring) clears it.
    fail = false
    await useSessions.getState().refreshBackground(['bg-1'])
    expect(useSessions.getState().rows[0].background).toEqual(['python job.py'])
    w.gw.request = async (method: string) => {
      if (method === 'session.list') return { sessions: [row('bg-1', { live: true, running: false })] }
      if (method === 'delegation.status') return { active: [] }
      if (method === 'process.list') throw Object.assign(new Error('gone'), { data: { reason: 'not_found' } })
      return {}
    }
    await useSessions.getState().refreshBackground(['bg-1'])
    expect(useSessions.getState().rows[0].background).toBeUndefined()
  })
})

describe('C8 accessibility', () => {
  it('keeps focus inside the command palette on Tab, and moves it in on open', async () => {
    w.gw = { request: async () => ({}), onEvent: () => () => {}, onStatus: () => () => {} }
    w.shell = { copy: async () => true }
    const rects = vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{ width: 10, height: 10 }] as unknown as DOMRectList)
    const outside = document.createElement('button')
    outside.textContent = 'outside'
    document.body.appendChild(outside)
    outside.focus()
    usePalette.setState({ open: true, from: null })
    const { container } = render(createElement(Palette))
    await flush()
    expect(container.contains(document.activeElement)).toBe(true)
    const inside = [...container.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')]
    const last = inside[inside.length - 1]
    last.focus()
    const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    window.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
    expect(container.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(last)
    rects.mockRestore()
    outside.remove()
  })

  it('canvas tabs are named, roving, and arrow keys activate the next tab', async () => {
    w.viewportKeys = { onShortcut: () => () => {} }
    w.shell = { popout: { open: vi.fn(), ask: vi.fn(), dragStart: vi.fn(), dragCancel: vi.fn() }, onMaximized: () => () => {}, isMaximized: async () => false, minimize: vi.fn(), maximize: vi.fn(), close: vi.fn() }
    w.files = { preview: async () => ({}), reveal: vi.fn(), read: async () => ({ text: '' }) }
    w.tabs = { onRequest: () => () => {} }
    w.plugins = { status: async () => ({}), manifests: async () => [], rest: async () => ({}) }
    useTabs.setState({
      tabs: [{ id: 'graph', kind: 'graph' }, { id: 'tab-a', kind: 'settings' }, { id: 'tab-b', kind: 'artifacts' }],
      active: 'graph', out: {}, dirty: {}, fresh: {}, owner: {}, warm: {}
    } as never)
    render(createElement(Viewport, { graph: createElement('div') }))
    expect(screen.getByRole('tablist', { name: 'Canvas tabs' })).toBeTruthy()
    const first = document.querySelector<HTMLElement>('[role="tab"][data-tab-id="graph"]')!
    const second = document.querySelector<HTMLElement>('[role="tab"][data-tab-id="tab-a"]')!
    expect(first.tabIndex).toBe(0)
    expect(second.tabIndex).toBe(-1)
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowRight' })
    expect(useTabs.getState().active).toBe('tab-a')
    expect(document.activeElement).toBe(second)
    expect(second.tabIndex).toBe(0)
    expect(first.tabIndex).toBe(-1)
  })

  it('session rows are list items, listed, and Space selects the row', async () => {
    const live = [row('side-1'), row('side-2')]
    w.gw = {
      request: async (method: string, params: any) => {
        if (method === 'session.list') return { sessions: params.scope === 'stored' ? [] : live }
        if (method === 'delegation.status') return { active: [] }
        if (method === 'process.list') return { processes: [] }
        if (method === 'inbox.list') return { items: [], unread_count: 0 }
        return {}
      },
      onEvent: () => () => {}, onStatus: () => () => {}
    }
    w.shell = { sessionCosts: async () => ({}), peerSessions: async () => ({ sessions: [], meta: {} }), peerAudit: async () => ({}) }
    w.viewportKeys = { onShortcut: () => () => {} }
    w.project = { status: async () => ({ repo: false, error: '', none: true }) }
    useSessions.setState({ selected: null })
    await useSessions.getState().load()
    const { container } = render(createElement(Sidebar))
    await act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve() })
    const list = container.querySelector('[role="list"][aria-label="Sessions"]')
    expect(list).toBeTruthy()
    const rowEl = container.querySelector<HTMLElement>('[data-session="side-1"]')!
    expect(rowEl.getAttribute('role')).toBe('button')
    expect(rowEl.closest('[role="listitem"]')).toBeTruthy()
    fireEvent.keyDown(rowEl, { key: ' ' })
    expect(useSessions.getState().selected).toBe('side-1')
  })
})

describe('C9 foreign session import', () => {
  const setup = (overrides: Record<string, (params: any) => unknown> = {}) => {
    const calls: Array<[string, any]> = []
    w.gw = {
      request: async (method: string, params: any) => {
        calls.push([method, params])
        if (overrides[method]) return overrides[method](params)
        if (method === 'session.foreign.list') return {
          sessions: [{ id: 'foreign-1', source: 'codex', label: 'Codex chat', title: 'Fix the build', cwd: 'C:\\w', mtime: 1_700_000_000, turn_count: 2, excerpt: 'hello there' }],
          next_offset: null, host: 'this computer', unreadable: 0
        }
        if (method === 'session.foreign.preview') return {
          messages: [{ role: 'user', content: 'Hello from Codex' }, { role: 'assistant', content: 'Hi from Hermes' }],
          total: 2, truncated: false, already_imported: null, cwd: 'C:\\w'
        }
        if (method === 'session.foreign.import') return { session_id: 'imported-1', already_imported: false }
        if (method === 'session.list') return { sessions: [] }
        if (method === 'delegation.status') return { active: [] }
        return {}
      },
      onEvent: () => () => {}, onStatus: () => () => {}
    }
    w.shell = { peerSessions: async () => ({ sessions: [], meta: {} }), peerAudit: async () => ({}) }
    return calls
  }

  it('lists, previews and imports a conversation, then selects the copy and marks the row imported', async () => {
    const calls = setup()
    render(createElement(SessionImportSubpage))
    await flush()
    expect(screen.getByText('Fix the build')).toBeTruthy()
    fireEvent.click(document.querySelector('[data-foreign-id="foreign-1"]')!)
    await flush()
    expect(await screen.findByText('Hello from Codex')).toBeTruthy()
    expect(screen.getByText('Hi from Hermes')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Import conversation/ }))
    await flush()
    expect(calls.find(([m]) => m === 'session.foreign.import')?.[1]).toEqual({ id: 'foreign-1' })
    expect(useSessions.getState().selected).toBe('imported-1')
    expect(screen.getByText('Imported')).toBeTruthy()
    expect(calls.map(([m]) => m).filter(m => m.startsWith('session.foreign.'))).toEqual(['session.foreign.list', 'session.foreign.preview', 'session.foreign.import'])
  })

  it('degrades cleanly when the gateway has no foreign-session import', async () => {
    setup({ 'session.foreign.list': () => { throw Object.assign(new Error('method not found'), { code: -32601 }) } })
    render(createElement(SessionImportSubpage))
    await flush()
    expect(screen.getByText('This Hermes has no foreign-session import.')).toBeTruthy()
  })

  it('is wired into Settings, Sessions as its own subpage', () => {
    const tab = readFileSync('src/renderer/settings/SettingsTab.tsx', 'utf8')
    expect(tab).toContain("id: 'import', label: 'Import'")
    expect(tab).toContain('SessionImportSubpage')
    expect(readFileSync('src/renderer/settings/SessionImportSubpage.tsx', 'utf8')).toContain('session.foreign.import')
  })
})

describe('C10 scheduled-job templates', () => {
  const handlers = new Map<string, (...args: unknown[]) => any>()
  const webContents = { send: vi.fn() }
  const event = { sender: webContents }
  registerOpsIpc({ handle: (c: string, fn: (...a: unknown[]) => unknown) => handlers.set(c, fn) } as never, () => ({ isDestroyed: () => false, webContents }) as never, { request: vi.fn() })
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args)

  it('main lists templates, returns none on 404, and instantiates only a named template with text values', async () => {
    fetched.mockResolvedValueOnce({ blueprints: [{
      key: 'morning-brief', title: 'Morning briefing', description: 'A brief', command: '/x', schedule: '{minute} {hour} * * *',
      fields: [{ name: 'time', type: 'time', label: 'What time?', default: '08:00', options: [], optional: false, help: '' }, { name: 'deliver', type: 'enum', label: 'Where?', default: 'origin', options: ['origin', 'local'], strict: false }]
    }] })
    expect(await call('cron:blueprints')).toEqual([{
      key: 'morning-brief', title: 'Morning briefing', description: 'A brief',
      fields: [
        { name: 'time', type: 'time', label: 'What time?', default: '08:00', options: [], optional: false, help: '' },
        { name: 'deliver', type: 'enum', label: 'Where?', default: 'origin', options: ['origin', 'local'], optional: false, help: '' }
      ]
    }])
    fetched.mockRejectedValueOnce(new Error('404: not found'))
    expect(await call('cron:blueprints')).toEqual([])
    fetched.mockResolvedValueOnce({ id: 'newjob01', name: 'Morning briefing', prompt: 'p', schedule: '0 8 * * *', deliver: 'origin' })
    const made = await call('cron:blueprint-create', { blueprint: 'morning-brief', values: { time: '08:00' } })
    expect(made.id).toBe('newjob01')
    const [path, opts] = fetched.mock.calls.at(-1) as [string, { method: string; body: unknown }]
    expect(path).toBe('/api/cron/blueprints/instantiate?profile=default')
    expect(opts.method).toBe('POST')
    expect(opts.body).toEqual({ blueprint: 'morning-brief', values: { time: '08:00' } })
    await expect(call('cron:blueprint-create', { blueprint: '../x', values: {} })).rejects.toThrow('not a template')
    await expect(call('cron:blueprint-create', { blueprint: 'ok', values: { time: 3 } })).rejects.toThrow('must be text')
  })

  it('the New job form only shows the template select with a catalog, fills slots and creates from it', async () => {
    const cronBlueprintCreate = vi.fn(async () => cronEditable({ id: 'made', name: 'Morning briefing', prompt: 'p', schedule: '30 9 * * *', deliver: 'origin' }))
    const blueprints = [{
      key: 'morning-brief', title: 'Morning briefing', description: 'A short daily brief.',
      fields: [
        { name: 'time', type: 'time', label: 'What time?', default: '08:00', options: [] as string[], optional: false, help: '' },
        { name: 'deliver', type: 'enum', label: 'Where to deliver?', default: 'origin', options: ['origin', 'local', 'telegram'], optional: false, help: '' }
      ]
    }]
    w.gw = { request: async () => ({ jobs: [] }), onEvent: () => () => {}, onStatus: () => () => {} }
    w.ops = {
      cronRunning: async () => [], cronLive: async () => [], onCronDone: () => () => {}, cronRun: vi.fn(), cronCancel: async () => true,
      cronRuns: async () => [], cronTargets: async () => [{ id: 'local', name: 'Local (save only)', ready: true }],
      cronJob: vi.fn(), cronUpdate: vi.fn(), cronCreate: vi.fn(), cronBlueprints: vi.fn(async () => blueprints), cronBlueprintCreate
    }
    useCronPanel.setState({ open: true })
    render(createElement(CronPanel))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: /New job/ }))
    await flush()
    const pick = screen.getByLabelText('Start from a template') as HTMLSelectElement
    expect([...pick.options].map(o => o.value)).toEqual(['', 'morning-brief'])
    fireEvent.change(pick, { target: { value: 'morning-brief' } })
    expect((screen.getByLabelText('What time?') as HTMLInputElement).value).toBe('08:00')
    fireEvent.change(screen.getByLabelText('What time?'), { target: { value: '09:30' } })
    fireEvent.change(screen.getByLabelText('Where to deliver?'), { target: { value: 'telegram' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create from template' }))
    await flush()
    expect(cronBlueprintCreate).toHaveBeenCalledWith({ blueprint: 'morning-brief', values: { time: '09:30', deliver: 'telegram' } })
    cleanup()

    // No catalog: no select is rendered.
    w.ops.cronBlueprints = vi.fn(async () => [])
    useCronPanel.setState({ open: true })
    render(createElement(CronPanel))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: /New job/ }))
    await flush()
    expect(screen.queryByLabelText('Start from a template')).toBeNull()
  })
})

describe('C11 several delivery targets', () => {
  it('joins and splits targets, and nothing checked means local', () => {
    expect(deliveryTargets('local,telegram,bot-chat:default')).toEqual(['telegram', 'bot-chat:default'])
    expect(deliveryTargets('local')).toEqual([])
    expect(toggleDelivery('local', 'telegram', true)).toBe('telegram')
    expect(toggleDelivery('telegram', 'bot-chat:default', true)).toBe('telegram,bot-chat:default')
    expect(toggleDelivery('telegram,bot-chat:default', 'telegram', false)).toBe('bot-chat:default')
    expect(toggleDelivery('telegram', 'telegram', false)).toBe('local')
    expect(formNewJob({ ...NEW_JOB, name: 'A', prompt: 'p', deliver: 'local,telegram' })).toMatchObject({ deliver: 'local,telegram' })
  })

  it('the form checks several targets and sends them joined', async () => {
    const cronCreate = vi.fn(async () => cronEditable({ id: 'made', name: 'Probe', prompt: 'p', schedule: '0 9 * * 1-5', deliver: 'telegram,bot-chat:default' }))
    w.gw = { request: async () => ({ jobs: [] }), onEvent: () => () => {}, onStatus: () => () => {} }
    w.ops = {
      cronRunning: async () => [], cronLive: async () => [], onCronDone: () => () => {}, cronRun: vi.fn(), cronCancel: async () => true,
      cronRuns: async () => [], cronTargets: async () => [
        { id: 'local', name: 'Local (save only)', ready: true }, { id: 'telegram', name: 'Telegram', ready: true }, { id: 'bot-chat:default', name: 'Bot Chat (default)', ready: true }
      ],
      cronJob: vi.fn(), cronUpdate: vi.fn(), cronCreate, cronBlueprints: async () => []
    }
    useCronPanel.setState({ open: true })
    render(createElement(CronPanel))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: /New job/ }))
    await flush()
    fireEvent.change(screen.getByLabelText('Job name'), { target: { value: 'Probe' } })
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'do it' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Telegram' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Bot Chat (default)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create scheduled job' }))
    await flush()
    expect(cronCreate).toHaveBeenCalledWith(expect.objectContaining({ deliver: 'telegram,bot-chat:default' }))
  })
})

describe('C11 the Inbox as a delivery target', () => {
  const open = async (inbox: () => Promise<unknown>) => {
    const cronCreate = vi.fn(async () => cronEditable({ id: 'made', name: 'Probe', prompt: 'p', schedule: '0 9 * * 1-5', deliver: 'inbox' }))
    w.gw = { request: async (method: string) => method === 'inbox.list' ? inbox() : { jobs: [] }, onEvent: () => () => {}, onStatus: () => () => {} }
    w.ops = {
      cronRunning: async () => [], cronLive: async () => [], onCronDone: () => () => {}, cronRun: vi.fn(), cronCancel: async () => true, cronRuns: async () => [],
      cronTargets: async () => [{ id: 'local', name: 'Local (save only)', ready: true }], cronJob: vi.fn(), cronUpdate: vi.fn(), cronCreate, cronBlueprints: async () => []
    }
    resetInbox()
    useCronPanel.setState({ open: true })
    render(createElement(CronPanel))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: /New job/ }))
    await flush()
    return cronCreate
  }
  it('is offered although Hermes leaves it out of its target list, and is sent by its name', async () => {
    const cronCreate = await open(async () => ({ items: [], unread_count: 0 }))
    fireEvent.change(screen.getByLabelText('Job name'), { target: { value: 'Probe' } })
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'do it' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Inbox' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create scheduled job' }))
    await flush()
    expect(cronCreate).toHaveBeenCalledWith(expect.objectContaining({ deliver: 'inbox' }))
  })
  it('is not offered by a Hermes that has no Inbox', async () => {
    await open(async () => { throw new Error('-32601 method not found') })
    expect(screen.queryByRole('checkbox', { name: 'Inbox' })).toBeNull()
  })
})

describe('contract names', () => {
  it('lists every new gateway method at the end of USED_METHODS', () => {
    const contract = readFileSync('src/shared/used-contract.ts', 'utf8')
    for (const name of ['inbox.list', 'inbox.read', 'session.foreign.list', 'session.foreign.preview', 'session.foreign.import']) expect(contract).toContain(`'${name}'`)
  })
})
