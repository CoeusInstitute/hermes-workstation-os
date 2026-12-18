import { asWindowsPath, deliveredFiles, viewerFor } from './canvasFiles'
import { stripAttachedContext, stripWorkstationTag } from './canvasPilot'

export type SessionFileSource = 'uploaded' | 'generated'

export interface SessionFile {
  path: string
  name: string
  source: SessionFileSource
  timestamp?: number
  /** In-memory data URL for an optimistic image before transcript reload; never sent over the tab bridge. */
  thumb?: string
}

export interface SessionFilesSummary {
  uploaded: SessionFile[]
  generated: SessionFile[]
}

export interface StoredSessionFiles extends SessionFilesSummary {
  /** Highest persisted message row_id represented in this snapshot (0 when none loaded from state.db). */
  maxRowId: number
  /** Highest persisted message timestamp (unix seconds) represented in this snapshot (0 when none loaded). */
  maxTimestamp: number
}

export const EMPTY_STORED_FILES: StoredSessionFiles = { uploaded: [], generated: [], maxRowId: 0, maxTimestamp: 0 }
export const SESSION_FILES_VISIBLE_CAP = 5

export interface SessionFileRow {
  role: string
  text?: string
  content?: unknown
  display_kind?: string
  timestamp?: number
  row_id?: number
  cwd?: string | null
  images?: string[]
  files?: string[]
  thumbs?: Record<string, string>
}

export interface UserAttachmentItem {
  path: string
  name: string
  /** False only when a relative ref had no known session cwd to resolve against. */
  local: boolean
  thumb?: string
}

