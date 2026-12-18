// @vitest-environment jsdom
// Audit 48, lane C: shell, session list, palette, shared UI, notifications. Each test drives the code; none reads source text.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement as h, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RowMenu } from '../src/renderer/sessions/RowMenu'
import { DeleteDialog } from '../src/renderer/sessions/DeleteDialog'
import { groupSessions, rowLabel, seenNow, type SessionRow } from '../src/renderer/sessions/groupSessions'
import { Palette, usePalette } from '../src/renderer/palette/Palette'
import { newSessionKey, opensBehind, watchBusy, watchFocusReload } from '../src/renderer/shell/signals'
import { Menu } from '../src/renderer/ui/Menu'
import { ErrorBoundary } from '../src/renderer/ui/ErrorBoundary'
import { subscribeWindowFocus } from '../src/renderer/ui/windowFocus'

const w = window as any
const row = (id: string, more: Partial<SessionRow> = {}) => ({ session_id: id, title: `T ${id}`, source: 'gui', model: 'm', message_count: 4, running: false, started_at: 1, ...more }) as SessionRow
const boundary = (props: object, child: unknown) => h(ErrorBoundary as never, props as never, child as never)
const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve() }

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.resetModules(); delete w.gw; delete w.shell; delete document.documentElement.dataset.focus })

describe('C4: ErrorBoundary resets', () => {
  const Bomb = ({ bad }: { bad: boolean }) => { if (bad) throw new Error('bad row'); return h('p', null, 'fine') }
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
  it('a changed resetKey brings the children back; the same key does not', () => {
    const { rerender } = render(boundary({ name: 'Conversation', resetKey: 'a' }, h(Bomb, { bad: true })))
    expect(screen.getByRole('alert').textContent).toContain('Conversation ran into a rendering error')
    rerender(boundary({ name: 'Conversation', resetKey: 'a' }, h(Bomb, { bad: false })))
    expect(screen.queryByText('fine')).toBeNull() // same conversation: the error stays until Reload
    rerender(boundary({ name: 'Conversation', resetKey: 'b' }, h(Bomb, { bad: false })))
    expect(screen.getByText('fine')).toBeTruthy()
  })
  it('a quiet boundary that went dark comes back with its key', () => {
    const { container, rerender } = render(boundary({ name: 'Palette', quiet: true, resetKey: false }, h(Bomb, { bad: true })))
    expect(container.textContent).toBe('')
    rerender(boundary({ name: 'Palette', quiet: true, resetKey: true }, h(Bomb, { bad: false })))
    expect(container.textContent).toBe('fine')
  })
  it('a boundary with a fallback draws it with the error (the root one offers the window buttons)', () => {
    render(boundary({ name: 'Window', fallback: (e: Error) => h('b', null, `root: ${e.message}`) }, h(Bomb, { bad: true })))
    expect(screen.getByText('root: bad row')).toBeTruthy()
  })
})

describe('C1 and C2: notification rules', () => {
  async function setup() {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
    const notify = vi.fn(async () => {})
    let onEvent: (ev: any) => void = () => {}
    let onStatus: (s: any) => void = () => {}
    w.gw = { onEvent: (fn: typeof onEvent) => { onEvent = fn; return () => {} }, onStatus: (fn: typeof onStatus) => { onStatus = fn; return () => {} }, request: async () => ({ jobs: [] }) }
    w.shell = { notify }
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    document.documentElement.dataset.focus = 'false' // visible, but the OS window has lost its focus
    const { watchNotifications } = await import('../src/renderer/shell/notifications')
    const off = watchNotifications()
    const ask = (sid = 'a') => onEvent({ type: 'approval.request', session_id: sid, payload: { command: 'rm x' } })
    return { notify, ask, ready: () => onStatus({ state: 'ready' }), off, onEvent: (ev: any) => onEvent(ev) }
  }
  it('C1: away means hidden or the window focus lost; a focused window (also inside a canvas page) says nothing', async () => {
    const { notify, ask, off } = await setup()
    vi.setSystemTime(110_000) // past the quiet window
    ask()
    expect(notify).toHaveBeenCalledTimes(1) // data-focus false, document visible: Desktop would toast, the old code did not
    vi.setSystemTime(120_000)
    document.documentElement.dataset.focus = 'true'
    ask()
    expect(notify).toHaveBeenCalledTimes(1)
    off()
  })
  it('C2: nothing for 4 s after a connect (replayed approvals), again after every reconnect', async () => {
    const { notify, ask, ready, off } = await setup()
    vi.setSystemTime(103_000)
    ask('a')
    expect(notify).not.toHaveBeenCalled() // the window start replays what waits
    vi.setSystemTime(104_500)
    ask('a')
    expect(notify).toHaveBeenCalledTimes(1)
    vi.setSystemTime(120_000)
    ready() // a reconnect
    vi.setSystemTime(122_000)
    ask('b')
    expect(notify).toHaveBeenCalledTimes(1)
    vi.setSystemTime(124_100)
    ask('b')
    expect(notify).toHaveBeenCalledTimes(2)
    off()
  })
  it('C2: one notice per kind and session per second', async () => {
    const { notify, ask, onEvent, off } = await setup()
    vi.setSystemTime(110_000)
    ask('a'); ask('a')
    expect(notify).toHaveBeenCalledTimes(1)
    ask('b') // another session
    onEvent({ type: 'clarify.request', session_id: 'a', payload: { question: 'which?' } }) // another kind
    expect(notify).toHaveBeenCalledTimes(3)
    vi.setSystemTime(111_100)
    ask('a')
    expect(notify).toHaveBeenCalledTimes(4)
    off()
  })
})

