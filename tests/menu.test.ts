import { describe, expect, it } from 'vitest'
import { panelPlace } from '../src/renderer/ui/Menu'

// The composer's menus sit in the right column; their panels are wider than the column and used to be cut off by it.
describe('menu panel placement', () => {
  const view = { width: 1680, height: 1000 }
  const button = { top: 940, bottom: 972, left: 1300, right: 1400 }

  it('opens above a composer button, right-aligned, fixed to the window rather than the column', () => {
    expect(panelPlace(button, view, 400, true, 'right')).toEqual({ position: 'fixed', left: 1000, width: 400, maxHeight: 928, bottom: 64 })
  })

  it('opens below and left-aligned when asked', () => {
    expect(panelPlace({ top: 40, bottom: 68, left: 220, right: 248 }, view, 200, false, 'left')).toEqual({ position: 'fixed', left: 220, width: 200, maxHeight: 920, top: 72 })
  })

  it('stays inside the window on both sides', () => {
    expect(panelPlace({ top: 900, bottom: 930, left: 10, right: 120 }, view, 400, true, 'right').left).toBe(8)
    expect(panelPlace({ top: 40, bottom: 68, left: 1600, right: 1640 }, view, 400, false, 'left').left).toBe(1680 - 400 - 8)
  })
})
