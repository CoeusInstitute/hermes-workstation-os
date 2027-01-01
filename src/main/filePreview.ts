import { type FileHandle, open, readFile, realpath, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { ARCHIVE_MEDIA_ENTRY_RE, extension, isAudioExt, isVideoExt, mediaMimeForExt, viewerFor } from '../shared/canvasFiles'
import type {
  ArchiveEntry,
  DocxBlock,
  FilePreviewData,
  FilePreviewKind,
  FilePreviewMode,
  SheetPreview,
  SlideElement,
  SlideParagraph,
  SlidePreview
} from '../shared/fileObservation'
import { assertSafeLocalPath, isInsideHermesHome, looksBinary } from './files'

export type { FilePreviewData, FilePreviewKind, FilePreviewMode }

const MAX_TEXT_PREVIEW_BYTES = 32 * 1024
const MAX_CSV_FULL_BYTES = 5 * 1024 * 1024
const MAX_OFFICE_ZIP_BYTES = 35 * 1024 * 1024
const MAX_SLIDES_ZIP_BYTES = 300 * 1024 * 1024 // a deck is large by its pictures, and those are read one at a time when shown
const MAX_PREVIEW_ENTRY_BYTES = 2 * 1024 * 1024
const MAX_FULL_ENTRY_BYTES = 12 * 1024 * 1024
const MAX_PREVIEW_TOTAL_BYTES = 6 * 1024 * 1024
const MAX_FULL_TOTAL_BYTES = 24 * 1024 * 1024
const MAX_ARCHIVE_MEDIA_BYTES = 40 * 1024 * 1024
const MAX_ZIP_CD_BYTES = 4 * 1024 * 1024
const EMU_PER_PT = 12_700
const DECK_PARTS = /^ppt\/(?:presentation\.xml|_rels\/|slides\/|notesSlides\/)/i

const MD_EXT = new Set(['md', 'mdx', 'markdown'])
const CSV_EXT = new Set(['csv', 'tsv'])
const OFFICE_EXT = new Set(['docx', 'pptx', 'ppsx', 'xlsx'])
export const maxZip = (ext: string): number => (viewerFor(`x.${ext}`) === 'slides' ? MAX_SLIDES_ZIP_BYTES : MAX_OFFICE_ZIP_BYTES)
const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

const openedOfficeFiles = new Set<string>()
const officeKey = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p)
export const isOfficeOpened = (realPath: string): boolean => openedOfficeFiles.has(officeKey(realPath))

export function decodeXml(raw: string): string {
  return raw.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi, (_, ent: string) => {
    if (ent.startsWith('#x') || ent.startsWith('#X')) {
      const cp = parseInt(ent.slice(2), 16)
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
    }
    if (ent.startsWith('#')) {
      const cp = parseInt(ent.slice(1), 10)
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
    }
    return XML_ENTITIES[ent.toLowerCase()] ?? ''
  })
}

export function findEocd(buf: Buffer): number {
  const minPos = Math.max(0, buf.length - 65_557)
  for (let i = buf.length - 22; i >= minPos; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50 && buf.readUInt16LE(i + 20) === buf.length - (i + 22)) return i
  }
  return -1
}

/** Minimal ZIP central-directory reader (stored + deflate via node:zlib) with per-entry and aggregate byte caps. */
function readZipBuffers(buf: Buffer, match: (name: string) => boolean, maxEntryBytes: number, maxTotalBytes = MAX_FULL_TOTAL_BYTES): Map<string, Buffer> {
  const out = new Map<string, Buffer>()
  const eocd = findEocd(buf)
  if (eocd < 0) return out
  const cdCount = buf.readUInt16LE(eocd + 10)
  let pos = buf.readUInt32LE(eocd + 16)
  if (cdCount === 0xffff || pos === 0xffffffff) return out
  let totalBytes = 0
  for (let idx = 0; idx < cdCount && pos + 46 <= buf.length; idx += 1) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break
    const method = buf.readUInt16LE(pos + 10)
    const compSize = buf.readUInt32LE(pos + 20)
    const uncompSize = buf.readUInt32LE(pos + 24)
    const nameLen = buf.readUInt16LE(pos + 28)
    const extraLen = buf.readUInt16LE(pos + 30)
    const commentLen = buf.readUInt16LE(pos + 32)
    const localOff = buf.readUInt32LE(pos + 42)
    if (pos + 46 + nameLen + extraLen + commentLen > buf.length) break
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
    pos += 46 + nameLen + extraLen + commentLen
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOff === 0xffffffff) continue
    if (!match(name) || uncompSize > maxEntryBytes || compSize > maxEntryBytes) continue
    const remaining = maxTotalBytes - totalBytes
    if (remaining <= 0) break
    const cap = Math.min(maxEntryBytes, remaining)
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) continue
    const lNameLen = buf.readUInt16LE(localOff + 26)
    const lExtraLen = buf.readUInt16LE(localOff + 28)
    const dataStart = localOff + 30 + lNameLen + lExtraLen
    if (dataStart + compSize > buf.length) continue
    const slice = buf.subarray(dataStart, dataStart + compSize)
    try {
      const raw = method === 0 ? (slice.length <= cap ? Buffer.from(slice) : null) : method === 8 ? inflateRawSync(slice, { maxOutputLength: cap }) : null
      if (raw) {
        totalBytes += raw.length
        out.set(name, raw)
      }
    } catch { /* skip corrupt or oversized entry */ }
  }
  return out
}

export function readZipEntries(buf: Buffer, match: (name: string) => boolean, maxEntryBytes: number, maxTotalBytes = MAX_FULL_TOTAL_BYTES): Map<string, string> {
  const raw = readZipBuffers(buf, match, maxEntryBytes, maxTotalBytes)
  const out = new Map<string, string>()
  for (const [k, v] of raw) out.set(k, v.toString('utf8'))
  return out
}

