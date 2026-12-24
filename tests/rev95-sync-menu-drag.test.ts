import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { explain } from '../src/renderer/chat/history'
import { effortsFor, type GwProvider } from '../src/renderer/chat/models'
import { parseStanding, standingRows } from '../src/renderer/chat/standing'
import { pageMenuModel, type PageMenuPayload } from '../src/shared/pageMenu'
import { clearPageMenus, executePageMenuAction, recordPageMenu, setPageMenuPresenter } from '../src/main/pageMenu'
import { pickDropTargetWindow } from '../src/shared/popout'
import { registerTabDragIpc, type AppWindowLike } from '../src/main/tabDrag'

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8')

afterEach(() => {
  setPageMenuPresenter(null)
  clearPageMenus()
})

describe('rev 95, upstream Hermes v1.0.3+ parity & stability', () => {
  it('offers persistent reasoning ONLY when capabilities.persistent_reasoning is true (including -900k fallback)', () => {
    const provider: GwProvider = {
      slug: 'openai',
      name: 'OpenAI',
      models: ['gpt-6.3-astra', 'gpt-6.3-astra-900k', 'gpt-5'],
      capabilities: {
        'gpt-6.3-astra': { reasoning: true, reasoning_efforts: ['low', 'medium', 'high', 'max'], persistent_reasoning: true },
        'gpt-5': { reasoning: true, reasoning_efforts: ['low', 'medium', 'high'] }
      }
    }
    expect(effortsFor('gpt-6.3-astra', provider, null)).toEqual(['low', 'medium', 'high', 'max', 'persistent'])
    expect(effortsFor('gpt-6.3-astra-900k', provider, null)).toEqual(['low', 'medium', 'high', 'max', 'persistent'])
    expect(effortsFor('gpt-5', provider, null)).toEqual(['low', 'medium', 'high'])
  })

  it('translates gateway transport failures (including IPC-wrapped errors) into plain-language copy without overriding structured refusals', () => {
    expect(explain(new Error("Error invoking remote method 'gw:request': Error: request timed out after 120s: prompt.submit")).message)
      .toContain('still busy and did not reply in time')
    expect(explain(new Error('gateway restarting')).message).toContain('restarting')
    expect(explain(new Error('WebSocket closed before response')).message).toContain('dropped')
    expect(explain(new Error('Could not connect to Hermes gateway')).message).toContain('Could not reach Hermes')
    const structured = Object.assign(new Error('raw'), { data: { reason: 'session_busy' } })
    expect(explain(structured).message).toContain('still running')
  })

  it('gives budget-exhausted goals a Continue +N button and done goals a one-click Dismiss button', () => {
    const make = (goalPatch: Record<string, unknown>) =>
      standingRows(parseStanding({ goal: { title: 'Ship parity', status: 'paused', turns_used: 50, max_turns: 50, subgoals: [], contract: {}, gates: [], ...goalPatch }, loop: null, heartbeat: null }), 0)[0]

    const exhausted = make({ status: 'paused', turns_used: 50, max_turns: 50 })
    expect(exhausted.alert).toBe(true)
    expect(exhausted.controls[0].label).toBe('Continue +50')
    expect(exhausted.controls[0].tip).toContain('50 more turns')
    expect(exhausted.controls[1].confirm).toBe(true)

    const done = make({ status: 'done', turns_used: 12, max_turns: 50 })
    expect(done.controls).toHaveLength(1)
    expect(done.controls[0]).toMatchObject({ action: 'goal.clear', label: 'Dismiss goal', confirm: false })
  })

  it('wires replySurface desktop, prompt.suggestion, media.attach, and ApplicationMenu cleanup', () => {
    expect(readSrc('src/main/gateway.ts')).toContain("replySurface: 'desktop'")
    expect(readSrc('src/shared/used-contract.ts')).toContain("'prompt.suggestion'")
    expect(readSrc('src/shared/used-contract.ts')).toContain("'media.attach'")
    const main = readSrc('src/main/index.ts')
    expect(main).toContain("if (process.platform !== 'darwin') Menu.setApplicationMenu(null)")
    expect(main).toContain('pageMenuPopup.destroy()')
  })
})

