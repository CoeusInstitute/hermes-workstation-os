// @vitest-environment jsdom
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

const shell = vi.hoisted(() => ({ showItemInFolder: vi.fn(), openPath: vi.fn(async () => '') }))
vi.mock('electron', () => ({ app: { on: () => {} }, BrowserWindow: { fromWebContents: () => null }, ClipboardItem: class {}, clipboard: {}, dialog: {}, nativeImage: {}, shell }))

import { registerFileIpc } from '../src/main/files-ipc'
import { initPicker } from '../src/main/picker'
import { revealFolder, useExplorer } from '../src/renderer/explorer/useExplorer'

const dir = mkdtempSync(join(tmpdir(), 'hw-reveal-'))
const file = join(dir, 'a.txt')
writeFileSync(file, 'x')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('rev 124: "Show in folder" opens the Workstation explorer', () => {
  const sent: unknown[] = []
  const main = { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, webContents: { send: (channel: string, at: unknown) => sent.push([channel, at]), isDestroyed: () => false, isCrashed: () => false, isLoadingMainFrame: () => false } }
  initPicker({ handle: () => {}, on: () => {} } as any, () => main as any)
  const handlers = new Map<string, any>()
  registerFileIpc({ handle: (channel: string, fn: any) => handlers.set(channel, fn) } as any, () => main as any, () => true)
  const event = { sender: main.webContents }

  it('sends a file as its folder with the file selected, and a folder as itself, never to Windows', async () => {
    await handlers.get('file:reveal')(event, file)
    await handlers.get('file:reveal')(event, dir)
    await handlers.get('file:open-external')(event, dir)
    expect(sent).toEqual([['fx:show', { dir, select: file }], ['fx:show', { dir }], ['fx:show', { dir }]])
    expect(shell.showItemInFolder).not.toHaveBeenCalled()
    expect(shell.openPath).not.toHaveBeenCalled()
  })

  it('keeps one way to Windows Explorer, for the Workstation window alone', () => {
    handlers.get('file:reveal-windows')(event, file)
    expect(shell.showItemInFolder).toHaveBeenCalledWith(file)
    expect(() => handlers.get('file:reveal-windows')({ sender: {} }, file)).toThrow(/workstation window only/)
  })

  it('leaves what the user had open: a new tab for another folder, the same tab for the same one', () => {
    const tabs = () => useExplorer.getState().windows.at(-1)!.panes[0].tabs.map(t => t.path)
    revealFolder('C:\\one')
    const first = tabs()
    revealFolder('C:\\two', 'C:\\two\\f.txt')
    revealFolder('c:\\TWO\\')
    expect(tabs()).toEqual([...first, 'C:\\two'])
    // Closed and opened again by a button: the tabs the user left come back, and the folder gets one of its own.
    useExplorer.setState({ windows: [], live: {}, last: { panes: [{ id: 'p', active: 't', tabs: [{ id: 't', path: 'C:\\mine', view: 'details', by: 'name', desc: false, query: '', deep: false }] }], focus: 'p', side: true, preview: true, tile: 144, compact: true, hidden: false } })
    revealFolder('C:\\three')
    expect(tabs()).toEqual(['C:\\mine', 'C:\\three'])
  })

  it('is what every button uses: Windows Explorer is named only inside the explorer itself', () => {
    const users = (word: string) => readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter(f => /\.tsx?$/.test(f) && readFileSync(join('src', f), 'utf8').includes(word)).map(f => f.replace(/\\/g, '/')).sort()
    expect(users('showItemInFolder(')).toEqual(['main/files-ipc.ts', 'main/picker.ts']) // picker: the fallback without the Workstation window
    expect(users('files.revealInWindows(')).toEqual(['renderer/explorer/EntryMenu.tsx', 'renderer/explorer/ExplorerPreview.tsx', 'renderer/explorer/Places.tsx'])
  })
})
