import { randomUUID } from 'node:crypto'
import { readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { extension } from '../shared/canvasFiles'
import type { DocxEditOp, XlsxSheetUpdate } from '../shared/fileObservation'
import { decodeXml, findEocd, isOfficeOpened, resolveRelTarget, scanWordBodyBlocks, scanXmlChildren } from './filePreview'
import { assertSafeLocalPath, isInsideHermesHome } from './files'

const MAX_OFFICE_EDIT_BYTES = 35 * 1024 * 1024
const MAX_INLINE_SHEET_ROWS = 2000
const MAX_INLINE_SHEET_COLS = 50

// Standard IEEE 802.3 CRC-32 table so rewritten ZIP entries open cleanly in Microsoft Office, LibreOffice, and Explorer.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function escapeXml(raw: string): string {
  return raw
    // Strip illegal XML 1.0 control characters (e.g. \x0B/\x0C pasted from PDFs) so Word/Excel never reject saved XML.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

interface RawZipEntry {
  name: string
  nameBuf: Buffer
  verMade: number
  verNeed: number
  flags: number
  method: number
  modTime: number
  modDate: number
  crc: number
  compSize: number
  uncompSize: number
  diskStart: number
  intAttr: number
  extAttr: number
  extraBuf: Buffer
  commentBuf: Buffer
  localExtraBuf: Buffer
  compData: Buffer
}

function parseZipArchive(buf: Buffer): RawZipEntry[] {
  const eocd = findEocd(buf)
  if (eocd < 0) throw new Error('Not a valid Office Open XML archive')
  const cdCount = buf.readUInt16LE(eocd + 10)
  const cdSize = buf.readUInt32LE(eocd + 12)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (cdCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('This file uses ZIP64 and cannot be edited here. Open it in its desktop app.')
  }
  const entries: RawZipEntry[] = []
  let pos = cdOffset
  for (let i = 0; i < cdCount && pos + 46 <= buf.length; i += 1) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('Corrupt ZIP central directory')
    const verMade = buf.readUInt16LE(pos + 4)
    const verNeed = buf.readUInt16LE(pos + 6)
    const flags = buf.readUInt16LE(pos + 8)
    const method = buf.readUInt16LE(pos + 10)
    const modTime = buf.readUInt16LE(pos + 12)
    const modDate = buf.readUInt16LE(pos + 14)
    const crc = buf.readUInt32LE(pos + 16)
    const compSize = buf.readUInt32LE(pos + 20)
    const uncompSize = buf.readUInt32LE(pos + 24)
    const nameLen = buf.readUInt16LE(pos + 28)
    const extraLen = buf.readUInt16LE(pos + 30)
    const commentLen = buf.readUInt16LE(pos + 32)
    const diskStart = buf.readUInt16LE(pos + 34)
    const intAttr = buf.readUInt16LE(pos + 36)
    const extAttr = buf.readUInt32LE(pos + 38)
    const localOff = buf.readUInt32LE(pos + 42)
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOff === 0xffffffff) {
      throw new Error('This file uses ZIP64 and cannot be edited here. Open it in its desktop app.')
    }
    if (pos + 46 + nameLen + extraLen + commentLen > buf.length) throw new Error('Truncated ZIP central directory')
    const nameBuf = buf.subarray(pos + 46, pos + 46 + nameLen)
    const extraBuf = buf.subarray(pos + 46 + nameLen, pos + 46 + nameLen + extraLen)
    const commentBuf = buf.subarray(pos + 46 + nameLen + extraLen, pos + 46 + nameLen + extraLen + commentLen)
    pos += 46 + nameLen + extraLen + commentLen

    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error('Corrupt ZIP local header')
    const lNameLen = buf.readUInt16LE(localOff + 26)
    const lExtraLen = buf.readUInt16LE(localOff + 28)
    const localExtraBuf = buf.subarray(localOff + 30 + lNameLen, localOff + 30 + lNameLen + lExtraLen)
    const dataStart = localOff + 30 + lNameLen + lExtraLen
    if (dataStart + compSize > buf.length) throw new Error('Truncated ZIP entry')
    entries.push({
      name: nameBuf.toString('utf8'),
      nameBuf,
      verMade,
      verNeed,
      flags,
      method,
      modTime,
      modDate,
      crc,
      compSize,
      uncompSize,
      diskStart,
      intAttr,
      extAttr,
      extraBuf,
      commentBuf,
      localExtraBuf,
      compData: buf.subarray(dataStart, dataStart + compSize)
    })
  }
  if (entries.length !== cdCount) throw new Error('Truncated ZIP central directory')
  return entries
}