describe('C6, C17 and C13: the session list', () => {
  const ORDER = 'hermes-workstation:v1:session-order'
  const OPEN = 'hermes-workstation:v1:open-session'
  const gate = () => { let go!: () => void; const done = new Promise<void>(resolve => { go = resolve }); return { done, go } }
  async function store(lists: { live?: SessionRow[]; stored?: SessionRow[] }, hold?: Promise<void>) {
    const calls: string[] = []
    w.gw = {
      request: async (method: string, params: any) => {
        calls.push(method === 'session.list' ? `list:${params.scope ?? 'live'}` : method)
        if (hold) await hold
        if (method === 'session.list') return { sessions: (params.scope === 'stored' ? lists.stored : lists.live) ?? [] }
        return { active: [] }
      },
      onEvent: () => () => {}, onStatus: () => () => {}
    }
    const mod = await import('../src/renderer/sessions/useSessions')
    return { ...mod, calls }
  }
  const many = (n: number, prefix = 's') => Array.from({ length: n }, (_, i) => row(`${prefix}${i}`))
  it('C6: loads that overlap share one read, then one more read after it (never an older answer landing last)', async () => {
    const g = gate()
    const { useSessions, calls } = await store({ stored: [row('a')] }, g.done)
    const all = [useSessions.getState().load(), useSessions.getState().load(), useSessions.getState().load()]
    g.go()
    await Promise.all(all)
    expect(calls.filter(c => c === 'list:stored')).toHaveLength(2) // not 3
    await useSessions.getState().load()
    expect(calls.filter(c => c === 'list:stored')).toHaveLength(3) // idle again: a plain load reads once
  })
  it('C13: a list at its cap does not make older sessions "gone" (order kept, last session reopened)', async () => {
    localStorage.setItem(ORDER, JSON.stringify(['old-1', 's1']))
    localStorage.setItem(OPEN, 'old-open')
    const { useSessions } = await store({ stored: many(200) })
    await useSessions.getState().load()
    expect(useSessions.getState().truncated).toBe(true)
    expect(JSON.parse(localStorage.getItem(ORDER)!)).toEqual(['old-1', 's1'])
    expect(useSessions.getState().selected).toBe('old-open')
  })
  it('C13: a complete list still prunes the order and ignores a vanished last session', async () => {
    localStorage.setItem(ORDER, JSON.stringify(['old-1', 's1']))
    localStorage.setItem(OPEN, 'old-open')
    const { useSessions } = await store({ stored: many(3) })
    await useSessions.getState().load()
    expect(useSessions.getState().truncated).toBe(false)
    expect(JSON.parse(localStorage.getItem(ORDER)!)).toEqual(['s1'])
    expect(useSessions.getState().selected).toBeNull()
  })
  it('C17: a sub-agent event reads only the delegated mark, not the whole list', async () => {
    vi.useFakeTimers()
    let onEvent: (ev: any) => void = () => {}
    const { watchSessions, calls } = await store({ stored: [row('a')] })
    w.gw.onEvent = (fn: typeof onEvent) => { onEvent = fn; return () => {} }
    const stop = watchSessions()
    await vi.advanceTimersByTimeAsync(400)
    calls.length = 0
    onEvent({ type: 'subagent.start', session_id: 'a', payload: {} })
    await vi.advanceTimersByTimeAsync(400)
    expect(calls).toEqual(['delegation.status'])
    calls.length = 0
    onEvent({ type: 'message.complete', session_id: 'a', payload: {} })
    await vi.advanceTimersByTimeAsync(400)
    expect(calls).toContain('list:stored') // a finished turn still reloads the list
    stop()
  })
})

