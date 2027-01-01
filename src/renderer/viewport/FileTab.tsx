import type { WebviewTag } from 'electron'
import { Clipboard, Copy, Download, ExternalLink, FileQuestion, FolderOpen, Minus, Plus, Printer, Repeat, RotateCcw, RotateCw, Save, SkipBack, SkipForward } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { extension, fileUrl, isEditableTextFile, isRunnable, isVideoExt, mediaUrl, viewerFor } from '../../shared/canvasFiles'
import { Orb } from '../context/Orb'
import { hostOf, keysOf } from '../ui/host'
import { invalidatePreview } from '../ui/previewCache'
import { Stage } from '../ui/Stage'
import { useTwoClick } from '../ui/twoClick'
import { AnnotateCard, AnnotateControls } from './AnnotateUI'
import { ArchiveView, DocumentView, SheetView, SlidesView, useOneFlight } from './fileViewers'
import { useWebviewAnnotate } from './useAnnotate'
import { buffers, hermesOwned, savers, type Tab, useTabs } from './useTabs'
import { registerWebview, reportShown, reportViewState, setMediaPlaying } from './webviews'

const CodeEditor = lazy(() => import('./CodeEditor'))

// Same as the transcript: links open in the default browser; remote images render as their link (a remote image is an exfiltration channel).
const MD_COMPONENTS = {
  a: ({ node: _n, ...props }: any) => <a {...props} target="_blank" rel="noreferrer" />,
  img: ({ src, alt }: any) => (src ? <a href={src} target="_blank" rel="noreferrer">{alt || src}</a> : <span>{alt || ''}</span>)
}

// Electron prefixes IPC errors with "Error invoking remote method ...".
const rawMessage = (e: unknown) => (e instanceof Error ? e.message : String(e))
const cleanMessage = (e: unknown) => {
  const cleaned = rawMessage(e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  if (/\bENOENT\b|no such file or directory/i.test(cleaned)) {
    return 'This file could not be found on disk. It may have been moved, renamed, or deleted.'
  }
  return cleaned
}
const fileName = (path: string) => path.split(/[\\/]/).pop() || path
const fmtDuration = (secs: number) => {
  if (!Number.isFinite(secs) || secs < 0) return ''
  const s = Math.round(secs)
  const m = Math.floor(s / 60)
  const r = s % 60
  return m > 0 ? `${m}:${String(r).padStart(2, '0')}` : `${r}s`
}

const ICON = { size: 14, strokeWidth: 1.5 } as const
const iconButton = 'btn btn-quiet w-7 shrink-0 justify-center px-0'
const Segment = ({ value, onChange, options, label }: { value: string; onChange(v: string): void; options: Array<[string, string]>; label: string }) => (
  <div className="flex shrink-0 gap-1" role="group" aria-label={label}>
    {options.map(([v, text]) => <button key={v} className={`btn ${value === v ? '' : 'btn-quiet'}`} aria-pressed={value === v} onClick={() => onChange(v)}>{text}</button>)}
  </div>
)

/** The bar every file tab starts with: what this kind of file can do on the left, where the file is in the middle, and on
 *  the right what any file can do: be read again, saved as a copy, opened in its own app, found in Explorer. */
function FileBar({ path, onReload, children, end }: { path: string; onReload?(): void; children?: React.ReactNode; end?: React.ReactNode }) {
  const [notice, setNotice] = useState<{ text: string; bad: boolean } | null>(null)
  const attempt = (work: Promise<string | null | void>) => void work.then(text => setNotice(text ? { text, bad: false } : null)).catch(e => setNotice({ text: cleanMessage(e), bad: true }))
  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-1 overflow-hidden px-2" data-file-bar>
        {children}
        <span className="num min-w-0 flex-1 truncate px-1 text-xs text-tx3" title={path}>{path}</span>
        {end}
        {onReload ? <button className={iconButton} aria-label="Read the file again" title="Read this file from disk again" onClick={onReload}><RotateCw {...ICON} /></button> : null}
        <button className={iconButton} aria-label="Save a copy" title="Choose where to save a copy of this file" onClick={() => attempt(window.files.saveCopy(path).then(saved => (saved ? `Copy saved to ${saved}` : null)))}><Download {...ICON} /></button>
        {/* Hidden in the explorer's preview, whose right-click menu has these three. */}
        <span className="contents" data-file-out>
        {isRunnable(path) ? null : <button className={iconButton} aria-label="Open in its own app" title="Open this file in the app Windows uses for it" onClick={() => attempt(window.files.openExternal(path))}><ExternalLink {...ICON} /></button>}
        <button className={iconButton} aria-label="Reveal in Explorer" title="Show this file in Explorer" onClick={() => attempt(window.files.reveal(path))}><FolderOpen {...ICON} /></button>
        <button className={iconButton} aria-label="Copy path" title="Copy this file's path" onClick={() => void window.shell.copy(path)}><Clipboard {...ICON} /></button>
        </span>
      </div>
      <div className="divider" />
      {notice ? <div className={`shrink-0 bg-sf px-3 py-2 text-sm ${notice.bad ? 'text-rk' : 'text-tx2'}`}>{notice.text}</div> : null}
    </>
  )
}

