// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handedOver, progId, regFile } from '../src/main/fileTypes'
import { useRowMenu } from '../src/renderer/ui/rowMenu'
import { isRunnable, viewerFor } from '../src/shared/canvasFiles'
import { FILE_KINDS } from '../src/shared/fileTypes'

afterEach(cleanup)

describe('revision 126: the right-click menu of a row', () => {
  const once = vi.fn(), wipe = vi.fn()
  function Row() {
    const m = useRowMenu()
    return <div data-testid="row" onContextMenu={e => m.open(e, 'Thing', 'About it: ', [{ label: 'Do it', on: once }, false, { label: 'Delete', sure: 'Click again', on: wipe }])}>text<input aria-label="field" />{m.menu}</div>
  }
  it('runs a row at once, and asks for a second click for what cannot be undone', () => {
    render(<Row />)
    fireEvent.contextMenu(screen.getByTestId('row'))
    expect(screen.getAllByRole('menuitem').map(e => e.textContent)).toEqual(['Do it', 'Delete', 'Ask in chat'])
    fireEvent.click(screen.getByText('Delete'))
    expect(wipe).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Click again')) // the second half of a double click
    expect(wipe).not.toHaveBeenCalled()
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1000)
    fireEvent.click(screen.getByText('Click again'))
    later.mockRestore()
    expect(wipe).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
  })
  it('leaves a field and marked text to the menu that has Cut, Copy and Paste', () => {
    render(<Row />)
    fireEvent.contextMenu(screen.getByLabelText('field'))
    expect(screen.queryByRole('menu')).toBeNull()
    getSelection()!.selectAllChildren(screen.getByTestId('row'))
    fireEvent.contextMenu(screen.getByTestId('row'))
    expect(screen.queryByRole('menu')).toBeNull()
    getSelection()!.removeAllRanges()
  })
})

describe('revision 126: opening files with the Workstation from Windows', () => {
  const exe = 'D:\\My apps\\x\\Hermes Workstation.exe'
  it('offers only what the canvas shows, and no program or script', () => {
    for (const ext of FILE_KINDS.flatMap(k => k.exts)) { expect(isRunnable(`a.${ext}`), ext).toBe(false); expect(viewerFor(`a.${ext}`), ext).not.toBe('other') }
  })
  it('writes for this user only, quotes the address, and never touches the default the user chose', () => {
    const on = regFile(exe, true), off = regFile(exe, false)
    for (const text of [on, off]) { expect(text).not.toMatch(/HKEY_(?!CURRENT_USER)/); expect(text).not.toContain('UserChoice') }
    expect(on).toContain('@="\\"D:\\\\My apps\\\\x\\\\Hermes Workstation.exe\\" \\"%1\\""')
    expect(on).toContain(`".pdf"="${progId('Pdf')}"`)
    // An ending is only added to or taken from: other programs' rows, and the ending itself, are never dropped.
    expect(on + off).not.toMatch(/\[-HKEY_CURRENT_USER\\Software\\Classes\\\./)
    expect(off).toContain(`"${progId('Pdf')}"=-`)
    expect(off).toContain('"Hermes Workstation"=-')
  })
  it('takes files and folders that exist from the arguments, and nothing else', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hw-open-')), file = join(dir, 'a b.pdf')
    writeFileSync(file, 'x')
    expect(handedOver(['app.exe', '--flag', file, dir, join(dir, 'gone.pdf'), '\\\\server\\share\\x.pdf', 'relative.pdf', 'https://example.com'])).toEqual([{ path: file, dir: false }, { path: dir, dir: true }])
  })
})
