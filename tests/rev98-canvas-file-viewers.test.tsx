// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFilePreview, readZipBinaryEntry } from '../src/main/filePreview'
import { HoverPreview } from '../src/renderer/ui/HoverPreview'
import { clearPreviewCache } from '../src/renderer/ui/previewCache'
import { MAX_HOT_FILE_TABS, canSleepFileTab, idleFileTabsToSleep, overflowFileTabsToSleep } from '../src/renderer/viewport/activated'
import { handleBridgeRequest, pilotTabs } from '../src/renderer/viewport/bridgeHost'
import { FileTab } from '../src/renderer/viewport/FileTab'
import { buffers, savers, useTabs } from '../src/renderer/viewport/useTabs'
import { reportShown, reportViewState, setMediaPlaying, shownStatus, viewStateFor } from '../src/renderer/viewport/webviews'
import {
  archiveMediaUrl,
  decodeArchiveMediaUrl,
  deliveredFiles,
  isAudioExt,
  isEditableTextFile,
  isVideoExt,
  mediaMimeForExt,
  viewerFor
} from '../src/shared/canvasFiles'
import { tabLine, workstationTag } from '../src/shared/canvasPilot'
import { formatFileForAgent } from '../src/shared/fileObservation'

function makeZip(entries: Array<[string, string | Buffer]>): Buffer {
  const localParts: Buffer[] = []
  const cdParts: Buffer[] = []
  let offset = 0
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const comp = deflateRawSync(raw)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)
    lh.writeUInt16LE(8, 8)
    lh.writeUInt32LE(comp.length, 18)
    lh.writeUInt32LE(raw.length, 22)
    lh.writeUInt16LE(nameBuf.length, 26)
    localParts.push(lh, nameBuf, comp)

    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(8, 10)
    cd.writeUInt32LE(comp.length, 20)
    cd.writeUInt32LE(raw.length, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt32LE(offset, 42)
    cdParts.push(cd, nameBuf)
    offset += lh.length + nameBuf.length + comp.length
  }
  const cdBuf = Buffer.concat(cdParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...localParts, cdBuf, eocd])
}

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'hw-rev98-'))
  dirs.push(dir)
  return dir
}

