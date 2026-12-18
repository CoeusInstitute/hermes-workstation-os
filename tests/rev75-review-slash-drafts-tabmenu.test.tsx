// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import { ChatProvider } from '../src/renderer/chat/ChatContext'
import { Composer } from '../src/renderer/chat/Composer'
import { draftKeyFor, NEW_SESSION_DRAFT_KEY, resetDrafts, useDrafts } from '../src/renderer/chat/drafts'
import { EMPTY_TURN, reduceTurn } from '../src/renderer/chat/reduceTurn'
import { insertSlash, resetSlashCatalog, type SlashCatalog, slashToken, useSlashCatalog } from '../src/renderer/chat/slashCatalog'
import { clearSessionTabCache, useChat } from '../src/renderer/chat/useChat'
import { closeOtherTabs, closeTabsToRight, useOpenTabs } from '../src/renderer/sessions/openTabs'
import { SessionTabs } from '../src/renderer/sessions/SessionTabs'
import { useSessions } from '../src/renderer/sessions/useSessions'
import { claimWatched, resetWatch, syncWatch, useWatch, watchEvent } from '../src/renderer/sessions/watch'

const CATALOG: SlashCatalog = {
  pairs: [
    ['/new', 'Start a new session'],
    ['/ponytail', 'Set Ponytail lazy senior dev mode'],
    ['/ponytail-review', 'Review the current diff'],
    ['/obsidian', 'Read and write Obsidian vaults'],
    ['/compact', 'Compress conversation context']
  ],
  commands: { '/new': { slash_exec: false }, '/compact': { slash_exec: false } },
  skills: { '/obsidian': { usage: 10, origin: 'local' } }
}

function installDefaultWindow() {
  if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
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
    copy: vi.fn(async () => true),
    sessionCost: vi.fn(async () => 0.1),
    sessionFigures: vi.fn(async () => ({})),
    modelCatalog: async () => ({ models: [], policy: [] })
  }
  ;(window as any).voice = { warm: async () => {}, transcribe: async () => ({ text: '' }) }
  ;(window as any).viewportKeys = { onShortcut: () => () => {} }
}

beforeEach(() => {
  installDefaultWindow()
  resetWatch()
  resetDrafts()
  resetSlashCatalog()
  clearSessionTabCache()
  useOpenTabs.getState().set([])
  useSessions.setState({ rows: [], selected: null, loading: false, error: null, truncated: false })
  useChat.setState({ sessionId: null, warm: null, subscriptionId: null, rows: [], turn: EMPTY_TURN, attachments: [], queue: [], loading: false, error: null })
})

afterEach(() => {
  cleanup()
  resetWatch()
  resetDrafts()
  resetSlashCatalog()
  clearSessionTabCache()
  vi.restoreAllMocks()
})