const WINDOWS_DRIVE_RE = /^[A-Za-z]:[\\/]/
const GIT_BASH_DRIVE_RE = /^\/[A-Za-z]\//
const SCHEME_RE = /^[a-z][a-z\d+.-]*:/i
const ATTACHED_CONTEXT_MARKER = /(?:^|\n)--- Attached Context ---\s*\n/
const DISK_PATH_MAP_RE = /@(file|image):(?:`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)'|([^\s`"'<>()]+))(?::\d+(?:-\d+)?)?[^\n]*?available on disk at `([^`\n]+)`/gi
const DIRECTIVE_RE = /(^|[\s([{"'])@(image|file):(?:`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)'|([^\s`"'<>]+))(?::\d+(?:-\d+)?)?/g
const STANDALONE_DIRECTIVE_RE = /^@(image|file):(?:`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)'|([^\s`"'<>]+))(?::\d+(?:-\d+)?)?\s*$/
const LINE_RANGE_SUFFIX_RE = /:\d+(?:-\d+)?$/
const VISION_NOTE_RE = /\[The user sent an image~[\s\S]*?image_url:\s*([^\r\n~]+?)\s*~\]\s*/g
const LEGACY_VISION_URL_RE = /with vision_analyze using image_url:\s*([^\r\n\]]+?)\]/g
const SCREENSHOT_PLACEHOLDER_RE = /^\[screenshot\]\s*$/i
const MARKDOWN_IMAGE_RE = /!\[[^\]]*\]\(([^)\r\n]+)\)/g
const ILLEGAL_FILENAME_CHARS_RE = /[*?"<>|;=\r\n]/
const FILE_EXT_RE = /\.[A-Za-z0-9][A-Za-z0-9-]{0,11}$/
const SYNTHETIC_USER_PREFIXES = [
  '[Continuing toward your standing goal]\nGoal:',
  '[CONTEXT COMPACTION',
  '[ASYNC DELEGATION',
  '[BACKGROUND PROCESS',
  '[PRIOR CONTEXT',
  '[SYSTEM'
]
const SYNTHETIC_ASSISTANT_PREFIXES = [
  '[PRIOR CONTEXT',
  '[CONTEXT COMPACTION',
  '[END OF PRIOR CONTEXT'
]

export const sessionFileKey = (path: string): string => path.replace(/\\/g, '/').toLowerCase()

export function sessionFileName(path: string): string {
  const clean = path.replace(/[\\/]+$/, '')
  return clean.split(/[\\/]/).pop() || path
}

/** Whether a string is an absolute local Windows path (never UNC, URL or relative). */
export const isLocalAbsolutePath = (path: string): boolean =>
  WINDOWS_DRIVE_RE.test(path) && !/^[\\/]{2}/.test(path)

function cleanRawPath(raw: string, quoted: boolean): string {
  let value = raw.trim()
  for (let i = 0; i < 2; i += 1) {
    const first = value[0]
    if (first && first === value.at(-1) && (first === '`' || first === '"' || first === "'")) {
      value = value.slice(1, -1).trim()
      continue
    }
    break
  }
  if (!quoted) value = value.replace(/[,;)\]]+$/, '').replace(/\.$/, '')
  return value.trim()
}

function joinWindowsRelative(cwd: string, rel: string): string | null {
  const base = asWindowsPath(cwd.trim()).replace(/[\\/]+$/, '')
  if (!isLocalAbsolutePath(base)) return null
  const drive = base.slice(0, 2)
  const parts = base.slice(2).split(/[\\/]/).filter(Boolean)
  for (const seg of rel.replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (parts.length > 0) parts.pop()
      continue
    }
    parts.push(seg)
  }
  return `${drive}\\${parts.join('\\')}`
}

/** Normalizes a local file reference (Windows path, Git Bash /c/... path, file:/// URI, or cwd-relative path).
 *  Rejects URLs, data URIs, UNC shares, and NUL bytes. */
export function normalizeSessionFilePath(raw: string, cwd?: string | null, quoted = false): string | null {
  const cleaned = cleanRawPath(raw, quoted)
  if (!cleaned || cleaned.includes('\0')) return null
  if (/^[\\/]{2}/.test(cleaned)) return null // reject UNC shares
  if (/^file:\/\/\//i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned)
      if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') return null
      const decoded = decodeURIComponent(parsed.pathname).replace(/^\/([A-Za-z]:[\\/])/, '$1')
      if (!decoded || decoded.includes('\0') || /^[\\/]{2}/.test(decoded) || !isLocalAbsolutePath(decoded)) return null
      return asWindowsPath(decoded)
    } catch { return null }
  }
  if (WINDOWS_DRIVE_RE.test(cleaned)) return cleaned
  if (GIT_BASH_DRIVE_RE.test(cleaned)) return asWindowsPath(cleaned)
  if (SCHEME_RE.test(cleaned)) return null // reject http(s), data, javascript, mailto, etc.
  if (cleaned.startsWith('/') || cleaned.startsWith('~')) return null
  if (cwd) return joinWindowsRelative(cwd, cleaned)
  return null
}

/** Parses `It is available on disk at \`<abs>\`` mappings emitted by Hermes in `--- Attached Context ---` before stripping. */
function parseAttachedDiskMap(rawText: string): Map<string, string> {
  const map = new Map<string, string>()
  const marker = ATTACHED_CONTEXT_MARKER.exec(rawText)
  if (!marker || marker.index === undefined) return map
  const block = rawText.slice(marker.index + marker[0].length)
  for (const m of block.matchAll(DISK_PATH_MAP_RE)) {
    const refRaw = (m[2] ?? m[3] ?? m[4] ?? m[5] ?? '').trim()
    const diskRaw = (m[6] ?? '').trim()
    const norm = normalizeSessionFilePath(diskRaw, null, true)
    if (refRaw && norm) map.set(refRaw.replace(/\\/g, '/').toLowerCase(), norm)
  }
  return map
}

function looksLikeFilePath(cleaned: string): boolean {
  if (!cleaned || cleaned.length > 512 || ILLEGAL_FILENAME_CHARS_RE.test(cleaned)) return false
  // Must have either a path separator or a real file extension so bare prose words (`and`, `or`, `(`) never match.
  const name = sessionFileName(cleaned)
  if (!name || !/[A-Za-z0-9]/.test(name)) return false
  return /[\\/]/.test(cleaned) || FILE_EXT_RE.test(name)
}