beforeEach(() => {
  clearPreviewCache()
  useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {}, fresh: {}, rev: {}, owner: {}, warm: {} })
  ;(window as any).shell = { copy: vi.fn(async () => true) }
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('Rev 98: Extended Canvas file types, archive media URLs, and prompt-tag middle truncation', () => {
  it('routes extended image, video, audio, slide, sheet, docx, and archive formats cleanly with safe archiveMediaUrl guards', () => {
    expect(viewerFor('C:/out/board.pptx')).toBe('slides')
    expect(viewerFor('C:/out/budget.xlsx')).toBe('sheet')
    expect(viewerFor('C:/out/metrics.csv')).toBe('sheet')
    expect(viewerFor('C:/out/metrics.tsv')).toBe('sheet')
    expect(viewerFor('C:/out/proposal.docx')).toBe('docx')
    expect(viewerFor('C:/out/bundle.zip')).toBe('archive')
    expect(viewerFor('C:/out/demo.mov')).toBe('media')
    expect(viewerFor('C:/out/demo.mkv')).toBe('media')
    expect(viewerFor('C:/out/audio.flac')).toBe('media')
    expect(viewerFor('C:/out/voice.opus')).toBe('media')
    expect(viewerFor('C:/out/photo.jfif')).toBe('image')

    expect(isVideoExt('demo.mov')).toBe(true)
    expect(isVideoExt('demo.mkv')).toBe(true)
    expect(isAudioExt('track.flac')).toBe(true)
    expect(isAudioExt('note.opus')).toBe(true)
    expect(isEditableTextFile('C:/out/metrics.csv')).toBe(true)
    expect(isEditableTextFile('C:/out/model.xlsx')).toBe(false)
    expect(mediaMimeForExt('demo.mkv')).toBe('video/x-matroska')
    expect(mediaMimeForExt('audio.opus')).toBe('audio/opus')

    // All new types are recognized by MEDIA: delivery lines.
    expect(deliveredFiles('MEDIA:C:/out/deck.pptx\nMEDIA:C:/out/data.xlsx\nMEDIA:C:/out/clip.mov')).toEqual([
      'C:/out/deck.pptx',
      'C:/out/data.xlsx',
      'C:/out/clip.mov'
    ])

    // Archive media URL round-trip + positive security rejections.
    const url = archiveMediaUrl('C:\\My Docs\\Deck #1.pptx', 'ppt/media/image1.png', 2)
    expect(decodeArchiveMediaUrl(url)).toEqual({ path: 'C:/My Docs/Deck #1.pptx', entry: 'ppt/media/image1.png' })
    expect(decodeArchiveMediaUrl('hw-file://archive/C:/deck.pptx?entry=../secrets.txt')).toBeNull()
    expect(decodeArchiveMediaUrl('hw-file://archive/C:/deck.pptx?entry=ppt/slides/slide1.xml')).toBeNull()
    expect(decodeArchiveMediaUrl('hw-file://local/C:/deck.pptx?entry=ppt/media/image1.png')).toBeNull()
  })

  it('middle-truncates long file paths in tabLine so filename and extension (.pptx/.xlsx) stay visible, and appends viewNote', () => {
    const longPath = 'C:/Users/example/Documents/Projects/Q4-Planning/2026-12-18-preliminary-proposal/Acme-Quarterly-Board-Briefing.pptx'
    const line = tabLine({ id: 'f1', n: 20, kind: 'file', title: 'Acme-Quarterly-Board-Briefing.pptx', path: longPath, active: true, viewNote: 'slide 4/10' })
    expect(line).toContain('Acme-Quarterly-Board-Briefing.pptx')
    expect(line).toContain('(in view, slide 4/10)')
    expect(line.length).toBeLessThanOrEqual(165)

    // Minimal prompt tag stays within the 300-character budget.
    const tag = workstationTag([{ id: 'graph', n: 1, kind: 'graph', title: '', active: true }], [])
    expect(tag.length).toBeLessThanOrEqual(300)
  })
})