/** An Office file without its pictures: the parts that `want` names through the file handle, packed as a small ZIP that lists every entry, so a deck of hundreds of MB is never read whole. */
export async function readOfficeParts(real: string, size: number, want: RegExp): Promise<Buffer> {
  const none = Buffer.alloc(0)
  if (size < 22) return none
  const fh = await open(real, 'r')
  try {
    const tail = Buffer.alloc(Math.min(size, 65_557))
    await fh.read(tail, 0, tail.length, size - tail.length)
    const at = findEocd(tail)
    if (at < 0) return none
    const cdSize = tail.readUInt32LE(at + 12), cdOffset = tail.readUInt32LE(at + 16)
    if (!cdSize || cdSize > MAX_ZIP_CD_BYTES || cdOffset + cdSize > size) return none
    const cd = Buffer.alloc(cdSize), parts: Buffer[] = []
    await fh.read(cd, 0, cdSize, cdOffset)
    let length = 0
    for (let pos = 0; pos + 46 <= cd.length && cd.readUInt32LE(pos) === 0x02014b50;) {
      const comp = cd.readUInt32LE(pos + 20), nameLen = cd.readUInt16LE(pos + 28), local = cd.readUInt32LE(pos + 42), here = pos
      const name = cd.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
      pos += 46 + nameLen + cd.readUInt16LE(pos + 30) + cd.readUInt16LE(pos + 32)
      cd.writeUInt32LE(0xffffffff, here + 42) // named only, unless it is packed below
      if (!want.test(name) || comp > MAX_FULL_ENTRY_BYTES || length + comp > MAX_FULL_TOTAL_BYTES || local + 30 > size) continue
      const head = Buffer.alloc(30)
      await fh.read(head, 0, 30, local)
      const from = local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28)
      if (head.readUInt32LE(0) !== 0x04034b50 || from + comp > size) continue
      const data = Buffer.alloc(comp)
      if (comp) await fh.read(data, 0, comp, from)
      head.writeUInt32LE(0, 26) // no name and no extra field in front of the data
      cd.writeUInt32LE(length, here + 42)
      parts.push(head, data)
      length += 30 + comp
    }
    const end = Buffer.from(tail.subarray(at, at + 22))
    end.writeUInt32LE(length, 16)
    end.writeUInt16LE(0, 20)
    return Buffer.concat([...parts, cd, end])
  } finally { await fh.close() }
}

function listZipNames(buf: Buffer): string[] {
  const eocd = findEocd(buf)
  if (eocd < 0) return []
  const cdCount = buf.readUInt16LE(eocd + 10)
  let pos = buf.readUInt32LE(eocd + 16)
  if (cdCount === 0xffff || pos === 0xffffffff) return []
  const names: string[] = []
  for (let idx = 0; idx < cdCount && pos + 46 <= buf.length; idx += 1) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break
    const nameLen = buf.readUInt16LE(pos + 28)
    const extraLen = buf.readUInt16LE(pos + 30)
    const commentLen = buf.readUInt16LE(pos + 32)
    if (pos + 46 + nameLen + extraLen + commentLen > buf.length) break
    names.push(buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8'))
    pos += 46 + nameLen + extraLen + commentLen
  }
  return names
}

/** Reads ONLY the tail EOCD + central directory of a `.zip` file so even huge archives inspect in <2 ms with zero extraction. */
async function parseZipListing(fh: FileHandle, size: number, mode: FilePreviewMode): Promise<{ entries: ArchiveEntry[]; totalEntries: number; totalUncompressed: number }> {
  if (size < 22) return { entries: [], totalEntries: 0, totalUncompressed: 0 }
  const tailLen = Math.min(size, 65_557)
  const tail = Buffer.alloc(tailLen)
  await fh.read(tail, 0, tailLen, size - tailLen)
  const eocd = findEocd(tail)
  if (eocd < 0) return { entries: [], totalEntries: 0, totalUncompressed: 0 }
  const cdCount = tail.readUInt16LE(eocd + 10)
  const cdSize = tail.readUInt32LE(eocd + 12)
  const cdOffset = tail.readUInt32LE(eocd + 16)
  if (cdCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    return { entries: [], totalEntries: 0, totalUncompressed: 0 }
  }
  if (cdSize === 0 || cdSize > MAX_ZIP_CD_BYTES || cdOffset + cdSize > size) {
    return { entries: [], totalEntries: cdCount, totalUncompressed: 0 }
  }
  const cd = Buffer.alloc(cdSize)
  await fh.read(cd, 0, cdSize, cdOffset)
  const maxEntries = mode === 'full' ? 500 : 40
  const entries: ArchiveEntry[] = []
  let totalUncompressed = 0
  let pos = 0
  for (let idx = 0; idx < cdCount && pos + 46 <= cd.length; idx += 1) {
    if (cd.readUInt32LE(pos) !== 0x02014b50) break
    const compressed = cd.readUInt32LE(pos + 20)
    const uncompressed = cd.readUInt32LE(pos + 24)
    const nameLen = cd.readUInt16LE(pos + 28)
    const extraLen = cd.readUInt16LE(pos + 30)
    const commentLen = cd.readUInt16LE(pos + 32)
    if (pos + 46 + nameLen + extraLen + commentLen > cd.length) break
    const name = cd.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
    pos += 46 + nameLen + extraLen + commentLen
    totalUncompressed += uncompressed
    if (entries.length < maxEntries) {
      entries.push({ name, size: uncompressed, compressed, dir: name.endsWith('/') })
    }
  }
  return { entries, totalEntries: cdCount, totalUncompressed }
}

export function resolveRelTarget(baseDir: string, target: string): string | null {
  const clean = target.replace(/\\/g, '/').trim()
  if (!clean || /^[a-z]+:/i.test(clean)) return null
  const joined = clean.startsWith('/') ? clean.slice(1) : `${baseDir}${clean}`
  const parts: string[] = []
  for (const rawSeg of joined.split('/')) {
    let seg = rawSeg
    try { seg = decodeURIComponent(rawSeg) } catch { /* keep literal % */ }
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (parts.length === 0) return null
      parts.pop()
    } else parts.push(seg)
  }
  return parts.join('/')
}

export interface XmlBlockSpan {
  kind: 'p' | 'tbl'
  start: number
  end: number
  openTag: string
  inner: string
  selfClosing: boolean
}