describe('Rev 75: Post-turn self-improvement review lifecycle across tab switches', () => {
  it('keeps watched subscription alive during review, clears on review_end, and never leaves a cached tab stuck reviewing', async () => {
    const calls: Array<{ method: string; params: any }> = []
    ;(window as any).gw.request = vi.fn(async (method: string, params: any) => {
      calls.push({ method, params })
      if (method === 'session.transcript') return { rows: [{ role: 'user', text: 'hello', row_id: 1 }], next_cursor: null }
      if (method === 'session.control.read') throw new Error('not_found')
      return {}
    })

    useSessions.setState({
      rows: [
        { session_id: 's1', title: 'Alpha', message_count: 1, running: false } as any,
        { session_id: 's2', title: 'Beta', message_count: 1, running: false } as any
      ],
      selected: 's1', loading: false, error: null
    })
    useOpenTabs.getState().set(['s1', 's2'])
    useChat.setState({
      sessionId: 's1',
      subscriptionId: 'sub-s1',
      rows: [{ role: 'user', text: 'hello', row_id: 1 }],
      turn: { ...EMPTY_TURN, busy: false, reviewing: true },
      loading: false,
      error: null
    })

    // Switch away from s1 to s2 while s1's post-turn review is running.
    await useChat.getState().open('s2')
    syncWatch([], 's2') // s1 is idle (not in running), but its post-turn review is active: must NOT detach!
    expect(calls.filter(c => c.method === 'session.detach')).toHaveLength(0)
    expect(useWatch.getState().turns.s1?.reviewing).toBe(true)

    // Review completes while looking at s2: review.summary + review_end arrive on both watchEvent and useChat.onEvent.
    const summaryEv = { type: 'review.summary', session_id: 's1', payload: { text: '💾 Self-improvement review: Skill patched' } } as any
    const endEv = { type: 'status.update', session_id: 's1', payload: { kind: 'review_end', text: '' } } as any
    watchEvent(summaryEv)
    useChat.getState().onEvent(summaryEv)
    watchEvent(endEv)
    useChat.getState().onEvent(endEv)

    // Watch detached cleanly after review_end.
    expect(calls.filter(c => c.method === 'session.detach' && c.params.session_id === 's1')).toHaveLength(1)
    expect(useWatch.getState().turns.s1).toBeUndefined()

    // Returning to s1 shows the saved review summary and reviewing=false (never stuck).
    await useChat.getState().open('s1')
    expect(useChat.getState().turn.reviewing).toBe(false)
    expect(useChat.getState().rows.some(r => r.role === 'review' && r.text?.includes('Skill patched'))).toBe(true)
  })

  it('reclaims live review subscription when returning mid-review, and clears stale reviewing when no subscription exists', async () => {
    ;(window as any).gw.request = vi.fn(async (method: string) => {
      if (method === 'session.transcript') return { rows: [{ role: 'user', text: 'hi', row_id: 1 }], next_cursor: null }
      if (method === 'session.control.read') throw new Error('not_found')
      return {}
    })
    useSessions.setState({
      rows: [
        { session_id: 's1', title: 'Alpha', message_count: 1, running: false } as any,
        { session_id: 's2', title: 'Beta', message_count: 1, running: false } as any
      ],
      selected: 's1', loading: false, error: null
    })
    useOpenTabs.getState().set(['s1', 's2'])
    useChat.setState({
      sessionId: 's1', subscriptionId: 'sub-s1', rows: [{ role: 'user', text: 'hi', row_id: 1 }],
      turn: { ...EMPTY_TURN, busy: false, reviewing: true }, loading: false, error: null
    })

    // Leave s1 and return while review is still running: subscription and reviewing=true are both reclaimed.
    await useChat.getState().open('s2')
    syncWatch([], 's2')
    await useChat.getState().open('s1')
    expect(useChat.getState().subscriptionId).toBe('sub-s1')
    expect(useChat.getState().turn.reviewing).toBe(true)

    // Handover race: review_end arriving after syncWatch moved s1 into handover clears reviewing cleanly.
    await useChat.getState().open('s2')
    syncWatch([], 's1') // moves s1 into handover
    watchEvent({ type: 'status.update', session_id: 's1', payload: { kind: 'review_end', text: '' } } as any)
    expect(claimWatched('s1')?.turn.reviewing).toBe(false)

    // Positive control / safety net: cached tab with reviewing=true and NO live watch subscription clears reviewing on reopen.
    useChat.setState({ sessionId: 's1', subscriptionId: null, turn: { ...EMPTY_TURN, reviewing: true }, rows: [] })
    await useChat.getState().open('s2')
    await useChat.getState().open('s1')
    expect(useChat.getState().turn.reviewing).toBe(false)
    expect(reduceTurn({ ...EMPTY_TURN, reviewing: true }, { type: 'review.summary' } as any).reviewing).toBe(false)
  })
})

