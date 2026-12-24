import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants, existsSync, realpathSync } from 'node:fs'
import { cp, lstat, mkdir, readdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { freeName, type FxChange, type FxChecked, type FxConflict, type FxResult } from '../shared/explorer'
import { assertSafeLocalPath } from './files'
import { checkName, guardHome } from './project'

/**
 * What the file explorer changes on disk. Three rules hold for every function here: nothing is overwritten (a file that is
 * replaced goes to the Recycle Bin first), nothing is deleted for good (`trash` is the Recycle Bin), and Hermes's own folder
 * is never changed (AGENTS.md hard rule 1). Every change can be taken back with `undo`, except a trip to the Recycle Bin.
 * The one thing removed for good is a copy of our own that did not get finished, under a name only it has.
 */

export interface FxHooks { trash(path: string): Promise<void>; progress?(done: number, total: number, name: string): void; stopped?(): boolean }
class Stopped extends Error {}

const real = (p: string): string => { try { return realpathSync.native(p) } catch { return resolve(p) } }
const inside = (dir: string, path: string): boolean => { const rel = relative(real(dir), real(path)); return rel === '' || !(rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) }
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()
const there = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false)

const KEPT = [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData, homedir(), dirname(homedir())].filter((p): p is string => Boolean(p))
/** Windows' own calls drop a space or a dot at the end of a name, and the app's path check trims: such a name would reach its
 *  neighbour without one, so it is refused. */
export function localPath(raw: unknown): string {
  if (typeof raw === 'string' && resolve(raw.trimStart()).split(sep).some(name => /[\s.]$/.test(name))) throw new Error('A name in its path ends in a space or a dot, so it cannot be told from another file here. Rename it in a terminal.')
  return assertSafeLocalPath(raw)
}
/** A path whose entry may be moved, renamed or recycled. */
function changeable(raw: unknown): string {
  const path = localPath(raw)
  if (dirname(path) === path) throw new Error('A whole drive is not changed from here.')
  if (KEPT.some(k => same(resolve(k), path))) throw new Error('Windows needs this folder where it is.')
  guardHome(path)
  return path
}
const readable = (raw: unknown): string => { const path = localPath(raw); if (dirname(path) === path) throw new Error('A whole drive is not copied from here.'); return path }

export function inWords(error: unknown): string {
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === 'EPERM' || code === 'EACCES') return 'Windows did not allow it. It may be open in a program, or need administrator rights.'
  if (code === 'EBUSY') return 'It is open in another program.'
  if (code === 'ENOSPC') return 'The drive is full.'
  if (code === 'ENOENT') return 'It is not there any more.'
  return String((error as Error)?.message ?? error)
}

// ---- undo ----

/** One thing a step did, in the order it was done: moved (`from`), or made, with a mark of what it was when it landed. */
interface Did { from?: string; to: string; mark?: string }
/** `binned`: how much of the step went to the Recycle Bin, which only the user can restore. */
interface Step { label: string; did: Did[]; binned: number }
const steps: Step[] = []
const remember = (label: string, did: Did[], binned = 0) => { if (did.length || binned) { steps.push({ label, did, binned }); if (steps.length > 50) steps.shift() } }
/** Every name, size and date at and below a path, as one short mark. A folder's own date is left out: it moves by itself. */
async function markOf(path: string): Promise<string> {
  const sum = createHash('sha1')
  const add = async (at: string, rel: string): Promise<void> => {
    const info = await lstat(at)
    if (!info.isDirectory()) { sum.update(`${rel}|${info.size}|${info.mtimeMs}\n`); return }
    sum.update(`${rel}|\n`)
    for (const name of (await readdir(at)).sort()) await add(join(at, name), `${rel}/${name}`)
  }
  await add(path, '')
  return sum.digest('hex')
}
const count = (n: number) => (n === 1 ? '1 item' : `${n} items`)

/** Takes the last change back, last thing first: what was moved or renamed goes back, and what was made goes to the Recycle
 *  Bin unless it is no longer what was put there. A step that only recycled is said, never skipped: undoing the one before
 *  it would be a surprise. */
