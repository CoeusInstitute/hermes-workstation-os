import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { drivable, refusal, tabLine, visibleInTag, workstationTag } from '../src/shared/canvasPilot'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')
const ev = (type: string, session_id: string | undefined, payload: Record<string, unknown> = {}) => ({ type, ...(session_id ? { session_id } : {}), payload }) as any
const flush = async () => { for (let i = 0; i < 8; i += 1) await new Promise(resolve => setTimeout(resolve, 0)) }
const row = (id: string, running = false) => ({ session_id: id, title: `Title ${id}`, source: 'gui', model: 'm', message_count: 2, running, started_at: 1 })
const turnRows = [{ role: 'user', text: 'one', row_id: 1 }, { role: 'assistant', text: 'ok', row_id: 2 }]

/** The real stores, tabs, session list and watch list over a scripted gateway; every request is recorded. */
async function world(opts: { running?: string[]; firstList?: boolean; script?: Record<string, (params: any) => unknown> } = {}) {
  vi.resetModules()
  const calls: Array<{ method: string; params: any }> = []
  const running = new Set(opts.running ?? [])
  const answers: Record<string, (params: any) => unknown> = {
    'session.transcript': () => ({ rows: turnRows }),
    'session.resume': p => ({ subscription_id: `sub-${p.session_id}`, execution_generation: 1, revision: 1, running: running.has(p.session_id) }),
    'prompt.submit': () => ({ status: 'started' }),
    ...opts.script
  }
  const storage = new Map<string, string>()
  vi.stubGlobal('window', {
    gw: { request: async (method: string, params: any) => { calls.push({ method, params }); const answer = answers[method]; return answer ? answer(params) : {} } },
    shell: { sessionCost: async () => 0, sessionFigures: async () => ({}) }, addEventListener: () => {}, dispatchEvent: () => true
  })
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) } })
  const chat = await import('../src/renderer/chat/useChat')
  const panes = await import('../src/renderer/chat/panes')
  const ctx = await import('../src/renderer/chat/ChatContext')
  const { useTabs } = await import('../src/renderer/viewport/useTabs')
  const { useSessions } = await import('../src/renderer/sessions/useSessions')
  const watch = await import('../src/renderer/sessions/watch')
  const { useGraphActivity } = await import('../src/renderer/graph/activity')
  const main = chat.useChat
  useSessions.setState({ rows: [], loading: true })
  panes.watchPanes()
  // The list's first load comes after the window is wired; `firstList: false` leaves it to the test.
  if (opts.firstList !== false) useSessions.setState({ rows: [...new Set(['a', 'b', 'c', ...running])].map(id => row(id, running.has(id))), loading: false })
  const of = (method: string) => calls.filter(c => c.method === method).map(c => c.params)
  const tabOf = (session: string) => useTabs.getState().tabs.find(t => t.kind === 'chat' && t.sessionId === session) as { id: string; sessionId: string } | undefined
  /** Opens `session` beside the right column and answers the pane's store. */
  const beside = async (session: string) => { panes.openBeside(session); await flush(); return panes.paneStore(tabOf(session)!.id) }
  return { chat, panes, ctx, useTabs, useSessions, watch, useGraphActivity, main, calls, of, tabOf, beside }
}

afterEach(() => { vi.restoreAllMocks() })

