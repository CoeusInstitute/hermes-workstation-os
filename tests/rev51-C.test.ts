import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { recordPageMenu, registerPageMenuIpc } from '../src/main/pageMenu'
import { createPopouts, type PopoutSlots } from '../src/main/popouts'
import { cleanDockItem, cleanPopoutTab, freeSlot, isSlot, MAX_POPOUTS } from '../src/shared/popout'
import { dropIndex } from '../src/renderer/viewport/useTabs'

const read = (path: string) => readFileSync(path, 'utf8')

describe('revision 51: what may travel between the canvas and a browser window', () => {
  it('a tab is reduced to a web address or a mailbox', () => {
    expect(cleanPopoutTab({ kind: 'web', url: 'https://example.com/a', title: 'A', favicon: 'https://example.com/i.png', id: 'x', extra: 1 })).toEqual({ kind: 'web', url: 'https://example.com/a', title: 'A', favicon: 'https://example.com/i.png' })
    expect(cleanPopoutTab({ kind: 'web', url: 'about:blank' })).toEqual({ kind: 'web', url: 'about:blank' })
    expect(cleanPopoutTab({ kind: 'mail', account: 'gmail', url: 'https://mail.google.com/mail/u/0/' })).toEqual({ kind: 'mail', account: 'gmail', url: 'https://mail.google.com/mail/u/0/' })
  })
  it('refuses a file address, a script address, another kind of tab and an unknown mailbox', () => {
    expect(cleanPopoutTab({ kind: 'web', url: 'file:///C:/Users/x/secret.html' })).toBeNull()
    expect(cleanPopoutTab({ kind: 'web', url: 'javascript:alert(1)' })).toBeNull()
    expect(cleanPopoutTab({ kind: 'web', url: 'https://a.example/' + 'x'.repeat(9000) })).toBeNull()
    expect(cleanPopoutTab({ kind: 'terminal', n: 1 })).toBeNull()
    expect(cleanPopoutTab({ kind: 'settings' })).toBeNull()
    expect(cleanPopoutTab({ kind: 'mail', account: 'yahoo' })).toBeNull()
    expect(cleanPopoutTab(null)).toBeNull()
    expect(cleanPopoutTab('https://example.com')).toBeNull()
  })
  it('a data: icon never travels; a long title is cut', () => {
    expect(cleanPopoutTab({ kind: 'web', url: 'https://a.example/', favicon: 'data:image/png;base64,AAAA', title: 't'.repeat(900) })).toEqual({ kind: 'web', url: 'https://a.example/', title: 't'.repeat(300) })
  })
  it('a browser window may hand back a tab or a file by its full Windows path, nothing else', () => {
    expect(cleanDockItem({ kind: 'file', path: 'C:\\Users\\user\\Downloads\\a.pdf' })).toEqual({ kind: 'file', path: 'C:\\Users\\user\\Downloads\\a.pdf' })
    expect(cleanDockItem({ kind: 'file', path: '\\\\server\\share\\a.pdf' })).toBeNull() // a network path would start a sign-in
    expect(cleanDockItem({ kind: 'file', path: '../a' })).toBeNull()
    expect(cleanDockItem({ kind: 'web', url: 'https://example.com/' })).toEqual({ kind: 'web', url: 'https://example.com/' })
    expect(cleanDockItem({ kind: 'settings' })).toBeNull()
  })
  it('slots are 1 to 8, the first free one is taken', () => {
    expect(freeSlot([])).toBe('1')
    expect(freeSlot(['1', '3'])).toBe('2')
    expect(freeSlot(Array.from({ length: MAX_POPOUTS }, (_, i) => String(i + 1)))).toBeNull()
    expect(isSlot('8')).toBe(true)
    for (const bad of ['0', '9', '12', 'a', '', null, 3]) expect(isSlot(bad)).toBe(false)
  })
})