/** A file tab in the canvas: the viewer follows the kind of file. Asked for again (Hermes delivered it again, or it was
 *  opened again), the tab reads the file again, because a generated file is usually one that was just rewritten. */
export function FileTab({ tab, active = true, quick = false }: { tab: Extract<Tab, { kind: 'file' }>; active?: boolean; /** In the explorer's preview: a web page shows as its text, so a click in a list never runs it. */ quick?: boolean }) {
  const viewer = viewerFor(tab.path)
  const rev = useTabs(s => s.rev[tab.id] ?? 0)
  const [again, setAgain] = useState(0) // the bar's own reload
  const [source, setSource] = useState(false) // a web page or CSV/TSV shown as its editable source text
  const turn = rev + again
  const reload = () => { invalidatePreview(tab.path); setAgain(n => n + 1) }
  useEffect(() => () => { reportShown(tab.id, null); reportViewState(tab.id, null); setMediaPlaying(tab.id, false); hermesOwned.delete(tab.id) }, [tab.id])

  const renderBar = (props: { path: string; onReload?(): void; children?: React.ReactNode; end?: React.ReactNode }) => <FileBar {...props} />
  const renderFallback = (why?: string) => <NoViewer id={tab.id} path={tab.path} why={why} onReload={reload} />

  if (viewer === 'image') return <ImageView id={tab.id} path={tab.path} turn={turn} onReload={reload} />
  if (viewer === 'media') return <MediaView id={tab.id} path={tab.path} turn={turn} active={active} quick={quick} onReload={reload} renderFallback={renderFallback} />
  if (viewer === 'slides') return <SlidesView id={tab.id} path={tab.path} turn={turn} active={active} quick={quick} onReload={reload} renderBar={renderBar} renderFallback={renderFallback} />
  if (viewer === 'docx') return <DocumentView id={tab.id} path={tab.path} turn={turn} onReload={reload} renderBar={renderBar} renderFallback={renderFallback} />
  if (viewer === 'archive') return <ArchiveView id={tab.id} path={tab.path} turn={turn} onReload={reload} renderBar={renderBar} renderFallback={renderFallback} />
  if (viewer === 'sheet') {
    if (isEditableTextFile(tab.path)) {
      const sheetToggle = (
        <Segment
          label="Table view"
          value={source ? 'source' : 'table'}
          options={[['table', 'Table'], ['source', 'Source']]}
          onChange={v => {
            const wantSource = v === 'source'
            if (wantSource === source) return
            if (useTabs.getState().dirty[tab.id]) {
              window.dispatchEvent(new CustomEvent('hw:toast', { detail: 'Save your edits (Ctrl+S) before switching between Table and Source view.' }))
              return
            }
            setSource(wantSource)
          }}
        />
      )
      // Mount only the active view so SheetView and TextFile never collide on shared buffers/savers/dirty maps.
      return source
        ? <TextFile id={tab.id} path={tab.path} turn={turn} end={sheetToggle} />
        : <SheetView id={tab.id} path={tab.path} turn={turn} onReload={reload} end={sheetToggle} renderBar={renderBar} renderFallback={renderFallback} />
    }
    return <SheetView id={tab.id} path={tab.path} turn={turn} onReload={reload} renderBar={renderBar} renderFallback={renderFallback} />
  }
  if (viewer === 'other') return <NoViewer id={tab.id} path={tab.path} onReload={reload} />
  if (viewer === 'page' && quick) return <TextFile id={tab.id} path={tab.path} turn={turn} />
  const toggle = viewer === 'page'
    ? <Segment label="Page view" value={source ? 'source' : 'page'} options={[['page', 'Page'], ['source', 'Source']]} onChange={v => { setSource(v === 'source'); if (v === 'page') reload() }} />
    : null
  if (viewer === 'pdf') return <PageView id={tab.id} path={tab.path} turn={turn} quick={quick} onReload={reload} end={toggle} />
  // For HTML files keep TextFile mounted once Source has been opened so switching back to Page never loses unsaved edits (A5).
  if (viewer === 'page') {
    return (
      <div className="h-full min-h-0">
        <div className="h-full min-h-0" hidden={source}><PageView id={tab.id} path={tab.path} turn={turn} hidden={source} onReload={reload} end={toggle} /></div>
        <div className="h-full min-h-0" hidden={!source}><TextFile id={tab.id} path={tab.path} turn={turn} end={toggle} quiet={!source} /></div>
      </div>
    )
  }
  return <TextFile id={tab.id} path={tab.path} turn={turn} end={toggle} />
}

