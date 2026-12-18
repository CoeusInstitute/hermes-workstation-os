import { ArrowLeft, BookOpen, Calendar, Clock, FileText, MessageSquare, RotateCw, Search } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSessions } from '../sessions/useSessions'
import { useConnection, useGatewayEpoch } from '../shell/ConnectionBanner'
import { ipcMessage } from '../ui/ipcMessage'

type WikiSection = 'subjects' | 'days' | 'sessions' | 'memory'

interface WikiSubject { slug: string; name: string; keywords?: string[]; session_count: number; message_count: number; last_seen?: number; snippets?: Array<{ role?: string; timestamp?: number; text: string }>; sessions?: WikiSession[] }
interface WikiDay { date: string; session_count: number; message_count?: number; subjects?: Array<{ slug: string; name: string }>; work_items?: Array<{ kind: string; text: string }>; sessions?: WikiSession[] }
interface WikiSession { id: string; title?: string; source?: string; last_active?: number; preview?: string }
interface WikiOverview { subjects?: WikiSubject[]; daily_logs?: WikiDay[]; recent_sessions?: WikiSession[]; notes?: { memory?: string[]; user?: string[] } }

// The plugin derives its pages from the session history and caches them: the first read after it is installed, or after
// a gateway restart, took 18 s to over a minute here (2026-11-25), past the 20 s every other plugin call gets.
const SLOW = { timeoutMs: 60_000 }

const fmtTime = (sec?: number) => (sec ? new Date(sec * 1000).toLocaleString() : 'Unknown time')

