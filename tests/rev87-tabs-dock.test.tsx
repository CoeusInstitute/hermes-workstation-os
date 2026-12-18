// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { BrowserDock, DOCK_PEEK_PX, type DockSection } from '../src/renderer/viewport/BrowserDock'

function dockProps(over: Partial<Parameters<typeof BrowserDock>[0]> = {}): Parameters<typeof BrowserDock>[0] {
  return {
    page: { title: 'Workspace', url: 'https://example.com/analytics/' },
    folded: true,
    onFold: vi.fn(),
    section: 'logins' as DockSection,
    onSection: vi.fn(),
    height: 260,
    onHeight: vi.fn(),
    nodes: [
      { id: 'f1', kind: 'folder' as const, parentId: null, order: 0, title: 'Workspace Links', open: false },
      { id: 'b1', kind: 'link' as const, parentId: 'f1', order: 0, title: 'Analytics', url: 'https://example.com/analytics/' },
      { id: 'b2', kind: 'link' as const, parentId: null, order: 1, title: 'GitHub', url: 'https://github.com/example-org' }
    ],
    onAddFolder: vi.fn(() => 'f-new'),
    onAddLink: vi.fn(() => true),
    onRename: vi.fn(),
    onRemove: vi.fn(),
    onMove: vi.fn(),
    onToggleOpen: vi.fn(),
    onOpen: vi.fn(),
    logs: [
      { level: 'error' as const, text: 'Boom', at: 1 },
      { level: 'info' as const, text: 'Ready', at: 2 }
    ],
    onRun: vi.fn(async () => {}),
    onClear: vi.fn(),
    logins: [
      { id: 'l1', site: 'example.com', username: 'work@example.com', updated: '2026-12-14' },
      { id: 'l2', site: 'alpha.example', username: 'a@example.com', updated: '2026-12-14' },
      { id: 'l3', site: 'beta.example', username: 'b@example.com', updated: '2026-12-14' },
      { id: 'l4', site: 'gamma.example', username: 'g@example.com', updated: '2026-12-14' },
      { id: 'l5', site: 'delta.example', username: 'd@example.com', updated: '2026-12-14' }
    ],
    neverSave: [],
    importing: false,
    lastImport: null,
    onClearImport: vi.fn(),
    onImportCsv: vi.fn(async () => {}),
    onFill: vi.fn(async () => {}),
    onSaveLogin: vi.fn(async () => {}),
    onRemoveLogin: vi.fn(),
    onRemoveNeverSave: vi.fn(async () => {}),
    history: [
      { id: 'h1', title: 'Today Page', url: 'https://today.example/', at: Date.now() },
      { id: 'h2', title: 'Old Page', url: 'https://old.example/', at: Date.now() - 5 * 86_400_000 }
    ],
    onRemoveHistory: vi.fn(),
    onClearHistory: vi.fn(),
    downloads: [],
    onOpenFile: vi.fn(),
    onRevealFile: vi.fn(),
    onRemoveDownload: vi.fn(),
    onClearDownloads: vi.fn(),
    onInspect: vi.fn(),
    loginError: null,
    ...over
  }
}

describe('Rev 87: Hidden auto-peek bottom drawer & horizontal workbench layouts', () => {
  it('hides the collapsed dock bar off-screen and reveals it when the 10px bottom sensor zone is hovered', () => {
    expect(DOCK_PEEK_PX).toBe(10)
    const { container } = render(<BrowserDock {...dockProps({ folded: true })} />)
    const dock = container.querySelector('[data-browser-dock]')!
    const zone = container.querySelector('[data-dock-peek-zone]')!
    expect(dock.getAttribute('data-dock-state')).toBe('hidden')
    expect(dock.className).toContain('translate-y-full')

    fireEvent.mouseEnter(zone)
    expect(dock.getAttribute('data-dock-state')).toBe('peek')
    expect(dock.className).toContain('translate-y-0')
  })

  it('renders Logins with a pinned Matches-this-page rail, A-Z filter, and multi-column grid', () => {
    const { container } = render(<BrowserDock {...dockProps({ folded: false, section: 'logins' })} />)
    expect(screen.getByLabelText('Logins matching this page')).toBeTruthy()
    const grid = container.querySelector('[data-dock-grid="logins"] ul')!
    expect(grid.className).toContain('grid-cols-[repeat(auto-fill,minmax(260px,1fr))]')
    // Clicking 'G' filters the other logins down to gamma.example while keeping the page match pinned.
    fireEvent.click(screen.getByRole('button', { name: 'G' }))
    expect(screen.getByText('gamma.example')).toBeTruthy()
    expect(screen.queryByText('alpha.example')).toBeNull()
    expect(screen.getByText('example.com')).toBeTruthy()
  })

  it('renders Bookmarks with a folder rail + multi-column card grid (including links inside closed folders), History proportional columns, and split Console', () => {
    const { rerender, container } = render(<BrowserDock {...dockProps({ folded: false, section: 'bookmarks' })} />)
    expect(screen.getByLabelText('Bookmark folders')).toBeTruthy()
    expect(container.querySelector('[data-dock-grid="bookmarks"] .grid')).toBeTruthy()
    // Link inside a collapsed folder (open: false) must still appear in "All bookmarks".
    expect(screen.getByText('Analytics')).toBeTruthy()

    rerender(<BrowserDock {...dockProps({ folded: false, section: 'history' })} />)
    expect(container.querySelector('[data-dock-grid="history"] .grid')).toBeTruthy()

    rerender(<BrowserDock {...dockProps({ folded: false, section: 'console' })} />)
    expect(screen.getByRole('button', { name: 'Errors (1)' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Errors (1)' }))
    expect(screen.getByText('Boom')).toBeTruthy()
    expect(screen.queryByText('Ready')).toBeNull()
  })
})
