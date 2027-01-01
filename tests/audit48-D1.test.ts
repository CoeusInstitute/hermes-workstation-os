// @vitest-environment jsdom
// Audit 48, lane D1: canvas views (browser tab, dock, tabs, loadouts, terminal). DOM environment so the components themselves are driven.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement as h } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserDock, type DockSection } from '../src/renderer/viewport/BrowserDock'
import { BrowserTab } from '../src/renderer/viewport/BrowserTab'
import { useBookmarks } from '../src/renderer/viewport/bookmarks'
import { useBookmarksBar } from '../src/renderer/viewport/BookmarksBar'
import { DEFAULT_LOADOUTS, useLoadouts, validLoadouts } from '../src/renderer/viewport/loadouts'
import { shellBusy } from '../src/renderer/viewport/terminalLogic'
import { Viewport } from '../src/renderer/viewport/Viewport'
import { applyLoadout, fileUrlPath, useTabs } from '../src/renderer/viewport/useTabs'

const busy = vi.hoisted(() => ({ now: false }))
vi.mock('../src/renderer/viewport/terminalRegistry', () => ({
  terminalFor: () => ({ busy: () => busy.now })
}))
vi.mock('../src/renderer/viewport/terminals', () => ({
  terminalFor: () => ({ busy: () => busy.now }),
  mountTerminal: () => ({ retheme() {}, show() {}, dispose() {}, focus() {}, hasSelection: () => false })
}))

const w = window as any
Element.prototype.scrollIntoView = noopScroll // jsdom has none
function noopScroll() {}
afterEach(() => { cleanup(); vi.restoreAllMocks() })
beforeEach(() => { useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {} }) })

const noop = () => {}
const dockProps = (more: Record<string, unknown> = {}) => ({
  page: { title: 'T', url: 'https://a.example/' }, folded: false, onFold: noop, section: 'logins' as DockSection, onSection: noop, height: 260, onHeight: noop,
  nodes: [], onAddFolder: () => 'x', onAddLink: () => true, onRename: noop, onRemove: noop, onMove: noop, onToggleOpen: noop, onOpen: noop,
  logs: [], onRun: async () => {}, onClear: noop,
  logins: [], neverSave: [], importing: false, lastImport: null, onClearImport: noop, onImportCsv: async () => {},
  onFill: async () => {}, onSaveLogin: async () => {}, onRemoveLogin: noop, onRemoveNeverSave: async () => {},
  history: [], onRemoveHistory: noop, onClearHistory: noop,
  downloads: [], onOpenFile: noop, onRevealFile: noop, onRemoveDownload: noop, onClearDownloads: noop,
  onInspect: noop, loginError: null, ...more
})
const dock = (more?: Record<string, unknown>) => h(BrowserDock, dockProps(more) as any)

describe('D13: the dock resize handle keeps the pointer', () => {
  it('captures the pointer on press, follows it, and stops when the capture is lost (a release over the page never arrives)', () => {
    const capture = vi.fn()
    HTMLElement.prototype.setPointerCapture = capture
    const onHeight = vi.fn()
    const { container } = render(dock({ onHeight }))
    const handle = container.querySelector('[title^="Drag up or down"]')!
    fireEvent.pointerDown(handle, { pointerId: 7, clientY: 500 })
    expect(capture).toHaveBeenCalledWith(7)
    fireEvent.pointerMove(handle, { pointerId: 7, clientY: 450 })
    expect(onHeight).toHaveBeenLastCalledWith(310)
    fireEvent.lostPointerCapture(handle, { pointerId: 7 })
    onHeight.mockClear()
    fireEvent.pointerMove(handle, { pointerId: 7, clientY: 300 })
    fireEvent.pointerMove(window, { pointerId: 7, clientY: 300 })
    expect(onHeight).not.toHaveBeenCalled() // plain hover no longer resizes
  })
})

describe('S3: the folded dock strip keeps every control reachable', () => {
  it('the section tabs scroll in their own box and the DevTools and expand buttons never shrink (jsdom has no layout: classes only)', () => {
    render(dock({ folded: true }))
    const tab = screen.getByRole('button', { name: /Bookmarks/ })
    expect(tab.className).toContain('shrink-0')
    expect(tab.parentElement!.className).toMatch(/min-w-0.*flex-1.*overflow-x-auto/)
    for (const el of [screen.getByRole('button', { name: /DevTools/ }), screen.getByRole('button', { name: 'Expand the browser drawer' })]) {
      expect(el.className).toContain('shrink-0')
      expect(el.parentElement).toBe(tab.parentElement!.parentElement) // in the strip, outside the scrolling box
    }
  })
})

