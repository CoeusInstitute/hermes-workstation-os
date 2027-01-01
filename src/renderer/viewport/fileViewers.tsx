import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ClipboardPaste, Columns3, Copy, FileArchive, FileSpreadsheet, FileText, Heading2, Minus, PanelLeft, Plus, Presentation, Redo2, Rows3, Save, Scissors, Search, StickyNote, Trash2, Undo2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { archiveMediaUrl, extension } from '../../shared/canvasFiles'
import {
  formatBytesShort,
  formatFileForAgent,
  serializeDelimited,
  type DocxBlock,
  type DocxEditOp,
  type FilePreviewData,
  type SheetPreview,
  type XlsxSheetUpdate
} from '../../shared/fileObservation'
import { SlideCanvas } from '../ui/FilePreviewBody'
import { inEveryWindow, keysOf, useHost } from '../ui/host'
import { invalidatePreview } from '../ui/previewCache'
import { useTwoClick } from '../ui/twoClick'
import { buffers, hermesOwned, savers, useTabs } from './useTabs'
import { reportShown, reportViewState } from './webviews'

const ICON = { size: 14, strokeWidth: 1.5 } as const
const ICON_BTN = 'btn btn-quiet w-7 shrink-0 justify-center px-0'
const ROWS_PER_PAGE = 200
const MAX_HISTORY = 40

const rawMessage = (e: unknown) => (e instanceof Error ? e.message : String(e))
const cleanMessage = (e: unknown) => {
  const cleaned = rawMessage(e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  if (/\bENOENT\b|no such file or directory/i.test(cleaned)) {
    return 'This file could not be found on disk. It may have been moved, renamed, or deleted.'
  }
  return cleaned
}

function colLetter(idx: number): string {
  let n = idx + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

function parseTsvClipboard(text: string): string[][] {
  const clean = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const lines = clean.endsWith('\n') ? clean.slice(0, -1).split('\n') : clean.split('\n')
  return lines.map(line => line.split('\t'))
}

async function readClipboardText(): Promise<string> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
    try { return await navigator.clipboard.readText() } catch { /* fall through */ }
  }
  if (window.shell?.paste) {
    try { return await window.shell.paste() } catch { /* fall through */ }
  }
  return ''
}

/** One write at a time per editor: a Save pressed while one runs is queued once and runs after it, so text typed
 *  meanwhile is saved by the second press. `run` resolves true only when nothing on screen is left unsaved, because
 *  Save and close, and `canvas save`, act on that answer. */
export function useOneFlight(run: (force: boolean) => Promise<boolean>): (force?: boolean) => Promise<boolean> {
  const flight = useRef<Promise<boolean> | null>(null)
  const queued = useRef<{ force: boolean } | null>(null)
  const runRef = useRef(run)
  runRef.current = run
  const start = useCallback(function step(force: boolean): Promise<boolean> {
    const next = runRef.current(force).then(ok => {
      const more = queued.current
      if (!more) { flight.current = null; return ok }
      queued.current = null
      // The first write left something unsaved (text typed meanwhile): run the queued Save once more with the newest text.
      if (!ok) return step(more.force)
      flight.current = null
      return ok
    }, error => {
      const more = queued.current
      if (!more) { flight.current = null; throw error }
      queued.current = null
      return step(more.force)
    })
    flight.current = next
    return next
  }, [])
  return useCallback((force = false) => {
    if (flight.current) { queued.current = { force }; return flight.current }
    return start(force)
  }, [start])
}

function cloneSheets(sheets: SheetPreview[]): SheetPreview[] {
  return sheets.map(s => ({ ...s, rows: s.rows.map(r => [...r]) }))
}

function useFullPreview(path: string, turn: number) {
  const [data, setData] = useState<FilePreviewData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    if (turn > 0) invalidatePreview(path)
    const loader = window.files?.preview
    if (!loader) {
      setError('File preview service is unavailable in this environment.')
      setLoading(false)
      return
    }
    void loader(path, 'full').then(
      res => { if (!cancelled) { setData(res); setLoading(false) } },
      err => { if (!cancelled) { setError(cleanMessage(err)); setLoading(false) } }
    )
    return () => { cancelled = true }
  }, [path, turn])

  return { data, error, loading }
}

export interface FileBarShellProps {
  path: string
  onReload?(): void
  children?: React.ReactNode
  end?: React.ReactNode
}

type RenderBar = (props: FileBarShellProps) => React.ReactNode
type RenderFallback = (why?: string) => React.ReactNode

const SLIDE_ZOOM = { min: 0.4, max: 3 }

