// @vitest-environment jsdom
// Audit 36, lane D: the session list, the conversation tab strip and the shell. DOM environment so the components themselves are driven.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { createElement as h, forwardRef, useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { focusCompose, releaseCompose } from '../src/renderer/chat/ChatContext'
import { paneStore } from '../src/renderer/chat/panes'
import { useChat } from '../src/renderer/chat/useChat'
import { copyConversation, copyTarget } from '../src/renderer/palette/Palette'
import { RowMenu } from '../src/renderer/sessions/RowMenu'
import { seenNow, type SessionRow, unreadOf } from '../src/renderer/sessions/groupSessions'
import { SessionTabs } from '../src/renderer/sessions/SessionTabs'
import { useOpenTabs } from '../src/renderer/sessions/openTabs'
import { useSessions } from '../src/renderer/sessions/useSessions'
import { askingNow } from '../src/renderer/sessions/Sidebar'
import { AppShell } from '../src/renderer/shell/AppShell'
import { watchNotifications } from '../src/renderer/shell/notifications'
import { useTabs } from '../src/renderer/viewport/useTabs'

// The library's server build (what vitest resolves) has no layout, so a stand-in that reports a collapsed right column when asked.
const panels = vi.hoisted(() => ({ collapsed: false }))
vi.mock('react-resizable-panels', () => ({
  PanelGroup: (p: any) => h('div', null, p.children),
  PanelResizeHandle: (p: any) => h('div', null, p.children),
  Panel: forwardRef((p: any, _ref) => { useEffect(() => { if (p.id === 'right' && panels.collapsed) p.onCollapse?.() }, []); return h('div', null, p.children) })
}))

const src = (path: string) => readFileSync(path, 'utf8')
const row = (id: string, more: Partial<SessionRow> = {}) => ({ session_id: id, title: `Title ${id}`, message_count: 4, started_at: 1, ...more }) as SessionRow
const w = window as any

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('D3: the window buttons are always on screen', () => {
  it('collapsing the right column puts the corner strip on screen, and expanding it takes it away', async () => {
    const shell = () => render(h(AppShell, { left: h('p', null, 'L'), center: h('p', null, 'C'), right: h('p', null, 'R'), corner: h('button', { type: 'button' }, 'win') }))
    panels.collapsed = true
    shell()
    const strip = (await screen.findByRole('button', { name: 'win' })).parentElement!
    expect(strip.className).toContain('h-[37px]') // the header's own row and height
    expect(strip.className).toContain('no-drag')
    cleanup()
    panels.collapsed = false
    shell()
    expect(screen.queryByRole('button', { name: 'win' })).toBeNull() // expanded, they sit in the column's own header
  })

  it('the header with the buttons is outside every boundary that can replace the column, and the three parts have their own', () => {
    const app = src('src/renderer/App.tsx')
    expect(app).toContain('right={<ContextColumn />}')
    expect(app).toContain('corner={<WindowButtons />}')
    expect(app).not.toMatch(/<ErrorBoundary name="Conversation"><ContextColumn/)
    for (const part of ['<StatusBlock />', '<Transcript />', '<Composer />']) expect(app).toMatch(new RegExp(`<ErrorBoundary [^>]*>${part}</ErrorBoundary>`))
    const column = app.slice(app.indexOf('function ContextColumn'), app.indexOf('export function App'))
    expect(column.indexOf('<WindowButtons />')).toBeLessThan(column.indexOf('<ErrorBoundary')) // the buttons come before any boundary of the column
  })
})

describe('D1: a conversation open beside is not unread while it is read', () => {
  const rows = [row('a', { message_count: 6 }), row('b', { message_count: 9 }), row('c', { message_count: 3 })]
  it('what is open in either place counts as seen, and is never unread', () => {
    const seen = { a: 5, b: 5, c: 3 }
    expect(unreadOf(rows, seen, new Set(['a']))).toEqual(new Set(['b'])) // only the open one: b (open beside) shows as unread: the defect
    expect(unreadOf(rows, seen, new Set(['a', 'b']))).toEqual(new Set())
    expect(seenNow(rows, seen, new Set(['a', 'b']))).toEqual({ a: 6, b: 9, c: 3 })
    expect(seenNow(rows, { a: 6, b: 9, c: 3 }, new Set(['a', 'b']))).toBeNull() // nothing new to write
  })
  it('the sidebar builds that set from the chat tabs of the canvas', () => {
    const sidebar = src('src/renderer/sessions/Sidebar.tsx')
    expect(sidebar).toContain("t.kind === 'chat' && (s.active === t.id || s.out[t.id]) ? [t.sessionId] : []")
    expect(sidebar).toContain('seenNow(rows, seen, viewing, truncated)')
    expect(sidebar).toContain('unreadOf(rows, seen, viewing)')
  })
})

describe('D2: the tab strip steps past, and closes next to, a conversation open beside', () => {
  beforeEach(() => {
    w.viewportKeys = { onShortcut: () => () => {} }
    Element.prototype.scrollIntoView = () => {} // jsdom has none
    useOpenTabs.getState().set(['a', 'b', 'c'])
    useSessions.setState({ rows: ['a', 'b', 'c'].map(id => row(id)), selected: 'a', loading: false, error: null })
    useTabs.setState({ tabs: [], active: '' } as never)
    useTabs.getState().openChat('b') // b is open beside
  })
  it('Ctrl+Tab goes from a to c', () => {
    render(h(SessionTabs))
    fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true })
    expect(useSessions.getState().selected).toBe('c')
  })
  it('closing the open tab next to it opens c, not b', () => {
    render(h(SessionTabs))
    fireEvent.click(screen.getByRole('button', { name: 'Close Title a' }))
    expect(useSessions.getState().selected).toBe('c')
    expect(useOpenTabs.getState().ids).toEqual(['b', 'c'])
  })
})