describe('D12: the typed password does not outlive the form', () => {
  const openForm = () => { fireEvent.click(screen.getByRole('button', { name: /Add login/ })); return screen.getByLabelText('Password') as HTMLInputElement }
  it('changing section clears the password and keeps the site and name the user had typed', () => {
    const { rerender } = render(dock())
    fireEvent.change(openForm(), { target: { value: 'hunter2' } })
    fireEvent.change(screen.getByLabelText('Site'), { target: { value: 'a.example' } })
    rerender(dock({ section: 'history' }))
    rerender(dock({ section: 'logins' }))
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText('Site') as HTMLInputElement).value).toBe('a.example')
  })
  it('folding the drawer does the same', () => {
    const { rerender } = render(dock())
    fireEvent.change(openForm(), { target: { value: 'hunter2' } })
    rerender(dock({ folded: true }))
    rerender(dock({ folded: false }))
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('')
  })
  it('a failed save clears the password and leaves the form open', async () => {
    render(dock({ onSaveLogin: () => Promise.reject(new Error('no')) }))
    const pw = openForm()
    fireEvent.change(screen.getByLabelText('Site'), { target: { value: 'a.example' } })
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'me' } })
    fireEvent.change(pw, { target: { value: 'hunter2' } })
    fireEvent.submit(pw.closest('form')!)
    await waitFor(() => expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe(''))
  })
})

describe('D18: a shell that is running something is told apart from one at its prompt', () => {
  it('idle: nothing on screen, or the prompt back; busy: anything else is last on the screen', () => {
    expect(shellBusy('')).toBe(false)
    expect(shellBusy('PS C:\\Users\\x>')).toBe(false) // a fresh or cleared shell: one line, the prompt
    expect(shellBusy('PS C:\\> dir\nfile.txt\nPS C:\\>')).toBe(false)
    expect(shellBusy('PS C:\\> npm run build\nbuilding 40%')).toBe(true)
    expect(shellBusy('PS C:\\> ssh host\nPassword:')).toBe(true)
  })
})

describe('D8: a loadout of an unknown kind is never a shell, and stored loadouts are validated', () => {
  it('applyLoadout skips an item of an unknown kind and still opens the rest', () => {
    const r = applyLoadout([{ kind: 'gone' }, { kind: 'file', path: 'D:/a.md' }] as any)
    expect(r.opened).toBe(1)
    expect(useTabs.getState().tabs.map(t => t.kind)).toEqual(['graph', 'file'])
  })
  it('validLoadouts drops shapes that would throw and items that are not known kinds or plugins', () => {
    const out = validLoadouts([
      { id: 'a', name: 'ok', items: [{ kind: 'terminal' }, { kind: 'gone' }, { kind: 'plugin', pluginId: 'nope' }, { kind: 'mail', account: 'x' }, { kind: 'web', url: 'https://a.example' }, null, 4] },
      { id: 'b', name: 5, items: [] }, { id: 'c', name: 'c', items: 'x' }, null, 'x'
    ])
    expect(out).toHaveLength(1)
    expect(out[0].items).toEqual([{ kind: 'terminal' }, { kind: 'web', url: 'https://a.example' }])
    expect(validLoadouts(DEFAULT_LOADOUTS)).toEqual(DEFAULT_LOADOUTS)
    expect(validLoadouts('x')).toEqual([])
  })
  it('the store validates what it reads back from localStorage', async () => {
    localStorage.setItem('hermes-workstation:v1:loadouts', JSON.stringify({ state: { seeded: true, loadouts: [{ id: 'a', name: 'ok', items: [{ kind: 'gone' }, { kind: 'project' }] }, { id: 'b', items: [] }] }, version: 0 }))
    await useLoadouts.persist.rehydrate()
    expect(useLoadouts.getState().loadouts).toEqual([{ id: 'a', name: 'ok', items: [{ kind: 'project' }] }])
  })
})

describe('D15: file: addresses', () => {
  it('fileUrlPath decodes the path and keeps a UNC host; it is null for anything else', () => {
    expect(fileUrlPath('file:///C:/Users/x/a%20b.txt')).toBe('C:/Users/x/a b.txt')
    expect(fileUrlPath('file://server/share/a.txt')).toBe('//server/share/a.txt')
    expect(fileUrlPath('file:///home/x/a.txt')).toBe('/home/x/a.txt')
    expect(fileUrlPath('https://a.example/')).toBeNull()
    expect(fileUrlPath('file:///C:/%E0%A4%A')).toBeNull()
  })
})

// ---- the browser tab itself ----
const stubWindow = () => {
  w.viewportKeys = { onShortcut: () => noop }
  w.files = { reveal: async () => {} }
  w.shell = new Proxy({}, { get: (_t, k) => (k === 'logins' ? new Proxy({}, { get: () => (k2: unknown) => (typeof k2 === 'function' ? noop : Promise.resolve([])) }) : String(k).startsWith('on') ? () => noop : async () => undefined) })
}
const mountTab = (url?: string) => {
  stubWindow()
  const view = render(h(BrowserTab, { tab: { id: 'tab1', kind: 'web', ...(url ? { url } : {}) } as any, active: true }))
  const wv = view.container.querySelector('webview') as any
  Object.assign(wv, { reload: vi.fn(), loadURL: vi.fn(() => Promise.resolve()), getTitle: () => 'T', canGoBack: () => false, canGoForward: () => false, getURL: () => url ?? '' })
  return { ...view, wv }
}
const fire = (el: Element, type: string, props: object = {}) => act(() => { el.dispatchEvent(Object.assign(new Event(type), props)) })

