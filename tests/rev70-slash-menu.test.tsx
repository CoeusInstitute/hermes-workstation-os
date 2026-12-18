// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import { ChatProvider } from '../src/renderer/chat/ChatContext'
import { Composer } from '../src/renderer/chat/Composer'
import { resetDrafts } from '../src/renderer/chat/drafts'
import { buildSlashItems, resetSlashCatalog, type SlashCatalog, useSlashCatalog } from '../src/renderer/chat/slashCatalog'
import { EMPTY_TURN } from '../src/renderer/chat/reduceTurn'
import { OWN_SLASH_NAMES } from '../src/renderer/chat/useChat'

const SAMPLE_CATALOG: SlashCatalog = {
  pairs: [
    ['/new', 'Start a new session'],
    ['/status', 'Show session status'],
    ['/model', 'CLI-only model picker'],
    ['/compact', 'Compress conversation context'],
    ['/ponytail', 'Set Ponytail lazy senior dev mode'],
    ['/ponytail-review', 'Review the current diff'],
    ['/arxiv', 'Search arXiv papers'],
    ['/obsidian', 'Read and write Obsidian vaults'],
    ['/bundled-unused', 'Never-used bundled skill']
  ],
  commands: {
    '/new': { slash_exec: false },
    '/reset': { slash_exec: false },
    '/status': { slash_exec: true },
    '/model': { slash_exec: false },
    '/compact': { slash_exec: false },
    '/compress': { slash_exec: false },
    '/s': { slash_exec: false }
  },
  canon: {
    '/reset': '/new',
    '/compress': '/compact',
    '/s': '/steer',
    '/model-alias': '/model'
  },
  skills: {
    '/arxiv': { usage: 4, origin: 'bundled' },
    '/obsidian': { usage: 12, origin: 'local' },
    '/bundled-unused': { usage: 0, origin: 'bundled' }
  }
}

function makeChatStore(sessionId: string | null = null) {
  return create(() => ({
    sessionId,
    warm: null,
    rows: [],
    turn: EMPTY_TURN,
    queue: [],
    attachments: [],
    busyMode: null,
    prepare: vi.fn(),
    send: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    steer: vi.fn(async () => 'steered'),
    redirect: vi.fn(async () => 'steered'),
    attach: vi.fn(async () => {}),
    attachBlob: vi.fn(async () => {}),
    detach: vi.fn(),
    completeAt: vi.fn(async () => [])
  })) as any
}

beforeEach(() => {
  if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
  resetSlashCatalog()
  resetDrafts()
  ;(window as any).gw = {
    request: vi.fn(async () => ({})),
    status: async () => ({ state: 'ready' }),
    onStatus: () => () => {},
    onEvent: () => () => {}
  }
  ;(window as any).shell = {
    pathForFile: () => '',
    attachPaths: async () => [],
    pickAttachments: async () => [],
    openNative: async () => '',
    modelCatalog: async () => ({ models: [], policy: [] })
  }
  ;(window as any).voice = { warm: async () => {}, transcribe: async () => ({ text: '' }) }
})

afterEach(() => {
  cleanup()
  resetSlashCatalog()
  vi.restoreAllMocks()
})