function inflateEntry(entry: RawZipEntry): string {
  if (entry.method === 0) return entry.compData.toString('utf8')
  if (entry.method === 8) return inflateRawSync(entry.compData, { maxOutputLength: MAX_OFFICE_EDIT_BYTES }).toString('utf8')
  throw new Error(`Unsupported ZIP compression method ${entry.method}`)
}

/** Rewrites an Office ZIP archive while keeping every untouched entry (styles, themes, media, charts, drawings) byte-for-byte intact. */
function rewriteZip(entries: RawZipEntry[], replacements: Map<string, string>, removals = new Set<string>()): Buffer {
  const localParts: Buffer[] = []
  const cdParts: Buffer[] = []
  let offset = 0
  let count = 0

  for (const e of entries) {
    if (removals.has(e.name)) continue
    count += 1
    let flags = e.flags & ~0x0008 // clear data-descriptor bit since headers carry exact sizes & CRC
    let method = e.method
    let crc = e.crc
    let compSize = e.compSize
    let uncompSize = e.uncompSize
    let compData = e.compData
    let localExtra = e.localExtraBuf
    let cdExtra = e.extraBuf

    const replaced = replacements.get(e.name)
    if (replaced !== undefined) {
      const raw = Buffer.from(replaced, 'utf8')
      compData = deflateRawSync(raw)
      method = 8
      crc = crc32(raw)
      compSize = compData.length
      uncompSize = raw.length
      flags = 0x0800 // UTF-8 filename flag
      localExtra = Buffer.alloc(0)
      cdExtra = Buffer.alloc(0)
    }

    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(e.verNeed || 20, 4)
    lh.writeUInt16LE(flags, 6)
    lh.writeUInt16LE(method, 8)
    lh.writeUInt16LE(e.modTime, 10)
    lh.writeUInt16LE(e.modDate, 12)
    lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(compSize, 18)
    lh.writeUInt32LE(uncompSize, 22)
    lh.writeUInt16LE(e.nameBuf.length, 26)
    lh.writeUInt16LE(localExtra.length, 28)
    localParts.push(lh, e.nameBuf, localExtra, compData)

    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(e.verMade || 20, 4)
    cd.writeUInt16LE(e.verNeed || 20, 6)
    cd.writeUInt16LE(flags, 8)
    cd.writeUInt16LE(method, 10)
    cd.writeUInt16LE(e.modTime, 12)
    cd.writeUInt16LE(e.modDate, 14)
    cd.writeUInt32LE(crc, 16)
    cd.writeUInt32LE(compSize, 20)
    cd.writeUInt32LE(uncompSize, 24)
    cd.writeUInt16LE(e.nameBuf.length, 28)
    cd.writeUInt16LE(cdExtra.length, 30)
    cd.writeUInt16LE(e.commentBuf.length, 32)
    cd.writeUInt16LE(e.diskStart, 34)
    cd.writeUInt16LE(e.intAttr, 36)
    cd.writeUInt32LE(e.extAttr, 38)
    cd.writeUInt32LE(offset, 42)
    cdParts.push(cd, e.nameBuf, cdExtra, e.commentBuf)

    offset += lh.length + e.nameBuf.length + localExtra.length + compData.length
  }

  const cdBuf = Buffer.concat(cdParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(count, 8)
  eocd.writeUInt16LE(count, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...localParts, cdBuf, eocd])
}