/** Depth-tracking scanner for direct-child `<w:p>` and `<w:tbl>` blocks plus trailing direct-child `<w:sectPr>` inside `<w:body>`. */
export function scanWordBodyBlocks(bodyXml: string): { blocks: XmlBlockSpan[]; sectPrStart: number } {
  const blocks: XmlBlockSpan[] = []
  let sectPrStart = -1
  const stack: Array<{ kind: 'p' | 'tbl' | 'sectPr'; start: number; openEnd: number }> = []
  const re = /<(\/?)w:(p|tbl|sectPr)(?=[\s/>])([^>]*?)(\/?)>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(bodyXml)) !== null) {
    const closing = m[1] === '/'
    const kind = m[2] as 'p' | 'tbl' | 'sectPr'
    const selfClosing = m[4] === '/'
    if (closing) {
      if (stack.length && stack[stack.length - 1].kind === kind) {
        const top = stack.pop()!
        if (stack.length === 0) {
          if (top.kind === 'sectPr') sectPrStart = top.start
          else blocks.push({ kind: top.kind, start: top.start, end: m.index + m[0].length, openTag: bodyXml.slice(top.start, top.openEnd), inner: bodyXml.slice(top.openEnd, m.index), selfClosing: false })
        }
      }
    } else if (selfClosing) {
      if (stack.length === 0) {
        if (kind === 'sectPr') sectPrStart = m.index
        else blocks.push({ kind, start: m.index, end: m.index + m[0].length, openTag: m[0], inner: '', selfClosing: true })
      }
    } else {
      stack.push({ kind, start: m.index, openEnd: m.index + m[0].length })
    }
  }
  return { blocks, sectPrStart }
}

/** Depth-tracking scanner for direct-child elements of one XML tag (e.g. `w:tr`, `w:tc`, `w:p`), handling nested elements and self-closing tags. */
export function scanXmlChildren(xml: string, tag: string): Array<{ start: number; end: number; openTag: string; inner: string; selfClosing: boolean }> {
  const out: Array<{ start: number; end: number; openTag: string; inner: string; selfClosing: boolean }> = []
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`<(\\/?)${escaped}(?=[\\s/>])([^>]*?)(\\/?)>`, 'g')
  const stack: Array<{ start: number; openEnd: number }> = []
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    const closing = m[1] === '/'
    const selfClosing = m[3] === '/'
    if (closing) {
      const top = stack.pop()
      if (top && stack.length === 0) {
        out.push({ start: top.start, end: m.index + m[0].length, openTag: xml.slice(top.start, top.openEnd), inner: xml.slice(top.openEnd, m.index), selfClosing: false })
      }
    } else if (selfClosing) {
      if (stack.length === 0) out.push({ start: m.index, end: m.index + m[0].length, openTag: m[0], inner: '', selfClosing: true })
    } else {
      stack.push({ start: m.index, openEnd: m.index + m[0].length })
    }
  }
  return out
}

export function parseRels(xml: string | undefined, baseDir: string): Map<string, { target: string; type: string }> {
  const map = new Map<string, { target: string; type: string }>()
  if (!xml) return map
  for (const m of xml.matchAll(/<Relationship\b([^>]*)\/?>/gi)) {
    const attrs = m[1]
    if (/TargetMode="External"/i.test(attrs)) continue
    const id = /\bId="([^"]+)"/i.exec(attrs)?.[1]
    const target = /\bTarget="([^"]+)"/i.exec(attrs)?.[1]
    const type = /\bType="([^"]+)"/i.exec(attrs)?.[1] ?? ''
    if (!id || !target) continue
    const resolved = resolveRelTarget(baseDir, decodeXml(target))
    if (resolved) map.set(id, { target: resolved, type })
  }
  return map
}

function parseDocxParagraph(inner: string, rels: Map<string, { target: string; type: string }>): DocxBlock[] {
  const out: DocxBlock[] = []
  // Capture inline embedded images (<a:blip r:embed="..."/> or legacy <v:imagedata r:id="..."/>) in document order.
  for (const imgMatch of inner.matchAll(/(?:<a:blip\b[^>]*r:embed="([^"]+)"|<v:imagedata\b[^>]*r:id="([^"]+)")/gi)) {
    const rel = rels.get(imgMatch[1] ?? imgMatch[2] ?? '')
    if (rel && ARCHIVE_MEDIA_ENTRY_RE.test(rel.target)) out.push({ level: 0, text: '', image: rel.target })
  }
  const style = /<w:pStyle\b[^>]*w:val="([^"]+)"/i.exec(inner)?.[1] ?? ''
  const h = /Heading(\d)|Title/i.exec(style)
  const level = h ? (h[1] ? Math.min(4, Number(h[1])) : 1) : 0
  const list = /<w:numPr\b/.test(inner)
  const parts: string[] = []
  for (const t of inner.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:(tab|br)\b/g)) {
    if (t[2] === 'tab') parts.push('  ')
    else if (t[2] === 'br') parts.push('\n')
    else if (t[1]) parts.push(decodeXml(t[1]))
  }
  const text = parts.join('').replace(/[ \t]+\n/g, '\n').trim()
  if (text) out.push({ level, text, ...(list && level === 0 ? { list: true } : {}) })
  return out
}

