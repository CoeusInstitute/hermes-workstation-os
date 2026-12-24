import { randomUUID } from 'node:crypto'
import { existsSync, renameSync } from 'node:fs'
import { copyFile, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import { app, BrowserWindow, dialog, type DownloadItem, type IpcMain, shell, type WebContents } from 'electron'
import { badName, type PickAnswer, type PickAsk, type PickReply } from '../shared/picker'
import { assertSafeLocalPath } from './files'

/**
 * Where Windows would open Explorer, an Open window or a Save window, the Workstation's own explorer answers (revisions 124 and 125).
 * Nothing of Windows is changed: with the Workstation window gone, not loaded or not answering, the same call opens Windows' own.
 */

type Answer = { paths: string[] } | 'windows' | 'gone' | null
interface Pending { spec: PickAsk; settle(answer: Answer): void; shown(): void }

let home: () => BrowserWindow | null = () => null
let driving = 0, drove = 0
/** `canvas act` runs inside this: what it raises must not take the keyboard from whatever the user is typing in. */
export async function whileDriving<T>(run: Promise<T>): Promise<T> {
  driving += 1
  try { return await run } finally { driving -= 1; drove = Date.now() }
}
/** Whether the page asking is the one the user is at. */
export function atHand(c: WebContents | null | undefined): boolean {
  if (!c || c.isDestroyed() || driving > 0 || Date.now() - drove < 5000 || !c.isFocused()) return false
  return BrowserWindow.fromWebContents(c.hostWebContents ?? c)?.isFocused() === true
}
const waiting = new Map<string, Pending>()
const SHOWN_WITHIN = 4000

/** The Workstation window, when it can show something. */
function page(): BrowserWindow | null {
  const w = home()
  if (!w || w.isDestroyed()) return null
  const c = w.webContents
  return !c.isDestroyed() && !c.isCrashed() && !c.isLoadingMainFrame() && (w.isVisible() || w.isMinimized()) ? w : null
}
const away = (w: BrowserWindow, owner: BrowserWindow | null): boolean => !w.isFocused() || w.isMinimized() || Boolean(owner && owner !== w)

/** Every "Show in folder" ends here: the Workstation's explorer shows a folder, or a file's folder with the file selected. */
export async function showInExplorer(path: string): Promise<void> {
  const folder = (await stat(path).catch(() => null))?.isDirectory() === true
  const w = page()
  if (w) { w.webContents.send('fx:show', folder ? { dir: path } : { dir: dirname(path), select: path }); return }
  if (!folder) { shell.showItemInFolder(path); return }
  const failed = await shell.openPath(path)
  if (failed) throw new Error(failed)
}

function ask(spec: Omit<PickAsk, 'id'>, signal?: AbortSignal): Promise<Answer | 'unavailable'> {
  const w = page()
  if (!w) return Promise.resolve('unavailable')
  if (signal?.aborted) return Promise.resolve(null)
  const id = randomUUID(), c = w.webContents
  return new Promise(resolve => {
    const done = (answer: Answer | 'unavailable', withdraw = false) => {
      if (!waiting.delete(id)) return
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      c.removeListener('render-process-gone', gone)
      c.removeListener('did-navigate', reload)
      w.removeListener('closed', gone)
      if (withdraw && !c.isDestroyed()) c.send('pick:cancel', id)
      resolve(answer)
    }
    const abort = () => done(null, true)
    const gone = () => done('gone')
    const reload = () => done('gone', true)
    // A page that never says the picker is on screen (busy, or an error in it) must not swallow the click.
    const timer = setTimeout(() => done('unavailable', true), SHOWN_WITHIN)
    waiting.set(id, { spec: { ...spec, id }, settle: answer => done(answer), shown: () => clearTimeout(timer) })
    signal?.addEventListener('abort', abort, { once: true })
    c.once('render-process-gone', gone)
    c.on('did-navigate', reload) // not at the start of one: a refused navigation leaves the page, and the picker, as they are
    w.once('closed', gone)
    c.send('pick:ask', { ...spec, id })
  })
}

/** What the window answered, checked here: it names files, and main decides whether they are what was asked for. */
async function check(spec: PickAsk, raw: unknown, replace: boolean): Promise<string[] | 'exists'> {
  if (!Array.isArray(raw) || !raw.length || (!spec.multi && raw.length > 1)) throw new Error('Choose one item')
  const paths = raw.map(assertSafeLocalPath)
  if (spec.mode === 'save') {
    const bad = badName(basename(String(raw[0]).trimStart()))
    if (bad) throw new Error(bad)
    if (!(await stat(dirname(paths[0])).catch(() => null))?.isDirectory()) throw new Error('That folder is not there any more')
    const there = await stat(paths[0]).catch(() => null)
    if (there?.isDirectory()) throw new Error('That is a folder. Open it, then name the file.')
    return there && !replace ? 'exists' : paths
  }
  for (const path of paths) {
    const info = await stat(path).catch(() => null)
    if (!info || (spec.mode === 'folder' ? !info.isDirectory() : !info.isFile())) throw new Error(`"${basename(path)}" is not there any more, or cannot be read`)
  }
  return paths
}

export function initPicker(ipcMain: IpcMain, getWindow: () => BrowserWindow | null): void {
  home = getWindow
  const mine = (sender: WebContents) => sender === home()?.webContents
  ipcMain.on('pick:shown', (event, id: unknown) => { if (mine(event.sender)) waiting.get(String(id))?.shown() })
  ipcMain.handle('pick:done', async (event, id: unknown, answer: PickAnswer): Promise<PickReply> => {
    if (!mine(event.sender)) throw new Error('the file picker is for the workstation window only')
    const p = waiting.get(String(id))
    if (!p) return answer ? { error: 'This request has ended. Close this and try again.' } : { ok: true }
    if (!answer) p.settle(null)
    else if ('windows' in answer) p.settle('windows')
    else {
      try {
        const paths = await check(p.spec, answer.paths, answer.replace === true)
        if (paths === 'exists') return { replace: true }
        p.settle({ paths })
      } catch (error) { return { error: String((error as Error)?.message ?? error) } }
    }
    return { ok: true }
  })
  // A download that finished before the user answered must not be left under its temporary name when the app quits.
  app.on('will-quit', () => { for (const [part, { to, whole }] of held) { try { if (whole && existsSync(part)) renameSync(part, spare(to)) } catch { /* it stays where it is */ } } }) // never a half one under its real name
}

interface More { site?: string; signal?: AbortSignal; /** Comes up without taking the keyboard. */ quiet?: boolean }
const dirOf = (path: string | undefined): { dir: string; name: string } =>
  !path ? { dir: '', name: '' } : isAbsolute(path) ? { dir: dirname(path), name: basename(path) } : { dir: '', name: basename(path) }
export const downloads = (): string => { try { return app.getPath('downloads') } catch { return '' } }

/** `dialog.showOpenDialog`, asked in the Workstation's explorer. */
export async function pickOpen(owner: BrowserWindow | null, options: Electron.OpenDialogOptions, more: More = {}): Promise<{ canceled: boolean; filePaths: string[] }> {
  const w = page(), wants = options.properties ?? []
  const folder = wants.includes('openDirectory') && !wants.includes('openFile')
  const answer = !w ? 'unavailable' : await ask({ mode: folder ? 'folder' : 'open', multi: wants.includes('multiSelections'), title: options.title ?? (folder ? 'Choose a folder' : wants.includes('multiSelections') ? 'Choose files' : 'Choose a file'), dir: options.defaultPath ?? '', fallback: downloads(), name: '', filters: options.filters ?? [], site: more.site ?? '', away: away(w, owner), quiet: more.quiet === true }, more.signal)
  if (answer === 'unavailable' || answer === 'windows') return owner && !owner.isDestroyed() ? dialog.showOpenDialog(owner, options) : dialog.showOpenDialog(options)
  return answer && answer !== 'gone' ? { canceled: false, filePaths: answer.paths } : { canceled: true, filePaths: [] }
}

/** `dialog.showSaveDialog`, asked in the Workstation's explorer. `lost`: the window went away before the user answered, so the user chose
 *  nothing. `replace`: a file stands there and the user said to replace it. */
export async function pickSave(owner: BrowserWindow | null, options: Electron.SaveDialogOptions, more: More = {}): Promise<{ canceled: boolean; filePath: string; lost?: boolean; replace?: boolean }> {
  const w = page()
  const answer = !w ? 'unavailable' : await ask({ mode: 'save', multi: false, title: options.title ?? 'Save as', ...dirOf(options.defaultPath), fallback: downloads(), filters: options.filters ?? [], site: more.site ?? '', away: away(w, owner), quiet: more.quiet === true }, more.signal)
  if (answer === 'unavailable' || answer === 'windows') {
    const own = await (owner && !owner.isDestroyed() ? dialog.showSaveDialog(owner, options) : dialog.showSaveDialog(options))
    return { ...own, replace: !own.canceled && Boolean(own.filePath) && existsSync(own.filePath!) } as { canceled: boolean; filePath: string; replace: boolean } // Windows asked the user
  }
  if (answer === 'gone') return { canceled: true, filePath: '', lost: true }
  return answer ? { canceled: false, filePath: answer.paths[0], replace: existsSync(answer.paths[0]) } : { canceled: true, filePath: '' } // `check` lets an existing one through only on the user's second click
}

/** Before writing over a file the user said to replace: it goes to the Recycle Bin, as whatever the explorer replaces does. */
export async function makeWay(path: string): Promise<void> {
  if (existsSync(path)) await shell.trashItem(path).catch(() => {}) // no bin on that drive: the write replaces it, as the user said
}

// ---- downloads ----

const held = new Map<string, { to: string; whole: boolean }>() // downloads still under their temporary name: where they go if the user never answers
/** A free name in Downloads: `report.pdf`, then `report (1).pdf`. */
function spare(path: string): string {
  const ext = extname(path), stem = path.slice(0, path.length - ext.length)
  let out = path
  for (let i = 1; existsSync(out); i += 1) out = `${stem} (${i})${ext}`
  return out
}
const HELD = ['EPERM', 'EACCES', 'EBUSY']
/** A virus scanner or the search index holds a file just written for a moment, so a refusal is tried again (as `shift` in fxOps). */
async function renamePatient(from: string, to: string): Promise<void> {
  for (const wait of [60, 250, 800, 2000, 4000, 0]) {
    try { await rename(from, to); return } catch (error) {
      if (!wait || !HELD.includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      await new Promise(r => setTimeout(r, wait))
    }
  }
}
async function move(from: string, to: string): Promise<void> {
  try { await renamePatient(from, to); return } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? ''
    if (code !== 'EXDEV' && !HELD.includes(code)) throw error
  }
  // Another drive, or the file cannot be renamed: a copy that takes the real name only when it is whole. Windows' copy keeps
  // the "came from the internet" mark.
  const part = `${to}.${randomUUID().slice(0, 8)}.part`
  try { await copyFile(from, part); await renamePatient(part, to) } catch (error) { await rm(part, { force: true }).catch(() => {}); throw error }
  await rm(from, { force: true }).catch(() => {})
}

/**
 * A download is saved where the user says in the Workstation's picker. It runs meanwhile under a temporary name in Downloads, since
 * Electron takes the path only at once. null: the Workstation cannot ask, so nothing is set and Electron opens Windows' window.
 */
export function holdDownload(item: DownloadItem, source: WebContents | null | undefined): Promise<{ ok: boolean; path: string }> | null {
  if (!page()) return null
  const name = item.getFilename() || 'download'
  const target = join(app.getPath('downloads'), name)
  const part = join(app.getPath('downloads'), `${name.slice(0, 120)}.${randomUUID().slice(0, 8)}.hwdownload`)
  item.setSavePath(part)
  const kept = { to: target, whole: false }
  held.set(part, kept)
  const stopped = new AbortController()
  const ended = new Promise<string>(done => item.once('done', (_event, state) => { kept.whole = state === 'completed'; if (!kept.whole) stopped.abort(); done(state) }))
  const from = source && !source.isDestroyed() ? source : null
  let site = ''
  try { site = new URL(item.getURL()).host } catch { /* a blob or a data address */ }
  const owner = from ? BrowserWindow.fromWebContents(from.hostWebContents ?? from) : null
  // A connection that drops is picked up again; given up on, the download fails in the open instead of waiting for ever.
  let tries = 0, pausing = false
  item.on('updated', (_event, state) => {
    if (state !== 'interrupted' || pausing) return
    if (tries >= 3 || !item.canResume()) { item.cancel(); return }
    tries += 1; pausing = true
    setTimeout(() => { pausing = false; try { item.resume() } catch { /* over already */ } }, 2000)
  })
  const chosen = pickSave(owner, { title: 'Save download', defaultPath: target }, { site, signal: stopped.signal, quiet: !atHand(from) }).then<Awaited<ReturnType<typeof pickSave>>, Awaited<ReturnType<typeof pickSave>>>(choice => {
    if (choice.canceled && !choice.lost) { try { item.cancel() } catch { /* over already */ } }
    return choice
  }, () => ({ canceled: true, filePath: '', lost: true }))
  return Promise.all([chosen, ended]).then(async ([choice, state]) => {
    if (state !== 'completed' || (choice.canceled && !choice.lost)) {
      held.delete(part)
      await rm(part, { force: true }).catch(() => {})
      return { ok: false, path: '' }
    }
    // Only a replace the user confirmed replaces: a file that appeared there meanwhile (a second download of the name) is left alone.
    let to = choice.filePath || target
    if (choice.replace) await makeWay(to)
    else to = spare(to)
    try { await move(part, to) } catch {
      to = spare(target) // the chosen place refused it (locked, full): it is kept in Downloads, never dropped
      try { await move(part, to) } catch { to = part }
    }
    held.delete(part)
    return { ok: true, path: to }
  })
}