describe('rev 36 X: two conversations, each store hears only its own session', () => {
  it("a pane and the right column receive only their own session's events, including the ones that name no session", async () => {
    const w = await world({ running: ['a', 'b'] })
    await w.main.getState().open('a')
    const pane = await w.beside('b')
    expect([w.main.getState().sessionId, pane.getState().sessionId]).toEqual(['a', 'b'])
    w.panes.deliverEvent(ev('message.start', 'a'))
    w.panes.deliverEvent(ev('message.delta', 'a', { text: 'for a' }))
    expect(w.main.getState().turn.steps.length).toBeGreaterThan(0)
    expect(pane.getState().turn.steps).toHaveLength(0)
    w.panes.deliverEvent(ev('message.start', 'b'))
    w.panes.deliverEvent(ev('error', 'b', { message: 'only b failed' }))
    expect(pane.getState().turn.error).toBeTruthy()
    expect(w.main.getState().turn.error ?? null).toBeNull()
    const before = [JSON.stringify(w.main.getState().turn), JSON.stringify(pane.getState().turn)]
    for (const type of ['message.delta', 'error', 'session.info', 'message.complete', 'status.update', 'review.summary']) w.panes.deliverEvent(ev(type, undefined, { text: 'nobody' }))
    expect([JSON.stringify(w.main.getState().turn), JSON.stringify(pane.getState().turn)]).toEqual(before)
    // Hermes reclaimed b: only the pane's subscription goes.
    expect(pane.getState().subscriptionId).toBe('sub-b')
    w.panes.deliverEvent(ev('session.reclaimed', undefined, { session_id: 'b', stored_session_id: 'b' }))
    expect(pane.getState().subscriptionId).toBeNull()
    expect(w.main.getState().subscriptionId).toBe('sub-a')
  })

  it('every live store takes part in a reconnect', async () => {
    const w = await world({ running: ['a', 'b'] })
    await w.main.getState().open('a')
    const pane = await w.beside('b')
    expect(w.panes.liveStores()).toEqual([w.main, pane])
    const resumes = w.of('session.resume').length
    for (const store of w.panes.liveStores()) await store.getState().recover()
    expect(w.of('session.resume').length).toBe(resumes + 2) // one attach each, not two for the same session
    expect(w.of('session.resume').slice(-2).map(p => p.session_id).sort()).toEqual(['a', 'b'])
  })
})

describe('rev 36 X: what a pane never touches', () => {
  it("never moves the sidebar's selection, never clears the globe, never takes the canvas away", async () => {
    const w = await world()
    const select = vi.fn()
    const beginTurn = vi.fn()
    w.useSessions.setState({ select })
    w.useGraphActivity.setState({ beginTurn })
    const pane = await w.beside('b')
    await pane.getState().send('hello from the pane')
    expect(w.of('prompt.submit')).toHaveLength(1)
    expect(beginTurn).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
    // The same send from the right column does clear the globe's trace (the control: the pane's silence is not an accident).
    await w.main.getState().open('a')
    await w.main.getState().send('hello from the column')
    expect(beginTurn).toHaveBeenCalledTimes(1)
    // A file the pane's reply delivers opens behind the tab in view (green dot): the canvas stays where it is.
    const was = w.useTabs.getState().active
    w.panes.deliverEvent(ev('message.start', 'b'))
    w.panes.deliverEvent(ev('message.complete', 'b', { text: 'Done MEDIA:C:/tmp/from-pane.png' }))
    const shown = w.useTabs.getState()
    const file = shown.tabs.find(t => t.kind === 'file' && t.path === 'C:/tmp/from-pane.png')!
    expect(file).toBeTruthy()
    expect(shown.active).toBe(was)
    expect(shown.fresh[file.id]).toBe(true)
    // The right column's own delivery over the graph does take the canvas (the control); over a conversation in view it does not.
    w.useTabs.getState().activate('graph')
    w.panes.deliverEvent(ev('message.start', 'a'))
    w.panes.deliverEvent(ev('message.complete', 'a', { text: 'Done MEDIA:C:/tmp/from-column.png' }))
    const taken = w.useTabs.getState()
    expect(taken.tabs.find(t => t.id === taken.active)).toMatchObject({ kind: 'file', path: 'C:/tmp/from-column.png' })
  })

  it('never makes a session: its conversation always exists', async () => {
    const w = await world()
    const store = w.panes.paneStore('orphan')
    await expect(store.getState().send('hello')).rejects.toThrow(/not open/)
    expect(w.of('session.create')).toHaveLength(0)
    expect(store.getState().sessionId).toBeNull()
  })

  it('does not read the cost for Session metrics, which shows the right column', async () => {
    const w = await world()
    const cost = vi.fn(async () => 1)
    ;(window as any).shell.sessionCost = cost
    const pane = await w.beside('b')
    expect(cost).not.toHaveBeenCalled()
    expect(pane.getState().cost).toBeNull()
    await w.main.getState().open('a')
    await flush()
    expect(cost).toHaveBeenCalledTimes(1)
    expect(w.main.getState().cost).toBe(1)
  })

  it('a branch made in a pane opens in that pane, and the sidebar and the right column stay put', async () => {
    const w = await world({ script: { 'session.mutate': () => ({ branched_session_id: 'child', revision: 2 }) } })
    const select = vi.fn()
    await w.main.getState().open('a')
    const pane = await w.beside('b')
    w.useSessions.setState({ select })
    const out = await pane.getState().branch(pane.getState().rows[1])
    expect(out.child).toBe('child')
    await flush()
    expect(pane.getState().sessionId).toBe('child')
    expect(w.tabOf('child')).toBeTruthy()
    expect(w.tabOf('b')).toBeUndefined()
    expect(select).not.toHaveBeenCalled()
    expect(w.main.getState().sessionId).toBe('a')
    // The right column's own branch goes through the sidebar (the control).
    const own = await w.main.getState().branch(w.main.getState().rows[1])
    expect(own.child).toBe('child')
    expect(select).toHaveBeenCalledWith('child')
  })

  it('refuses a branch from the first message in a pane: there is no new conversation to open it in', async () => {
    const w = await world()
    const pane = await w.beside('b')
    await expect(pane.getState().branch(pane.getState().rows[0])).rejects.toThrow(/first message/)
    expect(w.of('session.mutate')).toHaveLength(0)
  })
})

