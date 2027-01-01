import { FileArchive, FileText, Film, Globe, Music, Presentation } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { archiveMediaUrl, fileUrl, mediaUrl } from '../../shared/canvasFiles'
import { formatBytesShort, type FilePreviewData, type SlideElement, type SlidePreview } from '../../shared/fileObservation'
import { hostOf } from './host'
import { safeMarkdownUrl } from './LinkContextMenu'

const PREVIEW_MD_COMPONENTS = {
  a: (props: any) => <a {...props} target="_blank" rel="noreferrer" />,
  img: ({ src, alt }: any) => <a href={src} target="_blank" rel="noreferrer">{alt || src}</a>
}

const HEX6 = /^[0-9A-Fa-f]{6}$/
const cssHex = (raw: string | undefined): string | undefined => (raw && HEX6.test(raw) ? `#${raw}` : undefined)

/** Luminance check so uncoloured text on a dark slide background stays legible without hardcoded theme literals. */
export function isDarkHex(raw: string | undefined): boolean {
  if (!raw || !HEX6.test(raw)) return false
  const r = parseInt(raw.slice(0, 2), 16)
  const g = parseInt(raw.slice(2, 4), 16)
  const b = parseInt(raw.slice(4, 6), 16)
  return (0.299 * r + 0.587 * g + 0.114 * b) < 128
}