describe('rev 95, zero-blur page menu, edit-delete, and clipboard sync', () => {
  const base: PageMenuPayload = {
    x: 20, y: 30, contentsId: 9, linkURL: '', linkText: '', srcURL: '', mediaType: 'none', selectionText: '',
    isEditable: true, misspelledWord: 'recieve', suggestions: ['receive'],
    editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true, canDelete: true },
    canGoBack: false, canGoForward: false
  }

  it('adds edit-delete only when editFlags.canDelete is true and executes contents.delete()', () => {
    const withDel = pageMenuModel(base)
    expect(withDel[1].map(i => i.id)).toEqual(['edit-cut', 'edit-copy', 'edit-paste', 'edit-delete', 'edit-select-all'])
    const withoutDel = pageMenuModel({ ...base, editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true } })
    expect(withoutDel[1].map(i => i.id)).toEqual(['edit-cut', 'edit-copy', 'edit-paste', 'edit-select-all'])

    const presented: PageMenuPayload[] = []
    setPageMenuPresenter((_host, _guest, payload) => presented.push(payload))
    const host = { send: vi.fn() }
    const guest = {
      id: 9,
      navigationHistory: { canGoBack: () => false, canGoForward: () => false, goBack: vi.fn(), goForward: vi.fn() },
      replaceMisspelling: vi.fn(),
      cut: vi.fn(), copy: vi.fn(), paste: vi.fn(), delete: vi.fn(), selectAll: vi.fn(),
      copyImageAt: vi.fn(), downloadURL: vi.fn(), reload: vi.fn(), getURL: () => 'https://x.com/home'
    }
    recordPageMenu({ webContents: host }, guest as never, {
      x: 20, y: 30, linkURL: '', linkText: '', srcURL: '', mediaType: 'none', selectionText: 'recieve',
      isEditable: true, misspelledWord: 'recieve', dictionarySuggestions: ['receive'],
      editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true, canDelete: true }
    })
    expect(presented).toHaveLength(1)
    expect(host.send).not.toHaveBeenCalled()

    const onClipboard = vi.fn()
    const deps = { clipboard: { writeText: vi.fn() }, learnWord: vi.fn(), onClipboard }
    expect(executePageMenuAction(host as never, guest as never, 'spell-replace:0', deps)).toBe(true)
    expect(guest.replaceMisspelling).toHaveBeenCalledWith('receive')
    expect(executePageMenuAction(host as never, guest as never, 'edit-delete', deps)).toBe(true)
    expect(guest.delete).toHaveBeenCalledTimes(1)
    expect(executePageMenuAction(host as never, guest as never, 'edit-copy', deps)).toBe(true)
    expect(guest.copy).toHaveBeenCalledTimes(1)
    expect(onClipboard).toHaveBeenCalledTimes(1)
    expect(() => executePageMenuAction(host as never, guest as never, 'bogus', deps)).toThrow('unknown page menu action')
  })
})