function resolveRef(raw: string, quoted: boolean, diskMap: Map<string, string>, cwd?: string | null): { path: string; local: boolean } | null {
  const cleaned = cleanRawPath(raw, quoted).replace(LINE_RANGE_SUFFIX_RE, '').trim()
  if (!cleaned || cleaned.includes('\0') || /^[\\/]{2}/.test(cleaned)) return null
  if (!looksLikeFilePath(cleaned)) return null
  const mapped = diskMap.get(cleaned.replace(/\\/g, '/').toLowerCase())
  if (mapped) return { path: mapped, local: true }
  const norm = normalizeSessionFilePath(cleaned, cwd, quoted)
  if (norm) return { path: norm, local: true }
  if (SCHEME_RE.test(cleaned) || cleaned.startsWith('/') || cleaned.startsWith('~')) return null
  return { path: cleaned, local: false }
}

/** Extracts user-uploaded images and non-image files from a user row (both optimistic metadata and stored directives),
 *  returning clean prose for the bubble plus deduplicated image and file thumbnail lists. */
export function extractUserAttachments(
  rawText: string | undefined,
  opts: { cwd?: string | null; images?: string[]; files?: string[]; thumbs?: Record<string, string> } = {}
): { cleanText: string; images: UserAttachmentItem[]; files: UserAttachmentItem[] } {
  const raw = rawText ?? ''
  const diskMap = parseAttachedDiskMap(raw)
  const stripped = stripAttachedContext(stripWorkstationTag(raw))

  const images: UserAttachmentItem[] = []
  const files: UserAttachmentItem[] = []
  const seenImages = new Set<string>()
  const seenFiles = new Set<string>()
  const thumbsByKey = new Map<string, string>()
  if (opts.thumbs) {
    for (const [k, v] of Object.entries(opts.thumbs)) {
      if (v) thumbsByKey.set(sessionFileKey(asWindowsPath(k)), v)
    }
  }

  const pushImage = (path: string, local: boolean) => {
    const key = sessionFileKey(path)
    if (seenImages.has(key)) return
    seenImages.add(key)
    const thumb = thumbsByKey.get(key)
    images.push({ path, name: sessionFileName(path), local, ...(thumb ? { thumb } : {}) })
  }
  const pushFile = (path: string, local: boolean) => {
    const key = sessionFileKey(path)
    if (seenImages.has(key) || seenFiles.has(key)) return
    seenFiles.add(key)
    files.push({ path, name: sessionFileName(path), local })
  }
  const pushAny = (kind: 'image' | 'file', path: string, local: boolean) => {
    if (kind === 'image' || viewerFor(path) === 'image') pushImage(path, local)
    else pushFile(path, local)
  }

  // Optimistic attachments carried on the live Row first so thumbs bind immediately.
  for (const p of opts.images ?? []) {
    const norm = normalizeSessionFilePath(p, opts.cwd, true)
    if (norm) pushImage(norm, true)
  }
  for (const p of opts.files ?? []) {
    const norm = normalizeSessionFilePath(p, opts.cwd, true)
    if (norm) pushAny('file', norm, true)
  }

  // Extract and remove legacy gateway vision-note wrappers (`[The user sent an image~ ... image_url: <path> ~]`).
  let liftedImageRef = false
  let body = stripped.replace(VISION_NOTE_RE, (_all, urlRaw: string) => {
    const norm = normalizeSessionFilePath(urlRaw, opts.cwd, true)
    if (norm) { pushImage(norm, true); liftedImageRef = true }
    return ''
  })
  for (const m of body.matchAll(LEGACY_VISION_URL_RE)) {
    const norm = normalizeSessionFilePath(m[1] ?? '', opts.cwd, true)
    if (norm) { pushImage(norm, true); liftedImageRef = true }
  }

  // Lift standalone `@image:` / `@file:` lines out of prose; replace inline ones with their clean filename.
  // Skip directives inside fenced code blocks so markdown examples are never misclassified as user uploads.
  const keptLines: string[] = []
  let inFence = false
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (/^```/.test(trimmed)) {
      inFence = !inFence
      keptLines.push(line)
      continue
    }
    if (inFence) {
      keptLines.push(line)
      continue
    }
    const solo = STANDALONE_DIRECTIVE_RE.exec(trimmed)
    if (solo) {
      const kind = solo[1] as 'image' | 'file'
      const quoted = Boolean(solo[2] ?? solo[3] ?? solo[4])
      const resolved = resolveRef(solo[2] ?? solo[3] ?? solo[4] ?? solo[5] ?? '', quoted, diskMap, opts.cwd)
      if (resolved) {
        pushAny(kind, resolved.path, resolved.local)
        if (kind === 'image') liftedImageRef = true
        continue
      }
    }
    const rewritten = line.replace(DIRECTIVE_RE, (full, prefix: string, kind: 'image' | 'file', q1?: string, q2?: string, q3?: string, bare?: string) => {
      const quoted = Boolean(q1 ?? q2 ?? q3)
      const resolved = resolveRef(q1 ?? q2 ?? q3 ?? bare ?? '', quoted, diskMap, opts.cwd)
      if (!resolved) return full
      pushAny(kind, resolved.path, resolved.local)
      if (kind === 'image') liftedImageRef = true
      return `${prefix}${sessionFileName(resolved.path)}`
    })
    keptLines.push(rewritten)
  }

  const finalLines = liftedImageRef ? keptLines.filter(l => !SCREENSHOT_PLACEHOLDER_RE.test(l.trim())) : keptLines
  const cleanText = finalLines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return { cleanText, images, files }
}

/** Strips fenced code blocks and inline code mentions (unless a whole line is a single backtick-wrapped MEDIA/preview delivery)
 *  so examples or documentation prose never register as files presented to the user. */
function stripNonPresentedCode(text: string): string {
  const out: string[] = []
  let inFence = false
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (/^```/.test(trimmed)) { inFence = !inFence; continue }
    if (inFence) continue
    if (/^`(?:MEDIA:|::preview\{file=)[^`]+`$/i.test(trimmed)) {
      out.push(trimmed)
    } else {
      out.push(line.replace(/`[^`\n]+`/g, ''))
    }
  }
  return out.join('\n')
}

