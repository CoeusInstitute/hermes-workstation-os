/** What the canvas can show, and how a reply says "here is a file". No imports: main, the window and the tests share it. */

export type Viewer = 'image' | 'pdf' | 'page' | 'media' | 'slides' | 'sheet' | 'docx' | 'archive' | 'text' | 'other'

export const VIDEO_EXTENSIONS = ['mp4', 'webm', 'm4v', 'mov', 'ogv', 'mkv'] as const
export const AUDIO_EXTENSIONS = ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'opus'] as const

const VIDEO_SET = new Set<string>(VIDEO_EXTENSIONS)
const AUDIO_SET = new Set<string>(AUDIO_EXTENSIONS)

const KINDS: Record<Exclude<Viewer, 'text'>, readonly string[]> = {
  image: ['png', 'jpg', 'jpeg', 'jfif', 'gif', 'webp', 'bmp', 'svg', 'avif', 'ico', 'apng'],
  pdf: ['pdf'],
  page: ['html', 'htm', 'xhtml'],
  media: [...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS],
  slides: ['pptx', 'ppsx'], // a .ppsx is the same file, saved to open as a slide show
  sheet: ['xlsx', 'csv', 'tsv'],
  docx: ['docx'],
  archive: ['zip'],
  // Known not to be text and not shown here: the tab offers the app Windows opens them with instead of a screen of noise.
  other: ['doc', 'xls', 'ppt', '7z', 'rar', 'gz', 'tar', 'exe', 'msi', 'dll', 'bin', 'iso', 'db', 'sqlite', 'psd', 'avi', 'heic', 'tif', 'tiff']
}
// Text kinds a reply commonly delivers. Only the delivery pattern needs them named; any other extension still opens as text.
const TEXT = ['md', 'markdown', 'mdx', 'txt', 'json', 'jsonl', 'py', 'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'css', 'scss', 'yaml', 'yml', 'toml', 'xml', 'log', 'sql', 'ps1', 'sh', 'ipynb', 'rtf']

export const extension = (path: string): string => /\.([A-Za-z0-9-]+)[.\s]*$/.exec(path)?.[1].toLowerCase() ?? '' // `-` for appref-ms, library-ms
const extOf = (pathOrExt: string): string => (pathOrExt.includes('.') || /[\\/]/.test(pathOrExt) ? extension(pathOrExt) : pathOrExt.toLowerCase())

export const isVideoExt = (pathOrExt: string): boolean => VIDEO_SET.has(extOf(pathOrExt))
export const isAudioExt = (pathOrExt: string): boolean => AUDIO_SET.has(extOf(pathOrExt))

/** Which viewer a file gets. Anything not known to be something else is opened as text, as before. */
export function viewerFor(path: string): Viewer {
  const ext = extension(path)
  for (const [viewer, list] of Object.entries(KINDS)) if (list.includes(ext)) return viewer as Viewer
  return 'text'
}

/** Whether a file tab has an editable CodeMirror source buffer (plain text, HTML Source mode, or CSV/TSV Source mode). */
export function isEditableTextFile(path: string): boolean {
  const viewer = viewerFor(path)
  if (viewer === 'text' || viewer === 'page') return true
  if (viewer === 'sheet') {
    const ext = extension(path)
    return ext === 'csv' || ext === 'tsv'
  }
  return false
}

/** A local path as a file: address, each part escaped, so a space or a # in a name cannot cut it short. */
export const fileUrl = (path: string): string =>
  `file:///${path.replace(/\\/g, '/').replace(/^\/+/, '').split('/').map((part, i) => (i === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part))).join('/')}`

/** A local image/media path as an `hw-file://` URL served read-only by main, so previews and viewers work identically in dev and packaged builds. */
export const mediaUrl = (path: string): string =>
  `hw-file://local/${path.replace(/\\/g, '/').replace(/^\/+/, '').split('/').map((part, i) => (i === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part))).join('/')}`

/** Decodes an `hw-file://local/...` URL back to an absolute local path, or null if malformed/unsafe. */
export function decodeMediaUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'hw-file:' || parsed.hostname !== 'local') return null
    const rel = parsed.pathname.replace(/^\/+/, '').split('/').map(decodeURIComponent).join('/')
    if (!rel || /^[\\/]{2}/.test(rel) || rel.includes('\0')) return null
    return /^[A-Za-z]:\//.test(rel) ? rel : `/${rel}`
  } catch { return null }
}

