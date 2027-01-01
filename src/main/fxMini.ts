import { open, realpath, stat } from 'node:fs/promises'
import { ARCHIVE_MEDIA_ENTRY_RE, extension, viewerFor } from '../shared/canvasFiles'
import { type FxMini, isSecret, kindOf, type MiniBlock, type MiniCell, type MiniRun } from '../shared/explorer'
import type { SlidePreview } from '../shared/fileObservation'
import { decodeXml, maxZip, parseRels, readFilePreview, readOfficeParts, readZipEntries, scanWordBodyBlocks, scanXmlChildren } from './filePreview'
import { looksBinary } from './files'

/** What a file's tile shows when Windows has no picture of it: the first page of a Word file with its own sizes, colours,
 *  tables and pictures, the first slide, the top of a table, of a text or of an archive's list. Only the start is read. */

const HEAD = 6 * 1024
const MAX_BODY = 300_000 // characters of a Word file's text: far more than its first page, far less than a whole book
const MAX_BLOCKS = 60

// Keys and passwords, by their shape. The last two are for notes, tables and settings only: source code names passwords without holding any.
// A value left to fill in (`<PASSWORD>`, `${KEY}`, `your-key`) is no secret, nor is a heading (`Secrets: Supabase`).
const KEYS = /\b(sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|eyJ[\w-]{15,}\.eyJ[\w-]{10,})|-----BEGIN [A-Z ]*PRIVATE KEY|:\/\/[^\s:@/]{1,64}:(?!<|\$\{|\{\{)[^\s@/]{3,128}@/
const NAMED = /(api[-_ ]?key|passw(or)?d|\bpwd|passphrase|secret(?!s\b)[\w-]{0,40}|token)["']?\s{0,9}[:=]\s{0,9}["']?(?!<|\$\{|\{\{|your)[^\s"']{6,}/i
const PASSWORD_COLUMN = /(^|[,;\t|]|\| )"?(login_|user_?)?passw(or)?ds?"? ?([,;\t|]|\r?$)|[,;] "?passw(or)?ds?"? ?\r?$/im
export const readsLikeSecrets = (text: string, code = false): boolean => KEYS.test(text) || (!code && (NAMED.test(text.replace(/[*`]|__/g, '')) || PASSWORD_COLUMN.test(text)))

// ---- Word ----

const attr = (tag: string | undefined, name: string): string | undefined => (tag ? new RegExp(`\\bw:${name}="([^"]*)"`).exec(tag)?.[1] : undefined)
const tagOf = (xml: string, name: string): string | undefined => new RegExp(`<w:${name}(?=[\\s/>])[^>]*>`).exec(xml)?.[0]
/** A length in points. Word writes a bare number in its own unit (`per` of them make a point); other programs may name one ("4.3mm"). */
function points(raw: string | undefined, per: number): number | undefined {
  const m = /^(-?\d+(?:\.\d+)?)(mm|cm|in|pt|pc|pi)?$/.exec(raw ?? '')
  if (!m) return undefined
  const n = Number(m[1])
  return m[2] ? n * { mm: 72 / 25.4, cm: 720 / 25.4, in: 72, pt: 1, pc: 12, pi: 12 }[m[2] as 'mm'] : n / per
}
const colour = (raw: string | undefined): string | undefined => (raw && /^[0-9A-Fa-f]{6}$/.test(raw) ? raw : undefined)
const onOff = (xml: string, name: string): boolean | undefined => { const tag = tagOf(xml, name); return tag ? !/w:val="(0|false|none|off)"/.test(tag) : undefined }
const child = (xml: string, name: string): string => new RegExp(`<w:${name}(?:\\s[^>]*)?>([\\s\\S]*?)</w:${name}>`).exec(xml)?.[1] ?? ''
const clean = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T

interface Look { size?: number; bold?: boolean; italic?: boolean; color?: string; caps?: boolean; align?: string; fill?: string; before?: number; after?: number; line?: number; indent?: number }
const runLook = (rPr: string): Look => clean({ size: points(attr(tagOf(rPr, 'sz'), 'val'), 2), bold: onOff(rPr, 'b'), italic: onOff(rPr, 'i'), caps: onOff(rPr, 'caps'), color: colour(attr(tagOf(rPr, 'color'), 'val')) })
function paraLook(pPr: string): Look {
  const spacing = tagOf(pPr, 'spacing'), ind = tagOf(pPr, 'ind'), line = Number(attr(spacing, 'line')), rule = attr(spacing, 'lineRule')
  return clean({
    align: attr(tagOf(pPr, 'jc'), 'val'), fill: colour(attr(tagOf(pPr, 'shd'), 'fill')), before: points(attr(spacing, 'before'), 20), after: points(attr(spacing, 'after'), 20),
    line: line > 0 ? (rule === 'exact' || rule === 'atLeast' ? Math.max(4, line / 20) : line / 240) : undefined, indent: points(attr(ind, 'left') ?? attr(ind, 'start'), 20)
  })
}
/** The styles of the file, each with what it is based on worked in. */
function stylesOf(xml: string): { base: Look; of(id: string | undefined): Look; serif: boolean } {
  const defaults = child(xml, 'docDefaults'), own = new Map<string, { on?: string; look: Look }>()
  let normal = '', plain = ''
  for (const m of xml.matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
    const id = attr(m[1], 'styleId')
    if (!id || attr(m[1], 'type') !== 'paragraph') continue
    if (attr(m[1], 'default') === '1') { normal = id; plain = m[2] }
    const pPr = child(m[2], 'pPr')
    own.set(id, { on: attr(tagOf(m[2], 'basedOn'), 'val'), look: { ...paraLook(pPr), ...runLook(child(m[2].replace(/<w:pPr>[\s\S]*?<\/w:pPr>/, ''), 'rPr')) } })
  }
  const base = { ...paraLook(child(defaults, 'pPrDefault')), ...runLook(child(defaults, 'rPrDefault')) }
  const of = (id: string | undefined): Look => {
    const chain: Look[] = []
    for (let at = id && own.has(id) ? id : normal, n = 0; at && n < 12; at = own.get(at)?.on ?? '', n += 1) chain.unshift(own.get(at)?.look ?? {})
    return Object.assign({}, base, ...chain)
  }
  return { base, of, serif: /(Times|Georgia|Cambria|Garamond|Palatino|Book Antiqua|Century|Baskerville)/i.test(tagOf(plain, 'rFonts') ?? tagOf(defaults, 'rFonts') ?? '') }
}
const sideOf = (raw: string | undefined): 'center' | 'right' | undefined => (raw === 'center' ? 'center' : raw === 'right' || raw === 'end' ? 'right' : undefined)

/** The first page of a Word file, or null when nothing is on it. */
export function wordPage(documentXml: string, stylesXml: string, relsXml: string | undefined): FxMini | null {
  const start = /<w:body\b[^>]*>/.exec(documentXml)
  if (!start) return null
  const styles = stylesOf(stylesXml), rels = parseRels(relsXml, 'word/')
  const body = documentXml.slice(start.index + start[0].length, start.index + start[0].length + MAX_BODY).replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, '') // the same text a second time, for old programs
  // The last section's page: most files have one, and the first page of the rest is nearly always the same size.
  const section = documentXml.slice(documentXml.lastIndexOf('<w:sectPr')), size = tagOf(section, 'pgSz'), margin = tagOf(section, 'pgMar')
  const within = (n: number | undefined, usual: number, least: number, most: number) => (n && n >= least && n <= most ? n : usual)
  const width = within(points(attr(size, 'w'), 20), 612, 200, 3000), height = within(points(attr(size, 'h'), 20), 792, 200, 3000)
  const side = (name: string) => Math.min(width / 3, Math.max(0, Math.abs(points(attr(margin, name), 20) ?? 72)))
  let left = MAX_BLOCKS, over = false

  const blocksOf = (xml: string, top: boolean): MiniBlock[] => {
    const out: MiniBlock[] = []
    for (const span of scanWordBodyBlocks(xml).blocks) {
      if (over || left <= 0) break
      left -= 1
      if (span.kind === 'tbl') { const table = tableOf(span.inner); if (table) out.push(table); continue }
      const pPr = child(span.inner, 'pPr'), look: Look = { ...styles.of(attr(tagOf(pPr, 'pStyle'), 'val')), ...paraLook(pPr) }
      if (top && out.length && (onOff(pPr, 'pageBreakBefore') || /<w:lastRenderedPageBreak/.test(span.inner.slice(0, span.inner.indexOf('<w:t') + 1)))) { over = true; break }
      const align = sideOf(look.align), runs: MiniRun[] = []
      for (const r of scanXmlChildren(span.inner.replace(/<w:pPr>[\s\S]*?<\/w:pPr>/, ''), 'w:r')) {
        const mine: Look = { ...look, ...runLook(child(r.inner, 'rPr')) }
        for (const p of r.inner.matchAll(/<w:drawing>([\s\S]*?)<\/w:drawing>/g)) {
          const box = /<wp:extent\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/.exec(p[1]), entry = rels.get(/<a:blip\b[^>]*r:embed="([^"]+)"/.exec(p[1])?.[1] ?? '')?.target
          if (box && entry && ARCHIVE_MEDIA_ENTRY_RE.test(entry)) out.push(clean({ kind: 'picture' as const, entry, width: Number(box[1]) / 12700, height: Number(box[2]) / 12700, align }))
        }
        let text = ''
        for (const t of r.inner.replace(/<w:drawing>[\s\S]*?<\/w:drawing>/g, '').matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(tab|br|cr)\b([^>]*)>/g)) {
          if (t[2] && /w:type="page"/.test(t[3])) { if (top && (out.length || runs.length || text)) { over = true; break } } else text += t[2] === 'tab' ? '    ' : t[2] ? '\n' : decodeXml(t[1] ?? '')
        }
        if (text) runs.push(clean({ text: mine.caps ? text.toUpperCase() : text, size: mine.size ?? 10, bold: mine.bold || undefined, italic: mine.italic || undefined, color: mine.color }))
        if (over) break
      }
      // A line with nothing on it still takes its place.
      out.push(clean({ kind: 'text' as const, runs: runs.length ? runs : [{ text: ' ', size: runLook(child(pPr, 'rPr')).size ?? look.size ?? 10 }], align, fill: look.fill, before: look.before ?? 0, after: look.after ?? 0, indent: Math.min(width / 3, Math.max(0, look.indent ?? 0)), line: look.line ?? 1, list: /<w:numPr\b/.test(pPr) || undefined }))
      if (top && /<w:sectPr\b/.test(pPr) && !/<w:type w:val="continuous"/.test(pPr)) over = true
    }
    return out
  }
  const tableOf = (xml: string): MiniBlock | null => {
    const about = child(xml, 'tblPr'), grid = [...child(xml, 'tblGrid').matchAll(/<w:gridCol\b[^>]*>/g)].map(m => points(attr(m[0], 'w'), 20) ?? 0)
    const pads = (mar: string, usual: [number, number, number, number]) => (['top', 'right', 'bottom', 'left'].map((name, i) => points(attr(tagOf(mar, name), 'w'), 20) ?? usual[i]) as [number, number, number, number])
    const usual = pads(child(about, 'tblCellMar'), [0, 5.4, 0, 5.4])
    const edges = child(about, 'tblBorders'), lines = edges ? /w:val="(?!nil|none)\w+"/.test(edges) : /<w:tblStyle\b[^>]*Grid/.test(about) || /<w:tcBorders>[\s\S]*?w:val="(?!nil|none)\w+"/.test(xml)
    const rows = scanXmlChildren(xml, 'w:tr').slice(0, 40).map(tr => {
      if (left <= 0) return { height: 0, cells: [] }
      let at = 0
      const cells: MiniCell[] = scanXmlChildren(tr.inner, 'w:tc').slice(0, 20).map(tc => {
        const tcPr = child(tc.inner, 'tcPr'), span = Math.max(1, Number(attr(tagOf(tcPr, 'gridSpan'), 'val')) || 1)
        const own = grid.slice(at, at + span).reduce((a, b) => a + b, 0)
        at += span
        return clean({ width: own || points(attr(tagOf(tcPr, 'tcW'), 'w'), 20) || 60, fill: colour(attr(tagOf(tcPr, 'shd'), 'fill')), pad: pads(child(tcPr, 'tcMar'), usual), middle: attr(tagOf(tcPr, 'vAlign'), 'val') === 'center' || undefined, blocks: blocksOf(tc.inner.replace(/<w:tcPr>[\s\S]*?<\/w:tcPr>/, ''), false) })
      })
      return { height: points(attr(tagOf(child(tr.inner, 'trPr'), 'trHeight'), 'val'), 20) ?? 0, cells }
    }).filter(r => r.cells.length)
    return rows.length ? clean({ kind: 'table' as const, lines, align: sideOf(attr(tagOf(about, 'jc'), 'val')), rows }) : null
  }
  const blocks = blocksOf(body, true)
  const said = (list: MiniBlock[]): boolean => list.some(b => b.kind === 'picture' || (b.kind === 'text' ? b.runs.some(r => r.text.trim()) : b.rows.some(r => r.cells.some(c => said(c.blocks)))))
  if (!said(blocks)) return null
  return clean({ kind: 'page' as const, width, height, pad: [side('top'), side('right'), side('bottom'), side('left')] as [number, number, number, number], fill: colour(attr(tagOf(documentXml.slice(0, start.index), 'background'), 'color')), serif: styles.serif || undefined, blocks })
}
const textIn = (blocks: MiniBlock[]): string => blocks.map(b => (b.kind === 'text' ? b.runs.map(r => r.text).join('') : b.kind === 'table' ? b.rows.map(r => r.cells.map(c => textIn(c.blocks)).join('\t')).join('\n') : '')).join('\n')

const slideText = (s: SlidePreview): string => [s.title, ...s.lines, ...(s.tables ?? []).flat().map(r => r.join('\t')), ...(s.elements ?? []).flatMap(e => [...(e.paragraphs ?? []).map(p => p.text), ...(e.rows ?? []).map(r => r.join('\t'))])].join('\n')

// ---- text ----

/** Markdown and plain text as a page: headings large, list items marked, no markup. */
export function textPage(text: string, markdown: boolean): FxMini | null {
  const blocks: MiniBlock[] = []
  let source = text.replace(/\r\n?/g, '\n')
  if (markdown) source = source.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/<!--[\s\S]*?-->/g, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<\/?[a-z][^>]*>/gi, '').replace(/^```.*$/gm, '')
  for (const line of source.split('\n')) {
    if (blocks.length >= MAX_BLOCKS) break
    const head = markdown ? /^(#{1,6})\s+(.*)/.exec(line) : null, item = markdown ? /^\s*(?:[-*+]|\d+[.)])\s+(.*)/.exec(line) : null
    const said = (head?.[2] ?? item?.[1] ?? line).replace(markdown ? /\*\*|__|`|^>\s?/g : /\t/g, markdown ? '' : '    ').trimEnd()
    if (!said.trim() && (markdown || !blocks.length)) continue
    const size = head ? [21, 17, 14, 13, 12, 12][head[1].length - 1] : 12
    blocks.push(clean({ kind: 'text' as const, runs: [clean({ text: said || ' ', size, bold: head ? true : undefined })], before: head ? 6 : 0, after: markdown ? 5 : 0, indent: 0, line: 1.3, list: item ? true : undefined }))
  }
  return blocks.length ? { kind: 'page', width: 250, height: 324, pad: [18, 16, 12, 18], blocks } : null
}

async function head(real: string): Promise<string | null> {
  const fh = await open(real, 'r')
  try {
    const buf = Buffer.alloc(HEAD), { bytesRead } = await fh.read(buf, 0, HEAD, 0)
    const got = buf.subarray(0, bytesRead)
    return !bytesRead || looksBinary(got) ? null : got.toString('utf8').replace(/^\uFEFF/, '').replace(/\uFFFD$/, '')
  } finally { await fh.close() }
}

export async function miniOf(path: string): Promise<FxMini | null> {
  if (isSecret(path)) return null
  const real = await realpath(path)
  if (/^[\\/]{2}/.test(real) || isSecret(real)) return null
  const info = await stat(real), ext = extension(path), viewer = viewerFor(path)
  if (!info.isFile() || !info.size) return null
  if (viewer === 'docx') {
    if (info.size > maxZip(ext)) return null
    const parts = readZipEntries(await readOfficeParts(real, info.size, /^word\/(?:document\.xml|styles\.xml|_rels\/document\.xml\.rels)$/), () => true, 12 * 1024 * 1024)
    const page = wordPage(parts.get('word/document.xml') ?? '', parts.get('word/styles.xml') ?? '', parts.get('word/_rels/document.xml.rels'))
    return page?.kind === 'page' && !readsLikeSecrets(textIn(page.blocks)) ? page : null
  }
  if (viewer === 'slides' || viewer === 'sheet' || viewer === 'archive') {
    const data = await readFilePreview(path)
    const first = data.slides?.[0]
    if (data.kind === 'pptx') return first && !readsLikeSecrets(slideText(first)) ? { kind: 'slide', width: data.slideWidth ?? 960, height: data.slideHeight ?? 540, slide: first } : null
    if (data.kind === 'archive') return data.entries?.length ? { kind: 'names', names: data.entries.filter(e => !e.dir).slice(0, 14).map(e => e.name), total: data.totalEntries ?? data.entries.length } : null
    const rows = (data.rows ?? []).slice(0, 24).map(r => r.slice(0, 8).map(c => c.slice(0, 40)))
    return rows.length && !readsLikeSecrets(rows.map(r => r.join('\t')).join('\n')) ? { kind: 'grid', rows } : null
  }
  if ((viewer !== 'text' && viewer !== 'page') || ext === 'rtf') return null // RTF is markup all through
  const text = await head(real), code = kindOf({ ext }) === 'code'
  if (!text?.trim() || readsLikeSecrets(text, code && !/^(json|jsonl|ya?ml|toml|xml|ipynb|ps1|bat|sh)$/.test(ext))) return null
  return ['md', 'markdown', 'mdx', 'txt', 'log'].includes(ext) ? textPage(text, ext.startsWith('m')) : { kind: 'code', text: text.split(/\r?\n/).slice(0, 48).map(l => l.slice(0, 110)).join('\n') }
}
