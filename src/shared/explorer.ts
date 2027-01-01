import { extension, viewerFor, type Viewer } from './canvasFiles'
import type { SlidePreview } from './fileObservation'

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
/** What a folder holds, as its tile tells it. Counts are of what lies in it directly; `show` may come from one folder further in. */
export interface FxPeek { files: number; folders: number; bytes: number; git: boolean; kinds: Array<{ kind: string; count: number }>; newest: FxEntry[]; show: FxEntry[] }

/** A file drawn small from its own contents, for the kinds Windows has no picture of. Lengths are points, colours six hex digits. */
export interface MiniRun { text: string; size: number; bold?: boolean; italic?: boolean; color?: string }
/** `pad`: top, right, bottom, left. */
export interface MiniCell { width: number; fill?: string; pad: [number, number, number, number]; middle?: boolean; blocks: MiniBlock[] }
export type MiniBlock =
  | { kind: 'text'; runs: MiniRun[]; align?: 'center' | 'right'; fill?: string; before: number; after: number; indent: number; /** Line height: points when 4 or more, else a multiple. */ line: number; list?: boolean }
  | { kind: 'picture'; entry: string; width: number; height: number; align?: 'center' | 'right' }
  | { kind: 'table'; lines: boolean; align?: 'center' | 'right'; rows: Array<{ height: number; cells: MiniCell[] }> }
export type FxMini =
  | { kind: 'page'; width: number; height: number; pad: [number, number, number, number]; fill?: string; serif?: boolean; blocks: MiniBlock[] }
  | { kind: 'slide'; width: number; height: number; slide: SlidePreview }
  | { kind: 'grid'; rows: string[][] }
  | { kind: 'code'; text: string }
  | { kind: 'names'; names: string[]; total: number }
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
  peek(path: string): Promise<FxPeek | null>
  /** Null: this file has nothing to draw, or it looks like it holds secrets. */
  mini(path: string): Promise<FxMini | null>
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

export const kindOf = (e: Pick<FxEntry, 'ext'>): string => GROUP_OF.get(e.ext) ?? 'other'
export const KIND_NAME: Record<string, [one: string, many: string]> = {
  image: ['picture', 'pictures'], video: ['video', 'videos'], audio: ['sound', 'sounds'], doc: ['document', 'documents'], sheet: ['sheet', 'sheets'], slides: ['deck', 'decks'],
  code: ['code file', 'code files'], archive: ['archive', 'archives'], '3d': ['3D model', '3D models'], model: ['AI model', 'AI models'], app: ['app', 'apps'], other: ['other file', 'other files']
}

/** A name that says the file holds passwords or keys. Such a file is never pictured: a grid of thumbnails is seen by whoever looks at the screen. */
export const holdsSecrets = (name: string): boolean =>
  /^\.env|^id_(rsa|dsa|ecdsa|ed25519)|\.(env|pem|key|pfx|p12|ppk|kdbx?)$/i.test(name) && !/\.pub$/i.test(name)
  || (kindOf({ ext: extension(name) }) !== 'image' && /passw(or)?d|passphrase|secrets?\b|credential|api[-_ ]?keys?|private[-_ ]?key|(recovery|backup|seed)[-_ ]?(phrase|codes?|keys?|words)/i.test(name))

/** A file by its own name, or by that of the folder it lies in (`Recovery codes\\google.txt`). */
export const isSecret = (path: string): boolean => path.split('\\').slice(-2).some(holdsSecrets)

// ---- what a folder's tile shows ----

const TELLS: Record<string, number> = { image: 3, video: 3, slides: 3, '3d': 2, doc: 2, sheet: 2, app: 1, note: 0.6, archive: 0.3, code: 0.25, text: 0.1, other: 0 }
/** Say nothing about a folder, and are where keys lie. */
const SETTINGS = new Set(['json', 'jsonl', 'yaml', 'yml', 'toml', 'xml', 'ini', 'cfg', 'conf', 'log'])
/** Text and Markdown look alike small, so they tell less than a laid out document; loose notes come last of all. */
const tellOf = (e: FxEntry): string => (['md', 'markdown'].includes(e.ext) ? 'note' : e.ext === 'txt' ? 'text' : SETTINGS.has(e.ext) ? 'other' : e.ext === 'obj' ? 'code' : kindOf(e)) // `.obj`: nearly always what a compiler leaves, not a model
/** Something to look at, not only to read. */
export const pictured = (e: FxEntry): boolean => TELLS[tellOf(e)] >= 2
const DULL = /^(\.|~\$|licen[cs]e|package-lock|thumbs\.db|desktop\.ini)|\.(lock|tmp|part|hwdownload)$/i
const stem = (e: FxEntry): string => e.name.slice(0, e.ext ? -e.ext.length - 1 : undefined).toLowerCase()
/** The files that stand for a folder: each kind gets places by how many there are and how much a picture of it tells, the
 *  newest of a kind first (a README before other documents). So photos with one note show photos, and a mix shows a mix. */
export function pickShown(entries: FxEntry[], places: number): FxEntry[] {
  const kinds = new Map<string, FxEntry[]>()
  for (const e of entries) {
    if (e.dir || !e.size || e.attr & (ATTR.hidden | ATTR.system | ATTR.cloud) || DULL.test(e.name) || isSecret(e.path)) continue
    const kind = tellOf(e)
    if (!TELLS[kind]) continue
    const list = kinds.get(kind)
    if (list) list.push(e); else kinds.set(kind, [e])
  }
  const first = (e: FxEntry) => (/^readme/i.test(e.name) ? 1 : 0)
  const rows = [...kinds].map(([kind, list]) => ({ weight: TELLS[kind] * Math.min(4, list.length), taken: 0, list: list.sort((a, b) => first(b) - first(a) || b.mtime - a.mtime) }))
  const out: FxEntry[] = []
  while (out.length < places) {
    // One picture saved in two forms, or in two folders, is shown once.
    for (const r of rows) while (r.taken < r.list.length && out.some(e => stem(e) === stem(r.list[r.taken]))) r.list.splice(r.taken, 1)
    const best = rows.filter(r => r.taken < r.list.length).sort((a, b) => b.weight / (b.taken + 1) - a.weight / (a.taken + 1))[0]
    if (!best) break
    out.push(best.list[best.taken++])
  }
  return out
}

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
/** `app`: not a picture of the file but the icon of the program it belongs to. */
export const thumbUrl = (e: Pick<FxEntry, 'path' | 'mtime'>, px: 96 | 256 | 512, app = false): string =>
  `hw-file://thumb/${e.path.split('\\').map((part, i) => (i === 0 ? part : encodeURIComponent(part))).join('/')}?s=${px}&v=${Math.round(e.mtime)}${app ? '&app=1' : ''}`
