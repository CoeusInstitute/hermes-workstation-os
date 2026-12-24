import { ArrowLeft, BookMarked, BookOpen, ExternalLink, FileText, Folder, Globe, Link2, RotateCw, Search, Tag, X } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useConnection, useGatewayEpoch } from '../shell/ConnectionBanner'
import { ipcMessage } from '../ui/ipcMessage'
import { safeMarkdownUrl } from '../ui/LinkContextMenu'
import { TerminalLoader } from '../ui/TerminalLoader'
import { openFile } from '../viewport/useTabs'
import type { VaultGraphPayload } from './VaultGraph3D'
import { useHost } from '../ui/host'
import { copyText, fileItems, useRowMenu } from '../ui/rowMenu'
import { referenceFor } from '../viewport/projectLogic'

const VaultGraph3D = lazy(() => import('./VaultGraph3D'))

const OBSIDIAN_MD_COMPONENTS = {
  a: ({ node: _node, href, children, ...props }: any) => {
    const safe = safeMarkdownUrl(href)
    if (!safe) return <span className="text-tx2">{children}</span>
    return <a {...props} href={safe} target="_blank" rel="noreferrer">{children}</a>
  },
  img: ({ node: _node, src, alt }: any) => {
    const safe = safeMarkdownUrl(src)
    if (!safe) return <span className="text-xs text-tx3">{alt || 'image'}</span>
    return <a href={safe} target="_blank" rel="noreferrer" className="text-xs text-ac underline">{alt || safe}</a>
  }
}

interface VaultInfo { name: string; path: string; note_count: number }
interface NoteRow { id: string; name: string; path: string; folder?: string; size?: number; modified?: string; tags?: string[]; link_count?: number; backlink_count?: number; word_count?: number }
interface NoteDetail { id?: string; name?: string; path?: string; content?: string; links?: string[]; backlinks?: string[]; tags?: string[] }

/** Grace period before unmounting the 3D vault WebGL context after switching away from Obsidian (matches GraphTab). */
export const VAULT_GRAPH_IDLE_RELEASE_MS = 30_000

/** Native Workstation Canvas tab for the `obsidian-memory` Hermes dashboard plugin.
 *  Opens each vault on its interactive 3D graph (Workstation Globe design language); clicking any note opens its
 *  rendered reader with a Back to 3D Graph return action and direct Edit in Canvas handoff. */
