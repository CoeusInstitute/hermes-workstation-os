import { type ReactNode, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FilePreviewData } from '../../shared/fileObservation'
import { FilePreviewBody } from './FilePreviewBody'
import { useHost } from './host'
import { getCachedPreview, rememberPreview } from './previewCache'

/** Where a preview goes: centred above the thing pointed at, below it when there is no room above, kept inside the window.
 *  Never over the thing itself. */
export function previewPlace(at: { left: number; top: number; bottom: number; width: number }, size: { width: number; height: number }, view: { width: number; height: number }): { left: number; top: number } {
  const gap = 8
  const left = Math.max(gap, Math.min(at.left + at.width / 2 - size.width / 2, view.width - size.width - gap))
  const above = at.top - gap - size.height
  return { left: Math.round(left), top: Math.round(above >= gap ? above : Math.min(at.bottom + gap, view.height - size.height - gap)) }
}

const WIDTH = 340
const IMAGE = 240
const RICH_H = 260
const HOVER_LOAD_MS = 260

/** Wraps a chip so that pointing at it shows a rich preview: images, video frames, PPTX slide thumbnails, XLSX/CSV tables,
 *  DOCX snippets, ZIP listings, or Markdown/code excerpts. Drawn on the page body and never takes the pointer. */
export function HoverPreview({
  image,
  filePath,
  title,
  detail,
  className,
  children
}: {
  image?: string
  filePath?: string
  title: string
  detail?: string
  className?: string
  children: ReactNode
}) {
  const host = useHost()
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)
  const [preview, setPreview] = useState<FilePreviewData | null>(null)
  const timerRef = useRef<number>(0)
  const reqRef = useRef(0)

  const clearPending = () => {
    if (timerRef.current) { window.clearTimeout(timerRef.current); timerRef.current = 0 }
    reqRef.current += 1
  }

  useEffect(() => () => clearPending(), [])

  const show = (box: DOMRect) => {
    clearPending()
    const cached = filePath ? getCachedPreview(filePath) : undefined
    const hasRich = Boolean(image || cached || (filePath && window.files?.preview))
    const estHeight = image ? IMAGE + 70 : hasRich ? RICH_H + 64 : 58
    setAt(previewPlace(box, { width: WIDTH, height: estHeight }, { width: host.innerWidth, height: host.innerHeight }))
    if (image || !filePath || !window.files?.preview) {
      setPreview(null)
      return
    }
    if (cached) {
      setPreview(cached)
      return
    }
    setPreview(null)
    const token = ++reqRef.current
    timerRef.current = window.setTimeout(() => {
      timerRef.current = 0
      void window.files.preview(filePath).then(
        data => {
          rememberPreview(filePath, data) // cache result even if cursor moved on: the next hover reuses it
          if (reqRef.current !== token) return
          setPreview(data)
        },
        () => { /* fall back quietly to title + detail */ }
      )
    }, HOVER_LOAD_MS)
  }

  const hide = () => {
    clearPending()
    setAt(null)
    setPreview(null)
  }

  // Dismiss any open hover tooltip on Escape or window blur so it can never strand on screen.
  useEffect(() => {
    if (!at) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') hide() }
    host.addEventListener('blur', hide)
    host.addEventListener('keydown', onKey)
    return () => { host.removeEventListener('blur', hide); host.removeEventListener('keydown', onKey) }
  }, [at, host])

  const fileName = (filePath ?? title).split(/[\\/]/).pop() || title

  return (
    <span className={className} data-preview-anchor onMouseEnter={e => show(e.currentTarget.getBoundingClientRect())} onMouseLeave={hide} onMouseDown={hide} onClick={hide}>
      {children}
      {at ? createPortal(
        <div role="tooltip" data-hover-preview className="glass-menu pointer-events-none fixed z-[120] rounded-lg p-2" style={{ left: at.left, top: at.top, width: WIDTH }}>
          {image ? (
            <div className="mb-2 flex items-center justify-center overflow-hidden rounded plate" style={{ height: IMAGE }}>
              <img src={image} alt="" className="max-h-full max-w-full object-contain" />
            </div>
          ) : preview && filePath ? (
            <div className="mb-2 overflow-hidden" style={{ maxHeight: RICH_H }}>
              <FilePreviewBody filePath={filePath} fileName={fileName} data={preview} interactive={false} bodyMaxH={RICH_H} />
            </div>
          ) : null}
          <p className="break-all px-1 text-sm leading-5 text-tx">{title}</p>
          {detail ? <p className="px-1 text-xs text-tx3">{detail}</p> : null}
        </div>, host.document.body) : null}
    </span>
  )
}