describe('D4: the row menu keeps the focus where it was put', () => {
  it('a re-render with a new onClose leaves the focus on the item arrowed to; an outside click reaches the latest onClose', () => {
    const props = { row: row('a'), x: 10, y: 10, unread: false, open: false, onPick: () => {} }
    const first = vi.fn()
    const later = vi.fn()
    const { rerender } = render(h(RowMenu, { ...props, onClose: first }))
    const items = screen.getAllByRole('menuitem')
    expect(document.activeElement).toBe(items[0])
    items[2].focus() // arrowed down to the third
    rerender(h(RowMenu, { ...props, onClose: later })) // the list reloaded: a new function every render
    expect(document.activeElement).toBe(screen.getAllByRole('menuitem')[2])
    fireEvent.mouseDown(document.body)
    expect(later).toHaveBeenCalledTimes(1)
    expect(first).not.toHaveBeenCalled()
  })
})

describe('D5, D7, S-9: the list (source pinned: the Sidebar is too large to draw here)', () => {
  const sidebar = src('src/renderer/sessions/Sidebar.tsx')
  it('D5: Alt+Down steps within the rows that are drawn', () => {
    expect(sidebar).toContain('stepTarget(capRows(group.rows, unfolded.has(group.key)).map(r => r.session_id), id, dir)')
  })
  it('D7: archive or delete reads the selection after the awaits', () => {
    const actions = src('src/renderer/sessions/sessionActions.tsx')
    expect(sidebar).toContain('await mutateSession(r, action, title)')
    expect(actions).toContain("(action === 'archive' || action === 'delete') && useSessions.getState().selected === row.session_id")
  })
  it("S-9: a row of a conversation open beside takes its orb from the pane's store", () => {
    expect(sidebar).toContain("const side = (tab ? paneStore(tab) : useChat)(s => (tab ? orbKey(s.turn, s.turn.busy) : ''))")
    expect(sidebar).toContain('(own || side || watched).split')
  })
})

describe('D8: Needs you sees a question waiting in a conversation open beside', () => {
  it('reads the prompt of the pane store', () => {
    const store = paneStore('d8-pane')
    store.setState({ sessionId: 'p1' })
    expect(askingNow()).toBe('')
    store.setState({ turn: { ...store.getState().turn, prompt: { kind: 'clarify', promptId: 'x', generation: 1, question: 'which?', choices: [] } as never } })
    expect(askingNow().split('\n')).toEqual(['p1'])
    expect(src('src/renderer/sessions/Sidebar.tsx')).toContain('useSyncExternalStore(subscribeStores, askingNow)')
  })
})

describe('D6: a scheduled-job notice waits for the window to be out of sight', () => {
  const job = (status: string) => ({ job_id: 'j', name: 'Nightly', schedule: '0 3 * * *', enabled: true, last_status: status, last_run_at: status })
  async function run(hidden: boolean) {
    const notify = vi.fn(async () => {})
    let handler: (ev: any) => void = () => {}
    let jobs = [job('t0')]
    w.gw = { onEvent: (fn: typeof handler) => { handler = fn; return () => {} }, onStatus: () => () => {}, request: async () => ({ jobs }) }
    w.shell = { notify }
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
    const off = watchNotifications()
    await new Promise(r => setTimeout(r, 0)) // the first list: what is already known
    jobs = [job('t1')] // the job ran again
    handler({ type: 'cron.changed' })
    await new Promise(r => setTimeout(r, 0))
    off()
    return notify
  }
  it('says nothing while the window is in view, and says it while it is not', async () => {
    expect(await run(false)).not.toHaveBeenCalled()
    expect(await run(true)).toHaveBeenCalledTimes(1)
  })
})

describe('D9: Copy this conversation copies the conversation whose message field had focus', () => {
  afterEach(() => { releaseCompose(paneStore('d9-pane')) })
  it('names the pane when its field had the focus, else the right column', async () => {
    useChat.setState({ sessionId: 'right' })
    const pane = paneStore('d9-pane')
    pane.setState({ sessionId: 'beside' })
    expect(copyTarget()).toBe('right')
    focusCompose(pane)
    expect(copyTarget()).toBe('beside')
    const asked: string[] = []
    const copied: string[] = []
    w.gw = { request: async (_m: string, p: any) => { asked.push(p.session_id); return { rows: [{ role: 'user', text: 'hello' }, { role: 'assistant', text: 'hi' }] } } }
    w.shell = { copy: async (text: string) => { copied.push(text); return true } }
    await copyConversation()
    expect(asked).toEqual(['beside'])
    expect(copied[0]).toContain('hi')
    expect(src('src/renderer/palette/Palette.tsx')).toContain('copies "${sessionTitle(rows, target)}"') // the detail line says which
  })
})

describe('S-4 and S-6: sizes and contrast', () => {
  it("S-4: a conversation tab's Open beside and Close controls are 18 px", () => {
    const tabs = src('src/renderer/sessions/SessionTabs.tsx')
    expect(tabs.match(/h-\[18px\] min-w-\[18px\]/g)).toHaveLength(2)
    expect(tabs).not.toMatch(/btn-quiet flex h-4 /)
    expect(tabs).toContain('<div className="flex h-9" role="tablist"') // the strip stays 36 px
  })
  it("S-6: the current value of a Filter fold row is text-tx2", () => {
    expect(src('src/renderer/sessions/Sidebar.tsx')).toContain('<span className="max-w-24 truncate text-xs text-tx2">{value}</span>')
  })
})