/** Native PowerPoint (.pptx) viewer: proportional 16:9/4:3 visual slide stage with zoom controls, collapsible rail, slide search, Outline mode, speaker notes, and slide/deck copy. */
export function SlidesView({
  id, path, turn, active, quick = false, onReload, renderBar, renderFallback
}: {
  id: string; path: string; turn: number; active: boolean; /** In the explorer's preview: narrow, and the wheel zooms without a key. */ quick?: boolean; onReload(): void; renderBar: RenderBar; renderFallback: RenderFallback
}) {
  const { data, error, loading } = useFullPreview(path, turn)
  const stageRef = useRef<HTMLDivElement>(null)
  const [slideIdx, setSlideIdx] = useState(0)
  const [viewMode, setViewMode] = useState<'slides' | 'outline'>('slides')
  const [showNotes, setShowNotes] = useState(true)
  const [showRail, setShowRail] = useState(!quick)
  const [slideQuery, setSlideQuery] = useState('')
  const [zoom, setZoom] = useState<number | 'fit'>('fit')
  const [stageSize, setStageSize] = useState({ w: 960, h: 540 })

  const slides = useMemo(() => data?.slides ?? [], [data])
  const total = data?.totalSlides ?? slides.length
  const safeIdx = Math.min(Math.max(0, slideIdx), Math.max(0, slides.length - 1))
  const current = slides[safeIdx]
  const host = useHost()
  const hasAnyNotes = useMemo(() => slides.some(s => Boolean(s.notes)), [slides])
  const wPt = data?.slideWidth ?? 960
  const hPt = data?.slideHeight ?? 540

  useEffect(() => { setSlideIdx(0); setZoom('fit'); setSlideQuery('') }, [path])

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const update = () => { if (el.clientWidth > 40 && el.clientHeight > 40) setStageSize({ w: el.clientWidth, h: el.clientHeight }) }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new host.ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [showRail, showNotes, viewMode, loading, host])

  const fitScale = useMemo(() => {
    const pad = 48
    const availW = Math.max(240, stageSize.w - pad)
    const availH = Math.max(160, stageSize.h - pad)
    return Math.min(1.35, availW / wPt, availH / hPt)
  }, [stageSize, wPt, hPt])
  const effectiveScale = zoom === 'fit' ? fitScale : zoom
  const stepZoom = useCallback((up: boolean) => {
    setZoom(cur => {
      const base = cur === 'fit' ? fitScale : cur
      return Math.min(SLIDE_ZOOM.max, Math.max(SLIDE_ZOOM.min, Math.round(base * (up ? 1.2 : 0.82) * 100) / 100))
    })
  }, [fitScale])
  // Not React's onWheel: that one is passive, so the stage scrolled while it zoomed.
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => { if (e.ctrlKey || quick) { e.preventDefault(); stepZoom(e.deltaY < 0) } }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [quick, stepZoom, viewMode, loading])

  const matchingSlides = useMemo(() => {
    const q = slideQuery.trim().toLowerCase()
    if (!q) return slides.map((s, idx) => ({ slide: s, idx }))
    return slides
      .map((s, idx) => ({ slide: s, idx }))
      .filter(({ slide: s }) =>
        s.title.toLowerCase().includes(q)
        || s.lines.some(l => l.toLowerCase().includes(q))
        || Boolean(s.notes?.toLowerCase().includes(q))
        || Boolean(s.tables?.some(t => t.some(r => r.some(c => c.toLowerCase().includes(q)))))
      )
  }, [slides, slideQuery])

  useEffect(() => {
    if (error) {
      reportShown(id, `PPTX could not be shown: ${error}`)
      reportViewState(id, null)
      return
    }
    if (!data) return
    if (!current) {
      reportShown(id, `PPTX shown, ${total} slides (empty deck)`)
      reportViewState(id, { totalSlides: total })
      return
    }
    const titlePart = current.title ? `: "${current.title.slice(0, 60)}"` : ''
    reportShown(id, `PPTX shown, slide ${current.index} of ${total}${titlePart}`)
    reportViewState(id, {
      note: `slide ${current.index}/${total}`,
      activeSlide: current.index,
      totalSlides: total,
      slideTitle: current.title
    })
  }, [id, data, error, current, total])

  const step = useCallback((delta: number) => {
    setSlideIdx(i => Math.min(Math.max(0, slides.length - 1), Math.max(0, i + delta)))
  }, [slides.length])

  useEffect(() => {
    if (!active || viewMode !== 'slides') return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable || target.closest('[aria-modal="true"]'))) return
      if (e.ctrlKey && !e.altKey) {
        if (e.key === '=' || e.key === '+') { e.preventDefault(); stepZoom(true); return }
        if (e.key === '-') { e.preventDefault(); stepZoom(false); return }
        if (e.key === '0') { e.preventDefault(); setZoom('fit'); return }
      }
      if (slides.length < 2) return
      if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); step(1) }
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); step(-1) }
    }
    return keysOf(stageRef, onKey, false)
  }, [active, viewMode, slides.length, step, stepZoom])

  if (error) return <>{renderFallback(error)}</>
  if (loading || !data) return <div className="flex h-full flex-col">{renderBar({ path, onReload })}<div className="p-4 text-sm text-tx3">Loading presentation…</div></div>
  if (data.kind !== 'pptx') return <>{renderFallback('This file could not be read as a PowerPoint presentation.')}</>

  const copySlide = () => {
    if (!current) return
    const lines = [
      `# Slide ${current.index}: ${current.title}`,
      ...current.lines.map(l => `- ${l}`),
      ...(current.notes ? ['', `Notes: ${current.notes}`] : [])
    ]
    void window.shell.copy(lines.join('\n'))
  }
  const copyDeck = () => {
    const formatted = formatFileForAgent(path, 'slides', data, current ? { activeSlide: current.index, totalSlides: total, slideTitle: current.title } : undefined)
    void window.shell.copy(formatted)
  }
  const slideWidthPx = Math.max(240, Math.round(wPt * effectiveScale))

  return (
    <div className="flex h-full flex-col" data-viewer="slides">
      {renderBar({
        path,
        onReload,
        children: (
          <>
            {viewMode === 'slides' ? (
              <button type="button" className={`${ICON_BTN} ${showRail ? 'text-tx' : ''}`} aria-pressed={showRail} aria-label="Toggle slide list" title="Show or hide slide rail" onClick={() => setShowRail(v => !v)}>
                <PanelLeft {...ICON} />
              </button>
            ) : null}
            <button type="button" className={ICON_BTN} disabled={safeIdx <= 0} aria-label="Previous slide" title="Previous slide (Left arrow)" onClick={() => step(-1)}>
              <ChevronLeft {...ICON} />
            </button>
            <span className="num shrink-0 px-1 text-xs text-tx2" data-slide-counter>
              {slides.length > 0 ? `${safeIdx + 1} / ${total}` : '0 / 0'}
            </span>
            <button type="button" className={ICON_BTN} disabled={safeIdx >= slides.length - 1} aria-label="Next slide" title="Next slide (Right arrow)" onClick={() => step(1)}>
              <ChevronRight {...ICON} />
            </button>
            {viewMode === 'slides' ? (
              <>
                <span className="mx-0.5 h-3.5 w-px shrink-0 bg-ln-soft" aria-hidden="true" />
                <button type="button" className={ICON_BTN} aria-label="Zoom out slide" title="Zoom out (Ctrl + - or Ctrl + wheel)" onClick={() => stepZoom(false)}><Minus {...ICON} /></button>
                <span className="num w-11 shrink-0 text-center text-xs text-tx2" data-slide-zoom>{Math.round(effectiveScale * 100)}%</span>
                <button type="button" className={ICON_BTN} aria-label="Zoom in slide" title="Zoom in (Ctrl + + or Ctrl + wheel)" onClick={() => stepZoom(true)}><Plus {...ICON} /></button>
                <div className="flex shrink-0 gap-1" role="group" aria-label="Slide zoom">
                  <button type="button" className={`btn ${zoom === 'fit' ? '' : 'btn-quiet'}`} aria-pressed={zoom === 'fit'} title="Fit slide to canvas (Ctrl+0)" onClick={() => setZoom('fit')}>Fit</button>
                  <button type="button" className={`btn ${zoom === 1 ? '' : 'btn-quiet'}`} aria-pressed={zoom === 1} title="Show at 100% scale" onClick={() => setZoom(1)}>100%</button>
                </div>
              </>
            ) : null}
            <span className="mx-0.5 h-3.5 w-px shrink-0 bg-ln-soft" aria-hidden="true" />
            <div className="flex shrink-0 gap-1" role="group" aria-label="Presentation view">
              <button type="button" className={`btn ${viewMode === 'slides' ? '' : 'btn-quiet'}`} aria-pressed={viewMode === 'slides'} onClick={() => setViewMode('slides')}>Slides</button>
              <button type="button" className={`btn ${viewMode === 'outline' ? '' : 'btn-quiet'}`} aria-pressed={viewMode === 'outline'} onClick={() => setViewMode('outline')}>Outline</button>
            </div>
            {hasAnyNotes && viewMode === 'slides' ? (
              <button type="button" className={`btn ${showNotes ? '' : 'btn-quiet'} shrink-0`} aria-pressed={showNotes} title="Show or hide speaker notes" onClick={() => setShowNotes(v => !v)}>
                <StickyNote {...ICON} />Notes
              </button>
            ) : null}
            <button type="button" className="btn btn-quiet shrink-0" title="Copy current slide text and notes" onClick={copySlide}>
              <Copy {...ICON} />Slide
            </button>
            <button type="button" className="btn btn-quiet shrink-0" title="Copy full presentation text and notes" onClick={copyDeck}>
              <Copy {...ICON} />All
            </button>
          </>
        ),
        end: <span className="num shrink-0 px-1 text-xs text-tx3">{formatBytesShort(data.size)}</span>
      })}

      {slides.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 bg-sunk p-6 text-center text-sm text-tx3">
          <Presentation size={24} strokeWidth={1.5} />
          <p>No slides found in this presentation.</p>
        </div>
      ) : viewMode === 'outline' ? (
        <div className="min-h-0 flex-1 overflow-y-auto bg-sunk p-6" data-slides-outline>
          <div className="mx-auto max-w-[860px] space-y-4">
            {slides.map((s, idx) => (
              <article key={s.index} className="rounded-lg border border-ln-soft bg-bg p-4 shadow-card">
                <div className="mb-2 flex items-center gap-2">
                  <button
                    type="button"
                    className="num rounded bg-ac/15 px-2 py-0.5 text-xs font-medium text-act hover:bg-ac/25"
                    onClick={() => { setSlideIdx(idx); setViewMode('slides') }}
                  >
                    Slide {s.index}
                  </button>
                  <h3 className="min-w-0 flex-1 text-sm font-semibold text-tx">{s.title}</h3>
                </div>
                {s.lines.length > 0 ? (
                  <ul className="list-disc space-y-1 pl-4 text-sm text-tx2">
                    {s.lines.map((line, li) => <li key={li}>{line}</li>)}
                  </ul>
                ) : null}
                {(s.tables ?? []).map((tbl, ti) => (
                  <div key={ti} className="mt-3 overflow-x-auto rounded border border-ln-soft">
                    <table className="w-full text-left text-xs">
                      <tbody>
                        {tbl.map((row, ri) => (
                          <tr key={ri} className={ri === 0 ? 'bg-sf2 font-medium text-tx' : 'border-t border-ln-soft text-tx2'}>
                            {row.map((cell, ci) => <td key={ci} className="px-2.5 py-1.5">{cell}</td>)}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
                {(s.images ?? []).length > 0 ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {s.images!.map((img, ii) => (
                      <img key={ii} src={archiveMediaUrl(path, img, turn)} alt="" loading="lazy" className="max-h-36 rounded border border-ln-soft bg-sunk object-contain" />
                    ))}
                  </div>
                ) : null}
                {s.notes ? (
                  <div className="mt-3 rounded border border-ln-soft bg-bg2/60 px-3 py-2 text-xs text-tx3">
                    <span className="font-medium text-tx2">Speaker notes: </span>{s.notes}
                  </div>
                ) : null}
              </article>
            ))}
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden bg-sunk">
          {showRail ? (
            <aside aria-label="Slide list" className="flex w-[196px] shrink-0 flex-col border-r border-ln-soft bg-sb">
              <div className="shrink-0 border-b border-ln-soft p-2">
                <label className="input flex !h-7 w-full items-center gap-1.5 !px-2 !py-0">
                  <Search size={12} strokeWidth={1.5} className="shrink-0 text-tx3" />
                  <input
                    className="w-full min-w-0 bg-transparent text-xs text-tx outline-none placeholder:text-tx3"
                    placeholder="Find slide…"
                    aria-label="Find slide"
                    value={slideQuery}
                    onChange={e => setSlideQuery(e.target.value)}
                  />
                  {slideQuery ? <button type="button" className="icon-btn !h-4 !w-4 shrink-0" aria-label="Clear slide search" onClick={() => setSlideQuery('')}><X size={11} /></button> : null}
                </label>
              </div>
              <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2">
                {matchingSlides.length === 0 ? (
                  <p className="px-1 py-4 text-center text-xs text-tx3">No slides match "{slideQuery}".</p>
                ) : matchingSlides.map(({ slide: s, idx }) => {
                  const selected = idx === safeIdx
                  return (
                    <button
                      key={s.index}
                      type="button"
                      data-slide-thumb={s.index}
                      aria-current={selected ? 'true' : undefined}
                      onClick={() => setSlideIdx(idx)}
                      className={`flex w-full items-start gap-2 rounded-md border px-2 py-2 text-left transition-colors ${selected ? 'border-ac bg-sf2 text-tx shadow-card' : 'border-ln-soft bg-bg2/50 text-tx2 hover:border-ln hover:bg-bg2'}`}
                    >
                      <span className={`num mt-0.5 w-5 shrink-0 text-xs ${selected ? 'font-semibold text-ac' : 'text-tx3'}`}>{s.index}</span>
                      <span className="min-w-0 flex-1">
                        <span className="line-clamp-2 block text-xs font-medium leading-4 text-tx">{s.title}</span>
                        {s.lines.length > 0 ? <span className="mt-0.5 line-clamp-1 block text-xs text-tx3">{s.lines[0]}</span> : null}
                      </span>
                    </button>
                  )
                })}
                {total > slides.length ? (
                  <p className="num px-1 pt-1 text-xs text-tx3">{total - slides.length} more slides in file</p>
                ) : null}
              </div>
            </aside>
          ) : null}

          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {/* m-auto inside overflow-auto so zooming above 100% pans smoothly to the top-left corner without clipping. */}
            <div
              ref={stageRef}
              className="flex min-h-0 flex-1 overflow-auto p-6"
            >
              {current ? (
                <div className="m-auto shrink-0" style={{ width: slideWidthPx }}>
                  <SlideCanvas
                    filePath={path}
                    slide={current}
                    widthPt={wPt}
                    heightPt={hPt}
                    version={turn}
                    maxWidth={slideWidthPx}
                  />
                </div>
              ) : null}
            </div>
            {showNotes && current?.notes ? (
              <div className="max-h-[160px] shrink-0 overflow-y-auto border-t border-ln-soft bg-sb px-5 py-3">
                <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-tx3">
                  <StickyNote size={12} strokeWidth={1.5} />
                  <span>Speaker notes · Slide {current.index}</span>
                </div>
                <p className="whitespace-pre-wrap text-xs leading-5 text-tx2">{current.notes}</p>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  )
}

interface CellCoord { r: number; c: number }
interface CellRange { start: CellCoord; end: CellCoord }

function normRange(range: CellRange) {
  return {
    r0: Math.min(range.start.r, range.end.r),
    r1: Math.max(range.start.r, range.end.r),
    c0: Math.min(range.start.c, range.end.c),
    c1: Math.max(range.start.c, range.end.c)
  }
}

/** Interactive spreadsheet & CSV/TSV viewer + editor: cell/range selection, inline editing, Copy/Cut/Paste (TSV), Undo/Redo, +Row/+Col, multi-sheet switching, filter/sort, and format-preserving Save. */
export function SheetView({
  id, path, turn, quiet = false, onReload, end, renderBar, renderFallback
}: {
  id: string; path: string; turn: number; quiet?: boolean; onReload(): void; end?: React.ReactNode; renderBar: RenderBar; renderFallback: RenderFallback
}) {
  const { data, error, loading } = useFullPreview(path, turn)
  const two = useTwoClick()
  const gridRef = useRef<HTMLDivElement>(null)
  const [sheets, setSheets] = useState<SheetPreview[]>([])
  const [dirtySheets, setDirtySheets] = useState<Set<string>>(() => new Set())
  const [undoStack, setUndoStack] = useState<SheetPreview[][]>([])
  const [redoStack, setRedoStack] = useState<SheetPreview[][]>([])
  const [baseMtimeMs, setBaseMtimeMs] = useState(0)
  const [readOnly, setReadOnly] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [sheetIdx, setSheetIdx] = useState(0)
  const [filter, setFilter] = useState('')
  const [sort, setSort] = useState<{ col: number; dir: 'asc' | 'desc' } | null>(null)
  const [page, setPage] = useState(0)
  const [sel, setSel] = useState<CellRange | null>(null)
  const [editing, setEditing] = useState<{ r: number; c: number; draft: string } | null>(null)
  const dragging = useRef(false)
  const csvReadPrimed = useRef(false)
  const savedSheetsRef = useRef<SheetPreview[]>([])

  const isXlsx = data?.kind === 'xlsx'
  const isDirty = dirtySheets.size > 0
  const dirtyRef = useRef(isDirty)
  dirtyRef.current = isDirty

  const diffDirtySheets = (current: SheetPreview[], baseline: SheetPreview[]): Set<string> => {
    const out = new Set<string>()
    for (let i = 0; i < current.length; i += 1) {
      const cur = current[i]
      const base = baseline[i]
      if (!base || cur.rows.length !== base.rows.length) { out.add(cur.name); continue }
      for (let r = 0; r < cur.rows.length; r += 1) {
        const cr = cur.rows[r] ?? [], br = base.rows[r] ?? []
        if (cr.length !== br.length || cr.some((v, ci) => v !== br[ci])) { out.add(cur.name); break }
      }
    }
    return out
  }

  // Sync parsed sheets from disk without clobbering unsaved edits.
  useEffect(() => {
    if (!data || (data.kind !== 'xlsx' && data.kind !== 'csv')) return
    if (dirtyRef.current) return
    const loaded: SheetPreview[] = data.kind === 'xlsx' && data.sheets?.length
      ? cloneSheets(data.sheets)
      : [{ name: data.sheetName ?? data.name, rows: (data.rows ?? []).map(r => [...r]), totalRows: data.totalRows ?? (data.rows?.length ?? 0), totalCols: data.totalCols ?? (data.rows?.[0]?.length ?? 0), truncated: data.truncated }]
    savedSheetsRef.current = cloneSheets(loaded)
    setSheets(loaded)
    setDirtySheets(new Set())
    setUndoStack([])
    setRedoStack([])
    setBaseMtimeMs(data.mtimeMs)
    setReadOnly(Boolean(data.hermesOwned))
    hermesOwned.set(id, Boolean(data.hermesOwned))
    setConflict(false)
    setNotice(null)
    csvReadPrimed.current = false
  }, [data, id])

  useEffect(() => { setSheetIdx(0); setFilter(''); setSort(null); setPage(0); setSel(null); setEditing(null) }, [path])
  useEffect(() => { setPage(0); setSort(null); setSel(null); setEditing(null) }, [sheetIdx])
  useEffect(() => {
    const stopDrag = () => { dragging.current = false }
    return inEveryWindow(host => { host.addEventListener('mouseup', stopDrag); return () => host.removeEventListener('mouseup', stopDrag) })
  }, [])

  const safeSheetIdx = Math.min(Math.max(0, sheetIdx), Math.max(0, sheets.length - 1))
  const activeSheet = sheets[safeSheetIdx]
  // Prevent silent row/column truncation loss when editing a sheet exceeding the 2,000-row / 50-col inline cap.
  const sheetTruncated = Boolean(activeSheet?.truncated || (!isXlsx && data?.truncated))
  const effectiveReadOnly = readOnly || sheetTruncated

  useEffect(() => {
    if (!quiet) useTabs.getState().setDirty(id, isDirty)
  }, [id, isDirty, quiet])
  useEffect(() => () => { useTabs.getState().setDirty(id, false) }, [id])

  // Expose live unsaved sheet data to `canvas read` over the bridge.
  const sheetsRef = useRef(sheets)
  sheetsRef.current = sheets
  const activeSheetNameRef = useRef(activeSheet?.name ?? '')
  activeSheetNameRef.current = activeSheet?.name ?? ''
  useEffect(() => {
    if (quiet) return
    buffers.set(id, () => {
      const cur = sheetsRef.current
      if (!cur.length) return null
      if (!isXlsx) return serializeDelimited(cur[0].rows, extension(path) === 'tsv' ? '\t' : ',')
      return cur.map(s => {
        const mark = s.name === activeSheetNameRef.current ? ' [IN VIEW]' : ''
        return `## Sheet: ${s.name}${mark}\n${s.rows.map(r => r.join('\t')).join('\n')}`
      }).join('\n\n')
    })
    return () => { buffers.delete(id) }
  }, [id, quiet, isXlsx, path])

  const commitChange = useCallback((mutate: (draft: SheetPreview[]) => void) => {
    if (effectiveReadOnly) {
      setNotice(sheetTruncated ? 'Sheets over 2,000 rows or 50 columns are read-only here so saving never drops rows. Open in Excel to edit.' : 'This file is inside Hermes home and is read-only.')
      return
    }
    setSheets(prev => {
      const snap = cloneSheets(prev)
      setUndoStack(u => [...u.slice(-(MAX_HISTORY - 1)), snap])
      setRedoStack([])
      const next = cloneSheets(prev)
      mutate(next)
      setDirtySheets(diffDirtySheets(next, savedSheetsRef.current))
      return next
    })
    setNotice(null)
  }, [effectiveReadOnly, sheetTruncated])

  const undo = useCallback(() => {
    setUndoStack(u => {
      if (!u.length) return u
      const previous = u[u.length - 1]
      setRedoStack(r => [...r.slice(-(MAX_HISTORY - 1)), cloneSheets(sheetsRef.current)])
      setSheets(previous)
      setDirtySheets(diffDirtySheets(previous, savedSheetsRef.current))
      return u.slice(0, -1)
    })
  }, [])

  const redo = useCallback(() => {
    setRedoStack(r => {
      if (!r.length) return r
      const next = r[r.length - 1]
      setUndoStack(u => [...u.slice(-(MAX_HISTORY - 1)), cloneSheets(sheetsRef.current)])
      setSheets(next)
      setDirtySheets(diffDirtySheets(next, savedSheetsRef.current))
      return r.slice(0, -1)
    })
  }, [])

  const write = useCallback(async (force: boolean): Promise<boolean> => {
    if (effectiveReadOnly || !sheetsRef.current.length) return false
    try {
      let sent: SheetPreview[] // what this write carries; cells edited while it runs stay unsaved
      if (isXlsx) {
        sent = cloneSheets(sheetsRef.current)
        const updates: XlsxSheetUpdate[] = sent
          .filter(s => dirtySheets.size === 0 || dirtySheets.has(s.name))
          .map(s => ({ name: s.name, rows: s.rows }))
        const res = await window.files.writeXlsx(path, baseMtimeMs, updates, force)
        setBaseMtimeMs(res.mtimeMs)
      } else {
        // Ensure main's readForEdit baseline is initialized; never mark primed when a conflict is detected so a second Save cannot bypass CHANGED_ON_DISK.
        let base = baseMtimeMs
        if (!csvReadPrimed.current) {
          const r = await window.files.read(path)
          if (!force && Math.abs(r.mtimeMs - baseMtimeMs) > 1) {
            setConflict(true)
            return false
          }
          csvReadPrimed.current = true
          base = r.mtimeMs
        }
        const sep = extension(path) === 'tsv' ? '\t' : ','
        sent = cloneSheets(sheetsRef.current)
        const serialized = serializeDelimited(sent[0].rows, sep)
        const res = await window.files.write(path, serialized, force, base)
        setBaseMtimeMs(res.mtimeMs)
      }
      invalidatePreview(path)
      savedSheetsRef.current = sent
      const left = diffDirtySheets(sheetsRef.current, sent)
      setDirtySheets(left)
      setConflict(false)
      setNotice(null)
      return left.size === 0
    } catch (e) {
      if (rawMessage(e).includes('CHANGED_ON_DISK')) setConflict(true)
      else setNotice(cleanMessage(e))
      return false
    }
  }, [effectiveReadOnly, isXlsx, dirtySheets, path, baseMtimeMs])
  const save = useOneFlight(write)

  useEffect(() => {
    if (quiet) return
    savers.set(id, () => save())
    return () => { savers.delete(id) }
  }, [id, quiet, save])

  useEffect(() => {
    if (quiet) return
    if (error) {
      reportShown(id, `spreadsheet could not be shown: ${error}`)
      reportViewState(id, null)
      return
    }
    if (!data || !activeSheet) return
    const allNames = sheets.map(s => s.name)
    const sheetPart = isXlsx ? `sheet "${activeSheet.name}" (${safeSheetIdx + 1} of ${allNames.length}), ` : ''
    reportShown(id, `${isXlsx ? 'XLSX' : data.ext.toUpperCase()} shown, ${sheetPart}${activeSheet.rows.length} rows x ${activeSheet.totalCols} cols${isDirty ? ' (unsaved edits)' : ''}`)
    reportViewState(id, {
      note: isXlsx ? `sheet ${activeSheet.name}` : `${activeSheet.rows.length} rows`,
      activeSheet: activeSheet.name,
      sheetNames: allNames
    })
  }, [id, data, error, activeSheet, safeSheetIdx, sheets, quiet, isXlsx, isDirty])

  const allRows = useMemo(() => activeSheet?.rows ?? [], [activeSheet])
  const header = useMemo(() => allRows[0] ?? [], [allRows])
  const colCount = useMemo(() => Math.max(header.length, activeSheet?.totalCols ?? 0, ...allRows.map(r => r.length), 1), [header, activeSheet, allRows])
  const bodyRows = useMemo(() => allRows.slice(1).map((cells, i) => ({ rawRowIdx: i + 1, rowNum: i + 2, cells })), [allRows])

  const processed = useMemo(() => {
    const q = filter.trim().toLowerCase()
    const filtered = q ? bodyRows.filter(r => r.cells.some(c => c.toLowerCase().includes(q))) : bodyRows
    if (!sort) return filtered
    const { col, dir } = sort
    const sign = dir === 'asc' ? 1 : -1
    return [...filtered].sort((a, b) => {
      const av = (a.cells[col] ?? '').trim()
      const bv = (b.cells[col] ?? '').trim()
      const an = av !== '' ? Number(av.replace(/[$,%]/g, '')) : Number.NaN
      const bn = bv !== '' ? Number(bv.replace(/[$,%]/g, '')) : Number.NaN
      if (Number.isFinite(an) && Number.isFinite(bn)) return (an - bn) * sign
      return av.localeCompare(bv, undefined, { numeric: true, sensitivity: 'base' }) * sign
    })
  }, [bodyRows, filter, sort])

  const pageCount = Math.max(1, Math.ceil(processed.length / ROWS_PER_PAGE))
  const safePage = Math.min(page, pageCount - 1)
  const pageRows = useMemo(() => processed.slice(safePage * ROWS_PER_PAGE, (safePage + 1) * ROWS_PER_PAGE), [processed, safePage])
  // Ordered raw row indices currently visible on screen (row 0 = header + filtered/sorted body rows).
  const visibleRowIndices = useMemo(() => (allRows.length ? [0, ...processed.map(r => r.rawRowIdx)] : []), [allRows.length, processed])
  const isViewTransformed = Boolean(sort || filter.trim())

  const selectedRawRows = useCallback((range: CellRange): number[] => {
    if (!isViewTransformed) {
      const { r0, r1 } = normRange(range)
      const out: number[] = []
      for (let r = r0; r <= r1; r += 1) out.push(r)
      return out
    }
    const vStart = visibleRowIndices.indexOf(range.start.r)
    const vEnd = visibleRowIndices.indexOf(range.end.r)
    if (vStart < 0 && vEnd < 0) return []
    const a = vStart >= 0 ? vStart : vEnd
    const b = vEnd >= 0 ? vEnd : vStart
    return visibleRowIndices.slice(Math.min(a, b), Math.max(a, b) + 1)
  }, [isViewTransformed, visibleRowIndices])

  const selectedRowSet = useMemo(() => (sel ? new Set(selectedRawRows(sel)) : null), [sel, selectedRawRows])

  const setCellValue = useCallback((r: number, c: number, val: string) => {
    commitChange(draft => {
      const sh = draft[safeSheetIdx]
      if (!sh) return
      while (sh.rows.length <= r) sh.rows.push([])
      while (sh.rows[r].length <= c) sh.rows[r].push('')
      sh.rows[r][c] = val
      sh.totalRows = Math.max(sh.totalRows, sh.rows.length)
      sh.totalCols = Math.max(sh.totalCols, c + 1)
    })
  }, [commitChange, safeSheetIdx])

  const copySelection = useCallback(() => {
    if (!sel || !activeSheet) return
    const { c0, c1 } = normRange(sel)
    const targetRows = selectedRawRows(sel)
    const lines: string[] = []
    for (const r of targetRows) {
      const vals: string[] = []
      for (let c = c0; c <= c1; c += 1) vals.push(activeSheet.rows[r]?.[c] ?? '')
      lines.push(vals.join('\t'))
    }
    void window.shell.copy(lines.join('\n'))
  }, [sel, activeSheet, selectedRawRows])

  const clearSelection = useCallback(() => {
    if (!sel) return
    const { c0, c1 } = normRange(sel)
    const targetRows = selectedRawRows(sel)
    if (!targetRows.length) return
    commitChange(draft => {
      const sh = draft[safeSheetIdx]
      if (!sh) return
      for (const r of targetRows) {
        if (!sh.rows[r]) continue
        for (let c = c0; c <= c1; c += 1) {
          if (c < sh.rows[r].length) sh.rows[r][c] = ''
        }
      }
    })
  }, [sel, selectedRawRows, commitChange, safeSheetIdx])

  const cutSelection = useCallback(() => {
    if (!sel) return
    copySelection()
    clearSelection()
  }, [sel, copySelection, clearSelection])

  const pasteMatrixAt = useCallback((matrix: string[][]) => {
    if (!matrix.length) return
    const anchor = sel ? normRange(sel) : { r0: 0, c0: 0 }
    const startRawR = sel ? sel.start.r : 0
    const startVisIdx = isViewTransformed ? visibleRowIndices.indexOf(startRawR) : -1
    const baseLen = sheetsRef.current[safeSheetIdx]?.rows.length ?? 0
    const targetRows: number[] = []
    let nextAppend = baseLen
    for (let dr = 0; dr < matrix.length; dr += 1) {
      if (isViewTransformed) {
        if (startVisIdx >= 0 && startVisIdx + dr < visibleRowIndices.length) targetRows.push(visibleRowIndices[startVisIdx + dr])
        else targetRows.push(nextAppend++)
      } else {
        targetRows.push(anchor.r0 + dr)
      }
    }
    commitChange(draft => {
      const sh = draft[safeSheetIdx]
      if (!sh) return
      for (let dr = 0; dr < matrix.length; dr += 1) {
        const rr = targetRows[dr]
        while (sh.rows.length <= rr) sh.rows.push([])
        const rowVals = matrix[dr]
        for (let dc = 0; dc < rowVals.length; dc += 1) {
          const cc = anchor.c0 + dc
          while (sh.rows[rr].length <= cc) sh.rows[rr].push('')
          sh.rows[rr][cc] = rowVals[dc]
          if (cc + 1 > sh.totalCols) sh.totalCols = cc + 1
        }
      }
      sh.totalRows = Math.max(sh.totalRows, sh.rows.length)
    })
    const maxW = Math.max(1, ...matrix.map(r => r.length))
    setSel({ start: { r: isViewTransformed ? startRawR : anchor.r0, c: anchor.c0 }, end: { r: targetRows[targetRows.length - 1], c: anchor.c0 + maxW - 1 } })
  }, [sel, isViewTransformed, visibleRowIndices, commitChange, safeSheetIdx])

  const pasteFromClipboard = useCallback(async () => {
    const raw = await readClipboardText()
    if (!raw) { setNotice('Clipboard is empty (or press Ctrl+V directly inside the grid).'); return }
    pasteMatrixAt(parseTsvClipboard(raw))
  }, [pasteMatrixAt])

  const addRow = useCallback(() => {
    commitChange(draft => {
      const sh = draft[safeSheetIdx]
      if (!sh) return
      sh.rows.push(Array.from({ length: colCount }, () => ''))
      sh.totalRows = Math.max(sh.totalRows, sh.rows.length)
    })
  }, [commitChange, safeSheetIdx, colCount])

  const addColumn = useCallback(() => {
    commitChange(draft => {
      const sh = draft[safeSheetIdx]
      if (!sh) return
      const nextCol = colCount
      if (sh.rows.length === 0) sh.rows.push([])
      for (let r = 0; r < sh.rows.length; r += 1) {
        while (sh.rows[r].length <= nextCol) sh.rows[r].push(r === 0 ? `Column ${nextCol + 1}` : '')
      }
      sh.totalCols = nextCol + 1
    })
  }, [commitChange, safeSheetIdx, colCount])

  const commitInlineEdit = useCallback(() => {
    if (!editing) return
    const curVal = activeSheet?.rows[editing.r]?.[editing.c] ?? ''
    if (editing.draft !== curVal) setCellValue(editing.r, editing.c, editing.draft)
    setEditing(null)
  }, [editing, activeSheet, setCellValue])

  const handleGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null
    const inInput = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'))
    if (e.ctrlKey && !e.altKey) {
      const k = e.key.toLowerCase()
      if (k === 's') { e.preventDefault(); void save(); return }
      if (inInput) return
      if (k === 'c' && sel) { e.preventDefault(); copySelection(); return }
      if (k === 'x' && sel && !effectiveReadOnly) { e.preventDefault(); cutSelection(); return }
      if (k === 'z' && !e.shiftKey && !effectiveReadOnly) { e.preventDefault(); undo(); return }
      if ((k === 'y' || (k === 'z' && e.shiftKey)) && !effectiveReadOnly) { e.preventDefault(); redo(); return }
      return
    }
    if (inInput || !sel) return
    const { r, c } = sel.end
    const maxR = Math.max(0, allRows.length - 1)
    const maxC = Math.max(0, colCount - 1)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      let nr = r
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const delta = e.key === 'ArrowDown' ? 1 : -1
        if (isViewTransformed && visibleRowIndices.length) {
          const curVis = visibleRowIndices.indexOf(r)
          const nextVis = Math.min(visibleRowIndices.length - 1, Math.max(0, (curVis >= 0 ? curVis : 0) + delta))
          nr = visibleRowIndices[nextVis]
        } else {
          nr = Math.min(maxR, Math.max(0, r + delta))
        }
      }
      const nc = Math.min(maxC, Math.max(0, c + (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0)))
      setSel(e.shiftKey ? { start: sel.start, end: { r: nr, c: nc } } : { start: { r: nr, c: nc }, end: { r: nr, c: nc } })
    } else if (e.key === 'Tab') {
      e.preventDefault()
      const nc = Math.min(maxC, Math.max(0, c + (e.shiftKey ? -1 : 1)))
      setSel({ start: { r, c: nc }, end: { r, c: nc } })
    } else if ((e.key === 'Enter' || e.key === 'F2') && !effectiveReadOnly) {
      e.preventDefault()
      setEditing({ r, c, draft: activeSheet?.rows[r]?.[c] ?? '' })
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && !effectiveReadOnly) {
      e.preventDefault()
      clearSelection()
    } else if (e.key === 'Escape') {
      setSel(null)
    }
  }

  const handleGridPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
    if (effectiveReadOnly) return
    const text = e.clipboardData?.getData('text/plain') ?? ''
    if (!text) return
    e.preventDefault()
    pasteMatrixAt(parseTsvClipboard(text))
  }

  if (error) return <>{renderFallback(error)}</>
  if (loading || !data) return <div className="flex h-full flex-col">{renderBar({ path, onReload, end })}<div className="p-4 text-sm text-tx3">Loading table…</div></div>
  if (data.kind !== 'xlsx' && data.kind !== 'csv') return <>{renderFallback('This file could not be read as a spreadsheet or delimited table.')}</>

  const toggleSort = (col: number) => {
    setPage(0)
    setSort(cur => (!cur || cur.col !== col ? { col, dir: 'asc' } : cur.dir === 'asc' ? { col, dir: 'desc' } : null))
  }

  const copyAllTsv = () => {
    const out = [header, ...processed.map(r => r.cells)].map(r => r.join('\t')).join('\n')
    void window.shell.copy(out)
  }

  const selBounds = sel ? normRange(sel) : null
  const anchorVal = sel ? (activeSheet?.rows[sel.start.r]?.[sel.start.c] ?? '') : ''
  const rangeLabel = selBounds
    ? (selBounds.r0 === selBounds.r1 && selBounds.c0 === selBounds.c1
      ? `${colLetter(selBounds.c0)}${selBounds.r0 + 1}`
      : `${colLetter(selBounds.c0)}${selBounds.r0 + 1}:${colLetter(selBounds.c1)}${selBounds.r1 + 1}`)
    : ''
  const cols = Array.from({ length: colCount }, (_, i) => i)

  return (
    <div
      ref={gridRef}
      tabIndex={-1}
      className="flex h-full flex-col outline-none"
      data-viewer="sheet"
      onKeyDown={handleGridKeyDown}
      onPaste={handleGridPaste}
    >
      {renderBar({
        path,
        onReload: isDirty ? undefined : onReload,
        children: (
          <>
            {effectiveReadOnly ? (
              <span
                className="set-chip bg-sf3 text-tx3"
                title={sheetTruncated ? 'Sheets over 2,000 rows or 50 columns are read-only here so saving never drops rows. Open in Excel to edit.' : "This file is inside Hermes's own folder and is read-only here"}
              >
                {sheetTruncated ? 'Read-only (large sheet)' : 'Read-only'}
              </span>
            ) : (
              <button type="button" className="btn shrink-0" disabled={!isDirty} title={isDirty ? 'Save spreadsheet edits (Ctrl+S)' : 'No unsaved changes'} onClick={() => void save()}>
                <Save {...ICON} />Save
              </button>
            )}
            <button type="button" className={ICON_BTN} disabled={!sel || effectiveReadOnly} aria-label="Cut selection" title="Cut selected cells (Ctrl+X)" onClick={cutSelection}><Scissors {...ICON} /></button>
            <button type="button" className={ICON_BTN} disabled={!sel} aria-label="Copy selection" title="Copy selected cells as TSV (Ctrl+C)" onClick={copySelection}><Copy {...ICON} /></button>
            <button type="button" className={ICON_BTN} disabled={effectiveReadOnly} aria-label="Paste cells" title="Paste TSV/text at active cell (Ctrl+V)" onClick={() => void pasteFromClipboard()}><ClipboardPaste {...ICON} /></button>
            <button type="button" className={ICON_BTN} disabled={undoStack.length === 0 || effectiveReadOnly} aria-label="Undo edit" title="Undo (Ctrl+Z)" onClick={undo}><Undo2 {...ICON} /></button>
            <button type="button" className={ICON_BTN} disabled={redoStack.length === 0 || effectiveReadOnly} aria-label="Redo edit" title="Redo (Ctrl+Y)" onClick={redo}><Redo2 {...ICON} /></button>
            {!effectiveReadOnly ? (
              <>
                <button type="button" className="btn btn-quiet shrink-0" title="Append a blank row" onClick={addRow}><Rows3 {...ICON} />+Row</button>
                <button type="button" className="btn btn-quiet shrink-0" title="Append a new column" onClick={addColumn}><Columns3 {...ICON} />+Col</button>
              </>
            ) : null}
            <span className="mx-0.5 h-3.5 w-px shrink-0 bg-ln-soft" aria-hidden="true" />
            <label className="input flex !h-7 w-36 shrink-0 items-center gap-1.5 !px-2 !py-0">
              <Search size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
              <input
                className="w-full min-w-0 bg-transparent text-xs text-tx outline-none placeholder:text-tx3"
                placeholder="Filter rows…"
                aria-label="Filter rows"
                value={filter}
                onChange={e => { setFilter(e.target.value); setPage(0) }}
              />
              {filter ? (
                <button type="button" className="icon-btn !h-4 !w-4 shrink-0" aria-label="Clear row filter" onClick={() => { setFilter(''); setPage(0) }}>
                  <X size={11} strokeWidth={1.5} />
                </button>
              ) : null}
            </label>
            <span className="num shrink-0 px-1 text-xs text-tx3">
              {filter.trim() ? `${processed.length} / ${bodyRows.length}` : `${allRows.length}×${colCount}`}
            </span>
            <button type="button" className="btn btn-quiet shrink-0" title="Copy all visible rows as tab-separated values" onClick={copyAllTsv}>
              Copy all
            </button>
          </>
        ),
        end: (
          <>
            {pageCount > 1 ? (
              <div className="flex shrink-0 items-center gap-1">
                <button type="button" className="btn btn-quiet w-6 shrink-0 justify-center px-0" disabled={safePage <= 0} aria-label="Previous rows page" onClick={() => setPage(p => Math.max(0, p - 1))}><ChevronLeft size={13} /></button>
                <span className="num text-xs text-tx3">{safePage + 1}/{pageCount}</span>
                <button type="button" className="btn btn-quiet w-6 shrink-0 justify-center px-0" disabled={safePage >= pageCount - 1} aria-label="Next rows page" onClick={() => setPage(p => Math.min(pageCount - 1, p + 1))}><ChevronRight size={13} /></button>
              </div>
            ) : null}
            {end}
          </>
        )
      })}

      {conflict ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 bg-sf px-3 py-2 text-sm">
          <span className="text-rk">This spreadsheet changed on disk.</span>
          <button
            type="button"
            className={`btn ${two.armed === 'sheet-reload' ? 'btn-danger' : 'btn-secondary'}`}
            onClick={() => { if (two.confirm('sheet-reload')) { setDirtySheets(new Set()); setConflict(false); onReload() } }}
          >
            {two.armed === 'sheet-reload' ? 'Click again to lose edits & reload' : 'Reload from disk (lose my edits)'}
          </button>
          <button
            type="button"
            className={`btn ${two.armed === 'sheet-overwrite' ? 'btn-danger' : 'btn-secondary'}`}
            onClick={() => { if (two.confirm('sheet-overwrite')) void save(true) }}
          >
            {two.armed === 'sheet-overwrite' ? 'Click again to overwrite disk file' : 'Overwrite disk version with mine'}
          </button>
        </div>
      ) : null}
      {notice ? <div className="shrink-0 bg-sf px-3 py-1.5 text-xs text-rk">{notice}</div> : null}

      {sel ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-ln-soft bg-bg2 px-3 py-1.5 text-xs" data-cell-inspector>
          <span className="num rounded bg-sf2 px-1.5 py-0.5 font-medium text-ac">{rangeLabel}</span>
          {effectiveReadOnly ? (
            <span className="num min-w-0 flex-1 break-all text-tx">{anchorVal || '(empty)'}</span>
          ) : (
            <input
              aria-label={`Edit cell ${rangeLabel}`}
              className="input !h-6 min-w-0 flex-1 !px-2 text-xs text-tx"
              value={anchorVal}
              onChange={e => setCellValue(sel.start.r, sel.start.c, e.target.value)}
            />
          )}
          <button type="button" className="btn btn-quiet !h-6 shrink-0 px-2 text-xs" onClick={copySelection}>
            <Copy size={12} strokeWidth={1.5} />Copy
          </button>
          <button type="button" className="icon-btn !h-5 !w-5 shrink-0" aria-label="Close cell bar" onClick={() => setSel(null)}><X size={12} /></button>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-auto bg-sunk select-none">
        {allRows.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-sm text-tx3">
            <FileSpreadsheet size={24} strokeWidth={1.5} />
            <p>This sheet has no cells.</p>
          </div>
        ) : (
          <table className="w-max min-w-full text-left text-xs" style={{ borderCollapse: 'collapse' }}>
            <thead className="sticky top-0 z-10 bg-sb">
              <tr className="border-b border-ln">
                <th className="num sticky left-0 z-20 w-12 border-r border-ln-soft bg-sb px-2 py-1.5 text-right font-medium text-tx3">#</th>
                {cols.map(ci => {
                  const activeSort = sort?.col === ci ? sort.dir : null
                  const inSel = Boolean(selBounds && selectedRowSet?.has(0) && ci >= selBounds.c0 && ci <= selBounds.c1)
                  const isEditingHead = Boolean(editing && editing.r === 0 && editing.c === ci)
                  return (
                    <th
                      key={ci}
                      onClick={e => {
                        gridRef.current?.focus()
                        const coord = { r: 0, c: ci }
                        setSel(e.shiftKey && sel ? { start: sel.start, end: coord } : { start: coord, end: coord })
                      }}
                      onDoubleClick={() => { if (!effectiveReadOnly) setEditing({ r: 0, c: ci, draft: header[ci] ?? '' }) }}
                      className={`max-w-[260px] border-r border-ln-soft px-2.5 py-1.5 font-medium text-tx ${inSel ? 'bg-ac/15' : ''}`}
                    >
                      {isEditingHead ? (
                        <input
                          autoFocus
                          aria-label={`Edit header ${colLetter(ci)}1`}
                          className="w-full bg-bg px-1 py-0.5 text-xs text-tx outline-none"
                          value={editing!.draft}
                          onChange={e => setEditing(ed => (ed ? { ...ed, draft: e.target.value } : null))}
                          onBlur={commitInlineEdit}
                          onKeyDown={e => {
                            if (e.key === 'Enter') { e.preventDefault(); commitInlineEdit() }
                            else if (e.key === 'Escape') { e.preventDefault(); setEditing(null) }
                          }}
                        />
                      ) : (
                        <div className="flex w-full items-center gap-1">
                          <span className="num shrink-0 text-tx3">{colLetter(ci)}</span>
                          <span className="min-w-0 flex-1 truncate">{header[ci] ?? ''}</span>
                          <button
                            type="button"
                            className="icon-btn !h-4 !w-4 shrink-0 text-tx3 hover:text-ac"
                            aria-label={`Sort by column ${colLetter(ci)}`}
                            title={`Sort by column ${colLetter(ci)}`}
                            onClick={e => { e.stopPropagation(); toggleSort(ci) }}
                          >
                            {activeSort === 'asc' ? <ArrowUp size={11} className="text-ac" /> : activeSort === 'desc' ? <ArrowDown size={11} className="text-ac" /> : <ArrowUp size={11} className="opacity-35" />}
                          </button>
                        </div>
                      )}
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-ln/60 bg-bg">
              {pageRows.map(row => (
                <tr key={row.rowNum} className="hover:bg-sf/60">
                  <td className="num sticky left-0 border-r border-ln-soft bg-sb/80 px-2 py-1 text-right text-tx3">{row.rowNum}</td>
                  {cols.map(ci => {
                    const val = row.cells[ci] ?? ''
                    const r = row.rawRowIdx
                    const inSel = Boolean(selBounds && selectedRowSet?.has(r) && ci >= selBounds.c0 && ci <= selBounds.c1)
                    const isAnchor = Boolean(sel && sel.start.r === r && sel.start.c === ci)
                    const isEditingCell = Boolean(editing && editing.r === r && editing.c === ci)
                    return (
                      <td
                        key={ci}
                        data-cell={`${colLetter(ci)}${row.rowNum}`}
                        onMouseDown={e => {
                          if (e.button !== 0) return
                          gridRef.current?.focus()
                          if (editing && (editing.r !== r || editing.c !== ci)) commitInlineEdit()
                          const coord = { r, c: ci }
                          dragging.current = true
                          setSel(e.shiftKey && sel ? { start: sel.start, end: coord } : { start: coord, end: coord })
                        }}
                        onClick={e => {
                          if (sel && sel.start.r === r && sel.start.c === ci && sel.end.r === r && sel.end.c === ci) return
                          gridRef.current?.focus()
                          const coord = { r, c: ci }
                          setSel(e.shiftKey && sel ? { start: sel.start, end: coord } : { start: coord, end: coord })
                        }}
                        onMouseEnter={() => {
                          if (dragging.current && sel) setSel({ start: sel.start, end: { r, c: ci } })
                        }}
                        onDoubleClick={() => {
                          if (!effectiveReadOnly) setEditing({ r, c: ci, draft: val })
                        }}
                        className={`max-w-[260px] cursor-default truncate border-r border-ln/50 px-2.5 py-1 text-tx2 ${inSel ? 'bg-ac/15 text-tx' : ''} ${isAnchor ? 'shadow-[inset_0_0_0_1px_var(--ac)]' : ''}`}
                      >
                        {isEditingCell ? (
                          <input
                            autoFocus
                            aria-label={`Edit cell ${colLetter(ci)}${row.rowNum}`}
                            className="w-full bg-bg px-1 py-0 text-xs text-tx outline-none"
                            value={editing!.draft}
                            onChange={e => setEditing(ed => (ed ? { ...ed, draft: e.target.value } : null))}
                            onBlur={commitInlineEdit}
                            onKeyDown={e => {
                              if (e.key === 'Enter') { e.preventDefault(); commitInlineEdit() }
                              else if (e.key === 'Escape') { e.preventDefault(); setEditing(null) }
                            }}
                          />
                        ) : val}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {(sheets.length > 1 || activeSheet?.truncated) ? (
        <div className="flex h-8 shrink-0 items-center gap-1 overflow-x-auto border-t border-ln-soft bg-sb px-2">
          {sheets.map((sh, i) => (
            <button
              key={`${sh.name}-${i}`}
              type="button"
              data-sheet-tab={sh.name}
              aria-pressed={i === safeSheetIdx}
              onClick={() => setSheetIdx(i)}
              className={`flex h-6 shrink-0 items-center gap-1.5 rounded px-2.5 text-xs transition-colors ${i === safeSheetIdx ? 'bg-sf2 font-medium text-tx shadow-[inset_0_-2px_0_var(--ac)]' : 'text-tx2 hover:bg-bg2 hover:text-tx'}`}
            >
              <span className="max-w-[160px] truncate">{sh.name}</span>
              <span className="num text-tx3">{sh.rows.length}</span>
            </button>
          ))}
          {activeSheet?.truncated ? (
            <span className="num ml-auto shrink-0 px-2 text-xs text-tx3">
              Showing first {allRows.length} of {activeSheet.totalRows} rows
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

interface EditableDocxBlock extends DocxBlock {
  uid: string
  deleted?: boolean
  modified?: boolean
  isNew?: boolean
}

function cloneDocBlocks(blocks: EditableDocxBlock[]): EditableDocxBlock[] {
  return blocks.map(b => ({ ...b, ...(b.table ? { table: b.table.map(r => [...r]) } : {}) }))
}

/** Native Word (.docx) reader + structured block/table editor with Zoom, word count, Find, Undo/Redo, and format-preserving Save. */
export function DocumentView({
  id, path, turn, onReload, renderBar, renderFallback
}: {
  id: string; path: string; turn: number; onReload(): void; renderBar: RenderBar; renderFallback: RenderFallback
}) {
  const { data, error, loading } = useFullPreview(path, turn)
  const two = useTwoClick()
  const [blocks, setBlocks] = useState<EditableDocxBlock[]>([])
  const [undoStack, setUndoStack] = useState<EditableDocxBlock[][]>([])
  const [redoStack, setRedoStack] = useState<EditableDocxBlock[][]>([])
  const [mode, setMode] = useState<'view' | 'edit'>('view')
  const [zoom, setZoom] = useState(1)
  const [query, setQuery] = useState('')
  const [baseMtimeMs, setBaseMtimeMs] = useState(0)
  const [readOnly, setReadOnly] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const uidCounter = useRef(0)
  // Read-only while a save runs: the re-read replaces the blocks, so anything typed meanwhile would be lost.
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)

  const isDirty = useMemo(() => blocks.some(b => b.modified || b.deleted || b.isNew), [blocks])
  const dirtyRef = useRef(isDirty)
  dirtyRef.current = isDirty

  useEffect(() => {
    if (!data || data.kind !== 'docx') return
    if (dirtyRef.current) return
    const loaded: EditableDocxBlock[] = (data.blocks ?? []).map((b, i) => ({
      ...b,
      ...(b.table ? { table: b.table.map(r => [...r]) } : {}),
      uid: `orig-${i}-${b.bodyIndex ?? i}`
    }))
    setBlocks(loaded)
    setUndoStack([])
    setRedoStack([])
    setBaseMtimeMs(data.mtimeMs)
    setReadOnly(Boolean(data.hermesOwned))
    hermesOwned.set(id, Boolean(data.hermesOwned))
    setConflict(false)
    setNotice(null)
  }, [data, id])

  useEffect(() => { setMode('view'); setQuery(''); setZoom(1) }, [path])
  useEffect(() => { useTabs.getState().setDirty(id, isDirty) }, [id, isDirty])
  useEffect(() => () => { useTabs.getState().setDirty(id, false) }, [id])

  const liveBlocks = useMemo(() => blocks.filter(b => !b.deleted), [blocks])
  const tableCount = useMemo(() => liveBlocks.filter(b => Boolean(b.table?.length)).length, [liveBlocks])
  const wordCount = useMemo(() => {
    let words = 0
    for (const b of liveBlocks) {
      if (b.text) words += b.text.trim().split(/\s+/).filter(Boolean).length
      if (b.table) for (const r of b.table) for (const c of r) words += c.trim().split(/\s+/).filter(Boolean).length
    }
    return words
  }, [liveBlocks])

  // Expose live unsaved Word text to `canvas read`.
  const blocksRef = useRef(blocks)
  blocksRef.current = blocks
  useEffect(() => {
    buffers.set(id, () => {
      const cur = blocksRef.current.filter(b => !b.deleted)
      return cur.map(b => {
        if (b.image) return `[Embedded image: ${b.image}]`
        if (b.table?.length) return b.table.map(r => r.join('\t')).join('\n')
        return b.level > 0 ? `${'#'.repeat(b.level)} ${b.text}` : b.list ? `- ${b.text}` : b.text
      }).join('\n\n')
    })
    return () => { buffers.delete(id) }
  }, [id])

  useEffect(() => {
    if (error) {
      reportShown(id, `DOCX could not be shown: ${error}`)
      reportViewState(id, null)
      return
    }
    if (!data) return
    reportShown(id, `DOCX ${mode === 'edit' ? 'editing' : 'shown'}, ${liveBlocks.length} blocks, ${wordCount} words${tableCount ? `, ${tableCount} tables` : ''}${isDirty ? ' (unsaved edits)' : ''}`)
    reportViewState(id, { note: `${wordCount} words` })
  }, [id, data, error, mode, liveBlocks.length, wordCount, tableCount, isDirty])

  const mutateBlocks = useCallback((fn: (draft: EditableDocxBlock[]) => void) => {
    if (savingRef.current) return
    if (readOnly) { setNotice('This file is inside Hermes home and is read-only.'); return }
    setBlocks(prev => {
      setUndoStack(u => [...u.slice(-(MAX_HISTORY - 1)), cloneDocBlocks(prev)])
      setRedoStack([])
      const next = cloneDocBlocks(prev)
      fn(next)
      return next
    })
    setNotice(null)
  }, [readOnly])

  const undo = useCallback(() => {
    if (savingRef.current) return
    setUndoStack(u => {
      if (!u.length) return u
      const prev = u[u.length - 1]
      setRedoStack(r => [...r.slice(-(MAX_HISTORY - 1)), cloneDocBlocks(blocksRef.current)])
      setBlocks(prev)
      return u.slice(0, -1)
    })
  }, [])

  const redo = useCallback(() => {
    if (savingRef.current) return
    setRedoStack(r => {
      if (!r.length) return r
      const next = r[r.length - 1]
      setUndoStack(u => [...u.slice(-(MAX_HISTORY - 1)), cloneDocBlocks(blocksRef.current)])
      setBlocks(next)
      return r.slice(0, -1)
    })
  }, [])

  const write = useCallback(async (force: boolean): Promise<boolean> => {
    if (readOnly) return false
    const ops: DocxEditOp[] = []
    for (const b of blocksRef.current) {
      if (b.isNew && !b.deleted) {
        ops.push({ kind: 'paragraph', text: b.text, level: b.level })
      } else if (b.deleted && typeof b.bodyIndex === 'number') {
        ops.push({ kind: b.table ? 'table' : 'paragraph', bodyIndex: b.bodyIndex, deleted: true })
      } else if (b.modified && typeof b.bodyIndex === 'number') {
        if (b.table) ops.push({ kind: 'table', bodyIndex: b.bodyIndex, rows: b.table })
        else ops.push({ kind: 'paragraph', bodyIndex: b.bodyIndex, text: b.text, level: b.level })
      }
    }
    if (ops.length === 0) return true
    savingRef.current = true
    setSaving(true)
    try {
      const res = await window.files.writeDocx(path, baseMtimeMs, ops, force)
      setBaseMtimeMs(res.mtimeMs)
      invalidatePreview(path)
      setConflict(false)
      setNotice(null)
      // Re-fetch cleanly so newly appended blocks acquire their real `<w:body>` indices, and clear undo/redo so pre-save indices can never corrupt a second save.
      const fresh = await window.files.preview(path, 'full')
      if (fresh.kind === 'docx') {
        setBlocks((fresh.blocks ?? []).map((b, i) => ({
          ...b,
          ...(b.table ? { table: b.table.map(r => [...r]) } : {}),
          uid: `orig-${i}-${b.bodyIndex ?? i}`
        })))
      } else {
        setBlocks(prev => prev.filter(b => !b.deleted).map(b => ({ ...b, modified: false, isNew: false })))
      }
      setUndoStack([])
      setRedoStack([])
      return true
    } catch (e) {
      if (rawMessage(e).includes('CHANGED_ON_DISK')) setConflict(true)
      else setNotice(cleanMessage(e))
      return false
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }, [readOnly, path, baseMtimeMs])
  const save = useOneFlight(write)

  useEffect(() => {
    savers.set(id, () => save())
    return () => { savers.delete(id) }
  }, [id, save])

  const visibleBlocks = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return liveBlocks
    return liveBlocks.filter(b => b.text.toLowerCase().includes(q) || Boolean(b.table?.some(r => r.some(c => c.toLowerCase().includes(q)))))
  }, [liveBlocks, query])

  if (error) return <>{renderFallback(error)}</>
  if (loading || !data) return <div className="flex h-full flex-col">{renderBar({ path, onReload })}<div className="p-4 text-sm text-tx3">Loading document…</div></div>
  if (data.kind !== 'docx') return <>{renderFallback('This file could not be read as a Word document.')}</>

  const copyText = () => {
    const txt = buffers.get(id)?.() ?? formatFileForAgent(path, 'docx', data)
    void window.shell.copy(txt)
  }

  const addBlock = (level: number) => {
    setMode('edit')
    mutateBlocks(draft => {
      draft.push({ uid: `new-${++uidCounter.current}`, level, text: '', isNew: true, modified: true })
    })
  }

  const stepDocZoom = (up: boolean) => setZoom(z => Math.min(2, Math.max(0.6, Math.round((z + (up ? 0.15 : -0.15)) * 100) / 100)))

  return (
    <div
      className="flex h-full flex-col"
      data-viewer="docx"
      onKeyDown={e => {
        if (e.ctrlKey && !e.altKey && e.key.toLowerCase() === 's') { e.preventDefault(); void save() }
      }}
    >
      {renderBar({
        path,
        onReload: isDirty ? undefined : onReload,
        children: (
          <>
            {readOnly ? (
              <span className="set-chip bg-sf3 text-tx3" title="This file is inside Hermes's own folder and is read-only here">Read-only</span>
            ) : (
              <>
                <div className="flex shrink-0 gap-1" role="group" aria-label="Document mode">
                  <button type="button" className={`btn ${mode === 'view' ? '' : 'btn-quiet'}`} aria-pressed={mode === 'view'} onClick={() => setMode('view')}>View</button>
                  <button type="button" className={`btn ${mode === 'edit' ? '' : 'btn-quiet'}`} aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}>Edit</button>
                </div>
                {mode === 'edit' || isDirty ? (
                  <>
                    <button type="button" className="btn shrink-0" disabled={!isDirty || saving} title={isDirty ? 'Save edits back into this Word document (Ctrl+S)' : 'No unsaved changes'} onClick={() => void save()}>
                      <Save {...ICON} />Save
                    </button>
                    <button type="button" className={ICON_BTN} disabled={saving || undoStack.length === 0} aria-label="Undo document edit" title="Undo" onClick={undo}><Undo2 {...ICON} /></button>
                    <button type="button" className={ICON_BTN} disabled={saving || redoStack.length === 0} aria-label="Redo document edit" title="Redo" onClick={redo}><Redo2 {...ICON} /></button>
                    <button type="button" className="btn btn-quiet shrink-0" disabled={saving} title="Add heading at end of document" onClick={() => addBlock(2)}><Heading2 {...ICON} />+Heading</button>
                    <button type="button" className="btn btn-quiet shrink-0" disabled={saving} title="Add paragraph at end of document" onClick={() => addBlock(0)}><Plus {...ICON} />+Para</button>
                  </>
                ) : null}
              </>
            )}
            {mode === 'view' ? (
              <>
                <button type="button" className={ICON_BTN} aria-label="Zoom out document" title="Smaller text" onClick={() => stepDocZoom(false)}><Minus {...ICON} /></button>
                <span className="num w-11 shrink-0 text-center text-xs text-tx2" data-doc-zoom>{Math.round(zoom * 100)}%</span>
                <button type="button" className={ICON_BTN} aria-label="Zoom in document" title="Larger text" onClick={() => stepDocZoom(true)}><Plus {...ICON} /></button>
              </>
            ) : null}
            <label className="input flex !h-7 w-40 shrink-0 items-center gap-1.5 !px-2 !py-0">
              <Search size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
              <input
                className="w-full min-w-0 bg-transparent text-xs text-tx outline-none placeholder:text-tx3"
                placeholder="Find in document…"
                aria-label="Find in document"
                value={query}
                onChange={e => setQuery(e.target.value)}
              />
              {query ? (
                <button type="button" className="icon-btn !h-4 !w-4 shrink-0" aria-label="Clear find" onClick={() => setQuery('')}><X size={11} /></button>
              ) : null}
            </label>
            <span className="num shrink-0 px-1 text-xs text-tx3">
              {query.trim() ? `${visibleBlocks.length} / ${liveBlocks.length}` : `${wordCount} words`}
            </span>
            <button type="button" className="btn btn-quiet shrink-0" title="Copy document text" onClick={copyText}>
              <Copy {...ICON} />Copy text
            </button>
          </>
        ),
        end: <span className="num shrink-0 px-1 text-xs text-tx3">{formatBytesShort(data.size)}</span>
      })}

      {conflict ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 bg-sf px-3 py-2 text-sm">
          <span className="text-rk">This Word document changed on disk.</span>
          <button
            type="button"
            className={`btn ${two.armed === 'doc-reload' ? 'btn-danger' : 'btn-secondary'}`}
            onClick={() => { if (two.confirm('doc-reload')) { setBlocks(prev => prev.map(b => ({ ...b, modified: false, deleted: false, isNew: false }))); setConflict(false); onReload() } }}
          >
            {two.armed === 'doc-reload' ? 'Click again to lose edits & reload' : 'Reload from disk (lose my edits)'}
          </button>
          <button
            type="button"
            className={`btn ${two.armed === 'doc-overwrite' ? 'btn-danger' : 'btn-secondary'}`}
            onClick={() => { if (two.confirm('doc-overwrite')) void save(true) }}
          >
            {two.armed === 'doc-overwrite' ? 'Click again to overwrite disk file' : 'Overwrite disk version with mine'}
          </button>
        </div>
      ) : null}
      {notice ? <div className="shrink-0 bg-sf px-3 py-1.5 text-xs text-rk">{notice}</div> : null}

      <div className="min-h-0 flex-1 overflow-y-auto bg-sunk px-6 py-6">
        {visibleBlocks.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-sm text-tx3">
            <FileText size={24} strokeWidth={1.5} />
            <p>{query.trim() ? `No sections match "${query}".` : 'No readable content in this document.'}</p>
          </div>
        ) : (
          <article
            className="prose-hw mx-auto max-w-[840px] space-y-3 rounded-lg border border-ln-soft bg-bg px-8 py-7 shadow-card"
            style={mode === 'view' && zoom !== 1 ? { zoom } : undefined}
          >
            {visibleBlocks.map(b => {
              if (b.image) {
                return (
                  <figure key={b.uid} className="my-3 flex justify-center">
                    <img src={archiveMediaUrl(path, b.image, turn)} alt="" loading="lazy" className="max-h-[460px] max-w-full rounded border border-ln-soft object-contain" />
                  </figure>
                )
              }
              if (b.table?.length) {
                return (
                  <div key={b.uid} className="my-3 overflow-x-auto rounded border border-ln-soft">
                    <table className="w-full text-left text-xs">
                      <tbody>
                        {b.table.map((row, ri) => (
                          <tr key={ri} className={ri === 0 ? 'bg-sf2 font-medium text-tx' : 'border-t border-ln-soft text-tx2'}>
                            {row.map((cell, ci) => (
                              <td key={ci} className="px-2.5 py-1.5 align-top">
                                {mode === 'edit' && !readOnly ? (
                                  <textarea
                                    aria-label={`Table row ${ri + 1} col ${ci + 1}`}
                                    rows={Math.max(1, Math.min(6, Math.ceil((cell.length + 1) / 36) + (cell.match(/\n/g)?.length ?? 0)))}
                                    className="w-full min-w-[60px] resize-y bg-transparent text-xs leading-4 text-tx outline-none focus:bg-bg2"
                                    value={cell}
                                    readOnly={saving}
                                    onChange={e => {
                                      const v = e.target.value
                                      mutateBlocks(draft => {
                                        const hit = draft.find(x => x.uid === b.uid)
                                        if (hit?.table?.[ri]) { hit.table[ri][ci] = v; hit.modified = true }
                                      })
                                    }}
                                  />
                                ) : cell}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              }
              if (mode === 'edit' && !readOnly) {
                const headingClass = b.level === 1 ? 'text-lg font-semibold text-tx' : b.level === 2 ? 'text-base font-semibold text-tx' : b.level >= 3 ? 'text-sm font-semibold text-tx' : 'text-sm text-tx2'
                return (
                  <div key={b.uid} className="group flex items-start gap-2 rounded border border-transparent p-1 focus-within:border-ln hover:border-ln-soft">
                    <textarea
                      aria-label={b.level > 0 ? `Edit heading ${b.level}` : 'Edit paragraph'}
                      rows={Math.max(1, Math.min(8, Math.ceil((b.text.length + 1) / 82) + (b.text.match(/\n/g)?.length ?? 0)))}
                      className={`w-full resize-y bg-transparent leading-6 outline-none ${headingClass}`}
                      placeholder={b.level > 0 ? 'Heading text…' : 'Paragraph text…'}
                      value={b.text}
                      readOnly={saving}
                      onChange={e => {
                        const v = e.target.value
                        mutateBlocks(draft => {
                          const hit = draft.find(x => x.uid === b.uid)
                          if (hit) { hit.text = v; hit.modified = true }
                        })
                      }}
                    />
                    <button
                      type="button"
                      className="icon-btn !h-6 !w-6 shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                      aria-label="Remove block"
                      disabled={saving}
                      title="Remove this block (Undo restores it)"
                      onClick={() => mutateBlocks(draft => {
                        const hit = draft.find(x => x.uid === b.uid)
                        if (hit) hit.deleted = true
                      })}
                    >
                      <Trash2 size={12} strokeWidth={1.5} />
                    </button>
                  </div>
                )
              }
              if (b.level === 1) return <h1 key={b.uid}>{b.text}</h1>
              if (b.level === 2) return <h2 key={b.uid}>{b.text}</h2>
              if (b.level >= 3) return <h3 key={b.uid}>{b.text}</h3>
              if (b.list) return <p key={b.uid} className="pl-4 text-sm text-tx2">• {b.text}</p>
              return <p key={b.uid} className="whitespace-pre-wrap text-sm leading-6 text-tx2">{b.text}</p>
            })}
            {data.truncated ? (
              <p className="num border-t border-ln-soft pt-3 text-xs text-tx3">Document preview capped for memory efficiency. Open in Word for full editing.</p>
            ) : null}
          </article>
        )}
      </div>
    </div>
  )
}

/** Read-only ZIP archive directory inspector (zero extraction, central directory tail read only) with Name/Size sort and Copy list. */
export function ArchiveView({
  id, path, turn, onReload, renderBar, renderFallback
}: {
  id: string; path: string; turn: number; onReload(): void; renderBar: RenderBar; renderFallback: RenderFallback
}) {
  const { data, error, loading } = useFullPreview(path, turn)
  const [filter, setFilter] = useState('')
  const [sortBy, setSortBy] = useState<'name' | 'size'>('name')

  const entries = useMemo(() => data?.entries ?? [], [data])
  const total = data?.totalEntries ?? entries.length

  useEffect(() => {
    if (error) {
      reportShown(id, `ZIP archive could not be shown: ${error}`)
      reportViewState(id, null)
      return
    }
    if (!data) return
    reportShown(id, `ZIP archive shown, ${total} entries (${formatBytesShort(data.totalUncompressed ?? 0)} uncompressed)`)
    reportViewState(id, { note: `${total} files` })
  }, [id, data, error, total])

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase()
    const base = q ? entries.filter(e => e.name.toLowerCase().includes(q)) : entries
    return sortBy === 'size' ? [...base].sort((a, b) => b.size - a.size) : [...base].sort((a, b) => a.name.localeCompare(b.name))
  }, [entries, filter, sortBy])

  if (error) return <>{renderFallback(error)}</>
  if (loading || !data) return <div className="flex h-full flex-col">{renderBar({ path, onReload })}<div className="p-4 text-sm text-tx3">Reading archive index…</div></div>
  if (data.kind !== 'archive') return <>{renderFallback('This file could not be read as a ZIP archive.')}</>

  const copyList = () => void window.shell.copy(visible.map(e => `${e.name}\t${e.dir ? 'Folder' : formatBytesShort(e.size)}`).join('\n'))

  return (
    <div className="flex h-full flex-col" data-viewer="archive">
      {renderBar({
        path,
        onReload,
        children: (
          <>
            <label className="input flex !h-7 w-48 shrink-0 items-center gap-1.5 !px-2 !py-0">
              <Search size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
              <input
                className="w-full min-w-0 bg-transparent text-xs text-tx outline-none placeholder:text-tx3"
                placeholder="Filter archive entries…"
                aria-label="Filter archive entries"
                value={filter}
                onChange={e => setFilter(e.target.value)}
              />
              {filter ? <button type="button" className="icon-btn !h-4 !w-4 shrink-0" aria-label="Clear archive filter" onClick={() => setFilter('')}><X size={11} /></button> : null}
            </label>
            <div className="flex shrink-0 gap-1" role="group" aria-label="Sort archive">
              <button type="button" className={`btn ${sortBy === 'name' ? '' : 'btn-quiet'}`} aria-pressed={sortBy === 'name'} onClick={() => setSortBy('name')}>Name</button>
              <button type="button" className={`btn ${sortBy === 'size' ? '' : 'btn-quiet'}`} aria-pressed={sortBy === 'size'} onClick={() => setSortBy('size')}>Largest</button>
            </div>
            <span className="num shrink-0 px-1 text-xs text-tx3">
              {total} {total === 1 ? 'entry' : 'entries'} · {formatBytesShort(data.totalUncompressed ?? 0)}
            </span>
            <button type="button" className="btn btn-quiet shrink-0" title="Copy archive entry list" onClick={copyList}><Copy {...ICON} />Copy list</button>
          </>
        ),
        end: <span className="num shrink-0 px-1 text-xs text-tx3">{formatBytesShort(data.size)}</span>
      })}

      <div className="min-h-0 flex-1 overflow-auto bg-sunk p-4">
        {visible.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-sm text-tx3">
            <FileArchive size={24} strokeWidth={1.5} />
            <p>{filter.trim() ? `No entries match "${filter}".` : 'Archive is empty.'}</p>
          </div>
        ) : (
          <div className="mx-auto max-w-[960px] overflow-hidden rounded-lg border border-ln-soft bg-bg shadow-card">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-ln-soft bg-sb text-tx3">
                <tr>
                  <th className="px-3 py-2 font-medium">Entry</th>
                  <th className="w-28 px-3 py-2 text-right font-medium">Size</th>
                  <th className="w-28 px-3 py-2 text-right font-medium">Compressed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ln/50">
                {visible.map((entry, i) => (
                  <tr key={i} className="hover:bg-sf/50">
                    <td className="num px-3 py-1.5 text-tx2">{entry.name}</td>
                    <td className="num px-3 py-1.5 text-right text-tx3">{entry.dir ? 'Folder' : formatBytesShort(entry.size)}</td>
                    <td className="num px-3 py-1.5 text-right text-tx3">{entry.dir ? '—' : formatBytesShort(entry.compressed)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {total > entries.length ? (
              <p className="num border-t border-ln-soft px-3 py-2 text-xs text-tx3">Showing first {entries.length} of {total} entries.</p>
            ) : null}
          </div>
        )}
      </div>
    </div>
  )
}
