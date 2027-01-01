import { ChevronDown, ChevronUp, ExternalLink, Files, GripHorizontal } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { extension, mediaUrl } from '../../shared/canvasFiles'
import { formatBytesShort, type FilePreviewData } from '../../shared/fileObservation'
import { SESSION_FILES_VISIBLE_CAP, type SessionFile, type SessionFilesSummary } from '../../shared/sessionFiles'
import { FilePreviewBody } from '../ui/FilePreviewBody'
import type { LinkMenuTarget } from '../ui/LinkContextMenu'
import { useModalDrag } from '../ui/Modal'
import { getCachedPreview, rememberPreview } from '../ui/previewCache'
import { TerminalSpinner } from '../ui/TerminalLoader'
import { FileIcon, type FileTone, fileTypeMeta } from '../viewport/fileIcon'
import { useFolds } from './folds'
import { openChatFile, otherMachine, useElsewhere } from './remoteFile'

/** Hover delay before opening the side file preview pane (0.4 seconds). */
export const PREVIEW_HOVER_MS = 400
const LEAVE_GRACE_MS = 180
const PREVIEW_GAP = 8

const TONE_CLASS: Record<FileTone, string> = {
  ac: 'text-ac',
  nu: 'text-nu',
  ps: 'text-ps',
  ng: 'text-ng',
  rk: 'text-rk',
  muted: 'text-tx3'
}

export interface PreviewPlacement {
  side: 'left' | 'right'
  left: number
  top: number
  width: number
  maxHeight: number
}

/** Places the preview pane on the left or right side of the floating files panel according to which edge of the
 *  session panel it sits nearer to, matching the panel's width and allowing up to twice the panel's height. */
export function placeSessionFilePreview(
  panel: { left: number; right: number; top: number; width: number; height: number },
  container: { left: number; right: number },
  viewport: { width: number; height: number }
): PreviewPlacement {
  const preferredWidth = Math.max(240, Math.min(Math.round(panel.width), viewport.width - 16))
  const maxHeight = Math.max(180, Math.min(Math.round(panel.height * 2), viewport.height - 16))
  const spaceLeftInPanel = panel.left - container.left
  const spaceRightInPanel = container.right - panel.right
  const availLeft = Math.floor(panel.left - PREVIEW_GAP - 8)
  const availRight = Math.floor(viewport.width - 8 - (panel.right + PREVIEW_GAP))
  // Pick the side opposite the nearer session-panel edge; only flip if that side cannot fit even a compact preview (220 px).
  let side: 'left' | 'right' = spaceLeftInPanel >= spaceRightInPanel ? 'left' : 'right'
  if (side === 'right' && availRight < 220 && availLeft > availRight) side = 'left'
  else if (side === 'left' && availLeft < 220 && availRight > availLeft) side = 'right'
  const avail = side === 'left' ? availLeft : availRight
  const width = Math.max(200, Math.min(preferredWidth, avail >= 200 ? avail : preferredWidth))
  const rawLeft = side === 'left' ? panel.left - PREVIEW_GAP - width : panel.right + PREVIEW_GAP
  const left = Math.round(Math.max(8, Math.min(rawLeft, viewport.width - width - 8)))
  const top = Math.round(Math.max(8, Math.min(panel.top, viewport.height - maxHeight - 8)))
  return { side, left, top, width, maxHeight }
}