describe('D16: a crashed page says so and offers Reload', () => {
  it('shows the line on render-process-gone, Reload reloads, and a navigation clears it', () => {
    const { wv } = mountTab('https://a.example/')
    expect(screen.queryByRole('alert')).toBeNull()
    fire(wv, 'render-process-gone', { details: { reason: 'clean-exit' } })
    expect(screen.queryByRole('alert')).toBeNull() // a page that ended on its own is not a crash
    fire(wv, 'render-process-gone', { details: { reason: 'crashed' } })
    expect(screen.getByRole('alert').textContent).toContain('This page crashed.')
    const reloads = screen.getAllByRole('button', { name: /^Reload$/ })
    fireEvent.click(reloads[reloads.length - 1])
    expect(wv.reload).toHaveBeenCalled()
    fire(wv, 'did-navigate', { url: 'https://a.example/' })
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('D15: the address bar never loads file: in the signed-in session', () => {
  it('a typed file: address opens a file tab and the webview is not asked to load it', () => {
    const { wv } = mountTab('https://a.example/')
    const field = screen.getByLabelText('Address')
    fireEvent.change(field, { target: { value: 'file:///C:/Users/x/a%20b.txt' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(useTabs.getState().tabs.some(t => t.kind === 'file' && t.path === 'C:/Users/x/a b.txt')).toBe(true)
    expect(wv.loadURL).not.toHaveBeenCalled()
    expect(wv.getAttribute('src')).toBe('https://a.example/')
  })
})

describe('D10: about:blank is never bookmarked', () => {
  it('Save this page here, on a folder, adds nothing for a blank tab and a link for a real page', () => {
    useBookmarks.setState({ nodes: [] })
    useBookmarksBar.getState().setVisible(false) // the dock's own folder row is the only one
    const folder = useBookmarks.getState().addFolder(null, 'F')
    const save = () => { fireEvent.contextMenu(screen.getByText('F').closest('[role="button"]')!); fireEvent.click(screen.getByRole('menuitem', { name: /Save this page here/ })) }
    localStorage.setItem('hermes-workstation:v1:browser-dock-folded', '0')
    localStorage.setItem('hermes-workstation:v1:browser-dock-tab', 'bookmarks')
    const blank = mountTab()
    save()
    expect(useBookmarks.getState().nodes.filter(n => n.kind === 'link')).toEqual([])
    blank.unmount()
    mountTab('https://a.example/')
    save()
    expect(useBookmarks.getState().nodes.filter(n => n.kind === 'link' && n.parentId === folder).map(n => n.url)).toEqual(['https://a.example/'])
  })
})

describe('D18: closing a terminal tab whose shell is running something asks first', () => {
  const setup = () => {
    w.viewportKeys = { onShortcut: () => noop }
    useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }, { id: 'term1', kind: 'terminal', n: 1 }], active: 'term1', dirty: {} })
    render(h(Viewport, { graph: h('p', null, 'graph') }))
  }
  it('an idle shell closes at once', () => {
    busy.now = false
    setup()
    fireEvent.click(screen.getByRole('button', { name: 'Close PowerShell' }))
    expect(useTabs.getState().tabs).toHaveLength(1)
  })
  it('a busy shell keeps its tab until the dialog is confirmed; Keep it open leaves it', () => {
    busy.now = true
    setup()
    fireEvent.click(screen.getByRole('button', { name: 'Close PowerShell' }))
    expect(useTabs.getState().tabs).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Keep it open' }))
    expect(useTabs.getState().tabs).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Close PowerShell' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close and end it' }))
    expect(useTabs.getState().tabs).toHaveLength(1)
  })
})

describe('D9: Update from current tabs takes two clicks', () => {
  it('the first click only arms the button; the second, after the pause, replaces the loadout', () => {
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    w.viewportKeys = { onShortcut: () => noop }
    useLoadouts.setState({ loadouts: [{ id: 'l1', name: 'Mine', items: [{ kind: 'project' }], updatedAt: 1 }], seeded: true })
    useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }, { id: 'f1', kind: 'file', path: 'D:/a.md' }], active: 'graph', dirty: {} })
    render(h(Viewport, { graph: h('p', null, 'graph') }))
    fireEvent.click(screen.getByRole('button', { name: 'New tab (Ctrl+T)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Update Mine from current tabs' }))
    expect(useLoadouts.getState().loadouts[0].items).toEqual([{ kind: 'project' }])
    now += 1000
    fireEvent.click(screen.getByRole('button', { name: 'Click again to replace Mine' }))
    expect(useLoadouts.getState().loadouts[0].items).toEqual([{ kind: 'file', path: 'D:/a.md' }])
  })
})