export function MemoryWikiTab() {
  const [section, setSection] = useState<WikiSection>('subjects')
  const [search, setSearch] = useState('')
  const [detail, setDetail] = useState<{ kind: 'subjects' | 'days'; id: string } | null>(null)
  const [data, setData] = useState<WikiOverview | null>(null)
  const [subjects, setSubjects] = useState<WikiSubject[] | null>(null)
  const [days, setDays] = useState<WikiDay[] | null>(null)
  const [detailData, setDetailData] = useState<WikiSubject | WikiDay | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const gateway = useConnection().state

  const [debouncedSearch, setDebouncedSearch] = useState('')
  useEffect(() => { const t = setTimeout(() => setDebouncedSearch(search.trim()), 250); return () => clearTimeout(t) }, [search])

  const latest = useRef(0)
  const load = useCallback(async () => {
    const mine = ++latest.current // a slower answer to an earlier search or detail must not land over this one
    setLoading(true); setError(null)
    try {
      if (detail) {
        const res = await window.plugins.rest<{ subject?: WikiSubject; daily_log?: WikiDay }>('memory-wiki', `/${detail.kind}/${encodeURIComponent(detail.id)}`, SLOW)
        if (latest.current !== mine) return
        setDetailData(detail.kind === 'subjects' ? (res.subject ?? null) : (res.daily_log ?? null))
      } else if (section === 'subjects') {
        const res = await window.plugins.rest<{ subjects?: WikiSubject[] }>('memory-wiki', `/subjects?q=${encodeURIComponent(debouncedSearch)}&limit=100`, SLOW)
        if (latest.current !== mine) return
        setSubjects(res.subjects ?? [])
      } else if (section === 'days') {
        const res = await window.plugins.rest<{ daily_logs?: WikiDay[] }>('memory-wiki', '/days?limit=60', SLOW)
        if (latest.current !== mine) return
        setDays(res.daily_logs ?? [])
      } else {
        const res = await window.plugins.rest<WikiOverview>('memory-wiki', '/overview', SLOW)
        if (latest.current !== mine) return
        setData(res)
      }
    } catch (err) {
      if (latest.current === mine) setError(ipcMessage(err))
    } finally {
      if (latest.current === mine) setLoading(false)
    }
  }, [detail, section, debouncedSearch])

  useEffect(() => {
    setDetailData(null)
  }, [detail?.kind, detail?.id])

  const gatewayEpoch = useGatewayEpoch()
  useEffect(() => {
    if (gateway === 'ready') void load()
  }, [gateway, gatewayEpoch, load])

  const openSession = (id: string) => useSessions.getState().select(id)

  const tabs: Array<{ id: WikiSection; label: string }> = [
    { id: 'subjects', label: 'Subjects' },
    { id: 'days', label: 'Daily logs' },
    { id: 'sessions', label: 'Recent sessions' },
    { id: 'memory', label: 'Persistent memory' }
  ]

  const renderSessions = (list?: WikiSession[]) => !list?.length ? (
    <p className="px-4 py-4 text-sm text-tx3">No sessions recorded.</p>
  ) : (
    <div>
      {list.map(s => (
        <div key={s.id} className="set-row space-y-1">
          <div className="flex items-center gap-2">
            <button type="button" className="flex min-w-0 items-center gap-1.5 text-left text-sm font-medium text-tx hover:text-ac" title="Open this conversation" onClick={() => openSession(s.id)}>
              <MessageSquare size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
              <span className="truncate">{s.title || s.id}</span>
            </button>
            <span className="num ml-auto shrink-0 text-xs text-tx3">{s.source || 'session'} · {fmtTime(s.last_active)}</span>
          </div>
          {s.preview ? <p className="line-clamp-2 text-xs leading-5 text-tx2">{s.preview}</p> : null}
        </div>
      ))}
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg" data-plugin-tab="memory-wiki">
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-2 bg-sb pr-3 shadow-[inset_0_-1px_0_var(--ln-soft)]">
        <div className="flex h-9 items-center" role="tablist" aria-label="Memory Wiki sections">
          {tabs.map(t => (
            <button key={t.id} type="button" role="tab" aria-selected={!detail && section === t.id} className="tab"
              onClick={() => { setDetail(null); setSection(t.id) }}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex h-9 min-w-[190px] flex-1 basis-0 items-center justify-end gap-2">
          {!detail && section === 'subjects' ? (
            <label className="input flex !h-7 w-[240px] min-w-0 shrink items-center gap-1.5 !px-2 !py-0">
              <Search size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
              <input className="w-full bg-transparent text-xs text-tx outline-none placeholder:text-tx3"
                placeholder="Search subjects..." value={search} onChange={e => setSearch(e.target.value)} aria-label="Search subjects" />
            </label>
          ) : null}
          <button type="button" className="btn btn-quiet !h-7" disabled={loading} title={loading ? 'Hermes is still answering' : 'Read this page from the memory wiki again'} onClick={() => void load()}>
            <RotateCw size={13} strokeWidth={1.5} className={loading ? 'animate-spin' : ''} />
            <span>{loading ? 'Loading' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-[1080px] space-y-5">
          <header className="flex items-start gap-2.5">
            <BookOpen size={18} strokeWidth={1.5} className="mt-0.5 shrink-0 text-ac" />
            <div className="min-w-0 flex-1">
              <h2 className="text-[18px] font-medium leading-6 text-tx">Memory Wiki</h2>
              <p className="mt-0.5 text-xs text-tx2">Subjects, daily logs and persistent memory derived deterministically from this profile's Hermes session history.</p>
            </div>
          </header>

          {error ? (
            <div className="set-card p-4 space-y-2" role="alert">
              <p className="text-sm text-rk">Memory Wiki unavailable: {error}</p>
              {/timeout/i.test(error) ? <p className="text-xs text-tx2">The plugin is still building its pages from the session history, which takes a minute or two the first time. Retry shortly.</p> : null}
              <button type="button" className="btn" onClick={() => void load()}>Retry</button>
            </div>
          ) : gateway !== 'ready' ? (
            <p className="py-10 text-center text-sm text-tx3">Waiting for the Hermes gateway...</p>
          ) : detail ? (
            <div className="space-y-4">
              <button type="button" className="btn btn-quiet !h-7 text-xs" onClick={() => setDetail(null)}>
                <ArrowLeft size={13} strokeWidth={1.5} />Back to {detail.kind === 'subjects' ? 'Subjects' : 'Daily logs'}
              </button>
              {loading ? (
                <p className="text-sm text-tx3">Loading detail...</p>
              ) : !detailData ? (
                <p className="text-sm text-tx3">Detail not found.</p>
              ) : detail.kind === 'subjects' ? (() => {
                const sub = detailData as WikiSubject
                return (
                  <div className="space-y-4">
                    <div className="set-card p-4 space-y-2">
                      <h3 className="text-base font-medium text-tx">{sub.name}</h3>
                      <p className="num text-xs text-tx3">{sub.session_count} sessions · {sub.message_count} messages</p>
                      {sub.keywords?.length ? (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {sub.keywords.map(k => <span key={k} className="set-chip bg-sf3 text-tx2">{k}</span>)}
                        </div>
                      ) : null}
                    </div>
                    <section className="set-card">
                      <div className="set-card-head"><h4 className="text-sm font-medium text-tx">Session snippets</h4></div>
                      {sub.snippets?.length ? sub.snippets.map((sn, i) => (
                        <div key={i} className="set-row space-y-1">
                          <div className="num text-xs text-tx3">{sn.role || 'message'} · {fmtTime(sn.timestamp)}</div>
                          <p className="whitespace-pre-wrap text-sm leading-6 text-tx2">{sn.text}</p>
                        </div>
                      )) : <p className="px-4 py-4 text-sm text-tx3">No snippets recorded.</p>}
                    </section>
                    <section className="set-card">
                      <div className="set-card-head"><h4 className="text-sm font-medium text-tx">Related sessions</h4></div>
                      {renderSessions(sub.sessions)}
                    </section>
                  </div>
                )
              })() : (() => {
                const day = detailData as WikiDay
                return (
                  <div className="space-y-4">
                    <div className="set-card p-4 space-y-2">
                      <h3 className="num text-base font-medium text-tx">{day.date}</h3>
                      <p className="num text-xs text-tx3">{day.session_count} sessions{day.message_count ? ` · ${day.message_count} messages` : ''}</p>
                      {day.subjects?.length ? (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {day.subjects.map(s => (
                            <button key={s.slug} type="button" className="btn !h-6 text-xs" title={`Open the subject ${s.name}`} onClick={() => setDetail({ kind: 'subjects', id: s.slug })}>{s.name}</button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                    <section className="set-card">
                      <div className="set-card-head"><h4 className="text-sm font-medium text-tx">Activity items</h4></div>
                      {day.work_items?.length ? day.work_items.map((w, i) => (
                        <div key={i} className="set-row flex items-start gap-2.5 text-sm">
                          <span className="set-chip mt-0.5 shrink-0 bg-sf3 text-tx2">{w.kind}</span>
                          <span className="whitespace-pre-wrap text-tx2">{w.text}</span>
                        </div>
                      )) : <p className="px-4 py-4 text-sm text-tx3">No activity items recorded.</p>}
                    </section>
                    <section className="set-card">
                      <div className="set-card-head"><h4 className="text-sm font-medium text-tx">Related sessions</h4></div>
                      {renderSessions(day.sessions)}
                    </section>
                  </div>
                )
              })()}
            </div>
          ) : section === 'subjects' ? (
            <section className="set-card" aria-label="Subjects">
              <div className="set-card-head">
                <h3 className="text-base font-medium text-tx">Subjects</h3>
                <span className="num ml-auto text-xs text-tx3">{subjects?.length ?? 0} subjects</span>
              </div>
              {!subjects ? <p className="px-4 py-6 text-sm text-tx3">Loading subjects...</p>
                : subjects.length === 0 ? <p className="px-4 py-6 text-sm text-tx3">No subjects match your search.</p>
                  : subjects.map(s => (
                    <button key={s.slug} type="button" className="set-row flex w-full items-center gap-4 text-left hover:bg-plate" title={`Open the subject ${s.name}: its snippets and related sessions`}
                      onClick={() => setDetail({ kind: 'subjects', id: s.slug })}>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium text-tx">{s.name}</div>
                        <div className="num mt-0.5 text-xs text-tx3">{s.session_count} sessions · {s.message_count} messages</div>
                      </div>
                      <span className="num shrink-0 text-xs text-tx3">{fmtTime(s.last_seen)}</span>
                    </button>
                  ))}
            </section>
          ) : section === 'days' ? (
            <section className="set-card" aria-label="Daily logs">
              <div className="set-card-head">
                <h3 className="text-base font-medium text-tx">Daily logs</h3>
                <span className="num ml-auto text-xs text-tx3">{days?.length ?? 0} days</span>
              </div>
              {!days ? <p className="px-4 py-6 text-sm text-tx3">Loading daily logs...</p>
                : days.length === 0 ? <p className="px-4 py-6 text-sm text-tx3">No daily logs yet.</p>
                  : days.map(d => (
                    <button key={d.date} type="button" className="set-row flex w-full items-center gap-3 text-left hover:bg-plate" title={`Open the log of ${d.date}`}
                      onClick={() => setDetail({ kind: 'days', id: d.date })}>
                      <Calendar size={14} strokeWidth={1.5} className="shrink-0 text-tx3" />
                      <span className="num text-sm font-medium text-tx">{d.date}</span>
                      <span className="num ml-auto text-xs text-tx3">{d.session_count} sessions</span>
                    </button>
                  ))}
            </section>
          ) : section === 'sessions' ? (
            <section className="set-card" aria-label="Recent sessions">
              <div className="set-card-head">
                <Clock size={15} strokeWidth={1.5} className="shrink-0 text-tx3" />
                <h3 className="text-base font-medium text-tx">Recent sessions</h3>
              </div>
              {renderSessions(data?.recent_sessions)}
            </section>
          ) : (
            <div className="space-y-4">
              {([['Agent notes (MEMORY.md)', data?.notes?.memory], ['User profile (USER.md)', data?.notes?.user]] as const).map(([title, entries]) => (
                <section key={title} className="set-card">
                  <div className="set-card-head">
                    <FileText size={15} strokeWidth={1.5} className="shrink-0 text-tx3" />
                    <h3 className="text-base font-medium text-tx">{title}</h3>
                    <span className="num ml-auto text-xs text-tx3">{entries?.length ?? 0} entries</span>
                  </div>
                  {entries?.length ? entries.map((entry, idx) => (
                    <div key={idx} className="set-row whitespace-pre-wrap text-sm leading-6 text-tx2">{entry}</div>
                  )) : <p className="px-4 py-4 text-sm text-tx3">No entries.</p>}
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
