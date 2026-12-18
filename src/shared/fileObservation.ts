/** Shared types for bounded file previews, canvas document viewers, and agent observation over `canvas read`. No Node/DOM imports. */

import { isVideoExt, type Viewer } from './canvasFiles'

export type FilePreviewKind = 'image' | 'pdf' | 'html' | 'audio' | 'video' | 'markdown' | 'csv' | 'text' | 'docx' | 'pptx' | 'xlsx' | 'archive' | 'binary'
export type FilePreviewMode = 'preview' | 'full'

export interface SlideParagraph {
  text: string
  /** Font size in PowerPoint points (at native slide pt coordinate space). */
  sizePt?: number
  bold?: boolean
  italic?: boolean
  color?: string
  align?: 'l' | 'ctr' | 'r'
  level?: number
}

export interface SlideElement {
  kind: 'shape' | 'image' | 'table'
  /** Coordinates in slide points (PowerPoint EMU / 12700), matching `slideWidth` x `slideHeight`. */
  x: number
  y: number
  w: number
  h: number
  fill?: string
  stroke?: string
  radius?: 'round' | 'ellipse'
  paragraphs?: SlideParagraph[]
  image?: string
  rows?: string[][]
}

export interface SlidePreview {
  index: number
  title: string
  lines: string[]
  bg?: string
  notes?: string
  tables?: string[][][]
  images?: string[]
  elements?: SlideElement[]
}

export interface SheetPreview {
  name: string
  rows: string[][]
  totalRows: number
  totalCols: number
  truncated?: boolean
}

export interface DocxBlock {
  level: number
  text: string
  list?: boolean
  table?: string[][]
  image?: string
  /** Exact top-level `<w:body>` element index so surgical `.docx` edits update the matching node without disturbing styles. */
  bodyIndex?: number
}

/** Surgical edit operation submitted by DocumentView to save modified `.docx` blocks while preserving Word styles. */
export interface DocxEditOp {
  kind: 'paragraph' | 'table'
  /** Existing `<w:body>` token index, or omitted for a newly inserted paragraph. */
  bodyIndex?: number
  text?: string
  level?: number
  rows?: string[][]
  deleted?: boolean
}

/** Sheet payload submitted by SheetView to save modified `.xlsx` cells while preserving styles and untouched sheets. */
export interface XlsxSheetUpdate {
  name: string
  rows: string[][]
}

/** RFC-4180 serializer for `.csv` and `.tsv` tables so SheetView edits write back cleanly. */
export function serializeDelimited(rows: readonly (readonly string[])[], sep: ',' | '\t'): string {
  const needsQuote = (v: string) => v.includes(sep) || v.includes('"') || v.includes('\n') || v.includes('\r')
  const escapeCell = (v: string) => (needsQuote(v) ? `"${v.replace(/"/g, '""')}"` : v)
  return rows.map(row => row.map(cell => escapeCell(cell ?? '')).join(sep)).join('\n')
}

export interface ArchiveEntry {
  name: string
  size: number
  compressed: number
  dir: boolean
}

export interface FilePreviewData {
  kind: FilePreviewKind
  name: string
  ext: string
  size: number
  mtimeMs: number
  /** True when the resolved file lives inside Hermes's own folders (for bridge credential-file enforcement on non-text viewers). */
  hermesOwned?: boolean
  text?: string
  truncated?: boolean
  rows?: string[][]
  totalRows?: number
  totalCols?: number
  blocks?: DocxBlock[]
  slides?: SlidePreview[]
  totalSlides?: number
  slideWidth?: number
  slideHeight?: number
  thumbnail?: string
  sheetName?: string
  sheetNames?: string[]
  sheets?: SheetPreview[]
  entries?: ArchiveEntry[]
  totalEntries?: number
  totalUncompressed?: number
}

