import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { shortcutKey } from '../src/main/browser'
import { computeVisibleCount, useBookmarksBar } from '../src/renderer/viewport/BookmarksBar'

const readSrc = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')

describe('rev 43: Chromium-style horizontal bookmarks bar', () => {
  it('computes visible prefix count accurately without clipping and reserves overflow button width only when needed', () => {
    expect(computeVisibleCount([], 500)).toBe(0)
    expect(computeVisibleCount([100, 100, 100], 310, 28, 2)).toBe(3) // 304 <= 310 -> all fit, no overflow chevron needed
    expect(computeVisibleCount([100, 100, 100], 300, 28, 2)).toBe(2) // 304 > 300 -> budget 270 -> 2 items (202 <= 270)
    expect(computeVisibleCount([120, 120, 120, 120], 280, 28, 2)).toBe(2) // budget 250 -> 120+2+120=242 <= 250
    expect(computeVisibleCount([260, 100], 200, 28, 2)).toBe(0) // even first item overflows -> goes into overflow menu
  })

  it('forwards Ctrl+Shift+B from guest webviews and shares bar visibility across all open tabs', () => {
    expect(shortcutKey({ type: 'keyDown', control: true, alt: false, shift: true, key: 'B' })).toBe('shift+b')
    expect(shortcutKey({ type: 'keyDown', control: true, alt: false, shift: false, key: 'b' })).toBeNull()

    useBookmarksBar.getState().setVisible(false)
    expect(useBookmarksBar.getState().visible).toBe(false)
    useBookmarksBar.getState().toggle()
    expect(useBookmarksBar.getState().visible).toBe(true)
  })

  it('wires BookmarksBar directly under BrowserTab address bar with hover-switch, cascading folders, overflow, two-click delete, and no external favicon fetches', () => {
    const bar = readSrc('src/renderer/viewport/BookmarksBar.tsx')
    expect(bar).toContain('data-bookmarks-bar')
    expect(bar).toContain('data-bm-overflow')
    expect(bar).toContain('data-bm-menu={folderId}')
    expect(bar).toContain('if (two.confirm(`bmbar:${context.node!.id}`))')
    expect(bar).not.toMatch(/google\.com\/s2\/favicons|<img\b/)

    const tab = readSrc('src/renderer/viewport/BrowserTab.tsx')
    expect(tab).toContain('<BookmarksBar')
    expect(tab).toContain("key === 'shift+b'")
    expect(tab).toContain('useTabs.getState().openWeb(url, true, false, undefined, prof)')
  })
})