describe('Rev 75: Slash commands work with existing text in the input box', () => {
  it('detects / tokens at the caret before, after, or inside existing prose while ignoring URLs and file paths', () => {
    // User moves to start of typed text, adds a space, types '/' -> both "/ text" (caret 1) and " /text" (caret 2) and " / text" (caret 2) trigger.
    expect(slashToken('/ fix this bug', 1)).toEqual({ raw: '/', query: '', start: 0, end: 1 })
    expect(slashToken(' /fix this bug', 2)).toEqual({ raw: '/', query: '', start: 1, end: 2 })
    expect(slashToken(' / fix this bug', 2)).toEqual({ raw: '/', query: '', start: 1, end: 2 })
    expect(slashToken('/pon fix this bug', 4)).toEqual({ raw: '/pon', query: 'pon', start: 0, end: 4 })
    expect(slashToken('please use /obs here', 15)).toEqual({ raw: '/obs', query: 'obs', start: 11, end: 15 })

    // Positive controls: must NOT trigger on URLs, Windows/Unix paths, or caret past a completed command.
    expect(slashToken('https://example.com', 8)).toBeNull()
    expect(slashToken('C:/Users/user', 3)).toBeNull()
    expect(slashToken('src/renderer/chat', 13)).toBeNull()
    expect(slashToken('/usr/local', 10)).toBeNull()
    expect(slashToken('/ponytail fix this bug', 22)).toBeNull()

    // Insertion keeps surrounding text intact and collapses accidental leading space before a start-of-message slash.
    expect(insertSlash('/ fix this bug', 1, 'ponytail')).toEqual({ draft: '/ponytail fix this bug', caret: 10 })
    expect(insertSlash(' /fix this bug', 2, 'ponytail')).toEqual({ draft: '/ponytail fix this bug', caret: 10 })
    expect(insertSlash(' / fix this bug', 2, 'ponytail')).toEqual({ draft: '/ponytail fix this bug', caret: 10 })
    expect(insertSlash('/pon fix this bug', 4, 'ponytail')).toEqual({ draft: '/ponytail fix this bug', caret: 10 })
    expect(insertSlash('please use /obs here', 15, 'obsidian')).toEqual({ draft: 'please use /obsidian here', caret: 21 })
    expect(insertSlash('/pon', 4, '/ponytail')).toEqual({ draft: '/ponytail ', caret: 10 })
  })

  it('opens the Composer slash menu when inserting a space and / at the start of existing text and preserves the text on selection', () => {
    useSlashCatalog.setState({ catalog: CATALOG, sessionCatalogs: {}, loading: false, loadedAt: Date.now(), lastFailedAt: 0 })
    const store = create(() => ({
      sessionId: 's1', warm: null, rows: [], turn: EMPTY_TURN, queue: [], attachments: [], busyMode: null,
      prepare: vi.fn(), send: vi.fn(async () => {}), stop: vi.fn(async () => {}), steer: vi.fn(async () => 'steered'),
      redirect: vi.fn(async () => 'steered'), attach: vi.fn(async () => {}), attachBlob: vi.fn(async () => {}), detach: vi.fn(), completeAt: vi.fn(async () => [])
    })) as any

    render(<ChatProvider value={store}><Composer /></ChatProvider>)
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement

    // Existing text typed first, then user moves to start, adds space, and types '/'.
    fireEvent.change(box, { target: { value: 'fix the auth flow', selectionStart: 17 } })
    expect(screen.queryByRole('listbox')).toBeNull()

    fireEvent.change(box, { target: { value: ' /fix the auth flow', selectionStart: 2 } })
    expect(screen.getByRole('listbox', { name: 'Commands' })).toBeTruthy()

    // Filter with 'pon' at the start and pick /ponytail via Enter.
    fireEvent.change(box, { target: { value: ' /pon fix the auth flow', selectionStart: 5 } })
    expect(screen.getAllByRole('option')[0].textContent).toContain('/ponytail')

    // Keep textarea selectionStart synced before Enter (jsdom updates selectionStart on change).
    box.setSelectionRange(5, 5)
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('/ponytail fix the auth flow')
    expect(box.selectionStart).toBe(10)
    expect(screen.queryByRole('listbox')).toBeNull()
  })
})

