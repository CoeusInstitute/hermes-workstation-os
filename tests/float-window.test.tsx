// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FloatEvent, FloatPlace } from '../src/shared/float'
import { FloatButtons, useFloat } from '../src/renderer/ui/floatWindow'
import { dialogOpen, frontName, hosts, inEveryWindow, keysOf, raiseFloat, useHost } from '../src/renderer/ui/host'
import { inExplorer } from '../src/renderer/viewport/webviews'
import { Modal } from '../src/renderer/ui/Modal'

/** Windows of their own are frames here: a document and a window apart from this one, as in the app. */
let frames: { name: string; el: HTMLIFrameElement }[], acts: [string, string][], tell: (e: FloatEvent) => void
const last = () => frames.at(-1)!
const inside = () => last().el.contentWindow! as Window & typeof globalThis
beforeEach(() => {
  frames = []; acts = []
  const listeners: ((e: FloatEvent) => void)[] = (globalThis as any).__floatListeners ??= [] // the module subscribes once for all tests
  tell = e => act(() => { for (const l of listeners) l(e) })
  window.floats = { act: (name, verb) => { acts.push([name, verb]); if (verb === 'close') frames.find(f => f.name === name)?.el.remove() }, onEvent: l => { listeners.push(l); return () => {} }, onShortcut: () => () => {} }
  ;(window as any).shell = { onSpellMenu: () => () => {}, onFocus: () => () => {}, isFocused: async () => true }
  vi.spyOn(window, 'open').mockImplementation((_url, name) => { const el = document.createElement('iframe'); document.documentElement.append(el); frames.push({ name: String(name), el }); return el.contentWindow })
})
afterEach(() => { cleanup(); for (const f of frames) f.el.remove(); delete window.floats; vi.restoreAllMocks() })

let mounts = 0
function Body() {
  const [n, add] = useState(0)
  const host = useHost()
  useEffect(() => { mounts++ }, [])
  return <><button onClick={() => add(n + 1)}>count {n}</button><textarea aria-label="draft" /><span>{host === window ? 'at home' : 'away'}</span></>
}
function Popup({ open = true, place = null, onPlace = () => {}, onClose = () => {} }: { open?: boolean; place?: FloatPlace | null; onPlace?(p: FloatPlace | null): void; onClose?(): void }) {
  const float = useFloat({ name: 'test', title: 'Test', open, place, onPlace, onClose })
  if (!open) return null
  return float.wrap(<div data-testid="popup"><FloatButtons /><Body /></div>)
}
/** Keeps its popup's place, as every real one does. */
function Keeper({ first = null }: { first?: FloatPlace | null }) { const [place, set] = useState(first); return <Popup place={place} onPlace={set} /> }
const q = (text: string) => [...inside().document.querySelectorAll('button')].find(b => b.textContent === text || b.getAttribute('aria-label') === text)!
const PLACE = { x: 10, y: 20, w: 700, h: 500 }

