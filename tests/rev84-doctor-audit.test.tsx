// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shortcutKey } from '../src/main/browser'
import { humanSchedule } from '../src/renderer/cron/cronLogic'
import { canSleepTab, isTabSleepHeld, setTabSleepHold } from '../src/renderer/viewport/activated'
import { Modal, clampDragOffset } from '../src/renderer/ui/Modal'

const read = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8')

afterEach(() => {
  cleanup()
  setTabSleepHold('t1', false)
})

describe('Rev 84: Workstation doctor audit fixes & positive controls', () => {
  it('enforces main-window sender checks on previously unguarded privileged IPC channels', () => {
    const idx = read('src/main/index.ts')
    expect(idx).toMatch(/ipcMain\.handle\('app:open-native',\s*event\s*=>\s*\{\s*fromMainWindow\(event\)/)
    expect(idx).toMatch(/ipcMain\.handle\('stats:cost',\s*\(event,\s*id: unknown\)\s*=>\s*\{\s*fromMainWindow\(event\)/)
    expect(idx).toMatch(/ipcMain\.handle\('stats:costs',\s*event\s*=>\s*\{\s*fromMainWindow\(event\)/)
    expect(idx).toMatch(/ipcMain\.handle\('models:catalog',\s*\(event,\s*force\?: unknown\)\s*=>\s*\{\s*fromMainWindow\(event\)/)
    expect(idx).toMatch(/ipcMain\.handle\('stats:figures',\s*\(event,\s*id: unknown\)\s*=>\s*\{\s*fromMainWindow\(event\)/)
    expect(idx).toMatch(/ipcMain\.handle\('stats:files',\s*\(event,\s*id: unknown\)\s*=>\s*\{\s*fromMainWindow\(event\)/)
    expect(idx).toMatch(/ipcMain\.handle\('popout:tabs-all',\s*event\s*=>\s*\{\s*fromMainWindow\(event\)/)
    expect(idx).toContain('registerSysInfoIpc(ipcMain, fromMainWindow)')
    expect(read('src/main/sysinfo.ts')).toContain('fromMainWindow(event)')
  })

  it('scopes browser site permission grants by profile and forwards F5 / bare Escape shortcuts', () => {
    const perms = read('src/main/browserPermissions.ts')
    expect(perms).toMatch(/attachSession\(ses: Session, isFilePartition: boolean, profile: BrowserProfile = 'work'\)/)
    expect(perms).toMatch(/getSiteGrant\(origin, perm, profile\)/)
    expect(perms).toContain("promptExternal(host: WebContents | null, origin: string, url: string, profile: BrowserProfile = 'work')")

    expect(shortcutKey({ type: 'keyDown', key: 'F5', control: false, alt: false, shift: false })).toBe('r')
    expect(shortcutKey({ type: 'keyDown', key: 'Escape', control: false, alt: false, shift: false })).toBe('escape')
    expect(shortcutKey({ type: 'keyDown', key: 'Escape', control: true, alt: false, shift: false })).toBeNull()
  })

  it('hardens favicons byte cap, voice reset generation guard, and CLI login exact-match priority', () => {
    expect(read('src/main/favicons.ts')).toContain('MAX_FAVICON_FETCH_BYTES')
    expect(read('src/main/favicons.ts')).toContain('res.body.getReader')
    const voice = read('src/main/voice.ts')
    expect(voice).toContain('voiceGeneration')
    expect(voice).toContain('voice stream cancelled by reset')
    const cli = read('cli/canvas.mjs')
    expect(cli).toContain('String(login.id) === request.body.login')
    expect(cli).toContain('s === `www.${wanted}`')
  })

  it('Modal portals to document.body, traps focus, restores focus, and ignores drag-out backdrop clicks', () => {
    const opener = document.createElement('button')
    opener.textContent = 'Open modal'
    document.body.appendChild(opener)
    opener.focus()
    expect(document.activeElement).toBe(opener)

    const onClose = vi.fn()
    const { container, unmount } = render(
      <Modal title="Audit dialog" closeOnBackdrop onClose={onClose} footer={<button type="button">Save</button>}>
        <input aria-label="Name" />
      </Modal>
    )
    // Portaled to document.body (outside container) so stacking contexts never trap it.
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement
    expect(dialog).not.toBeNull()
    expect(document.activeElement).toBe(screen.getByLabelText('Name'))

    // Drag-selecting text from inside the modal out onto the scrim must NOT close it (positive control).
    const scrim = document.body.querySelector('.scrim') as HTMLElement
    fireEvent.mouseDown(screen.getByLabelText('Name'))
    fireEvent.click(scrim)
    expect(onClose).not.toHaveBeenCalled()

    // Genuine scrim click (both mousedown and click on scrim) closes it.
    fireEvent.mouseDown(scrim)
    fireEvent.click(scrim)
    expect(onClose).toHaveBeenCalledTimes(1)

    unmount()
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  it('clamps parent-bounded floating panels strictly within their column rect', () => {
    const col = { left: 1120, top: 80, width: 320, height: 760 }
    const base = { left: 1136, top: 96, width: 288, height: 180 }
    const pushedLeft = clampDragOffset(base, { x: -500, y: -400 }, col, 8)
    expect(base.left + pushedLeft.x).toBeGreaterThanOrEqual(col.left + 8)
    expect(base.top + pushedLeft.y).toBeGreaterThanOrEqual(col.top + 8)
    const pushedRight = clampDragOffset(base, { x: 500, y: 1200 }, col, 8)
    expect(base.left + pushedRight.x + base.width).toBeLessThanOrEqual(col.left + col.width - 8)
    expect(base.top + pushedRight.y).toBeLessThanOrEqual(col.top + col.height - 56)
  })

  it('prevents Tab Sleeping while a background tab holds queued Annotate comments', () => {
    const tab = { id: 't1', kind: 'web' }
    expect(canSleepTab(tab, { active: 'other', isHeld: isTabSleepHeld })).toBe(true)
    setTabSleepHold('t1', true)
    expect(canSleepTab(tab, { active: 'other', isHeld: isTabSleepHeld })).toBe(false)
    setTabSleepHold('t1', false)
    expect(canSleepTab(tab, { active: 'other', isHeld: isTabSleepHeld })).toBe(true)
  })

  it('humanizes multi-day and weekday-range cron expressions accurately', () => {
    expect(humanSchedule('0 12 * * 4,5')).toBe('Thu, Fri 12:00')
    expect(humanSchedule('15 8 * * 1-5')).toBe('Weekdays 08:15')
    expect(humanSchedule('30 9 * * 7')).toBe('Sundays 09:30')
  })

  it('uses prose-hw and safeMarkdownUrl in ObsidianTab and keeps SessionFilesPanel drag parent-bounded', () => {
    const obs = read('src/renderer/plugins/ObsidianTab.tsx')
    expect(obs).toContain('prose-hw')
    expect(obs).not.toContain('prose-chat')
    expect(obs).toContain('safeMarkdownUrl')
    expect(read('src/renderer/chat/SessionFilesPanel.tsx')).toContain("useModalDrag(true, 'parent')")
  })
})