describe('buildSlashItems', () => {
  it('filters runnable commands, prunes unused bundled skills on bare /, and sorts used skills by usage', () => {
    const items = buildSlashItems(SAMPLE_CATALOG, '/', OWN_SLASH_NAMES)
    const names = items.map(i => i.text)
    expect(names).toContain('new')
    expect(names).toContain('status')
    expect(names).toContain('compact')
    expect(names).toContain('ponytail')
    expect(names).not.toContain('model') // slash_exec: false and not in OWN_SLASH_NAMES
    expect(names).not.toContain('bundled-unused') // pruned while browsing bare /
    // Skills appear sorted by usage descending: obsidian (12) before arxiv (4)
    expect(names.indexOf('obsidian')).toBeLessThan(names.indexOf('arxiv'))
    expect(items.find(i => i.text === 'obsidian')?.kind).toBe('skill')
    expect(items.find(i => i.text === 'ponytail')?.kind).toBe('command')
  })

  it('matches prefixes, aliases, descriptions, and unused bundled skills when searching', () => {
    const pon = buildSlashItems(SAMPLE_CATALOG, '/pon', OWN_SLASH_NAMES)
    expect(pon.map(i => i.text)).toEqual(['ponytail', 'ponytail-review'])

    const res = buildSlashItems(SAMPLE_CATALOG, '/res', OWN_SLASH_NAMES)
    expect(res.map(i => i.text)).toContain('reset')
    // Non-runnable alias (/model-alias -> /model, slash_exec: false) must stay filtered out.
    expect(buildSlashItems(SAMPLE_CATALOG, '/model-al', OWN_SLASH_NAMES)).toEqual([])

    const unused = buildSlashItems(SAMPLE_CATALOG, '/bundled', OWN_SLASH_NAMES)
    expect(unused.map(i => i.text)).toEqual(['bundled-unused'])

    const noMatch = buildSlashItems(SAMPLE_CATALOG, '/zzzz-does-not-exist', OWN_SLASH_NAMES)
    expect(noMatch).toEqual([])
  })

  it('keeps all runnable commands plus top skills on bare / even with 55+ commands', () => {
    const bigPairs: Array<[string, string]> = Array.from({ length: 55 }, (_, i) => [`/cmd-${i}`, `Command ${i}`])
    const bigSkills: Record<string, { usage?: number; origin?: string }> = {}
    for (let i = 0; i < 35; i += 1) {
      bigPairs.push([`/skill-${i}`, `Skill ${i}`])
      bigSkills[`/skill-${i}`] = { usage: i + 1, origin: 'local' }
    }
    const items = buildSlashItems({ pairs: bigPairs, commands: {}, skills: bigSkills }, '/', OWN_SLASH_NAMES)
    expect(items.filter(i => i.kind === 'command').length).toBe(55)
    expect(items.filter(i => i.kind === 'skill').length).toBe(30) // capped at 30 skills while browsing, never hidden behind commands
    expect(items.find(i => i.kind === 'skill')?.text).toBe('skill-34') // highest usage first
  })
})

describe('useSlashCatalog', () => {
  it('deduplicates concurrent ensure() calls, caches within TTL, ignores stale refresh, drops in-flight load on invalidate(), and retries after error', async () => {
    let resolveSlow!: (v: SlashCatalog) => void
    const slow = new Promise<SlashCatalog>(resolve => { resolveSlow = resolve })
    const gwRequest = vi.fn()
      .mockReturnValueOnce(slow)
      .mockResolvedValueOnce({ pairs: [['/after', 'Fresh']], commands: {} })
    ;(window as any).gw.request = gwRequest

    const p1 = useSlashCatalog.getState().ensure()
    const p2 = useSlashCatalog.getState().ensure()
    expect(gwRequest).toHaveBeenCalledTimes(1)

    const pRefresh = useSlashCatalog.getState().refresh()
    expect(gwRequest).toHaveBeenCalledTimes(2)
    await pRefresh
    expect(useSlashCatalog.getState().catalog?.pairs).toEqual([['/after', 'Fresh']])

    // Out-of-order earlier answer must not overwrite newer refresh.
    resolveSlow({ pairs: [['/stale', 'Old']], commands: {} })
    await Promise.all([p1, p2])
    expect(useSlashCatalog.getState().catalog?.pairs).toEqual([['/after', 'Fresh']])

    // Warm cache returns immediately with zero extra calls.
    await useSlashCatalog.getState().ensure()
    expect(gwRequest).toHaveBeenCalledTimes(2)

    // Invalidate while first load is still in flight drops the stale pre-invalidation response and refetches cleanly.
    resetSlashCatalog()
    let resolveFirst!: (v: SlashCatalog) => void
    gwRequest.mockReset()
    gwRequest
      .mockReturnValueOnce(new Promise<SlashCatalog>(r => { resolveFirst = r }))
      .mockResolvedValueOnce({ pairs: [['/post-toggle', 'After toggle']], commands: {} })
    const firstJob = useSlashCatalog.getState().ensure()
    useSlashCatalog.getState().invalidate()
    await waitFor(() => expect(useSlashCatalog.getState().catalog?.pairs).toEqual([['/post-toggle', 'After toggle']]))
    resolveFirst({ pairs: [['/pre-toggle', 'Stale']], commands: {} })
    await firstJob
    expect(useSlashCatalog.getState().catalog?.pairs).toEqual([['/post-toggle', 'After toggle']])

    // Transient failure clears loading and lets the next ensure() retry.
    resetSlashCatalog()
    gwRequest.mockReset()
    gwRequest.mockRejectedValueOnce(new Error('gateway busy')).mockResolvedValueOnce(SAMPLE_CATALOG)
    expect(await useSlashCatalog.getState().ensure()).toBeNull()
    expect(useSlashCatalog.getState().loading).toBe(false)
    expect((await useSlashCatalog.getState().ensure())?.pairs?.length).toBe(SAMPLE_CATALOG.pairs!.length)
  })
})

