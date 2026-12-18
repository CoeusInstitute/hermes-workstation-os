// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyFileToClipboard } from '../src/main/files-ipc'
import { readSessionFiles } from '../src/main/stats'
import { EMPTY_TURN } from '../src/renderer/chat/reduceTurn'
import { useFolds } from '../src/renderer/chat/folds'
import { SessionFilesPanel } from '../src/renderer/chat/SessionFilesPanel'
import { Transcript } from '../src/renderer/chat/Transcript'
import { clearSessionTabCache, useChat } from '../src/renderer/chat/useChat'
import { useSessions } from '../src/renderer/sessions/useSessions'
import { LinkContextMenu } from '../src/renderer/ui/LinkContextMenu'
import { handleBridgeRequest } from '../src/renderer/viewport/bridgeHost'
import { useTabs } from '../src/renderer/viewport/useTabs'
import {
  collectSessionFiles,
  EMPTY_STORED_FILES,
  extractUserAttachments,
  normalizeSessionFilePath,
  resolveSessionFiles
} from '../src/shared/sessionFiles'

describe('Rev 83: Session files extraction, classification, and exclusions', () => {
  it('resolves Windows, Git Bash, file:///, and cwd-relative paths while rejecting URLs and UNC shares', () => {
    expect(normalizeSessionFilePath('C:\\Users\\user\\out\\brief.pdf')).toBe('C:\\Users\\user\\out\\brief.pdf')
    expect(normalizeSessionFilePath('/c/Users/user/out/brief.pdf')).toBe('C:/Users/user/out/brief.pdf')
    expect(normalizeSessionFilePath('file:///C:/Users/user/My%20Doc.docx')).toBe('C:/Users/user/My Doc.docx')
    expect(normalizeSessionFilePath('Downloads/Proposal.docx', 'C:\\Users\\user')).toBe('C:\\Users\\user\\Downloads\\Proposal.docx')

    // Negative controls: web sources, data URLs, encoded NUL bytes, and UNC network paths must never be accepted as local session files.
    expect(normalizeSessionFilePath('https://example.com/report.pdf', 'C:\\Users\\user')).toBeNull()
    expect(normalizeSessionFilePath('\\\\evil-host\\share\\payload.pdf', 'C:\\Users\\user')).toBeNull()
    expect(normalizeSessionFilePath('//evil-host/share/payload.pdf', 'C:\\Users\\user')).toBeNull()
    expect(normalizeSessionFilePath('data:image/png;base64,AAAA', 'C:\\Users\\user')).toBeNull()
    expect(normalizeSessionFilePath('file:///C:/Users/user/a%00b.png', 'C:\\Users\\user')).toBeNull()
  })

  it('strips line-range suffixes on @file: refs and ignores directives inside fenced code blocks', () => {
    const ranged = extractUserAttachments(
      'Check @file:src/app.ts:10-20 and @file:`src/my file.ts`:3-9\n```md\n@file:C:\\fake\\example.pdf\n@image:C:\\fake\\shot.png\n```',
      { cwd: 'C:\\repo' }
    )
    expect(ranged.cleanText).toContain('Check app.ts and my file.ts')
    expect(ranged.cleanText).not.toContain(':10-20')
    expect(ranged.cleanText).not.toContain(':3-9')
    expect(ranged.files.map(f => f.path)).toEqual(['C:\\repo\\src\\app.ts', 'C:\\repo\\src\\my file.ts'])
    expect(ranged.images).toEqual([])
  })

  it('extracts standalone and inline user @image:, @file:, attached-context disk paths, and legacy vision notes', () => {
    const storedWithContext =
      'Review this proposal please.\n\n' +
      '[workstation-ui: surface=hermes-workstation]\n\n' +
      '@file:Downloads/Project-Proposal.docx\n\n' +
      '--- Attached Context ---\n\n' +
      '📎 @file:Downloads/Project-Proposal.docx (application/vnd.openxmlformats, 2.3 MB) — binary file, not inlined as text. It is available on disk at `C:\\Users\\user\\Downloads\\Project-Proposal.docx`.'

    const res1 = extractUserAttachments(storedWithContext)
    expect(res1.cleanText).toBe('Review this proposal please.')
    expect(res1.files).toEqual([
      { path: 'C:\\Users\\user\\Downloads\\Project-Proposal.docx', name: 'Project-Proposal.docx', local: true }
    ])
    expect(res1.images).toEqual([])

    // Inline @file: with spaces stays readable in prose while surfacing a thumbnail card.
    const inline = 'Draft an email to @file:`C:\\Projects\\Project-Alpha\\docs\\Project Alpha Brief.pdf` with pricing.'
    const res2 = extractUserAttachments(inline)
    expect(res2.cleanText).toBe('Draft an email to Project Alpha Brief.pdf with pricing.')
    expect(res2.files).toEqual([
      { path: 'C:\\Projects\\Project-Alpha\\docs\\Project Alpha Brief.pdf', name: 'Project Alpha Brief.pdf', local: true }
    ])

    // Legacy vision wrapper + [screenshot] placeholder are cleaned into an image attachment.
    const legacy =
      '[The user sent an image~ Here is what I see:\nA chart\n[If you need a closer look, use vision_analyze with image_url: C:\\Users\\user\\AppData\\Local\\hermes\\cache\\documents\\native-inputs\\abc\\shot.png ~]\n[screenshot]\nExplain this chart'
    const res3 = extractUserAttachments(legacy)
    expect(res3.cleanText).toBe('Explain this chart')
    expect(res3.images).toHaveLength(1)
    expect(res3.images[0].path).toBe('C:\\Users\\user\\AppData\\Local\\hermes\\cache\\documents\\native-inputs\\abc\\shot.png')
  })

  it('separates user-uploaded from Hermes-generated files, orders newest first, and excludes web sources and tool reads', () => {
    const summary = collectSessionFiles([
      { role: 'user', text: 'First upload\n@file:C:\\Users\\user\\input1.pdf', timestamp: 10 },
      { role: 'tool', content: '{"path":"C:\\\\Users\\\\user\\\\source-only.py","files_modified":["C:\\\\repo\\\\internal.ts"]}', timestamp: 11 },
      {
        role: 'assistant',
        text: 'Sources: [Example](https://docs.example.org/data) ![remote](https://cdn.example.com/pic.png)\n::preview{file="https://evil.example/report.html"}\n::preview{file="\\\\evil-host\\share\\a.png"}\n::preview{file="rel/out.html"}\n\nMEDIA:C:/out/v1.pdf\n::preview{file="C:/out/chart.html"}',
        timestamp: 12
      },
      { role: 'user', text: 'Second upload\n@image:C:\\Users\\user\\shot.png', timestamp: 20 },
      {
        role: 'assistant',
        text: 'Updated!\n\nMEDIA:C:/out/v2.pdf\n![local](C:/out/diagram.png)',
        timestamp: 22
      },
      // Goal continuation prompts and machinery rows must never pollute user uploads.
      { role: 'user', text: '[Continuing toward your standing goal]\nGoal: finish\n@file:C:\\ignored.pdf', timestamp: 30 },
      { role: 'user', display_kind: 'async_delegation_complete', text: '@file:C:\\ignored2.pdf', timestamp: 31 }
    ], {
      liveSteps: [{ kind: 'text', text: 'Streaming:\nMEDIA:C:/out/live.docx' }]
    })

    expect(summary.uploaded.map(f => f.name)).toEqual(['shot.png', 'input1.pdf'])
    expect(summary.generated.map(f => f.name)).toEqual(['live.docx', 'diagram.png', 'v2.pdf', 'chart.html', 'v1.pdf'])
    // Positive exclusion check: no web sources, remote images, or internal tool paths.
    const allPaths = [...summary.uploaded, ...summary.generated].map(f => f.path)
    expect(allPaths.some(p => p.includes('docs.example.org') || p.includes('cdn.example.com') || p.includes('internal.ts') || p.includes('ignored'))).toBe(false)
  })

  it('avoids duplicating transient upload-cache images once state.db covers the persisted row (by row_id or timestamp)', () => {
    const stored = {
      uploaded: [{ path: 'C:\\hermes\\cache\\documents\\native-inputs\\sha\\shot.png', name: 'shot.png', source: 'uploaded' as const }],
      generated: [],
      maxRowId: 100,
      maxTimestamp: 1000
    }
    const rows = [
      { row_id: 100, role: 'user', text: 'Bound row', timestamp: 950, images: ['C:\\hermes\\cache\\images\\upload_1.png'] },
      // Optimistic/steered row without a bound row_id whose turn already persisted (timestamp <= maxTimestamp).
      { role: 'user', text: 'Unbound persisted row', timestamp: 990, images: ['C:\\hermes\\cache\\images\\upload_old.png'] },
      // Brand new in-flight message sent after state.db snapshot -> kept immediately.
      { role: 'user', text: 'Second pending', timestamp: 1050, images: ['C:\\hermes\\cache\\images\\upload_2.png'] }
    ]
    const merged = resolveSessionFiles(stored, rows)
    expect(merged.uploaded.map(f => f.name)).toEqual(['upload_2.png', 'shot.png'])
  })

  it('reads full session files across compacted lineage in state.db while excluding rewound rows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hw-rev83-db-'))
    const dbFile = join(dir, 'state.db')
    const specPdf = join(dir, 'Spec.pdf')
    const v1Pdf = join(dir, 'Brief-v1.pdf')
    const v2Pptx = join(dir, 'Brief-v2.pptx')
    const rewoundDocx = join(dir, 'Rewound.docx')
    const rewoundPdf = join(dir, 'Rewound-out.pdf')
    writeFileSync(specPdf, '%PDF-1.4\n')
    writeFileSync(v1Pdf, '%PDF-1.4\n')
    writeFileSync(v2Pptx, 'pptx')
    writeFileSync(rewoundDocx, 'docx')
    writeFileSync(rewoundPdf, '%PDF-1.4\n')
    try {
      const db = new DatabaseSync(dbFile)
      db.exec(`
        CREATE TABLE sessions (id TEXT PRIMARY KEY, parent_session_id TEXT, end_reason TEXT, cwd TEXT);
        CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, display_kind TEXT, timestamp REAL, active INTEGER, compacted INTEGER);
      `)
      db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run('s-parent', null, 'compression', dir)
      db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run('s-child', 's-parent', null, dir)
      const ins = db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      // Compacted earlier turn (active=0, compacted=1) -> MUST be included.
      ins.run(1, 's-parent', 'user', 'Initial doc\n@file:Spec.pdf', null, 100, 0, 1)
      ins.run(2, 's-parent', 'assistant', `Built v1\nMEDIA:${v1Pdf}`, null, 101, 0, 1)
      // Current active turn -> MUST be included.
      ins.run(3, 's-child', 'assistant', `Built v2\nMEDIA:${v2Pptx}`, null, 200, 1, 0)
      // Rewound row (active=0, compacted=0) -> MUST be excluded!
      ins.run(4, 's-child', 'user', `Deleted\n@file:${rewoundDocx}`, null, 250, 0, 0)
      ins.run(5, 's-child', 'assistant', `Deleted\nMEDIA:${rewoundPdf}`, null, 251, 0, 0)
      // Non-existent phantom paths & synthetic compaction summary -> MUST be excluded!
      ins.run(6, 's-child', 'user', `[CONTEXT COMPACTION — REFERENCE ONLY]\n@file:${specPdf}\n@file:C:\\does-not-exist\\Ghost.pdf`, null, 260, 1, 0)
      ins.run(7, 's-child', 'assistant', 'Example:\nMEDIA:C:/does-not-exist/Phantom.pdf', null, 261, 1, 0)
      // Non-file latest row -> advances maxRowId cleanly.
      ins.run(8, 's-child', 'assistant', 'All done.', null, 300, 1, 0)
      db.close()

      const res = readSessionFiles('s-child', dbFile)
      expect(res.maxRowId).toBe(8)
      expect(res.maxTimestamp).toBe(300)
      expect(res.uploaded.map(f => f.path)).toEqual([specPdf])
      expect(res.generated.map(f => f.path)).toEqual([v2Pptx, v1Pdf])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('Rev 83: Floating SessionFilesPanel, right-click actions, retained user thumbnails, and canvas files bridge', () => {
  const reveal = vi.fn(async () => {})
  const copyFile = vi.fn(async () => true)
  const saveCopy = vi.fn(async () => 'C:\\Users\\user\\Desktop\\copy.pdf')
  const openExternal = vi.fn(async () => {})
  const copy = vi.fn(async () => true)
  const openUrl = vi.fn(async () => {})

  beforeEach(() => {
    clearSessionTabCache()
    reveal.mockClear(); copyFile.mockClear(); saveCopy.mockClear(); openExternal.mockClear(); copy.mockClear(); openUrl.mockClear()
    useFolds.setState({ thinking: false, review: false, process: true, files: false })
    useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph' } as never)
    useSessions.setState({ rows: [{ session_id: 's1', cwd: 'C:\\Users\\user', title: 'Project Alpha' }] } as never)
    useChat.setState({
      sessionId: 's1',
      rows: [],
      storedFiles: EMPTY_STORED_FILES,
      turn: EMPTY_TURN,
      cost: 0,
      loading: false,
      error: null,
      attachments: [],
      queue: []
    })
    ;(window as any).files = { reveal, copyFile, saveCopy, openExternal }
    ;(window as any).shell = {
      copy,
      openUrl,
      openNative: vi.fn(async () => ''),
      sessionCost: vi.fn(async () => 0),
      sessionFigures: vi.fn(async () => ({})),
      sessionFiles: vi.fn(async () => EMPTY_STORED_FILES)
    }
    ;(window as any).gw = { request: vi.fn(async () => ({})) }
  })

  afterEach(() => { cleanup() })

  it('hides the floating SessionFilesPanel completely when a session has no files', () => {
    const { container } = render(<SessionFilesPanel files={{ uploaded: [], generated: [] }} onContextMenu={vi.fn()} />)
    expect(container.querySelector('[data-session-files-panel]')).toBeNull()
  })

  it('renders uploaded & generated sections capped at 5 rows before scroll, opens on click, fires context menu on right-click, and folds cleanly', () => {
    const uploaded = Array.from({ length: 6 }, (_, i) => ({
      path: `C:\\Users\\user\\up-${i + 1}.pdf`,
      name: `up-${i + 1}.pdf`,
      source: 'uploaded' as const
    }))
    const generated = Array.from({ length: 7 }, (_, i) => ({
      path: `C:\\out\\gen-${i + 1}.pptx`,
      name: `gen-${i + 1}.pptx`,
      source: 'generated' as const
    }))
    const onContext = vi.fn()
    const { container } = render(<SessionFilesPanel files={{ uploaded, generated }} onContextMenu={onContext} />)

    const panel = container.querySelector('[data-session-files-panel="open"]')
    expect(panel).not.toBeNull()
    expect(container.querySelectorAll('[data-session-file="uploaded"]')).toHaveLength(6)
    expect(container.querySelectorAll('[data-session-file="generated"]')).toHaveLength(7)

    // Both lists carry overflow-y-auto and the 5-row height cap class.
    const upList = container.querySelector('[data-session-files-list="uploaded"]')
    const genList = container.querySelector('[data-session-files-list="generated"]')
    expect(upList?.className).toContain('max-h-[150px]')
    expect(upList?.className).toContain('overflow-y-auto')
    expect(genList?.className).toContain('max-h-[150px]')
    expect(genList?.className).toContain('overflow-y-auto')

    // Left-click opens the file in the canvas.
    fireEvent.click(screen.getByText('gen-1.pptx'))
    expect(useTabs.getState().tabs.some(t => t.kind === 'file' && t.path === 'C:\\out\\gen-1.pptx')).toBe(true)

    // Right-click triggers the file context menu with the exact path.
    fireEvent.contextMenu(screen.getByText('up-1.pdf'))
    expect(onContext).toHaveBeenCalledWith({ kind: 'file', path: 'C:\\Users\\user\\up-1.pdf' }, expect.anything())

    // Collapse to compact pill and expand back.
    fireEvent.click(screen.getByRole('button', { name: 'Collapse session files' }))
    expect(container.querySelector('[data-session-files-panel="folded"]')).not.toBeNull()
    expect(container.querySelector('[data-session-files-list="uploaded"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Expand session files' }))
    expect(container.querySelector('[data-session-files-panel="open"]')).not.toBeNull()
  })

  it('offers Open location, Copy location, Copy file, and Save a copy in LinkContextMenu', async () => {
    const onClose = vi.fn()
    render(<LinkContextMenu target={{ kind: 'file', path: 'C:\\out\\brief.pdf' }} x={100} y={100} onClose={onClose} />)

    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy file' }))
    expect(copyFile).toHaveBeenCalledWith('C:\\out\\brief.pdf')
    expect(onClose).toHaveBeenCalledTimes(1)

    cleanup()
    onClose.mockClear()
    render(<LinkContextMenu target={{ kind: 'file', path: 'C:\\out\\brief.pdf' }} x={100} y={100} onClose={onClose} />)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Save a copy…' }))
    expect(saveCopy).toHaveBeenCalledWith('C:\\out\\brief.pdf')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('retains both image thumbnails (with thumb & badge fallbacks) and non-image file thumbnails on user queries in Transcript', () => {
    useChat.setState({
      sessionId: 's1',
      rows: [
        {
          role: 'user',
          text: 'Compare this screenshot and doc\n@file:Downloads/Project-Scope.docx',
          images: ['C:\\Users\\user\\shot.png'],
          thumbs: { 'C:\\Users\\user\\shot.png': 'data:image/png;base64,iVBORw0KGgo=' },
          timestamp: 1000
        },
        {
          role: 'assistant',
          text: 'Ready.\n\nMEDIA:C:/out/Project-Final.pdf',
          timestamp: 1005
        }
      ]
    })
    const { container } = render(<Transcript />)

    // User bubble keeps both image thumbnail and DOCX filetype badge card.
    const img = container.querySelector('[data-user-image] img') as HTMLImageElement | null
    expect(img).not.toBeNull()
    expect(img?.getAttribute('src')).toContain('hw-file://local/C:/Users/user/shot.png')

    // Positive control: if staged mediaUrl fails, image falls back to in-memory data-URL thumb before falling back to badge.
    fireEvent.error(img!)
    expect(container.querySelector('[data-user-image] img')?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=')
    fireEvent.error(container.querySelector('[data-user-image] img')!)
    expect(container.querySelector('[data-user-image]')).toBeNull()
    expect(container.querySelectorAll('[data-user-file]')).toHaveLength(2)

    const docxCard = container.querySelector('[data-user-file][data-file-ext="docx"]')
    expect(docxCard).not.toBeNull()
    expect(docxCard?.textContent).toContain('Project-Scope.docx')
    expect(docxCard?.textContent).toContain('DOCX')

    // Floating SessionFilesPanel shows both uploaded files and the generated PDF.
    expect(container.querySelector('[data-session-files-panel="open"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-session-file="uploaded"]')).toHaveLength(2)
    expect(container.querySelectorAll('[data-session-file="generated"]')).toHaveLength(1)
  })

  it('retains non-image file paths and image thumbs on optimistic send before reload', async () => {
    const req = vi.fn(async () => ({ status: 'admitted' }))
    ;(window as any).gw = { request: req }
    useChat.setState({
      sessionId: 's1',
      subscriptionId: 'sub-1',
      rows: [],
      turn: EMPTY_TURN,
      attachments: [
        { name: 'shot.png', size: 1200, image: true, path: 'C:\\cache\\shot.png', mime: 'image/png', thumb: 'data:image/png;base64,AAA' },
        { name: 'Spec.docx', size: 4200, image: false, path: 'C:\\Users\\user\\Downloads\\Spec.docx', refText: '@file:Downloads/Spec.docx' },
        { name: 'docs', size: 0, image: false, refText: '@folder:C:\\Users\\user\\docs' }
      ]
    })

    await useChat.getState().send('Review these')
    await waitFor(() => expect(useChat.getState().rows).toHaveLength(1))
    const sent = useChat.getState().rows[0]
    expect(sent.images).toEqual(['C:\\cache\\shot.png'])
    expect(sent.files).toEqual(['C:\\Users\\user\\Downloads\\Spec.docx'])
    expect(sent.thumbs).toEqual({ 'C:\\cache\\shot.png': 'data:image/png;base64,AAA' })
  })

  it('exposes session files on demand via `canvas files` bridge action without leaking thumbs or another session', async () => {
    useChat.setState({
      sessionId: 's1',
      rows: [
        {
          role: 'user',
          text: 'Uploaded',
          images: ['C:\\Users\\user\\shot.png'],
          thumbs: { 'C:\\Users\\user\\shot.png': 'data:image/png;base64,HUGE_PAYLOAD' },
          files: ['C:\\Users\\user\\Downloads\\Brief.docx']
        },
        { role: 'assistant', text: 'Done\nMEDIA:C:/out/Final.pdf' }
      ]
    })

    // Foreground session gets its own uploaded + generated list, with zero base64 thumb bloat.
    const res = await handleBridgeRequest({ id: 'r1', action: 'files', args: { session: 's1' } }) as any
    expect(res.sessionId).toBe('s1')
    expect(res.uploaded.map((f: any) => f.name)).toEqual(['Brief.docx', 'shot.png'])
    expect(res.generated.map((f: any) => f.name)).toEqual(['Final.pdf'])
    expect(JSON.stringify(res)).not.toContain('HUGE_PAYLOAD')

    // Negative control: a different background session cannot read the foreground conversation's files.
    await expect(handleBridgeRequest({ id: 'r2', action: 'files', args: { session: 'other-session' } })).rejects.toThrow(/not open/)

    // CLI planner & help include `canvas files`.
    const planned = JSON.parse(execFileSync(process.execPath, ['cli/canvas.mjs', '--plan', 'files'], { encoding: 'utf8' }))
    expect(planned).toEqual({ action: 'files', body: {} })
    const help = execFileSync(process.execPath, ['cli/canvas.mjs', '--help'], { encoding: 'utf8' })
    expect(help).toContain('canvas files')
  })

  it('guards copyFileToClipboard against missing files and UNC paths, and passes tricky filenames solely via env var', async () => {
    await expect(copyFileToClipboard('\\\\evil\\share\\file.pdf')).rejects.toThrow(/Only absolute local paths/)
    await expect(copyFileToClipboard('relative/file.pdf')).rejects.toThrow(/Only absolute local paths/)

    const dir = mkdtempSync(join(tmpdir(), 'hw-rev83-copy-'))
    const tricky = join(dir, 'Board [v2] & $Notes (1).pdf')
    writeFileSync(tricky, 'pdf-bytes')
    try {
      const runner = vi.fn(async (_f: string, _a: string[], _o: { env: NodeJS.ProcessEnv; windowsHide: boolean; timeout: number }) => ({}))
      const ok = await copyFileToClipboard(tricky, runner)
      expect(ok).toBe(true)
      expect(runner).toHaveBeenCalledTimes(1)
      const [exe, args, opts] = runner.mock.calls[0]
      expect(exe.toLowerCase()).toContain('powershell.exe')
      expect(args).toEqual(['-NoProfile', '-NonInteractive', '-STA', '-Command', 'Set-Clipboard -LiteralPath $env:HW_COPY_FILE'])
      expect(opts.windowsHide).toBe(true)
      expect(opts.env.HW_COPY_FILE).toBe(tricky)
      await expect(copyFileToClipboard(join(dir, 'does-not-exist.pdf'), runner)).rejects.toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