export async function undoLast(hooks: FxHooks): Promise<string> {
  const step = steps.pop()
  if (!step) throw new Error('There is nothing to undo.')
  if (!step.did.length) return `${step.label} went to the Recycle Bin. Bring it back from there. Undo again takes back the change before it.`
  const stuck: string[] = []
  for (const { from, to, mark } of [...step.did].reverse()) {
    try {
      if (!(await there(to))) { if (from) throw new Error('It is not there any more.'); continue }
      if (from) await put('move', to, from, hooks)
      else if ((await markOf(to)) !== mark) throw new Error('It has been changed since, so it was kept.')
      else await hooks.trash(to)
    } catch (error) { stuck.push(`${basename(to)}: ${inWords(error)}`) }
  }
  if (stuck.length) throw new Error(`Undid "${step.label}" except for ${stuck.slice(0, 3).join(' ')}${stuck.length > 3 ? ` And ${stuck.length - 3} more.` : ''}`)
  return `Undid: ${step.label}${step.binned ? '. What it replaced or recycled is in the Recycle Bin.' : ''}`
}

// ---- copy and move ----

const EXISTS = 'Something with this name is already there.'
/** A rename that never lands on another file: Windows' own replaces one without a word. `patient`: a virus scanner or the
 *  search index holds what was just written for a moment, so a refusal is tried again. */
async function shift(from: string, to: string, patient = false): Promise<void> {
  for (const wait of patient ? [60, 250, 800, 0] : [0]) {
    if (!same(from, to) && (await there(to))) throw new Error(EXISTS)
    try { await rename(from, to); return } catch (error) {
      if (!wait || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      await new Promise(r => setTimeout(r, wait))
    }
  }
}

/** One entry to its new place. A copy grows under a name of its own beside it and takes the real name only when it is whole,
 *  so a stop, a full drive or a pulled stick never leaves half a copy that looks complete. What is replaced goes to the
 *  Recycle Bin only then. A move to another drive is a copy, after which the original goes to the Recycle Bin. */
async function put(kind: 'copy' | 'move', from: string, to: string, hooks: FxHooks, replace = false, tick: (name: string) => void = () => {}): Promise<Did> {
  if (!replace && !same(from, to) && (await there(to))) throw new Error(EXISTS)
  const part = join(dirname(to), `${basename(to).slice(0, 200)}.${randomUUID().slice(0, 8)}.part`)
  let copied = kind === 'copy', binned = false, mark = ''
  if (!copied) try { await shift(from, replace ? part : to); if (!replace) return { from, to } } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error; copied = true }
  try {
    const go = () => { if (hooks.stopped?.()) throw new Stopped() }
    if (copied) {
      const before = kind === 'move' ? await markOf(from) : ''
      await cp(from, part, { recursive: true, errorOnExist: true, force: false, mode: constants.COPYFILE_EXCL, preserveTimestamps: true, verbatimSymlinks: true, filter: path => { go(); tick(basename(path)); return true } })
      if (kind === 'move' && (await markOf(from)) !== before) throw new Error('A program was still writing to it, so it was left where it is.')
      if (kind === 'copy') mark = await markOf(part) // before it has its name: from then on the user may be editing it
    }
    go() // one large file cannot be stopped inside: it is let go here, before anything is replaced
    if (replace) { await hooks.trash(to); binned = true }
    await shift(part, to, true)
  } catch (error) {
    if (copied) await rm(part, { recursive: true, force: true, maxRetries: 3 }).catch(() => { throw new Error(`${inWords(error)} An unfinished copy is left at ${part}`.trim()) })
    else await shift(part, from, true).catch(() => { throw new Error(`${inWords(error)} The file is now at ${part}`) })
    if (binned) throw new Error(`${inWords(error)} The one it was to replace is in the Recycle Bin.`)
    throw error
  }
  if (kind === 'copy') return { to, mark }
  if (copied) await hooks.trash(from).catch(() => { throw new Error('It was copied, but the original could not be moved to the Recycle Bin. It is in both places now.') })
  return { from, to }
}

/** Copies or moves entries into a folder. With `ask`, any name already taken there stops it before anything is touched and
 *  comes back in `conflicts`; the window asks and calls again with the answer. */
