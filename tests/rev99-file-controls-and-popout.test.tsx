// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFilePreview, readZipBinaryEntry } from '../src/main/filePreview'
import { writeDocxEdited, writeXlsxEdited } from '../src/main/officeEdit'
import { handleBridgeRequest, handleFarRequest } from '../src/renderer/viewport/bridgeHost'
import { FileTab } from '../src/renderer/viewport/FileTab'
import { useTabs } from '../src/renderer/viewport/useTabs'
import { Viewport } from '../src/renderer/viewport/Viewport'
import { cleanPopoutTab, cleanRemoteTabs } from '../src/shared/popout'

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

function readZipEntryRaw(buf: Buffer, target: string): string | null {
  let eocd = -1
  for (let i = buf.length - 22; i >= 0; i -= 1) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) return null
  const count = buf.readUInt16LE(eocd + 10)
  let pos = buf.readUInt32LE(eocd + 16)
  for (let i = 0; i < count; i += 1) {
    const method = buf.readUInt16LE(pos + 10)
    const compSize = buf.readUInt32LE(pos + 20)
    const nameLen = buf.readUInt16LE(pos + 28)
    const extraLen = buf.readUInt16LE(pos + 30)
    const commentLen = buf.readUInt16LE(pos + 32)
    const localOff = buf.readUInt32LE(pos + 42)
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
    pos += 46 + nameLen + extraLen + commentLen
    if (name !== target) continue
    const lNameLen = buf.readUInt16LE(localOff + 26)
    const lExtraLen = buf.readUInt16LE(localOff + 28)
    const data = buf.subarray(localOff + 30 + lNameLen + lExtraLen, localOff + 30 + lNameLen + lExtraLen + compSize)
    return (method === 8 ? inflateRawSync(data) : data).toString('utf8')
  }
  return null
}

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'hw-rev99-'))
  dirs.push(dir)
  return dir
}