function parseDocxTable(tableXml: string, maxRows: number, keepEmptyRows = false): string[][] {
  const rows: string[][] = []
  for (const tr of scanXmlChildren(tableXml, 'w:tr')) {
    if (rows.length >= maxRows) break
    const cells: string[] = []
    for (const tc of scanXmlChildren(tr.inner, 'w:tc')) {
      const paras: string[] = []
      for (const p of scanXmlChildren(tc.inner, 'w:p')) {
        if (p.selfClosing) continue
        const text = [...p.inner.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map(t => decodeXml(t[1])).join('').trim()
        if (text) paras.push(text)
      }
      cells.push(paras.join(' '))
    }
    if (keepEmptyRows || cells.some(Boolean)) rows.push(cells)
  }
  return rows
}

function parseDocx(buf: Buffer, mode: FilePreviewMode): { blocks: DocxBlock[]; truncated: boolean } {
  const maxEntry = mode === 'full' ? MAX_FULL_ENTRY_BYTES : MAX_PREVIEW_ENTRY_BYTES
  const maxTotal = mode === 'full' ? MAX_FULL_TOTAL_BYTES : MAX_PREVIEW_TOTAL_BYTES
  const entries = readZipEntries(buf, n => n === 'word/document.xml' || n === 'word/_rels/document.xml.rels', maxEntry, maxTotal)
  const xml = entries.get('word/document.xml')
  if (!xml) return { blocks: [], truncated: false }
  const rels = parseRels(entries.get('word/_rels/document.xml.rels'), 'word/')
  const body = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/i.exec(xml)?.[1] ?? xml
  const maxBlocks = mode === 'full' ? 1500 : 80
  const maxTblRows = mode === 'full' ? 120 : 12
  const blocks: DocxBlock[] = []
  let truncated = false

  // Depth-tracking walk of top-level <w:p> and <w:tbl> blocks: handles self-closing <w:p/> and nested <w:tbl> cleanly.
  const scanned = scanWordBodyBlocks(body).blocks
  for (let idx = 0; idx < scanned.length; idx += 1) {
    if (blocks.length >= maxBlocks) { truncated = true; break }
    const span = scanned[idx]
    if (span.selfClosing) continue
    const withIdx = mode === 'full' ? { bodyIndex: idx } : {}
    if (span.kind === 'tbl') {
      const table = parseDocxTable(span.inner, maxTblRows, mode === 'full')
      if (table.length && table.some(r => r.some(Boolean))) blocks.push({ level: 0, text: '', table, ...withIdx })
    } else {
      const paraBlocks = parseDocxParagraph(span.inner, rels)
      const hasText = paraBlocks.some(b => !b.image)
      for (const b of paraBlocks) {
        if (blocks.length >= maxBlocks) { truncated = true; break }
        // Avoid two blocks sharing one bodyIndex when a single <w:p> carries both an embedded image and caption text.
        const attachIdx = b.image && hasText ? {} : withIdx
        blocks.push({ ...b, ...attachIdx })
      }
    }
  }
  return { blocks, truncated }
}

const srgbOf = (chunk: string): string | undefined => /<a:srgbClr\b[^>]*val="([0-9A-Fa-f]{6})"/i.exec(chunk)?.[1]?.toUpperCase()

function parseXfrm(xml: string): { x: number; y: number; w: number; h: number } | null {
  const xfrm = /<a:xfrm\b[^>]*>([\s\S]*?)<\/a:xfrm>/i.exec(xml)?.[1]
  if (!xfrm) return null
  const off = /<a:off\b([^>]*)\/?>/i.exec(xfrm)?.[1]
  const ext = /<a:ext\b([^>]*)\/?>/i.exec(xfrm)?.[1]
  if (!off || !ext) return null
  const x = Number(/\bx="(-?\d+)"/.exec(off)?.[1])
  const y = Number(/\by="(-?\d+)"/.exec(off)?.[1])
  const cx = Number(/\bcx="(\d+)"/.exec(ext)?.[1])
  const cy = Number(/\bcy="(\d+)"/.exec(ext)?.[1])
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(cx) || !Number.isFinite(cy) || cx <= 0 || cy <= 0) return null
  return {
    x: Math.round((x / EMU_PER_PT) * 10) / 10,
    y: Math.round((y / EMU_PER_PT) * 10) / 10,
    w: Math.round((cx / EMU_PER_PT) * 10) / 10,
    h: Math.round((cy / EMU_PER_PT) * 10) / 10
  }
}

function parseSlideParagraphs(txBody: string): SlideParagraph[] {
  const out: SlideParagraph[] = []
  for (const p of txBody.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
    const inner = p[1]
    const text = [...inner.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>|<a:br\b/g)]
      .map(t => (t[0].startsWith('<a:br') ? '\n' : decodeXml(t[1] ?? '')))
      .join('')
      .trim()
    if (!text) continue
    const pPr = /<a:pPr\b([^>]*)>/i.exec(inner)?.[1] ?? ''
    const algnRaw = /\balgn="([^"]+)"/i.exec(pPr)?.[1]
    const align = algnRaw === 'ctr' || algnRaw === 'r' || algnRaw === 'l' ? algnRaw : undefined
    const lvlNum = Number(/\blvl="(\d+)"/i.exec(pPr)?.[1])
    const level = Number.isFinite(lvlNum) ? lvlNum : undefined
    const firstRun = /<a:rPr\b([^>]*)(?:\/>|>([\s\S]*?)<\/a:rPr>)/i.exec(inner)
    const rAttrs = firstRun?.[1] ?? ''
    const rBody = firstRun?.[2] ?? ''
    const szRaw = Number(/\bsz="(\d+)"/i.exec(rAttrs)?.[1])
    const sizePt = Number.isFinite(szRaw) && szRaw > 0 ? Math.round((szRaw / 100) * 10) / 10 : undefined
    const bold = /\bb="1"/i.test(rAttrs) ? true : undefined
    const italic = /\bi="1"/i.test(rAttrs) ? true : undefined
    const fillMatch = /<a:solidFill\b[^>]*>([\s\S]*?)<\/a:solidFill>/i.exec(rBody)
    const color = fillMatch ? srgbOf(fillMatch[1]) : undefined
    out.push({
      text,
      ...(sizePt ? { sizePt } : {}),
      ...(bold ? { bold } : {}),
      ...(italic ? { italic } : {}),
      ...(color ? { color } : {}),
      ...(align ? { align } : {}),
      ...(level ? { level } : {})
    })
  }
  return out
}

