import { Download, Upload } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { parseGatewayError } from '../chat/useChat'
import { useSessions } from '../sessions/useSessions'
import { useGatewayEpoch } from '../shell/ConnectionBanner'
import { ipcMessage } from '../ui/ipcMessage'

interface ForeignRow {
  id: string; source: string; label: string; title?: string; cwd?: string | null
  mtime?: number; turn_count?: number; excerpt?: string
}
interface ForeignPreview {
  messages?: Array<{ role?: string; content?: string }>; total?: number; truncated?: boolean
  already_imported?: string | null; cwd?: string | null
}

const SOURCES: Array<{ id: 'all' | 'claude' | 'codex'; label: string }> = [
  { id: 'all', label: 'All' }, { id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }
]
const sourceName = (source: string) => (source === 'claude' ? 'Claude Code' : source === 'codex' ? 'Codex' : source)
const missingMethod = (error: Error & { code?: number }) => error.code === -32601 || error.message.includes('-32601') || /method not found|unknown method/i.test(error.message)
const when = (seconds: number | undefined) => {
  if (!seconds) return ''
  const date = new Date(seconds > 1e12 ? seconds : seconds * 1000)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString()
}

/** Import a Claude Code or Codex conversation into Hermes. The foreign files are only read; Hermes makes its own copy. */
export function SessionImportSubpage() {
  const gatewayEpoch = useGatewayEpoch()
  const [source, setSource] = useState<'all' | 'claude' | 'codex'>('all')
  const [rows, setRows] = useState<ForeignRow[]>([])
  const [nextOffset, setNextOffset] = useState<number | null>(null)
  const [host, setHost] = useState('')
  const [unreadable, setUnreadable] = useState(0)
  const [loading, setLoading] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [preview, setPreview] = useState<ForeignPreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [importing, setImporting] = useState(false)
  const [imported, setImported] = useState<Record<string, string>>({})
  const alive = useRef(true)
  const previewSeq = useRef(0)
  useEffect(() => () => { alive.current = false }, [])

  const ask = useCallback(async <T,>(method: string, params: Record<string, unknown>): Promise<T> => {
    try { return await window.gw.request<T>(method, params) } catch (err) { throw parseGatewayError(err) }
  }, [])

  const loadPage = useCallback(async (offset: number, replace: boolean) => {
    setLoading(true); setError('')
    try {
      const out = await ask<{ sessions?: ForeignRow[]; next_offset?: number | null; host?: string; unreadable?: number }>('session.foreign.list', {
        ...(source === 'all' ? {} : { source }), offset, limit: 30
      })
      if (!alive.current) return
      const list = Array.isArray(out?.sessions) ? out.sessions.filter(row => row && typeof row.id === 'string') : []
      setRows(prev => {
        const base = replace ? [] : prev
        const seen = new Set(base.map(row => row.id))
        return [...base, ...list.filter(row => !seen.has(row.id))]
      })
      setNextOffset(typeof out?.next_offset === 'number' ? out.next_offset : null)
      setHost(String(out?.host ?? ''))
      setUnreadable(Number(out?.unreadable ?? 0) || 0)
      setUnavailable(false)
    } catch (err) {
      if (!alive.current) return
      const e = parseGatewayError(err) as Error & { code?: number }
      if (missingMethod(e)) setUnavailable(true)
      else setError(ipcMessage(err))
    } finally { if (alive.current) setLoading(false) }
  }, [ask, source])

  useEffect(() => {
    alive.current = true
    setSelected(null); setPreview(null); setRows([]); setNextOffset(null); setImported({})
    void loadPage(0, true)
  }, [loadPage, gatewayEpoch])

  const choose = async (row: ForeignRow) => {
    setSelected(row.id); setPreview(null); setError('')
    const seq = ++previewSeq.current
    setPreviewLoading(true)
    try {
      const out = await ask<ForeignPreview>('session.foreign.preview', { id: row.id })
      if (!alive.current || seq !== previewSeq.current) return
      setPreview(out ?? {})
    } catch (err) {
      if (!alive.current || seq !== previewSeq.current) return
      setError(ipcMessage(err))
    } finally { if (alive.current && seq === previewSeq.current) setPreviewLoading(false) }
  }

  const importSession = async (row: ForeignRow) => {
    if (importing) return
    setImporting(true); setError('')
    try {
      const out = await ask<{ session_id?: string; already_imported?: boolean }>('session.foreign.import', { id: row.id })
      if (!alive.current) return
      if (typeof out?.session_id !== 'string' || !out.session_id) throw new Error('Hermes did not return the imported conversation')
      setImported(prev => ({ ...prev, [row.id]: out.session_id as string }))
      await useSessions.getState().load()
      useSessions.getState().select(out.session_id)
    } catch (err) {
      if (alive.current) setError(ipcMessage(err))
    } finally { if (alive.current) setImporting(false) }
  }

  const row = rows.find(r => r.id === selected) ?? null
  const already = preview?.already_imported ?? (selected ? imported[selected] : undefined) ?? null
  const messages = Array.isArray(preview?.messages) ? preview!.messages! : []

  return (
    <div className="space-y-4">
      <section className="set-card" aria-label="Import conversations">
        <div className="set-card-head items-center">
          <Upload size={15} strokeWidth={1.5} className="shrink-0 text-tx3" />
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-medium text-tx">Import Conversations</h3>
            <p className="mt-0.5 text-xs text-tx2">Bring a Claude Code or Codex conversation into Hermes. The original files stay untouched.</p>
          </div>
        </div>
        {unavailable ? <p className="px-4 py-6 text-sm text-tx3">This Hermes has no foreign-session import.</p> : (
          <>
            <div className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="segmented" role="group" aria-label="Where the conversations came from">
                {SOURCES.map(item => (
                  <button key={item.id} type="button" aria-pressed={source === item.id} title={`Show ${item.label} conversations`} onClick={() => setSource(item.id)}>{item.label}</button>
                ))}
              </div>
              {host ? <span className="num text-xs text-tx3">Reading from {host}{unreadable ? ` · ${unreadable} unreadable` : ''}</span> : null}
            </div>
            {error ? <p className="px-4 pb-2 text-xs text-rk" role="alert">{error}</p> : null}
            {loading && rows.length === 0 ? <p className="px-4 py-6 text-sm text-tx3">Looking for conversations...</p>
              : rows.length === 0 ? <p className="px-4 py-6 text-sm text-tx3">No Claude Code or Codex conversations were found.</p>
                : (
                  <ul className="divide-y divide-ln-soft" aria-label="Conversations found">
                    {rows.map(item => {
                      const copy = imported[item.id]
                      return (
                        <li key={item.id}>
                          <button type="button" data-foreign-id={item.id} aria-current={selected === item.id} className="set-row flex w-full items-start gap-3 text-left"
                            title={item.cwd || item.excerpt || item.title || item.label} onClick={() => void choose(item)}>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium text-tx">{item.title || item.label || item.id}</span>
                              <span className="num mt-0.5 block truncate text-xs text-tx3">
                                {sourceName(item.source)}{item.turn_count ? ` · ${item.turn_count} turns` : ''}{when(item.mtime) ? ` · ${when(item.mtime)}` : ''}{item.cwd ? ` · ${item.cwd}` : ''}
                              </span>
                              {item.excerpt ? <span className="num mt-0.5 block truncate text-xs text-tx2">{item.excerpt}</span> : null}
                            </span>
                            {copy ? <span className="num shrink-0 rounded-full bg-ps/15 px-1.5 text-xs text-ps">Imported</span> : null}
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
            {nextOffset !== null && rows.length > 0 ? (
              <div className="p-3 text-center">
                <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={loading} onClick={() => void loadPage(nextOffset, false)}>
                  {loading ? 'Loading...' : 'Load more conversations'}
                </button>
              </div>
            ) : null}
          </>
        )}
      </section>

      {row && !unavailable ? (
        <section className="set-card" aria-label="Conversation preview">
          <div className="set-card-head items-center">
            <div className="min-w-0 flex-1">
              <h3 className="truncate text-base font-medium text-tx">{row.title || row.label || row.id}</h3>
              <p className="num mt-0.5 text-xs text-tx2">
                {sourceName(row.source)}{preview?.total ? ` · ${preview.total} turns` : ''}{preview?.cwd ? ` · ${preview.cwd}` : ''}
              </p>
            </div>
            {already ? (
              <button type="button" className="btn btn-secondary !h-8 text-xs" title="Open the copy that is already in Hermes" onClick={() => useSessions.getState().select(already)}>
                Open imported conversation
              </button>
            ) : (
              <button type="button" className="btn btn-primary !h-8 text-xs" disabled={importing || previewLoading} title="Copy this conversation into Hermes. The original file is not changed."
                onClick={() => void importSession(row)}>
                <Download size={12} strokeWidth={1.5} />{importing ? 'Importing...' : 'Import conversation'}
              </button>
            )}
          </div>
          {already ? <p className="px-4 pb-2 text-xs text-tx3" role="status">This conversation is already in Hermes. Opening it does not read the other app's files.</p> : null}
          {previewLoading ? <p className="px-4 py-6 text-sm text-tx3">Reading the last 40 turns...</p>
            : preview ? (
              <>
                {preview.truncated ? <p className="px-4 pb-2 text-xs text-tx3">Showing the last 40 turns{typeof preview.total === 'number' ? ` of ${preview.total}` : ''}.</p> : null}
                <div className="max-h-[48vh] overflow-y-auto px-4 pb-3">
                  {messages.length === 0 ? <p className="py-4 text-sm text-tx3">This conversation has no messages to preview.</p> : messages.map((message, index) => (
                    <div key={index} className="border-b border-ln-soft py-2 last:border-0">
                      <div className="label mb-0.5">{String(message.role ?? '').toLowerCase() === 'user' ? 'You' : 'Hermes'}</div>
                      <p className="whitespace-pre-wrap text-xs leading-5 text-tx2 [overflow-wrap:anywhere]">{String(message.content ?? '')}</p>
                    </div>
                  ))}
                </div>
              </>
            ) : <p className="px-4 py-6 text-sm text-tx3">Choose a conversation above to preview it.</p>}
        </section>
      ) : null}
    </div>
  )
}