describe('a popup that goes into a window of its own', () => {
  it('takes along what was typed and counted, works there, and brings it back', () => {
    mounts = 0
    render(<Popup />)
    fireEvent.click(screen.getByText('count 0')); (screen.getByLabelText('draft') as HTMLTextAreaElement).value = 'half'
    fireEvent.click(screen.getByLabelText('Move to its own window'))
    expect(screen.queryByTestId('popup')).toBeNull()
    expect(inside().document.body.textContent).toContain('away')
    act(() => q('count 1').click())
    expect(inside().document.querySelector('textarea')!.value).toBe('half')
    act(() => q('Move back into the Workstation').click())
    expect(screen.getByText('count 2')).toBeTruthy(); expect(screen.getByText('at home')).toBeTruthy()
    expect((screen.getByLabelText('draft') as HTMLTextAreaElement).value).toBe('half')
    expect(mounts).toBe(1)
  })
  // Its place was still known for a moment on the way back, and it counted as not opened yet: its contents were drawn anew, and unsaved edits were gone.
  it('is never drawn anew on the way back, with its place kept by its owner', () => {
    mounts = 0
    render(<Keeper />)
    fireEvent.click(screen.getByLabelText('Move to its own window'))
    tell({ name: last().name, type: 'place', place: PLACE })
    act(() => q('count 0').click()); act(() => q('Move back into the Workstation').click())
    expect(screen.getByText('count 1')).toBeTruthy(); expect(mounts).toBe(1)
  })
  // A window that closes strips the listeners of all that is still in it: opened again, nothing in it answered.
  it('leaves its window before that closes, and answers when it opens again, there at once', () => {
    const { rerender } = render(<Popup place={PLACE} />)
    const first = last()
    expect(inside().document.body.textContent).toContain('count 0')
    const box = inside().document.querySelector('[data-float-box]')!
    rerender(<Popup open={false} place={PLACE} />)
    expect(box.ownerDocument).toBe(document); expect(acts).toContainEqual([first.name, 'close'])
    rerender(<Popup place={PLACE} />)
    expect(last().name).not.toBe(first.name)
    act(() => q('count 0').click()); expect(q('count 1')).toBeTruthy()
  })
  it("the window's own close asks the popup, and one that stays open comes up", () => {
    vi.useFakeTimers()
    const onClose = vi.fn()
    render(<Popup place={PLACE} onClose={onClose} />)
    tell({ name: last().name, type: 'close' }); vi.advanceTimersByTime(100); vi.useRealTimers()
    expect(onClose).toHaveBeenCalledTimes(1); expect(acts).toContainEqual([last().name, 'raise']); expect(frontName()).toBe(last().name)
  })
  it('a window that died leaves a working popup in the Workstation', () => {
    render(<Keeper first={PLACE} />)
    tell({ name: last().name, type: 'gone' })
    fireEvent.click(screen.getByText('count 0')); expect(screen.getByText('count 1')).toBeTruthy()
  })
  it('has round corners, as Windows gives it, and square ones only while it fills the screen', () => {
    render(<Keeper first={PLACE} />)
    const square = () => inside().document.body.hasAttribute('data-square')
    expect(square()).toBe(false)
    tell({ name: last().name, type: 'place', place: { ...PLACE, max: true } }); expect(square()).toBe(true)
    tell({ name: last().name, type: 'place', place: PLACE }); expect(square()).toBe(false)
  })
  it('stays where it is when no window can be had', () => {
    vi.mocked(window.open).mockReturnValue(null)
    render(<Popup place={PLACE} />)
    fireEvent.click(screen.getByLabelText('Move to its own window')); expect(screen.getByText('at home')).toBeTruthy()
  })
  it('without the app around it (tests, a browser window of its own) it offers nothing', () => { delete window.floats; render(<Popup place={PLACE} />); expect(screen.queryByLabelText('Move to its own window')).toBeNull(); expect(screen.getByText('at home')).toBeTruthy() })
  // What waits for a list or a field that is not drawn yet never asks again: the keys were dead and the thread stood at its top.
  it('opening straight into its own window, its parts are there from the first effect on, and are told when it has its looks', async () => {
    const seen: string[] = [], readies: number[] = []
    function Early() {
      const float = useFloat({ name: 'early', title: 'Early', open: true, place: PLACE, onClose: () => {} })
      const ref = { current: null as HTMLElement | null }
      useEffect(() => { seen.push(ref.current ? 'there' : 'missing') }, [])
      readies.push(float.ready)
      return float.wrap(<p ref={el => { ref.current = el }}>x</p>)
    }
    render(<Early />)
    expect(seen).toEqual(['there']); expect(inside().document.querySelector('p')).toBeTruthy()
    await vi.waitFor(() => expect(acts).toContainEqual([last().name, 'show'])); expect(readies.at(-1)).toBe(1)
  })
  // Made in the other window, an element is no `Element` of this one, not even back here: Ctrl+W in the explorer then closed the canvas tab behind it.
  it('what was made there still counts as part of the explorer when it is back', () => {
    const made = document.createElement('iframe'); document.body.append(made)
    const el = made.contentDocument!.createElement('div'); el.dataset.fxWindow = 'w'; document.body.append(el); made.remove()
    expect(el instanceof Element).toBe(false); expect(inExplorer({ target: el } as unknown as Event)).toBe(true); expect(inExplorer({ target: window } as unknown as Event)).toBe(false); el.remove()
  })
  it('is raised by name, unless it has the keyboard', () => {
    render(<Popup place={PLACE} />)
    vi.spyOn(inside().document, 'hasFocus').mockReturnValue(false); expect(raiseFloat('test')).toBe(true)
    vi.spyOn(inside().document, 'hasFocus').mockReturnValue(true); expect(raiseFloat('test')).toBe(false); expect(raiseFloat('tes')).toBe(false)
  })
})

