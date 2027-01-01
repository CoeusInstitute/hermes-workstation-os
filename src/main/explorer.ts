/// <reference types="electron-vite/node" />
import { app, dialog, nativeImage, shell, utilityProcess, type BrowserWindow, type UtilityProcess } from 'electron'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { decodeMediaUrl, extension, isRunnable, viewerFor } from '../shared/canvasFiles'
import type { FxDrive, FxFound, FxMenuItem, FxMini, FxPacked, FxPeek, FxPlaces, FxSize } from '../shared/explorer'
import type { FxAsk } from './fxHelper'
import type { FxMenuAsk } from './fxMenu'
import { showInExplorer } from './picker'
import { guardHome } from './project'
import helperPath from './fxHelper?modulePath'
import menuPath from './fxMenu?modulePath'
import { applyChanges, checkChanges, compress, create, extract, localPath, recycle, renameTo, saveImage, transfer, undoLast, type FxHooks } from './fxOps'

/** The file explorer's side in main: starts and restarts its helper processes, serves thumbnails, and lets the Workstation
 *  window alone change files (`fxOps.ts`). The helpers live only while an explorer window is open (`fx:idle`). */

// ---- helper processes ----

interface Wait { resolve(value: unknown): void; reject(error: Error): void; part?(value: unknown): void; timer?: ReturnType<typeof setTimeout> }
interface Helper { child: UtilityProcess; waits: Map<string, Wait> }
type Seat = 'files' | 'thumb0' | 'thumb1' | 'peek' | 'mini' | 'menu'
/** The process ended before it answered, so nothing was learnt about the file. */
class Stopped extends Error { constructor(why: string, readonly closed: boolean) { super(why) } }
const helpers = new Map<Seat, Helper>()

function helper(seat: Seat): Helper {
  const running = helpers.get(seat)
  if (running) return running
  const made: Helper = { child: utilityProcess.fork(seat === 'menu' ? menuPath : helperPath, [], { serviceName: 'Hermes Workstation files', stdio: 'ignore' }), waits: new Map() }
  helpers.set(seat, made)
  made.child.on('message', (m: { id: string; result?: unknown; part?: unknown; error?: string }) => {
    const wait = made.waits.get(m.id)
    if (!wait) return
    if (m.part !== undefined) { wait.part?.(m.part); return }
    clearTimeout(wait.timer)
    made.waits.delete(m.id)
    if (m.error !== undefined) wait.reject(new Error(m.error)); else wait.resolve(m.result)
  })
  made.child.on('exit', () => end(seat, made, 'The file helper stopped. Try again.'))
  return made
}
function end(seat: Seat, which: Helper, why: string, closed = false): void {
  if (helpers.get(seat) === which) helpers.delete(seat) // the next call starts a new one
  for (const wait of which.waits.values()) { clearTimeout(wait.timer); wait.reject(new Stopped(why, closed)) }
  which.waits.clear()
  which.child.kill()
}
/** `menu` too only when the app goes: Windows' own Properties and Extract windows live in that process, and the user may have closed the explorer over them. */
const endAll = (all = true) => { for (const [seat, h] of [...helpers]) if (all || seat !== 'menu') end(seat, h, 'The explorer was closed.', true) }

function call<T>(seat: Seat, ask: (Omit<FxAsk, 'id'> | Omit<FxMenuAsk, 'id'>) & { id?: string }, timeout = 0, part?: (value: unknown) => void): Promise<T> {
  const h = helper(seat)
  const id = ask.id ?? randomUUID()
  return new Promise<T>((resolve, reject) => {
    const timer = timeout ? setTimeout(() => end(seat, h, 'This drive is not answering.'), timeout) : undefined
    h.waits.set(id, { resolve: resolve as (value: unknown) => void, reject, part, timer })
    h.child.postMessage({ ...ask, id })
  })
}

// ---- thumbnails ----

