import { Brain, Check, Copy, Database, ExternalLink, FileText, MessageSquare, RotateCw, Search } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSessions } from '../sessions/useSessions'
import { useConnection, useGatewayEpoch } from '../shell/ConnectionBanner'
import { ipcMessage } from '../ui/ipcMessage'
import { openFile } from '../viewport/useTabs'
import { askQuote } from '../../shared/askText'
import { openBeside } from '../chat/panes'
import { askSession } from '../sessions/rowActions'
import { copyText, fileItems, useRowMenu } from '../ui/rowMenu'
import { referenceFor } from '../viewport/projectLogic'

type MemSection = 'builtin' | 'providers' | 'sessions'

interface BuiltinStore {
  id: string; label: string; filename: string; path: string; exists: boolean
  entries?: string[]; entry_count?: number; char_count?: number; char_limit?: number; usage_percent?: number; error?: string | null
}
interface PeerBlock {
  peer_id?: string; card?: string[]; representation?: string | null
  conclusions?: Array<{ id?: string; content?: string; text?: string; created_at?: string } | string>
  total_conclusions?: number; total_card_facts?: number
}
interface Snapshot {
  version?: string; generated_at?: number
  builtin?: { hermes_home?: string; stores?: BuiltinStore[] }
  honcho?: {
    label?: string; provider_configured?: boolean; enabled?: boolean; workspace?: string
    user_peer?: string; ai_peer?: string; recall_mode?: string; session_strategy?: string
    user?: PeerBlock; ai?: PeerBlock; search_results?: Array<{ content?: string; text?: string; peer_id?: string }>; error?: string | null
  }
  holographic?: { label?: string; provider_configured?: boolean; exists?: boolean; fact_count?: number; total_facts?: number; entities_count?: number; facts?: Array<{ id?: string; text?: string; category?: string; trust?: number }> }
  mem0?: { label?: string; provider_configured?: boolean; memories?: Array<{ memory?: string; text?: string }> }
  mnemosyne?: { label?: string; provider_configured?: boolean; db_exists?: boolean }
  byterover?: { label?: string; provider_configured?: boolean; brv_available?: boolean }
  hindsight?: { label?: string; provider_configured?: boolean; api_url?: string }
}
interface SessionHit { session_id?: string; id?: string; title?: string; source?: string; timestamp?: number; snippets?: string[]; preview?: string; matches?: Array<{ role?: string; text?: string; content?: string }> }