export async function transfer(kind: 'copy' | 'move', paths: unknown[], toDir: unknown, conflict: FxConflict, hooks: FxHooks): Promise<FxResult> {
  const dir = localPath(toDir)
  if (!(await lstat(real(dir)).then(s => s.isDirectory(), () => false))) throw new Error('The destination folder is not there.')
  const result: FxResult = { done: [], conflicts: [], failed: [] }
  const planned = new Set<string>()
  const taken = (name: string) => planned.has(name.toLowerCase()) || existsSync(join(dir, name))
  const plan: Array<{ from: string; to: string; replace: boolean }> = []
  for (const raw of paths) {
    try {
      const from = kind === 'move' ? changeable(raw) : readable(raw)
      if (!(await there(from))) throw new Error('It is not there any more.')
      if ((await lstat(from)).isDirectory() && inside(from, dir)) throw new Error('A folder cannot go into itself.')
      let name = basename(from)
      const home = same(real(dirname(from)), real(dir))
      if (home && kind === 'move') continue
      const clash = !home && taken(name)
      if (clash && conflict === 'ask') { result.conflicts.push(from); continue }
      if (clash && conflict === 'skip') continue
      if (home || (clash && (conflict === 'both' || planned.has(name.toLowerCase())))) name = freeName(name, '- Copy', taken)
      guardHome(join(dir, name))
      const replace = clash && conflict === 'replace' && !planned.has(name.toLowerCase()) && existsSync(join(dir, name))
      if (replace) changeable(join(dir, name))
      if (replace && inside(join(dir, name), from)) throw new Error('It lies inside the folder it would replace.')
      planned.add(name.toLowerCase())
      plan.push({ from, to: join(dir, name), replace })
    } catch (error) { result.failed.push({ path: String(raw), why: inWords(error) }) }
  }
  if (result.conflicts.length) return { ...result, failed: [] }
  const did: Did[] = []
  let binned = 0
  for (const [i, { from, to, replace }] of plan.entries()) {
    if (hooks.stopped?.()) { result.stopped = true; break }
    hooks.progress?.(i, plan.length, basename(from))
    try {
      did.push(await put(kind, from, to, hooks, replace, name => hooks.progress?.(i, plan.length, name)))
      result.done.push({ from, to })
      if (replace) binned += 1
    } catch (error) {
      if (error instanceof Stopped) { result.stopped = true; break }
      result.failed.push({ path: from, why: inWords(error) })
    }
  }
  remember(`${kind === 'copy' ? 'copy' : 'move'} ${count(result.done.length)}`, did, binned)
  return result
}

export async function renameTo(raw: unknown, newName: unknown): Promise<string> {
  const from = changeable(raw)
  const to = join(dirname(from), checkName(newName))
  if (to === from) return from
  if (!same(to, from) && (await there(to))) throw new Error(`"${basename(to)}" already exists here.`) // only the letter case changed: the same file
  try { await rename(from, to) } catch (error) { throw new Error(inWords(error)) }
  remember(`rename ${basename(from)}`, [{ from, to }])
  return to
}

export async function create(rawDir: unknown, kind: unknown, rawName: unknown): Promise<string> {
  const dir = localPath(rawDir)
  const wanted = checkName(rawName)
  const ext = kind === 'file' ? extname(wanted) : ''
  let name = wanted
  for (let n = 2; existsSync(join(dir, name)); n += 1) name = `${wanted.slice(0, wanted.length - ext.length)} (${n})${ext}`
  const path = join(dir, name)
  guardHome(path)
  try { if (kind === 'file') await writeFile(path, '', { flag: 'wx' }); else await mkdir(path) } catch (error) { throw new Error(inWords(error)) }
  remember(`new ${kind === 'file' ? 'file' : 'folder'}`, [{ to: path, mark: await markOf(path) }])
  return path
}

export async function recycle(paths: unknown[], hooks: FxHooks): Promise<FxResult> {
  const result: FxResult = { done: [], conflicts: [], failed: [] }
  for (const raw of paths) {
    try { const path = changeable(raw); await hooks.trash(path); result.done.push({ from: path, to: '' }) } catch (error) { result.failed.push({ path: String(raw), why: inWords(error) }) }
  }
  remember(result.done.length === 1 ? basename(result.done[0].from) : count(result.done.length), [], result.done.length)
  return result
}

