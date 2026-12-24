// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hostMenuPayload } from '../src/main/pageMenu'
import { cropPixels, dragCrop } from '../src/renderer/explorer/imageTools'
import { loadPlaces, MAX_WINDOWS, moved, moveFolderTab, movePin, placeName, tearTab, togglePin, useExplorer } from '../src/renderer/explorer/useExplorer'
import { EdgeBar } from '../src/renderer/ui/DragBar'
import { SpellMenu } from '../src/renderer/ui/SpellMenu'
import { FITTED, fitScale, hold, zoomTo } from '../src/renderer/ui/Stage'
import { forCanvas, inExplorer } from '../src/renderer/viewport/webviews'
import type { HostContextMenuPayload } from '../src/shared/types'
import { buildClipMarkdown } from '../src/shared/vaultClip'

afterEach(() => { cleanup(); document.body.innerHTML = ''; document.documentElement.removeAttribute('data-dragging') })

describe('explorer preview: zooming a picture', () => {
  const room = { w: 400, h: 300 }, size = { w: 1600, h: 900 }
  it('fits the whole of it and never enlarges a small one', () => {
    expect(fitScale(room, size)).toBe(0.25)
    expect(fitScale(room, { w: 40, h: 40 })).toBe(1)
  })
  it('keeps the point under the pointer where it is', () => {
    const at = { x: 60, y: 20 }, one = zoomTo(FITTED, 1, room, size, at), two = zoomTo(one, 2, room, size, at)
    const under = (l: typeof one) => [(at.x - l.x) / l.scale!, (at.y - l.y) / l.scale!]
    expect(under(two)[0]).toBeCloseTo(under(one)[0])
    expect(under(two)[1]).toBeCloseTo(under(one)[1])
  })
  it('goes back to fitted at the small end, stops at the large one, and is not dragged past its edge', () => {
    expect(zoomTo({ scale: 0.5, x: 0, y: 0 }, 0.1, room, size)).toEqual(FITTED)
    expect(zoomTo(FITTED, 999, room, size).scale).toBe(16)
    expect(hold({ scale: 1, x: 9999, y: -9999 }, room, size)).toEqual({ scale: 1, x: 600, y: -300 })
  })
})

describe('explorer preview: cropping', () => {
  const c = { x: 0.2, y: 0.2, w: 0.4, h: 0.4 }
  it('moves and sizes inside the picture only, and never turns inside out', () => {
    expect(dragCrop(c, 'move', 5, -5)).toEqual({ ...c, x: 0.6, y: 0 })
    const right = dragCrop(c, 'e', 5, 5)
    expect([right.x, right.y, right.h]).toEqual([0.2, 0.2, expect.closeTo(0.4)])
    expect(right.x + right.w).toBeCloseTo(1)
    const inside = dragCrop(c, 'nw', 5, 5)
    expect(inside.w).toBeGreaterThan(0)
    expect(inside.x + inside.w).toBeCloseTo(0.6)
  })
  it('is whole pixels: at least one, never past the edge', () => {
    expect(cropPixels({ x: 0, y: 0, w: 1, h: 1 }, 1201, 799)).toEqual({ x: 0, y: 0, w: 1201, h: 799 })
    expect(cropPixels({ x: 0.999, y: 0.999, w: 0.001, h: 0.001 }, 10, 10)).toEqual({ x: 9, y: 9, w: 1, h: 1 })
  })
})

