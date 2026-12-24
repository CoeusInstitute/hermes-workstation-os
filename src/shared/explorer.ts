import { extension, viewerFor, type Viewer } from './canvasFiles'

/** What the file explorer's helper process, main, the window and the tests share. Nothing here touches a disk or the DOM. */

// Windows file attributes.
export const ATTR = { hidden: 0x2, system: 0x4, dir: 0x10, link: 0x400, cloud: 0x400000 } as const

export interface FxEntry { name: string; path: string; dir: boolean; size: number; mtime: number; attr: number; ext: string }
/** A listing as it crosses two processes: columns, not twenty thousand objects. Names are joined by NUL, which no name can hold. */
export interface FxPacked { names: string; size: Float64Array; mtime: Float64Array; attr: Uint32Array }
export interface FxFound extends FxPacked { scanned: number; denied: number; skipped: number; capped: boolean; done: boolean }
/** `disk`: what it is in words ("NVMe SSD"); `model`: the maker's name for it; `fs`: how it is formatted. Empty when Windows does not say. */
export interface FxDrive { root: string; label: string; free: number; total: number; kind: 'fixed' | 'removable' | 'network' | 'other'; fs: string; disk: string; model: string }
export interface FxPlaces { home: Array<{ name: string; path: string }>; drives: FxDrive[] }
export interface FxSize { files: number; folders: number; bytes: number; denied: number; done: boolean }
export type FxConflict = 'ask' | 'replace' | 'both' | 'skip'
export interface FxResult { done: Array<{ from: string; to: string }>; conflicts: string[]; failed: Array<{ path: string; why: string }>; stopped?: boolean }
export interface FxProgress { id: string; label: string; done: number; total: number; name: string }
/** One change Hermes proposes. Paths are absolute; `to` is the full new path (a folder to make has only `to`). */
export interface FxChange { kind: 'move' | 'copy' | 'trash' | 'folder'; from?: string; to?: string }
export interface FxChecked extends FxChange { problem?: string; dir?: boolean; size?: number }

/** What a listing says when its path is a file: the window then opens the folder it lies in, with the file selected. */
export const NOT_A_FOLDER = 'This is a file, not a folder.'