describe('revision 51: browser windows of their own in main', () => {
  const setup = (initial: PopoutSlots = {}) => {
    let file: PopoutSlots = structuredClone(initial)
    const made: Array<{ slot: string; win: any; query: Record<string, string>; at: unknown; saved: unknown }> = []
    const popouts = createPopouts({
      read: () => structuredClone(file),
      write: slots => { file = structuredClone(slots) },
      create: (slot, saved, at, restored) => {
        const win: any = new EventEmitter()
        win.restored = restored
        win.webContents = { id: 100 + made.length }
        win.destroyed = false
        win.isDestroyed = () => win.destroyed
        win.getNormalBounds = () => ({ x: 10, y: 20, width: 900, height: 700 })
        win.isMaximized = () => false
        win.close = () => { win.emit('close'); win.destroyed = true; win.emit('closed') }
        made.push({ slot, win, query: {}, at, saved })
        return win
      },
      load: (win, query) => { made.find(m => m.win === win)!.query = query }
    })
    return { popouts, made, file: () => file }
  }

  it('a tab opens in the first free slot, as a fresh window that is given the tab', () => {
    const t = setup()
    expect(t.popouts.openTab({ kind: 'web', url: 'https://example.com/' }, { x: 300, y: 40 })).toBe(true)
    expect(t.made[0].slot).toBe('1')
    expect(t.made[0].query).toEqual({ popout: '1', fresh: '1', tab: JSON.stringify({ kind: 'web', url: 'https://example.com/' }) })
    expect(t.made[0].at).toEqual({ x: 300, y: 40 })
    expect(t.file()).toEqual({ 1: {} }) // listed at once: a crash still brings the window back
    expect(t.popouts.openTab(null)).toBe(true) // an empty window
    expect(t.made[1].query).toEqual({ popout: '2', fresh: '1' })
  })
  it('no more than eight at once', () => {
    const t = setup()
    for (let i = 0; i < 8; i += 1) expect(t.popouts.openTab(null)).toBe(true)
    expect(t.popouts.openTab(null)).toBe(false)
    expect(t.made).toHaveLength(8)
  })
  it('a window closed by hand gives its slot up; the slot is free for the next window', () => {
    const t = setup()
    t.popouts.openTab(null)
    t.popouts.openTab(null)
    t.made[0].win.close()
    expect(t.file()).toEqual({ 2: {} })
    expect(t.popouts.windows()).toHaveLength(1)
    t.popouts.openTab(null)
    expect(t.made[2].slot).toBe('1')
  })
  it('windows open when the app quits keep their slot and their place, and come back at the next start without a fresh tab', () => {
    const t = setup()
    t.popouts.openTab({ kind: 'web', url: 'https://example.com/' })
    t.popouts.closeForQuit()
    expect(t.file()).toEqual({ 1: { bounds: { x: 10, y: 20, width: 900, height: 700 }, maximized: false } })
    const next = setup(t.file())
    next.popouts.restore()
    expect(next.made).toHaveLength(1)
    expect(next.made[0].query).toEqual({ popout: '1' }) // its tabs are the ones its slot stored
    expect(next.made[0].saved).toEqual({ bounds: { x: 10, y: 20, width: 900, height: 700 }, maximized: false })
    expect(next.made[0].win.restored).toBe(true) // shown without taking the keyboard from the Workstation window
    expect(t.made[0].win.restored).toBe(false)
    next.popouts.restore() // a second call opens nothing twice
    expect(next.made).toHaveLength(1)
  })
  it('a quit by another route (an update, the taskbar) keeps the slots too', () => {
    const t = setup()
    t.popouts.openTab(null)
    t.popouts.setQuitting()
    t.made[0].win.close()
    expect(Object.keys(t.file())).toEqual(['1'])
  })
  it('a quit that was called off: a window closed by hand afterwards gives its slot up again', () => {
    const t = setup()
    t.popouts.openTab(null)
    t.popouts.setQuitting()
    t.popouts.clearQuitting()
    t.made[0].win.close()
    expect(t.file()).toEqual({})
  })
  it('a window that cannot be made at the start does not stop the others', () => {
    let n = 0
    const made: string[] = []
    const popouts = createPopouts({
      read: () => ({ 1: {}, 2: {} }), write: () => {}, load: () => {},
      create: slot => { n += 1; if (n === 1) throw new Error('bad place'); made.push(slot); const w: any = new EventEmitter(); w.webContents = {}; w.isDestroyed = () => false; return w }
    })
    expect(() => popouts.restore()).not.toThrow()
    expect(made).toEqual(['2'])
    expect(popouts.windows()).toHaveLength(1)
  })
  it('a slot name that is not one of ours in the file is ignored, and an unreadable file opens nothing', () => {
    const t = setup({ 'x; rm': {}, 2: {} } as PopoutSlots)
    t.popouts.restore()
    expect(t.made.map(m => m.slot)).toEqual(['2'])
    const broken = createPopouts({ read: () => { throw new Error('no file') }, write: () => {}, create: () => { throw new Error('must not be called') }, load: () => {} })
    expect(() => broken.restore()).not.toThrow()
  })
  it('isHost is true only for the page of an open browser window', () => {
    const t = setup()
    t.popouts.openTab(null)
    const page = t.made[0].win.webContents
    expect(t.popouts.isHost(page)).toBe(true)
    expect(t.popouts.isHost({ id: 100 } as never)).toBe(false) // another object with the same id is not that page
    expect(t.popouts.isHost(null)).toBe(false)
    t.made[0].win.close()
    expect(t.popouts.isHost(page)).toBe(false)
  })
})