describe('Composer slash menu reliability', () => {
  it('opens synchronously from pre-warmed catalog, filters instantly on fast typing, supports ArrowDown+Enter, and survives sessionId transitions', () => {
    useSlashCatalog.setState({ catalog: SAMPLE_CATALOG, sessionCatalogs: {}, loading: false, loadedAt: Date.now(), lastFailedAt: 0 })
    const gwRequest = (window as any).gw.request as ReturnType<typeof vi.fn>
    const store = makeChatStore(null)

    render(<ChatProvider value={store}><Composer /></ChatProvider>)
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    gwRequest.mockClear()

    // Type '/': menu opens immediately in the same tick with zero RPC calls!
    fireEvent.change(box, { target: { value: '/', selectionStart: 1 } })
    expect(screen.getByRole('listbox', { name: 'Commands' })).toBeTruthy()
    expect(screen.getAllByRole('option').length).toBeGreaterThan(3)
    expect(gwRequest).not.toHaveBeenCalled()

    // Simulate `prepare()` / `session.create` finishing mid-slash: menu MUST stay open & unfiltered items intact.
    act(() => { store.setState({ sessionId: 'local-warm-123', warm: 'local-warm-123' }) })
    expect(screen.getByRole('listbox', { name: 'Commands' })).toBeTruthy()

    // Fast typing '/pon' filters synchronously before ArrowDown+Enter so stale '/new' can never be picked.
    fireEvent.change(box, { target: { value: '/pon', selectionStart: 4 } })
    const options = screen.getAllByRole('option')
    expect(options[0].textContent).toContain('/ponytail')

    fireEvent.keyDown(box, { key: 'ArrowDown' })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('/ponytail-review ')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('triggers background TTL refresh when expired, warms per-session project-local skills, and keeps Escape dismissed during refresh', async () => {
    const expiredAt = Date.now() - 61 * 60_000
    useSlashCatalog.setState({ catalog: SAMPLE_CATALOG, sessionCatalogs: {}, loading: false, loadedAt: expiredAt, lastFailedAt: 0 })
    let resolveGlobal!: (v: SlashCatalog) => void
    let resolveSession!: (v: SlashCatalog) => void
    const gwRequest = vi.fn().mockImplementation((method: string, params: any) => {
      if (method === 'commands.catalog' && params?.session_id === 'sess-repo') return new Promise<SlashCatalog>(r => { resolveSession = r })
      if (method === 'commands.catalog') return new Promise<SlashCatalog>(r => { resolveGlobal = r })
      return Promise.resolve({})
    })
    ;(window as any).gw.request = gwRequest
    const store = makeChatStore('sess-repo')

    render(<ChatProvider value={store}><Composer /></ChatProvider>)
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement

    // Typing '/' opens instantly from stale catalog while kicking off both expired global & per-session refreshes.
    fireEvent.change(box, { target: { value: '/', selectionStart: 1 } })
    expect(screen.getByRole('listbox', { name: 'Commands' })).toBeTruthy()
    expect(gwRequest).toHaveBeenCalledWith('commands.catalog', {})
    expect(gwRequest).toHaveBeenCalledWith('commands.catalog', { session_id: 'sess-repo' })

    // Zero-match query during an active refresh must NOT flash "Loading commands...".
    fireEvent.change(box, { target: { value: '/zzzznope', selectionStart: 9 } })
    expect(screen.queryByText('Loading commands...')).toBeNull()

    // Escape during an active refresh closes cleanly (no spinner) and stays closed even after refresh resolves!
    fireEvent.change(box, { target: { value: '/', selectionStart: 1 } })
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.queryByText('Loading commands...')).toBeNull()

    await act(async () => {
      resolveGlobal(SAMPLE_CATALOG)
      resolveSession({
        ...SAMPLE_CATALOG,
        pairs: [...SAMPLE_CATALOG.pairs!, ['/repo-local-skill', 'Project-local skill']],
        skills: { ...SAMPLE_CATALOG.skills!, '/repo-local-skill': { usage: 5, origin: 'local' } }
      })
    })
    // Still dismissed for '/' until text changes.
    expect(screen.queryByRole('listbox')).toBeNull()

    // Typing '/repo' now surfaces the per-session project-local skill immediately!
    fireEvent.change(box, { target: { value: '/repo', selectionStart: 5 } })
    expect(screen.getByRole('option').textContent).toContain('/repo-local-skill')
  })

  it('shows loading state on cold catalog, falls back to session-scoped runnable-filtered complete.slash, avoids double slashes, and keeps / and @ lists isolated', async () => {
    let resolveCat!: (v: SlashCatalog) => void
    const gwRequest = vi.fn().mockImplementation((method: string) => {
      if (method === 'commands.catalog') return new Promise<SlashCatalog>(r => { resolveCat = r })
      return Promise.resolve({})
    })
    ;(window as any).gw.request = gwRequest
    const store = makeChatStore('sess-fb')
    store.getState().completeAt.mockResolvedValue([{ text: '@file:README.md', display: '@file:README.md', kind: 'file', meta: '' }])

    render(<ChatProvider value={store}><Composer /></ChatProvider>)
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement

    fireEvent.change(box, { target: { value: '/', selectionStart: 1 } })
    expect(screen.getByRole('status').textContent).toContain('Loading commands...')

    await act(async () => { resolveCat(SAMPLE_CATALOG) })
    await waitFor(() => expect(screen.getAllByRole('option').length).toBeGreaterThan(3))

    // Switching from '/' to '@' clears slash items immediately and loads '@' files without cross-contamination.
    fireEvent.change(box, { target: { value: '@RE', selectionStart: 3 } })
    expect(screen.queryByText('/new')).toBeNull()
    await waitFor(() => expect(screen.getByRole('listbox', { name: 'Files and folders' })).toBeTruthy())

    // Fallback path when commands.catalog rejects: passes session_id, filters non-runnable commands, and never inserts `//logs `.
    resetSlashCatalog()
    gwRequest.mockClear()
    gwRequest.mockImplementation((method: string) => {
      if (method === 'commands.catalog') return Promise.reject(new Error('unavailable'))
      if (method === 'complete.slash') {
        return Promise.resolve({
          items: [
            { text: '/model', display: '/model', meta: 'Blocked CLI command', kind: 'command' },
            { text: '/logs', display: '/logs', meta: 'Show logs', kind: 'command' }
          ]
        })
      }
      return Promise.resolve({})
    })
    fireEvent.change(box, { target: { value: '/lo', selectionStart: 3 } })
    await waitFor(() => expect(screen.getAllByRole('option').length).toBe(1))
    expect(gwRequest).toHaveBeenCalledWith('complete.slash', { text: '/lo', session_id: 'sess-fb' })
    expect(screen.getByRole('option').textContent).toContain('/logs')
    fireEvent.click(screen.getByRole('option'))
    expect(box.value).toBe('/logs ')
  })
})