/** Local markdown image paths inside an assistant reply (`![alt](C:\...)` or `file:///...`); remote URLs are excluded. */
function localMarkdownImages(text: string): string[] {
  if (!text.includes('![')) return []
  const out: string[] = []
  for (const m of text.matchAll(MARKDOWN_IMAGE_RE)) {
    const raw = (m[1] ?? '').trim().replace(/^<|>$/g, '')
    const norm = normalizeSessionFilePath(raw, null, true)
    if (norm && viewerFor(norm) === 'image') out.push(norm)
  }
  return out
}

function presentedGeneratedPaths(text: string): string[] {
  const visible = stripNonPresentedCode(text)
  return [...deliveredFiles(visible), ...localMarkdownImages(visible)]
}

const isUserTurnRow = (row: SessionFileRow): boolean => {
  if (row.role !== 'user') return false
  if (row.display_kind && row.display_kind !== 'skill_invocation' && row.display_kind !== 'steer') return false
  const text = (typeof row.text === 'string' ? row.text : typeof row.content === 'string' ? row.content : '').trimStart()
  return !SYNTHETIC_USER_PREFIXES.some(p => text.startsWith(p))
}

const isAssistantReplyRow = (row: SessionFileRow): boolean => {
  if (row.role !== 'assistant') return false
  if (row.display_kind && row.display_kind !== 'plugin_card') return false
  const text = (typeof row.text === 'string' ? row.text : typeof row.content === 'string' ? row.content : '').trimStart()
  return !SYNTHETIC_ASSISTANT_PREFIXES.some(p => text.startsWith(p))
}