function parseDrawingTable(tblXml: string, maxRows = 60): string[][] {
  const rows: string[][] = []
  for (const tr of tblXml.matchAll(/<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/g)) {
    if (rows.length >= maxRows) break
    const cells: string[] = []
    for (const tc of tr[1].matchAll(/<a:tc\b[^>]*>([\s\S]*?)<\/a:tc>/g)) {
      const text = [...tc[1].matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map(t => decodeXml(t[1])).join(' ').replace(/\s+/g, ' ').trim()
      cells.push(text)
    }
    if (cells.some(Boolean)) rows.push(cells)
  }
  return rows
}

function parseNotesXml(xml: string | undefined): string | undefined {
  if (!xml) return undefined
  const lines: string[] = []
  for (const sp of xml.matchAll(/<p:sp\b[^>]*>([\s\S]*?)<\/p:sp>/g)) {
    if (/<p:ph\b[^>]*type="(?:sldNum|sldImg|hdr|ftr|dt)"/i.test(sp[1])) continue
    for (const p of sp[1].matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
      const text = [...p[1].matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map(t => decodeXml(t[1])).join('').trim()
      if (text) lines.push(text)
    }
  }
  const joined = lines.join('\n').trim()
  return joined || undefined
}

function parsePptx(buf: Buffer, mode: FilePreviewMode): {
  slides: SlidePreview[]
  totalSlides: number
  slideWidth: number
  slideHeight: number
  thumbnail?: string
} {
  const maxEntry = mode === 'full' ? MAX_FULL_ENTRY_BYTES : MAX_PREVIEW_ENTRY_BYTES
  const maxTotal = mode === 'full' ? MAX_FULL_TOTAL_BYTES : MAX_PREVIEW_TOTAL_BYTES
  const allNames = listZipNames(buf)
  const nameSet = new Set(allNames)
  const thumbnail = allNames.find(n => /^docProps\/thumbnail\.(?:jpe?g|png)$/i.test(n))

  // Resolve presentation order first so preview/full mode only inflates the slides actually displayed.
  const meta = readZipEntries(buf, n => n === 'ppt/presentation.xml' || n === 'ppt/_rels/presentation.xml.rels', maxEntry, maxTotal)
  const presXml = meta.get('ppt/presentation.xml') ?? ''
  const sldSz = /<p:sldSz\b([^>]*)\/?>/i.exec(presXml)?.[1] ?? ''
  const cx = Number(/\bcx="(\d+)"/.exec(sldSz)?.[1])
  const cy = Number(/\bcy="(\d+)"/.exec(sldSz)?.[1])
  const slideWidth = Number.isFinite(cx) && cx > 0 ? Math.round(cx / EMU_PER_PT) : 960
  const slideHeight = Number.isFinite(cy) && cy > 0 ? Math.round(cy / EMU_PER_PT) : 540

  // Resolve real presentation order via presentation.xml -> presentation.xml.rels, falling back to numeric slideN.xml order.
  const presRels = parseRels(meta.get('ppt/_rels/presentation.xml.rels'), 'ppt/')
  const orderedPaths: string[] = []
  const seenPaths = new Set<string>()
  for (const m of presXml.matchAll(/<p:sldId\b[^>]*r:id="([^"]+)"/gi)) {
    const target = presRels.get(m[1])?.target
    if (target && nameSet.has(target) && !seenPaths.has(target)) {
      seenPaths.add(target)
      orderedPaths.push(target)
    }
  }
  const fallback = allNames
    .filter(n => /^ppt\/slides\/slide\d+\.xml$/i.test(n) && !seenPaths.has(n))
    .sort((a, b) => Number(/slide(\d+)\.xml/i.exec(a)?.[1] ?? 0) - Number(/slide(\d+)\.xml/i.exec(b)?.[1] ?? 0))
  const allSlidePaths = [...orderedPaths, ...fallback]
  const totalSlides = allSlidePaths.length
  const maxSlides = mode === 'full' ? 100 : 12
  const maxElementsPerSlide = mode === 'full' ? 140 : 60
  const chosenPaths = allSlidePaths.slice(0, maxSlides)
  const wantedEntries = new Set<string>()
  for (const sp of chosenPaths) {
    wantedEntries.add(sp)
    wantedEntries.add(sp.replace(/^ppt\/slides\/([^/]+)$/i, 'ppt/slides/_rels/$1.rels'))
  }
  const entries = readZipEntries(buf, n => wantedEntries.has(n), maxEntry, maxTotal)
  const neededNotes = new Set<string>()
  for (const sp of chosenPaths) {
    const relPath = sp.replace(/^ppt\/slides\/([^/]+)$/i, 'ppt/slides/_rels/$1.rels')
    for (const rel of parseRels(entries.get(relPath), 'ppt/slides/').values()) {
      if ((/notesSlide/i.test(rel.type) || /^ppt\/notesSlides\//i.test(rel.target)) && nameSet.has(rel.target)) neededNotes.add(rel.target)
    }
  }
  const noteEntries = neededNotes.size ? readZipEntries(buf, n => neededNotes.has(n), maxEntry, maxTotal) : new Map<string, string>()

  const slides: SlidePreview[] = chosenPaths.map((slidePath, idx) => {
    const xml = entries.get(slidePath) ?? ''
    const fileNum = Number(/slide(\d+)\.xml/i.exec(slidePath)?.[1] ?? idx + 1)
    const index = orderedPaths.length > 0 ? idx + 1 : fileNum
    const relPath = slidePath.replace(/^ppt\/slides\/([^/]+)$/i, 'ppt/slides/_rels/$1.rels')
    const slideRels = parseRels(entries.get(relPath), 'ppt/slides/')

    const bgBlock = /<p:bg\b[^>]*>([\s\S]*?)<\/p:bg>/i.exec(xml)?.[1] ?? ''
    const bgFill = /<a:solidFill\b[^>]*>([\s\S]*?)<\/a:solidFill>/i.exec(bgBlock)?.[1] ?? ''
    const bg = bgFill ? srgbOf(bgFill) : undefined

    let notesPath: string | undefined
    for (const rel of slideRels.values()) {
      if (/notesSlide/i.test(rel.type) || /^ppt\/notesSlides\//i.test(rel.target)) { notesPath = rel.target; break }
    }
    const notes = parseNotesXml(notesPath ? noteEntries.get(notesPath) : undefined)

    const elements: SlideElement[] = []
    const tables: string[][][] = []
    const images: string[] = []
    const seenImgs = new Set<string>()
    const structuredLines: string[] = []
    let explicitTitle = ''

    const spTree = /<p:spTree\b[^>]*>([\s\S]*?)<\/p:spTree>/i.exec(xml)?.[1] ?? ''
    if (spTree) {
      const nodeRe = /<p:(sp|pic|graphicFrame)\b[^>]*>([\s\S]*?)<\/p:\1>/g
      let m: RegExpExecArray | null
      while ((m = nodeRe.exec(spTree)) !== null) {
        const tag = m[1], body = m[2]
        if (tag === 'pic') {
          const rId = /<a:blip\b[^>]*r:embed="([^"]+)"/i.exec(body)?.[1]
          const imgEntry = rId ? slideRels.get(rId)?.target : undefined
          if (imgEntry && ARCHIVE_MEDIA_ENTRY_RE.test(imgEntry)) {
            if (!seenImgs.has(imgEntry)) { seenImgs.add(imgEntry); images.push(imgEntry) }
            const box = parseXfrm(body)
            if (box && elements.length < maxElementsPerSlide) {
              elements.push({ kind: 'image', ...box, image: imgEntry })
            }
          }
          continue
        }
        if (tag === 'graphicFrame') {
          const tblXml = /<a:tbl\b[^>]*>([\s\S]*?)<\/a:tbl>/i.exec(body)?.[1]
          if (tblXml) {
            const rows = parseDrawingTable(tblXml, mode === 'full' ? 60 : 12)
            if (rows.length) {
              tables.push(rows)
              const box = parseXfrm(body)
              if (box && elements.length < maxElementsPerSlide) elements.push({ kind: 'table', ...box, rows })
            }
          }
          continue
        }
        // Shape (<p:sp>)
        const spPr = /<p:spPr\b[^>]*>([\s\S]*?)<\/p:spPr>/i.exec(body)?.[1] ?? ''
        const spPrNoLn = spPr.replace(/<a:ln\b[^>]*>[\s\S]*?<\/a:ln>/gi, '')
        const fillXml = /<a:noFill\b/i.test(spPrNoLn) ? '' : (/<a:solidFill\b[^>]*>([\s\S]*?)<\/a:solidFill>/i.exec(spPrNoLn)?.[1] ?? '')
        const fill = fillXml ? srgbOf(fillXml) : undefined
        const lnXml = /<a:ln\b[^>]*>([\s\S]*?)<\/a:ln>/i.exec(spPr)?.[1] ?? ''
        const stroke = /<a:noFill\b/i.test(lnXml) ? undefined : srgbOf(lnXml)
        const prst = /<a:prstGeom\b[^>]*prst="([^"]+)"/i.exec(spPr)?.[1] ?? ''
        const radius = /roundRect/i.test(prst) ? 'round' : /ellipse/i.test(prst) ? 'ellipse' : undefined
        const txBody = /<p:txBody\b[^>]*>([\s\S]*?)<\/p:txBody>/i.exec(body)?.[1] ?? ''
        const paragraphs = txBody ? parseSlideParagraphs(txBody) : []
        const isTitlePh = /<p:ph\b[^>]*type="(?:title|ctrTitle)"/i.test(body)
        if (isTitlePh && !explicitTitle && paragraphs.length) explicitTitle = paragraphs.map(p => p.text).join(' ').trim()
        for (const para of paragraphs) structuredLines.push(para.text)

        const box = parseXfrm(spPr)
        if (box && elements.length < maxElementsPerSlide && (fill || stroke || paragraphs.length > 0)) {
          elements.push({
            kind: 'shape',
            ...box,
            ...(fill ? { fill } : {}),
            ...(stroke ? { stroke } : {}),
            ...(radius ? { radius } : {}),
            ...(paragraphs.length ? { paragraphs } : {})
          })
        }
      }
    }

    // Minimal slide XML without <p:spTree> (e.g. lightweight synthetic fixtures): read <a:p> directly.
    if (structuredLines.length === 0) {
      const noTables = xml.replace(/<a:tbl\b[^>]*>[\s\S]*?<\/a:tbl>/gi, '')
      for (const p of noTables.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
        const text = [...p[1].matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map(t => decodeXml(t[1])).join('').trim()
        if (text) structuredLines.push(text)
      }
    }

    const title = explicitTitle || structuredLines[0] || `Slide ${index}`
    const rest = explicitTitle
      ? structuredLines.filter((l, i) => !(i === 0 && l === explicitTitle))
      : structuredLines.slice(1)
    const maxLines = mode === 'full' ? 80 : 14
    return {
      index,
      title,
      lines: rest.slice(0, maxLines),
      ...(bg ? { bg } : {}),
      ...(notes ? { notes } : {}),
      ...(tables.length ? { tables } : {}),
      ...(images.length ? { images } : {}),
      ...(elements.length ? { elements } : {})
    }
  })

  return { slides, totalSlides, slideWidth, slideHeight, ...(thumbnail ? { thumbnail } : {}) }
}

function colIndex(ref: string): number {
  const letters = /^[A-Z]+/i.exec(ref)?.[0]?.toUpperCase() ?? ''
  let n = 0
  for (let i = 0; i < letters.length; i += 1) n = n * 26 + (letters.charCodeAt(i) - 64)
  return Math.max(0, n - 1)
}

function parseWorksheetXml(sheetXml: string, shared: string[], maxRows: number, maxCols: number, preserveSparse = false): { rows: string[][]; totalRows: number; totalCols: number; truncated: boolean } {
  const rows: string[][] = []
  let totalRows = 0
  let totalCols = 0
  let truncated = false
  let sequentialRow = 0
  for (const r of sheetXml.matchAll(/<row\b([^>]*)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rowAttrs = r[1]
    const rowBody = r[2] ?? ''
    const rAttrNum = Number(/\br="(\d+)"/.exec(rowAttrs)?.[1])
    const rowIdx = Number.isInteger(rAttrNum) && rAttrNum >= 1 ? rAttrNum - 1 : sequentialRow
    sequentialRow = rowIdx + 1
    totalRows = preserveSparse ? Math.max(totalRows, rowIdx + 1) : totalRows + 1
    if (preserveSparse ? rowIdx >= maxRows : rows.length >= maxRows) { truncated = true; continue }
    const cells: string[] = []
    let autoCol = 0
    for (const c of rowBody.matchAll(/<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1], body = c[2] ?? ''
      const refAttr = /\br="([^"]+)"/.exec(attrs)?.[1]
      const col = refAttr ? colIndex(refAttr) : autoCol
      autoCol = col + 1
      if (col + 1 > totalCols) totalCols = col + 1
      if (col >= maxCols) { truncated = true; continue }
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? ''
      let val = ''
      if (type === 'inlineStr') {
        val = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(t => decodeXml(t[1])).join('')
      } else {
        const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? ''
        if (type === 's') val = shared[Number(raw)] ?? ''
        else if (type === 'b') val = raw === '1' ? 'TRUE' : raw === '0' ? 'FALSE' : raw
        else val = decodeXml(raw)
      }
      while (cells.length <= col) cells.push('')
      cells[col] = val
    }
    if (preserveSparse) {
      if (cells.some(Boolean)) {
        while (rows.length < rowIdx) rows.push([])
        rows[rowIdx] = cells
      }
    } else if (cells.some(Boolean)) {
      rows.push(cells)
    }
  }
  while (rows.length > 0 && !rows[rows.length - 1].some(Boolean)) rows.pop()
  return { rows, totalRows: Math.max(totalRows, rows.length), totalCols: Math.min(totalCols, maxCols) || (rows[0]?.length ?? 0), truncated }
}