describe('explorer sidebar: shortcuts', () => {
  const home = [{ name: 'Desktop', path: 'C:\\u\\OneDrive\\Desktop' }, { name: 'Downloads', path: 'C:\\u\\Downloads' }]
  const drives = [{ root: 'D:\\', label: 'Projects', free: 1, total: 2, kind: 'fixed' as const, fs: 'NTFS', disk: 'NVMe SSD', model: '' }]
  beforeEach(() => { useExplorer.setState({ pins: ['D:\\work'], seeded: false, places: null }); (window as any).fx = { places: vi.fn().mockResolvedValue({ home, drives }) } })
  const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve() })
  it("puts Windows' folders in once, after existing pins; unpinned folders stay out", async () => {
    loadPlaces(); await settle()
    expect(useExplorer.getState().pins).toEqual(['D:\\work', home[0].path, home[1].path])
    togglePin('c:\\u\\downloads') // as Windows compares paths
    loadPlaces(); await settle()
    expect(useExplorer.getState().pins).toEqual(['D:\\work', home[0].path])
  })
  it('gives an unpinned one back in its place on Undo', async () => {
    loadPlaces(); await settle()
    let undo!: () => void
    window.addEventListener('hw:toast', e => { undo = (e as CustomEvent).detail.onAction }, { once: true })
    togglePin(home[0].path)
    undo()
    expect(useExplorer.getState().pins).toEqual(['D:\\work', home[0].path, home[1].path])
  })
  it('keeps changes made between unpinning and Undo', async () => {
    loadPlaces(); await settle()
    let undo!: () => void
    window.addEventListener('hw:toast', e => { undo = (e as CustomEvent).detail.onAction }, { once: true })
    togglePin(home[0].path)
    togglePin('D:\\new')
    undo(); undo()
    expect(useExplorer.getState().pins).toEqual(['D:\\work', home[0].path, home[1].path, 'D:\\new'])
  })
  it('moves one before or after another, and ignores what is not there', async () => {
    loadPlaces(); await settle()
    movePin('D:\\work', home[1].path, true)
    expect(useExplorer.getState().pins).toEqual([home[0].path, home[1].path, 'D:\\work'])
    movePin('D:\\work', home[0].path, false)
    expect(useExplorer.getState().pins[0]).toBe('D:\\work')
    expect(moved(['a', 'b'], -1, 1, false)).toEqual(['a', 'b'])
    expect([placeName(home[0].path), placeName('D:\\'), placeName('D:\\work')]).toEqual(['Desktop', 'Projects (D:)', 'work'])
  })
})

describe('the drag bar of a floating panel', () => {
  const setup = () => {
    const calls = { start: vi.fn(), drag: vi.fn(), end: vi.fn(), reset: vi.fn(), toggle: vi.fn() }
    HTMLElement.prototype.setPointerCapture = vi.fn()
    const { getByRole } = render(<EdgeBar label="Resize" onStart={calls.start} onDrag={calls.drag} onEnd={calls.end} onReset={calls.reset} grip={{ points: 'right', hidden: false, label: 'Hide', title: 'Hide', onToggle: calls.toggle }} />)
    return { ...calls, bar: getByRole('separator'), grip: getByRole('button') }
  }
  // jsdom has no PointerEvent with a position, so a mouse event carries it.
  const send = (el: Element, type: string, clientX: number) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX })) })
  const held = () => document.documentElement.hasAttribute('data-dragging')
  it('drags from its grip too, and pages let the pointer through only meanwhile', () => {
    const s = setup()
    send(s.grip, 'pointerdown', 100)
    expect(held()).toBe(true)
    send(s.bar, 'pointermove', 60)
    send(s.bar, 'pointerup', 60)
    fireEvent.click(s.grip)
    expect(s.drag).toHaveBeenCalledWith(-40)
    expect(s.end).toHaveBeenCalledTimes(1)
    expect(s.toggle).not.toHaveBeenCalled()
    expect(held()).toBe(false)
  })
  it('takes a press without a move on the grip as one click', () => {
    const s = setup()
    send(s.grip, 'pointerdown', 100); send(s.bar, 'pointerup', 100); fireEvent.click(s.grip)
    expect(s.toggle).toHaveBeenCalledTimes(1)
    expect(s.end).not.toHaveBeenCalled()
  })
  it('frees the pages when it goes away in the middle of a drag', () => {
    const s = setup()
    send(s.bar, 'pointerdown', 100)
    cleanup()
    expect(held()).toBe(false)
  })
})