const SCALE = { min: 0.05, max: 8 }
const PAD = 32 // the 16 px the picture keeps clear of the edges on every side

function ImageView({ id, path, turn, onReload }: { id: string; path: string; turn: number; onReload(): void }) {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const [zoom, setZoom] = useState<number | 'fit'>('fit')
  const [rotation, setRotation] = useState(0)
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)
  const [, measured] = useState(0)
  useEffect(() => { setFailed(false) }, [turn])
  useEffect(() => { setRotation(0); setZoom('fit') }, [path])
  // "Fit" depends on the room there is: work it out again whenever the tab changes size (a column dragged, the tab shown).
  useEffect(() => {
    const observer = new ResizeObserver(() => measured(n => n + 1))
    if (box.current) observer.observe(box.current)
    return () => observer.disconnect()
  }, [])

  // The whole picture in view, never enlarged.
  const room = box.current
  const swapped = rotation % 180 !== 0
  const effW = size ? (swapped ? size.h : size.w) : 0
  const effH = size ? (swapped ? size.w : size.h) : 0
  const fit = size && room && room.clientWidth > PAD ? Math.min(1, (room.clientWidth - PAD) / effW, (room.clientHeight - PAD) / effH) : 1
  const scale = zoom === 'fit' ? fit : zoom
  const step = (up: boolean) => setZoom(Math.min(SCALE.max, Math.max(SCALE.min, scale * (up ? 1.25 : 0.8))))
  const copyImg = () => {
    void window.files.copyImage?.(path).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    }).catch(e => {
      window.dispatchEvent(new CustomEvent('hw:toast', { detail: cleanMessage(e) }))
    })
  }

  const drawW = size ? Math.max(1, Math.round(size.w * scale)) : 0
  const drawH = size ? Math.max(1, Math.round(size.h * scale)) : 0
  const boxW = swapped ? drawH : drawW
  const boxH = swapped ? drawW : drawH

  return (
    <div className="flex h-full flex-col">
      <FileBar path={path} onReload={onReload}
        end={size ? <span className="num shrink-0 px-1 text-xs text-tx3">{size.w} x {size.h}</span> : null}>
        <button className={iconButton} aria-label="Zoom out" title="Show the image smaller. Ctrl with the mouse wheel does the same." onClick={() => step(false)}><Minus {...ICON} /></button>
        <span className="num w-11 shrink-0 text-center text-xs text-tx2" data-zoom>{Math.round(scale * 100)}%</span>
        <button className={iconButton} aria-label="Zoom in" title="Show the image larger. Ctrl with the mouse wheel does the same." onClick={() => step(true)}><Plus {...ICON} /></button>
        <Segment label="Image size" value={zoom === 'fit' ? 'fit' : zoom === 1 ? 'actual' : ''} options={[['fit', 'Fit'], ['actual', '100%']]} onChange={v => setZoom(v === 'fit' ? 'fit' : 1)} />
        <button type="button" className={iconButton} aria-label="Rotate left" title="Rotate 90 degrees counter-clockwise" onClick={() => setRotation(r => (r + 270) % 360)}><RotateCcw {...ICON} /></button>
        <button type="button" className={iconButton} aria-label="Rotate right" title="Rotate 90 degrees clockwise" onClick={() => setRotation(r => (r + 90) % 360)}><RotateCw {...ICON} /></button>
        <button type="button" className="btn btn-quiet shrink-0" title="Copy image pixels to the clipboard" onClick={copyImg}><Copy {...ICON} />{copied ? 'Copied' : 'Copy image'}</button>
      </FileBar>
      {/* Wrapper sized to the rotated bounding box so scrolling reaches every corner cleanly at 90/270 degrees. */}
      <div ref={box} className="flex min-h-0 flex-1 overflow-auto bg-sunk p-4" onWheel={e => { if (e.ctrlKey) step(e.deltaY < 0) }}>
        {failed ? <p className="m-auto text-sm text-rk">This image could not be shown.</p> : (
          <div className="m-auto flex shrink-0 items-center justify-center" style={size ? { width: boxW, height: boxH } : undefined}>
            <img
              key={turn} src={`${mediaUrl(path)}?v=${turn}`} alt={fileName(path)} draggable={false}
              className="block max-w-none shrink-0 select-none transition-transform"
              style={size
                ? { width: drawW, height: drawH, transform: rotation ? `rotate(${rotation}deg)` : undefined }
                : { maxWidth: '100%', maxHeight: '100%', transform: rotation ? `rotate(${rotation}deg)` : undefined }}
              onLoad={e => {
                const w = e.currentTarget.naturalWidth, h = e.currentTarget.naturalHeight
                setSize({ w, h })
                reportShown(id, `image shown, ${w} x ${h} pixels`)
                reportViewState(id, { width: w, height: h })
              }}
              onError={() => {
                setFailed(true); setSize(null)
                reportShown(id, 'the image could not be shown (the file is missing, or is not a picture)')
                reportViewState(id, null)
              }}
            />
          </div>
        )}
      </div>
    </div>
  )
}