export function MemoryTab() {
  const [section, setSection] = useState<MemSection>('builtin')
  const [search, setSearch] = useState('')
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const gateway = useConnection().state

  const [sessionQuery, setSessionQuery] = useState('')
  const [sessionSort, setSessionSort] = useState<'newest' | 'oldest'>('newest')
  const [sessionHits, setSessionHits] = useState<SessionHit[] | null>(null)
  const [sessionLoading, setSessionLoading] = useState(false)
  const [sessionError, setSessionError] = useState<string | null>(null)

  const [honchoQuery, setHonchoQuery] = useState('')
  const [honchoHits, setHonchoHits] = useState<Array<{ content?: string; text?: string; peer_id?: string }> | null>(null)
  const [honchoSearching, setHonchoSearching] = useState(false)
  const [honchoError, setHonchoError] = useState<string | null>(null)
  const [copiedEntry, setCopiedEntry] = useState<string | null>(null)

  const loadSeqRef = useRef(0)
  const sessionSeqRef = useRef(0)
  const honchoSeqRef = useRef(0)
  const gatewayEpoch = useGatewayEpoch()

  const load = useCallback(async (q = '') => {
    const seq = ++loadSeqRef.current
    setLoading(true); setError(null)
    try {
      const qs = new URLSearchParams({ limit: '250', ...(q.trim() ? { search: q.trim() } : {}) })
      const res = await window.plugins.rest<Snapshot>('hermes-memory-ui', `/snapshot?${qs.toString()}`, { timeoutMs: 25_000 })
      if (seq === loadSeqRef.current) setSnapshot(res)
    } catch (err) {
      if (seq === loadSeqRef.current) setError(ipcMessage(err))
    } finally {
      if (seq === loadSeqRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (gateway === 'ready') void load('')
  }, [gateway, gatewayEpoch, load])

  const runSessionSearch = async () => {
    const q = sessionQuery.trim()
    if (!q) return
    const seq = ++sessionSeqRef.current
    setSessionLoading(true); setSessionError(null)
    try {
      // hermes-memory-ui takes `query` (not `q`) and refuses a limit over 10 with a 422.
      const qs = new URLSearchParams({ query: q, limit: '10', sort: sessionSort })
      const res = await window.plugins.rest<{ results?: SessionHit[]; sessions?: SessionHit[]; hits?: SessionHit[]; error?: string | null }>('hermes-memory-ui', `/session-search?${qs.toString()}`)
      if (seq !== sessionSeqRef.current) return
      // The plugin reports its own failures inside a 200 answer: show them, not an empty result.
      if (res.error) setSessionError(String(res.error))
      setSessionHits(res.results ?? res.sessions ?? res.hits ?? [])
    } catch (err) {
      if (seq === sessionSeqRef.current) setSessionError(ipcMessage(err))
    } finally {
      if (seq === sessionSeqRef.current) setSessionLoading(false)
    }
  }

  const runHonchoSearch = async () => {
    const q = honchoQuery.trim()
    if (!q) return
    const seq = ++honchoSeqRef.current
    setHonchoSearching(true)
    try {
      const res = await window.plugins.rest<{ search_results?: Array<{ content?: string; text?: string; peer_id?: string }>; error?: string | null }>('hermes-memory-ui', `/honcho?search=${encodeURIComponent(q)}&limit=25`)
      if (seq !== honchoSeqRef.current) return
      setHonchoError(res.error ? String(res.error) : null)
      setHonchoHits(res.search_results ?? [])
    } catch (err) {
      // Its own line: the page's error slot reads "Could not load memory snapshot".
      if (seq === honchoSeqRef.current) setHonchoError(ipcMessage(err))
    } finally {
      if (seq === honchoSeqRef.current) setHonchoSearching(false)
    }
  }

  const stores = snapshot?.builtin?.stores ?? []
  const totalBuiltin = stores.reduce((sum, s) => sum + (s.entry_count ?? s.entries?.length ?? 0), 0)
  const configuredProviders = [
    snapshot?.honcho?.provider_configured ? 'Honcho' : null,
    snapshot?.holographic?.provider_configured ? 'Holographic' : null,
    snapshot?.mem0?.provider_configured ? 'Mem0' : null,
    snapshot?.mnemosyne?.provider_configured ? 'Mnemosyne' : null,
    snapshot?.byterover?.provider_configured ? 'ByteRover' : null,
    snapshot?.hindsight?.provider_configured ? 'Hindsight' : null
  ].filter(Boolean) as string[]

  const tabs: Array<{ id: MemSection; label: string; badge?: string }> = [
    { id: 'builtin', label: 'Built-in Memory', badge: snapshot ? String(totalBuiltin) : undefined },
    { id: 'providers', label: 'Memory Providers', badge: snapshot ? String(configuredProviders.length) : undefined },
    { id: 'sessions', label: 'Session Search' }
  ]

  const actions = useRowMenu()
  return (
    <div className="flex h-full min-h-0 flex-col bg-bg" data-plugin-tab="memory">
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-2 bg-sb pr-3 shadow-[inset_0_-1px_0_var(--ln-soft)]">
        <div className="flex h-9 items-center" role="tablist" aria-label="Memory sections">
          {tabs.map(t => (
            <button key={t.id} type="button" role="tab" aria-selected={section === t.id} className="tab gap-1.5" onClick={() => setSection(t.id)}>
              <span>{t.label}</span>
              {t.badge ? <span className="num text-xs text-tx3">{t.badge}</span> : null}
            </button>
          ))}
        </div>
        <div className="ml-auto flex h-9 min-w-[190px] flex-1 basis-0 items-center justify-end gap-2">
          {section !== 'sessions' ? (
            <label className="input flex !h-7 w-[240px] min-w-0 shrink items-center gap-1.5 !px-2 !py-0">
              <Search size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
              <input className="w-full bg-transparent text-xs text-tx outline-none placeholder:text-tx3"
                placeholder="Filter memory entries..." value={search}
                onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void load(search) }} aria-label="Filter memory" />
            </label>
          ) : null}
          <button type="button" className="btn btn-quiet !h-7" disabled={loading} title={loading ? 'Hermes is still answering' : 'Read the memory from Hermes again, using the filter text if there is any'} onClick={() => void load(search)}>
            <RotateCw size={13} strokeWidth={1.5} className={loading ? 'animate-spin' : ''} />
            <span>{loading ? 'Loading' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {actions.menu}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-[1120px] space-y-5">
          <header className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <Brain size={18} strokeWidth={1.5} className="mt-0.5 shrink-0 text-ac" />
              <div>
                <h2 className="text-[18px] font-medium leading-6 text-tx">Memory Inspector</h2>
                <p className="mt-0.5 text-xs text-tx2">Read-only view of Hermes's built-in memory files, configured external memory providers, and session history.</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-tx3">
              <span className="set-chip bg-sf3 text-tx2">Read-only</span>
              {configuredProviders.map(p => <span key={p} className="set-chip bg-ps/15 text-ps">{p}</span>)}
            </div>
          </header>

          {error ? (
            <div className="set-card p-4 space-y-2" role="alert">
              <p className="text-sm text-rk">Could not load memory snapshot: {error}</p>
              <button type="button" className="btn" onClick={() => void load(search)}>Retry</button>
            </div>
          ) : gateway !== 'ready' || (!snapshot && loading) ? (
            <p className="py-10 text-center text-sm text-tx3">{gateway === 'ready' ? 'Reading memory state from Hermes...' : 'Waiting for the Hermes gateway...'}</p>
          ) : null}

          {snapshot && section === 'builtin' ? (
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {stores.map(store => {
                  const pct = Math.min(100, Math.round(store.usage_percent ?? (store.char_limit ? ((store.char_count ?? 0) / store.char_limit) * 100 : 0)))
                  const tone = pct >= 95 ? 'bg-rk' : pct >= 80 ? 'bg-ng' : 'bg-ac'
                  return (
                    <div key={store.id} className="set-card p-4 space-y-2" onContextMenu={e => actions.open(e, store.label, referenceFor(store.path, false), fileItems(store.path))}>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <FileText size={14} strokeWidth={1.5} className="text-ac" />
                          <span className="text-sm font-medium text-tx">{store.label}</span>
                          <span className="num text-xs text-tx3">{store.filename}</span>
                        </div>
                        <button type="button" className="btn btn-quiet !h-6 !px-1.5 text-xs" onClick={() => openFile(store.path)} title={store.path}>
                          <ExternalLink size={12} strokeWidth={1.5} />Open file
                        </button>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-sm bg-sunk">
                        <div className={`h-full ${tone}`} style={{ width: `${pct}%` }} />
                      </div>
                      <div className="num flex items-center justify-between text-xs text-tx3">
                        <span>{store.entry_count ?? store.entries?.length ?? 0} entries</span>
                        <span>{(store.char_count ?? 0).toLocaleString()} / {(store.char_limit ?? 0).toLocaleString()} chars ({pct}%)</span>
                      </div>
                    </div>
                  )
                })}
              </div>

              {stores.map(store => {
                const q = search.trim().toLowerCase()
                const entries = (store.entries ?? []).filter(e => !q || e.toLowerCase().includes(q))
                return (
                  <section key={store.id} className="set-card" aria-label={store.label}>
                    <div className="set-card-head items-center">
                      <div className="min-w-0 flex-1">
                        <h3 className="text-base font-medium text-tx">{store.label} <span className="num text-xs font-normal text-tx3">({store.filename})</span></h3>
                        <p className="num mt-0.5 truncate text-xs text-tx3">{store.path}</p>
                      </div>
                      <span className="num text-xs text-tx3">{entries.length} shown</span>
                    </div>
                    {entries.length === 0 ? (
                      <p className="px-4 py-4 text-sm text-tx3">No entries match.</p>
                    ) : entries.map((entry, idx) => {
                      const entryKey = `${store.id}:${idx}`
                      return (
                        <div key={idx} className="group/mem set-row relative pr-10 whitespace-pre-wrap text-sm leading-6 text-tx2" onContextMenu={e => actions.open(e, 'Memory entry', () => askQuote(entry, store.filename), [{ icon: Copy, label: 'Copy entry', on: () => copyText(entry) }, { icon: FileText, label: 'Open its file', on: () => openFile(store.path) }])}>
                          {entry}
                          <button type="button" className="icon-btn absolute right-2 top-2 !h-6 !w-6 opacity-0 transition-opacity focus-visible:opacity-100 group-hover/mem:opacity-100"
                            aria-label="Copy memory entry" title="Copy this memory entry to the clipboard"
                            onClick={() => void window.shell.copy(entry).then(ok => { if (ok) { setCopiedEntry(entryKey); setTimeout(() => setCopiedEntry(k => (k === entryKey ? null : k)), 1400) } })}>
                            {copiedEntry === entryKey ? <Check size={12} strokeWidth={1.6} className="text-ps" /> : <Copy size={12} strokeWidth={1.5} />}
                          </button>
                        </div>
                      )
                    })}
                  </section>
                )
              })}
            </div>
          ) : null}

          {snapshot && section === 'providers' ? (
            <div className="space-y-5">
              {snapshot.honcho?.provider_configured ? (
                <section className="set-card" aria-label="Honcho memory">
                  <div className="set-card-head">
                    <Database size={15} strokeWidth={1.5} className="mt-0.5 shrink-0 text-ac" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-medium text-tx">Honcho</h3>
                        <span className="set-chip bg-ps/15 text-ps">{snapshot.honcho.enabled ? 'Enabled' : 'Configured'}</span>
                        {snapshot.honcho.workspace ? <span className="set-chip num bg-sf3 text-tx2">workspace: {snapshot.honcho.workspace}</span> : null}
                        {snapshot.honcho.recall_mode ? <span className="set-chip num bg-sf3 text-tx3">{snapshot.honcho.recall_mode}</span> : null}
                      </div>
                      <p className="num mt-0.5 text-xs text-tx3">
                        User peer: {snapshot.honcho.user_peer || 'user'} · AI peer: {snapshot.honcho.ai_peer || 'ai'} · Strategy: {snapshot.honcho.session_strategy || 'default'}
                      </p>
                    </div>
                  </div>
                  <div className="set-row space-y-3">
                    <div className="flex items-center gap-2">
                      <input className="input !h-8 flex-1 text-sm" aria-label="Search Honcho observations and message history" placeholder="Search Honcho observations and message history..."
                        value={honchoQuery} onChange={e => setHonchoQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void runHonchoSearch() }} />
                      <button type="button" className="btn btn-primary !h-8" disabled={honchoSearching} title={honchoSearching ? 'Hermes is still searching' : "Search Honcho's observations and message history for this text (Enter)"} onClick={() => void runHonchoSearch()}>
                        {honchoSearching ? 'Searching...' : 'Search Honcho'}
                      </button>
                    </div>
                    {honchoError ? <p className="text-xs text-rk" role="alert">{honchoError}</p> : null}
                    {honchoHits ? (
                      <div className="space-y-1.5 rounded-md bg-bg3 p-3">
                        <div className="label">{honchoHits.length} search results</div>
                        {honchoHits.length === 0 ? <p className="text-xs text-tx3">No matches returned.</p> : honchoHits.map((h, i) => (
                          <div key={i} className="rounded-sm bg-sf p-2.5 text-xs leading-5 text-tx2 whitespace-pre-wrap">
                            {h.peer_id ? <span className="num mr-2 text-tx3">[{h.peer_id}]</span> : null}
                            {h.content || h.text || JSON.stringify(h)}
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  {([['User Peer Card & Conclusions', snapshot.honcho.user], ['AI Peer Card & Conclusions', snapshot.honcho.ai]] as const).map(([label, peer]) => peer ? (
                    <div key={label} className="set-row space-y-3">
                      <div className="flex items-center justify-between">
                        <h4 className="text-sm font-medium text-tx">{label} <span className="num text-xs font-normal text-tx3">({peer.peer_id})</span></h4>
                        <span className="num text-xs text-tx3">{peer.total_card_facts ?? peer.card?.length ?? 0} card facts · {peer.total_conclusions ?? peer.conclusions?.length ?? 0} conclusions</span>
                      </div>
                      {peer.card?.length ? (
                        <div className="space-y-1 rounded-md bg-bg3 p-3">
                          <div className="label mb-1">Peer Card</div>
                          {peer.card.map((fact, idx) => <p key={idx} className="text-xs leading-5 text-tx2">{fact}</p>)}
                        </div>
                      ) : null}
                      {peer.representation ? (
                        <details className="set-fold rounded-md bg-bg3">
                          <summary className="cursor-default px-3 py-2 text-xs font-medium text-tx2 hover:text-tx">Derived Representation</summary>
                          <pre className="whitespace-pre-wrap px-3 pb-3 text-xs leading-5 text-tx2">{peer.representation}</pre>
                        </details>
                      ) : null}
                      {peer.conclusions?.length ? (
                        <details className="set-fold rounded-md bg-bg3">
                          <summary className="cursor-default px-3 py-2 text-xs font-medium text-tx2 hover:text-tx">Recent Conclusions ({peer.conclusions.length})</summary>
                          <div className="space-y-1.5 px-3 pb-3">
                            {peer.conclusions.map((c, idx) => (
                              <p key={idx} className="text-xs leading-5 text-tx2">{typeof c === 'string' ? c : (c.content || c.text || JSON.stringify(c))}</p>
                            ))}
                          </div>
                        </details>
                      ) : null}
                    </div>
                  ) : null)}
                </section>
              ) : null}

              <section className="set-card" aria-label="Optional memory providers">
                <div className="set-card-head">
                  <h3 className="text-base font-medium text-tx">All Memory Providers</h3>
                  <span className="num ml-auto text-xs text-tx3">{configuredProviders.length} configured</span>
                </div>
                {([
                  ['Honcho', snapshot.honcho?.provider_configured, snapshot.honcho?.workspace ? `Workspace: ${snapshot.honcho.workspace}` : 'Not configured'],
                  ['Holographic', snapshot.holographic?.provider_configured, snapshot.holographic?.exists ? `${snapshot.holographic.total_facts ?? 0} facts · ${snapshot.holographic.entities_count ?? 0} entities` : 'No database yet'],
                  ['Mem0', snapshot.mem0?.provider_configured, snapshot.mem0?.memories?.length ? `${snapshot.mem0.memories.length} memories` : 'Not configured'],
                  ['Mnemosyne', snapshot.mnemosyne?.provider_configured, snapshot.mnemosyne?.db_exists ? 'Database present' : 'Not configured'],
                  ['Hindsight', snapshot.hindsight?.provider_configured, snapshot.hindsight?.api_url || 'Not configured'],
                  ['ByteRover', snapshot.byterover?.provider_configured, snapshot.byterover?.brv_available ? 'CLI available' : 'Not configured']
                ] as const).filter(([name, active]) => name !== 'ByteRover' || active).map(([name, active, detail]) => (
                  <div key={name} className="set-row flex items-center gap-4">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${active ? 'bg-ps' : 'bg-sf4'}`} />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-tx">{name}</div>
                      <div className="text-xs text-tx3">{detail}</div>
                    </div>
                    <span className={`set-chip ${active ? 'bg-ps/15 text-ps' : 'bg-sf3 text-tx3'}`}>{active ? 'Configured' : 'Inactive'}</span>
                  </div>
                ))}
              </section>
            </div>
          ) : null}

          {section === 'sessions' ? (
            <section className="set-card" aria-label="Session search">
              <div className="set-card-head">
                <div className="min-w-0 flex-1">
                  <h3 className="text-base font-medium text-tx">Session Search</h3>
                  <p className="mt-0.5 text-xs text-tx2">Full-text search across previous Hermes sessions without mutating memory state.</p>
                </div>
              </div>
              <div className="set-row space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <input className="input !h-8 flex-1 text-sm" aria-label="Search past Hermes conversations" placeholder="Search past Hermes conversations..."
                    value={sessionQuery} onChange={e => setSessionQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void runSessionSearch() }} />
                  <select className="input !h-8 w-[120px] !py-1 text-xs" value={sessionSort} onChange={e => setSessionSort(e.target.value as 'newest' | 'oldest')} aria-label="Sort order">
                    <option value="newest">Newest first</option>
                    <option value="oldest">Oldest first</option>
                  </select>
                  <button type="button" className="btn btn-primary !h-8" disabled={sessionLoading || !sessionQuery.trim()} title={sessionLoading ? 'Hermes is still searching' : !sessionQuery.trim() ? 'Type what to look for first' : 'Search past Hermes conversations for this text (Enter)'} onClick={() => void runSessionSearch()}>
                    {sessionLoading ? 'Searching...' : 'Search'}
                  </button>
                </div>
                {sessionError ? <p className="text-xs text-rk" role="alert">{sessionError}</p> : null}
              </div>
              {sessionHits ? (
                sessionHits.length === 0 ? <p className="px-4 py-6 text-sm text-tx3">No matching sessions found.</p> : sessionHits.map((hit, idx) => {
                  const sid = hit.session_id || hit.id || ''
                  return (
                    <div key={sid || idx} className="set-row space-y-1.5" onContextMenu={e => actions.open(e, hit.title || 'Session', () => askSession(sid, hit.title), [{ icon: MessageSquare, label: 'Open conversation', off: !sid, on: () => useSessions.getState().select(sid) }, { icon: MessageSquare, label: 'Open beside', off: !sid, on: () => openBeside(sid) }, { icon: Copy, label: 'Copy session ID', off: !sid, on: () => copyText(sid) }])}>
                      <div className="flex items-center gap-2">
                        <button type="button" className="flex min-w-0 items-center gap-1.5 text-left text-sm font-medium text-tx hover:text-ac" title="Open this conversation"
                          onClick={() => { if (sid) useSessions.getState().select(sid) }}>
                          <MessageSquare size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
                          <span className="truncate">{hit.title || sid || 'Session'}</span>
                        </button>
                        {hit.source ? <span className="set-chip ml-auto bg-sf3 text-tx3">{hit.source}</span> : null}
                      </div>
                      {hit.preview ? <p className="text-xs leading-5 text-tx2">{hit.preview}</p> : null}
                      {(hit.snippets ?? []).slice(0, 3).map((sn, i) => (
                        <p key={i} className="rounded-sm bg-bg3 px-2.5 py-1.5 text-xs leading-5 text-tx2">{sn}</p>
                      ))}
                      {(hit.matches ?? []).slice(0, 3).map((m, i) => (
                        <p key={i} className="rounded-sm bg-bg3 px-2.5 py-1.5 text-xs leading-5 text-tx2">
                          {m.role ? <span className="num mr-1.5 text-tx3">{m.role}:</span> : null}
                          {m.text || m.content}
                        </p>
                      ))}
                    </div>
                  )
                })
              ) : null}
            </section>
          ) : null}
        </div>
      </div>
    </div>
  )
}
