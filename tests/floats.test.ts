import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFloats } from '../src/main/floats'
import { placeFloat, readSpec, writeSpec } from '../src/shared/float'

const LEFT = { x: 0, y: 0, width: 1920, height: 1040 }, ABOVE = { x: 0, y: -1600, width: 3840, height: 1600 }
const OWNER = { x: 100, y: 100, width: 1600, height: 900 }

describe('where a popup of its own window opens', () => {
  it('the wish survives the trip through a feature string, negative places included, and nothing else does', () => {
    expect(readSpec(writeSpec({ w: 700.4, h: 500, x: -1668, y: -1426, max: undefined }))).toEqual({ w: 700, h: 500, x: -1668, y: -1426 })
    expect(readSpec('popup,width=9,w=abc,evil=1')).toEqual({ w: 720, h: 540 })
  })
  it('dragged out it lands under the pointer, held where it was held, on the screen the pointer is on', () => {
    expect(placeFloat({ w: 700, h: 500, gx: 200, gy: 15 }, [LEFT, ABOVE], { x: 2500, y: -900 }, OWNER)).toEqual({ x: 2300, y: -915, width: 700, height: 500 })
  })
  it('it is whole on that screen, and never larger', () => {
    expect(placeFloat({ w: 700, h: 500, gx: 5, gy: 5 }, [LEFT], { x: 1900, y: 1030 }, OWNER)).toEqual({ x: 1220, y: 540, width: 700, height: 500 })
    expect(placeFloat({ w: 5000, h: 5000, dx: 0, dy: 0 }, [LEFT], { x: 0, y: 0 }, OWNER)).toEqual(LEFT)
  })
  it('by its button it stays where it was', () => {
    expect(placeFloat({ w: 700, h: 500, dx: 300, dy: 80 }, [LEFT, ABOVE], { x: 0, y: 0 }, OWNER)).toMatchObject({ x: 400, y: 180 })
  })
  it('it returns to the screen it stood on, or to the Workstation when that screen is gone', () => {
    const spec = { w: 700, h: 500, x: 60, y: -1540 }
    expect(placeFloat(spec, [LEFT, ABOVE], { x: 0, y: 0 }, OWNER)).toMatchObject({ x: 60, y: -1540 })
    expect(placeFloat(spec, [LEFT], { x: 0, y: 0 }, OWNER)).toMatchObject({ x: 550, y: 300 })
  })
})

class Win extends EventEmitter {
  webContents = {}; bounds = { x: 0, y: 0, width: 0, height: 0 }; gone = false; min = false; calls: string[] = []
  isDestroyed = () => this.gone; isMaximized = () => false; isMinimized = () => this.min; isFocused = () => false
  setBounds = (b: any) => { this.bounds = b }; getNormalBounds = () => this.bounds
  show = () => this.calls.push('show'); showInactive = () => this.calls.push('showInactive'); moveTop = () => this.calls.push('moveTop'); focus = () => this.calls.push('focus'); restore = () => this.calls.push('restore')
  destroy = () => { this.gone = true; this.emit('closed') }
}
describe('the windows of the popups, in main', () => {
  let sent: any[], throttle: boolean[], floats: ReturnType<typeof createFloats>
  const owner = { isDestroyed: () => false, getContentBounds: () => OWNER, webContents: { send: (_c: string, e: unknown) => sent.push(e), setBackgroundThrottling: (on: boolean) => throttle.push(on) } }
  const NAME = 'hw-float:rapid:1'
  const make = (name = NAME) => {
    const answer = floats.allow({ url: 'about:blank', frameName: name, features: writeSpec({ w: 700, h: 500, dx: 0, dy: 0 }) }) as any
    const win = new Win(); floats.adopt(win as any, { frameName: name, options: answer.overrideBrowserWindowOptions } as any)
    return win
  }
  beforeEach(() => {
    vi.useFakeTimers(); sent = []; throttle = []
    floats = createFloats({ owner: () => owner as any, screens: () => ({ areas: [LEFT], pointer: { x: 0, y: 0 } }), opened: () => {}, fromOwner: () => {} })
  })
  it('opens only an empty page under a name of its form, without a preload; anything else is not its business or denied', () => {
    expect(floats.allow({ url: 'https://x.test', frameName: '', features: '' })).toBeNull()
    expect(floats.allow({ url: 'https://x.test', frameName: NAME, features: '' })).toEqual({ action: 'deny' })
    expect(floats.allow({ url: 'about:blank', frameName: 'hw-float:a b', features: '' })).toEqual({ action: 'deny' })
    const ok = floats.allow({ url: 'about:blank', frameName: NAME, features: '' }) as any
    expect(ok.overrideBrowserWindowOptions.webPreferences).toMatchObject({ preload: undefined, sandbox: true, contextIsolation: true, nodeIntegration: false })
  })
  it('its own close asks the page first; only the page closes it', () => {
    const win = make(), prevent = vi.fn()
    win.emit('close', { preventDefault: prevent })
    expect(prevent).toHaveBeenCalled(); expect(sent).toEqual([{ name: NAME, type: 'close' }]); expect(win.gone).toBe(false)
    floats.act(NAME, 'close')
    expect(win.gone).toBe(true); expect(sent).toHaveLength(1) // and is not told of what it did itself
  })
  it('while the app quits nothing is asked, so a quit that is called off leaves every popup as it was', () => {
    const win = make(), prevent = vi.fn()
    floats.setQuitting(true); win.emit('close', { preventDefault: prevent }); expect(prevent).toHaveBeenCalled(); expect(sent).toEqual([])
    floats.setQuitting(false); win.emit('close', { preventDefault: prevent }); expect(sent).toHaveLength(1)
  })
  it('one that dies by itself is reported', () => { make().destroy(); expect(sent).toEqual([{ name: NAME, type: 'gone' }]) })
  it('brought up by Hermes it takes no focus; by the user it does, out of the taskbar too', () => {
    const win = make(); win.min = true
    floats.act(NAME, 'raise-quiet'); expect(win.calls).toEqual(['showInactive', 'moveTop'])
    win.calls = []; floats.act(NAME, 'raise'); expect(win.calls).toEqual(['restore', 'show', 'focus'])
  })
  it('its place is told once it rests, and as it was asked for when the screen rounds it', () => {
    const win = make()
    win.bounds = { ...win.bounds, width: 702, height: 502 }; win.emit('show'); vi.advanceTimersByTime(250)
    expect(sent.at(-1)).toMatchObject({ type: 'place', place: { w: 700, h: 500 } })
    win.bounds = { x: 900, y: 40, width: 800, height: 600 }; win.emit('move'); win.emit('move'); vi.advanceTimersByTime(250)
    expect(sent.at(-1)).toMatchObject({ place: { x: 900, y: 40, w: 800, h: 600 } }); expect(sent).toHaveLength(2)
  })
  it('the page that draws them keeps its pace while there are any', () => {
    make(); make('hw-float:fx:2'); expect(throttle.at(-1)).toBe(false)
    floats.closeAll(); expect(throttle.at(-1)).toBe(true)
  })
})