// ---- archives ----
// Zip goes through .NET, which every Windows has: the tar that comes with Windows crashes on a name outside the system's own
// letters (measured 2026-12-24, 3.8.9). The rest goes to 7-Zip where it is installed, else to that tar.

const SYSTEM = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
const SEVEN = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].flatMap(p => (p ? [join(p, '7-Zip', '7z.exe')] : [])).find(p => existsSync(p))
const LOCKED = 'It is locked with a password. Use the row of your archive program under "More from Windows".'
function tool(exe: string, args: string[], hooks: FxHooks, env: Record<string, string> = {}): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, ...env } })
    let said = ''
    child.stderr.on('data', part => { if (said.length < 4000) said += String(part) })
    const watch = setInterval(() => { if (hooks.stopped?.()) child.kill() }, 200)
    child.on('error', error => { clearInterval(watch); fail(error) })
    child.on('close', code => {
      clearInterval(watch)
      if (hooks.stopped?.()) fail(new Stopped())
      else if (code === 0) done()
      else fail(new Error(/passphrase|encrypt|password/i.test(said) ? LOCKED : `The archive could not be read or written. ${said.trim().split('\n').map(l => l.trim()).filter(Boolean)[0] ?? ''}`.trim().slice(0, 300)))
    })
  })
}
/** The scripts are fixed. What they work on comes in the environment, never as part of the command. */
const ZIP_HEAD = "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8;Add-Type -AssemblyName System.IO.Compression,System.IO.Compression.FileSystem;try{"
const ZIP_TAIL = '}catch{$e=$_.Exception;while($e.InnerException){$e=$e.InnerException};[Console]::Error.WriteLine($e.Message);exit 1}'
const UNZIP = `${ZIP_HEAD}[IO.Compression.ZipFile]::ExtractToDirectory($env:HW_ZIP,$env:HW_DIR)${ZIP_TAIL}`
const ZIP = `${ZIP_HEAD}$z=[IO.Compression.ZipFile]::Open($env:HW_ZIP,'Create');try{$root=$env:HW_DIR.TrimEnd('\\').Length+1;foreach($n in ($env:HW_NAMES -split '\\|')){$i=Get-Item -Force -LiteralPath (Join-Path $env:HW_DIR $n);$all=if($i.PSIsContainer){@($i)+@(Get-ChildItem -LiteralPath $i.FullName -Recurse -Force)}else{@($i)};foreach($f in $all){$r=$f.FullName.Substring($root).Replace('\\','/');if($f.PSIsContainer){[void]$z.CreateEntry($r+'/')}else{[void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z,$f.FullName,$r)}}}}finally{$z.Dispose()}${ZIP_TAIL}`
const script = (text: string, env: Record<string, string>, hooks: FxHooks) => tool(join(SYSTEM, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(text, 'utf16le').toString('base64')], hooks, env)
async function unpack(archive: string, into: string, hooks: FxHooks): Promise<void> {
  const file = await open(archive, 'r'), head = Buffer.alloc(8)
  try { await file.read(head, 0, 8, 0) } finally { await file.close() }
  if (head.readUInt32LE(0) === 0x04034b50) {
    if (head.readUInt16LE(6) & 1) throw new Error(LOCKED)
    return script(UNZIP, { HW_ZIP: archive, HW_DIR: into }, hooks)
  }
  if (SEVEN && !/\.(tar|tgz|gz|bz2|xz)$/i.test(archive)) return tool(SEVEN, ['x', archive, `-o${into}`, '-y', '-p', '-bso0', '-bsp0'], hooks) // an empty password: it must not wait for one
  return tool(join(SYSTEM, 'tar.exe'), ['-xf', archive, '-C', into], hooks)
}
/** Windows' note that a file came from the internet goes on to what comes out of it, as Windows' own Extract All does: without it a program in there would run unasked. */
async function passOn(archive: string, dir: string): Promise<void> {
  const note = await readFile(`${archive}:Zone.Identifier`).catch(() => null)
  if (!note) return
  for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) if (e.isFile()) await writeFile(`${join(e.parentPath, e.name)}:Zone.Identifier`, note).catch(() => {}) // a drive without such notes (exFAT) has nowhere to keep it
}
const numbered = (dir: string, wanted: string, ext = ''): string => { let name = `${wanted}${ext}`; for (let n = 2; existsSync(join(dir, name)); n += 1) name = `${wanted} (${n})${ext}`; return join(dir, name) }