async function prepareEditableOfficeFile(rawPath: unknown, expectedExt: 'docx' | 'xlsx', baseMtimeMs: number, force: boolean): Promise<{ real: string; buf: Buffer; entries: RawZipEntry[] }> {
  const target = assertSafeLocalPath(rawPath)
  const real = await realpath(target)
  if (/^[\\/]{2}/.test(real)) throw new Error('Only local files can be edited')
  if (isInsideHermesHome(real)) throw new Error('Hermes-managed files are read-only in this editor.')
  if (!isOfficeOpened(real)) throw new Error('This file was not opened in this window')
  if (extension(real) !== expectedExt) throw new Error(`Expected a .${expectedExt} file`)
  const info = await stat(real)
  if (!info.isFile()) throw new Error('Not a file')
  if (info.size > MAX_OFFICE_EDIT_BYTES) throw new Error('This file is larger than 35 MB. Edit it in its desktop app.')
  if (!force && Math.abs(info.mtimeMs - baseMtimeMs) > 1) {
    throw Object.assign(new Error('The file changed on disk'), { code: 'CHANGED_ON_DISK' })
  }
  const buf = await readFile(real)
  const entries = parseZipArchive(buf)
  return { real, buf, entries }
}

async function atomicWrite(real: string, out: Buffer): Promise<{ mtimeMs: number }> {
  const temp = join(dirname(real), `.${randomUUID()}.tmp`)
  try {
    await writeFile(temp, out)
    await rename(temp, real)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
  return { mtimeMs: (await stat(real)).mtimeMs }
}

function buildTextRun(text: string, rPr = ''): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const parts = lines.map((line, i) => `${i > 0 ? '<w:br/>' : ''}<w:t xml:space="preserve">${escapeXml(line)}</w:t>`).join('')
  return `<w:r>${rPr}${parts}</w:r>`
}

function replaceParagraphText(pXml: string, nextText: string): string {
  const selfClosing = /\/>\s*$/.test(pXml)
  const rawOpen = /^<w:p\b[^>]*>/.exec(pXml)?.[0] ?? '<w:p>'
  const openTag = selfClosing ? rawOpen.replace(/\s*\/>$/, '>') : rawOpen
  const closeIdx = selfClosing ? -1 : pXml.lastIndexOf('</w:p>')
  const inner = closeIdx >= openTag.length ? pXml.slice(openTag.length, closeIdx) : ''
  const pPrMatch = /<w:pPr\b[^>]*?(?:\/>|>[\s\S]*?<\/w:pPr>)/i.exec(inner)
  const pPr = pPrMatch?.[0] ?? ''
  // Read first run properties outside <w:pPr> so paragraph-mark <w:rPr> inside <w:pPr> is never mistaken for run formatting.
  const withoutPPr = pPrMatch ? `${inner.slice(0, pPrMatch.index)}${inner.slice(pPrMatch.index + pPr.length)}` : inner
  const firstRPr = /<w:rPr\b[^>]*?>[\s\S]*?<\/w:rPr>/i.exec(withoutPPr)?.[0] ?? ''
  // Preserve any inline drawing/picture runs so editing caption text next to a figure never drops the embedded image.
  const mediaRuns = [...withoutPPr.matchAll(/<w:r\b[^>]*>(?:(?!<\/w:r>)[\s\S])*(?:<w:drawing\b|<w:pict\b)[\s\S]*?<\/w:r>/gi)].map(m => m[0]).join('')
  return `${openTag}${pPr}${mediaRuns}${buildTextRun(nextText, firstRPr)}</w:p>`
}

function replaceSpans(xml: string, spans: Array<{ start: number; end: number; replacement: string }>): string {
  if (!spans.length) return xml
  const parts: string[] = []
  let cursor = 0
  for (const s of spans) {
    parts.push(xml.slice(cursor, s.start), s.replacement)
    cursor = s.end
  }
  parts.push(xml.slice(cursor))
  return parts.join('')
}

