// @vitest-environment jsdom
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFilePreview } from '../src/main/filePreview'
import { PREVIEW_HOVER_MS, SessionFilesPanel, placeSessionFilePreview } from '../src/renderer/chat/SessionFilesPanel'
import { layoutVaultSphere } from '../src/renderer/plugins/VaultGraph3D'
import { tipTarget } from '../src/renderer/ui/tipLogic'

/** Builds a minimal valid stored/deflated ZIP buffer in memory for testing DOCX/PPTX/XLSX preview extraction. */
function makeZip(entries: Array<[string, string]>): Buffer {
  const localParts: Buffer[] = []
  const cdParts: Buffer[] = []
  let offset = 0
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const raw = Buffer.from(content, 'utf8')
    const comp = deflateRawSync(raw)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)
    lh.writeUInt16LE(8, 8) // deflate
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
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('Rev 85: SessionFilesPanel 0.8s side preview, zero tooltips, 3D vault layout', () => {
  it('suppresses tooltips inside data-no-tooltip containers and places the preview left or right by panel edge', () => {
    const wrap = document.createElement('aside')
    wrap.setAttribute('data-no-tooltip', '')
    const btn = document.createElement('button')
    btn.setAttribute('aria-label', 'Collapse session files')
    btn.setAttribute('title', 'Should not show')
    wrap.appendChild(btn)
    document.body.appendChild(wrap)
    expect(tipTarget(btn)).toBeNull()
    wrap.remove()

    // Panel near right edge of right-side session panel -> preview opens on LEFT at same width and up to 2x height.
    const leftSide = placeSessionFilePreview(
      { left: 1080, right: 1400, top: 80, width: 320, height: 220 },
      { left: 820, right: 1428 },
      { width: 1440, height: 900 }
    )
    expect(leftSide.side).toBe('left')
    expect(leftSide.width).toBe(320)
    expect(leftSide.maxHeight).toBe(440)
    expect(leftSide.left).toBe(1080 - 8 - 320)

    // Panel dragged near left edge of session panel -> preview flips to RIGHT and stays within the viewport.
    const rightSide = placeSessionFilePreview(
      { left: 830, right: 1150, top: 80, width: 320, height: 220 },
      { left: 820, right: 1428 },
      { width: 1440, height: 900 }
    )
    expect(rightSide.side).toBe('right')
    expect(rightSide.left).toBe(1150 + 8)
    expect(rightSide.left + rightSide.width).toBeLessThanOrEqual(1440 - 8)
    expect(rightSide.maxHeight).toBe(440)
  })

  it('opens the side preview pane only after 0.4s of hovering a file row and renders preview payload', async () => {
    vi.useFakeTimers()
    const previewFn = vi.fn(async () => ({ kind: 'markdown' as const, name: 'Brief.md', ext: 'md', size: 42, mtimeMs: Date.now(), text: '# Board Brief\nReady for review.' }))
    ;(window as any).files = { ...(window as any).files, preview: previewFn }

    render(
      <SessionFilesPanel
        files={{
          uploaded: [],
          generated: [{ path: 'C:/docs/Brief.md', name: 'Brief.md', source: 'generated' }]
        }}
        onContextMenu={() => {}}
      />
    )
    const panel = document.querySelector('[data-session-files-panel]') as HTMLElement
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({ left: 1080, right: 1400, top: 80, bottom: 260, width: 320, height: 180, x: 1080, y: 80, toJSON: () => {} })

    const row = screen.getByText('Brief.md').closest('button')!
    expect(row.getAttribute('title')).toBeNull()
    fireEvent.mouseEnter(row)
    await act(async () => { vi.advanceTimersByTime(PREVIEW_HOVER_MS - 50) })
    expect(document.querySelector('[data-session-file-preview]')).toBeNull()

    await act(async () => { vi.advanceTimersByTime(60) })
    await act(async () => { await Promise.resolve() })
    expect(document.querySelector('[data-session-file-preview]')).not.toBeNull()
    expect(previewFn).toHaveBeenCalledWith('C:/docs/Brief.md')
    expect(document.body.textContent).toContain('Board Brief')
  })

  it('extracts multi-format previews (Markdown, CSV, DOCX, PPTX, XLSX) and rejects unsafe paths', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hw-prev-'))
    dirs.push(dir)

    const mdPath = join(dir, 'notes.md')
    writeFileSync(mdPath, '# Hello\n\nBody text.', 'utf8')
    const md = await readFilePreview(mdPath)
    expect(md.kind).toBe('markdown')
    expect(md.text).toContain('# Hello')

    const csvPath = join(dir, 'metrics.csv')
    writeFileSync(csvPath, 'Region,Score\nNorth,94\nSouth,88\n', 'utf8')
    const csv = await readFilePreview(csvPath)
    expect(csv.kind).toBe('csv')
    expect(csv.rows).toEqual([['Region', 'Score'], ['North', '94'], ['South', '88']])

    const docxPath = join(dir, 'proposal.docx')
    writeFileSync(docxPath, makeZip([['word/document.xml', '<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Executive Summary</w:t></w:r></w:p><w:p><w:r><w:t>Phase 1 &amp; 2</w:t></w:r></w:p></w:body></w:document>']]))
    const docx = await readFilePreview(docxPath)
    expect(docx.kind).toBe('docx')
    expect(docx.blocks).toEqual([{ level: 1, text: 'Executive Summary' }, { level: 0, text: 'Phase 1 & 2' }])

    const pptxPath = join(dir, 'deck.pptx')
    writeFileSync(pptxPath, makeZip([
      ['ppt/slides/slide2.xml', '<p:sld><a:p><a:t>Roadmap</a:t></a:p><a:p><a:t>Q1 launch</a:t></a:p></p:sld>'],
      ['ppt/slides/slide1.xml', '<p:sld><a:p><a:t>Title Slide</a:t></a:p></p:sld>']
    ]))
    const pptx = await readFilePreview(pptxPath)
    expect(pptx.kind).toBe('pptx')
    expect(pptx.slides?.map(s => s.title)).toEqual(['Title Slide', 'Roadmap'])

    const xlsxPath = join(dir, 'budget.xlsx')
    writeFileSync(xlsxPath, makeZip([
      ['xl/workbook.xml', '<workbook><sheets><sheet name="Summary"/></sheets></workbook>'],
      ['xl/sharedStrings.xml', '<sst><si><t>Item</t></si><si><t>Total</t></si></sst>'],
      ['xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Cloud</t></is></c><c r="B2"><v>420</v></c></row></sheetData></worksheet>']
    ]))
    const xlsx = await readFilePreview(xlsxPath)
    expect(xlsx.kind).toBe('xlsx')
    expect(xlsx.sheetName).toBe('Summary')
    expect(xlsx.rows).toEqual([['Item', 'Total'], ['Cloud', '420']])

    // Positive security controls: relative & UNC paths must reject.
    await expect(readFilePreview('relative/file.md')).rejects.toThrow(/absolute local/i)
    await expect(readFilePreview('\\\\evil-host\\share\\a.pdf')).rejects.toThrow(/absolute local/i)
  })

  it('lays out an Obsidian vault cleanly on a unit 3D sphere clustered by folder', () => {
    const out = layoutVaultSphere(
      [
        { id: '01 People/Alice.md', label: 'Alice', folder: '01 People', size: 20 },
        { id: '01 People/Bob.md', label: 'Bob', folder: '01 People', size: 15 },
        { id: '03 Projects/Atlas.md', label: 'Atlas', folder: '03 Projects', size: 30 }
      ],
      [{ source: '01 People/Alice.md', target: '03 Projects/Atlas.md' }]
    )
    expect(out.positions.size).toBe(3)
    expect(out.caps.length).toBe(2)
    expect(out.degree.get('01 People/Alice.md')).toBe(1)
    for (const p of out.positions.values()) {
      expect(Math.abs(Math.hypot(p[0], p[1], p[2]) - 1)).toBeLessThan(1e-5)
    }
  })

  it('filters out synthetic compaction/delegation rows, inline code prose mentions, and fenced/non-presented files', async () => {
    const { collectSessionFiles } = await import('../src/shared/sessionFiles')
    const out = collectSessionFiles([
      { role: 'user', text: '[CONTEXT COMPACTION — REFERENCE ONLY]\n@file:Downloads/Spec.docx\n@file:`src/my file.ts`:3-9', cwd: 'C:\\Users\\user', timestamp: 10 },
      { role: 'user', text: '[ASYNC DELEGATION BATCH COMPLETE — deleg_1]\n`@image:` and `@file:` or `(`', cwd: 'C:\\Users\\user', timestamp: 11 },
      { role: 'assistant', text: '[PRIOR CONTEXT — for reference only]\nMEDIA:C:/out/compacted-ghost.pdf', timestamp: 12 },
      { role: 'user', text: 'Talk about `@file:` and `@image:` in prose without uploading anything.', cwd: 'C:\\Users\\user', timestamp: 13 },
      { role: 'assistant', text: 'Example:\n```\nMEDIA:C:/out/example-in-fence.pdf\n```\nIn prose mention `MEDIA:C:/out/inline-example.pdf` and real delivery:\nMEDIA:C:/out/real-report.pdf', timestamp: 14 },
      { role: 'user', text: 'Review this\n@image:C:\\Users\\user\\shot.png', cwd: 'C:\\Users\\user', timestamp: 15 }
    ])
    expect(out.uploaded.map(f => f.path)).toEqual(['C:\\Users\\user\\shot.png'])
    expect(out.generated.map(f => f.path)).toEqual(['C:/out/real-report.pdf'])
  })
})