/** A row of Windows' own menu. `line`: a line between groups. `off`: shown but not usable. */
export interface FxMenuItem { id: number; label: string; off?: boolean; line?: boolean; sub?: FxMenuItem[] }
/** What `extract` opens. */
export const ARCHIVES = new Set(['zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'cab', 'iso'])

export interface FxPort {
  places(): Promise<FxPlaces>
  list(path: string): Promise<FxPacked>
  /** The folder's own modified time: it moves when an entry is added, removed or renamed. */
  stamp(path: string): Promise<number>
  search(id: string, root: string, query: string, all: boolean): Promise<void>
  stopSearch(id: string): void
  onFound(listener: (id: string, found: FxFound) => void): () => void
  size(id: string, path: string): Promise<FxSize>
  transfer(id: string, kind: 'copy' | 'move', paths: string[], toDir: string, conflict: FxConflict): Promise<FxResult>
  stopTransfer(id: string): void
  onProgress(listener: (progress: FxProgress) => void): () => void
  rename(path: string, name: string): Promise<string>
  create(dir: string, kind: 'folder' | 'file', name: string): Promise<string>
  trash(paths: string[]): Promise<FxResult>
  undo(): Promise<string>
  copy(paths: string[], cut: boolean): Promise<void>
  clipboard(): Promise<{ paths: string[]; cut: boolean }>
  drag(paths: string[]): void
  open(path: string): Promise<void>
  openWith(path: string): Promise<void>
  /** Windows' own right-click menu for these, without what the explorer does itself. `runMenu` takes a row of the one read last. */
  menu(paths: string[]): Promise<{ token: string; items: FxMenuItem[] }>
  runMenu(token: string, item: number): Promise<void>
  properties(paths: string[]): Promise<void>
  /** Into a new folder beside the archive, or in `dir`. Answers the new folder. */
  extract(id: string, path: string, dir?: string): Promise<string>
  compress(id: string, paths: string[]): Promise<string>
  bytes(path: string): Promise<Uint8Array>
  /** Saves beside the source under a free name; `cropped` names it `<name>-cropped`. */
  saveImage(source: string, ext: string, bytes: Uint8Array, cropped?: boolean): Promise<string>
  check(changes: FxChange[]): Promise<FxChecked[]>
  apply(id: string, changes: FxChange[]): Promise<FxResult>
  /** The last explorer window closed: the helper process ends. */
  idle(): void
}
declare global { interface Window { fx?: FxPort } }

// ---- paths ----

export const joinPath = (dir: string, name: string): string => (dir.endsWith('\\') ? dir + name : `${dir}\\${name}`)
/** A typed or pasted path as Windows writes it: back slashes, no quotes, no slash at the end except a drive's own. */
export function tidyPath(raw: string): string {
  const text = raw.trim().replace(/^"(.*)"$/, '$1').replace(/^\/([A-Za-z])\//, '$1:/').replace(/\//g, '\\').replace(/(?!^)\\{2,}/g, '\\')
  if (/^[A-Za-z]:\\?$/.test(text)) return `${text[0].toUpperCase()}:\\`
  return text.replace(/\\+$/, '').replace(/^[a-z]:/, d => d.toUpperCase())
}
export const baseName = (path: string): string => path.replace(/\\+$/, '').split('\\').pop() || path
/** The folder above, or '' (Home) above a drive. */
export function parentOf(path: string): string {
  if (/^[A-Za-z]:\\?$/.test(path)) return ''
  const up = path.slice(0, path.lastIndexOf('\\'))
  return /^[A-Za-z]:$/.test(up) ? `${up}\\` : up
}
/** Every step from the drive to the folder, for the breadcrumb and the columns. */
export function crumbs(path: string): Array<{ name: string; path: string }> {
  const out: Array<{ name: string; path: string }> = []
  for (let p = path; p; p = parentOf(p)) out.unshift({ name: /^[A-Za-z]:\\$/.test(p) ? p.slice(0, 2) : baseName(p), path: p })
  return out
}
export const samePath = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

export function unpack(root: string, packed: FxPacked): FxEntry[] {
  if (!packed.names) return []
  return packed.names.split('\0').map((rel, i) => {
    const dir = Boolean(packed.attr[i] & ATTR.dir)
    const name = rel.slice(rel.lastIndexOf('\\') + 1)
    return { name, path: joinPath(root, rel), dir, size: packed.size[i], mtime: packed.mtime[i], attr: packed.attr[i], ext: dir ? '' : extension(name) }
  })
}

// ---- what a file is ----

const GROUPS: Record<string, readonly string[]> = {
  image: ['png', 'jpg', 'jpeg', 'jfif', 'gif', 'webp', 'bmp', 'svg', 'avif', 'ico', 'apng', 'heic', 'tif', 'tiff', 'psd', 'raw', 'cr2', 'nef', 'dng'],
  video: ['mp4', 'webm', 'm4v', 'mov', 'ogv', 'mkv', 'avi', 'wmv'],
  audio: ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'opus', 'wma'],
  doc: ['pdf', 'doc', 'docx', 'rtf', 'odt', 'md', 'markdown', 'txt', 'epub'],
  sheet: ['xls', 'xlsx', 'xlsm', 'csv', 'tsv', 'ods'],
  slides: ['ppt', 'pptx', 'ppsx', 'pps', 'pptm', 'odp', 'key'],
  code: ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rs', 'go', 'java', 'c', 'cpp', 'h', 'cs', 'rb', 'php', 'css', 'scss', 'html', 'htm', 'sql', 'sh', 'ps1', 'bat', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'xml', 'ipynb'],
  archive: ['zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'iso'],
  '3d': ['stl', '3mf', 'obj', 'step', 'stp', 'glb', 'gltf', 'blend', 'fbx', 'ply'],
  model: ['gguf', 'safetensors', 'onnx', 'pt', 'pth', 'ckpt'],
  app: ['exe', 'msi', 'lnk', 'appx', 'msix']
}
const GROUP_OF = new Map(Object.entries(GROUPS).flatMap(([group, list]) => list.map(ext => [ext, group] as const)))
const LABEL: Record<string, string> = { image: 'image', video: 'video', audio: 'audio', doc: 'document', sheet: 'spreadsheet', slides: 'slides', code: 'source', archive: 'archive', '3d': '3D model', model: 'AI model', app: 'app' }
export const typeLabel = (e: Pick<FxEntry, 'dir' | 'ext'>): string => (e.dir ? 'Folder' : e.ext ? `${e.ext.toUpperCase()} ${LABEL[GROUP_OF.get(e.ext) ?? ''] ?? 'file'}` : 'File')

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const at = Math.min(4, Math.floor(Math.log2(bytes) / 10))
  const n = bytes / 1024 ** at
  return `${n >= 100 ? Math.round(n) : n.toFixed(1)} ${['B', 'KB', 'MB', 'GB', 'TB'][at]}`
}

// ---- search ----

const UNIT: Record<string, number> = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 }
const DAY = 86_400_000
const SPAN: Record<string, number> = { h: DAY / 24, d: DAY, w: 7 * DAY, mo: 30 * DAY, y: 365 * DAY }
type Test = (e: Pick<FxEntry, 'name' | 'dir' | 'size' | 'mtime'>) => boolean

function filter(key: string, value: string, now: number): Test {
  const list = value.toLowerCase().split(',').filter(Boolean)
  if (key === 'ext') { const want = new Set(list.map(x => x.replace(/^\./, ''))); return e => !e.dir && want.has(extension(e.name)) }
  if (key === 'type') {
    const bad = list.find(x => x !== 'folder' && x !== 'file' && !GROUPS[x])
    if (bad) throw new Error(`There is no type "${bad}". Use folder, file, ${Object.keys(GROUPS).join(', ')}.`)
    return e => list.some(x => (x === 'folder' ? e.dir : x === 'file' ? !e.dir : !e.dir && GROUP_OF.get(extension(e.name)) === x))
  }
  if (key === 'size') {
    const m = /^([<>])?(\d+(?:\.\d+)?)(b|kb|mb|gb|tb)?$/i.exec(value)
    if (!m) throw new Error(`"${value}" is not a size. Try size:>10mb.`)
    const bytes = Number(m[2]) * UNIT[(m[3] ?? 'b').toLowerCase()]
    return e => !e.dir && (m[1] === '<' ? e.size < bytes : e.size >= bytes)
  }
  if (value.toLowerCase() === 'today' && key === 'modified') { const from = new Date(now).setHours(0, 0, 0, 0); return e => e.mtime >= from }
  const m = /^(\d+)(h|d|w|mo|y)$/i.exec(value)
  if (!m) throw new Error(`"${value}" is not a time span. Try ${key}:7d, ${key}:2w or ${key}:6mo.`)
  const from = now - Number(m[1]) * SPAN[m[2].toLowerCase()]
  return e => (key === 'modified' ? e.mtime >= from : e.mtime < from)
}

/** What was typed in the search field as a test, or null when it asks for nothing. Words must all be in the name; `*` and `?`
 *  match as in Windows; a minus leaves out; `ext:` `type:` `size:` `modified:` `older:` narrow. Throws in words when a filter's value makes no sense. */
export function compileQuery(query: string, now = Date.now()): Test | null {
  const tests: Test[] = []
  for (const [, minus, key, raw] of query.matchAll(/(-?)(?:(ext|type|size|modified|older):)?("[^"]*"?|\S+)/gi)) {
    const value = raw.replace(/"/g, '')
    if (!value || /^(ext|type|size|modified|older):$/i.test(value)) continue // still being typed
    let test: Test
    if (key) test = filter(key.toLowerCase(), value, now)
    else if (/[*?]/.test(value)) { const re = new RegExp(`^${value.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i'); test = e => re.test(e.name) }
    else { const word = value.toLowerCase(); test = e => e.name.toLowerCase().includes(word) }
    tests.push(minus ? e => !test(e) : test)
  }
  return tests.length ? e => tests.every(t => t(e)) : null
}

/** Folders a search does not enter unless asked: they hold most of a drive's entries and none of a person's files. */
export const SKIPPED = new Set(['node_modules', '.git', '$recycle.bin', 'system volume information', '__pycache__', '.venv', 'site-packages'])
export const MAX_FOUND = 20_000

export type FxSort = 'name' | 'mtime' | 'size' | 'type'
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare
export function sortEntries(entries: FxEntry[], by: FxSort, desc: boolean): FxEntry[] {
  const turn = desc ? -1 : 1
  const cmp = by === 'mtime' ? (a: FxEntry, b: FxEntry) => a.mtime - b.mtime : by === 'size' ? (a: FxEntry, b: FxEntry) => a.size - b.size : by === 'type' ? (a: FxEntry, b: FxEntry) => byName(a.ext, b.ext) : () => 0
  return [...entries].sort((a, b) => (a.dir !== b.dir ? (a.dir ? -1 : 1) : cmp(a, b) * turn || byName(a.name, b.name) * (by === 'name' ? turn : 1)))
}

// ---- names and sizes ----

/** A free name as Windows makes one: `plan - Copy.txt`, then `plan - Copy (2).txt`. */
export function freeName(name: string, tag: string, taken: (name: string) => boolean): string {
  const dot = name.lastIndexOf('.')
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
  for (let n = 1; ; n += 1) { const next = `${stem} ${tag}${n > 1 ? ` (${n})` : ''}${ext}`; if (!taken(next)) return next }
}

/** How wide the preview slides out: a picture, a page or a slide by its own proportions at the window's height, the rest by
 *  what reads well. `ratio` is width over height, null until the thumbnail has told. */
export function previewWidth(viewer: Viewer, ratio: number | null, height: number, room: number): number {
  const body = Math.max(200, height - 190)
  const want = viewer === 'image' || viewer === 'pdf' ? (ratio ? body * ratio + 24 : viewer === 'pdf' ? 560 : 420) // a PDF without a thumbnail may ask for its password: that box is 512 wide
    : viewer === 'slides' ? Math.max(520, body * 0.9)
    : viewer === 'sheet' ? 640 : viewer === 'docx' || viewer === 'text' || viewer === 'page' ? 560 : viewer === 'media' ? 480 : 360
  return Math.round(Math.max(340, Math.min(want, 860, Math.max(340, room))))
}
export const viewerOf = (e: Pick<FxEntry, 'name'>): Viewer => viewerFor(e.name)

/** A file's thumbnail as main serves it. The modified time is part of the address, so a changed file is drawn again. */
export const thumbUrl = (e: Pick<FxEntry, 'path' | 'mtime'>, px: 96 | 256 | 512): string =>
  `hw-file://thumb/${e.path.split('\\').map((part, i) => (i === 0 ? part : encodeURIComponent(part))).join('/')}?s=${px}&v=${Math.round(e.mtime)}`