function SlideTableElement({ rows, dark }: { rows: string[][]; dark: boolean }) {
  if (!rows.length) return null
  return (
    <table className={`h-full w-full text-left ${dark ? 'text-tx' : ''}`} style={{ borderCollapse: 'collapse', fontSize: '10px', lineHeight: 1.25 }}>
      <tbody>
        {rows.slice(0, 14).map((r, ri) => (
          <tr key={ri} className={ri === 0 ? 'font-semibold' : ''}>
            {r.slice(0, 10).map((cell, ci) => (
              <td key={ci} className="truncate border border-ln-soft px-1.5 py-0.5">{cell}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** Proportional visual slide canvas: maps native PowerPoint pt coordinates (960 x 540 for 16:9) cleanly to any container width. */
export function SlideCanvas({
  filePath,
  slide,
  widthPt = 960,
  heightPt = 540,
  version,
  maxWidth
}: {
  filePath: string
  slide: SlidePreview
  widthPt?: number
  heightPt?: number
  version?: number
  maxWidth?: number
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [hostWidth, setHostWidth] = useState(maxWidth ?? 300)

  useEffect(() => {
    const el = hostRef.current
    if (!el) return
    const update = () => { if (el.clientWidth > 0) setHostWidth(el.clientWidth) }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new (hostOf(el).ResizeObserver)(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const wPt = Math.max(200, widthPt)
  const hPt = Math.max(150, heightPt)
  const scale = hostWidth / wPt
  const bgColor = cssHex(slide.bg)
  const darkBg = bgColor ? isDarkHex(slide.bg) : false
  const elements = slide.elements ?? []

  // Fallback when a slide lacks explicit shape geometry (minimal/layout-inherited XML): render clean structured slide card.
  if (elements.length === 0) {
    return (
      <div
        ref={hostRef}
        className="w-full overflow-hidden rounded-md border border-ln-soft bg-sf p-5 shadow-card"
        style={{ aspectRatio: `${wPt} / ${hPt}`, ...(maxWidth ? { maxWidth } : {}) }}
      >
        <div className="mb-2 flex items-center gap-2">
          <span className="num rounded bg-ac/15 px-1.5 py-0.5 text-xs font-medium text-act">Slide {slide.index}</span>
          <h3 className="min-w-0 flex-1 truncate text-base font-semibold text-tx">{slide.title}</h3>
        </div>
        {slide.lines.length > 0 ? (
          <ul className="space-y-1 text-sm text-tx2">
            {slide.lines.slice(0, 12).map((line, i) => <li key={i} className="leading-snug">{line}</li>)}
          </ul>
        ) : null}
        {slide.tables?.[0] ? (
          <div className="mt-3 overflow-auto rounded border border-ln-soft">
            <table className="w-full text-left text-xs">
              <tbody>
                {slide.tables[0].slice(0, 8).map((r, ri) => (
                  <tr key={ri} className={ri === 0 ? 'bg-sf2 font-medium text-tx' : 'border-t border-ln-soft text-tx2'}>
                    {r.slice(0, 8).map((c, ci) => <td key={ci} className="px-2 py-1">{c}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <div
      ref={hostRef}
      data-slide-canvas={slide.index}
      className="relative w-full overflow-hidden rounded-md border border-ln-soft shadow-card"
      style={{
        height: Math.max(80, Math.round(hPt * scale)),
        ...(maxWidth ? { maxWidth } : {}),
        backgroundColor: bgColor ?? 'var(--sf)'
      }}
    >
      <div
        className="absolute left-0 top-0 origin-top-left select-text"
        style={{
          width: wPt,
          height: hPt,
          transform: `scale(${scale})`,
          backgroundColor: bgColor ?? 'var(--sf)',
          color: bgColor ? (darkBg ? 'var(--tx)' : 'var(--aci)') : 'var(--tx)'
        }}
      >
        {elements.map((el: SlideElement, i: number) => {
          const boxStyle: React.CSSProperties = {
            position: 'absolute',
            left: el.x,
            top: el.y,
            width: el.w,
            height: el.h
          }
          if (el.kind === 'image' && el.image) {
            return (
              <img
                key={i}
                src={archiveMediaUrl(filePath, el.image, version)}
                alt=""
                loading="lazy"
                draggable={false}
                style={{ ...boxStyle, objectFit: 'contain' }}
              />
            )
          }
          if (el.kind === 'table' && el.rows) {
            return (
              <div key={i} style={{ ...boxStyle, overflow: 'hidden' }}>
                <SlideTableElement rows={el.rows} dark={darkBg} />
              </div>
            )
          }
          const fill = cssHex(el.fill)
          const stroke = cssHex(el.stroke)
          const shapeDark = fill ? isDarkHex(el.fill) : darkBg
          const isBox = Boolean(fill || stroke)
          return (
            <div
              key={i}
              style={{
                ...boxStyle,
                backgroundColor: fill,
                border: stroke ? `1px solid ${stroke}` : undefined,
                borderRadius: el.radius === 'ellipse' ? '9999px' : el.radius === 'round' ? '6px' : undefined,
                overflow: isBox ? 'hidden' : 'visible',
                padding: isBox ? '2px 5px' : 0,
                boxSizing: 'border-box'
              }}
            >
              {(el.paragraphs ?? []).map((p, pi) => {
                const textColor = cssHex(p.color)
                const align = p.align === 'ctr' ? 'center' : p.align === 'r' ? 'right' : 'left'
                return (
                  <div
                    key={pi}
                    style={{
                      fontSize: `${p.sizePt ?? 14}px`,
                      lineHeight: 1.15,
                      fontWeight: p.bold ? 600 : 400,
                      fontStyle: p.italic ? 'italic' : undefined,
                      color: textColor ?? (bgColor || fill ? (shapeDark ? 'var(--tx)' : 'var(--aci)') : 'var(--tx)'),
                      textAlign: align,
                      paddingLeft: p.level ? `${p.level * 12}px` : undefined,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word'
                    }}
                  >
                    {p.text}
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function TabularPreview({
  rows,
  totalRows,
  totalCols,
  sheetName,
  sheetNames,
  compact,
  surfaceClass
}: {
  rows: string[][]
  totalRows?: number
  totalCols?: number
  sheetName?: string
  sheetNames?: string[]
  compact: boolean
  surfaceClass: string
}) {
  if (rows.length === 0) return <p className="p-2.5 text-xs text-tx3">No tabular rows found.</p>
  const rowCap = compact ? 9 : 45
  const colCap = compact ? 6 : 12
  const shownRows = rows.slice(0, rowCap)
  const [header, ...body] = shownRows
  const colCount = Math.min(colCap, Math.max(header.length, ...body.map(r => r.length), 1))
  const cols = Array.from({ length: colCount }, (_, i) => i)
  const extraSheets = (sheetNames ?? []).length > 1 ? ` · ${sheetNames!.length} sheets` : ''
  return (
    <div className={compact ? 'space-y-1.5' : 'space-y-1.5 p-2.5'}>
      {(sheetName || totalRows) ? (
        <div className="num truncate text-xs text-tx3">
          {sheetName ? `Sheet: ${sheetName}${extraSheets}` : ''}
          {totalRows ? `${sheetName ? ' · ' : ''}${totalRows} rows${totalCols ? ` × ${totalCols} cols` : ''}` : ''}
        </div>
      ) : null}
      <div className={`overflow-auto rounded border border-ln-soft ${surfaceClass}`}>
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-ln-soft bg-sf2/80">
              {cols.map(i => (
                <th key={i} className="max-w-[120px] truncate px-2 py-1 font-medium text-tx">{header[i] || `Col ${i + 1}`}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-ln/50">
            {body.map((r, ri) => (
              <tr key={ri}>
                {cols.map(ci => <td key={ci} className="max-w-[120px] truncate px-2 py-1 text-tx2">{r[ci] ?? ''}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {totalRows && totalRows > shownRows.length ? (
        <p className="num text-xs text-tx3">Showing first {shownRows.length} of {totalRows} rows</p>
      ) : null}
    </div>
  )
}

/** Shared bounded preview body rendered inside both the floating SessionFilesPanel (`interactive`) and HoverPreview tooltips (`compact`). */
export function FilePreviewBody({
  filePath,
  fileName,
  data,
  thumb,
  interactive,
  bodyMaxH = 260
}: {
  filePath: string
  fileName: string
  data: FilePreviewData
  thumb?: string
  interactive: boolean
  bodyMaxH?: number
}) {
  const [imgSrc, setImgSrc] = useState<string | undefined>(() => (data.kind === 'image' ? mediaUrl(filePath) : undefined))
  const [mediaFailed, setMediaFailed] = useState(false)

  useEffect(() => {
    setImgSrc(data.kind === 'image' ? mediaUrl(filePath) : undefined)
    setMediaFailed(false)
  }, [filePath, data.kind])

  // Inside glass tooltips (`!interactive`), recessed surfaces use `.plate` (never `bg-sunk` — audit33-F rule F9).
  const recess = interactive ? 'bg-sunk/75' : 'plate'
  const pad = interactive ? 'p-2.5' : ''

  if (data.kind === 'image') {
    return (
      <div className={`flex items-center justify-center rounded ${recess} ${interactive ? 'p-2.5' : 'p-1.5'}`}>
        {imgSrc ? (
          <img
            src={imgSrc}
            alt={fileName}
            className="max-h-full max-w-full rounded object-contain"
            style={{ maxHeight: Math.max(120, bodyMaxH - 20) }}
            onError={() => setImgSrc(cur => (cur !== thumb ? thumb : undefined))}
          />
        ) : (
          <p className="py-4 text-xs text-tx3">Image preview unavailable.</p>
        )}
      </div>
    )
  }

  if (data.kind === 'video') {
    return (
      <div className={`rounded ${recess} ${interactive ? 'p-2' : 'p-1.5'}`}>
        {mediaFailed ? (
          <div className="flex items-center gap-2 p-2 text-xs text-tx3">
            <Film size={14} strokeWidth={1.5} className="shrink-0 text-nu" />
            <span>Video preview unavailable for .{data.ext || 'video'} ({formatBytesShort(data.size)}). Click to open.</span>
          </div>
        ) : (
          <video
            controls={interactive}
            muted={!interactive}
            playsInline
            preload="metadata"
            src={mediaUrl(filePath)}
            className="w-full rounded"
            style={{ maxHeight: Math.max(120, bodyMaxH - 20) }}
            onError={() => setMediaFailed(true)}
          />
        )}
      </div>
    )
  }

  if (data.kind === 'audio') {
    if (!interactive) {
      return (
        <div className={`flex items-center gap-2 rounded ${recess} px-2.5 py-2 text-xs text-tx2`}>
          <Music size={15} strokeWidth={1.5} className="shrink-0 text-nu" />
          <span className="min-w-0 flex-1 truncate">Audio · .{data.ext.toUpperCase()} · {formatBytesShort(data.size)}</span>
        </div>
      )
    }
    return (
      <div className="space-y-2 p-3">
        {mediaFailed ? (
          <p className="text-xs text-tx3">Audio preview unavailable for .{data.ext} ({formatBytesShort(data.size)}).</p>
        ) : (
          <audio controls preload="metadata" src={mediaUrl(filePath)} className="w-full" onError={() => setMediaFailed(true)} />
        )}
        <p className="num break-all text-xs text-tx3">{filePath}</p>
      </div>
    )
  }

  if (data.kind === 'pdf' || data.kind === 'html') {
    // Never spawn a guest <webview> inside a transient non-interactive HoverPreview tooltip (avoids process churn on mouse sweep).
    if (!interactive) {
      return (
        <div className={`flex items-center gap-2 rounded ${recess} px-2.5 py-2 text-xs text-tx2`}>
          {data.kind === 'pdf' ? <FileText size={15} strokeWidth={1.5} className="shrink-0 text-rk" /> : <Globe size={15} strokeWidth={1.5} className="shrink-0 text-ac" />}
          <span className="min-w-0 flex-1 truncate">{data.kind === 'pdf' ? 'PDF document' : 'Interactive HTML page'} · {formatBytesShort(data.size)}</span>
        </div>
      )
    }
    const webviewH = Math.max(220, bodyMaxH - 8)
    return (
      <div className="w-full bg-sunk" style={{ height: webviewH }}>
        <webview
          src={data.kind === 'pdf' ? `${fileUrl(filePath)}#toolbar=0&navpanes=0&view=FitH` : fileUrl(filePath)}
          partition="hw-file-pages"
          className="h-full w-full"
        />
      </div>
    )
  }

  if (data.kind === 'pptx') {
    const slides = data.slides ?? []
    const total = data.totalSlides ?? slides.length
    const first = slides[0]
    if (!interactive) {
      return (
        <div className="space-y-1.5">
          {first && (first.elements?.length ?? 0) > 0 ? (
            <SlideCanvas filePath={filePath} slide={first} widthPt={data.slideWidth} heightPt={data.slideHeight} maxWidth={320} />
          ) : data.thumbnail ? (
            <div className={`flex items-center justify-center overflow-hidden rounded ${recess} p-1`}>
              <img src={archiveMediaUrl(filePath, data.thumbnail)} alt={fileName} className="max-h-[160px] w-full rounded object-contain" />
            </div>
          ) : first ? (
            <div className={`rounded border border-ln-soft ${recess} p-2`}>
              <div className="mb-1 flex items-center gap-1.5">
                <span className="num rounded bg-ac/15 px-1.5 py-0.5 text-xs font-medium text-act">Slide 1</span>
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-tx">{first.title}</span>
              </div>
              {first.lines.slice(0, 3).map((line, i) => <p key={i} className="truncate text-xs text-tx2">{line}</p>)}
            </div>
          ) : (
            <div className={`flex items-center gap-2 rounded ${recess} px-2.5 py-2 text-xs text-tx3`}>
              <Presentation size={14} strokeWidth={1.5} className="shrink-0 text-ng" />
              <span>Empty presentation ({formatBytesShort(data.size)})</span>
            </div>
          )}
          <p className="num text-xs text-tx3">
            {total} {total === 1 ? 'slide' : 'slides'}{slides.length > 1 ? ` · Next: ${slides.slice(1, 3).map(s => s.title).join(' · ')}` : ''}
          </p>
        </div>
      )
    }
    return (
      <div className="space-y-2 p-2.5">
        {first && (first.elements?.length ?? 0) > 0 ? (
          <SlideCanvas filePath={filePath} slide={first} widthPt={data.slideWidth} heightPt={data.slideHeight} />
        ) : null}
        {slides.length === 0 ? (
          <p className="p-1 text-xs text-tx3">No slide text found.</p>
        ) : slides.map(s => (
          <div key={s.index} className={`rounded-md border border-ln-soft ${recess} p-2.5`}>
            <div className="mb-1 flex items-center gap-1.5">
              <span className="num rounded bg-ac/15 px-1.5 py-0.5 text-xs font-medium text-act">Slide {s.index}</span>
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-tx">{s.title}</span>
            </div>
            {s.lines.length > 0 ? (
              <ul className="space-y-0.5 text-xs text-tx2">
                {s.lines.slice(0, 8).map((line, i) => <li key={i} className="line-clamp-2">{line}</li>)}
              </ul>
            ) : null}
          </div>
        ))}
        {total > slides.length ? <p className="num text-xs text-tx3">Showing {slides.length} of {total} slides. Click to open full deck.</p> : null}
      </div>
    )
  }

  if (data.kind === 'csv' || data.kind === 'xlsx') {
    return (
      <TabularPreview
        rows={data.rows ?? []}
        totalRows={data.totalRows}
        totalCols={data.totalCols}
        sheetName={data.sheetName}
        sheetNames={data.sheetNames}
        compact={!interactive}
        surfaceClass={recess}
      />
    )
  }

  if (data.kind === 'docx') {
    const blocks = (data.blocks ?? []).slice(0, interactive ? 80 : 8)
    return (
      <div className={`space-y-1.5 text-xs leading-5 text-tx2 ${interactive ? 'p-3' : `max-h-[190px] overflow-hidden rounded border border-ln-soft ${recess} p-2`}`}>
        {blocks.length === 0 ? (
          <p className="text-tx3">No readable text in document.</p>
        ) : blocks.map((b, i) => {
          if (b.image) {
            return <img key={i} src={archiveMediaUrl(filePath, b.image)} alt="" loading="lazy" className="max-h-28 rounded object-contain" />
          }
          if (b.table?.length) {
            return (
              <div key={i} className="overflow-auto rounded border border-ln-soft">
                <table className="w-full text-left text-xs">
                  <tbody>
                    {b.table.slice(0, interactive ? 6 : 3).map((r, ri) => (
                      <tr key={ri} className={ri === 0 ? 'bg-sf2/70 font-medium text-tx' : 'border-t border-ln/50'}>
                        {r.slice(0, 5).map((c, ci) => <td key={ci} className="max-w-[100px] truncate px-1.5 py-0.5">{c}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          }
          return b.level > 0
            ? <div key={i} className={`font-semibold text-tx ${b.level === 1 ? 'pt-0.5 text-sm' : 'text-xs'}`}>{b.text}</div>
            : <p key={i} className={interactive ? 'whitespace-pre-wrap' : 'line-clamp-2'}>{b.list ? `• ${b.text}` : b.text}</p>
        })}
      </div>
    )
  }

  if (data.kind === 'archive') {
    const entries = (data.entries ?? []).slice(0, interactive ? 40 : 7)
    const total = data.totalEntries ?? entries.length
    return (
      <div className={`space-y-1.5 ${pad}`}>
        <div className="num flex items-center gap-1.5 text-xs text-tx3">
          <FileArchive size={13} strokeWidth={1.5} className="shrink-0" />
          <span>{total} {total === 1 ? 'entry' : 'entries'}{data.totalUncompressed ? ` · ${formatBytesShort(data.totalUncompressed)} uncompressed` : ''}</span>
        </div>
        {entries.length > 0 ? (
          <ul className={`divide-y divide-ln/40 rounded border border-ln-soft ${recess} px-2 py-1 text-xs`}>
            {entries.map((entry, i) => (
              <li key={i} className="flex items-center gap-2 py-0.5">
                <span className="num min-w-0 flex-1 truncate text-tx2">{entry.name}</span>
                {entry.dir ? null : <span className="num shrink-0 text-tx3">{formatBytesShort(entry.size)}</span>}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    )
  }

  if (data.kind === 'markdown') {
    return (
      <div className={`prose-hw text-xs leading-5 ${interactive ? 'p-3' : `max-h-[180px] overflow-hidden rounded border border-ln-soft ${recess} p-2`}`}>
        <Markdown remarkPlugins={[remarkGfm]} urlTransform={safeMarkdownUrl} components={PREVIEW_MD_COMPONENTS}>
          {interactive ? (data.text || '') : (data.text || '').slice(0, 1200)}
        </Markdown>
        {data.truncated ? <p className="num mt-2 text-xs text-tx3">Preview truncated. Click to open full file.</p> : null}
      </div>
    )
  }

  if (data.kind === 'text') {
    return (
      <div className={pad}>
        <pre className={`num whitespace-pre-wrap break-words rounded ${recess} p-2 text-xs leading-[18px] text-tx2 ${interactive ? '' : 'max-h-[160px] overflow-hidden'}`}>
          {interactive ? (data.text || '(empty file)') : (data.text || '(empty file)').slice(0, 900)}
        </pre>
        {data.truncated ? <p className="num mt-1.5 text-xs text-tx3">Preview truncated. Click to open full file.</p> : null}
      </div>
    )
  }

  return (
    <div className={`space-y-1 text-xs text-tx2 ${interactive ? 'p-3' : ''}`}>
      <p className="text-tx">No inline preview for .{data.ext || 'file'} files ({formatBytesShort(data.size)}).</p>
      {interactive ? <p className="num break-all text-tx3">{filePath}</p> : null}
      {interactive && data.mtimeMs ? <p className="num text-tx3">Modified {new Date(data.mtimeMs).toLocaleString()}</p> : null}
    </div>
  )
}