describe('revision 51: found by the review of the first build', () => {
  it('a drop in a browser window counts places in the store (which still starts with the graph entry), not in the drawn strip', () => {
    // Store [G, A, B, C]; the window draws A, B, C. C dropped on the left half of B must give A, C, B.
    const store = ['G', 'A', 'B', 'C']
    const move = (id: string, to: number) => { const at = store.indexOf(id); store.splice(at, 1); store.splice(to, 0, id) }
    move('C', dropIndex(store.indexOf('C'), store.indexOf('B'), false))
    expect(store).toEqual(['G', 'A', 'C', 'B'])
    move('A', dropIndex(store.indexOf('A'), store.indexOf('B'), true)) // the first drawn tab can be moved too
    expect(store).toEqual(['G', 'C', 'B', 'A'])
    const viewport = read('src/renderer/viewport/Viewport.tsx')
    expect(viewport).toMatch(/const all = useTabs\.getState\(\)\.tabs\n\s*const from = all\.findIndex\(t => t\.id === dragId\.current\)\n\s*const over = all\.findIndex\(t => t\.id === tab\.id\)/)
  })
  it('a stored empty bookmark list is taken as it is: the other window removed the last bookmark', () => {
    expect(read('src/renderer/viewport/bookmarks.ts')).toContain("return seed.length ? { ...current, nodes: seed } : s && Array.isArray(s.nodes) ? { ...current, nodes: [] } : current")
  })
  it("a browser window's strip is under no error boundary of its own, so a render error reaches the root fallback that draws the window's buttons", () => {
    expect(read('src/renderer/PopoutApp.tsx')).not.toMatch(/<ErrorBoundary[^>]*><Viewport/)
    expect(read('src/renderer/main.tsx')).toContain('<WindowButtons popout={Boolean(POPOUT_SLOT)} />')
  })
  it('a browser window whose page dies is loaded again, a download is told to the window that started it, and its sites are recorded like the canvas\'s (revision 52: its tabs are named to Hermes)', () => {
    const main = read('src/main/index.ts')
    expect(main).toMatch(/w\.webContents\.on\('render-process-gone'[\s\S]{0,260}w\.reload\(\)/)
    expect(read('src/main/browser.ts')).toContain("target?.send('browser:download'")
    const tab = read('src/renderer/viewport/BrowserTab.tsx')
    expect(tab).toContain('recordSite(url)')
    expect(tab).not.toContain('POPOUT_SLOT')
  })
})

describe('revision 51: the page menu in a browser window', () => {
  const rec = (over: Record<string, unknown> = {}) => ({
    x: 30, y: 40, linkURL: '', linkText: '', srcURL: '', mediaType: 'none' as const, selectionText: '', isEditable: false, misspelledWord: '', dictionarySuggestions: [] as string[],
    editFlags: { canCut: false, canCopy: false, canPaste: false, canSelectAll: false }, ...over
  })
  it('a new tab opens in the window that asked, and "new window" opens the address main recorded', () => {
    const sentMain: unknown[] = []
    const sentPopout: unknown[] = []
    const mainPage = { send: (...a: unknown[]) => sentMain.push(a) }
    const popoutPage = { send: (...a: unknown[]) => sentPopout.push(a) }
    const stranger = { send: vi.fn() }
    const guest = { id: 7, navigationHistory: { canGoBack: () => false, canGoForward: () => false }, getURL: () => 'https://page.example/' }
    const hostOf = new Map<number, unknown>([[7, popoutPage]])
    const guestPage = (id: unknown, host: unknown) => { if (hostOf.get(id as number) !== host) throw new Error('that page is not open'); return guest as never }
    const openWindow = vi.fn(() => true)
    let handler: (event: unknown, ...args: unknown[]) => unknown = () => undefined
    registerPageMenuIpc({ handle: (_c: string, fn: typeof handler) => { handler = fn } } as never, (s: unknown) => s === mainPage || s === popoutPage, guestPage as never, { writeText: () => {} }, () => true, openWindow)
    recordPageMenu({ webContents: popoutPage as never }, guest as never, rec({ linkURL: 'https://real.example/a', linkText: 'A' }) as never)
    expect(sentPopout).toHaveLength(1) // the menu is drawn by the window the page is in
    expect(sentMain).toHaveLength(0)
    // The Workstation window cannot act on a page of the browser window, and a stranger cannot act at all.
    expect(() => handler({ sender: mainPage }, 7, 'link-open')).toThrow('that page is not open')
    expect(() => handler({ sender: stranger }, 7, 'link-open')).toThrow('workstation window only')
    expect(handler({ sender: popoutPage }, 7, 'link-open')).toBe(true)
    expect(sentPopout[1]).toEqual(['browser:open-tab', { url: 'https://real.example/a', from: 7, background: false, always: true }])
    expect(handler({ sender: popoutPage }, 7, 'link-open-window', 'https://evil.example/')).toBe(true)
    expect(openWindow).toHaveBeenCalledWith('https://real.example/a')
  })
})

describe('revision 51: which channels a browser window reaches (source)', () => {
  const main = read('src/main/index.ts')
  it("the browser's own channels accept any app window; a page is reached only by the window it is in", () => {
    for (const channel of ['url:open', 'logins:list', 'logins:save', 'logins:remove', 'logins:fill', 'webview:devtools', 'clipboard:write', 'favicon:register', 'popout:open', 'webview:capture-crop', 'webview:annotate-frame', 'bookmarks:import-html']) {
      const at = main.indexOf(`ipcMain.handle('${channel}'`)
      expect(at, channel).toBeGreaterThan(-1)
      expect(main.slice(at, at + 260), channel).toContain('fromAppWindow(event)')
    }
    expect(main).toContain("fillLogin(String(id), guestPage(contentsId, event.sender))")
    // Annotate works in a browser window since revision 52, on a page that window holds itself: never on another window's.
    expect(main).toContain('capturePreviewContents(guestPage(id, event.sender)')
    expect(main).toContain('probeAnnotateFrame(guestPage(id, event.sender)')
    // The Workstation also reaches the pages in its own popup windows (revision 120); nobody else does.
    expect(main).toContain('(page.hostWebContents === host || (host === win?.webContents && floats.nameOf(page.hostWebContents)))')
    expect(main).toContain("!host || !own) throw new Error('that page is not open')")
  })
  it('everything else stays with the Workstation window', () => {
    for (const channel of ['app:open-native', 'attach:pick', 'attach:paths', 'popout:ask', 'popout:tabs-all']) {
      const at = main.indexOf(`ipcMain.handle('${channel}'`)
      expect(main.slice(at, at + 200), channel).toContain('fromMainWindow(event)')
    }
    expect(main).toContain("ipcMain.handle('clipboard:read', event => (event.sender === win?.webContents ? clipboard.readText() : ''))")
    // Terminals, file edits/reads, settings, the project tab and the tab bridge stay with the Workstation window alone (`file:reveal` is also open to browser windows for downloaded files).
    for (const line of ['registerFileIpc(ipcMain, () => win, isAppWindow)', 'registerTerminalIpc(ipcMain, () => win)', 'registerSettingsIpc(ipcMain, gateway, () => win)', 'registerProjectIpc(ipcMain, () => win, gateway)', 'startTabBridge(() => win)']) expect(main).toContain(line)
    const filesIpc = read('src/main/files-ipc.ts')
    // File pickers & session exports stay Workstation-window-only (`fromWindow`), while popped-out file tabs share guarded read/write/save-copy channels (`fromAnyAppWindow`, never guest webviews).
    for (const ch of ['file:pick', 'file:pick-directory', 'file:save-text']) {
      const idx = filesIpc.indexOf(`'${ch}'`)
      expect(filesIpc.slice(idx, idx + 120), ch).toContain('fromWindow(e)')
    }
    for (const ch of ['file:read', 'file:write', 'file:write-docx', 'file:write-xlsx', 'file:save-copy']) {
      const idx = filesIpc.indexOf(`'${ch}'`)
      expect(filesIpc.slice(idx, idx + 160), ch).toContain('fromAnyAppWindow(e)')
    }
  })
  it('only a browser window can hand a tab back, and what it hands back is cleaned by main', () => {
    const at = main.indexOf("ipcMain.handle('popout:dock'")
    const body = main.slice(at, at + 420)
    expect(body).toContain('if (!popouts.isHost(event.sender)) throw')
    expect(body).toContain('cleanDockItem(item)')
    expect(main).toMatch(/ipcMain\.handle\('popout:open'[\s\S]{0,200}cleanPopoutTab\(tab\)/)
  })
  it('the window buttons act on the window that pressed them', () => {
    expect(main).toContain("ipcMain.handle('win:close', event => ownWindow(event)?.close())")
    expect(main).toContain('isAppWindow(event.sender) ? BrowserWindow.fromWebContents(event.sender) : null')
  })
  it('a popout window keeps its tabs under its own key and shows browser and file tabs only; it has no conversation, no gateway and no bridge server of its own', () => {
    const tabs = read('src/renderer/viewport/useTabs.ts')
    expect(tabs).toContain("const TABS_KEY = POPOUT_SLOT ? `hermes-workstation:v1:popout-tabs:${POPOUT_SLOT}` : 'hermes-workstation:v1:tabs'")
    expect(tabs).toContain('name: TABS_KEY,')
    expect(tabs).toContain("if (POPOUT_SLOT && !incomingId) { void window.shell.popout.dock({ kind: 'file', path })")
    const viewport = read('src/renderer/viewport/Viewport.tsx')
    expect(viewport).toContain('popout ? allTabs.filter(isPopoutableTab) : allTabs')
    // The bridge and the conversation are mounted by App alone. A browser window answers the Workstation window about its own
    // tabs (revision 52) and nothing else: never the bridge's requests, never the gateway.
    const popoutApp = read('src/renderer/PopoutApp.tsx')
    expect(popoutApp).toContain('window.shell.popout.onAsk(request => handleFarRequest(')
    expect(popoutApp).not.toMatch(/handleBridgeRequest|window\.tabs\.|window\.gw\./)
  })
})