describe("rev 36 X: one owner for each session's subscription", () => {
  it('watch list to pane: the pane takes the subscription over, and the list never detaches or attaches it again', async () => {
    const w = await world({ running: ['b'] })
    w.watch.syncWatch(['b'], null)
    await flush()
    expect(w.of('session.resume')).toHaveLength(1) // the watch list holds it
    const pane = await w.beside('b')
    expect(pane.getState().subscriptionId).toBe('sub-b')
    const attached = w.of('session.resume').length
    w.watch.syncWatch(['b'], null) // a list reload while the pane has it
    await flush()
    w.watch.syncWatch([], null) // and after its turn ended
    await flush()
    expect(w.of('session.resume')).toHaveLength(attached)
    expect(w.of('session.detach')).toEqual([])
    expect(w.watch.isWatched('b')).toBe(true)
  })

  it('pane to watch list: closing a pane whose session runs hands it over; an idle one is let go', async () => {
    const w = await world({ running: ['b'] })
    const pane = await w.beside('b')
    w.panes.deliverEvent(ev('message.start', 'b'))
    expect(pane.getState().turn.busy).toBe(true)
    w.useTabs.getState().close(w.tabOf('b')!.id)
    expect(w.of('session.detach')).toEqual([])
    expect(w.watch.useWatch.getState().turns.b?.busy).toBe(true)
    expect(w.panes.liveStores()).toEqual([w.main])
    const attached = w.of('session.resume').length
    w.watch.syncWatch(['b'], null) // the list goes on watching it on the same subscription
    await flush()
    expect(w.of('session.resume')).toHaveLength(attached)
    expect(w.of('session.detach')).toEqual([])

    const idle = await w.beside('c') // not running: nothing to hand over, the subscription is let go once
    await idle.getState().send('hi')
    w.panes.deliverEvent(ev('message.complete', 'c', { text: 'done' }))
    w.useTabs.getState().close(w.tabOf('c')!.id)
    expect(w.of('session.detach')).toEqual([{ session_id: 'c', subscription_id: 'sub-c' }])
  })

  it('right column to pane and back by Swap: nothing is detached, and no session is open in two stores', async () => {
    const w = await world({ running: ['a', 'b'] })
    await w.main.getState().open('a')
    const pane = await w.beside('b')
    w.panes.deliverEvent(ev('message.start', 'a'))
    w.panes.deliverEvent(ev('message.start', 'b'))
    const tab = w.tabOf('b')!
    w.panes.swapWithRight(tab.id)
    await flush()
    expect([w.main.getState().sessionId, pane.getState().sessionId]).toEqual(['b', 'a'])
    expect(w.useTabs.getState().tabs.find(t => t.id === tab.id)).toMatchObject({ sessionId: 'a' })
    expect(w.useSessions.getState().selected).toBe('b')
    expect(w.of('session.detach')).toEqual([])
    expect(w.main.getState().turn.busy && pane.getState().turn.busy).toBe(true) // both turns went on across the swap
    w.panes.swapWithRight(tab.id) // and back
    await flush()
    expect([w.main.getState().sessionId, pane.getState().sessionId]).toEqual(['a', 'b'])
    expect(w.of('session.detach')).toEqual([])
  })

  it("Open beside on the right column's conversation moves it: the column is left on a new conversation, and a running turn is handed over", async () => {
    const w = await world({ running: ['a'] })
    w.useSessions.getState().select('a')
    await w.main.getState().open('a')
    w.panes.deliverEvent(ev('message.start', 'a'))
    w.panes.openBeside('a')
    await flush()
    expect(w.main.getState().sessionId).toBeNull()
    expect(w.useSessions.getState().selected).toBeNull()
    const pane = w.panes.paneStore(w.tabOf('a')!.id)
    expect(pane.getState().sessionId).toBe('a')
    expect(pane.getState().turn.busy).toBe(true)
    expect(w.of('session.detach')).toEqual([])
  })

  it('opening in the right column a session that is open beside shows that canvas tab instead', async () => {
    const w = await world()
    await w.main.getState().open('a')
    w.useSessions.getState().select('a')
    const pane = await w.beside('b')
    w.useTabs.getState().activate('graph')
    expect(w.panes.routeSelection('b')).toBe(true)
    expect(w.useTabs.getState().active).toBe(w.tabOf('b')!.id)
    expect(w.useSessions.getState().selected).toBe('a')
    expect(w.panes.routeSelection('c')).toBe(false) // an ordinary session opens in the right column
    expect(pane.getState().sessionId).toBe('b')
  })

  it('a session is open in one store: a second store asking for it is refused without touching the gateway', async () => {
    const w = await world()
    await w.main.getState().open('a')
    const pane = await w.beside('b')
    const asked = w.calls.length
    await pane.getState().open('a')
    expect(pane.getState().sessionId).toBe('b')
    expect(pane.getState().error).toMatch(/already open/)
    expect(w.calls.length).toBe(asked)
    await w.main.getState().open('b')
    expect(w.main.getState().sessionId).toBe('a')
    // Once the right column lets go, the pane may have it: the owner changes, never two at once.
    await w.main.getState().open(null)
    await pane.getState().open('a')
    expect(pane.getState().sessionId).toBe('a')
  })

  it('opening beside a session that is already beside shows its tab; a session not made yet is not opened', async () => {
    const w = await world()
    await w.beside('b')
    w.useTabs.getState().activate('graph')
    w.panes.openBeside('b')
    expect(w.useTabs.getState().tabs.filter(t => t.kind === 'chat')).toHaveLength(1)
    expect(w.useTabs.getState().active).toBe(w.tabOf('b')!.id)
    w.main.setState({ sessionId: 'warm', warm: 'warm' })
    w.panes.openBeside('warm')
    expect(w.tabOf('warm')).toBeUndefined()
  })

  it('the watch list leaves a session that a pane owns alone, and a row action does not detach it', async () => {
    const w = await world({ running: ['b'] })
    await w.beside('b')
    w.watch.syncWatch(['b', 'c'], null)
    await flush()
    expect(w.of('session.resume').filter(p => p.session_id === 'b')).toHaveLength(1) // the pane's own attach only
    const { applyToSession } = await import('../src/renderer/sessions/rowActions')
    const request = (async (method: string, params: any) => window.gw.request(method, params)) as any
    await applyToSession(request, 'b', 'pin')
    expect(w.of('session.detach').filter(p => p.session_id === 'b')).toEqual([])
  })
})