describe('Rev 98: Rich main-process document parsing (PPTX, multi-sheet XLSX, DOCX tables/images, ZIP central directory)', () => {
  it('parses PPTX presentation order, slide geometry, colors, tables, embedded images, speaker notes, and blocks unsafe archive reads', async () => {
    const dir = tempDir()
    const pptx = join(dir, 'board-deck.pptx')
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    writeFileSync(pptx, makeZip([
      ['ppt/presentation.xml', '<p:presentation xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>'],
      ['ppt/_rels/presentation.xml.rels', '<Relationships><Relationship Id="rId1" Type="slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="slide" Target="slides/slide2.xml"/></Relationships>'],
      ['ppt/slides/slide2.xml', '<p:sld xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="09283F"/></a:solidFill></p:bgPr></p:bg><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="635000" y="635000"/><a:ext cx="6350000" cy="1270000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:rPr sz="3200" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>Executive Cover</a:t></a:r></a:p></p:txBody></p:sp><p:pic><p:blipFill><a:blip r:embed="rIdImg"/></p:blipFill><p:spPr><a:xfrm><a:off x="7000000" y="500000"/><a:ext cx="2000000" cy="1500000"/></a:xfrm></p:spPr></p:pic></p:spTree></p:cSld></p:sld>'],
      ['ppt/slides/_rels/slide2.xml.rels', '<Relationships><Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/><Relationship Id="rIdNote" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide2.xml"/></Relationships>'],
      ['ppt/notesSlides/notesSlide2.xml', '<p:notes><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:t>Emphasize zero data egress.</a:t></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:t>1</a:t></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>'],
      ['ppt/slides/slide1.xml', '<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="500000" y="300000"/><a:ext cx="8000000" cy="600000"/></a:xfrm></p:spPr><p:txBody><a:p><a:t>Pricing</a:t></a:p></p:txBody></p:sp><p:graphicFrame><p:xfrm><a:off x="500000" y="1200000"/><a:ext cx="8000000" cy="2000000"/></p:xfrm><a:tbl><a:tr><a:tc><a:t>Phase</a:t></a:tc><a:tc><a:t>Monthly</a:t></a:tc></a:tr><a:tr><a:tc><a:t>Onboarding</a:t></a:tc><a:tc><a:t>$10,000</a:t></a:tc></a:tr></a:tbl></p:graphicFrame></p:spTree></p:cSld></p:sld>'],
      ['ppt/media/image1.png', pngBytes]
    ]))

    const full = await readFilePreview(pptx, 'full')
    expect(full.kind).toBe('pptx')
    expect(full.slideWidth).toBe(960)
    expect(full.slideHeight).toBe(540)
    expect(full.totalSlides).toBe(2)
    // Presentation order puts slide2 (rId2) first, slide1 (rId1) second!
    expect(full.slides?.[0].title).toBe('Executive Cover')
    expect(full.slides?.[0].bg).toBe('09283F')
    expect(full.slides?.[0].notes).toBe('Emphasize zero data egress.')
    expect(full.slides?.[0].images).toEqual(['ppt/media/image1.png'])
    expect(full.slides?.[0].elements?.length).toBe(2)
    expect(full.slides?.[1].title).toBe('Pricing')
    expect(full.slides?.[1].tables).toEqual([[['Phase', 'Monthly'], ['Onboarding', '$10,000']]])

    // Embedded asset reader returns PNG bytes and blocks traversal / non-image entries.
    const asset = await readZipBinaryEntry(pptx, 'ppt/media/image1.png')
    expect(asset?.mime).toBe('image/png')
    expect(asset?.buffer.equals(pngBytes)).toBe(true)
    expect(await readZipBinaryEntry(pptx, 'ppt/slides/slide1.xml')).toBeNull()
    expect(await readZipBinaryEntry(pptx, '../outside.png')).toBeNull()
  })

  it('parses multi-sheet XLSX workbooks, DOCX tables without duplicate paragraphs, and ZIP central directory without full read', async () => {
    const dir = tempDir()

    const xlsx = join(dir, 'model.xlsx')
    writeFileSync(xlsx, makeZip([
      ['xl/workbook.xml', '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Overview" r:id="rId1"/><sheet name="Pricing" r:id="rId2"/></sheets></workbook>'],
      ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Type="ws" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="ws" Target="worksheets/sheet2.xml"/></Relationships>'],
      ['xl/sharedStrings.xml', '<sst><si><t>Metric</t></si><si><t>Value</t></si><si><t>Tier</t></si><si><t>Active</t></si></sst>'],
      ['xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>ROI</t></is></c><c r="B2"><v>4.8</v></c></row></sheetData></worksheet>'],
      ['xl/worksheets/sheet2.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>2</v></c><c r="B1" t="s"><v>3</v></c></row><row r="2"><c r="A2" t="str"><v>Enterprise</v></c><c r="B2" t="b"><v>1</v></c></row></sheetData></worksheet>']
    ]))
    const book = await readFilePreview(xlsx, 'full')
    expect(book.kind).toBe('xlsx')
    expect(book.sheetNames).toEqual(['Overview', 'Pricing'])
    expect(book.sheets).toHaveLength(2)
    expect(book.sheets?.[1].name).toBe('Pricing')
    expect(book.sheets?.[1].rows).toEqual([['Tier', 'Active'], ['Enterprise', 'TRUE']])

    const docx = join(dir, 'scope.docx')
    writeFileSync(docx, makeZip([
      ['word/document.xml', '<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Scope</a:t></w:r><w:r><w:t>Scope</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Item</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Cost</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>Setup</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>$10k</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:t>Closing note.</w:t></w:r></w:p></w:body></w:document>']
    ]))
    const doc = await readFilePreview(docx, 'full')
    expect(doc.kind).toBe('docx')
    expect(doc.blocks?.filter(b => Boolean(b.table))).toHaveLength(1)
    expect(doc.blocks?.find(b => b.table)?.table).toEqual([['Item', 'Cost'], ['Setup', '$10k']])
    // Table cells must NOT duplicate as loose paragraph blocks.
    expect(doc.blocks?.some(b => b.text === 'Setup')).toBe(false)
    expect(doc.blocks?.some(b => b.text === 'Closing note.')).toBe(true)

    const zip = join(dir, 'deliverables.zip')
    writeFileSync(zip, makeZip([
      ['docs/readme.txt', 'hello world'],
      ['data/report.csv', 'a,b\n1,2\n']
    ]))
    const arch = await readFilePreview(zip, 'full')
    expect(arch.kind).toBe('archive')
    expect(arch.totalEntries).toBe(2)
    expect(arch.entries?.map(e => e.name)).toEqual(['docs/readme.txt', 'data/report.csv'])
  })
})