function updateDocxTable(tblXml: string, rows: string[][]): string {
  const trSpans = scanXmlChildren(tblXml, 'w:tr')
  const trEdits: Array<{ start: number; end: number; replacement: string }> = []
  for (let rowIdx = 0; rowIdx < trSpans.length; rowIdx += 1) {
    const nextRow = rows[rowIdx]
    if (!nextRow) continue
    const tr = trSpans[rowIdx]
    const tcSpans = scanXmlChildren(tr.inner, 'w:tc')
    const tcEdits: Array<{ start: number; end: number; replacement: string }> = []
    for (let colIdx = 0; colIdx < tcSpans.length; colIdx += 1) {
      const nextVal = nextRow[colIdx]
      if (nextVal === undefined) continue
      const tc = tcSpans[colIdx]
      // Preserve cells that contain nested tables untouched unless their plain text changed, avoiding destroying nested <w:tbl>.
      if (/<w:tbl\b/.test(tc.inner)) continue
      const pSpans = scanXmlChildren(tc.inner, 'w:p')
      if (pSpans.length > 0) {
        const pEdits = pSpans.map((p, idx) => ({
          start: p.start,
          end: p.end,
          replacement: idx === 0 ? replaceParagraphText(tc.inner.slice(p.start, p.end), nextVal) : ''
        }))
        tcEdits.push({ start: tc.start, end: tc.end, replacement: `${tc.openTag}${replaceSpans(tc.inner, pEdits)}</w:tc>` })
      } else {
        const openTc = tc.selfClosing ? tc.openTag.replace(/\s*\/>$/, '>') : tc.openTag
        tcEdits.push({ start: tc.start, end: tc.end, replacement: `${openTc}${tc.inner}<w:p>${buildTextRun(nextVal)}</w:p></w:tc>` })
      }
    }
    if (tcEdits.length) {
      trEdits.push({ start: tr.start, end: tr.end, replacement: `${tr.openTag}${replaceSpans(tr.inner, tcEdits)}</w:tr>` })
    }
  }
  return replaceSpans(tblXml, trEdits)
}

/** Surgically writes edited Word blocks back into `word/document.xml`, preserving all Word styles, margins, headers/footers, and embedded media. */
export async function writeDocxEdited(rawPath: unknown, baseMtimeMs: number, ops: DocxEditOp[], force = false): Promise<{ mtimeMs: number }> {
  const { real, entries } = await prepareEditableOfficeFile(rawPath, 'docx', baseMtimeMs, force)
  const docEntry = entries.find(e => e.name === 'word/document.xml')
  if (!docEntry) throw new Error('word/document.xml not found in this document')
  const docXml = inflateEntry(docEntry)
  const bodyMatch = /(<w:body\b[^>]*>)([\s\S]*?)(<\/w:body>)/i.exec(docXml)
  if (!bodyMatch) throw new Error('Document body could not be located')

  const byIndex = new Map<number, DocxEditOp>()
  const appended: DocxEditOp[] = []
  for (const op of ops) {
    if (typeof op.bodyIndex === 'number' && Number.isInteger(op.bodyIndex) && op.bodyIndex >= 0) byIndex.set(op.bodyIndex, op)
    else if (!op.deleted && typeof op.text === 'string') appended.push(op)
  }

  const bodyXml = bodyMatch[2]
  const scanned = scanWordBodyBlocks(bodyXml)
  const edits: Array<{ start: number; end: number; replacement: string }> = []
  for (let idx = 0; idx < scanned.blocks.length; idx += 1) {
    const op = byIndex.get(idx)
    if (!op) continue
    const span = scanned.blocks[idx]
    const full = bodyXml.slice(span.start, span.end)
    let replacement = full
    if (op.deleted) {
      // Never delete a paragraph that contains an embedded image.
      replacement = /<w:drawing\b|<w:pict\b/i.test(full) ? replaceParagraphText(full, '') : ''
    } else if (span.kind === 'tbl' && op.kind === 'table' && Array.isArray(op.rows)) {
      replacement = updateDocxTable(full, op.rows)
    } else if (span.kind === 'p' && op.kind === 'paragraph' && typeof op.text === 'string') {
      replacement = replaceParagraphText(full, op.text)
    }
    if (replacement !== full) edits.push({ start: span.start, end: span.end, replacement })
  }
  let updatedBody = replaceSpans(bodyXml, edits)

  if (appended.length > 0) {
    const addedXml = appended.map(op => {
      const lvl = typeof op.level === 'number' && op.level >= 1 && op.level <= 4 ? op.level : 0
      const pPr = lvl > 0 ? `<w:pPr><w:pStyle w:val="Heading${lvl}"/></w:pPr>` : ''
      return `<w:p>${pPr}${buildTextRun(op.text ?? '')}</w:p>`
    }).join('')
    // Keep only the direct-child <w:sectPr> as the very last child of <w:body> per OOXML schema (never insert into <w:pPr><w:sectPr>).
    const { sectPrStart } = scanWordBodyBlocks(updatedBody)
    updatedBody = sectPrStart >= 0
      ? `${updatedBody.slice(0, sectPrStart)}${addedXml}${updatedBody.slice(sectPrStart)}`
      : `${updatedBody}${addedXml}`
  }

  const nextDocXml = `${docXml.slice(0, bodyMatch.index)}${bodyMatch[1]}${updatedBody}${bodyMatch[3]}${docXml.slice(bodyMatch.index + bodyMatch[0].length)}`
  const out = rewriteZip(entries, new Map([['word/document.xml', nextDocXml]]))
  return atomicWrite(real, out)
}