/** Strict allowlist for image assets served out of an Office Open XML archive (.pptx/.ppsx/.docx/.xlsx). */
export const ARCHIVE_MEDIA_ENTRY_RE = /^(?:(?:ppt|word|xl)\/media\/[^/\\?%*:|"<>^\x00-\x1f]+\.(?:png|jpe?g|gif|webp|bmp|svg|avif)|docProps\/thumbnail\.(?:jpe?g|png))$/i

/** URL for an embedded image inside a local Office ZIP (.pptx/.docx/.xlsx), served on demand by main without base64 bloat. */
export function archiveMediaUrl(filePath: string, entry: string, version?: number): string {
  const encodedPath = filePath.replace(/\\/g, '/').replace(/^\/+/, '').split('/').map((part, i) => (i === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part))).join('/')
  const params = new URLSearchParams({ entry })
  if (version !== undefined) params.set('v', String(version))
  return `hw-file://archive/${encodedPath}?${params.toString()}`
}

/** Decodes an `hw-file://archive/...` URL back to `{ path, entry }`, rejecting traversal or non-image archive entries. */
export function decodeArchiveMediaUrl(rawUrl: string): { path: string; entry: string } | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'hw-file:' || parsed.hostname !== 'archive') return null
    const rel = parsed.pathname.replace(/^\/+/, '').split('/').map(decodeURIComponent).join('/')
    if (!rel || /^[\\/]{2}/.test(rel) || rel.includes('\0')) return null
    const entry = (parsed.searchParams.get('entry') ?? '').replace(/\\/g, '/').replace(/^\/+/, '')
    if (!entry || entry.includes('..') || !ARCHIVE_MEDIA_ENTRY_RE.test(entry)) return null
    return { path: /^[A-Za-z]:\//.test(rel) ? rel : `/${rel}`, entry }
  } catch { return null }
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', avif: 'image/avif', ico: 'image/x-icon', apng: 'image/apng',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg', mkv: 'video/x-matroska',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', aac: 'audio/aac', opus: 'audio/opus'
}

/** Explicit MIME type for local images/media served through `hw-file://` when Windows lacks a registry association. */
export const mediaMimeForExt = (pathOrExt: string): string | undefined => MIME_BY_EXT[extOf(pathOrExt)]

// Windows runs these (or executes embedded scripts/macros) when asked to "open" them. Never start them externally (D7).
const RUNNABLE = new Set([
  'exe', 'com', 'bat', 'cmd', 'msi', 'msix', 'ps1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'scr', 'lnk', 'hta',
  'cpl', 'jar', 'reg', 'py', 'pyw', 'url', 'msc', 'chm', 'docm', 'xlsm', 'pptm', 'dotm', 'xltm', 'potm',
  'pif', 'scf', 'inf', 'application', 'appref-ms', 'rdp', 'jnlp', 'xll', 'ws', 'wsc', 'sct', 'msp', 'mst', 'gadget', 'psm1', 'ps1xml', 'psc1',
  'xlam', 'ppam', 'sldm', 'ppsm', 'accde', 'mde', 'diagcab', 'theme', 'library-ms', 'search-ms', 'settingcontent-ms', 'iqy', 'slk', 'appx',
  // Text kinds that an installed Git Bash, Python or AutoHotkey runs on open (`.sh` opens with git-bash.exe on this machine).
  'sh', 'bash', 'zsh', 'ksh', 'fish', 'command', 'pyz', 'pyzw', 'pyc', 'pyo', 'ahk', 'au3', 'job', 'xbap', 'shs'
])
export const isRunnable = (path: string): boolean => RUNNABLE.has(extension(path))

const EXT = [...Object.values(KINDS).flat(), ...TEXT].join('|')
// An absolute Windows path (C:\ or C:/, or Git Bash's /c/) that ends in a known extension. Spaces are allowed inside it.
const PATH = `(?:[A-Za-z]:[\\\\/]|/[A-Za-z]/)[^\\n"'\`<>|]*?\\.(?:${EXT})`
const END = '(?=[\\s`"\'*_,;:)\\]}]|$)'
// Hermes delivers a file by writing MEDIA:<path>; an inline widget by ::preview{file="<path>"}. Both mean "show this".
const MEDIA = new RegExp(`[\`"']?MEDIA:[ \\t]*[\`"']?(${PATH})${END}[\`"']?`, 'gi')
const PREVIEW = /::preview\{file="([^"\n]+)"\}/g
const windowsPath = (path: string) => path.replace(/^\/([A-Za-z])\//, (_m, drive: string) => `${drive.toUpperCase()}:/`)

/** The files a reply delivers, in order, each once. */
export function deliveredFiles(text: string): string[] {
  const found: string[] = []
  for (const pattern of [MEDIA, PREVIEW]) for (const match of text.matchAll(pattern)) found.push(windowsPath(match[1].trim()))
  const seen = new Set<string>()
  return found.filter(path => { const key = path.replace(/\\/g, '/').toLowerCase(); return seen.has(key) ? false : (seen.add(key), true) })
}

/** The reply without its delivery lines: they are shown as file chips, not as text. */
export const withoutDeliveries = (text: string): string => text.replace(MEDIA, '').replace(PREVIEW, '').replace(/\n{3,}/g, '\n\n').trim()

const KNOWN = new RegExp(`\\.(?:${EXT})$`, 'i')
/** Whether a name ends in an extension the canvas knows: what makes a relative link a file and not an address. */
export const hasKnownExtension = (path: string): boolean => KNOWN.test(path)
const BARE = new RegExp(`^${PATH}$`, 'i')
/** Whether a piece of inline code is nothing but the path of a file the canvas could open. */
export const isFilePath = (text: string): boolean => BARE.test(text)
export const asWindowsPath = windowsPath

/** A delivered file takes the canvas at once only while the canvas shows something passive (the graph, another file).
 *  Over a page, a mailbox or a terminal it opens behind, marked as new, so nobody is pulled out of what they are doing. */
export const showsAtOnce = (activeKind: string | undefined): boolean => activeKind === 'graph' || activeKind === 'file'