/** Everything in an archive into a new folder of its name. Unpacked under a name of our own first, so a stop or a broken archive leaves nothing half done. */
export async function extract(raw: unknown, intoDir: unknown, hooks: FxHooks): Promise<string> {
  const archive = readable(raw), dir = intoDir ? localPath(intoDir) : dirname(archive)
  guardHome(join(dir, 'x'))
  const stem = basename(archive).replace(/(\.tar)?\.[^.]+$/i, '').replace(/[\s.]+$/, '') || 'Archive'
  const part = join(dir, `${stem.slice(0, 100)}.${randomUUID().slice(0, 8)}.part`)
  try {
    await mkdir(part)
    await unpack(archive, part, hooks)
    await passOn(archive, part)
    // An archive that holds one folder and nothing else is that folder: not a folder in a folder.
    const inside = await readdir(part, { withFileTypes: true }), only = inside.length === 1 && inside[0].isDirectory() ? inside[0].name : ''
    const to = numbered(dir, only || stem)
    await shift(only ? join(part, only) : part, to, true)
    remember(`extract ${basename(archive)}`, [{ to, mark: await markOf(to) }])
    return to
  } catch (error) { throw error instanceof Stopped ? new Error('Stopped. Nothing was extracted.') : new Error(inWords(error)) } finally { await rm(part, { recursive: true, force: true, maxRetries: 3 }).catch(() => {}) }
}

/** Files and folders of one folder into a new zip beside them. */
export async function compress(paths: unknown[], hooks: FxHooks): Promise<string> {
  const list = paths.map(readable)
  if (!list.length) throw new Error('There is nothing to compress.')
  const dir = dirname(list[0])
  if (list.some(p => !same(dirname(p), dir))) throw new Error('These are in different folders. Compress what lies in one folder.')
  guardHome(join(dir, 'x'))
  const stem = list.length > 1 ? basename(dir).replace(/[\\:]/g, '') || 'Archive' : (await lstat(list[0])).isDirectory() ? basename(list[0]) : basename(list[0], extname(list[0]))
  const part = join(dir, `${stem.slice(0, 100)}.${randomUUID().slice(0, 8)}.part`)
  try {
    await script(ZIP, { HW_ZIP: part, HW_DIR: dir, HW_NAMES: list.map(p => basename(p)).join('|') }, hooks) // no name can hold a |
    const to = numbered(dir, stem, '.zip')
    await shift(part, to, true)
    remember(`compress ${count(list.length)}`, [{ to, mark: await markOf(to) }])
    return to
  } catch (error) { throw error instanceof Stopped ? new Error('Stopped. Nothing was made.') : new Error(inWords(error)) } finally { await rm(part, { force: true, maxRetries: 3 }).catch(() => {}) }
}

const IMAGES = new Set(['png', 'jpg', 'jpeg', 'jfif', 'webp', 'gif', 'bmp', 'ico'])
/** An edited picture beside the one it came from, never over it. */
export async function saveImage(rawSource: unknown, ext: unknown, bytes: unknown, cropped = false): Promise<string> {
  const source = localPath(rawSource)
  if (typeof ext !== 'string' || !IMAGES.has(ext) || !(bytes instanceof Uint8Array) || !bytes.length) throw new Error('There is no picture to save.')
  const dir = dirname(source)
  const stem = basename(source, extname(source)), taken = (name: string) => existsSync(join(dir, name))
  let name = `${stem}${cropped ? '-cropped' : ''}.${ext}`
  if (cropped) for (let n = 2; taken(name); n += 1) name = `${stem}-cropped-${n}.${ext}`
  else if (taken(name)) name = freeName(name, '(edited)', taken)
  const path = join(dir, name)
  guardHome(path)
  try { await writeFile(path, bytes, { flag: 'wx' }) } catch (error) { throw new Error(inWords(error)) }
  remember(`save ${basename(path)}`, [{ to: path, mark: await markOf(path) }])
  return path
}

