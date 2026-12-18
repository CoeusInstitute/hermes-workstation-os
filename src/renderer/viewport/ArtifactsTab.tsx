import {
  Check, ChevronLeft, ChevronRight, Copy, ExternalLink, FileImage, FileText,
  FolderOpen, Globe, Layers, Link2, MessageSquare, RotateCw, Search
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { type ArtifactFilter, type ArtifactRecord, isArtifactFilePath } from '../../shared/artifacts'
import { asWindowsPath } from '../../shared/canvasFiles'
import { useSessions } from '../sessions/useSessions'
import { useConnection } from '../shell/ConnectionBanner'
import { ipcMessage } from '../ui/ipcMessage'
import { LinkContextMenu, type LinkMenuTarget } from '../ui/LinkContextMenu'
import { FileIcon } from './fileIcon'
import { openFile, openWeb } from './useTabs'

const IMAGE_PAGE_SIZE = 24
const TABLE_PAGE_SIZE = 100

const fmtTime = (ms: number) =>
  new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ms))

/** One conversion for the thumbnail, the file tab and Reveal: a file:// address and Git Bash's /c/... become a Windows path.
 *  A `~/...` path never gets here: main resolves it against the home folder when it lists the artifacts. */
function cleanPath(value: string): string {
  if (value.startsWith('file:///')) {
    try { value = decodeURIComponent(value.slice(8)) } catch { value = value.slice(8) }
  }
  return asWindowsPath(value)
}

