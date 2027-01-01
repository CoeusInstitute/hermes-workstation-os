import { readlinkSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { ATTR, compileQuery, joinPath, kindOf, isSecret, MAX_FOUND, NOT_A_FOLDER, pickShown, pictured, SKIPPED, unpack, type FxDrive, type FxEntry, type FxPacked, type FxPeek } from '../shared/explorer'
import { miniOf } from './fxMini'

/**
 * The file explorer's helper: a process of its own (Electron `utilityProcess`), started by `explorer.ts` when an explorer
 * window opens and ended when the last one closes. Every native Windows call of the explorer is made here, because what it
 * loads (drivers of slow drives, other programs' thumbnail extensions) can hang or crash, and must not take the app with it.
 * It must stay on the process's main thread: shell calls from a worker thread crashed the process (measured 2026-12-22).
 * It only reads: folders, drives, thumbnails, and the clipboard's list of files. Changes to files are made in main, with Node.
 */

const koffi = require('koffi') as typeof import('koffi')
const kernel = koffi.load('kernel32.dll')
const user = koffi.load('user32.dll')
const shell = koffi.load('shell32.dll')
const gdi = koffi.load('gdi32.dll')
const ole = koffi.load('ole32.dll')
ole.func('int CoInitializeEx(void *, uint32_t)')(null, 2)

// ---- folders ----

const CreateFileW = kernel.func('intptr_t CreateFileW(const char16_t *, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)')
const DirInfo = kernel.func('int GetFileInformationByHandleEx(intptr_t, int, void *, uint32_t)')
const CloseHandle = kernel.func('int CloseHandle(intptr_t)')
const GetLastError = kernel.func('uint32_t GetLastError()')
const BUF = Buffer.alloc(256 * 1024)
const EPOCH = 11_644_473_600_000 // 1601 to 1970, in ms
const LINKS = new Set([0xa000000c, 0xa0000003]) // symbolic link, junction. Other reparse points (OneDrive's) are ordinary folders.

interface Row { name: string; size: number; mtime: number; attr: number }
/** Names, sizes, dates and attributes in one pass of a few calls. Asking Node for each file's details took 65 times as long. */
function rows(dir: string): Row[] {
  const handle = CreateFileW(`\\\\?\\${dir}`, 1, 7, null, 3, 0x02000000, null) as number
  if (Number(handle) === -1) {
    const code = GetLastError() as number
    throw new Error(code === 5 ? 'Windows does not let you open this folder.' : code === 2 || code === 3 ? 'This folder is not there any more.' : code === 21 ? 'This drive is empty or not ready.' : `This folder could not be opened (Windows error ${code}).`)
  }
  const out: Row[] = []
  try {
    for (let kind = 15; ; kind = 14) { // 15 starts the listing, 14 goes on with it
      if (!DirInfo(handle, kind, BUF, BUF.length)) {
        const code = GetLastError() as number
        if (code === 18 || code === 2) break // the end. Anything else is a listing cut short, which must not pass for a whole one.
        throw new Error(statSync(dir, { throwIfNoEntry: false })?.isFile() ? NOT_A_FOLDER : `This folder could not be read to its end (Windows error ${code}).`)
      }
      for (let o = 0; ;) {
        const next = BUF.readUInt32LE(o)
        const name = BUF.toString('utf16le', o + 68, o + 68 + BUF.readUInt32LE(o + 60))
        if (name !== '.' && name !== '..') {
          let attr = BUF.readUInt32LE(o + 56)
          if (attr & ATTR.link && !LINKS.has(BUF.readUInt32LE(o + 64))) attr &= ~ATTR.link
          out.push({ name, size: Number(BUF.readBigInt64LE(o + 40)), mtime: Number(BUF.readBigInt64LE(o + 24)) / 1e4 - EPOCH, attr })
        }
        if (!next) break
        o += next
      }
    }
  } finally { CloseHandle(handle) }
  return out
}
const pack = (list: Row[]): FxPacked => ({
  names: list.map(e => e.name).join('\0'),
  size: Float64Array.from(list, e => e.size), mtime: Float64Array.from(list, e => e.mtime), attr: Uint32Array.from(list, e => e.attr >>> 0)
})

const stopped = new Set<string>()
const breathe = () => new Promise<void>(resolve => setImmediate(resolve)) // lets a stop, a listing or another search in

/** Every folder under `root`, nearest first, without following links. */
async function walk(id: string, root: string, all: boolean, visit: (rel: string, list: Row[]) => boolean, beat: () => void): Promise<{ denied: number; skipped: number }> {
  const queue = ['']
  let denied = 0, skipped = 0, last = Date.now()
  for (let head = 0; head < queue.length && !stopped.has(id); head += 1) {
    const rel = queue[head]
    let list: Row[]
    try { list = rows(rel ? joinPath(root, rel) : root) } catch (error) { if (!rel) throw error; denied += 1; continue }
    for (const e of list) {
      if (!(e.attr & ATTR.dir) || e.attr & ATTR.link) continue
      if (!all && SKIPPED.has(e.name.toLowerCase())) skipped += 1
      else queue.push(rel ? `${rel}\\${e.name}` : e.name)
    }
    if (!visit(rel, list)) break
    if (Date.now() - last > 40) { beat(); await breathe(); last = Date.now() }
  }
  return { denied, skipped }
}

async function search(id: string, root: string, query: string, all: boolean): Promise<void> {
  const test = compileQuery(query)
  let batch: Row[] = [], scanned = 0, found = 0
  const send = (more: { denied: number; skipped: number; done: boolean }) => { post({ id, part: { ...pack(batch), scanned, capped: found >= MAX_FOUND, ...more } }); batch = [] }
  const { denied, skipped } = await walk(id, root, all, (rel, list) => {
    scanned += list.length
    for (const e of list) if (found < MAX_FOUND && (!test || test({ name: e.name, dir: Boolean(e.attr & ATTR.dir), size: e.size, mtime: e.mtime }))) { found += 1; batch.push(rel ? { ...e, name: `${rel}\\${e.name}` } : e) }
    return found < MAX_FOUND
  }, () => send({ denied: 0, skipped: 0, done: false }))
  if (!stopped.has(id)) send({ denied, skipped, done: true })
}

async function size(id: string, root: string) {
  const sum = { files: 0, folders: 0, bytes: 0 }
  const { denied } = await walk(id, root, true, (_rel, list) => { for (const e of list) if (e.attr & ATTR.dir) sum.folders += 1; else { sum.files += 1; sum.bytes += e.size } return true }, () => {})
  return { ...sum, denied, done: !stopped.has(id) }
}

const SHOWN = 3
const LOOKS_IN = 6 // folders further in that are looked at when nothing here makes a picture
const TELLING = /^(public|assets?|images?|img|media|static|docs?|screenshots?|pictures|photos)$/i
const MADE = /^(dist|build|out|target|bin|obj|release|coverage|vendor)$/i // what a tool wrote, not what the folder is about
/** Where a link leads, read from the link itself: following it would already call the server of a network share. */
function leadsAway(path: string): boolean {
  let at = path
  for (let i = 0; i < 8; i += 1) {
    try { at = resolve(dirname(at), readlinkSync(at)) } catch { return false } // not a link: the end of the way
    if (/^[\\/]{2}/.test(at)) return true
  }
  return true
}
function peek(path: string): FxPeek {
  if (leadsAway(path)) throw new Error('This folder is a link to another machine.')
  const entries = (dir: string) => unpack(dir, pack(rows(dir))).filter(e => !(e.attr & (ATTR.hidden | ATTR.system)))
  const here = rows(path), all = unpack(path, pack(here)).filter(e => !(e.attr & (ATTR.hidden | ATTR.system))), files = all.filter(e => !e.dir), folders = all.filter(e => e.dir)
  const kinds = new Map<string, number>()
  for (const e of files) kinds.set(kindOf(e), (kinds.get(kindOf(e)) ?? 0) + 1)
  let show = pickShown(files, SHOWN)
  if (show.length < SHOWN || !show.some(pictured)) {
    const first = (e: FxEntry) => Number(TELLING.test(e.name))
    const inner = folders.filter(e => !(e.attr & ATTR.link) && !e.name.startsWith('.') && !SKIPPED.has(e.name.toLowerCase()) && !MADE.test(e.name) && !isSecret(e.path)).sort((a, b) => first(b) - first(a) || b.mtime - a.mtime).slice(0, LOOKS_IN)
    const deeper = pickShown(inner.flatMap(e => { try { return entries(e.path) } catch { return [] } }), SHOWN)
    // Something to look at further in goes before code that lies here.
    show = [...show.filter(pictured), ...deeper.filter(pictured), ...show.filter(e => !pictured(e)), ...deeper.filter(e => !pictured(e))].slice(0, SHOWN)
  }
  return {
    files: files.length, folders: folders.length, bytes: files.reduce((sum, e) => sum + e.size, 0), git: here.some(e => e.name === '.git'),
    kinds: [...kinds].map(([kind, count]) => ({ kind, count })).sort((a, b) => Number(a.kind === 'other') - Number(b.kind === 'other') || b.count - a.count),
    newest: [...all].sort((a, b) => b.mtime - a.mtime).slice(0, 5), show
  }
}

// ---- drives ----

const GetLogicalDrives = kernel.func('uint32_t GetLogicalDrives()')
const GetDriveTypeW = kernel.func('uint32_t GetDriveTypeW(const char16_t *)')
const GetVolumeInformationW = kernel.func('int GetVolumeInformationW(const char16_t *, void *, uint32_t, void *, void *, void *, void *, uint32_t)')
const GetDiskFreeSpaceExW = kernel.func('int GetDiskFreeSpaceExW(const char16_t *, void *, void *, void *)')
kernel.func('uint32_t SetErrorMode(uint32_t)')(1) // no "insert a disk" box for an empty card reader

const DeviceIoControl = kernel.func('int DeviceIoControl(intptr_t, uint32_t, void *, uint32_t, void *, uint32_t, void *, void *)')
const BUS: Record<number, string> = { 3: 'ATA', 7: 'USB', 8: 'RAID', 11: 'SATA', 12: 'SD card', 13: 'MMC', 14: 'Virtual', 15: 'Virtual', 17: 'NVMe' }
/** What the disk under a drive letter says it is. Opened without read access, so it needs no administrator and wakes no disk. */
function diskOf(letter: string): { disk: string; model: string } {
  const handle = CreateFileW(`\\\\.\\${letter}:`, 0, 3, null, 3, 0, null) as number
  if (Number(handle) === -1) return { disk: '', model: '' }
  const ask = (property: number, out: Buffer) => { const query = Buffer.alloc(12); query.writeUInt32LE(property, 0); return DeviceIoControl(handle, 0x2d1400, query, 12, out, out.length, Buffer.alloc(4), null) as number }
  try {
    const about = Buffer.alloc(1024), seek = Buffer.alloc(12)
    if (!ask(0, about)) return { disk: '', model: '' }
    const text = (field: number) => { const at = about.readUInt32LE(field); return at ? about.toString('latin1', at, about.indexOf(0, at)).trim() : '' }
    const spins = ask(7, seek) ? (seek[8] ? 'hard drive' : 'SSD') : 'drive'
    return { disk: [BUS[about.readUInt32LE(28)], spins].filter(Boolean).join(' '), model: [text(12), text(16)].filter(Boolean).join(' ') }
  } finally { CloseHandle(handle) }
}

function drives(): FxDrive[] {
  const mask = GetLogicalDrives() as number
  return Array.from({ length: 26 }, (_, i) => i).filter(i => mask & (1 << i)).flatMap((i): FxDrive[] => {
    const root = `${String.fromCharCode(65 + i)}:\\`
    const type = GetDriveTypeW(root) as number
    const kind = type === 3 ? 'fixed' : type === 2 ? 'removable' : type === 4 ? 'network' : 'other'
    // A network drive is named without being asked: one that is offline takes half a minute to say so.
    if (kind === 'network') return [{ root, label: 'Network drive', free: 0, total: 0, kind, fs: '', disk: 'Network drive', model: '' }]
    const label = Buffer.alloc(524), fs = Buffer.alloc(524), free = Buffer.alloc(8), total = Buffer.alloc(8)
    if (!GetVolumeInformationW(root, label, 261, null, null, null, fs, 261)) return []
    GetDiskFreeSpaceExW(root, free, total, null)
    return [{ root, label: label.toString('utf16le').split('\0')[0] || (kind === 'removable' ? 'USB drive' : 'Local disk'), free: Number(free.readBigUInt64LE()), total: Number(total.readBigUInt64LE()), kind, fs: fs.toString('utf16le').split('\0')[0], ...diskOf(root[0]) }]
  })
}

// ---- thumbnails: the pictures Windows' own Explorer draws ----

koffi.struct('FX_SIZE', { cx: 'int', cy: 'int' })
const CreateItem = shell.func('int SHCreateItemFromParsingName(const char16_t *, void *, const void *, _Out_ void **)')
const GetImage = koffi.proto('int FxGetImage(void *, FX_SIZE, int, _Out_ void **)')
const Release = koffi.proto('uint32_t FxRelease(void *)')
const GetObjectW = gdi.func('int GetObjectW(void *, int, void *)')
const DeleteObject = gdi.func('int DeleteObject(void *)')
const GetDIBits = gdi.func('int GetDIBits(void *, void *, uint32_t, uint32_t, void *, void *, uint32_t)')
const GetDC = user.func('void *GetDC(void *)')
const ReleaseDC = user.func('int ReleaseDC(void *, void *)')
const IMAGE_FACTORY = Buffer.from('798bc1bc16ba2f4480c48a59c30c463b', 'hex')
const slot = (object: unknown, i: number) => koffi.decode(koffi.decode(object, 'void *'), i * 8, 'void *')
const PENDING = 0x8004b205 // Windows is still making it

const FileInfo = shell.func('uintptr_t SHGetFileInfoW(const char16_t *, uint32_t, void *, uint32_t, uint32_t)')
const iconNumbers = new Map<string, number>()
function iconNumber(ext: string): number {
  const known = iconNumbers.get(ext)
  if (known !== undefined) return known
  const info = Buffer.alloc(696)
  FileInfo(`x.${ext}`, 0x80, info, info.length, 0x4010) // by the ending alone: no file is touched
  const at = info.readInt32LE(8)
  iconNumbers.set(ext, at)
  return at
}
/** Whether Windows has an icon for this kind that is more than its blank page. */
const hasOwnIcon = (path: string): boolean => { const ext = /\.([^.\\]+)$/.exec(path)?.[1].toLowerCase(); return Boolean(ext) && ext !== 'ico' && (['exe', 'msi', 'lnk'].includes(ext!) || iconNumber(ext!) !== iconNumber('hw-no-such-kind')) }

/** `bmp`: a bitmap file in memory (the window's own decoder reads it, nothing is compressed on the way). `pending`: ask again. */
function thumb(path: string, px: number, icon: boolean): { bmp?: Buffer; pending?: boolean } {
  if (icon && !hasOwnIcon(path)) return {}
  const item: unknown[] = [null]
  if (CreateItem(path, null, IMAGE_FACTORY, item)) return {}
  try {
    const bitmap: unknown[] = [null]
    const code = koffi.call(slot(item[0], 3), GetImage, item[0], { cx: px, cy: px }, icon ? 4 : 8, bitmap) as number // 8: a thumbnail or nothing; 4: the icon
    if (code) return { pending: code >>> 0 === PENDING }
    try {
      const info = Buffer.alloc(32)
      GetObjectW(bitmap[0], 32, info)
      const w = info.readInt32LE(4), h = Math.abs(info.readInt32LE(8)), bytes = w * h * 4
      if (w < 1 || h < 1 || w > 2048 || h > 2048) return {}
      const HEAD = 122 // 14 for the file, 108 for a version 4 header, which carries the alpha mask
      const bmp = Buffer.alloc(HEAD + bytes)
      bmp.write('BM', 0, 'latin1'); bmp.writeUInt32LE(bmp.length, 2); bmp.writeUInt32LE(HEAD, 10)
      bmp.writeUInt32LE(108, 14); bmp.writeInt32LE(w, 18); bmp.writeInt32LE(-h, 22); bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(32, 28)
      bmp.writeUInt32LE(3, 30); bmp.writeUInt32LE(bytes, 34)
      bmp.writeUInt32LE(0xff0000, 54); bmp.writeUInt32LE(0xff00, 58); bmp.writeUInt32LE(0xff, 62); bmp.writeUInt32LE(0xff000000, 66); bmp.writeUInt32LE(0x73524742, 70)
      const ask = Buffer.alloc(40)
      ask.writeUInt32LE(40, 0); ask.writeInt32LE(w, 4); ask.writeInt32LE(-h, 8); ask.writeUInt16LE(1, 12); ask.writeUInt16LE(32, 14)
      const pixels = bmp.subarray(HEAD)
      const dc = GetDC(null)
      const got = GetDIBits(dc, bitmap[0], 0, h, pixels, ask, 0)
      ReleaseDC(null, dc)
      if (!got) return {}
      // A photo comes without alpha (all zero): it is opaque. What has alpha is premultiplied, which a bitmap file is not.
      let clear = true
      for (let i = 3; i < bytes && clear; i += 4) clear = pixels[i] === 0
      for (let i = 0; i < bytes; i += 4) {
        const a = pixels[i + 3]
        if (clear) pixels[i + 3] = 255
        else if (a && a < 255) for (let c = 0; c < 3; c += 1) pixels[i + c] = Math.min(255, Math.round((pixels[i + c] * 255) / a))
      }
      // A file can carry an empty picture of itself (Office files other programs made do): one flat colour is no picture.
      if (!icon) { const one = pixels.readUInt32LE(0); let flat = true; for (let i = 4; i < bytes && flat; i += 4) flat = pixels.readUInt32LE(i) === one; if (flat) return {} }
      return { bmp }
    } finally { DeleteObject(bitmap[0]) }
  } finally { koffi.call(slot(item[0], 2), Release, item[0]) }
}

// ---- the clipboard's list of files, both ways, as Explorer writes and reads it ----

const OpenClipboard = user.func('int OpenClipboard(void *)')
const CloseClipboard = user.func('int CloseClipboard()')
const EmptyClipboard = user.func('int EmptyClipboard()')
const SetClipboardData = user.func('uintptr_t SetClipboardData(uint32_t, uintptr_t)')
const GetClipboardData = user.func('uintptr_t GetClipboardData(uint32_t)')
const DROP_EFFECT = user.func('uint32_t RegisterClipboardFormatW(const char16_t *)')('Preferred DropEffect') as number
const GlobalAlloc = kernel.func('uintptr_t GlobalAlloc(uint32_t, size_t)')
const GlobalLock = kernel.func('void *GlobalLock(uintptr_t)')
const GlobalUnlock = kernel.func('int GlobalUnlock(uintptr_t)')
const MoveMemory = kernel.func('void RtlMoveMemory(void *, const void *, size_t)')
const DragQueryFileW = shell.func('uint32_t DragQueryFileW(uintptr_t, uint32_t, void *, uint32_t)')
const HDROP = 15

async function clipboard<T>(work: () => T): Promise<T> {
  for (let n = 0; !OpenClipboard(null); n += 1) { if (n > 20) throw new Error('Another program is using the clipboard. Try again.'); await new Promise(r => setTimeout(r, 15)) }
  try { return work() } finally { CloseClipboard() }
}
const put = (format: number, data: Buffer) => {
  const handle = GlobalAlloc(2, data.length)
  MoveMemory(GlobalLock(handle), data, data.length)
  GlobalUnlock(handle)
  if (!SetClipboardData(format, handle)) throw new Error('Windows did not take the files on the clipboard.')
}
const copyFiles = (paths: string[], cut: boolean) => clipboard(() => {
  const head = Buffer.alloc(20)
  head.writeUInt32LE(20, 0); head.writeUInt32LE(1, 16) // where the names start; they are UTF-16
  const effect = Buffer.alloc(4)
  effect.writeUInt32LE(cut ? 2 : 5)
  EmptyClipboard()
  put(HDROP, Buffer.concat([head, Buffer.from(`${paths.join('\0')}\0\0`, 'utf16le')]))
  put(DROP_EFFECT, effect)
})
const readFiles = () => clipboard(() => {
  const drop = GetClipboardData(HDROP) as number
  if (!drop) return { paths: [], cut: false }
  const paths = Array.from({ length: DragQueryFileW(drop, 0xffffffff, null, 0) as number }, (_, i) => {
    const chars = DragQueryFileW(drop, i, null, 0) as number
    const text = Buffer.alloc((chars + 1) * 2)
    DragQueryFileW(drop, i, text, chars + 1)
    return text.toString('utf16le', 0, chars * 2)
  })
  const effect = Buffer.alloc(4), held = GetClipboardData(DROP_EFFECT) as number
  if (held) { MoveMemory(effect, GlobalLock(held), 4); GlobalUnlock(held) }
  return { paths, cut: Boolean(effect.readUInt32LE() & 2) }
})

// ---- messages ----

export interface FxAsk { id: string; op: 'list' | 'search' | 'size' | 'peek' | 'mini' | 'drives' | 'thumb' | 'copy' | 'paste' | 'stop'; path?: string; query?: string; all?: boolean; px?: number; icon?: boolean; paths?: string[]; cut?: boolean }
const port = (process as unknown as { parentPort: { postMessage(value: unknown): void; on(event: 'message', listener: (e: { data: FxAsk }) => void): void } }).parentPort
const post = (value: unknown) => port.postMessage(value)

const run = (ask: FxAsk): unknown => {
  switch (ask.op) {
    case 'list': return pack(rows(ask.path!))
    case 'search': return search(ask.id, ask.path!, ask.query ?? '', ask.all === true)
    case 'size': return size(ask.id, ask.path!)
    case 'peek': return peek(ask.path!)
    case 'mini': return miniOf(ask.path!)
    case 'drives': return drives()
    case 'thumb': return thumb(ask.path!, ask.px ?? 256, ask.icon === true)
    case 'copy': return copyFiles(ask.paths ?? [], ask.cut === true)
    case 'paste': return readFiles()
  }
}
port.on('message', ({ data: ask }) => {
  if (ask.op === 'stop') { stopped.add(ask.id); return }
  void (async () => {
    try { post({ id: ask.id, result: await run(ask) }) } catch (error) { post({ id: ask.id, error: (error as Error).message }) }
    stopped.delete(ask.id)
  })()
})