describe('selected text in a file', () => {
  const open = (payload: Partial<HostContextMenuPayload>) => {
    let emit!: (p: HostContextMenuPayload) => void
    const save = vi.fn().mockResolvedValue({ ok: true })
    ;(window as any).shell = { onSpellMenu: (fn: typeof emit) => { emit = fn; return () => {} }, copy: vi.fn(), editAction: vi.fn(), spellReplace: vi.fn(), spellLearn: vi.fn() }
    ;(window as any).vaultClip = { save }
    const view = render(<SpellMenu />)
    act(() => emit({ x: 5, y: 5, word: '', suggestions: [], selectionText: 'solar grid', isEditable: true, editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true }, ...payload }))
    return { ...view, save }
  }
  it('is offered a web search and a note, also where the text can be edited', () => {
    const { getByText, save } = open({})
    expect(getByText(/Search the web for/).textContent).toContain('solar grid')
    fireEvent.click(getByText('Add to Notes-Vault'))
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ kind: 'selection', text: 'solar grid' }))
  })
  it('offers neither for a password: its dots count as selected, but Chromium says they may not be copied', () => {
    const click = { x: 5, y: 5, selectionText: '\u2022\u2022\u2022\u2022', isEditable: true, misspelledWord: '', dictionarySuggestions: [], editFlags: { canCut: false, canCopy: false, canPaste: true, canSelectAll: true } }
    const { queryByText } = open(hostMenuPayload(click)) // through main's own half: it once said "may be copied" for anything selected
    expect(queryByText(/Search the web for/)).toBeNull()
    expect(queryByText('Add to Notes-Vault')).toBeNull()
  })
  it('a note says which file it is from', () => {
    const note = buildClipMarkdown({ kind: 'selection', text: 'solar grid', file: 'C:\\docs\\a "b".md' }, { title: 'T', folder: 'F', now: new Date(0) })
    expect(note).toContain('source_file: "C:\\\\docs\\\\a \\"b\\".md"')
    expect(note).toContain('From `C:\\docs\\a "b".md`')
  })
})

it('a key pressed in the explorer is not for the canvas behind it, but the wheel over the canvas still is', () => {
  document.body.innerHTML = '<div data-fx-window><button id="in"></button><webview id="page" tabindex="0"></webview></div><button id="out"></button>'
  const at = (id: string) => { const el = document.getElementById(id)!; el.focus(); let inside = false; el.addEventListener('keydown', e => { inside = inExplorer(e) }, { once: true }); fireEvent.keyDown(el, { key: 'w', ctrlKey: true }); return [forCanvas(), inside] }
  expect(at('page')).toEqual([false, true]) // main reports a key pressed in the preview's page
  expect(at('in')).toEqual([true, true]) // the list has the focus: what main reports now is the wheel over a canvas page
  expect(at('out')).toEqual([true, false])
})

describe('folder tabs that move (revision 126)', () => {
  const tab = (id: string) => ({ id, path: `C:\\${id}`, back: [], forward: [], view: 'details' }) as never
  const win = (id: string, ...panes: string[][]) => ({ id, frame: { x: 200, y: 100, w: 800, h: 600 }, place: null, workspace: null, pick: null, focus: `${id}0`, panes: panes.map((tabs, i) => ({ id: `${id}${i}`, tabs: tabs.map(tab), active: tabs[0] })) }) as never
  const shown = () => useExplorer.getState().windows.map(w => w.panes.map(p => p.tabs.map(t => (t.id === p.active ? `${t.id}*` : t.id)).join(' ')))
  const live = (...ids: string[]) => Object.fromEntries(ids.map(id => [id, { entries: [], picked: [] }])) as never
  beforeEach(() => useExplorer.setState({ windows: [win('A', ['a', 'b', 'c']), win('B', ['d'], ['e'])], live: live('a', 'b', 'c', 'd', 'e') }))
  it('changes places on its own strip', () => {
    moveFolderTab('c', 'A0', 'a')
    expect(shown()[0]).toEqual(['c* a b'])
  })
  it('goes to another window, and a pane or window it leaves empty goes with it', () => {
    moveFolderTab('d', 'A0', 'b', true)
    expect(shown()).toEqual([['a b d* c'], ['e*']])
    moveFolderTab('e', 'A0')
    expect(shown()).toEqual([['a b d c e*']])
  })
  it('gets a window with that folder alone; the only folder of a window just moves it', () => {
    tearTab('b', { x: 900, y: 400 })
    expect(shown()).toEqual([['a* c'], ['d*', 'e*'], ['b*']])
    expect(useExplorer.getState().windows[2].frame).toMatchObject({ x: 810, y: 350 })
    tearTab('b', { x: 500, y: 300 })
    expect(shown()).toHaveLength(3)
    expect(useExplorer.getState().windows[2].frame).toMatchObject({ x: 410, y: 250 })
  })
  it('stays where it is when no more windows can be open', () => {
    useExplorer.setState({ windows: Array.from({ length: MAX_WINDOWS }, (_, i) => win(`W${i}`, [`t${i}`, `u${i}`])) })
    tearTab('t0', { x: 900, y: 400 })
    expect(shown()).toHaveLength(MAX_WINDOWS)
    expect(shown()[0]).toEqual(['t0* u0'])
  })
})
