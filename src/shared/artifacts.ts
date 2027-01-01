/**
 * Pure artifact extraction from Hermes session transcripts — mirrors native Hermes Desktop's
 * `apps/desktop/src/app/artifacts/artifact-utils.ts` plus `::preview{file="..."}` directives so both shells index
 * the same images, files and links from the same Hermes sessions.
 */

export type ArtifactKind = 'image' | 'file' | 'link'
export type ArtifactFilter = 'all' | ArtifactKind

export interface ArtifactRecord {
  id: string
  kind: ArtifactKind
  value: string
  label: string
  sessionId: string
  sessionTitle: string
  timestamp: number
}

export interface ArtifactSessionSummary {
  id: string
  title?: string | null
  display_name?: string | null
  preview?: string | null
  started_at?: number | null
  last_active?: number | null
}

export interface ArtifactMessageRow {
  role?: string | null
  content?: unknown
  text?: string | null
  context?: string | null
  tool_name?: string | null
  name?: string | null
  timestamp?: number | null
}

const MEDIA_TAG_RE = /(?:^|[\s(>])MEDIA:([^\r\n]+?)(?=$|[\r\n])/gm
const PREVIEW_FILE_RE = /::preview\{[^}]*?\bfile=(?:"([^"]+)"|'([^']+)')[^}]*\}/g
// A link destination as native Desktop reads it: `<…>` (how a path with spaces is written; group 2) or a bare run with one
// level of parentheses (group 3), then an optional title.
const MARKDOWN_DESTINATION = String.raw`\(\s*(?:<([^<>\n]+)>|((?:[^\s()]|\([^\s()]*\))+))(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)`
const MARKDOWN_IMAGE_RE = new RegExp(String.raw`!\[([^\]]*)\]` + MARKDOWN_DESTINATION, 'g')
const MARKDOWN_LINK_RE = new RegExp(String.raw`\[([^\]]+)\]` + MARKDOWN_DESTINATION, 'g')
const URL_RE = /https?:\/\/[^\s<>"')`]+/g
const POSIX_PATH_RE = /(^|[\s("'`])((?:\/|~[\\/]|\\\\)[^\s"'`<>]+(?:\.[a-z0-9]{1,8})?)/gi
const WINDOWS_PATH_RE = /(^|[\s("'`])([A-Za-z]:[\\/][^\r\n"'`<>|?*]+?\.[a-z0-9]{1,8})(?=$|[\s"'`),;.<>])/gi
const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg|bmp|avif)(?:\?.*)?$/i
const FILE_EXT_RE =
  /\.(?:png|jpe?g|gif|webp|svg|bmp|avif|pdf|txt|json|md|csv|tsv|xlsx?|docx?|pptx?|ppsx|html?|zip|tar|gz|avi|flac|m4a|mkv|mp3|ogg|opus|wav|webm|mp4|mov|py|ts|tsx|js|jsx|css|yaml|yml|sql|log|sarif)(?:\?.*)?$/i

const ARTIFACT_PRODUCER_TOOL_RE =
  /(?:^|_)(?:creat(?:e|ion)|download|export|generat(?:e|ion)|render|save|speech|tts|write|patch)(?:_|$)/i
const STRONG_TOOL_ARTIFACT_KEY_RE =
  /^(?:artifact_(?:file|image|path|url)|files?_(?:created|modified|written)|generated_(?:file|image|path|url)|media_tag|output_(?:file|path|url)|result_(?:file|path|url)|saved_to|screenshot_path)$/i
const PRODUCER_TOOL_ARTIFACT_KEY_RE =
  /^(?:artifact(?:s|_(?:file|image|path|url))?|attachment(?:s|_(?:file|image|path|url))?|download(?:s|_(?:file|path|url))?|(?:audio|image|video)(?:_(?:file|path|url))?|file_path|local_path|media(?:_(?:file|path|url))?|path)$/i
const SHELL_OUTPUT_KEY_RE = /^(?:output|stdout|path)$/i
const SCREENSHOT_PATH_RE = /Screenshot path:\s*([^\r\n<>]+)/gi

const PIP_CACHE_DIR_RE = /\/(?:\.cache\/pip|library\/caches\/pip|appdata\/local\/pip\/cache)\//
const WHEEL_RE = /\.whl(?:\.metadata)?$/
const PACKAGE_INDEX_DIST_RE = /\/packages\/.+\.(?:tar\.gz|tar\.bz2|zip|egg)(?:\.metadata)?$/
const MAX_UNIX_SECONDS = 10_000_000_000

export const isWindowsPath = (v: string): boolean => /^[A-Za-z]:[\\/]/.test(v) || v.startsWith('\\\\')

export function isArtifactFilePath(value: string): boolean {
  return value.startsWith('file://') || value.startsWith('/') || value.startsWith('~/') || value.startsWith('~\\') || isWindowsPath(value)
}

function isPythonPackageDownload(value: string): boolean {
  let path = value.replace(/\\/g, '/').toLowerCase()
  if (/^(?:https?|file):\/\//i.test(value)) {
    try { path = decodeURIComponent(new URL(value).pathname).toLowerCase() } catch { /* fallback */ }
  }
  return PIP_CACHE_DIR_RE.test(path) || WHEEL_RE.test(path) || (/^https?:\/\//i.test(value) && PACKAGE_INDEX_DIST_RE.test(path))
}

function normalizeValue(value: string): string {
  let trimmed = value.trim()
  for (let i = 0; i < 3; i += 1) {
    const q = trimmed[0]
    if (q && q === trimmed.at(-1) && (q === '"' || q === "'" || q === '`')) {
      trimmed = trimmed.slice(1, -1).trim()
      continue
    }
    break
  }
  if (trimmed.startsWith('#media:')) {
    try { trimmed = decodeURIComponent(trimmed.slice(7)) } catch { trimmed = trimmed.slice(7) }
  }
  return trimmed.replace(/[`*]+$/g, '').replace(/[),.;]+$/, '')
}

function looksLikeArtifact(value: string, explicit = false): boolean {
  if (!value || (!explicit && isPythonPackageDownload(value))) return false
  if (/^https?:\/\//i.test(value)) {
    // D8: skip placeholder example URLs like `https://.../v1` or `https://<host>/...`.
    if (/^https?:\/\/(?:\.{2,}|<[^>]+>|example\.(?:com|org)\/\.\.\.)/i.test(value) || value.includes('...')) return false
    return true
  }
  if (/^data:image\//i.test(value)) return true
  if (!isArtifactFilePath(value)) return false
  if (explicit) return true
  return IMAGE_EXT_RE.test(value) || FILE_EXT_RE.test(value)
}

export function artifactKind(value: string): ArtifactKind {
  if (value.startsWith('data:image/') || IMAGE_EXT_RE.test(value)) return 'image'
  if (isArtifactFilePath(value)) return 'file'
  return 'link'
}

export function artifactLabel(value: string): string {
  // `new URL('C:\\x\\y.png')` reads `c:` as a scheme, so a Windows path is never parsed as an address.
  if (!isWindowsPath(value)) {
    try {
      const u = new URL(value)
      const seg = u.pathname.split('/').filter(Boolean).pop()
      return seg ? decodeURIComponent(seg) : u.host || value
    } catch { /* a plain path */ }
  }
  return value.split(/[\\/]/).filter(Boolean).pop() || value
}

function normalizeTimestamp(ts: number | null | undefined): number | null {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return null
  return ts < MAX_UNIX_SECONDS ? ts * 1000 : ts
}

function messageText(m: ArtifactMessageRow): string {
  if (typeof m.content === 'string' && m.content.trim()) return m.content
  if (typeof m.text === 'string' && m.text.trim()) return m.text
  if (typeof m.context === 'string' && m.context.trim()) return m.context
  return ''
}

function collectStrings(value: unknown, keyPath: string, emit: (val: string, keyPath: string) => void): void {
  if (typeof value === 'string') { emit(value, keyPath); return }
  if (Array.isArray(value)) { value.forEach((v, i) => collectStrings(v, `${keyPath}.${i}`, emit)); return }
  if (!value || typeof value !== 'object') return
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) collectStrings(v, keyPath ? `${keyPath}.${k}` : k, emit)
}

type PushValue = (candidate: string, explicit?: boolean) => void

function collectFromText(text: string, push: PushValue): void {
  for (const m of text.matchAll(MEDIA_TAG_RE)) push(m[1] || '', true)
  for (const m of text.matchAll(PREVIEW_FILE_RE)) push(m[1] || m[2] || '', true)
  for (const m of text.matchAll(MARKDOWN_IMAGE_RE)) push(m[2] || m[3] || '')
  for (const m of text.matchAll(MARKDOWN_LINK_RE)) {
    const start = m.index ?? 0
    if (start > 0 && text[start - 1] === '!') continue
    const val = m[2] || m[3] || ''
    if (looksLikeArtifact(normalizeValue(val))) push(val)
  }
  for (const m of text.matchAll(URL_RE)) push(m[0] || '')
  for (const m of text.matchAll(WINDOWS_PATH_RE)) push(m[2] || '')
  for (const m of text.matchAll(POSIX_PATH_RE)) push(m[2] || '')
}

function explicitToolKey(keyPath: string, producer: boolean): boolean {
  return keyPath.split('.').filter(s => s && !/^\d+$/.test(s)).some(
    s => STRONG_TOOL_ARTIFACT_KEY_RE.test(s) || (producer && PRODUCER_TOOL_ARTIFACT_KEY_RE.test(s))
  )
}

function collectFromMessage(msg: ArtifactMessageRow, push: PushValue): void {
  const text = messageText(msg)
  if (msg.role === 'assistant') {
    if (text) collectFromText(text, push)
    return
  }
  if (msg.role !== 'tool') return
  const name = (msg.tool_name || msg.name || '').trim().toLowerCase()
  const producer = ARTIFACT_PRODUCER_TOOL_RE.test(name) || name.startsWith('bfl_flux3_')
  const isTerminal = name === 'terminal'
  const payloads: unknown[] = []
  if (text.trim().startsWith('{') || text.trim().startsWith('[')) {
    try { payloads.push(JSON.parse(text)) } catch { /* not JSON */ }
  }
  if (msg.content && typeof msg.content === 'object') payloads.push(msg.content)
  if (payloads.length === 0 && text && (producer || isTerminal)) collectFromText(text, push)
  if (name === 'browser_vision' && text) {
    for (const m of text.matchAll(SCREENSHOT_PATH_RE)) push(m[1] || '')
  }
  for (const parsed of payloads) {
    collectStrings(parsed, 'tool_result', (val, keyPath) => {
      const segs = keyPath.split('.').filter(s => s && !/^\d+$/.test(s))
      const shellOut = isTerminal && segs.some(s => SHELL_OUTPUT_KEY_RE.test(s))
      if (!shellOut && !explicitToolKey(keyPath, producer)) return
      if (shellOut) { if (val) collectFromText(val, push); return }
      for (const m of val.matchAll(MEDIA_TAG_RE)) push(m[1] || '', true)
      const norm = normalizeValue(val)
      if (norm && looksLikeArtifact(norm)) push(norm)
    })
  }
}

export function collectArtifactsForSession(session: ArtifactSessionSummary, messages: ArtifactMessageRow[]): ArtifactRecord[] {
  const found = new Map<string, ArtifactRecord>()
  const sessionTitle = session.display_name?.trim() || session.title?.trim() || session.preview?.trim() || 'Untitled session'
  for (const msg of messages) {
    if (msg.role !== 'assistant' && msg.role !== 'tool') continue
    const timestamp = normalizeTimestamp(msg.timestamp) ?? normalizeTimestamp(session.last_active) ?? normalizeTimestamp(session.started_at) ?? Date.now()
    collectFromMessage(msg, (candidate, explicit = false) => {
      const value = normalizeValue(candidate)
      if (!looksLikeArtifact(value, explicit)) return
      const key = `${session.id}:${value}`
      if (found.has(key)) return
      found.set(key, { id: key, kind: artifactKind(value), value, label: artifactLabel(value), sessionId: session.id, sessionTitle, timestamp })
    })
  }
  return [...found.values()]
}