function colLetters(colIdx: number): string {
  let n = colIdx + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

function colIndexFromRef(ref: string): number {
  const letters = /^[A-Z]+/i.exec(ref)?.[0]?.toUpperCase() ?? ''
  let n = 0
  for (let i = 0; i < letters.length; i += 1) n = n * 26 + (letters.charCodeAt(i) - 64)
  return Math.max(0, n - 1)
}

function buildWorksheetCellXml(ref: string, val: string, styleAttr: string): string {
  const s = styleAttr ? ` s="${styleAttr}"` : ''
  const trimmed = val.trim()
  if (val === '') return s ? `<c r="${ref}"${s}/>` : ''
  if (/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed) && Number.isFinite(Number(trimmed))) {
    // Keep leading-zero IDs (e.g. ZIP codes "02138") and >15-digit IDs as strings so Excel never strips zeros or rounds precision.
    const digitsOnly = trimmed.replace(/^-/, '')
    const leadingZero = /^0\d/.test(digitsOnly)
    const tooManyDigits = digitsOnly.replace(/[^0-9]/g, '').length > 15
    if (!leadingZero && !tooManyDigits) return `<c r="${ref}"${s}><v>${trimmed}</v></c>`
  }
  if (trimmed === 'TRUE' || trimmed === 'FALSE') {
    return `<c r="${ref}" t="b"${s}><v>${trimmed === 'TRUE' ? '1' : '0'}</v></c>`
  }
  return `<c r="${ref}" t="inlineStr"${s}><is><t xml:space="preserve">${escapeXml(val)}</t></is></c>`
}

interface ExistingCell {
  rawXml: string
  displayed: string
  style: string
  isFormula: boolean
  sharedSi: string | null
  isSharedMaster: boolean
}

