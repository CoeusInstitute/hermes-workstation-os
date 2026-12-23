import { existsSync } from 'node:fs'
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { checkRun, lightRun, RUN_ID, resultsCsv, routesOf, summaryMarkdown, type RouteInfo, type RunRecord } from '../shared/modelLabRecord'
import { serialQueue } from '../shared/serial'
import { readUsageDetail } from './modelLab'
import { readStoredConfig } from './settings'

// Beside everything else Hermes produces, so an agent asked about model routes finds it without this app.
export const modelLabDir = (): string => {
  const custom = process.env.HERMES_WORKSTATION_MODEL_LAB_DIR?.trim()
  if (custom) return custom
  const oneDriveDocs = join(homedir(), 'OneDrive', 'Documents')
  const docsRoot = existsSync(oneDriveDocs) ? oneDriveDocs : join(homedir(), 'Documents')
  return join(docsRoot, 'Hermes-Workstation', 'Model-Lab')
}
const MAX_RUN_CHARS = 12_000_000
const SUMMARY_DAYS = 30

const queue = serialQueue()
const runFile = (dir: string, id: unknown): string => {
  if (typeof id !== 'string' || !RUN_ID.test(id)) throw new Error('That is not a saved comparison')
  return join(dir, 'runs', `${id}.json`)
}

async function atomicWrite(path: string, text: string): Promise<void> {
  const tmp = `${path}.${randomUUID()}.tmp`
  try { await writeFile(tmp, text, 'utf8'); await rename(tmp, path) } catch (error) { await unlink(tmp).catch(() => {}); throw error }
}

/** Every saved run, newest first, and how many files could not be read. */
export async function readRuns(dir = modelLabDir()): Promise<{ runs: RunRecord[]; unreadable: number }> {
  const names = (await readdir(join(dir, 'runs')).catch(() => [] as string[])).filter(n => n.endsWith('.json') && RUN_ID.test(n.slice(0, -5)))
  // shortcut: every file is read on each save and each listing; keep an index file once there are a few thousand runs.
  const read = await Promise.all(names.map(async n => { try { return checkRun(JSON.parse(await readFile(join(dir, 'runs', n), 'utf8'))) } catch { return null } }))
  const runs = read.filter((r): r is RunRecord => r !== null).sort((a, b) => b.at.localeCompare(a.at))
  return { runs, unreadable: names.length - runs.length }
}

const readRoutes = async (): Promise<RouteInfo[]> => routesOf(await readStoredConfig().catch(() => ({})))

/** Writes results.csv and SUMMARY.md again from the run files. Answers the ones that could not be written (Excel locks a file
 *  it has open): the runs themselves are safe, and the next save writes both again. */
export async function rebuild(dir = modelLabDir()): Promise<string[]> {
  const { runs } = await readRuns(dir)
  const files: Array<[string, string]> = [
    ['results.csv', resultsCsv(runs)],
    ['SUMMARY.md', summaryMarkdown({ runs, routes: await readRoutes(), jobs: readUsageDetail(SUMMARY_DAYS).jobs, dir, days: SUMMARY_DAYS })]
  ]
  const stale: string[] = []
  for (const [name, text] of files) await atomicWrite(join(dir, name), text).catch(() => stale.push(name))
  return stale
}

/** Saves one comparison (again, when its scores arrive) and rebuilds the table and the summary. */
export async function saveRun(raw: unknown, dir = modelLabDir()): Promise<{ file: string; stale: string[] }> {
  const run = checkRun(raw)
  if (!run) throw new Error('The comparison is not complete enough to save')
  const text = JSON.stringify(run, null, 1)
  if (text.length > MAX_RUN_CHARS) throw new Error('The comparison is too large to save')
  const file = runFile(dir, run.id)
  return queue(async () => {
    await mkdir(join(dir, 'runs'), { recursive: true })
    await atomicWrite(file, text)
    return { file, stale: await rebuild(dir) }
  })
}

export function registerModelLabRunsIpc(ipcMain: IpcMain, getWindow: () => BrowserWindow | null): void {
  const handle = (channel: string, fn: (arg: unknown) => unknown) => ipcMain.handle(channel, (event: IpcMainInvokeEvent, arg: unknown) => {
    const win = getWindow()
    if (!win || win.isDestroyed() || event.sender !== win.webContents) throw new Error('Model Lab is for the workstation window only')
    return fn(arg)
  })
  handle('model-lab:save-run', run => saveRun(run))
  handle('model-lab:runs', async () => {
    const [{ runs, unreadable }, routes] = await Promise.all([readRuns(), readRoutes()])
    return { dir: modelLabDir(), runs: runs.map(lightRun), unreadable, routes }
  })
  handle('model-lab:open-run', async id => {
    const run = checkRun(JSON.parse(await readFile(runFile(modelLabDir(), id), 'utf8')))
    if (!run) throw new Error('This saved comparison cannot be read')
    return run
  })
  // To the Recycle Bin, never a delete.
  handle('model-lab:trash-run', id => queue(async () => {
    const { shell } = await import('electron')
    await shell.trashItem(runFile(modelLabDir(), id))
    return { stale: await rebuild() }
  }))
}
