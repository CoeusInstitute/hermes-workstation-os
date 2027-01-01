import { app, type BrowserWindow, type IpcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import type { IPty } from 'node-pty'
import { cleanEnv } from './attach'
import { assertSafeLocalPath } from './files'

/**
 * The shells behind the window's terminal tabs: one Windows PowerShell per tab, on a real console (ConPTY through node-pty),
 * so prompts, colours, line editing and full-screen programs behave as in a console window.
 *
 * Only the app window may reach these handlers. A guest page has no preload and so no IPC at all; the sender check is the
 * second lock, because what sits behind this channel is command execution as the user.
 */

export const SHELL_NAME = 'Windows PowerShell'

/** Windows PowerShell 5.1 sits at a fixed path on every Windows install, so nothing depends on PATH. */
export const powershellPath = (env: Record<string, string | undefined>): string =>
  join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

/** The shell gets the user's environment without what Electron, npm, a colourless parent shell or another terminal added to this process. */
export function terminalEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const out = cleanEnv(env)
  for (const key of ['NO_COLOR', 'FORCE_COLOR', 'TERM', 'WT_SESSION', 'WT_PROFILE_ID', 'TERM_PROGRAM_VERSION', 'TERM_SESSION_ID', 'VSCODE_INJECTION', 'VSCODE_NONCE', 'VSCODE_SHELL_INTEGRATION']) delete out[key]
  out.TERM_PROGRAM = 'HermesWorkstation'
  return out
}

/** A console size the shell can live with, whatever the window sends. */
export const clampSize = (value: unknown, fallback: number, max: number): number => {
  const n = Math.floor(Number(value))
  return Number.isFinite(n) && n >= 2 ? Math.min(n, max) : fallback
}

const MAX_TERMINALS = 8
const live = new Map<string, IPty>()
/** The folder a terminal was asked to start in, or the home folder when that is not one. */
const startIn = (cwd: unknown): string => { try { const dir = assertSafeLocalPath(cwd); if (statSync(dir).isDirectory()) return dir } catch { /* none given, or gone since */ } return app.getPath('home') }

const stop = (id: string) => {
  const pty = live.get(id)
  live.delete(id)
  try { pty?.kill() } catch { /* already gone */ }
}
/** A reload of the window ends its terminal screens without telling main; tab ids persist and `term:start` makes a fresh shell for each. */
export const killAllTerminals = () => { for (const id of [...live.keys()]) stop(id) }

export function registerTerminalIpc(ipcMain: IpcMain, getWindow: () => BrowserWindow | null): void {
  const fromWindow = (event: IpcMainEvent | IpcMainInvokeEvent) => {
    const win = getWindow()
    return Boolean(win && !win.isDestroyed() && event.sender === win.webContents)
  }
  const send = (channel: string, value: unknown) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, value)
  }

  ipcMain.handle('term:start', (event, id: unknown, cols: unknown, rows: unknown, cwd: unknown) => {
    if (!fromWindow(event) || typeof id !== 'string' || !id) throw new Error('a terminal is started by the workstation window only')
    stop(id) // a restart in the same tab replaces the shell that was there
    if (live.size >= MAX_TERMINALS) throw new Error(`At most ${MAX_TERMINALS} terminal tabs can run at once. Close an existing terminal first.`)
    // Loaded on first use: the native module costs nothing for someone who never opens a terminal.
    const { spawn } = require('node-pty') as typeof import('node-pty')
    const pty = spawn(powershellPath(process.env), ['-NoLogo'], {
      name: 'xterm-256color', cols: clampSize(cols, 100, 500), rows: clampSize(rows, 30, 300), cwd: startIn(cwd), env: terminalEnv(process.env)
    })
    live.set(id, pty)
    // shortcut: every chunk is one IPC message with no flow control; batch per frame if a command printing megabytes makes the window stutter.
    pty.onData(data => { if (live.get(id) === pty) send('term:data', { id, data }) })
    pty.onExit(({ exitCode }) => {
      if (live.get(id) !== pty) return // replaced or closed on purpose: the tab already knows
      live.delete(id)
      send('term:exit', { id, code: exitCode })
    })
    return { pid: pty.pid, shell: SHELL_NAME }
  })
  ipcMain.on('term:input', (event, id: unknown, data: unknown) => {
    if (fromWindow(event) && typeof data === 'string') live.get(String(id))?.write(data)
  })
  ipcMain.on('term:resize', (event, id: unknown, cols: unknown, rows: unknown) => {
    if (!fromWindow(event)) return
    try { live.get(String(id))?.resize(clampSize(cols, 100, 500), clampSize(rows, 30, 300)) } catch { /* the shell exited between the resize and now */ }
  })
  ipcMain.on('term:kill', (event, id: unknown) => { if (fromWindow(event)) stop(String(id)) })
  // No shell outlives the window.
  app.on('will-quit', killAllTerminals)
  app.on('window-all-closed', killAllTerminals)
}