describe('rev 36 X: tabs of conversations', () => {
  it('a restored tab of a session that no longer exists closes quietly; one the list still holds stays', async () => {
    const w = await world({ firstList: false })
    const kept = w.useTabs.getState().openChat('b')
    const gone = w.useTabs.getState().openChat('vanished')
    w.useSessions.setState({ rows: [row('a'), row('b')], loading: false }) // the first list after launch: `vanished` was never held
    const tabs = w.useTabs.getState().tabs
    expect(tabs.some(t => t.id === gone)).toBe(false)
    expect(tabs.some(t => t.id === kept)).toBe(true)
    // A session the list once held and then lost (deleted elsewhere) goes too.
    w.useSessions.setState({ rows: [row('a')] })
    expect(w.useTabs.getState().tabs.some(t => t.id === kept)).toBe(false)
  })

  it('the tab is saved as an id and a session id only, and there is one tab per session', async () => {
    const w = await world()
    const id = w.useTabs.getState().openChat('b')
    expect(w.useTabs.getState().openChat('b', true)).toBe(id)
    w.useTabs.getState().setChatSession(id, 'c')
    const saved = JSON.parse(localStorage.getItem('hermes-workstation:v1:tabs')!)
    expect(saved.state.tabs.find((t: any) => t.id === id)).toEqual({ id, kind: 'chat', sessionId: 'c' })
  })

  it("closing a tab releases its store: the message field it held is the right column's again", async () => {
    const w = await world()
    const pane = await w.beside('b')
    w.ctx.focusCompose(pane)
    expect(w.ctx.composesInto(pane)).toBe(true)
    expect(w.ctx.composesInto(w.main)).toBe(false)
    w.useTabs.getState().close(w.tabOf('b')!.id)
    expect(w.ctx.composesInto(w.main)).toBe(true)
    expect(w.panes.liveStores()).toEqual([w.main])
  })
})