function parseXlsx(buf: Buffer, mode: FilePreviewMode): {
  sheetName?: string
  sheetNames: string[]
  sheets: SheetPreview[]
  rows: string[][]
  totalRows: number
  totalCols: number
  truncated: boolean
} {
  const maxEntry = mode === 'full' ? MAX_FULL_ENTRY_BYTES : MAX_PREVIEW_ENTRY_BYTES
  const maxTotal = mode === 'full' ? MAX_FULL_TOTAL_BYTES : MAX_PREVIEW_TOTAL_BYTES
  const allNames = listZipNames(buf)
  const nameSet = new Set(allNames)
  const meta = readZipEntries(
    buf,
    n => n === 'xl/sharedStrings.xml' || n === 'xl/workbook.xml' || n === 'xl/_rels/workbook.xml.rels',
    maxEntry,
    maxTotal
  )
  const wbXml = meta.get('xl/workbook.xml') ?? ''
  const wbRels = parseRels(meta.get('xl/_rels/workbook.xml.rels'), 'xl/')
  const shared: string[] = []
  const ssXml = meta.get('xl/sharedStrings.xml') ?? ''
  for (const si of ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    shared.push([...si[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(t => decodeXml(t[1])).join(''))
  }

  // Map every workbook <sheet> to its worksheet XML (using r:id when available, else positional sheetN.xml fallback).
  const descriptors: Array<{ name: string; path: string }> = []
  const seenPaths = new Set<string>()
  let sheetIdx = 0
  for (const m of wbXml.matchAll(/<sheet\b([^>]*)\/?>/gi)) {
    sheetIdx += 1
    const attrs = m[1]
    const rawName = /\bname="([^"]+)"/i.exec(attrs)?.[1]
    const name = rawName ? decodeXml(rawName) : `Sheet${sheetIdx}`
    const rId = /\br:id="([^"]+)"/i.exec(attrs)?.[1]
    const relTarget = rId ? wbRels.get(rId)?.target : undefined
    const fallbackPath = `xl/worksheets/sheet${sheetIdx}.xml`
    const path = relTarget && nameSet.has(relTarget) ? relTarget : nameSet.has(fallbackPath) ? fallbackPath : ''
    if (path) { seenPaths.add(path); descriptors.push({ name, path }) }
  }
  if (descriptors.length === 0) {
    const sorted = allNames
      .filter(n => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n) && !seenPaths.has(n))
      .sort((a, b) => Number(/sheet(\d+)\.xml/i.exec(a)?.[1] ?? 0) - Number(/sheet(\d+)\.xml/i.exec(b)?.[1] ?? 0))
    for (const [i, path] of sorted.entries()) descriptors.push({ name: `Sheet${i + 1}`, path })
  }

  const sheetNames = descriptors.map(d => d.name)
  const maxSheets = mode === 'full' ? 30 : 1
  const maxRows = mode === 'full' ? 2000 : 45
  const maxCols = mode === 'full' ? 50 : 12
  const chosen = descriptors.slice(0, maxSheets)
  const wantedSheets = new Set(chosen.map(d => d.path))
  const sheetEntries = readZipEntries(buf, n => wantedSheets.has(n), maxEntry, maxTotal)

  const sheets: SheetPreview[] = chosen.map(d => {
    const parsed = parseWorksheetXml(sheetEntries.get(d.path) ?? '', shared, maxRows, maxCols, mode === 'full')
    return { name: d.name, ...parsed }
  })
  const first = sheets[0]
  return {
    sheetName: first?.name,
    sheetNames,
    sheets,
    rows: first?.rows ?? [],
    totalRows: first?.totalRows ?? 0,
    totalCols: first?.totalCols ?? 0,
    truncated: sheets.some(s => Boolean(s.truncated)) || descriptors.length > maxSheets
  }
}