const MAX_CACHE = 96 * 1024 * 1024
const cache = new Map<string, Buffer | null>() // oldest first; null: Windows has no picture for it
let cached = 0
const keep = (key: string, bmp: Buffer | null) => {
  cache.set(key, bmp); cached += bmp?.length ?? 0
  for (const [old, held] of cache) { if (cached <= MAX_CACHE && cache.size <= 4000) break; cache.delete(old); cached -= held?.length ?? 0 }
}
const queue: Array<{ run(): void; drop(): void }> = []
let running = 0
/** Newest first: what was scrolled past waits behind what is on screen, and the oldest of a long queue is let go. */
function turn<T>(work: (seat: Seat) => Promise<T>): Promise<T | null> {
  return new Promise((resolve, reject) => {
    queue.push({ drop: () => resolve(null), run: () => { const seat = running % 2 ? 'thumb1' : 'thumb0'; running += 1; void work(seat).then(resolve, reject).finally(() => { running -= 1; queue.pop()?.run() }) } })
    if (queue.length > 300) queue.shift()!.drop()
    if (running < 4) queue.pop()!.run()
  })
}
const pause = (ms: number) => new Promise(r => setTimeout(r, ms))

export async function thumbResponse(rawUrl: string): Promise<Response> {
  const none = (status = 404) => new Response(null, { status })
  const url = new URL(rawUrl)
  const px = Number(url.searchParams.get('s'))
  if (![96, 256, 512].includes(px)) return none(400)
  let path: string
  try { path = localPath(decodeMediaUrl(rawUrl.replace('//thumb/', '//local/'))).replace(/\//g, '\\') } catch { return none(403) }
  const app = url.searchParams.get('app') === '1' || ['exe', 'msi', 'lnk'].includes(extension(path))
  const key = `${path}|${px}|${url.searchParams.get('v')}|${app}`
  const found = cache.get(key)
  if (found !== undefined) { cache.delete(key); cache.set(key, found) } // read: it becomes the newest
  const bmp = found !== undefined ? found : await (async () => {
    for (const wait of [0, 150, 400, 1200]) {
      if (wait) await pause(wait)
      const got = await turn(seat => call<{ bmp?: Uint8Array; pending?: boolean }>(seat, { op: 'thumb', path, px, icon: app }, 15_000)).catch(e => (e instanceof Stopped && e.closed ? null : { pending: false, bmp: undefined }))
      if (!got) return undefined // let go while it waited, or the explorer closed: asked again when it is on screen again
      if (got.bmp || !got.pending) { const made = got.bmp ? Buffer.from(got.bmp) : null; keep(key, made); return made }
    }
    return undefined // still being made: not remembered, so the next look asks again
  })()
  return bmp ? new Response(new Uint8Array(bmp), { headers: { 'content-type': 'image/bmp', 'cache-control': 'max-age=3600' } }) : none()
}

// ---- the window's channels ----

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [])
const folder = (raw: unknown): string => localPath(raw).replace(/\//g, '\\')

/** `front`: the explorer's own window (`floats.ts`) while it has the focus: a drag starts in the window the mouse is in, and a question stands over it. */
export function registerExplorerIpc(ipcMain: Electron.IpcMain, getWindow: () => BrowserWindow | null, front?: () => BrowserWindow | null): void {
  const theWindow = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): BrowserWindow => {
    const win = getWindow()
    if (!win || win.isDestroyed() || event.sender !== win.webContents) throw new Error('the explorer is for the workstation window only')
    return win
  }
  const handle = (channel: string, fn: (win: BrowserWindow, ...args: any[]) => unknown) => ipcMain.handle(channel, (event, ...args) => fn(theWindow(event), ...args))
  const send = (channel: string, ...args: unknown[]) => { const win = getWindow(); if (win && !win.isDestroyed()) win.webContents.send(channel, ...args) }
  const trash = async (path: string) => { try { await shell.trashItem(path) } catch { throw new Error('Windows could not move it to the Recycle Bin. It may be open in a program.') } }

  handle('fx:places', async (): Promise<FxPlaces> => {
    const named = [['Desktop', 'desktop'], ['Downloads', 'downloads'], ['Documents', 'documents'], ['Pictures', 'pictures'], ['Videos', 'videos'], ['Music', 'music'], ['', 'home']] as const
    const home = named.flatMap(([name, key]) => { try { const path = app.getPath(key); return [{ name: name || basename(path), path }] } catch { return [] } })
    return { home, drives: await call<FxDrive[]>('files', { op: 'drives' }, 15_000) }
  })
  handle('fx:list', (_win, path) => call<FxPacked>('files', { op: 'list', path: folder(path) }, 12_000))
  handle('fx:stamp', async (_win, path) => (await stat(folder(path))).mtimeMs)
  handle('fx:search', (_win, id, root, query, all) => call<void>('files', { id: String(id), op: 'search', path: folder(root), query: String(query ?? ''), all: all === true }, 0, part => send('fx:found', String(id), part as FxFound)))
  handle('fx:size', (_win, id, path) => call<FxSize>('files', { id: String(id), op: 'size', path: folder(path) }, 60_000))
  // A process of its own: a slow folder on screen holds up neither the one being opened nor the thumbnails. Null: Windows does not let us look.
  handle('fx:peek', (_win, path) => call<FxPeek>('peek', { op: 'peek', path: folder(path) }, 15_000).catch(e => { if (e instanceof Stopped) throw e; return null }))
  // Reading a file made to be slow must not hold up the app: its own process, a deadline, and one file at a time, so that only the slow one goes without.
  let line: Promise<unknown> = Promise.resolve()
  handle('fx:mini', (_win, raw) => {
    const path = folder(raw)
    const mine = line.then(() => call<FxMini | null>('mini', { op: 'mini', path }, 5_000)).catch(e => { if (e instanceof Stopped && e.closed) throw e; return null })
    line = mine.catch(() => undefined)
    return mine
  })
  ipcMain.on('fx:stop-search', (event, id) => { theWindow(event); helpers.get('files')?.child.postMessage({ id: String(id), op: 'stop' }) })

  // Quitting stops what is being copied or moved and waits for the file in hand, so nothing is left under a half-way name.
  const busy = new Set<Promise<unknown>>()
  let leaving = false
  const hold = <T>(work: Promise<T>): Promise<T> => { const done = () => { busy.delete(work) }; busy.add(work); work.then(done, done); return work }
  app.on('before-quit', event => {
    if (!busy.size) return
    event.preventDefault()
    if (leaving) return
    leaving = true
    void Promise.allSettled([...busy]).then(() => { leaving = false; app.quit() })
  })
  const stopping = new Set<string>()
  const hooksFor = (id: string, label: string): FxHooks => {
    let last = 0
    return { trash, stopped: () => leaving || stopping.has(id), progress: (done, total, name) => { if (Date.now() - last > 100) { last = Date.now(); send('fx:progress', { id, label, done, total, name }) } } }
  }
  handle('fx:transfer', async (_win, id, kind, paths, toDir, conflict) => {
    if (kind !== 'copy' && kind !== 'move') throw new Error('copy or move')
    const list = strings(paths)
    try { return await hold(transfer(kind, list, toDir, ['replace', 'both', 'skip'].includes(conflict) ? conflict : 'ask', hooksFor(String(id), `${kind === 'copy' ? 'Copying' : 'Moving'} to ${basename(String(toDir)) || toDir}`))) } finally { stopping.delete(String(id)) }
  })
  ipcMain.on('fx:stop-transfer', (event, id) => { theWindow(event); stopping.add(String(id)) })
  handle('fx:rename', (_win, path, name) => renameTo(path, name))
  handle('fx:create', (_win, dir, kind, name) => create(dir, kind, name))
  handle('fx:trash', (_win, paths) => recycle(strings(paths), { trash }))
  handle('fx:undo', () => hold(undoLast({ trash })))
  handle('fx:check', (_win, changes) => checkChanges(changes))
  handle('fx:apply', async (_win, id, changes) => { try { return await hold(applyChanges(changes, hooksFor(String(id), 'Applying changes'))) } finally { stopping.delete(String(id)) } })

  handle('fx:copy', (_win, paths, cut) => call<void>('files', { op: 'copy', paths: strings(paths).map(folder), cut: cut === true }, 5_000))
  handle('fx:clipboard', () => call<{ paths: string[]; cut: boolean }>('files', { op: 'paste' }, 5_000))
  // A drag Windows knows: it lands in this window's folders, in the message field and in any other program alike.
  ipcMain.on('fx:drag', (event, paths) => {
    theWindow(event)
    const files = strings(paths).map(folder)
    if (files.length) (front?.()?.webContents ?? event.sender).startDrag({ file: files[0], files, icon: nativeImage.createFromBitmap(Buffer.alloc(32 * 32 * 4, 0x99), { width: 32, height: 32 }) })
  })

  // A program or a script runs only after a dialog main asks itself: the window cannot answer it silently.
  handle('fx:open', async (win, raw) => {
    const path = folder(raw)
    const real = await realpath(path)
    if (/^[\\/]{2}/.test(real)) throw new Error('Only local files can be opened')
    // A shortcut to a folder opens here too, not in Windows Explorer.
    if (/\.lnk$/i.test(path)) {
      let aim = ''
      try { aim = localPath(shell.readShortcutLink(path).target) } catch { /* not readable as a shortcut, or it leads off this machine */ }
      if (aim && (await stat(aim).catch(() => null))?.isDirectory()) return showInExplorer(aim)
    }
    if (isRunnable(path) || isRunnable(real)) {
      const { response } = await dialog.showMessageBox(front?.() ?? win, { type: 'question', title: 'Run a program', message: `Run ${basename(real)}?`, detail: `${real}\n\nThis is a program, a shortcut or a script. Opening it runs it.`, buttons: ['Run', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true })
      if (response !== 0) return
    }
    const failed = await shell.openPath(real)
    if (failed) throw new Error(failed)
  })
  handle('fx:open-with', (_win, path) => { execFile(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe'), ['shell32.dll,OpenAs_RunDLL', folder(path)], () => {}) })

  // Windows' own menu. The rows come back with numbers, and a number of the menu that is open is all the window can ask for.
  const shown = (raw: unknown) => { const list = strings(raw).slice(0, 200).map(folder); if (!list.length) throw new Error('Nothing is selected.'); for (const path of list) guardHome(path); return list }
  handle('fx:menu', async (_win, paths) => { const token = randomUUID(); return { token, items: await call<FxMenuItem[]>('menu', { op: 'menu', token, paths: shown(paths) }, 15_000) } })
  handle('fx:menu-run', (_win, token, item) => call<void>('menu', { op: 'run', token: String(token), item: Number(item) }))
  handle('fx:properties', (_win, paths) => call<void>('menu', { op: 'verb', verb: 'properties', paths: strings(paths).slice(0, 200).map(folder) }, 15_000))
  const archive = async <T>(id: unknown, label: string, work: (hooks: FxHooks) => Promise<T>): Promise<T> => { try { return await hold(work(hooksFor(String(id), label))) } finally { stopping.delete(String(id)) } }
  handle('fx:extract', (_win, id, path, dir) => archive(id, 'Extracting', hooks => extract(path, dir, hooks)))
  handle('fx:compress', (_win, id, paths) => archive(id, 'Compressing', hooks => compress(strings(paths), hooks)))

  handle('fx:bytes', async (_win, raw) => {
    const path = folder(raw)
    const real = await realpath(path)
    if (/^[\\/]{2}/.test(real)) throw new Error('Only local files can be opened')
    if (viewerFor(path) !== 'image' || viewerFor(real) !== 'image') throw new Error('Only pictures are edited here.')
    if ((await stat(real)).size > 200 * 1024 * 1024) throw new Error('This picture is larger than 200 MB.')
    return new Uint8Array(await readFile(real))
  })
  handle('fx:save-image', (_win, source, ext, bytes, cropped) => saveImage(source, ext, bytes, cropped === true))
  ipcMain.on('fx:idle', event => { theWindow(event); endAll(false); cache.clear(); cached = 0 })
  app.on('will-quit', () => endAll())
}
/** A reload or crash of the window ends its searches with it. */
export const stopExplorer = () => endAll(false)