describe('C13 and S5: read marks', () => {
  const rows = [row('a', { message_count: 6 }), row('b', { message_count: 2 })]
  it('a deleted session leaves the marks at the next look, though nothing else is new', () => {
    expect(seenNow(rows, { a: 6, b: 2, gone: 9 }, new Set(['a']))).toEqual({ a: 6, b: 2 })
  })
  it('a list at its cap keeps every mark, and no list at all keeps them too', () => {
    expect(seenNow(rows, { a: 6, b: 2, old: 9 }, new Set(['a']), true)).toBeNull()
    expect(seenNow(rows, { a: 1, old: 9 }, new Set(['a']), true)).toEqual({ a: 6, old: 9 })
    expect(seenNow([], { old: 9 }, new Set())).toBeNull()
  })
})

describe('C15: an untitled row whose preview was cut inside the workstation tag', () => {
  const cut = 'hi  [workstation-ui: surface=hermes-workstation (NOT native He...'
  it('shows the message, not the tag, and the tag is not what a search matches', () => {
    expect(rowLabel({ title: '', preview: cut })).toBe('hi')
    expect(rowLabel({ title: 'Named', preview: cut })).toBe('Named')
    const group = (query: string) => groupSessions([row('a', { title: '', preview: cut })], 0, { query, includeCron: true, order: 'recent', group: 'none' } as never).flatMap(g => g.rows)
    expect(group('tab')).toHaveLength(0)
    expect(group('hi')).toHaveLength(1)
  })
})

describe('D2, C8, C6 and P1: window signals', () => {
  it('a new tab opens behind when asked, or when the click came from another page than the one in view', () => {
    expect(opensBehind({ from: 7 }, 7)).toBe(false) // a click in the page the user is looking at: in front
    expect(opensBehind({ from: 8 }, 7)).toBe(true)
    expect(opensBehind({ from: 7, background: true }, 7)).toBe(true)
    expect(opensBehind({ from: 8 }, undefined)).toBe(true) // the tab in view is not a page
    expect(opensBehind({}, 7)).toBe(false) // an older main that sends no source
  })
  it('Ctrl+N: exactly that chord, once, not under a modal', () => {
    const key = (more: object = {}) => ({ key: 'n', ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, repeat: false, defaultPrevented: false, ...more })
    expect(newSessionKey(key())).toBe(true)
    for (const more of [{ repeat: true }, { defaultPrevented: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }]) expect(newSessionKey(key(more))).toBe(false)
    const dialog = document.body.appendChild(document.createElement('div'))
    dialog.setAttribute('aria-modal', 'true')
    expect(newSessionKey(key())).toBe(false) // the Delete dialog, Maintenance and the palette are all aria-modal
    dialog.remove()
  })
  it('the focus reload runs at most once every 2 s', () => {
    vi.useFakeTimers()
    vi.setSystemTime(50_000)
    const load = vi.fn(async () => {})
    const stop = watchFocusReload(load)
    window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('focus'))
    expect(load).toHaveBeenCalledTimes(1)
    vi.setSystemTime(52_100)
    window.dispatchEvent(new Event('focus'))
    expect(load).toHaveBeenCalledTimes(2)
    stop()
    window.dispatchEvent(new Event('focus'))
    expect(load).toHaveBeenCalledTimes(2)
  })
  it('keep-awake: main hears of a change only, not of every look', () => {
    vi.useFakeTimers()
    const store = { getState: () => ({ turn: { busy } }) }
    let busy = false
    const sent: boolean[] = []
    const stop = watchBusy(() => [store], b => sent.push(b))
    vi.advanceTimersByTime(3000)
    expect(sent).toEqual([]) // idle: nothing to say
    busy = true
    vi.advanceTimersByTime(3000)
    expect(sent).toEqual([true]) // many looks, one message
    busy = false
    vi.advanceTimersByTime(1000)
    expect(sent).toEqual([true, false])
    busy = true
    vi.advanceTimersByTime(1000)
    stop() // the window goes: the blocker is released
    expect(sent).toEqual([true, false, true, false])
  })
})