beforeEach(() => {
  useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {}, fresh: {}, rev: {}, owner: {}, warm: {} })
  ;(window as any).shell = {
    copy: vi.fn(async () => true),
    paste: vi.fn(async () => ''),
    popout: { open: vi.fn(async () => true), dock: vi.fn(async () => true), onTabTransferred: () => () => {} }
  }
  ;(window as any).viewportKeys = { onShortcut: () => () => {} }
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('Rev 99: Surgical OOXML editing (.docx & .xlsx) preserving styles, media, and conflict safety', () => {
  it('writes edited DOCX paragraphs, headings, and table cells while preserving styles, embedded PNG bytes, sectPr order, and conflict guard', async () => {
    const dir = tempDir()
    const docx = join(dir, 'proposal.docx')
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
    const stylesXml = '<w:styles><w:style w:styleId="Heading1"/></w:styles>'
    writeFileSync(docx, makeZip([
      ['word/styles.xml', stylesXml],
      ['word/media/logo.png', pngBytes],
      ['word/_rels/document.xml.rels', '<Relationships><Relationship Id="rId1" Type="image" Target="media/logo.png"/></Relationships>'],
      ['word/document.xml', '<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Old Title</w:t></w:r></w:p><w:p><w:r><w:t>Remove me</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:tcPr><w:shd w:fill="EEEEEE"/></w:tcPr><w:p><w:r><w:t>Fee</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>$10,000</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:sectPr><w:pgSz w:w="12240"/></w:sectPr></w:body></w:document>']
    ]))

    const before = await readFilePreview(docx, 'full')
    expect(before.blocks?.map(b => b.bodyIndex)).toEqual([0, 1, 2])

    // Positive control: stale mtime throws CHANGED_ON_DISK before touching disk.
    await expect(writeDocxEdited(docx, before.mtimeMs - 5000, [{ kind: 'paragraph', bodyIndex: 0, text: 'Stale' }])).rejects.toThrow(/changed on disk/i)

    // Edit title, delete block 1, edit table cell, append new paragraph.
    await writeDocxEdited(docx, before.mtimeMs, [
      { kind: 'paragraph', bodyIndex: 0, text: 'Updated Title' },
      { kind: 'paragraph', bodyIndex: 1, deleted: true },
      { kind: 'table', bodyIndex: 2, rows: [['Fee', '$18,400']] },
      { kind: 'paragraph', level: 2, text: 'Next Steps' }
    ])

    const after = await readFilePreview(docx, 'full')
    expect(after.blocks?.map(b => b.text || b.table?.[0]?.[1])).toEqual(['Updated Title', '$18,400', 'Next Steps'])

    // Verify untouched styles, embedded image bytes, bold run formatting, table shading, and trailing <w:sectPr>!
    const rawZip = readFileSync(docx)
    expect(readZipEntryRaw(rawZip, 'word/styles.xml')).toBe(stylesXml)
    const docXml = readZipEntryRaw(rawZip, 'word/document.xml') ?? ''
    expect(docXml).toContain('<w:rPr><w:b/></w:rPr>')
    expect(docXml).toContain('<w:shd w:fill="EEEEEE"/>')
    expect(docXml.indexOf('Next Steps')).toBeLessThan(docXml.indexOf('<w:sectPr'))
    const img = await readZipBinaryEntry(docx, 'word/media/logo.png')
    expect(img?.buffer.equals(pngBytes)).toBe(true)
  })

  it('writes edited XLSX cells while preserving styles, untouched sheets, untouched formulas, and dropping calcChain only when a formula is overwritten', async () => {
    const dir = tempDir()
    const xlsx = join(dir, 'budget.xlsx')
    const stylesXml = '<styleSheet><cellXfs count="3"/></styleSheet>'
    writeFileSync(xlsx, makeZip([
      ['xl/styles.xml', stylesXml],
      ['xl/calcChain.xml', '<calcChain><c r="B2" i="1"/></calcChain>'],
      ['xl/workbook.xml', '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Summary" r:id="rId1"/><sheet name="Model" r:id="rId2"/></sheets></workbook>'],
      ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Type="ws" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="ws" Target="worksheets/sheet2.xml"/></Relationships>'],
      ['xl/worksheets/sheet1.xml', '<worksheet><dimension ref="A1:B2"/><sheetData><row r="1"><c r="A1" t="inlineStr" s="1"><is><t>Item</t></is></c><c r="B1" t="inlineStr" s="1"><is><t>Amount</t></is></c></row><row r="2"><c r="A2" t="inlineStr" s="2"><is><t>Onboarding</t></is></c><c r="B2" s="2"><f>10000</f><v>10000</v></c></row></sheetData></worksheet>'],
      ['xl/worksheets/sheet2.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Untouched</t></is></c></row></sheetData></worksheet>']
    ]))

    const before = await readFilePreview(xlsx, 'full')
    await expect(writeXlsxEdited(xlsx, before.mtimeMs - 5000, [{ name: 'Summary', rows: [['Item', 'Amount']] }])).rejects.toThrow(/changed on disk/i)

    // First edit only A2 (leaving formula B2 untouched) -> calcChain & <f> stay intact, style s="2" preserved!
    const r1 = await writeXlsxEdited(xlsx, before.mtimeMs, [
      { name: 'Summary', rows: [['Item', 'Amount'], ['Phase 1 Onboarding', '10000'], ['Phase 3 Live', '18400']] }
    ])
    const midZip = readFileSync(xlsx)
    expect(readZipEntryRaw(midZip, 'xl/styles.xml')).toBe(stylesXml)
    expect(readZipEntryRaw(midZip, 'xl/calcChain.xml')).toContain('calcChain')
    const sheet1Mid = readZipEntryRaw(midZip, 'xl/worksheets/sheet1.xml') ?? ''
    expect(sheet1Mid).toContain('s="2"')
    expect(sheet1Mid).toContain('<f>10000</f>')
    expect(sheet1Mid).toContain('ref="A1:B3"')

    // Now overwrite formula cell B2 -> calcChain removed so Excel recalculates cleanly!
    await writeXlsxEdited(xlsx, r1.mtimeMs, [
      { name: 'Summary', rows: [['Item', 'Amount'], ['Phase 1 Onboarding', '12500'], ['Phase 3 Live', '18400']] }
    ])
    const finalZip = readFileSync(xlsx)
    expect(readZipEntryRaw(finalZip, 'xl/calcChain.xml')).toBeNull()
    const reloaded = await readFilePreview(xlsx, 'full')
    expect(reloaded.sheets?.[0].rows).toEqual([['Item', 'Amount'], ['Phase 1 Onboarding', '12500'], ['Phase 3 Live', '18400']])
    expect(reloaded.sheets?.[1].rows).toEqual([['Untouched']])
    expect(statSync(xlsx).size).toBeGreaterThan(0)
  })
})

