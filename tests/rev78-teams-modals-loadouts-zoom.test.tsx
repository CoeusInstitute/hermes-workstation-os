// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isMicrosoftTeamsUrl, userAgentFor } from '../src/main/browser'
import { createPopouts, type PopoutSlots } from '../src/main/popouts'
import { cleanPopoutBounds, cleanPopoutWindowSpec } from '../src/shared/popout'
import { DeleteDialog } from '../src/renderer/sessions/DeleteDialog'
import { clampDragOffset, Modal } from '../src/renderer/ui/Modal'
import { TerminalLoader, TerminalSpinner } from '../src/renderer/ui/TerminalLoader'
import { BOOKMARK_DROPDOWN_WIDTH, BOOKMARK_FLYOUT_WIDTH } from '../src/renderer/viewport/BookmarksBar'
import { nextZoomPercent, ZOOM_STEPS } from '../src/renderer/viewport/BrowserTab'
import { captureActiveLoadoutIndex, popoutWindowSignature, useLoadouts, validLoadouts } from '../src/renderer/viewport/loadouts'
import { applyLoadout, useTabs } from '../src/renderer/viewport/useTabs'

const readSrc = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')

describe('Rev 78: Microsoft Teams fix, wider bookmarks, universal movable modals, full loadouts, Alt+Scroll zoom & terminal loader', () => {
  beforeEach(() => {
    useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {}, fresh: {}, rev: {}, owner: {}, warm: {} })
    useLoadouts.setState({ loadouts: [], seeded: true })
  })

  afterEach(() => cleanup())

  it('strips Electron/x on Microsoft Teams hosts while keeping cleanUa everywhere else and nativeUa on Google auth', () => {
    const native = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Hermes-Workstation/0.1.0 Chrome/152.0.7977.169 Electron/44.11.1 Safari/537.36'
    const clean = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.169 Electron/44.11.1 Safari/537.36'
    const noElectron = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.169 Safari/537.36'

    for (const url of ['https://teams.microsoft.com/', 'https://teams.microsoft.com/v2/', 'https://teams.cloud.microsoft/', 'https://teams.live.com/']) {
      expect(isMicrosoftTeamsUrl(url)).toBe(true)
      expect(userAgentFor(url, native, clean)).toBe(noElectron)
    }
    // Positive controls: Cloudflare & ordinary sites MUST keep Electron/x, Google auth keeps nativeUa.
    expect(isMicrosoftTeamsUrl('https://dash.cloudflare.com/login')).toBe(false)
    expect(userAgentFor('https://dash.cloudflare.com/login', native, clean)).toBe(clean)
    expect(userAgentFor('https://accounts.google.com/v3/signin', native, clean)).toBe(native)
    expect(userAgentFor('https://login.microsoftonline.com/common/oauth2', native, clean)).toBe(noElectron)
  })

  it('widens bookmark folder dropdowns and flyouts for readable titles and domains', () => {
    expect(BOOKMARK_DROPDOWN_WIDTH).toBeGreaterThanOrEqual(400)
    expect(BOOKMARK_FLYOUT_WIDTH).toBeGreaterThanOrEqual(360)
  })

  it('clamps modal drag offsets inside viewport bounds and lets modals move smoothly by header drag', () => {
    const clamped = clampDragOffset({ left: 300, top: 200, width: 420, height: 220 }, { x: 2000, y: -500 }, { width: 1280, height: 800 })
    expect(300 + clamped.x + 420).toBeLessThanOrEqual(1280 - 16)
    expect(200 + clamped.y).toBeGreaterThanOrEqual(16)

    const onClose = vi.fn()
    render(
      <Modal title="Test modal" onClose={onClose} footer={<button type="button" className="btn btn-primary">OK</button>}>
        <p>Movable body</p>
      </Modal>
    )
    // Fixed Modal portals onto document.body so it escapes ancestor stacking contexts.
    const handle = document.body.querySelector('[data-modal-drag]') as HTMLElement
    expect(handle).not.toBeNull()
    const card = document.body.querySelector('.modal-card') as HTMLElement
    vi.spyOn(card, 'getBoundingClientRect').mockReturnValue({ left: 400, top: 250, width: 420, height: 200, right: 820, bottom: 450, x: 400, y: 250, toJSON: () => {} })

    fireEvent.pointerDown(handle, { button: 0, clientX: 500, clientY: 260, pointerId: 1 })
    fireEvent.pointerMove(handle, { clientX: 580, clientY: 310, pointerId: 1 })
    fireEvent.pointerUp(handle, { pointerId: 1 })
    expect(card.style.transform).toBe('translate3d(80px, 50px, 0px)')

    // Double-click re-centers cleanly.
    fireEvent.doubleClick(handle)
    expect(card.style.transform).toBe('')
  })

  it('renders DeleteDialog with danger styling and futuristic TerminalLoader while busy', () => {
    const onDelete = vi.fn()
    const onKeep = vi.fn()
    const { rerender } = render(<DeleteDialog title="Sprint Notes" busy={false} error="" onDelete={onDelete} onKeep={onKeep} />)
    expect(screen.getByRole('button', { name: 'Keep it' }).className).toContain('btn-secondary')
    expect(screen.getByRole('button', { name: 'Delete session' }).className).toContain('btn-danger')
    expect(document.body.querySelector('[data-term-loader]')).toBeNull()

    // While busy: futuristic terminal telemetry strip + inline equalizer appear and buttons disable cleanly.
    rerender(<DeleteDialog title="Sprint Notes" busy error="" onDelete={onDelete} onKeep={onKeep} />)
    const loader = document.body.querySelector('[data-term-loader]')
    expect(loader).not.toBeNull()
    expect(loader?.getAttribute('data-tone')).toBe('danger')
    expect(document.body.querySelector('[data-term-spinner]')).not.toBeNull()
    expect((screen.getByRole('button', { name: 'Keep it' }) as HTMLButtonElement).disabled).toBe(true)

    // Standalone TerminalLoader + TerminalSpinner render cleanly.
    const { container: c2 } = render(<div><TerminalLoader label="Syncing" detail="12ms" /><TerminalSpinner tone="info" /></div>)
    expect(c2.querySelector('[data-term-loader]')?.textContent).toContain('Syncing')
  })

  it('saves and restores exact canvas tab rail positions, active tab, Work/Personal profiles, and popped-out browser windows', () => {
    // 1. Validate popout window spec sanitization (security positive control: drops file: URLs and bogus bounds).
    expect(cleanPopoutBounds({ x: 100, y: 50, width: 1200, height: 800 })).toEqual({ x: 100, y: 50, width: 1200, height: 800 })
    expect(cleanPopoutBounds({ x: 100, y: 50, width: 10, height: 10 })).toBeUndefined()
    const spec = cleanPopoutWindowSpec({
      slot: '2',
      bounds: { x: 1920, y: 40, width: 1280, height: 900 },
      maximized: true,
      activeIndex: 1,
      tabs: [
        { kind: 'web', url: 'https://teams.microsoft.com/v2/', profile: 'work' },
        { kind: 'web', url: 'https://calendar.google.com/', profile: 'personal' },
        { kind: 'web', url: 'file:///C:/secret.html' }
      ]
    })
    expect(spec).toEqual({
      slot: '2',
      bounds: { x: 1920, y: 40, width: 1280, height: 900 },
      maximized: true,
      activeIndex: 1,
      tabs: [
        { kind: 'web', url: 'https://teams.microsoft.com/v2/', profile: 'work' },
        { kind: 'web', url: 'https://calendar.google.com/', profile: 'personal' }
      ]
    })

    // 2. Save loadout with exact rail order, active tab index, and popped-out window spec.
    const tabs = useTabs.getState()
    const t1 = tabs.openWeb('https://github.com/', false, true, undefined, 'work')
    const t2 = tabs.openWeb('https://calendar.google.com/', false, true, undefined, 'personal')
    const t3 = tabs.openMail('outlook')
    expect(captureActiveLoadoutIndex(useTabs.getState().tabs, t2)).toBe(1)

    const saved = useLoadouts.getState().save('Full Ops', useTabs.getState().tabs, undefined, { activeId: t2, windows: [spec!] })!
    expect(saved.activeIndex).toBe(1)
    expect(saved.windows).toHaveLength(1)
    expect(validLoadouts([saved])[0].windows).toHaveLength(1)

    // 3. Reorder tabs + open an extra tab, then restore loadout -> exact rail order 1..3 + active tab restored, extra tab kept after!
    useTabs.getState().move(t3, 1) // scramble order: graph, outlook, github, calendar(personal)
    const extra = useTabs.getState().openWeb('https://example.com/')
    expect(useTabs.getState().tabs.map(t => t.id)).toEqual(['graph', t3, t1, t2, extra])

    const res = applyLoadout(saved.items, saved.activeIndex)
    expect(res.opened).toBe(0)
    expect(res.existing).toBe(3)
    expect(useTabs.getState().tabs.map(t => t.id)).toEqual(['graph', t1, t2, t3, extra])
    expect(useTabs.getState().active).toBe(t2)

    // 4. Multi-tab popout restoration in main (`createPopouts.openWindow`) + live geometry snapshot.
    let file: PopoutSlots = {}
    const created: Array<{ slot: string; saved: unknown; query: Record<string, string> }> = []
    const popouts = createPopouts({
      read: () => structuredClone(file),
      write: s => { file = structuredClone(s) },
      create: (slot, savedBounds) => {
        const win: any = new EventEmitter()
        win.webContents = { id: 50 + created.length }
        win.isDestroyed = () => false
        win.getNormalBounds = () => ({ x: 1920, y: 40, width: 1280, height: 900 })
        win.isMaximized = () => true
        created.push({ slot, saved: savedBounds, query: {} })
        return win
      },
      load: (_win, query) => { created[created.length - 1].query = query }
    })
    expect(popouts.openWindow(spec!)).toBe(true)
    expect(created[0].saved).toEqual({ bounds: { x: 1920, y: 40, width: 1280, height: 900 }, maximized: true })
    expect(JSON.parse(created[0].query.tabs)).toHaveLength(2)
    expect(created[0].query.activeIndex).toBe('1')
    expect(popouts.geometries()).toEqual([{ slot: '1', bounds: { x: 1920, y: 40, width: 1280, height: 900 }, maximized: true }])
    expect(popoutWindowSignature(spec!.tabs)).toContain('web:personal:https://calendar.google.com/')
  })

  it('steps magnification cleanly for Alt + mouse scroll and wires guest preload zoom wheel without exposing globals', () => {
    expect(ZOOM_STEPS).toContain(100)
    expect(nextZoomPercent(100, 'in')).toBe(110)
    expect(nextZoomPercent(110, 'in')).toBe(125)
    expect(nextZoomPercent(100, 'out')).toBe(90)
    expect(nextZoomPercent(300, 'in')).toBe(300)
    expect(nextZoomPercent(25, 'out')).toBe(25)
    expect(nextZoomPercent(175, 'reset')).toBe(100)

    const guest = readSrc('src/preload/guest.ts')
    expect(guest).toContain("ipcRenderer.send('guest:zoom-wheel'")
    expect(guest).not.toContain('exposeInMainWorld')
    const main = readSrc('src/main/index.ts')
    expect(main).toContain("ipcMain.on('guest:zoom-wheel'")
    expect(main).toContain("ipcMain.handle('popout:layout-snapshot'")
    expect(main).toContain("ipcMain.handle('popout:open-window'")
  })
})