/** RFC-4180 CSV/TSV splitter bounded to the requested preview or full-tab window. */
function parseDelimited(text: string, sep: string, maxRows: number, maxCols: number): { rows: string[][]; totalRows: number; totalCols: number; truncated: boolean } {
  const rows: string[][] = []
  let row: string[] = [], cell = '', inQuotes = false, totalRows = 0, totalCols = 0, truncated = false
  const pushRow = () => {
    row.push(cell); cell = ''
    if (row.some(v => v.length > 0)) {
      totalRows += 1
      if (row.length > totalCols) totalCols = row.length
      if (row.length > maxCols) truncated = true
      if (rows.length < maxRows) rows.push(row.slice(0, maxCols))
      else truncated = true
    }
    row = []
  }
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1 }
      else if (ch === '"') inQuotes = false
      else cell += ch
    } else if (ch === '"') inQuotes = true
    else if (ch === sep) { row.push(cell); cell = '' }
    else if (ch === '\r') { if (text[i + 1] === '\n') i += 1; pushRow() }
    else if (ch === '\n') pushRow()
    else cell += ch
  }
  if (cell.length > 0 || row.length > 0) pushRow()
  return { rows, totalRows, totalCols: Math.min(totalCols, maxCols), truncated }
}

/** Reads a single allowlisted embedded image out of a local Office ZIP (.pptx/.docx/.xlsx) via tail-CD + byte-range reads (no full-ZIP RAM spike). */
export async function readZipBinaryEntry(rawPath: unknown, entryName: string): Promise<{ buffer: Buffer; mime: string } | null> {
  if (!ARCHIVE_MEDIA_ENTRY_RE.test(entryName)) return null
  const target = assertSafeLocalPath(rawPath)
  const real = await realpath(target)
  if (/^[\\/]{2}/.test(real)) return null
  const ext = extension(real)
  if (!OFFICE_EXT.has(ext)) return null
  const info = await stat(real)
  if (!info.isFile() || info.size < 22 || info.size > maxZip(ext)) return null
  const fh = await open(real, 'r')
  try {
    const tailLen = Math.min(info.size, 65_557)
    const tail = Buffer.alloc(tailLen)
    await fh.read(tail, 0, tailLen, info.size - tailLen)
    const eocd = findEocd(tail)
    if (eocd < 0) return null
    const cdCount = tail.readUInt16LE(eocd + 10)
    const cdSize = tail.readUInt32LE(eocd + 12)
    const cdOffset = tail.readUInt32LE(eocd + 16)
    if (cdCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return null
    if (cdSize === 0 || cdSize > MAX_ZIP_CD_BYTES || cdOffset + cdSize > info.size) return null
    const cd = Buffer.alloc(cdSize)
    await fh.read(cd, 0, cdSize, cdOffset)
    const wanted = entryName.toLowerCase()
    let pos = 0
    for (let idx = 0; idx < cdCount && pos + 46 <= cd.length; idx += 1) {
      if (cd.readUInt32LE(pos) !== 0x02014b50) break
      const method = cd.readUInt16LE(pos + 10)
      const compSize = cd.readUInt32LE(pos + 20)
      const uncompSize = cd.readUInt32LE(pos + 24)
      const nameLen = cd.readUInt16LE(pos + 28)
      const extraLen = cd.readUInt16LE(pos + 30)
      const commentLen = cd.readUInt16LE(pos + 32)
      const localOff = cd.readUInt32LE(pos + 42)
      if (pos + 46 + nameLen + extraLen + commentLen > cd.length) break
      const name = cd.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
      pos += 46 + nameLen + extraLen + commentLen
      if (name.toLowerCase() !== wanted) continue
      if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOff === 0xffffffff) return null
      if (compSize > MAX_ARCHIVE_MEDIA_BYTES || uncompSize > MAX_ARCHIVE_MEDIA_BYTES || localOff + 30 > info.size) return null
      const lh = Buffer.alloc(30)
      await fh.read(lh, 0, 30, localOff)
      if (lh.readUInt32LE(0) !== 0x04034b50) return null
      const dataStart = localOff + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28)
      if (dataStart + compSize > info.size) return null
      const slice = Buffer.alloc(compSize)
      if (compSize > 0) await fh.read(slice, 0, compSize, dataStart)
      const data = method === 0 ? slice : method === 8 ? inflateRawSync(slice, { maxOutputLength: MAX_ARCHIVE_MEDIA_BYTES }) : null
      if (!data) return null
      return { buffer: data, mime: mediaMimeForExt(entryName) ?? 'application/octet-stream' }
    }
    return null
  } catch {
    return null
  } finally {
    await fh.close()
  }
}