function rewriteWorksheetXml(xml: string, rows: string[][], sharedStrings: string[]): { xml: string; droppedFormula: boolean } {
  const existingCells = new Map<string, ExistingCell>()
  const rowAttrsByNum = new Map<number, string>()
  let existingMaxRow = 0
  let existingMaxCol = 0
  let seqRow = 0

  for (const rMatch of xml.matchAll(/<row\b([^>]*)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rAttrs = rMatch[1]
    const rBody = rMatch[2] ?? ''
    const rNumAttr = Number(/\br="(\d+)"/.exec(rAttrs)?.[1])
    const rNum = Number.isInteger(rNumAttr) && rNumAttr >= 1 ? rNumAttr : seqRow + 1
    seqRow = rNum
    if (rNum > existingMaxRow) existingMaxRow = rNum
    // Preserve row-level attributes (ht, customHeight, hidden, s) excluding the r="..." attribute we emit explicitly.
    const extraAttrs = rAttrs.replace(/\br="\d+"/, '').trim()
    if (extraAttrs) rowAttrsByNum.set(rNum, extraAttrs)
    let autoCol = 0
    for (const c of rBody.matchAll(/<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1], body = c[2] ?? ''
      const refAttr = /\br="([A-Z]+\d+)"/i.exec(attrs)?.[1]?.toUpperCase()
      const col = refAttr ? colIndexFromRef(refAttr) : autoCol
      autoCol = col + 1
      if (col + 1 > existingMaxCol) existingMaxCol = col + 1
      const ref = refAttr ?? `${colLetters(col)}${rNum}`
      const style = /\bs="(\d+)"/.exec(attrs)?.[1] ?? ''
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? ''
      let displayed = ''
      if (type === 'inlineStr') {
        displayed = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(t => decodeXml(t[1])).join('')
      } else {
        const vRaw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? ''
        if (type === 's') displayed = sharedStrings[Number(vRaw)] ?? ''
        else if (type === 'b') displayed = vRaw === '1' ? 'TRUE' : vRaw === '0' ? 'FALSE' : vRaw
        else displayed = decodeXml(vRaw)
      }
      const fMatch = /<f\b([^>]*)(?:\/>|>([\s\S]*?)<\/f>)/.exec(body)
      const isFormula = Boolean(fMatch)
      const fAttrs = fMatch?.[1] ?? ''
      const fBody = fMatch?.[2] ?? ''
      const isShared = /\bt="shared"/i.test(fAttrs)
      const sharedSi = isShared ? (/\bsi="(\d+)"/i.exec(fAttrs)?.[1] ?? null) : null
      const isSharedMaster = Boolean(sharedSi !== null && (/\bref="[^"]+"/i.test(fAttrs) || fBody.trim().length > 0))
      existingCells.set(ref, { rawXml: c[0], displayed, style, isFormula, sharedSi, isSharedMaster })
    }
  }

  let maxNewCol = 0
  for (const row of rows) if ((row?.length ?? 0) > maxNewCol) maxNewCol = row.length
  if ((existingMaxRow > MAX_INLINE_SHEET_ROWS && rows.length < existingMaxRow) || (existingMaxCol > MAX_INLINE_SHEET_COLS && maxNewCol < existingMaxCol)) {
    throw new Error('This sheet exceeds the 2,000-row / 50-column inline edit limit. Edit it in Excel to avoid losing data.')
  }

  // If a shared-formula master cell was edited or cleared, materialize all dependents in that shared group so Excel never sees orphaned `<f t="shared" si="..."/>`.
  const brokenSharedSi = new Set<string>()
  for (const [ref, cell] of existingCells) {
    if (!cell.isSharedMaster || cell.sharedSi === null) continue
    const m = /^([A-Z]+)(\d+)$/.exec(ref)
    if (!m) continue
    const rIdx = Number(m[2]) - 1
    const cIdx = colIndexFromRef(m[1])
    const nextVal = rows[rIdx]?.[cIdx] ?? ''
    if (nextVal !== cell.displayed) brokenSharedSi.add(cell.sharedSi)
  }

  let droppedFormula = false
  let maxCol = 1
  const rowXmls: string[] = []
  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r] ?? []
    const rowNum = r + 1
    if (row.length > maxCol) maxCol = row.length
    const cells: string[] = []
    for (let c = 0; c < row.length; c += 1) {
      const ref = `${colLetters(c)}${rowNum}`
      const val = row[c] ?? ''
      const prev = existingCells.get(ref)
      if (prev && prev.displayed === val && !(prev.sharedSi !== null && brokenSharedSi.has(prev.sharedSi))) {
        cells.push(prev.rawXml)
        continue
      }
      if (prev?.isFormula) droppedFormula = true
      const cellXml = buildWorksheetCellXml(ref, val, prev?.style ?? '')
      if (cellXml) cells.push(cellXml)
    }
    if (cells.length) {
      const extra = rowAttrsByNum.get(rowNum)
      rowXmls.push(`<row r="${rowNum}"${extra ? ` ${extra}` : ''}>${cells.join('')}</row>`)
    }
  }

  // If an existing formula row beyond `rows.length` was removed, mark calcChain dirty as well.
  for (const [ref, prev] of existingCells) {
    if (!prev.isFormula) continue
    const m = /^([A-Z]+)(\d+)$/.exec(ref)
    if (!m) continue
    const rIdx = Number(m[2]) - 1
    const cIdx = colIndexFromRef(m[1])
    if (rIdx >= rows.length || cIdx >= (rows[rIdx]?.length ?? 0)) droppedFormula = true
  }

  const nextSheetData = rowXmls.length ? `<sheetData>${rowXmls.join('')}</sheetData>` : '<sheetData/>'
  let nextXml = /<sheetData\b[^>]*>[\s\S]*?<\/sheetData>|<sheetData\s*\/>/i.test(xml)
    ? xml.replace(/<sheetData\b[^>]*>[\s\S]*?<\/sheetData>|<sheetData\s*\/>/i, () => nextSheetData)
    : xml.replace(/<\/worksheet>/i, () => `${nextSheetData}</worksheet>`)

  const dimRef = `A1:${colLetters(Math.max(0, maxCol - 1))}${Math.max(1, rows.length)}`
  if (/<dimension\b[^>]*\/>/i.test(nextXml)) {
    nextXml = nextXml.replace(/<dimension\b[^>]*\/>/i, () => `<dimension ref="${dimRef}"/>`)
  }
  return { xml: nextXml, droppedFormula }
}