// ---- changes Hermes proposes ----

/** Each proposed change with what stands in its way, if anything. Reads only. A folder an earlier line makes counts as there,
 *  and nothing is recycled when an earlier line that needed it (a copy to keep, say) cannot be done. */
export async function checkChanges(changes: unknown): Promise<FxChecked[]> {
  if (!Array.isArray(changes) || !changes.length) throw new Error('A proposal needs a list of changes.')
  if (changes.length > 500) throw new Error('A proposal holds at most 500 changes. Split it.')
  const made = new Set<string>(), gone = new Set<string>(), held: string[] = []
  const under = (path: string, dir: string) => path === dir || path.startsWith(dir + sep)
  const isThere = async (path: string) => made.has(path.toLowerCase()) || (![...gone].some(g => under(path.toLowerCase(), g)) && (await there(path)))
  const out: FxChecked[] = []
  for (const raw of changes as FxChange[]) {
    const change: FxChecked = { kind: raw?.kind, ...(raw?.from && raw.kind !== 'folder' ? { from: String(raw.from) } : {}), ...(raw?.to && raw.kind !== 'trash' ? { to: String(raw.to) } : {}) }
    try {
      if (!['move', 'copy', 'trash', 'folder'].includes(change.kind)) throw new Error('This is not a change the explorer makes. Use move, copy, trash or folder.')
      if (change.kind !== 'folder') {
        change.from = change.kind === 'copy' ? readable(change.from) : changeable(change.from)
        if (!(await isThere(change.from))) throw new Error('It is not there.')
        if (change.kind === 'trash' && held.some(h => inside(h, change.from!) || inside(change.from!, h))) throw new Error('An earlier change of it cannot be done.')
        const info = await lstat(change.from).catch(() => null)
        if (info) { change.dir = info.isDirectory(); change.size = info.isDirectory() ? undefined : info.size }
      }
      if (change.kind !== 'trash') {
        change.to = localPath(change.to)
        checkName(basename(change.to))
        guardHome(change.to)
        if (await isThere(change.to)) throw new Error(EXISTS)
        if (!(await isThere(dirname(change.to)))) throw new Error('The folder it goes into is not there.')
        if (change.from && change.dir && inside(change.from, dirname(change.to))) throw new Error('A folder cannot go into itself.')
        made.add(change.to.toLowerCase())
      }
      if (change.from && change.kind !== 'copy') { const left = change.from.toLowerCase(); gone.add(left); for (const m of made) if (under(m, left)) made.delete(m) }
    } catch (error) { change.problem = inWords(error); if (change.from) held.push(change.from) }
    out.push(change)
  }
  return out
}

/** Carries out the changes the user approved, checked again now. One with a problem is left out and reported, and after a
 *  failure nothing more is recycled: a later line may count on what an earlier one did not do. */
export async function applyChanges(changes: unknown, hooks: FxHooks): Promise<FxResult> {
  const checked = await checkChanges(changes)
  const result: FxResult = { done: [], conflicts: [], failed: [] }
  const did: Did[] = []
  let binned = 0
  for (const [i, change] of checked.entries()) {
    const path = change.from ?? change.to ?? ''
    if (hooks.stopped?.()) { result.stopped = true; break }
    hooks.progress?.(i, checked.length, basename(path))
    if (change.problem) { result.failed.push({ path, why: change.problem }); continue }
    if (change.kind === 'trash' && result.failed.length) { result.failed.push({ path, why: 'Left where it is, because an earlier change failed.' }); continue }
    try {
      if (change.kind === 'folder') { await mkdir(change.to!); did.push({ to: change.to!, mark: await markOf(change.to!) }) }
      else if (change.kind === 'trash') { await hooks.trash(change.from!); binned += 1 }
      else did.push(await put(change.kind, change.from!, change.to!, hooks))
      result.done.push({ from: change.from ?? '', to: change.to ?? '' })
    } catch (error) { if (error instanceof Stopped) { result.stopped = true; break } result.failed.push({ path, why: inWords(error) }) }
  }
  remember(`Hermes's ${count(result.done.length)}`, did, binned)
  return result
}