function FilePreviewPane({
  file,
  place,
  onEnter,
  onLeave,
  onOpen
}: {
  file: SessionFile
  place: PreviewPlacement
  onEnter(): void
  onLeave(): void
  onOpen(path: string): void
}) {
  const meta = fileTypeMeta(file.path)
  const [data, setData] = useState<FilePreviewData | null>(() => getCachedPreview(file.path) ?? null)
  const [error, setError] = useState<string | null>(null)
  const ext = extension(file.path)

  useEffect(() => {
    setError(null)
    const cached = getCachedPreview(file.path)
    if (cached) { setData(cached); return }
    setData(null)
    let cancelled = false
    const loader = window.files?.preview
    if (!loader) {
      setData({ kind: meta.viewer === 'image' ? 'image' : meta.viewer === 'pdf' ? 'pdf' : meta.viewer === 'page' ? 'html' : 'binary', name: file.name, ext, size: 0, mtimeMs: 0 })
      return
    }
    loader(file.path).then(
      res => {
        rememberPreview(file.path, res)
        if (cancelled) return
        setData(res)
      },
      err => {
        if (!cancelled) setError(String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      }
    )
    return () => { cancelled = true }
  }, [file.path, file.name, ext, meta.viewer])

  const bodyMaxH = Math.max(120, place.maxHeight - 44)
  const slideCount = data?.totalSlides ?? data?.slides?.length
  const sheetCount = data?.sheetNames?.length

  return createPortal(
    <div
      role="region"
      aria-label={`Preview of ${file.name}`}
      data-session-file-preview={place.side}
      data-no-tooltip
      className="glass-menu no-drag fixed z-[115] flex flex-col overflow-hidden rounded-lg"
      style={{ left: place.left, top: place.top, width: place.width, maxHeight: place.maxHeight }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-ln-soft px-2.5 py-2">
        <FileIcon path={file.path} size={14} className={`shrink-0 ${TONE_CLASS[meta.tone]}`} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium text-tx">{file.name}</div>
          <div className="num truncate text-xs text-tx3">
            {meta.label}
            {data && data.size > 0 ? ` · ${formatBytesShort(data.size)}` : ''}
            {slideCount ? ` · ${slideCount} ${slideCount === 1 ? 'slide' : 'slides'}` : ''}
            {sheetCount && sheetCount > 1 ? ` · ${sheetCount} sheets` : ''}
            {data?.totalEntries ? ` · ${data.totalEntries} files` : ''}
          </div>
        </div>
        <button
          type="button"
          className="icon-btn !h-6 !w-6 shrink-0"
          aria-label={`Open ${file.name} in canvas`}
          onClick={() => onOpen(file.path)}
        >
          <ExternalLink size={12} strokeWidth={1.6} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto" style={{ maxHeight: bodyMaxH }}>
        {error ? (
          <p className="p-3 text-xs text-rk">{error}</p>
        ) : !data ? (
          <div className="flex items-center gap-2 p-3 text-xs text-tx3">
            <TerminalSpinner /><span>Loading preview…</span>
          </div>
        ) : (
          <FilePreviewBody filePath={file.path} fileName={file.name} data={data} thumb={file.thumb} interactive bodyMaxH={bodyMaxH} />
        )}
      </div>
    </div>,
    document.body
  )
}

function SessionFileRow({
  file,
  active,
  onHoverStart,
  onHoverEnd,
  onOpen,
  onContextMenu
}: {
  file: SessionFile
  active: boolean
  onHoverStart(file: SessionFile): void
  onHoverEnd(): void
  onOpen(path: string): void
  onContextMenu(target: LinkMenuTarget, e: React.MouseEvent): void
}) {
  const meta = fileTypeMeta(file.path)
  const [imgState, setImgState] = useState<'media' | 'thumb' | 'broken'>('media')
  const isImage = meta.viewer === 'image'
  const remote = useElsewhere(s => s.name)
  const mediaSrc = isImage && !remote ? mediaUrl(file.path) : undefined
  const imgSrc = imgState === 'media' ? mediaSrc : imgState === 'thumb' ? file.thumb : undefined

  return (
    <button
      type="button"
      data-session-file={file.source}
      data-session-file-path={file.path}
      className={`flex h-7 w-full items-center gap-2 rounded px-1.5 text-left text-xs transition-colors focus-visible:bg-tx/[0.06] focus-visible:text-tx ${active ? 'bg-tx/[0.08] text-tx' : 'text-tx2 hover:bg-tx/[0.06] hover:text-tx'}`}
      onMouseEnter={() => onHoverStart(file)}
      onMouseLeave={onHoverEnd}
      onClick={() => onOpen(file.path)}
      onContextMenu={e => { e.preventDefault(); onContextMenu({ kind: 'file', path: file.path }, e) }}
    >
      {isImage && imgSrc ? (
        <img
          src={imgSrc}
          alt=""
          loading="lazy"
          className="h-5 w-5 shrink-0 rounded-sm bg-sunk/60 object-cover"
          onError={() => setImgState(cur => (cur === 'media' && file.thumb ? 'thumb' : 'broken'))}
        />
      ) : (
        <FileIcon path={file.path} size={14} className={`shrink-0 ${TONE_CLASS[meta.tone]}`} />
      )}
      <span className="min-w-0 flex-1 truncate text-xs text-tx">{file.name}</span>
      <span className="num shrink-0 text-tx3">{meta.label}</span>
    </button>
  )
}

function SessionFileGroup({
  label,
  kind,
  files,
  previewPath,
  onHoverStart,
  onHoverEnd,
  onOpen,
  onContextMenu
}: {
  label: string
  kind: 'uploaded' | 'generated'
  files: SessionFile[]
  previewPath: string | null
  onHoverStart(file: SessionFile): void
  onHoverEnd(): void
  onOpen(path: string): void
  onContextMenu(target: LinkMenuTarget, e: React.MouseEvent): void
}) {
  if (files.length === 0) return null
  const scrolls = files.length > SESSION_FILES_VISIBLE_CAP
  return (
    <div data-session-files-group={kind} className="space-y-1">
      <div className="flex items-center justify-between px-1.5 pt-1 text-xs">
        <span className="font-medium text-tx2">{label}</span>
        <span className="num text-tx3">{scrolls ? `${files.length} · scroll` : files.length}</span>
      </div>
      {/* Five 28 px rows with 2 px gaps = 148 px; capping at 150 px shows 5 files cleanly before scrolling. */}
      <div data-session-files-list={kind} className={`max-h-[150px] space-y-0.5 overflow-y-auto ${scrolls ? 'pr-1' : ''}`}>
        {files.map(file => (
          <SessionFileRow
            key={`${kind}:${file.path.toLowerCase()}`}
            file={file}
            active={previewPath === file.path}
            onHoverStart={onHoverStart}
            onHoverEnd={onHoverEnd}
            onOpen={onOpen}
            onContextMenu={onContextMenu}
          />
        ))}
      </div>
    </div>
  )
}

/** Floating glass window above the right-side session transcript listing only this session's user-uploaded and
 *  Hermes-generated files (no sources). Hovering a row for 0.4 s opens a side file preview pane positioned left or
 *  right of the window based on its distance to the session panel edges; hover tooltips are suppressed so nothing
 *  covers the file rows. */
export function SessionFilesPanel({ files, onContextMenu }: {
  files: SessionFilesSummary
  onContextMenu(target: LinkMenuTarget, e: React.MouseEvent): void
}) {
  const total = files.uploaded.length + files.generated.length
  const folded = useFolds(s => s.files)
  const toggle = useFolds(s => s.toggle)
  const drag = useModalDrag(true, 'parent')

  const [preview, setPreview] = useState<{ file: SessionFile; place: PreviewPlacement } | null>(null)
  const openTimer = useRef<number>(0)
  const closeTimer = useRef<number>(0)

  const clearTimers = useCallback(() => {
    if (openTimer.current) { window.clearTimeout(openTimer.current); openTimer.current = 0 }
    if (closeTimer.current) { window.clearTimeout(closeTimer.current); closeTimer.current = 0 }
  }, [])

  const closePreviewNow = useCallback(() => {
    clearTimers()
    setPreview(null)
  }, [clearTimers])

  const measurePlacement = useCallback((): PreviewPlacement | null => {
    const el = drag.panelRef.current
    if (!el) return null
    const pr = el.getBoundingClientRect()
    const cr = el.parentElement?.getBoundingClientRect() ?? { left: 0, right: window.innerWidth }
    return placeSessionFilePreview(pr, cr, { width: window.innerWidth, height: window.innerHeight })
  }, [drag.panelRef])

  const handleHoverStart = useCallback((file: SessionFile) => {
    clearTimers()
    if (otherMachine()) return // a preview would read this computer's file of the same path
    openTimer.current = window.setTimeout(() => {
      openTimer.current = 0
      const place = measurePlacement()
      if (place) setPreview({ file, place })
    }, PREVIEW_HOVER_MS)
  }, [clearTimers, measurePlacement])

  const handleHoverEnd = useCallback(() => {
    if (openTimer.current) { window.clearTimeout(openTimer.current); openTimer.current = 0 }
    if (closeTimer.current) window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(() => { closeTimer.current = 0; setPreview(null) }, LEAVE_GRACE_MS)
  }, [])

  const handlePaneEnter = useCallback(() => {
    if (closeTimer.current) { window.clearTimeout(closeTimer.current); closeTimer.current = 0 }
  }, [])

  useEffect(() => {
    if (folded || drag.dragging || total === 0) closePreviewNow()
  }, [folded, drag.dragging, total, closePreviewNow])

  useEffect(() => () => clearTimers(), [clearTimers])

  useEffect(() => {
    if (!preview) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closePreviewNow() }
    const onBlur = () => closePreviewNow()
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', onBlur)
    window.addEventListener('resize', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('resize', onBlur)
    }
  }, [preview, closePreviewNow])

  const handleOpen = useCallback((path: string) => {
    closePreviewNow()
    openChatFile(path)
  }, [closePreviewNow])

  const handleContextMenu = useCallback((target: LinkMenuTarget, e: React.MouseEvent) => {
    closePreviewNow()
    onContextMenu(target, e)
  }, [closePreviewNow, onContextMenu])

  if (total === 0) return null

  return (
    <>
      <aside
        ref={drag.panelRef}
        style={drag.style}
        aria-label="Session files"
        data-session-files-panel={folded ? 'folded' : 'open'}
        data-no-tooltip
        className={`glass-menu no-drag absolute right-7 top-2 z-20 rounded-lg ${folded ? 'w-auto' : 'w-[min(320px,calc(100%-40px))]'}`}
      >
        <div
          className={`flex h-8 items-center gap-1.5 px-2.5 select-none ${folded ? '' : 'border-b border-ln-soft'} ${drag.dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
          {...drag.handleProps}
        >
          <Files size={13} strokeWidth={1.6} className="shrink-0 text-ac" aria-hidden="true" />
          <span className="truncate text-xs font-medium text-tx">Session files</span>
          <span className="num shrink-0 text-xs text-tx3">{total}</span>
          {!folded ? <GripHorizontal size={12} strokeWidth={1.5} className="ml-auto shrink-0 text-tx3" aria-hidden="true" /> : null}
          <button
            type="button"
            className={`icon-btn !h-6 !w-6 shrink-0 ${folded ? 'ml-0.5' : ''}`}
            aria-expanded={!folded}
            aria-label={folded ? 'Expand session files' : 'Collapse session files'}
            onClick={() => toggle('files')}
          >
            {folded ? <ChevronDown size={13} strokeWidth={1.6} /> : <ChevronUp size={13} strokeWidth={1.6} />}
          </button>
        </div>
        {folded ? null : (
          <div className="space-y-2 p-1.5">
            <SessionFileGroup
              label="Uploaded"
              kind="uploaded"
              files={files.uploaded}
              previewPath={preview?.file.path ?? null}
              onHoverStart={handleHoverStart}
              onHoverEnd={handleHoverEnd}
              onOpen={handleOpen}
              onContextMenu={handleContextMenu}
            />
            {files.uploaded.length > 0 && files.generated.length > 0 ? <div className="divider" /> : null}
            <SessionFileGroup
              label="Generated"
              kind="generated"
              files={files.generated}
              previewPath={preview?.file.path ?? null}
              onHoverStart={handleHoverStart}
              onHoverEnd={handleHoverEnd}
              onOpen={handleOpen}
              onContextMenu={handleContextMenu}
            />
          </div>
        )}
      </aside>
      {preview ? (
        <FilePreviewPane
          file={preview.file}
          place={preview.place}
          onEnter={handlePaneEnter}
          onLeave={handleHoverEnd}
          onOpen={handleOpen}
        />
      ) : null}
    </>
  )
}