describe('what listens across windows', () => {
  it('hears those that open later, and stops in all of them', () => {
    const heard = vi.fn()
    const stop = inEveryWindow(h => { h.addEventListener('keydown', heard); return () => h.removeEventListener('keydown', heard) })
    render(<Popup place={PLACE} />)
    inside().dispatchEvent(new KeyboardEvent('keydown')); window.dispatchEvent(new KeyboardEvent('keydown')); expect(heard).toHaveBeenCalledTimes(2)
    stop(); inside().dispatchEvent(new KeyboardEvent('keydown')); expect(heard).toHaveBeenCalledTimes(2)
  })
  it('lets a window go when it closes, and stops listening in it', () => {
    const stopped = vi.fn()
    const stop = inEveryWindow(h => () => stopped(h === window ? 'home' : 'popup'))
    const { rerender } = render(<Popup place={PLACE} />)
    rerender(<Popup open={false} place={PLACE} />)
    expect(stopped.mock.calls).toEqual([['popup']]); expect(hosts.size).toBe(0)
    stop(); expect(stopped.mock.calls).toEqual([['popup'], ['home']])
  })
  it("a popup's keys are those of the window it stands in", () => {
    render(<Popup place={PLACE} />)
    const heard = vi.fn(), stop = keysOf({ current: inside().document.querySelector('textarea') }, heard)
    window.dispatchEvent(new KeyboardEvent('keydown')); expect(heard).not.toHaveBeenCalled()
    inside().dispatchEvent(new KeyboardEvent('keydown')); expect(heard).toHaveBeenCalledTimes(1); stop()
  })
})

describe('a dialog in a window of its own', () => {
  it('that waits for an answer holds the app, and a click there brings it up', () => {
    const onClose = vi.fn()
    render(<Modal title="Sure?" onClose={onClose}><p>Really</p></Modal>)
    fireEvent.click(screen.getByLabelText('Move to its own window'))
    const scrim = document.querySelector<HTMLElement>('.scrim')!
    expect(scrim.querySelector('[data-float-away="held"]')).toBeTruthy(); expect(dialogOpen()).toBe(true)
    fireEvent.mouseDown(scrim); fireEvent.click(scrim)
    expect(acts).toContainEqual([last().name, 'raise']); expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(inside().document.querySelector('p')!, { key: 'Escape' }); expect(onClose).toHaveBeenCalledTimes(1)
  })
  it('opens with the focus where it always was, not on the button that moves it', () => { render(<Modal title="Sure?" onClose={() => {}}><p>Really</p></Modal>); expect(document.activeElement?.getAttribute('aria-label')).toBe('Close') })
  it('that closes on a click outside lets the app be used instead', () => {
    render(<Modal title="Look" closeOnBackdrop onClose={() => {}}><p>Here</p></Modal>); expect(dialogOpen()).toBe(true); expect(dialogOpen('.scrim')).toBe(true)
    fireEvent.click(screen.getByLabelText('Move to its own window'))
    expect(document.querySelector('[data-float-away="free"]')).toBeTruthy(); expect(hosts.size).toBe(1)
    expect(dialogOpen()).toBe(false); expect(dialogOpen('.scrim')).toBe(false) // or Ctrl+N and the deck's keys would do nothing, with no dialog in sight
  })
})