/** A PDF or a web page file, in a guest page of its own: the same sandboxed kind a browser tab uses, so nothing the file
 *  runs can reach this window. Registered like a browser tab's page, so the tab bridge can read it and act on it. */
function PageView({ id, path, turn, hidden = false, quick = false, onReload, end }: { id: string; path: string; turn: number; hidden?: boolean; quick?: boolean; onReload(): void; end?: React.ReactNode }) {
  const view = useRef<WebviewTag | null>(null)
  const paneRef = useRef<HTMLDivElement>(null)
  const pdf = viewerFor(path) === 'pdf'
  const isActive = useTabs(s => s.active === id)
  const [ready, setReady] = useState(false)
  const [reading, setReading] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [paneSize, setPaneSize] = useState({ width: 800, height: 600 })
  const annotate = useWebviewAnnotate(view, { ready: !pdf && ready, active: !pdf && isActive && !hidden, url: path, title: fileName(path) })
  const resetAnnotateRef = useRef(annotate.resetPage)
  resetAnnotateRef.current = annotate.resetPage
  const hiddenRef = useRef(hidden) // only the view in sight tells the bridge what is on screen
  hiddenRef.current = hidden

  const applyZoom = (next: number) => {
    const clamped = Math.min(pdf ? 5 : 2.5, Math.max(pdf ? 0.1 : 0.5, Math.round(next * 100) / 100))
    setZoom(clamped)
    try { view.current?.setZoomFactor(clamped) } catch { /* webview not ready */ }
  }
  // Ctrl with + - 0 pressed inside this page. A PDF is fitted by its viewer and zoomed by its own bar and the wheel too, so its step starts from what it really shows.
  const keyZoom = useRef<(key: unknown) => void>(() => {})
  keyZoom.current = key => {
    const el = view.current
    if (!el || el.ownerDocument.activeElement !== el || typeof key !== 'string' || !key.startsWith('zoom')) return
    let now = zoom
    if (pdf) try { now = el.getZoomFactor() } catch { return }
    applyZoom(key === 'zoom0' ? 1 : pdf ? now * (key === 'zoom+' ? 1.25 : 0.8) : now + (key === 'zoom+' ? 0.15 : -0.15))
  }
  useEffect(() => {
    const off = [window.viewportKeys?.onShortcut(key => keyZoom.current(key)), window.floats?.onShortcut(key => keyZoom.current(key))]
    return () => { for (const stop of off) stop?.() }
  }, [])

  useEffect(() => {
    setReady(false)
    setZoom(1)
    resetAnnotateRef.current()
    const el = view.current
    if (!el) return
    registerWebview(id, el)
    // The PDF viewer fits the page once it has read the whole file and undoes any zoom made before: until then it is covered.
    // `alive`: an answer about the page before a reload says nothing about this one. `limit`: the cover goes even if no answer ever comes.
    let alive = true, waiting: ReturnType<typeof setTimeout> | undefined
    const uncover = () => { if (alive) setReading(false) }
    const look = async () => {
      let done = true
      try { done = await window.files.pdfReady(el.getWebContentsId()) } catch { /* a viewer that cannot be asked is not waited for */ }
      if (done) uncover(); else if (alive) waiting = setTimeout(() => void look(), 120)
    }
    if (pdf) setReading(true)
    const limit = pdf ? setTimeout(uncover, 120_000) : undefined
    const onReady = () => { setReady(true); clearTimeout(waiting); if (pdf) void look(); else try { setZoom(el.getZoomFactor()) } catch { /* a page that is gone */ } if (!hiddenRef.current) reportShown(id, pdf ? 'PDF shown in the built-in viewer' : `page shown: ${el.getTitle() || 'untitled'}`) }
    const fail = (e: Electron.DidFailLoadEvent) => { if (!e.isMainFrame || e.errorCode === -3) return; setReading(false); if (!hiddenRef.current) reportShown(id, `could not be shown: ${e.errorDescription}`) }
    const moved = () => resetAnnotateRef.current() // the file's page went elsewhere (a link, a redirect): its overlay and pins went with it
    el.addEventListener('dom-ready', onReady)
    el.addEventListener('did-fail-load', fail)
    el.addEventListener('did-navigate', moved)
    el.addEventListener('render-process-gone', uncover)
    return () => { alive = false; clearTimeout(waiting); clearTimeout(limit); el.removeEventListener('render-process-gone', uncover); el.removeEventListener('dom-ready', onReady); el.removeEventListener('did-fail-load', fail); el.removeEventListener('did-navigate', moved); registerWebview(id, null) }
  }, [id, pdf, turn])

  useEffect(() => {
    const el = paneRef.current
    if (!el) return
    const measure = () => setPaneSize({ width: el.clientWidth, height: el.clientHeight })
    measure()
    const observer = new (hostOf(el).ResizeObserver)(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return (
    <div className="flex h-full flex-col">
      <FileBar
        path={path}
        onReload={onReload}
        end={<>{!pdf ? <AnnotateControls annotate={annotate} disabled={!ready} compact /> : null}{end}</>}
      >
        {/* A PDF's own viewer has the zoom, and shows the true one; a second one beside it said 100% over a page at 42%. */}
        {pdf ? null : <><button type="button" className={iconButton} disabled={!ready} aria-label="Zoom out page" title="Zoom out" onClick={() => applyZoom(zoom - 0.15)}><Minus {...ICON} /></button>
        <button type="button" className="btn btn-quiet num w-11 shrink-0 justify-center px-0 text-xs text-tx2" disabled={!ready} title="Reset zoom to 100%" onClick={() => applyZoom(1)}>{Math.round(zoom * 100)}%</button>
        <button type="button" className={iconButton} disabled={!ready} aria-label="Zoom in page" title="Zoom in" onClick={() => applyZoom(zoom + 0.15)}><Plus {...ICON} /></button></>}
        <button type="button" className={iconButton} disabled={!ready} aria-label="Print" title="Print this file" onClick={() => { try { void view.current?.print() } catch { /* ignore */ } }}><Printer {...ICON} /></button>
      </FileBar>
      <div ref={paneRef} className="relative flex min-h-0 flex-1 flex-col">
        <webview key={turn} ref={view as any} src={`${fileUrl(path)}${pdf && quick ? '#navpanes=0&view=FitH' : ''}`} partition="hw-file-pages" className="min-h-0 flex-1" data-tab-id={id} />
        {reading ? <div role="status" className="absolute inset-0 flex items-center justify-center bg-sunk" data-pdf-reading><div className="appear-late flex flex-col items-center gap-3"><Orb loop="vortex" size={104} /><p className="text-base font-medium text-tx">Loading PDF</p></div></div> : null}
        {!pdf && annotate.draft ? (
          <AnnotateCard
            draft={annotate.draft}
            number={annotate.draftNumber}
            note={annotate.draftNote}
            paneSize={paneSize}
            onChange={annotate.setDraftNote}
            onSave={andFlush => void annotate.saveDraft(andFlush)}
            onCancel={() => void annotate.cancelDraft()}
          />
        ) : null}
      </div>
    </div>
  )
}

const SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const

function MediaView({
  id, path, turn, active, quick = false, onReload, renderFallback
}: {
  id: string; path: string; turn: number; active: boolean; quick?: boolean; onReload(): void; renderFallback(why?: string): React.ReactNode
}) {
  const video = isVideoExt(path)
  const mediaRef = useRef<HTMLMediaElement | null>(null)
  const [meta, setMeta] = useState<{ w?: number; h?: number; duration?: number } | null>(null)
  const [speedIdx, setSpeedIdx] = useState(1)
  const [loop, setLoop] = useState(false)
  const [failed, setFailed] = useState(false)
  const src = `${mediaUrl(path)}?v=${turn}`
  const speed = SPEEDS[speedIdx]

  useEffect(() => { setFailed(false); setMeta(null); setSpeedIdx(1); setLoop(false); setMediaPlaying(id, false) }, [id, path, turn])
  useEffect(() => () => { setMediaPlaying(id, false) }, [id])
  useEffect(() => {
    if (mediaRef.current) mediaRef.current.playbackRate = speed
  }, [speed])
  // Pause hidden video tabs automatically so offscreen playback never burns CPU/GPU decode cycles.
  useEffect(() => {
    if (!active && video && mediaRef.current && !mediaRef.current.paused) {
      try { mediaRef.current.pause() } catch { /* ignore */ }
    }
  }, [active, video])

  const seekBy = useCallback((delta: number) => {
    const el = mediaRef.current
    if (!el || !Number.isFinite(el.duration)) return
    el.currentTime = Math.min(el.duration, Math.max(0, el.currentTime + delta))
  }, [])

  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable || target.closest('button, a, select, summary, [role="button"], [role="menuitem"], [aria-modal="true"]'))) return
      const el = mediaRef.current
      if (!el) return
      if (e.key === ' ') {
        e.preventDefault()
        if (el.paused) void el.play().catch(() => {})
        else el.pause()
      } else if (e.key === 'ArrowLeft') { e.preventDefault(); seekBy(-5) }
      else if (e.key === 'ArrowRight') { e.preventDefault(); seekBy(5) }
    }
    return keysOf(mediaRef, onKey, false)
  }, [active, seekBy])

  if (failed) {
    return <>{renderFallback(`Chromium could not play this .${extension(path) || 'media'} file here (unsupported codec or missing file).`)}</>
  }

  const loaded = (e: React.SyntheticEvent<HTMLMediaElement>) => {
    const el = e.currentTarget
    el.playbackRate = speed
    const duration = Number.isFinite(el.duration) ? el.duration : undefined
    const v = video ? (el as HTMLVideoElement) : null
    const w = v && v.videoWidth > 0 ? v.videoWidth : undefined
    const h = v && v.videoHeight > 0 ? v.videoHeight : undefined
    setMeta({ w, h, duration })
    const dims = w && h ? `${w} x ${h}, ` : ''
    reportShown(id, `${video ? 'video' : 'audio'} ready to play, ${dims}${duration !== undefined ? `${Math.round(duration)} seconds` : 'unknown length'}`)
    reportViewState(id, { ...(w ? { width: w } : {}), ...(h ? { height: h } : {}), ...(duration !== undefined ? { duration } : {}) })
  }
  const onError = () => {
    setFailed(true)
    setMediaPlaying(id, false)
    reportShown(id, 'could not be played (the file is missing, or is in a codec Chromium does not play)')
    reportViewState(id, null)
  }
  const metaText = [meta?.w && meta?.h ? `${meta.w} x ${meta.h}` : '', meta?.duration !== undefined ? fmtDuration(meta.duration) : ''].filter(Boolean).join(' · ')

  const player = (cls: string) => (
    <video
      ref={el => { mediaRef.current = el }}
      key={turn}
      src={src}
      controls
      loop={loop}
      preload="metadata"
      className={cls}
      onLoadedMetadata={loaded}
      onPlay={() => setMediaPlaying(id, true)}
      onPause={() => setMediaPlaying(id, false)}
      onEnded={() => setMediaPlaying(id, false)}
      onError={onError}
    />
  )
  return (
    <div className="flex h-full flex-col" data-viewer="media">
      <FileBar path={path} onReload={onReload} end={metaText ? <span className="num shrink-0 px-1 text-xs text-tx3">{metaText}</span> : null}>
        <button type="button" className={iconButton} aria-label="Back 10 seconds" title="Skip back 10 seconds (Left arrow = 5s)" onClick={() => seekBy(-10)}><SkipBack {...ICON} /></button>
        <button type="button" className={iconButton} aria-label="Forward 10 seconds" title="Skip forward 10 seconds (Right arrow = 5s)" onClick={() => seekBy(10)}><SkipForward {...ICON} /></button>
        <button type="button" className="btn btn-quiet num shrink-0" aria-label="Playback speed" title="Cycle playback speed (0.75x to 2x)" onClick={() => setSpeedIdx(i => (i + 1) % SPEEDS.length)}>{speed}x</button>
        <button type="button" className={`btn ${loop ? '' : 'btn-quiet'} shrink-0`} aria-pressed={loop} title="Toggle playback loop" onClick={() => setLoop(v => !v)}><Repeat {...ICON} />Loop</button>
      </FileBar>
      {video && quick ? <Stage size={meta?.w && meta.h ? { w: meta.w, h: meta.h } : null}>{player('h-full w-full')}</Stage> : <div className="flex min-h-0 flex-1 items-center justify-center bg-sunk p-6">
        {video ? player('max-h-full max-w-full rounded') : (
          <audio
            ref={el => { mediaRef.current = el }}
            key={turn}
            src={src}
            controls
            loop={loop}
            preload="metadata"
            className="w-full max-w-xl"
            onLoadedMetadata={loaded}
            onPlay={() => setMediaPlaying(id, true)}
            onPause={() => setMediaPlaying(id, false)}
            onEnded={() => setMediaPlaying(id, false)}
            onError={onError}
          />
        )}
      </div>}
    </div>
  )
}