describe('rev 95, cross-window tab drag & merge (Popout <-> Popout, Canvas <-> Popout)', () => {
  const mkWin = (id: number, bounds: { x: number; y: number; width: number; height: number }, opts: { visible?: boolean; minimized?: boolean } = {}) => {
    const sent: Array<[string, unknown]> = []
    const wc = { id, send: (ch: string, val: unknown) => sent.push([ch, val]), isDestroyed: () => false, once: vi.fn() }
    const win: AppWindowLike = {
      webContents: wc,
      isDestroyed: () => false,
      isVisible: () => opts.visible ?? true,
      isMinimized: () => opts.minimized ?? false,
      getBounds: () => bounds,
      restore: vi.fn(),
      focus: vi.fn(),
      setPosition: vi.fn()
    }
    return { win, wc, sent }
  }

  const setup = () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const ipc = { handle: (ch: string, fn: (event: unknown, ...args: unknown[]) => unknown) => { handlers.set(ch, fn) } }
    const canvas = mkWin(1, { x: 0, y: 0, width: 1200, height: 900 })
    const pop1 = mkWin(2, { x: 1300, y: 0, width: 800, height: 700 })
    const pop2 = mkWin(3, { x: 1500, y: 100, width: 800, height: 700 })
    const appSenders = new Set<unknown>([canvas.wc, pop1.wc, pop2.wc])
    let cursor = { x: 1600, y: 300 }
    const opened: Array<{ tab: unknown; at: { x: number; y: number } }> = []
    const mergedToPopout: Array<{ slot: string; id?: string }> = []
    const focusTimes = new Map<AppWindowLike, number>([[canvas.win, 1], [pop1.win, 2], [pop2.win, 3]])

    registerTabDragIpc(ipc as never, {
      isAppWindow: c => appSenders.has(c),
      windowOf: c => [canvas.win, pop1.win, pop2.win].find(w => w.webContents === c) ?? null,
      allWindows: () => [
        { window: canvas.win, focusedAt: focusTimes.get(canvas.win) ?? 0, slot: null },
        { window: pop1.win, focusedAt: focusTimes.get(pop1.win) ?? 0, slot: '1' },
        { window: pop2.win, focusedAt: focusTimes.get(pop2.win) ?? 0, slot: '2' }
      ],
      cursorPoint: () => cursor,
      openNewPopout: (tab, at) => { opened.push({ tab, at }); return true },
      clampPosition: p => p,
      onMergedToPopout: (slot, tab) => mergedToPopout.push({ slot, id: tab.id })
    })
    const invoke = (ch: string, sender: unknown, ...args: unknown[]) => handlers.get(ch)!({ sender }, ...args)
    return { canvas, pop1, pop2, invoke, setCursor: (p: { x: number; y: number }) => { cursor = p }, opened, mergedToPopout, focusTimes }
  }

  const TAB_ID = '11111111-2222-4333-8444-555555555555'
  const TAB = { kind: 'web' as const, url: 'https://x.com/home', title: 'X', id: TAB_ID }

  it('pickDropTargetWindow chooses the topmost visible non-minimized window containing the cursor', () => {
    expect(pickDropTargetWindow({ x: 1550, y: 200 }, [
      { window: 'back', bounds: { x: 1300, y: 0, width: 800, height: 700 }, focusedAt: 2, visible: true, minimized: false },
      { window: 'front', bounds: { x: 1500, y: 100, width: 800, height: 700 }, focusedAt: 5, visible: true, minimized: false },
      { window: 'min', bounds: { x: 1500, y: 100, width: 800, height: 700 }, focusedAt: 9, visible: true, minimized: true }
    ])).toBe('front')
    expect(pickDropTargetWindow({ x: 3000, y: 3000 }, [
      { window: 'back', bounds: { x: 0, y: 0, width: 800, height: 700 }, focusedAt: 2, visible: true, minimized: false }
    ])).toBeNull()
  })

  it('Popout 1 -> Popout 2 via strip drop (claimDrop) notifies Popout 1, focuses Popout 2, and avoids double transfer on dragend', () => {
    const t = setup()
    expect(t.invoke('popout:drag-start', t.pop1.wc, TAB)).toBe(true)
    const claimed = t.invoke('popout:claim-drop', t.pop2.wc, TAB_ID, 2) as { ok: boolean; tab?: { url?: string }; insertIndex?: number }
    expect(claimed.ok).toBe(true)
    expect(claimed.tab?.url).toBe('https://x.com/home')
    expect(claimed.insertIndex).toBe(2)
    expect(t.pop1.sent).toEqual([['popout:tab-transferred', { tabId: TAB_ID }]])
    expect(t.pop2.win.focus).toHaveBeenCalledTimes(1)
    expect(t.mergedToPopout).toEqual([{ slot: '2', id: TAB_ID }])
    // Source's dragend fires right after claimDrop: must return 'claimed' and NOT re-merge or open a duplicate window.
    expect(t.invoke('popout:drop-at', t.pop1.wc, TAB, { outside: true, singleTabPopout: true })).toEqual({ outcome: 'claimed' })
    expect(t.pop2.sent).toHaveLength(0)
    expect(t.opened).toHaveLength(0)
  })

  it('Popout 1 -> Popout 2 and Popout 2 -> Canvas and Canvas -> Popout 1 via dropAt over window body', () => {
    const t = setup()
    // Popout 1 -> Popout 2 body
    t.setCursor({ x: 1800, y: 400 })
    expect(t.invoke('popout:drop-at', t.pop1.wc, TAB, { outside: true, singleTabPopout: true })).toEqual({ outcome: 'merged' })
    expect(t.pop2.sent).toEqual([['popout:receive-tab', { tab: TAB }]])
    expect(t.pop2.win.focus).toHaveBeenCalledTimes(1)

    // Popout 2 -> Workstation Canvas body
    t.setCursor({ x: 500, y: 400 })
    expect(t.invoke('popout:drop-at', t.pop2.wc, TAB, { outside: true, singleTabPopout: true })).toEqual({ outcome: 'merged' })
    expect(t.canvas.sent).toEqual([['popout:receive-tab', { tab: TAB }]])
    expect(t.canvas.win.focus).toHaveBeenCalledTimes(1)

    // Workstation Canvas -> Popout 1 body (cursor only inside pop1, outside pop2)
    t.setCursor({ x: 1350, y: 50 })
    expect(t.invoke('popout:drop-at', t.canvas.wc, TAB, { outside: true, singleTabPopout: false })).toEqual({ outcome: 'merged' })
    expect(t.pop1.sent).toEqual([['popout:receive-tab', { tab: TAB }]])
  })

  it('repositions a single-tab popout on empty desktop without reopening, and pops out a canvas tab on empty desktop', () => {
    const t = setup()
    t.setCursor({ x: 2600, y: 400 })
    expect(t.invoke('popout:drop-at', t.pop1.wc, TAB, { outside: true, singleTabPopout: true })).toEqual({ outcome: 'moved' })
    expect(t.pop1.win.setPosition).toHaveBeenCalledWith(2480, 382)
    expect(t.opened).toHaveLength(0)

    expect(t.invoke('popout:drop-at', t.canvas.wc, TAB, { outside: true, singleTabPopout: false })).toEqual({ outcome: 'opened' })
    expect(t.opened).toHaveLength(1)
  })

  it('a tab let go over its own window gets a new one there; a popout behind that window takes nothing', () => {
    const t = setup()
    t.setCursor({ x: 1350, y: 50 }) // where pop1 stands
    expect(t.invoke('popout:drop-at', t.canvas.wc, TAB, { outside: true, above: true, singleTabPopout: false })).toEqual({ outcome: 'opened' })
    expect(t.pop1.sent).toEqual([])
  })

  it('enforces trust boundaries: rejects non-app senders, self-claims, and file:// tabs', () => {
    const t = setup()
    const rogue = { id: 99, send: vi.fn(), isDestroyed: () => false, once: vi.fn() }
    expect(() => t.invoke('popout:drag-start', rogue, TAB)).toThrow('workstation window only')
    expect(() => t.invoke('popout:claim-drop', rogue, TAB_ID)).toThrow('workstation window only')
    expect(() => t.invoke('popout:drop-at', rogue, TAB)).toThrow('workstation window only')

    expect(t.invoke('popout:drag-start', t.pop1.wc, { kind: 'web', url: 'file:///C:/Windows/win.ini' })).toBe(false)
    expect(t.invoke('popout:drag-start', t.pop1.wc, TAB)).toBe(true)
    expect(t.invoke('popout:claim-drop', t.pop1.wc, TAB_ID)).toEqual({ ok: false }) // cannot claim own drag
    expect(t.invoke('popout:claim-drop', t.pop2.wc, 'wrong-id')).toEqual({ ok: false })
  })
})