/** Surgically updates edited `.xlsx` sheets while leaving styles, charts, drawings, themes, and untouched sheets intact. */
export async function writeXlsxEdited(rawPath: unknown, baseMtimeMs: number, sheets: XlsxSheetUpdate[], force = false): Promise<{ mtimeMs: number }> {
  const { real, entries } = await prepareEditableOfficeFile(rawPath, 'xlsx', baseMtimeMs, force)
  const byName = new Map(entries.map(e => [e.name, e]))
  const wbEntry = byName.get('xl/workbook.xml')
  if (!wbEntry) throw new Error('xl/workbook.xml not found in this workbook')
  const wbXml = inflateEntry(wbEntry)
  const relsEntry = byName.get('xl/_rels/workbook.xml.rels')
  const relsXml = relsEntry ? inflateEntry(relsEntry) : ''

  const relMap = new Map<string, string>()
  for (const m of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/gi)) {
    const id = /\bId="([^"]+)"/i.exec(m[1])?.[1]
    const target = /\bTarget="([^"]+)"/i.exec(m[1])?.[1]
    if (!id || !target) continue
    const resolved = resolveRelTarget('xl/', decodeXml(target))
    if (resolved) relMap.set(id, resolved)
  }

  const sharedStrings: string[] = []
  const ssEntry = byName.get('xl/sharedStrings.xml')
  if (ssEntry) {
    const ssXml = inflateEntry(ssEntry)
    for (const si of ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
      sharedStrings.push([...si[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(t => decodeXml(t[1])).join(''))
    }
  }

  const sheetPaths = new Map<string, string>()
  let idx = 0
  for (const m of wbXml.matchAll(/<sheet\b([^>]*)\/?>/gi)) {
    idx += 1
    const rawName = /\bname="([^"]+)"/i.exec(m[1])?.[1] ?? `Sheet${idx}`
    const name = decodeXml(rawName)
    const rId = /\br:id="([^"]+)"/i.exec(m[1])?.[1]
    const path = (rId ? relMap.get(rId) : undefined) ?? `xl/worksheets/sheet${idx}.xml`
    if (byName.has(path)) sheetPaths.set(name, path)
  }

  const replacements = new Map<string, string>()
  let droppedAnyFormula = false
  for (const sh of sheets) {
    const path = sheetPaths.get(sh.name)
    if (!path) continue
    const entry = byName.get(path)
    if (!entry) continue
    const { xml, droppedFormula } = rewriteWorksheetXml(inflateEntry(entry), sh.rows, sharedStrings)
    replacements.set(path, xml)
    if (droppedFormula) droppedAnyFormula = true
  }

  const removals = new Set<string>()
  if (droppedAnyFormula && byName.has('xl/calcChain.xml')) {
    removals.add('xl/calcChain.xml')
    // Remove OPC references to calcChain.xml so Microsoft Excel opens the saved workbook with zero repair prompts.
    const ctEntry = byName.get('[Content_Types].xml')
    if (ctEntry) {
      const nextCt = inflateEntry(ctEntry).replace(/<Override\b[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/gi, '')
      replacements.set('[Content_Types].xml', nextCt)
    }
    if (relsEntry) {
      const nextRels = relsXml.replace(/<Relationship\b[^>]*Target="(?:\/xl\/)?calcChain\.xml"[^>]*\/>/gi, '')
      replacements.set('xl/_rels/workbook.xml.rels', nextRels)
    }
  }
  const out = rewriteZip(entries, replacements, removals)
  return atomicWrite(real, out)
}