describe('Rev 75: Per-session composer drafts across tab switches', () => {
  it('saves unsent text per session (including new/warm sessions), prevents bleed on tab switch, and restores on return', () => {
    expect(draftKeyFor(null, null)).toBe(NEW_SESSION_DRAFT_KEY)
    expect(draftKeyFor('warm-1', 'warm-1')).toBe(NEW_SESSION_DRAFT_KEY)
    expect(draftKeyFor('s1', null)).toBe('s1')

    const store = create(() => ({
      sessionId: null as string | null, warm: null as string | null, rows: [], turn: EMPTY_TURN, queue: [], attachments: [], busyMode: null,
      prepare: vi.fn(), send: vi.fn(async () => {}), stop: vi.fn(async () => {}), steer: vi.fn(async () => 'steered'),
      redirect: vi.fn(async () => 'steered'), attach: vi.fn(async () => {}), attachBlob: vi.fn(async () => {}), detach: vi.fn(), completeAt: vi.fn(async () => [])
    })) as any

    render(<ChatProvider value={store}><Composer /></ChatProvider>)
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement

    // Type a prompt in a brand-new session; prepare() resolving to a warm id keeps the same draft.
    fireEvent.change(box, { target: { value: 'New session unsent prompt', selectionStart: 25 } })
    act(() => { store.setState({ sessionId: 'warm-1', warm: 'warm-1' }) })
    expect(box.value).toBe('New session unsent prompt')

    // Switch to existing session s1: input box is clean (new-session draft does NOT bleed over).
    act(() => { store.setState({ sessionId: 's1', warm: null }) })
    expect(box.value).toBe('')

    // Type a draft for s1, switch to s2 (clean), return to s1 (s1 draft restored), return to New session (new draft restored).
    fireEvent.change(box, { target: { value: 'Draft belonging to s1', selectionStart: 21 } })
    act(() => { store.setState({ sessionId: 's2', warm: null }) })
    expect(box.value).toBe('')

    act(() => { store.setState({ sessionId: 's1', warm: null }) })
    expect(box.value).toBe('Draft belonging to s1')

    act(() => { store.setState({ sessionId: null, warm: null }) })
    expect(box.value).toBe('New session unsent prompt')
  })

  it('keeps the New session tab visible in SessionTabs while an unsent new-session draft exists and clears it when closed', () => {
    useSessions.setState({
      rows: [{ session_id: 's1', title: 'Alpha', message_count: 2, running: false } as any],
      selected: 's1', loading: false, error: null
    })
    useOpenTabs.getState().set(['s1'])
    useDrafts.getState().setDraft(NEW_SESSION_DRAFT_KEY, 'Remember to check billing')

    render(<SessionTabs />)
    const newTab = document.querySelector('[data-session-tab="new"]') as HTMLElement
    expect(newTab).not.toBeNull()
    expect(newTab.getAttribute('title')).toContain('Remember to check billing')

    // Closing the New session tab while it holds an unsent draft requires two clicks spaced past ARM_MS so an accidental double-click cannot lose text.
    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getByLabelText('Close New session'))
      expect(useDrafts.getState().drafts[NEW_SESSION_DRAFT_KEY]).toBe('Remember to check billing')
      vi.advanceTimersByTime(700)
      fireEvent.click(screen.getByLabelText('Close New session'))
      expect(useDrafts.getState().drafts[NEW_SESSION_DRAFT_KEY]).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Rev 75: Right-click context menu on right-panel session tabs', () => {
  it('pure bulk tab close helpers handle Close other tabs and Close tabs to the right accurately', () => {
    expect(closeOtherTabs(['a', 'b', 'c'], 'b')).toEqual({ ids: ['b'], open: 'b' })
    expect(closeOtherTabs(['a', 'b'], null)).toEqual({ ids: [], open: null })
    expect(closeTabsToRight(['a', 'b', 'c'], 'a', 'c')).toEqual({ ids: ['a'], open: 'a' })
    expect(closeTabsToRight(['a', 'b', 'c'], 'b', 'a')).toEqual({ ids: ['a', 'b'], open: 'a' })
    expect(closeTabsToRight(['a', 'b'], 'b', 'b')).toEqual({ ids: ['a', 'b'], open: 'b' })
  })

  it('opens a context menu on right-click with tab close verbs and full session actions, and hides saved-session actions on New session', async () => {
    const sessionRows = [
      { session_id: 's1', title: 'Alpha', pinned: false, message_count: 2, running: false } as any,
      { session_id: 's2', title: 'Beta', pinned: true, message_count: 3, running: false } as any,
      { session_id: 's3', title: 'Gamma', pinned: false, message_count: 1, running: false } as any
    ]
    const gwReq = vi.fn(async (method: string) => {
      if (method === 'session.resume') return { revision: 3, execution_generation: 2, subscription_id: 'sub-tmp' }
      if (method === 'session.list') return { sessions: sessionRows }
      return {}
    })
    ;(window as any).gw.request = gwReq

    useSessions.setState({ rows: sessionRows, selected: 's1', loading: false, error: null })
    useOpenTabs.getState().set(['s1', 's2', 's3'])
    useDrafts.getState().setDraft(NEW_SESSION_DRAFT_KEY, 'Draft text')

    render(<SessionTabs />)

    // Right-click s1: full tab + session context menu opens.
    const tab1 = document.querySelector('[data-session-tab="s1"]') as HTMLElement
    fireEvent.contextMenu(tab1, { clientX: 600, clientY: 20 })
    const menu = screen.getByRole('menu', { name: 'Session tab actions' })
    expect(menu).toBeTruthy()
    for (const label of ['Close tab', 'Close other tabs', 'Close tabs to the right', 'Open beside', 'Open in terminal', 'Rename', 'Pin', 'Copy ID', 'Branch', 'Export', 'Archive', 'Delete']) {
      expect(screen.getByRole('menuitem', { name: label })).toBeTruthy()
    }

    // Copy ID invokes clipboard helper and closes menu.
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy ID' }))
    expect((window as any).shell.copy).toHaveBeenCalledWith('s1')
    expect(screen.queryByRole('menu', { name: 'Session tab actions' })).toBeNull()

    // Right-click s2 (pinned): offers Unpin instead of Pin; Rename opens RenameDialog and saves via gateway.
    const tab2 = document.querySelector('[data-session-tab="s2"]') as HTMLElement
    fireEvent.contextMenu(tab2, { clientX: 700, clientY: 20 })
    expect(screen.getByRole('menuitem', { name: 'Unpin' })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const renameInput = screen.getByLabelText('Session title') as HTMLInputElement
    expect(renameInput.value).toBe('Beta')
    fireEvent.change(renameInput, { target: { value: 'Beta Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(gwReq).toHaveBeenCalledWith('session.mutate', expect.objectContaining({ session_id: 's2', operation: 'rename', payload: { title: 'Beta Renamed' } })))

    // Right-click New session tab: shows only Close tab + Close other tabs (no dead saved-session verbs).
    const newTab = document.querySelector('[data-session-tab="new"]') as HTMLElement
    fireEvent.contextMenu(newTab, { clientX: 800, clientY: 20 })
    expect(screen.getByRole('menuitem', { name: 'Close tab' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'Close other tabs' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Rename' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull()
    fireEvent.keyDown(screen.getByRole('menu', { name: 'Session tab actions' }), { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: 'Session tab actions' })).toBeNull()

    // Right-click s1 -> Close tabs to the right removes s2 and s3 while keeping s1.
    fireEvent.contextMenu(tab1, { clientX: 600, clientY: 20 })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Close tabs to the right' }))
    expect(useOpenTabs.getState().ids).toEqual(['s1'])
  })
})