/** Live viewer state reported by an open FileTab so Hermes knows which slide/sheet/dimensions the user is currently looking at. */
export interface FileViewState {
  /** Compact status appended to tabLine notes, e.g. `slide 3/10` or `sheet Pricing`. */
  note?: string
  activeSlide?: number
  totalSlides?: number
  slideTitle?: string
  activeSheet?: string
  sheetNames?: string[]
  width?: number
  height?: number
  duration?: number
}

export function formatBytesShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatTableMd(rows: string[][], maxRows = 60, maxCols = 16): string {
  if (!rows.length) return '(empty table)'
  const slice = rows.slice(0, maxRows)
  const cols = Math.min(maxCols, Math.max(...slice.map(r => r.length), 1))
  const clean = (cell: string) => cell.replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|').trim().slice(0, 120)
  const padRow = (r: string[]) => Array.from({ length: cols }, (_, i) => clean(r[i] ?? ''))
  const header = padRow(slice[0])
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...slice.slice(1).map(r => `| ${padRow(r).join(' | ')} |`)
  ]
  if (rows.length > maxRows) lines.push(`... (${rows.length - maxRows} more rows in preview buffer)`)
  return lines.join('\n')
}

/** Formats a rich Canvas file tab payload into concise, structured text for Hermes `canvas read -t N`. */
export function formatFileForAgent(
  path: string,
  viewer: Viewer,
  data: FilePreviewData | null,
  view?: FileViewState
): string {
  if (!data) return ''
  const sizeLabel = formatBytesShort(data.size)

  if (data.kind === 'pptx' || viewer === 'slides') {
    const slides = data.slides ?? []
    const total = data.totalSlides ?? slides.length
    const out: string[] = [`Presentation: ${data.name} (${total} ${total === 1 ? 'slide' : 'slides'}, ${sizeLabel})`]
    if (view?.activeSlide) out.push(`Currently viewing in canvas: Slide ${view.activeSlide} of ${total}${view.slideTitle ? ` — ${view.slideTitle}` : ''}`)
    out.push('')
    for (const s of slides) {
      const marker = view?.activeSlide === s.index ? ' [IN VIEW]' : ''
      out.push(`## Slide ${s.index}: ${s.title}${marker}`)
      if (s.lines.length) out.push(...s.lines.map(l => `- ${l}`))
      if (s.tables?.length) {
        for (const tbl of s.tables) out.push('', formatTableMd(tbl, 30, 12))
      }
      if (s.images?.length) out.push(`[${s.images.length} embedded ${s.images.length === 1 ? 'image' : 'images'}]`)
      if (s.notes) out.push(`Notes: ${s.notes}`)
      out.push('')
    }
    if (total > slides.length) out.push(`(${total - slides.length} additional slides omitted from canvas preview; read full file on disk if needed)`)
    return out.join('\n').trim()
  }

  if (data.kind === 'xlsx') {
    const sheets = data.sheets?.length ? data.sheets : [{ name: data.sheetName ?? 'Sheet1', rows: data.rows ?? [], totalRows: data.totalRows ?? 0, totalCols: data.totalCols ?? 0 }]
    const names = data.sheetNames?.length ? data.sheetNames : sheets.map(s => s.name)
    const activeName = view?.activeSheet && sheets.some(s => s.name === view.activeSheet) ? view.activeSheet : sheets[0]?.name
    const out: string[] = [
      `Workbook: ${data.name} (${names.length} ${names.length === 1 ? 'sheet' : 'sheets'}: ${names.join(', ')}; ${sizeLabel})`
    ]
    if (view?.activeSheet) out.push(`Currently viewing sheet in canvas: ${view.activeSheet}`)
    const ordered = [
      ...sheets.filter(s => s.name === activeName),
      ...sheets.filter(s => s.name !== activeName)
    ]
    for (let i = 0; i < ordered.length; i += 1) {
      const sh = ordered[i]
      const isPrimary = i === 0
      const cap = isPrimary ? 80 : 20
      out.push('', `## Sheet: ${sh.name}${sh.name === view?.activeSheet ? ' [IN VIEW]' : ''} (${sh.totalRows} rows x ${sh.totalCols} cols)`)
      out.push(formatTableMd(sh.rows, cap, 20))
      if (sh.totalRows > Math.min(sh.rows.length, cap)) {
        out.push(`(Showing ${Math.min(sh.rows.length, cap)} of ${sh.totalRows} rows; full workbook is at ${path})`)
      }
    }
    return out.join('\n').trim()
  }

  if (data.kind === 'csv') {
    const rows = data.rows ?? []
    const totalRows = data.totalRows ?? rows.length
    const totalCols = data.totalCols ?? Math.max(...rows.map(r => r.length), 0)
    const out: string[] = [
      `Delimited table: ${data.name} (${totalRows} rows x ${totalCols} cols, ${sizeLabel})`,
      '',
      formatTableMd(rows, 80, 20)
    ]
    if (totalRows > Math.min(rows.length, 80)) {
      out.push(`(Showing ${Math.min(rows.length, 80)} of ${totalRows} rows; full file is at ${path})`)
    }
    return out.join('\n').trim()
  }

  if (data.kind === 'docx' || viewer === 'docx') {
    const blocks = data.blocks ?? []
    const out: string[] = [`Document: ${data.name} (${blocks.length} blocks, ${sizeLabel})`, '']
    for (const b of blocks) {
      if (b.table?.length) {
        out.push('', formatTableMd(b.table, 40, 12), '')
      } else if (b.image) {
        out.push(`[Embedded image: ${b.image}]`)
      } else if (b.level > 0) {
        out.push(`${'#'.repeat(Math.min(4, b.level))} ${b.text}`)
      } else if (b.list) {
        out.push(`- ${b.text}`)
      } else if (b.text) {
        out.push(b.text)
      }
    }
    if (data.truncated) out.push('', `(Document preview truncated; full file is at ${path})`)
    return out.join('\n').trim()
  }

  if (data.kind === 'archive' || viewer === 'archive') {
    const entries = data.entries ?? []
    const total = data.totalEntries ?? entries.length
    const out: string[] = [
      `Archive: ${data.name} (${total} ${total === 1 ? 'entry' : 'entries'}, ${sizeLabel} compressed${data.totalUncompressed ? `, ${formatBytesShort(data.totalUncompressed)} uncompressed` : ''})`,
      ''
    ]
    for (const entry of entries.slice(0, 150)) {
      out.push(`${entry.dir ? '[DIR] ' : ''}${entry.name}${entry.dir ? '' : ` (${formatBytesShort(entry.size)})`}`)
    }
    if (total > Math.min(entries.length, 150)) out.push(`... (${total - Math.min(entries.length, 150)} more entries)`)
    return out.join('\n').trim()
  }

  if (data.kind === 'image' || viewer === 'image') {
    const dims = view?.width && view?.height ? `${view.width} x ${view.height} px, ` : ''
    return `Image open in canvas: ${data.name} (${dims}${sizeLabel}) at ${path}. Use vision_analyze on this path to inspect its visual contents.`
  }

  if (data.kind === 'video' || data.kind === 'audio' || viewer === 'media') {
    const video = data.kind === 'video' || isVideoExt(path)
    const parts = [
      view?.width && view?.height ? `${view.width} x ${view.height}` : '',
      typeof view?.duration === 'number' && Number.isFinite(view.duration) ? `${Math.round(view.duration)}s` : '',
      sizeLabel
    ].filter(Boolean)
    return `${video ? 'Video' : 'Audio'} open in canvas: ${data.name} (${parts.join(', ')}) at ${path}.${video ? ' Use video_analyze on this path if visual/audio frame analysis is needed.' : ''}`
  }

  if (data.kind === 'pdf' || viewer === 'pdf') {
    return `PDF open in canvas: ${data.name} (${sizeLabel}) at ${path}. Use read_file on this path to extract text, or render pages with the pdf skill for visual layout inspection.`
  }

  return data.text ?? ''
}