describe('Rev 98: Canvas viewers, rich HoverPreview, bridge observation, and file-tab memory sleeping', () => {
  it('renders PPTX SlidesView with slide navigation, Outline mode, and live viewState reported to canvas read', async () => {
    const pptxData = {
      kind: 'pptx' as const,
      name: 'Board.pptx',
      ext: 'pptx',
      size: 120_000,
      mtimeMs: Date.now(),
      totalSlides: 2,
      slideWidth: 960,
      slideHeight: 540,
      slides: [
        { index: 1, title: 'Cover Slide', lines: ['Acme Corp'], notes: 'Welcome everyone.' },
        { index: 2, title: 'Pricing Model', lines: ['$10,000 onboarding'], tables: [[['Phase', 'Fee'], ['Phase 1', '$10k']]], notes: 'Highlight managed option.' }
      ]
    }
    const preview = vi.fn(async () => pptxData)
    ;(window as any).files = { preview, reveal: vi.fn(), saveCopy: vi.fn(), openExternal: vi.fn() }

    useTabs.setState({
      tabs: [{ id: 'graph', kind: 'graph' }, { id: 'f-pptx', kind: 'file', path: 'C:/out/Board.pptx' }],
      active: 'f-pptx'
    } as never)

    render(<FileTab tab={{ id: 'f-pptx', kind: 'file', path: 'C:/out/Board.pptx' }} active />)
    await waitFor(() => expect(screen.getAllByText('Cover Slide').length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expect(shownStatus('f-pptx')).toContain('slide 1 of 2')) // reported in an effect after the slide is drawn
    expect(viewStateFor('f-pptx')?.note).toBe('slide 1/2')

    // Step to slide 2 -> live viewState + pilotTabs + canvas read reflect Slide 2 [IN VIEW]!
    fireEvent.click(screen.getByRole('button', { name: 'Next slide' }))
    await waitFor(() => expect(viewStateFor('f-pptx')?.activeSlide).toBe(2))
    expect(pilotTabs().find(t => t.id === 'f-pptx')?.viewNote).toBe('slide 2/2')

    const readRes = await handleBridgeRequest({ id: 'b1', action: 'read', args: { tab: 'f-pptx' } }) as any
    expect(readRes.viewer).toBe('slides')
    expect(readRes.activeSlide).toBe(2)
    expect(readRes.text).toContain('Currently viewing in canvas: Slide 2 of 2')
    expect(readRes.text).toContain('## Slide 2: Pricing Model [IN VIEW]')
    expect(readRes.text).toContain('Notes: Highlight managed option.')

    // Outline view shows all slides at once.
    fireEvent.click(screen.getByRole('button', { name: 'Outline' }))
    expect(document.querySelector('[data-slides-outline]')).not.toBeNull()
  })

  it('renders SheetView for XLSX with multi-sheet switching, filtering, cell inspector, and bridge read observation', async () => {
    const xlsxData = {
      kind: 'xlsx' as const,
      name: 'Budget.xlsx',
      ext: 'xlsx',
      size: 24_000,
      mtimeMs: Date.now(),
      sheetName: 'Summary',
      sheetNames: ['Summary', 'Q4'],
      sheets: [
        { name: 'Summary', rows: [['Region', 'Revenue'], ['North', '120'], ['South', '90']], totalRows: 3, totalCols: 2 },
        { name: 'Q4', rows: [['Month', 'Target'], ['Oct', '40'], ['Dec', '65']], totalRows: 3, totalCols: 2 }
      ],
      rows: [['Region', 'Revenue'], ['North', '120'], ['South', '90']],
      totalRows: 3,
      totalCols: 2
    }
    ;(window as any).files = { preview: vi.fn(async () => xlsxData), reveal: vi.fn(), saveCopy: vi.fn(), openExternal: vi.fn() }
    useTabs.setState({
      tabs: [{ id: 'graph', kind: 'graph' }, { id: 'f-xlsx', kind: 'file', path: 'C:/out/Budget.xlsx' }],
      active: 'f-xlsx'
    } as never)

    render(<FileTab tab={{ id: 'f-xlsx', kind: 'file', path: 'C:/out/Budget.xlsx' }} active />)
    await waitFor(() => expect(screen.getByText('North')).toBeTruthy())
    expect(viewStateFor('f-xlsx')?.activeSheet).toBe('Summary')

    // Switch to Q4 sheet and verify cell inspector + bridge read follow active sheet.
    fireEvent.click(screen.getByRole('button', { name: /Q4/ }))
    await waitFor(() => expect(screen.getByText('Oct')).toBeTruthy())
    expect(viewStateFor('f-xlsx')?.activeSheet).toBe('Q4')

    fireEvent.click(screen.getByText('65'))
    expect(document.querySelector('[data-cell-inspector]')?.textContent).toContain('B3')

    const readRes = await handleBridgeRequest({ id: 'b2', action: 'read', args: { tab: 'f-xlsx' } }) as any
    expect(readRes.activeSheet).toBe('Q4')
    expect(readRes.sheetNames).toEqual(['Summary', 'Q4'])
    expect(readRes.text).toContain('## Sheet: Q4 [IN VIEW]')
  })

  it('blocks credentials-named non-text files inside Hermes home over bridge read and allows canvas save on editable CSV tabs', async () => {
    ;(window as any).files = {
      preview: vi.fn(async () => ({ kind: 'xlsx' as const, name: 'credentials.xlsx', ext: 'xlsx', size: 100, mtimeMs: 1, hermesOwned: true, rows: [['k', 'v']] }))
    }
    useTabs.setState({
      tabs: [
        { id: 'graph', kind: 'graph' },
        { id: 'f-cred', kind: 'file', path: 'C:/Users/example/AppData/Local/hermes/credentials.xlsx' },
        { id: 'f-csv', kind: 'file', path: 'C:/out/table.csv' }
      ],
      active: 'f-cred',
      dirty: { 'f-csv': true }
    } as never)

    await expect(handleBridgeRequest({ id: 'b3', action: 'read', args: { tab: 'f-cred' } })).rejects.toThrow(/credentials/)

    // Editable CSV in Source mode supports dirty read & `canvas save`.
    buffers.set('f-csv', () => 'a,b\n1,2\n')
    const saveSpy = vi.fn(async () => true)
    savers.set('f-csv', saveSpy)
    const csvRead = await handleBridgeRequest({ id: 'b4', action: 'read', args: { tab: 'f-csv' } }) as any
    expect(csvRead.text).toBe('a,b\n1,2\n')
    expect(csvRead.dirty).toBe(true)
    const csvSave = await handleBridgeRequest({ id: 'b5', action: 'act', args: { tab: 'f-csv', action: 'save' } }) as any
    expect(csvSave).toEqual({ saved: true })
    expect(saveSpy).toHaveBeenCalledTimes(1)
    buffers.delete('f-csv')
    savers.delete('f-csv')
  })

  it('loads rich HoverPreview for non-image files on hover, caches hits, and cancels cleanly on quick mouse leave', async () => {
    vi.useFakeTimers()
    const previewFn = vi.fn(async () => ({
      kind: 'csv' as const,
      name: 'sales.csv',
      ext: 'csv',
      size: 512,
      mtimeMs: Date.now(),
      rows: [['Quarter', 'ARR'], ['Q1', '$250k']],
      totalRows: 2,
      totalCols: 2
    }))
    ;(window as any).files = { preview: previewFn }

    const { container } = render(
      <HoverPreview filePath="C:/out/sales.csv" title="sales.csv" detail="Click to open in canvas">
        <button type="button">sales.csv</button>
      </HoverPreview>
    )
    const anchor = container.querySelector('[data-preview-anchor]')!

    // Quick sweep across chip (< 260 ms) never hits disk!
    fireEvent.mouseEnter(anchor)
    await act(async () => { vi.advanceTimersByTime(100) })
    fireEvent.mouseLeave(anchor)
    await act(async () => { vi.advanceTimersByTime(300) })
    expect(previewFn).not.toHaveBeenCalled()

    // Sustained hover loads CSV table inside glass hover preview.
    fireEvent.mouseEnter(anchor)
    await act(async () => { vi.advanceTimersByTime(300) })
    await act(async () => { await Promise.resolve() })
    expect(previewFn).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-hover-preview]')?.textContent).toContain('$250k')

    // Second hover hits shared LRU cache with zero extra IPC calls.
    fireEvent.mouseLeave(anchor)
    fireEvent.mouseEnter(anchor)
    expect(previewFn).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-hover-preview]')?.textContent).toContain('$250k')
  })

  it('sleeps idle & LRU overflow clean file tabs while protecting active, dirty, piloted, and playing media file tabs', () => {
    expect(MAX_HOT_FILE_TABS).toBe(6)
    const tabs = Array.from({ length: 8 }, (_, i) => ({ id: `f${i + 1}`, kind: 'file' }))
    const mounted = new Set(tabs.map(t => t.id))
    const lastActiveAt: Record<string, number> = {
      f1: 100, f2: 200, f3: 300, f4: 400, f5: 500, f6: 600, f7: 700, f8: 800
    }
    setMediaPlaying('f2', true)
    const guard = {
      active: 'f8',
      isDirty: (id: string) => id === 'f1',
      isPlaying: (id: string) => id === 'f2',
      isPiloted: (id: string) => id === 'f3'
    }
    expect(canSleepFileTab(tabs[0], guard)).toBe(false) // dirty
    expect(canSleepFileTab(tabs[1], guard)).toBe(false) // playing
    expect(canSleepFileTab(tabs[2], guard)).toBe(false) // piloted
    expect(canSleepFileTab(tabs[7], guard)).toBe(false) // active
    expect(canSleepFileTab(tabs[3], guard)).toBe(true)

    // 8 mounted file tabs exceed MAX_HOT_FILE_TABS=6 by 2 -> evict oldest clean tabs (f4, f5).
    expect(overflowFileTabsToSleep(tabs, id => mounted.has(id), lastActiveAt, MAX_HOT_FILE_TABS, guard)).toEqual(['f4', 'f5'])

    // Idle sweep evicts clean tabs idle >= 12 min while sparing dirty/playing/piloted/active.
    expect(idleFileTabsToSleep(tabs, id => mounted.has(id), lastActiveAt, 100 + 12 * 60_000 + 500, 12 * 60_000, guard)).toEqual(['f4', 'f5', 'f6'])
    setMediaPlaying('f2', false)
    reportShown('f-pptx', null)
    reportViewState('f-pptx', null)
  })

  it('formats image, video, and PDF observation hints with exact path and dimensions/duration for agent canvas read', () => {
    const imgObs = formatFileForAgent('C:/out/chart.png', 'image', { kind: 'image', name: 'chart.png', ext: 'png', size: 2048, mtimeMs: 1 }, { width: 1200, height: 800 })
    expect(imgObs).toContain('1200 x 800 px')
    expect(imgObs).toContain('vision_analyze')

    const vidObs = formatFileForAgent('C:/out/demo.mp4', 'media', { kind: 'video', name: 'demo.mp4', ext: 'mp4', size: 5_000_000, mtimeMs: 1 }, { width: 1920, height: 1080, duration: 42 })
    expect(vidObs).toContain('1920 x 1080')
    expect(vidObs).toContain('42s')
    expect(vidObs).toContain('video_analyze')

    const pdfObs = formatFileForAgent('C:/out/brief.pdf', 'pdf', { kind: 'pdf', name: 'brief.pdf', ext: 'pdf', size: 300_000, mtimeMs: 1 })
    expect(pdfObs).toContain('read_file')
  })
})