function ImageCard({ artifact, onOpenFile, onOpenSession, onContextMenu }: {
  artifact: ArtifactRecord
  onOpenFile(path: string): void
  onOpenSession(id: string): void
  onContextMenu(target: LinkMenuTarget, e: React.MouseEvent): void
}) {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const local = isArtifactFilePath(artifact.value)

  useEffect(() => {
    let alive = true
    setSrc(null)
    setFailed(false)
    if (artifact.value.startsWith('data:image/')) { setSrc(artifact.value); return }
    if (!local) return
    void window.artifacts.thumb(cleanPath(artifact.value))
      .then(url => { if (alive) { if (url) setSrc(url); else setFailed(true) } })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [artifact.value, local])

  const open = () => {
    if (local) onOpenFile(cleanPath(artifact.value))
    else openWeb(artifact.value)
  }

  const menuTarget: LinkMenuTarget | null = local
    ? { kind: 'file', path: cleanPath(artifact.value) }
    : /^https?:\/\//i.test(artifact.value) ? { kind: 'url', url: artifact.value } : null

  const fileName = local ? (cleanPath(artifact.value).split(/[\\/]/).pop() || artifact.label) : artifact.label
  const parentHint = local ? cleanPath(artifact.value).replace(/[\\/][^\\/]+$/, '') : artifact.value

  return (
    <article className="set-card flex flex-col overflow-hidden" data-artifact-card={artifact.id}
      onContextMenu={e => { if (!menuTarget) return; e.preventDefault(); onContextMenu(menuTarget, e) }}>
      <button type="button" className="relative flex h-40 w-full items-center justify-center overflow-hidden bg-sunk p-2 transition-colors hover:bg-bg3"
        onClick={open} title={local ? 'Open this image in a canvas tab' : 'Open this image in a browser tab in the canvas'}>
        {src && !failed ? (
          <img src={src} alt={fileName} decoding="async"
            className="max-h-full max-w-full rounded-sm object-contain" onError={() => setFailed(true)} />
        ) : (
          <div className="flex flex-col items-center gap-1.5 text-tx3">
            <FileImage size={24} strokeWidth={1.4} />
            <span className="text-xs">{local ? (failed ? 'Preview unavailable' : 'Loading') : 'Remote image'}</span>
          </div>
        )}
      </button>
      <div className="flex flex-1 flex-col gap-1.5 p-3 shadow-[inset_0_1px_0_var(--ln-soft)]">
        <button type="button" className="truncate text-left text-sm font-medium text-tx hover:text-ac" onClick={open} title={artifact.value}>
          {fileName}
        </button>
        <div className="num truncate text-xs text-tx3" title={artifact.value}>{parentHint}</div>
        <div className="mt-auto flex items-center gap-1.5 pt-1 text-xs text-tx3">
          <button type="button" className="btn btn-quiet !h-6 min-w-0 flex-1 justify-start !px-1.5 text-xs"
            onClick={() => onOpenSession(artifact.sessionId)} title={`Open the conversation it came from: ${artifact.sessionTitle}`}>
            <MessageSquare size={12} strokeWidth={1.5} className="shrink-0" />
            <span className="truncate">{artifact.sessionTitle}</span>
          </button>
          <span className="num shrink-0 text-tx3">{fmtTime(artifact.timestamp)}</span>
        </div>
      </div>
    </article>
  )
}

function Pager({ total, page, pageSize, label, onChange }: {
  total: number; page: number; pageSize: number; label: string; onChange(p: number): void
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const start = total === 0 ? 0 : (page - 1) * pageSize + 1
  const end = Math.min(total, page * pageSize)
  return (
    <div className="flex items-center justify-between gap-3 py-1 text-xs text-tx3">
      <span className="num">{start}–{end} of {total} {label}</span>
      {pages > 1 ? (
        <div className="flex items-center gap-1">
          <button type="button" className="icon-btn !h-6 !w-6" disabled={page <= 1} aria-label="Previous page" title={page <= 1 ? 'This is the first page' : `Show the previous page of ${label}`} onClick={() => onChange(page - 1)}>
            <ChevronLeft size={14} strokeWidth={1.5} />
          </button>
          <span className="num px-1.5 text-tx2">{page} / {pages}</span>
          <button type="button" className="icon-btn !h-6 !w-6" disabled={page >= pages} aria-label="Next page" title={page >= pages ? 'This is the last page' : `Show the next page of ${label}`} onClick={() => onChange(page + 1)}>
            <ChevronRight size={14} strokeWidth={1.5} />
          </button>
        </div>
      ) : null}
    </div>
  )
}

export function ArtifactsTab() {
  const [artifacts, setArtifacts] = useState<ArtifactRecord[] | null>(null)
  const [meta, setMeta] = useState<{ scanned: number; skipped: number }>({ scanned: 0, skipped: 0 })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<ArtifactFilter>('all')
  const [query, setQuery] = useState('')
  const [imagePage, setImagePage] = useState(1)
  const [filePage, setFilePage] = useState(1)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [linkMenu, setLinkMenu] = useState<{ target: LinkMenuTarget; x: number; y: number } | null>(null)
  const openLinkMenu = (target: LinkMenuTarget, e: React.MouseEvent) => setLinkMenu({ target, x: e.clientX, y: e.clientY })
  const gateway = useConnection().state

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const out = await window.artifacts.list()
      setArtifacts(out.artifacts)
      setMeta({ scanned: out.scannedSessions, skipped: out.skippedSessions })
    } catch (err) {
      setError(ipcMessage(err))
    } finally {
      setLoading(false)
    }
  }, [])

  // Wait for gateway readiness so a tab restored across restarts loads automatically.
  useEffect(() => {
    if (gateway === 'ready') void refresh()
  }, [gateway, refresh])

  useEffect(() => { setImagePage(1); setFilePage(1) }, [filter, query, artifacts])

  const counts = useMemo(() => {
    const list = artifacts ?? []
    return {
      all: list.length,
      image: list.filter(a => a.kind === 'image').length,
      file: list.filter(a => a.kind === 'file').length,
      link: list.filter(a => a.kind === 'link').length
    }
  }, [artifacts])

  const visible = useMemo(() => {
    const list = artifacts ?? []
    const q = query.trim().toLowerCase()
    return list.filter(a => {
      if (filter !== 'all' && a.kind !== filter) return false
      if (!q) return true
      return a.label.toLowerCase().includes(q) || a.value.toLowerCase().includes(q) || a.sessionTitle.toLowerCase().includes(q)
    })
  }, [artifacts, filter, query])

  const images = useMemo(() => visible.filter(a => a.kind === 'image'), [visible])
  const rows = useMemo(() => visible.filter(a => a.kind !== 'image'), [visible])
  const pagedImages = useMemo(() => images.slice((imagePage - 1) * IMAGE_PAGE_SIZE, imagePage * IMAGE_PAGE_SIZE), [images, imagePage])
  const pagedRows = useMemo(() => rows.slice((filePage - 1) * TABLE_PAGE_SIZE, filePage * TABLE_PAGE_SIZE), [rows, filePage])

  const copyValue = (a: ArtifactRecord) => {
    void window.shell.copy(a.value).then(ok => {
      if (!ok) return
      setCopiedId(a.id)
      setTimeout(() => setCopiedId(cur => (cur === a.id ? null : cur)), 1500)
    })
  }

  const openSession = (sessionId: string) => useSessions.getState().select(sessionId)

  const openItem = (a: ArtifactRecord) => {
    if (a.value.startsWith('data:image/')) { copyValue(a); return }
    if (a.kind === 'link') openWeb(a.value)
    else openFile(cleanPath(a.value))
  }

  const filters: Array<{ id: ArtifactFilter; label: string; count: number }> = [
    { id: 'all', label: 'All', count: counts.all },
    { id: 'image', label: 'Images', count: counts.image },
    { id: 'file', label: 'Files', count: counts.file },
    { id: 'link', label: 'Links', count: counts.link }
  ]

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg" data-artifacts-tab>
      <div className="flex h-9 shrink-0 items-center gap-2 bg-sb pr-3 shadow-[inset_0_-1px_0_var(--ln-soft)]">
        <div className="flex h-full shrink-0 items-center" role="tablist" aria-label="Artifact types">
          {filters.map(f => (
            <button key={f.id} type="button" role="tab" aria-selected={filter === f.id} className="tab gap-1.5" onClick={() => setFilter(f.id)}>
              <span>{f.label}</span>
              {artifacts ? <span className="num text-xs text-tx3">{f.count}</span> : null}
            </button>
          ))}
        </div>
        <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-2">
          <label className="input flex !h-7 min-w-[100px] max-w-[260px] flex-1 items-center gap-1.5 !px-2 !py-0">
            <Search size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
            <input className="w-full min-w-0 bg-transparent text-xs text-tx outline-none placeholder:text-tx3"
              placeholder="Filter files, links, sessions..." value={query} onChange={e => setQuery(e.target.value)} aria-label="Filter artifacts" />
          </label>
          <button type="button" className="btn btn-quiet !h-7 shrink-0" disabled={loading} onClick={() => void refresh()} title={loading ? 'Looking through the recent conversations now' : 'Look through the recent conversations again for files, images and links'}>
            <RotateCw size={13} strokeWidth={1.5} className={loading ? 'animate-spin' : ''} />
            <span>{loading ? 'Indexing' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-[1200px] space-y-6">
          <header className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <Layers size={18} strokeWidth={1.5} className="shrink-0 text-ac" />
              <h2 className="text-[18px] font-medium leading-6 text-tx">Artifacts</h2>
              {meta.scanned > 0 ? <span className="num text-xs text-tx3">Indexed {meta.scanned} recent sessions{meta.skipped ? ` (${meta.skipped} skipped)` : ''}</span> : null}
            </div>
            <p className="text-xs text-tx3">Files and images open directly in a Canvas tab; links open in the Canvas browser.</p>
          </header>

          {error ? (
            <div className="set-card p-4" role="alert">
              <p className="text-sm text-rk">Could not load artifacts: {error}</p>
              <button type="button" className="btn mt-2" onClick={() => void refresh()}>Try again</button>
            </div>
          ) : !artifacts ? (
            <p className="py-12 text-center text-sm text-tx3">
              {gateway === 'ready' ? 'Indexing files, images and links from recent Hermes sessions...' : 'Waiting for the Hermes gateway...'}
            </p>
          ) : visible.length === 0 ? (
            <div className="set-card py-12 text-center">
              <p className="text-sm font-medium text-tx">No artifacts found</p>
              <p className="mt-1 text-xs text-tx3">{query ? 'Try a different search term or clear the filter.' : 'Files, images and links produced in your sessions appear here.'}</p>
            </div>
          ) : (
            <>
              {images.length > 0 ? (
                <section className="space-y-2" aria-label="Images">
                  <div className="flex items-center justify-between">
                    <span className="label">Images</span>
                    <Pager total={images.length} page={imagePage} pageSize={IMAGE_PAGE_SIZE} label="images" onChange={setImagePage} />
                  </div>
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3">
                    {pagedImages.map(a => <ImageCard key={a.id} artifact={a} onOpenFile={p => openFile(p)} onOpenSession={openSession} onContextMenu={openLinkMenu} />)}
                  </div>
                </section>
              ) : null}

              {rows.length > 0 ? (
                <section className="space-y-2" aria-label="Files and links">
                  <div className="flex items-center justify-between">
                    <span className="label">{filter === 'link' ? 'Links' : filter === 'file' ? 'Files' : 'Files & links'}</span>
                    <Pager total={rows.length} page={filePage} pageSize={TABLE_PAGE_SIZE} label={filter === 'link' ? 'links' : 'items'} onChange={setFilePage} />
                  </div>
                  <div className="set-card overflow-x-auto">
                    <table className="w-full table-fixed text-left text-sm">
                      <thead className="bg-bg3 text-xs text-tx3 shadow-[inset_0_-1px_0_var(--ln-soft)]">
                        <tr>
                          <th className="w-[34%] px-3.5 py-2 font-medium">Artifact</th>
                          <th className="w-[38%] px-3.5 py-2 font-medium">Location</th>
                          <th className="w-[20%] px-3.5 py-2 font-medium">Session</th>
                          <th className="w-[8%] px-3 py-2 text-right font-medium">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pagedRows.map(a => {
                          const isLink = a.kind === 'link'
                          const menuTarget: LinkMenuTarget | null = isLink
                            ? (/^https?:\/\//i.test(a.value) ? { kind: 'url', url: a.value } : null)
                            : isArtifactFilePath(a.value) ? { kind: 'file', path: cleanPath(a.value) } : null
                          return (
                            <tr key={a.id} className="group shadow-[inset_0_1px_0_var(--ln-soft)] hover:bg-plate"
                              onContextMenu={e => { if (!menuTarget) return; e.preventDefault(); openLinkMenu(menuTarget, e) }}>
                              <td className="px-3.5 py-2">
                                <button type="button" className="flex w-full min-w-0 items-center gap-2 text-left text-tx hover:text-ac"
                                  onClick={() => openItem(a)} title={isLink ? 'Open this link in a browser tab in the canvas' : 'Open this file in a canvas tab'}>
                                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm bg-bg3 text-tx3">
                                    {isLink ? <Link2 size={13} strokeWidth={1.5} /> : isArtifactFilePath(a.value) ? <FileIcon path={a.value} /> : <FileText size={13} strokeWidth={1.5} />}
                                  </span>
                                  <span className="min-w-0 flex-1 truncate">{a.label}</span>
                                </button>
                              </td>
                              <td className="px-3.5 py-2">
                                <div className={`truncate text-xs text-tx3 ${isLink ? '' : 'num'}`} title={a.value}>{a.value}</div>
                              </td>
                              <td className="px-3.5 py-2">
                                <button type="button" className="flex w-full min-w-0 flex-col text-left hover:text-tx"
                                  onClick={() => openSession(a.sessionId)} title={`Open the conversation it came from: ${a.sessionTitle}`}>
                                  <span className="truncate text-xs text-tx2">{a.sessionTitle}</span>
                                  <span className="num text-xs text-tx3">{fmtTime(a.timestamp)}</span>
                                </button>
                              </td>
                              <td className="px-3 py-2">
                                <div className="flex items-center justify-end gap-0.5">
                                  <button type="button" className="icon-btn !h-6 !w-6" onClick={() => copyValue(a)} title={isLink ? "Copy this link's address" : "Copy this file's path"} aria-label="Copy location">
                                    {copiedId === a.id ? <Check size={13} strokeWidth={1.6} className="text-ps" /> : <Copy size={13} strokeWidth={1.5} />}
                                  </button>
                                  {isLink ? (
                                    <button type="button" className="icon-btn !h-6 !w-6" onClick={() => void window.shell.openUrl(a.value)} title="Open this link in your default browser" aria-label="Open externally">
                                      <ExternalLink size={13} strokeWidth={1.5} />
                                    </button>
                                  ) : (
                                    <button type="button" className="icon-btn !h-6 !w-6" onClick={() => void window.files.reveal(cleanPath(a.value)).catch(() => {})} title="Show this file in Explorer" aria-label="Reveal in Explorer">
                                      <FolderOpen size={13} strokeWidth={1.5} />
                                    </button>
                                  )}
                                  {isLink ? (
                                    <button type="button" className="icon-btn !h-6 !w-6" onClick={() => openWeb(a.value)} title="Open this link in a browser tab in the canvas" aria-label="Open in Canvas browser">
                                      <Globe size={13} strokeWidth={1.5} />
                                    </button>
                                  ) : null}
                                </div>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              ) : null}
            </>
          )}
        </div>
      </div>
      {linkMenu ? <LinkContextMenu target={linkMenu.target} x={linkMenu.x} y={linkMenu.y} onClose={() => setLinkMenu(null)} /> : null}
    </div>
  )
}