describe('C16: one window-focus source for every subscriber', () => {
  it('ten orbs share one IPC listener and one isFocused call, and the last one out removes it', async () => {
    const off = vi.fn()
    let emit: (f: boolean) => void = () => {}
    const onFocus = vi.fn((fn: typeof emit) => { emit = fn; return off })
    const isFocused = vi.fn().mockResolvedValue(true)
    w.shell = { onFocus, isFocused }
    const seen: boolean[][] = Array.from({ length: 10 }, () => [])
    const stops = seen.map(list => subscribeWindowFocus(f => list.push(f)))
    await flush()
    expect(onFocus).toHaveBeenCalledTimes(1)
    expect(isFocused).toHaveBeenCalledTimes(1)
    emit(false)
    expect(seen.every(list => list[list.length - 1] === false)).toBe(true)
    stops.slice(0, 9).forEach(stop => stop())
    expect(off).not.toHaveBeenCalled()
    stops[9]()
    expect(off).toHaveBeenCalledTimes(1)
  })
})

describe('C11: a stale attach after the connection was replaced', () => {
  it('does not store the dead subscription in the new attach\'s slot', async () => {
    const resolvers: Array<(v: unknown) => void> = []
    const detached: string[] = []
    w.gw = { request: (method: string, params: any) => (method === 'session.detach' ? (detached.push(params.subscription_id), Promise.resolve({})) : new Promise(resolve => { resolvers.push(resolve) })) }
    const watch = await import('../src/renderer/sessions/watch')
    watch.syncWatch(['x'], null) // first attach, still pending
    watch.resetWatch() // the connection is replaced
    watch.syncWatch(['x'], null) // the new attach
    resolvers[0]({ subscription_id: 'dead', messages: [] }) // the old one answers late
    await flush()
    resolvers[1]({ subscription_id: 'live', messages: [] })
    await flush()
    watch.syncWatch([], null) // the turn ends: the live subscription is let go
    expect(detached).toEqual(['live'])
    watch.resetWatch()
  })
})

describe('C14, C9: menus and dialogs', () => {
  it('the row menu and a dropdown close when the window loses focus to a canvas page', () => {
    const onClose = vi.fn()
    render(h(RowMenu, { row: row('a'), x: 10, y: 10, unread: false, open: false, onPick: () => {}, onClose }))
    fireEvent(window, new Event('blur'))
    expect(onClose).toHaveBeenCalledTimes(1)
    cleanup()
    render(h(Menu, { title: 'Model menu', children: () => h('button', { role: 'menuitem' }, 'one') }))
    fireEvent.click(screen.getByRole('button', { name: 'Model menu' }))
    expect(screen.getByRole('menu')).toBeTruthy()
    act(() => { fireEvent(window, new Event('blur')) })
    expect(screen.queryByRole('menu')).toBeNull()
  })
  it('the Delete dialog gives the focus back to where it was', () => {
    const Host = () => { const [open, setOpen] = useState(false); return h('div', null, h('button', { onClick: () => setOpen(true) }, 'trigger'), open ? h(DeleteDialog, { title: 't', busy: false, error: '', onDelete: () => {}, onKeep: () => setOpen(false) }) : null) }
    render(h(Host))
    const trigger = screen.getByRole('button', { name: 'trigger' })
    trigger.focus()
    fireEvent.click(trigger)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep it' }))
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }))
    expect(document.activeElement).toBe(trigger)
  })
  it('the palette ignores Enter during IME composition and returns the focus when it closes', () => {
    w.gw = { request: async () => ({}) }
    w.shell = {}
    Element.prototype.scrollIntoView = () => {} // jsdom has none
    const trigger = document.body.appendChild(document.createElement('button'))
    trigger.focus()
    act(() => usePalette.getState().setOpen(true))
    render(h(Palette))
    const input = screen.getByRole('textbox', { name: 'Search everything' })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(usePalette.getState().open).toBe(true) // no row ran, so it did not close
    act(() => usePalette.getState().setOpen(false))
    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })
})
