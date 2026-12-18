import { describe, expect, it } from 'vitest'
import { shortcutKey } from '../src/main/browser'
import { withActive } from '../src/renderer/viewport/activated'

describe('withActive', () => {
  it('adds the active tab and keeps earlier ones', () => {
    const a = withActive(new Set(['graph']), 'a')
    expect([...withActive(a, 'b')]).toEqual(['graph', 'a', 'b'])
  })
  it('returns the same set when already seen', () => {
    const s = new Set(['a'])
    expect(withActive(s, 'a')).toBe(s)
  })
})

describe('shortcutKey', () => {
  const k = (key: string, o: object = {}) => ({ type: 'keyDown', control: true, alt: false, shift: false, key, ...o })
  it('accepts Ctrl+T, Ctrl+W, Ctrl+L, Ctrl+R, Ctrl+P, F5, Alt+Arrows and Zoom shortcuts', () => {
    expect(shortcutKey(k('t'))).toBe('t')
    expect(shortcutKey(k('W'))).toBe('w')
    expect(shortcutKey(k('l'))).toBe('l')
    expect(shortcutKey(k('r'))).toBe('r')
    expect(shortcutKey(k('p'))).toBe('p')
    expect(shortcutKey({ type: 'keyDown', control: false, alt: false, shift: false, key: 'F5' })).toBe('r')
    expect(shortcutKey({ type: 'keyDown', control: false, alt: true, shift: false, key: 'ArrowLeft' })).toBe('alt+left')
    expect(shortcutKey({ type: 'keyDown', control: false, alt: true, shift: false, key: 'ArrowRight' })).toBe('alt+right')
    expect(shortcutKey(k('='))).toBe('zoom+')
    expect(shortcutKey(k('-'))).toBe('zoom-')
    expect(shortcutKey(k('0'))).toBe('zoom0')
  })
  it('ignores other keys, modifiers and key-up', () => {
    expect(shortcutKey(k('q'))).toBeNull()
    expect(shortcutKey(k('t', { shift: true }))).toBeNull()
    expect(shortcutKey(k('t', { alt: true }))).toBeNull()
    expect(shortcutKey(k('t', { control: false }))).toBeNull()
    expect(shortcutKey(k('t', { type: 'keyUp' }))).toBeNull()
  })
})