/** Collects a session's user-uploaded and Hermes-generated files (newest first, deduplicated, strictly excluding web sources and read-only lookups). */
export function collectSessionFiles(
  rows: SessionFileRow[],
  opts: { cwd?: string | null; liveSteps?: Array<{ kind: string; text?: string }> } = {}
): SessionFilesSummary {
  const uploadedMap = new Map<string, SessionFile>()
  const generatedMap = new Map<string, SessionFile>()

  const put = (map: Map<string, SessionFile>, file: SessionFile) => {
    const key = sessionFileKey(file.path)
    const prev = map.get(key)
    // Delete + re-insert so the most recent appearance moves to the end (reversed to newest-first below).
    if (prev) map.delete(key)
    map.set(key, {
      ...file,
      timestamp: file.timestamp ?? prev?.timestamp,
      thumb: file.thumb ?? prev?.thumb
    })
  }

  for (const row of rows) {
    const text = typeof row.text === 'string' ? row.text : typeof row.content === 'string' ? row.content : ''
    const cwd = row.cwd ?? opts.cwd
    if (isUserTurnRow(row)) {
      const extracted = extractUserAttachments(text, { cwd, images: row.images, files: row.files, thumbs: row.thumbs })
      for (const item of [...extracted.images, ...extracted.files]) {
        if (!item.local) continue
        put(uploadedMap, {
          path: item.path,
          name: item.name,
          source: 'uploaded',
          ...(typeof row.timestamp === 'number' ? { timestamp: row.timestamp } : {}),
          ...(item.thumb ? { thumb: item.thumb } : {})
        })
      }
    } else if (isAssistantReplyRow(row) && text) {
      for (const rawPath of presentedGeneratedPaths(text)) {
        const path = normalizeSessionFilePath(rawPath, null, true)
        if (!path) continue
        put(generatedMap, {
          path,
          name: sessionFileName(path),
          source: 'generated',
          ...(typeof row.timestamp === 'number' ? { timestamp: row.timestamp } : {})
        })
      }
    }
  }

  for (const step of opts.liveSteps ?? []) {
    if (step.kind === 'text' && typeof step.text === 'string' && step.text) {
      for (const rawPath of presentedGeneratedPaths(step.text)) {
        const path = normalizeSessionFilePath(rawPath, null, true)
        if (!path) continue
        put(generatedMap, { path, name: sessionFileName(path), source: 'generated' })
      }
    }
  }

  return {
    uploaded: [...uploadedMap.values()].reverse(),
    generated: [...generatedMap.values()].reverse()
  }
}

/** Merges full-session persisted files (`stored`, from state.db) with in-memory live rows (`live`), newest first with no duplicates. */
export function mergeSessionFiles(stored: StoredSessionFiles, live: SessionFilesSummary): SessionFilesSummary {
  const mergeList = (newer: SessionFile[], older: SessionFile[]): SessionFile[] => {
    const out: SessionFile[] = []
    const seen = new Map<string, number>()
    for (const item of [...newer, ...older]) {
      const key = sessionFileKey(item.path)
      const existing = seen.get(key)
      if (existing !== undefined) {
        if (!out[existing].thumb && item.thumb) out[existing] = { ...out[existing], thumb: item.thumb }
        continue
      }
      seen.set(key, out.length)
      out.push(item)
    }
    return out
  }
  return {
    uploaded: mergeList(live.uploaded, stored.uploaded),
    generated: mergeList(live.generated, stored.generated)
  }
}

/** Computes the live merged session file list for a chat store, avoiding transient upload-cache duplicates once state.db covers a row. */
export function resolveSessionFiles(
  stored: StoredSessionFiles,
  rows: SessionFileRow[],
  opts: { cwd?: string | null; liveSteps?: Array<{ kind: string; text?: string }> } = {}
): SessionFilesSummary {
  const unindexed = stored.maxRowId > 0
    ? rows.filter(r => {
      if (typeof r.row_id === 'number') return r.row_id > stored.maxRowId
      // Optimistic/steered rows without a bound row_id are already represented in state.db once a later turn has persisted.
      if (stored.maxTimestamp > 0 && typeof r.timestamp === 'number') return r.timestamp > stored.maxTimestamp
      return true
    })
    : rows
  const live = collectSessionFiles(unindexed, opts)
  return mergeSessionFiles(stored, live)
}