/** A kind the canvas has no viewer for (legacy OLE binary Office, executables, unsupported codecs, or missing files): say so cleanly. */
function NoViewer({ id, path, why, quiet = false, onReload }: { id: string; path: string; why?: string; quiet?: boolean; onReload?(): void }) {
  const missing = /\bENOENT\b|no such file|could not be found on disk/i.test(why ?? '')
  useEffect(() => { if (!quiet) reportShown(id, why ? `not shown: ${why}` : 'no viewer for this kind of file here; the tab offers to open it in its own app') }, [id, why, quiet])
  return (
    <div className="flex h-full flex-col">
      <FileBar path={path} onReload={onReload} />
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-sunk p-6 text-center">
        <FileQuestion size={28} strokeWidth={1.5} className="text-tx3" />
        <p className="text-base text-tx">{fileName(path)}</p>
        <p className="max-w-md text-sm text-tx2">{why ?? `The canvas has no viewer for .${extension(path) || 'this kind of'} files.`}</p>
        <div className="flex gap-2">
          {missing ? (
            <>
              {onReload ? <button type="button" className="btn" onClick={onReload}><RotateCw {...ICON} />Try again</button> : null}
              <button type="button" className="btn btn-quiet" onClick={() => useTabs.getState().close(id)}>Close tab</button>
            </>
          ) : (
            <>
              {isRunnable(path) ? null : <button type="button" className="btn" onClick={() => void window.files.openExternal(path).catch(() => {})}><ExternalLink {...ICON} />Open in its own app</button>}
              <button type="button" className="btn btn-quiet" onClick={() => void window.files.reveal(path)}><FolderOpen {...ICON} />Reveal in Explorer</button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/** `quiet`: the editor sits hidden beside the page of an .html file, and only the view in sight tells the bridge what is on screen. */
function TextFile({ id, path, turn, end, quiet = false }: { id: string; path: string; turn: number; end?: React.ReactNode; quiet?: boolean }) {
  const [text, setText] = useState<string | null>(null)
  const [saved, setSaved] = useState('')
  const [readOnly, setReadOnly] = useState(false)
  const [why, setWhy] = useState('') // the reason in words when main opened the file read-only for a reason other than Hermes's home
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [status, setStatus] = useState('')
  const [mode, setMode] = useState<'edit' | 'preview'>('edit')
  const two = useTwoClick()
  const loadSeqRef = useRef(0)
  const base = useRef<number | undefined>(undefined) // the version on disk these edits started from
  const isMd = /\.md$/i.test(path)
  const dirty = !readOnly && text !== null && text !== saved
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  useEffect(() => { if (!quiet && status) reportShown(id, status) }, [id, quiet, status])

  // `force` is the user's own request to reload the file over unsaved edits; a read that only follows `turn` never is.
  const load = useCallback(async (force = false) => {
    const seq = ++loadSeqRef.current
    try {
      const r = await window.files.read(path)
      if (seq !== loadSeqRef.current) return
      if (!force && dirtyRef.current) return // typed while the file was being read: the user's edits stay
      hermesOwned.set(id, Boolean(r.readOnly && !r.why))
      base.current = r.mtimeMs
      setText(r.text); setSaved(r.text); setReadOnly(Boolean(r.readOnly)); setWhy(r.why ?? ''); setError(null); setNotice(null); setConflict(false)
      setStatus(r.readOnly ? 'text shown read-only' : 'text shown in the editor')
    } catch (e) {
      if (seq !== loadSeqRef.current) return
      setError(cleanMessage(e))
    }
  }, [id, path])
  // Asked for again, the file is read again, but never over edits that have not been saved.
  useEffect(() => { if (!dirtyRef.current) void load() }, [load, turn])
  useEffect(() => { useTabs.getState().setDirty(id, dirty) }, [id, dirty])
  useEffect(() => () => { useTabs.getState().setDirty(id, false) }, [id])

  const write = useCallback(async (force: boolean) => {
    if (text === null || readOnly) return false
    try {
      base.current = (await window.files.write(path, text, force, base.current)).mtimeMs
      invalidatePreview(path)
      setSaved(text); setConflict(false); setNotice(null)
      return textRef.current === text // false when more was typed while it was written
    } catch (e) {
      if (rawMessage(e).includes('CHANGED_ON_DISK')) setConflict(true)
      else setNotice(cleanMessage(e))
      return false
    }
  }, [path, text, readOnly])
  const save = useOneFlight(write)
  useEffect(() => {
    savers.set(id, () => save())
    return () => { savers.delete(id) }
  }, [id, save])
  // What the editor holds, for the tab bridge: Hermes must read the edits the user has not saved, not the older file on disk.
  const textRef = useRef(text)
  textRef.current = text
  useEffect(() => { buffers.set(id, () => textRef.current); return () => { buffers.delete(id) } }, [id])

  // Too large, missing, or not text after all: the file still gets its bar, and its own app.
  if (error) return <NoViewer id={id} path={path} why={error} quiet={quiet} onReload={() => void load(true)} />
  if (text === null) return <div className="p-4 text-sm text-tx3">Loading...</div>

  return (
    <div
      className="flex h-full flex-col"
      onKeyDown={e => { if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') { e.preventDefault(); void save() } }}
    >
      <FileBar path={path} onReload={dirty ? undefined : () => void load()}
        end={<>{isMd ? <Segment label="Markdown view" value={mode} options={[['edit', 'Edit'], ['preview', 'Preview']]} onChange={v => setMode(v as 'edit' | 'preview')} /> : null}{end}</>}>
        {readOnly ? (
          <span className="set-chip bg-sf3 text-tx3" title={why || "This file is in Hermes's own folder, so it can only be read here"}>Read-only</span>
        ) : (
          <button className="btn shrink-0" disabled={!dirty} title={dirty ? 'Save your changes to this file. If it changed on disk meanwhile, nothing is overwritten until you choose. (Ctrl+S)' : 'There is nothing to save: you have not changed this file'} onClick={() => void save()}><Save {...ICON} />Save</button>
        )}
        <button className="btn btn-quiet shrink-0" onClick={() => void window.shell.copy(text)}><Copy {...ICON} />Copy all</button>
      </FileBar>
      {conflict ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 bg-sf px-3 py-2 text-sm">
          <span className="text-rk">This file changed on disk.</span>
          <button
            type="button"
            className={`btn ${two.armed === 'reload' ? 'btn-danger' : 'btn-secondary'}`}
            title={two.armed === 'reload' ? 'Click again to discard your unsaved edits and reload from disk' : 'Discard your unsaved edits and reload from disk (takes a second click)'}
            onClick={() => { if (two.confirm('reload')) void load(true) }}
          >
            {two.armed === 'reload' ? 'Click again to lose edits & reload' : 'Reload from disk (lose my edits)'}
          </button>
          <button
            type="button"
            className={`btn ${two.armed === 'overwrite' ? 'btn-danger' : 'btn-secondary'}`}
            title={two.armed === 'overwrite' ? 'Click again to overwrite the newer file on disk' : 'Overwrite the file on disk with your buffer (takes a second click)'}
            onClick={() => { if (two.confirm('overwrite')) void save(true) }}
          >
            {two.armed === 'overwrite' ? 'Click again to overwrite disk file' : 'Overwrite the disk version with mine'}
          </button>
        </div>
      ) : null}
      {notice ? <div className="shrink-0 bg-sf px-3 py-2 text-sm text-rk">{notice}</div> : null}
      {why ? <div className="shrink-0 bg-sf px-3 py-2 text-sm text-tx2">{why}</div> : null}
      <div className="min-h-0 flex-1" hidden={mode === 'preview'}>
        <Suspense fallback={<div className="p-4 text-sm text-tx3">Loading editor...</div>}>
          <CodeEditor path={path} value={text} readOnly={readOnly} onChange={setText} />
        </Suspense>
      </div>
      {mode === 'preview' ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="prose-hw"><Markdown remarkPlugins={[remarkGfm]} components={MD_COMPONENTS}>{text}</Markdown></div>
        </div>
      ) : null}
    </div>
  )
}