/** Reads a bounded, safe preview/viewer payload for a local file so both hover previews AND full Canvas file tabs render
 *  images, PDF, HTML, Markdown, code/JSON, CSV/TSV, audio/video, DOCX, PPTX, XLSX, and ZIP archives with zero daemons. */
export async function readFilePreview(rawPath: unknown, mode: FilePreviewMode = 'preview'): Promise<FilePreviewData> {
  const safeMode: FilePreviewMode = mode === 'full' ? 'full' : 'preview'
  const target = assertSafeLocalPath(rawPath)
  const real = await realpath(target)
  if (/^[\\/]{2}/.test(real)) throw new Error('Only local files can be previewed')
  const info = await stat(real)
  if (!info.isFile()) throw new Error('Not a file')
  const ext = extension(target)
  const hermesOwned = isInsideHermesHome(real)
  const base = { name: basename(target), ext, size: info.size, mtimeMs: info.mtimeMs, ...(hermesOwned ? { hermesOwned: true } : {}) }
  const viewer = viewerFor(target)

  if (viewer === 'image') return { ...base, kind: 'image' }
  if (viewer === 'pdf') return { ...base, kind: 'pdf' }
  if (viewer === 'page') return { ...base, kind: 'html' }
  if (isAudioExt(ext)) return { ...base, kind: 'audio' }
  if (isVideoExt(ext)) return { ...base, kind: 'video' }

  if (OFFICE_EXT.has(ext)) {
    if (info.size > maxZip(ext)) {
      throw new Error(`This Office file is larger than ${maxZip(ext) / 1024 / 1024} MB. Open it in its desktop app.`)
    }
    const buf = viewer === 'slides' ? await readOfficeParts(real, info.size, DECK_PARTS) : await readFile(real)
    if (ext === 'docx') {
      if (safeMode === 'full' && !hermesOwned) openedOfficeFiles.add(officeKey(real))
      const parsed = parseDocx(buf, safeMode)
      return { ...base, kind: 'docx', blocks: parsed.blocks, truncated: parsed.truncated }
    }
    if (viewer === 'slides') {
      const parsed = parsePptx(buf, safeMode)
      return {
        ...base,
        kind: 'pptx',
        slides: parsed.slides,
        totalSlides: parsed.totalSlides,
        slideWidth: parsed.slideWidth,
        slideHeight: parsed.slideHeight,
        ...(parsed.thumbnail ? { thumbnail: parsed.thumbnail } : {}),
        truncated: parsed.totalSlides > parsed.slides.length
      }
    }
    if (safeMode === 'full' && !hermesOwned) openedOfficeFiles.add(officeKey(real))
    const book = parseXlsx(buf, safeMode)
    return {
      ...base,
      kind: 'xlsx',
      sheetName: book.sheetName,
      sheetNames: book.sheetNames,
      sheets: book.sheets,
      rows: book.rows,
      totalRows: book.totalRows,
      totalCols: book.totalCols,
      truncated: book.truncated
    }
  }

  if (ext === 'zip') {
    const fh = await open(real, 'r')
    try {
      const listing = await parseZipListing(fh, info.size, safeMode)
      return {
        ...base,
        kind: 'archive',
        entries: listing.entries,
        totalEntries: listing.totalEntries,
        totalUncompressed: listing.totalUncompressed,
        truncated: listing.totalEntries > listing.entries.length
      }
    } finally {
      await fh.close()
    }
  }

  // Read bounded bytes for CSV/TSV, Markdown, JSON, code, text, or sniff unknown files.
  const readCap = CSV_EXT.has(ext) && safeMode === 'full' ? MAX_CSV_FULL_BYTES : MAX_TEXT_PREVIEW_BYTES
  const fh = await open(real, 'r')
  let head: Buffer
  try {
    const len = Math.min(info.size, readCap)
    head = Buffer.alloc(len)
    if (len > 0) await fh.read(head, 0, len, 0)
  } finally {
    await fh.close()
  }
  if (looksBinary(head)) return { ...base, kind: 'binary' }
  const raw = head.toString('utf8').replace(/^\uFEFF/, '')
  const bytesTruncated = info.size > readCap
  if (MD_EXT.has(ext)) return { ...base, kind: 'markdown', text: raw, truncated: bytesTruncated }
  if (CSV_EXT.has(ext)) {
    const parsed = parseDelimited(raw, ext === 'tsv' ? '\t' : ',', safeMode === 'full' ? 2000 : 50, safeMode === 'full' ? 50 : 12)
    return {
      ...base,
      kind: 'csv',
      rows: parsed.rows,
      totalRows: parsed.totalRows,
      totalCols: parsed.totalCols,
      truncated: bytesTruncated || parsed.truncated
    }
  }
  let text = raw
  if (ext === 'json' && !bytesTruncated) {
    try { text = JSON.stringify(JSON.parse(raw), null, 2) } catch { /* keep raw */ }
  }
  return { ...base, kind: 'text', text, truncated: bytesTruncated }
}