describe('rev 36 X: the plumbing the other canvas tabs have', () => {
  it('the chat kind is named in the prompt tag, never driven, never opened by a caller', () => {
    expect(visibleInTag('chat')).toBe(true)
    expect(drivable('chat')).toBe(false)
    expect(tabLine({ id: 'c1', n: 3, kind: 'chat', title: 'Conversation', active: false })).toBe('3 chat')
    expect(workstationTag([{ id: 'c1', n: 2, kind: 'chat', title: 'Conversation', active: true }], [])).toContain('2 chat (in view)')
    for (const foreground of [true, false]) expect(refusal({ kind: 'chat', owner: undefined }, { session: 's', foreground }, undefined, 0)).toMatch(/cannot be driven/)
    const host = read('src/renderer/viewport/bridgeHost.ts')
    expect(host).toMatch(/tab\.kind === 'artifacts' \|\| tab\.kind === 'project' \|\| tab\.kind === 'chat'/) // read answers with a note only
    expect(host).not.toMatch(/kind === 'chat'\) \{\s*id = /) // `open` has no branch for it: it ends in the refusal
    expect(host).toMatch(/open needs kind mail with account/)
    expect(read('cli/canvas.mjs')).toMatch(/low === 'chat'\) fail\(/)
    expect(read('src/renderer/viewport/useTabs.ts')).toMatch(/isAgentTab = \(tab: \{ kind: string \}\): boolean => tab\.kind === 'web'/)
  })

  it("the window draws it: an icon, the session's own title, and the pane in the canvas", () => {
    const view = read('src/renderer/viewport/Viewport.tsx')
    expect(view).toMatch(/tab\.kind === 'chat' \? \(mounted\(tab\.id\) \? <ChatPane tab=\{tab\} active=\{tab\.id === active\} \/> : null\)/)
    expect(view).toMatch(/tab\.kind === 'chat' \? <ChatTabLabel tab=\{tab\} \/>/)
    expect(view).toMatch(/tab\.kind === 'chat' \? <MessageSquare /)
  })

  it('Open beside is in the row menu, on a conversation tab (hover, focus, Shift+Enter) and on Ctrl+\\', () => {
    expect(read('src/renderer/sessions/rowActions.ts')).toContain("{ action: 'beside', label: 'Open beside' }")
    expect(read('src/renderer/sessions/RowMenu.tsx')).toContain('beside: Columns2')
    const tabs = read('src/renderer/sessions/SessionTabs.tsx')
    expect(tabs).toContain("e.key === 'Enter' && e.shiftKey && id !== null) { e.preventDefault(); openBeside(id) }")
    expect(tabs).toContain('group-focus-within/tab:opacity-100 group-hover/tab:opacity-100')
    expect(read('src/renderer/App.tsx')).toContain("if (event.key === '\\\\') { const open = useChat.getState().sessionId; if (open) { event.preventDefault(); openBeside(open) } }")
  })

  it('the window feeds every store: events, the list, a reconnect, the window closing, the selection', () => {
    const app = read('src/renderer/App.tsx')
    expect(app).toContain('deliverEvent(ev)')
    expect(app).not.toMatch(/useChat\.getState\(\)\.onEvent\(/)
    expect(app).toContain('for (const store of liveStores()) store.getState().watch()')
    expect(app).toContain('for (const store of liveStores()) void store.getState().recover()')
    // Unused warm sessions sync to main so `win.on('closed')` deletes them reliably only after dirty-close confirmation.
    expect(app).toContain('window.shell.setWarmSessions?.(list)')
    expect(read('src/main/index.ts')).toContain("ipcMain.on('tabs:warm-sessions'")
    expect(app).toContain('if (!routeSelection(state.selected)) void useChat.getState().open(state.selected)')
    expect(app).toContain('useEffect(() => watchPanes(), [])')
  })

  it("every component that draws a conversation reads its store from the context, and the right column's still renders the default", () => {
    for (const file of ['Composer.tsx', 'Transcript.tsx', 'ModelMenus.tsx']) {
      const src = read(`src/renderer/chat/${file}`)
      expect(src, file).not.toMatch(/import \{[^}]*\buseChat\b[^}]*\} from '\.\/useChat'/) // nothing reads the right column's store by name
      for (const part of src.split(/\n(?=(?:export )?function )/)) {
        if (/\buseChat(\(|\.getState)/.test(part)) expect(part, `${file}: ${part.split('\n')[0]}`).toContain('const useChat = useChatStore()')
      }
    }
    expect(read('src/renderer/App.tsx')).toContain('<Transcript />') // no prop: the default context is the right column's store
    expect(read('src/renderer/chat/ChatContext.ts')).toContain('createContext<ChatStore>(useChat)')
  })

  it("the standing-work strip of a pane reads the pane's store too (the lines StandingWork.tsx needs)", () => {
    const src = read('src/renderer/chat/StandingWork.tsx')
    expect(src).toContain("import { useChatStore } from './ChatContext'")
    expect(src).not.toMatch(/import \{ useChat \} from '\.\/useChat'/)
    expect(src).toContain('const useChat = useChatStore()')
  })

  it("the pane keeps the right column's voice out: Read replies aloud and Conversation, and no focus grab", () => {
    const composer = read('src/renderer/chat/Composer.tsx')
    expect(composer).toContain('const talk = useVoice(words => submit(words), setFailed, Boolean(pane))') // called on every render (rules of hooks); `inert` there
    expect(read('src/renderer/chat/useVoice.ts')).toContain('if (inert || !prefs.conversation) return')
    expect(composer).toMatch(/\{pane \? null : \(?\s*<>/)
    expect(composer).toContain('if (pane) return')
    expect(composer).toContain('if (dialogOpen()) return') // any dialog that holds the app; one parked on another screen does not (revision 120)
    expect(composer).toContain('if (!composesInto(useChat)) return')
    expect(composer).toContain('onFocus={() => focusCompose(useChat)}')
    const paneView = read('src/renderer/chat/ChatPane.tsx')
    expect(paneView).toContain('<Composer pane />')
    expect(paneView).toContain('max-w-[900px]')
    expect(paneView).toContain('flex h-9 shrink-0')
  })
})