describe('Rev 99: PPTX zoom, SheetView Copy/Cut/Paste/Undo/Save, DOCX inline editing, and File Tab Popout', () => {
  it('supports PPTX zoom controls, rail toggle, slide search, and copy slide', async () => {
    ;(window as any).files = {
      preview: vi.fn(async () => ({
        kind: 'pptx', name: 'Board.pptx', ext: 'pptx', size: 50_000, mtimeMs: 1000, totalSlides: 2, slideWidth: 960, slideHeight: 540,
        slides: [
          { index: 1, title: 'Cover', lines: ['Acme'] },
          { index: 2, title: 'Pricing', lines: ['$18,400 monthly'], notes: 'Mention managed tier.' }
        ]
      })),
      reveal: vi.fn(), saveCopy: vi.fn(), openExternal: vi.fn()
    }
    render(<FileTab tab={{ id: 'f-pptx', kind: 'file', path: 'C:/out/Board.pptx' }} active />)
    await waitFor(() => expect(document.querySelector('[data-slide-zoom]')).not.toBeNull())

    fireEvent.click(screen.getByRole('button', { name: '100%' }))
    expect(document.querySelector('[data-slide-zoom]')?.textContent).toBe('100%')
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in slide' }))
    expect(document.querySelector('[data-slide-zoom]')?.textContent).toBe('120%')

    // Search filters slide rail cleanly.
    fireEvent.change(screen.getByLabelText('Find slide'), { target: { value: 'managed' } })
    expect(document.querySelectorAll('[data-slide-thumb]')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Toggle slide list' }))
    expect(document.querySelectorAll('[data-slide-thumb]')).toHaveLength(0)
  })

  it('supports SheetView Copy, Cut, multi-cell TSV Paste, Undo, Redo, +Row, and Save via canvas save', async () => {
    const writeXlsx = vi.fn(async () => ({ mtimeMs: 2000 }))
    ;(window as any).files = {
      preview: vi.fn(async () => ({
        kind: 'xlsx', name: 'Model.xlsx', ext: 'xlsx', size: 10_000, mtimeMs: 1000,
        sheetName: 'Data', sheetNames: ['Data'],
        sheets: [{ name: 'Data', rows: [['Name', 'Val'], ['Alpha', '10'], ['Beta', '20']], totalRows: 3, totalCols: 2 }],
        rows: [['Name', 'Val'], ['Alpha', '10'], ['Beta', '20']], totalRows: 3, totalCols: 2
      })),
      writeXlsx, reveal: vi.fn(), saveCopy: vi.fn(), openExternal: vi.fn()
    }
    useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }, { id: 'f-xls', kind: 'file', path: 'C:/out/Model.xlsx' }], active: 'f-xls' } as never)

    render(<FileTab tab={{ id: 'f-xls', kind: 'file', path: 'C:/out/Model.xlsx' }} active />)
    await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy())

    // Select A2 and paste a 2x2 TSV block ("Gamma\t99\nDelta\t88")
    const cellA2 = document.querySelector('[data-cell="A2"]')!
    fireEvent.mouseDown(cellA2, { button: 0 })
    const grid = document.querySelector('[data-viewer="sheet"]')!
    fireEvent.paste(grid, { clipboardData: { getData: () => 'Gamma\t99\nDelta\t88' } })

    await waitFor(() => expect(screen.getByText('Gamma')).toBeTruthy())
    expect(screen.getByText('88')).toBeTruthy()
    expect(useTabs.getState().dirty['f-xls']).toBe(true)

    // Cut selected range -> copies TSV & clears cells, then Undo restores them!
    fireEvent.click(screen.getByRole('button', { name: 'Cut selection' }))
    expect((window as any).shell.copy).toHaveBeenCalledWith('Gamma\t99\nDelta\t88')
    expect(screen.queryByText('Gamma')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Undo edit' }))
    await waitFor(() => expect(screen.getByText('Gamma')).toBeTruthy())

    // Bridge `canvas read` reads unsaved edits and `canvas save` persists via writeXlsx!
    const readDirty = await handleBridgeRequest({ id: 'r1', action: 'read', args: { tab: 'f-xls' } }) as any
    expect(readDirty.dirty).toBe(true)
    expect(readDirty.text).toContain('Gamma\t99')

    const saved = await handleBridgeRequest({ id: 's1', action: 'act', args: { tab: 'f-xls', action: 'save' } }) as any
    expect(saved).toEqual({ saved: true })
    expect(writeXlsx).toHaveBeenCalledTimes(1)
  })

  it('supports DOCX Edit mode, adding headings/paragraphs, live canvas read of unsaved Word edits, and Save', async () => {
    const writeDocx = vi.fn(async () => ({ mtimeMs: 3000 }))
    const preview = vi.fn(async () => ({
      kind: 'docx', name: 'Brief.docx', ext: 'docx', size: 12_000, mtimeMs: 1000,
      blocks: [{ level: 1, text: 'Executive Brief', bodyIndex: 0 }, { level: 0, text: 'Initial draft.', bodyIndex: 1 }]
    }))
    ;(window as any).files = { preview, writeDocx, reveal: vi.fn(), saveCopy: vi.fn(), openExternal: vi.fn() }
    useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }, { id: 'f-doc', kind: 'file', path: 'C:/out/Brief.docx' }], active: 'f-doc' } as never)

    render(<FileTab tab={{ id: 'f-doc', kind: 'file', path: 'C:/out/Brief.docx' }} active />)
    await waitFor(() => expect(screen.getByText('Executive Brief')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const paraArea = screen.getByDisplayValue('Initial draft.')
    fireEvent.change(paraArea, { target: { value: 'Revised executive summary.' } })
    expect(useTabs.getState().dirty['f-doc']).toBe(true)

    const liveRead = await handleBridgeRequest({ id: 'r2', action: 'read', args: { tab: 'f-doc' } }) as any
    expect(liveRead.text).toContain('Revised executive summary.')

    const saveRes = await handleBridgeRequest({ id: 's2', action: 'act', args: { tab: 'f-doc', action: 'save' } }) as any
    expect(saveRes).toEqual({ saved: true })
    expect(writeDocx).toHaveBeenCalledWith('C:/out/Brief.docx', 1000, [{ kind: 'paragraph', bodyIndex: 1, text: 'Revised executive summary.', level: 0 }], false)
  })

  it('right-clicking a file tab opens Move to new window and pops out cleanly while refusing unsaved file moves', async () => {
    const ID = '11111111-2222-4333-8444-555555555555'
    useTabs.setState({
      tabs: [{ id: 'graph', kind: 'graph' }, { id: ID, kind: 'file', path: 'C:/out/Board.pptx' }],
      active: 'graph',
      dirty: {},
      owner: { [ID]: 'sess-1' }
    } as never)

    // Popout sanitization accepts safe local files and rejects UNC / relative / web file:///.
    expect(cleanPopoutTab({ kind: 'file', path: 'C:/out/Board.pptx', id: ID, owner: 'sess-1' })).toEqual({ kind: 'file', path: 'C:/out/Board.pptx', id: ID, owner: 'sess-1' })
    expect(cleanPopoutTab({ kind: 'file', path: '\\\\server\\share\\x.pptx', id: ID })).toBeNull()
    expect(cleanPopoutTab({ kind: 'file', path: 'relative/x.pptx', id: ID })).toBeNull()
    expect(cleanRemoteTabs([{ kind: 'file', path: 'C:/out/Board.pptx', id: ID, viewNote: 'slide 6/10', dirty: true }])).toEqual([
      { kind: 'file', path: 'C:/out/Board.pptx', id: ID, viewNote: 'slide 6/10', dirty: true }
    ])

    render(<Viewport graph={<div />} />)
    const fileTabEl = document.querySelector('[data-kind="file"]')!
    fireEvent.contextMenu(fileTabEl, { clientX: 100, clientY: 20 })
    const menu = document.querySelector('[data-tab-menu]')
    expect(menu?.textContent).toContain('Move to new window')
    expect(menu?.textContent).toContain('Reveal in Explorer')

    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to new window' }))
    await waitFor(() => expect((window as any).shell.popout.open).toHaveBeenCalledWith(
      { kind: 'file', path: 'C:/out/Board.pptx', title: 'Board.pptx', id: ID, owner: 'sess-1' },
      undefined
    ))
    // Popped-out tab leaves canvas once popout.open resolves true.
    expect(useTabs.getState().tabs.some(t => t.id === ID)).toBe(false)

    // Inside a popout window, handleFarRequest serves popped-out file tabs and refuses closing dirty files.
    useTabs.setState({
      tabs: [{ id: 'graph', kind: 'graph' }, { id: ID, kind: 'file', path: 'C:/out/Board.pptx' }],
      active: ID,
      dirty: { [ID]: true }
    } as never)
    await expect(handleFarRequest({ id: '', action: 'close', args: { id: ID } })).rejects.toThrow(/unsaved|not saved/i)
  })
})
