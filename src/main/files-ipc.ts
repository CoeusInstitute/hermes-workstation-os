import { BrowserWindow, ClipboardItem, clipboard, nativeImage, shell } from 'electron'
import { execFile } from 'node:child_process'
import { copyFile, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { isRunnable, viewerFor } from '../shared/canvasFiles'
import type { DocxEditOp, XlsxSheetUpdate } from '../shared/fileObservation'
import { readFilePreview } from './filePreview'
import { assertSafeLocalPath, readForEdit, writeEdited } from './files'
import { writeDocxEdited, writeXlsxEdited } from './officeEdit'
import { downloads, makeWay, pickOpen, pickSave, showInExplorer } from './picker'

const execFileAsync = promisify(execFile)
const SYSTEM_POWERSHELL = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

/** Copies a local file object onto the OS clipboard (Windows CF_HDROP via PowerShell Set-Clipboard -LiteralPath,
 *  passing the path solely through an env var with fixed args so spaces/quotes/brackets never need shell escaping). */
export async function copyFileToClipboard(
  rawPath: unknown,
  runner: (file: string, args: string[], opts: { env: NodeJS.ProcessEnv; windowsHide: boolean; timeout: number }) => Promise<unknown> = (f, a, o) => execFileAsync(f, a, o)
): Promise<boolean> {
  const target = assertSafeLocalPath(rawPath)
  const real = await realpath(target)
  if (/^[\\/]{2}/.test(real)) throw new Error('Only local files can be copied')
  const info = await stat(real)
  if (!info.isFile()) throw new Error('Not a file')
  if (process.platform !== 'win32') throw new Error('Copy file is only supported on Windows')
  await runner(
    SYSTEM_POWERSHELL,
    ['-NoProfile', '-NonInteractive', '-STA', '-Command', 'Set-Clipboard -LiteralPath $env:HW_COPY_FILE'],
    { env: { ...process.env, HW_COPY_FILE: target }, windowsHide: true, timeout: 10_000 }
  )
  return true
}

export function registerFileIpc(
  ipcMain: Electron.IpcMain,
  getWindow: () => Electron.BrowserWindow | null,
  isAppWindow?: (sender: Electron.WebContents) => boolean
): void {
  const fromWindow = (event: Electron.IpcMainInvokeEvent) => {
    const win = getWindow()
    if (!win || win.isDestroyed() || event.sender !== win.webContents) throw new Error('file actions are for the workstation window only')
  }
  const fromAnyAppWindow = (event: Electron.IpcMainInvokeEvent) => {
    if (isAppWindow?.(event.sender)) return
    fromWindow(event)
  }
  const ownerWindow = (event: Electron.IpcMainInvokeEvent) => BrowserWindow.fromWebContents(event.sender) ?? getWindow()
  // Popped-out file tabs share these exact guarded file channels (`fromAnyAppWindow`, never guest webviews); pick/export stay Workstation-window-only (`fromWindow`).
  ipcMain.handle('file:read', (e, path: string) => { fromAnyAppWindow(e); return readForEdit(path) })
  ipcMain.handle('file:preview', (e, path: unknown, mode?: unknown) => {
    fromAnyAppWindow(e)
    return readFilePreview(path, mode === 'full' ? 'full' : 'preview')
  })
  ipcMain.handle('file:write', async (e, path: string, text: string, force?: boolean, base?: unknown) => {
    fromAnyAppWindow(e)
    if (typeof text !== 'string') throw new Error('Text must be a string')
    try {
      return await writeEdited(path, text, force === true, typeof base === 'number' ? base : undefined)
    } catch (error) {
      // Custom error fields do not survive Electron IPC, so the message carries the code.
      if ((error as { code?: string }).code === 'CHANGED_ON_DISK') throw new Error('CHANGED_ON_DISK')
      throw error
    }
  })
  ipcMain.handle('file:write-docx', async (e, path: unknown, baseMtimeMs: unknown, ops: unknown, force?: unknown) => {
    fromAnyAppWindow(e)
    if (typeof baseMtimeMs !== 'number' || !Array.isArray(ops)) throw new Error('Invalid Word edit payload')
    try {
      return await writeDocxEdited(path, baseMtimeMs, ops as DocxEditOp[], force === true)
    } catch (error) {
      if ((error as { code?: string }).code === 'CHANGED_ON_DISK') throw new Error('CHANGED_ON_DISK')
      throw error
    }
  })
  ipcMain.handle('file:write-xlsx', async (e, path: unknown, baseMtimeMs: unknown, sheets: unknown, force?: unknown) => {
    fromAnyAppWindow(e)
    if (typeof baseMtimeMs !== 'number' || !Array.isArray(sheets)) throw new Error('Invalid spreadsheet edit payload')
    try {
      return await writeXlsxEdited(path, baseMtimeMs, sheets as XlsxSheetUpdate[], force === true)
    } catch (error) {
      if ((error as { code?: string }).code === 'CHANGED_ON_DISK') throw new Error('CHANGED_ON_DISK')
      throw error
    }
  })
  ipcMain.handle('file:copy-image', async (e, path: unknown) => {
    fromAnyAppWindow(e)
    const target = assertSafeLocalPath(path)
    if (viewerFor(target) !== 'image') throw new Error('Only image files can be copied as images')
    const real = await realpath(target)
    if (/^[\\/]{2}/.test(real) || viewerFor(real) !== 'image') throw new Error('Only local images can be copied')
    const img = nativeImage.createFromPath(real)
    if (img.isEmpty()) throw new Error('This image could not be copied to the clipboard')
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(img.toPNG())], { type: 'image/png' }) })])
    return true
  })
  ipcMain.handle('file:reveal', (e, path: string) => {
    fromAnyAppWindow(e)
    return showInExplorer(assertSafeLocalPath(path))
  })
  ipcMain.handle('file:open-downloads', e => { fromAnyAppWindow(e); return showInExplorer(downloads()) })
  // Windows' own Explorer: only for the rows inside the Workstation's explorer that name it.
  ipcMain.handle('file:reveal-windows', (e, path: string) => {
    fromWindow(e)
    shell.showItemInFolder(assertSafeLocalPath(path))
  })
  ipcMain.handle('file:copy-file', (e, path: unknown) => {
    fromAnyAppWindow(e)
    return copyFileToClipboard(path)
  })
  // "Save a copy": the file stays where Hermes wrote it; a copy goes where the user says.
  ipcMain.handle('file:save-copy', async (e, path: unknown) => {
    fromAnyAppWindow(e)
    const from = assertSafeLocalPath(path)
    const real = await realpath(from)
    if (/^[\\/]{2}/.test(real)) throw new Error('Only local files can be copied')
    const options: Electron.SaveDialogOptions = { defaultPath: basename(from) } // a bare name: Windows offers the folder used last
    const win = ownerWindow(e)
    const result = await pickSave(win, options)
    if (result.canceled || !result.filePath) return null
    // Chosen onto itself, a copy would have nothing to do and could only do harm.
    if (resolve(result.filePath).toLowerCase() !== resolve(real).toLowerCase()) {
      if (result.replace) await makeWay(result.filePath)
      await copyFile(real, result.filePath)
    }
    return result.filePath
  })
  // Opens a file in the app Windows uses for it (Word for a .docx). Never a program or a script: "open" would run it.
  ipcMain.handle('file:open-external', async (e, path: unknown) => {
    fromAnyAppWindow(e)
    const target = assertSafeLocalPath(path)
    if (isRunnable(target)) throw new Error('This is a program or a script, and opening it would run it. Use Reveal in Explorer if that is what you mean to do.')
    const real = await realpath(target)
    if (/^[\\/]{2}/.test(real)) throw new Error('Only local files can be opened')
    if (isRunnable(real)) throw new Error('This is a program or a script, and opening it would run it. Use Reveal in Explorer if that is what you mean to do.')
    if ((await stat(real)).isDirectory()) return showInExplorer(target)
    const failed = await shell.openPath(real)
    if (failed) throw new Error(failed)
  })
  // Saves text the window made (a session export) where the user says. One text per file kind; the kind the user picks in the
  // dialog decides which is written.
  ipcMain.handle('file:save-text', async (e, name: unknown, variants: unknown) => {
    fromWindow(e)
    const byKind = Object.entries((variants ?? {}) as Record<string, unknown>).filter((entry): entry is [string, string] => /^[a-z0-9]{1,8}$/.test(entry[0]) && typeof entry[1] === 'string')
    if (!byKind.length) throw new Error('nothing to save')
    const options: Electron.SaveDialogOptions = { defaultPath: basename(String(name ?? 'export')), filters: byKind.map(([kind]) => ({ name: kind === 'md' ? 'Markdown' : kind.toUpperCase(), extensions: [kind] })) }
    const win = getWindow()
    const result = await pickSave(win, options)
    if (result.canceled || !result.filePath) return null
    const kind = extname(result.filePath).slice(1).toLowerCase()
    if (result.replace) await makeWay(result.filePath)
    await writeFile(result.filePath, (byKind.find(([k]) => k === kind) ?? byKind[0])[1], 'utf8')
    return result.filePath
  })
  ipcMain.handle('file:pick', async (e, kinds?: unknown) => {
    fromWindow(e)
    const extensions = Array.isArray(kinds) ? kinds.filter((k): k is string => typeof k === 'string' && /^[a-z0-9.]{1,12}$/.test(k)) : []
    const options: Electron.OpenDialogOptions = { properties: ['openFile', 'multiSelections'], ...(extensions.length ? { filters: [{ name: extensions.join(', ').toUpperCase(), extensions }] } : {}) }
    const win = getWindow()
    const result = await pickOpen(win, options)
    return result.filePaths
  })
  ipcMain.handle('file:pick-directory', async e => {
    fromWindow(e)
    const options: Electron.OpenDialogOptions = { properties: ['openDirectory'] }
    const win = getWindow()
    const result = await pickOpen(win, options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
}