export function ObsidianTab({ active = true }: { active?: boolean } = {}) {
  const gateway = useConnection().state
  const gatewayEpoch = useGatewayEpoch()
  const [vaults, setVaults] = useState<VaultInfo[]>([])
  const [vault, setVault] = useState<string>('')
  const [notes, setNotes] = useState<NoteRow[]>([])
  const [folders, setFolders] = useState<Array<{ name: string; count: number }>>([])
  const [graph, setGraph] = useState<VaultGraphPayload>({ nodes: [], edges: [] })
  const [folder, setFolder] = useState<string>('')
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<NoteDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadingNote, setLoadingNote] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [graphMounted, setGraphMounted] = useState(active)

  // Release the Three.js WebGL2 context 30 s after leaving Obsidian so VRAM and renderer buffers return to the OS.
  useEffect(() => {
    if (active) { setGraphMounted(true); return }
    const timer = setTimeout(() => setGraphMounted(false), VAULT_GRAPH_IDLE_RELEASE_MS)
    return () => clearTimeout(timer)
  }, [active])

  const loadVaults = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const list = await window.plugins.rest<VaultInfo[]>('obsidian-memory', '/vaults')
      const rows = Array.isArray(list) ? list : []
      setVaults(rows)
      setVault(cur => (cur && rows.some(v => v.name === cur) ? cur : (rows[0]?.name ?? '')))
    } catch (err) {
      setError(ipcMessage(err))
    } finally {
      setLoading(false)
    }
  }, [])

  const wantedVault = useRef('')
  const loadVaultData = useCallback(async (vaultName: string) => {
    if (!vaultName) return
    wantedVault.current = vaultName
    setLoading(true); setError(null)
    try {
      const qs = `?vault=${encodeURIComponent(vaultName)}`
      const [n, f, g] = await Promise.all([
        window.plugins.rest<NoteRow[]>('obsidian-memory', `/notes${qs}`),
        window.plugins.rest<Array<{ name: string; count: number }>>('obsidian-memory', `/folders${qs}`).catch(() => []),
        window.plugins.rest<VaultGraphPayload>('obsidian-memory', `/graph${qs}`).catch(() => null)
      ])
      if (wantedVault.current !== vaultName) return // a slower answer for a vault chosen earlier must not land under this one
      const noteRows = Array.isArray(n) ? n : []
      setNotes(noteRows)
      setFolders(Array.isArray(f) ? f : [])
      setGraph(g && Array.isArray(g.nodes) ? { nodes: g.nodes, edges: Array.isArray(g.edges) ? g.edges : [] } : {
        nodes: noteRows.map(r => ({ id: r.id, label: r.name, folder: r.folder, size: Math.max(10, Math.min(40, Math.round((r.word_count ?? 100) / 10))) })),
        edges: []
      })
    } catch (err) {
      if (wantedVault.current === vaultName) setError(ipcMessage(err))
    } finally {
      if (wantedVault.current === vaultName) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (gateway === 'ready') void loadVaults()
  }, [gateway, gatewayEpoch, loadVaults])

  useEffect(() => {
    if (gateway === 'ready' && vault) { setFolder(''); setSelectedId(null); setDetail(null); void loadVaultData(vault) }
  }, [gateway, gatewayEpoch, vault, loadVaultData])

  const backToGraph = useCallback(() => {
    wanted.current = ''
    setSelectedId(null)
    setDetail(null)
    setLoadingNote(false)
  }, [])

  const host = useHost()
  // Press Escape while reading a note (only while this tab is active) to jump straight back to the 3D vault graph.
  useEffect(() => {
    if (!active || !selectedId) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if ((e.target as HTMLElement | null)?.closest('input, textarea, [aria-modal="true"]')) return
      e.preventDefault()
      backToGraph()
    }
    host.addEventListener('keydown', onKey)
    return () => host.removeEventListener('keydown', onKey)
  }, [active, selectedId, backToGraph, host])

  const wanted = useRef('')
  const openNote = useCallback(async (id: string) => {
    if (!vault) return
    wanted.current = id
    setSelectedId(id); setLoadingNote(true); setError(null)
    try {
      const res = await window.plugins.rest<NoteDetail>('obsidian-memory', `/notes/${encodeURIComponent(id)}?vault=${encodeURIComponent(vault)}`)
      if (wanted.current === id) setDetail(res) // a slower answer for a note opened earlier must not land under this title
    } catch (err) {
      if (wanted.current !== id) return
      setDetail(null) // never leave the previous note under the newly selected title
      setError(ipcMessage(err))
    } finally {
      if (wanted.current === id) setLoadingNote(false)
    }
  }, [vault])

  const refresh = async () => {
    if (!vault) return void loadVaults()
    setLoading(true)
    try {
      await window.plugins.rest('obsidian-memory', `/refresh?vault=${encodeURIComponent(vault)}`, { method: 'POST' })
      await loadVaults()
      await loadVaultData(vault)
      if (selectedId) await openNote(selectedId)
    } catch (err) { setError(ipcMessage(err)) } finally { setLoading(false) }
  }

  const activeVault = vaults.find(v => v.name === vault)
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return notes.filter(n => {
      if (folder && (n.folder || '') !== folder) return false
      if (!q) return true
      return `${n.name} ${n.path} ${n.folder ?? ''} ${(n.tags ?? []).join(' ')}`.toLowerCase().includes(q)
    })
  }, [notes, folder, query])

  const matchedIds = useMemo(() => {
    if (!folder && !query.trim()) return null
    return new Set(filtered.map(n => n.id))
  }, [filtered, folder, query])

  const absNotePath = (relPath: string) => (activeVault ? `${activeVault.path.replace(/[\\/]+$/, '')}\\${relPath.replace(/\//g, '\\')}` : relPath)

  const actions = useRowMenu()
  return (
    <div className="flex h-full min-h-0 flex-col bg-bg" data-plugin-tab="obsidian">
      {actions.menu}
      <div className="flex shrink-0 flex-wrap items-center gap-3 bg-bg px-6 pb-3 pt-4 shadow-[inset_0_-1px_0_var(--ln-soft)]">
        <BookMarked size={18} strokeWidth={1.5} className="shrink-0 text-ac" />
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-medium tracking-[-0.01em] text-tx">Obsidian Vaults</h2>
          <p className="text-xs text-tx3">Explore each vault as an interactive 3D graph, click any note to read it, or open it directly in the Canvas editor.</p>
        </div>
        {selectedId ? (
          <button
            type="button"
            className="btn btn-secondary !h-8 shrink-0 text-xs"
            data-obsidian-back-to-graph
            title="Return to the 3D graph for this vault (Esc)"
            onClick={backToGraph}
          >
            <Globe size={13} strokeWidth={1.5} />3D Graph
          </button>
        ) : null}
        {vaults.length > 0 ? (
          <select className="input !h-8 w-[220px] !py-1 text-xs" value={vault} onChange={e => setVault(e.target.value)} aria-label="Select Obsidian vault">
            {vaults.map(v => <option key={v.name} value={v.name}>{v.name} ({v.note_count})</option>)}
          </select>
        ) : null}
        <label className="input flex !h-8 w-[220px] items-center gap-1.5 !px-2.5 !py-0">
          <Search size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
          <input className="w-full bg-transparent text-xs text-tx outline-none placeholder:text-tx3"
            placeholder="Filter notes, paths, tags..." value={query} onChange={e => setQuery(e.target.value)} aria-label="Search Obsidian notes" />
          {query ? <button type="button" className="icon-btn !h-4 !w-4" aria-label="Clear search" title="Clear the note filter" onClick={() => setQuery('')}><X size={10} /></button> : null}
        </label>
        <button type="button" className="icon-btn !h-8 !w-8" aria-label="Refresh Obsidian vault" title={loading ? 'Hermes is still answering' : 'Ask Hermes to read this vault again and update its graph and note list'} disabled={loading} onClick={() => void refresh()}>
          <RotateCw size={14} strokeWidth={1.5} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      {error ? <div className="mx-6 mt-3 rounded-md bg-sf2 px-3 py-2 text-xs text-rk" role="alert">{error}</div> : null}

      <div className="flex min-h-0 flex-1">
        {/* Left pane: folder pills + note list */}
        <aside className="flex w-[300px] shrink-0 flex-col border-r border-ln bg-bg2/40">
          {folders.length > 0 ? (
            <div className="flex shrink-0 flex-wrap gap-1 border-b border-ln/60 p-2">
              <button type="button" title="Show the notes of every folder" onClick={() => setFolder('')}
                className={`rounded-sm px-2 py-0.5 text-xs ${!folder ? 'bg-sf3 font-medium text-tx' : 'text-tx3 hover:bg-sf2 hover:text-tx2'}`}>
                All ({notes.length})
              </button>
              {folders.slice(0, 12).map(f => (
                <button key={f.name} type="button" title={folder === f.name ? 'Show the notes of every folder again' : `Show only the notes in ${f.name}`} onClick={() => setFolder(cur => (cur === f.name ? '' : f.name))}
                  className={`flex items-center gap-1 rounded-sm px-2 py-0.5 text-xs ${folder === f.name ? 'bg-sf3 font-medium text-tx' : 'text-tx3 hover:bg-sf2 hover:text-tx2'}`}>
                  <Folder size={10} className="shrink-0" /><span className="max-w-[120px] truncate">{f.name}</span><span className="num text-tx3">{f.count}</span>
                </button>
              ))}
            </div>
          ) : null}
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {loading && notes.length === 0 ? (
              <p className="px-3 py-6 text-center text-xs text-tx3">Loading vault notes...</p>
            ) : filtered.length === 0 ? (
              <p className="px-3 py-6 text-center text-xs text-tx3">No notes match.</p>
            ) : filtered.slice(0, 300).map(n => (
              <button key={n.id} type="button" onContextMenu={e => { const path = absNotePath(n.id); actions.open(e, n.name, referenceFor(path, false), [{ icon: BookOpen, label: 'Read', on: () => openNote(n.id) }, ...fileItems(path), { icon: Link2, label: 'Copy as a link', hint: '[[ ]]', on: () => copyText(`[[${n.name}]]`) }, { icon: ExternalLink, label: 'Open in Obsidian', on: () => window.shell.openUrl(`obsidian://open?path=${encodeURIComponent(path)}`) }]) }} title={`Read the note ${n.name}${n.folder ? ` in ${n.folder}` : ''} on the right`} onClick={() => void openNote(n.id)}
                className={`mb-0.5 flex w-full flex-col rounded-md px-2.5 py-2 text-left transition-colors ${selectedId === n.id ? 'bg-sf3 text-tx' : 'text-tx2 hover:bg-sf2'}`}>
                <div className="flex items-center gap-1.5">
                  <FileText size={12} strokeWidth={1.5} className={selectedId === n.id ? 'shrink-0 text-ac' : 'shrink-0 text-tx3'} />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{n.name}</span>
                  {n.word_count ? <span className="num shrink-0 text-xs text-tx3">{n.word_count}w</span> : null}
                </div>
                {n.folder ? <span className="num mt-0.5 truncate pl-4 text-xs text-tx3">{n.folder}</span> : null}
              </button>
            ))}
          </div>
        </aside>

        {/* Right pane: 3D Vault Graph by default; switches to rendered Markdown reader when a note is clicked */}
        <div className={`min-h-0 min-w-0 flex-1 ${selectedId ? 'overflow-y-auto px-7 py-5' : 'overflow-hidden'}`}>
          {!selectedId ? (
            loading && graph.nodes.length === 0 ? (
              <div className="flex h-full items-center justify-center p-6">
                <div className="w-[360px]"><TerminalLoader label="Mapping 3D vault graph" /></div>
              </div>
            ) : graphMounted ? (
              <Suspense fallback={<div className="flex h-full items-center justify-center p-6"><div className="w-[360px]"><TerminalLoader label="Initializing 3D graph" /></div></div>}>
                <VaultGraph3D
                  key={vault}
                  vaultName={vault || 'Vault'}
                  nodes={graph.nodes}
                  edges={graph.edges}
                  matchedIds={matchedIds}
                  onOpenNote={id => void openNote(id)}
                />
              </Suspense>
            ) : null
          ) : loadingNote ? (
            <div className="mx-auto max-w-[360px] py-10">
              <TerminalLoader label="Reading note" />
            </div>
          ) : detail ? (
            <article className="mx-auto max-w-[820px] space-y-4">
              <div className="flex flex-wrap items-start gap-3 border-b border-ln/70 pb-3">
                <button
                  type="button"
                  className="btn btn-secondary !h-7 shrink-0 text-xs"
                  title="Return to this vault's 3D graph (Esc)"
                  onClick={backToGraph}
                >
                  <ArrowLeft size={12} strokeWidth={1.5} />Back to graph
                </button>
                <div className="min-w-0 flex-1">
                  <h3 className="text-lg font-medium text-tx">{detail.name || selectedId}</h3>
                  <p className="num mt-0.5 truncate text-xs text-tx3">{detail.path || selectedId}</p>
                </div>
                <button type="button" className="btn btn-primary !h-7 text-xs" onClick={() => openFile(absNotePath(detail.path || selectedId))}>
                  <ExternalLink size={12} strokeWidth={1.5} />Edit in Canvas
                </button>
              </div>
              {detail.tags?.length ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Tag size={11} className="text-tx3" />
                  {detail.tags.slice(0, 12).map(t => <span key={t} className="set-chip bg-sf3 text-tx2">#{t}</span>)}
                </div>
              ) : null}
              <div className="prose-hw">
                <Markdown remarkPlugins={[remarkGfm]} urlTransform={safeMarkdownUrl} components={OBSIDIAN_MD_COMPONENTS}>{detail.content || ''}</Markdown>
              </div>
              {(detail.backlinks?.length || detail.links?.length) ? (
                <div className="set-card p-3 space-y-2 text-xs">
                  {detail.links?.length ? (
                    <div>
                      <span className="label">Links ({detail.links.length})</span>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {detail.links.slice(0, 20).map(l => {
                          const target = notes.find(n => n.name.toLowerCase() === l.toLowerCase() || n.id.toLowerCase() === l.toLowerCase())
                          return (
                            <button key={l} type="button" disabled={!target} title={target ? `Read the note ${l}` : `This vault has no note called ${l}`} className="set-chip bg-sf3 text-tx2 enabled:hover:text-ac disabled:opacity-50"
                              onClick={() => target && void openNote(target.id)}>[[{l}]]</button>
                          )
                        })}
                      </div>
                    </div>
                  ) : null}
                  {detail.backlinks?.length ? (
                    <div>
                      <span className="label">Backlinks ({detail.backlinks.length})</span>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {detail.backlinks.slice(0, 20).map(b => {
                          const target = notes.find(n => n.name.toLowerCase() === b.toLowerCase() || n.id.toLowerCase() === b.toLowerCase())
                          return (
                            <button key={b} type="button" disabled={!target} title={target ? `Read the note ${b}` : `This vault has no note called ${b}`} className="set-chip bg-sf2 text-tx2 enabled:hover:text-ac disabled:opacity-50"
                              onClick={() => target && void openNote(target.id)}>{b}</button>
                          )
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </article>
          ) : null}
        </div>
      </div>
    </div>
  )
}
