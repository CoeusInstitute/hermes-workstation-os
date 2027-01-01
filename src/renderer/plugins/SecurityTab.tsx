import {
  AlertTriangle, CheckCircle2, Download, ExternalLink, FolderGit2, FolderOpen, Play, RotateCw, Search, Shield, Square, Trash2
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSessions } from '../sessions/useSessions'
import { useConnection, useGatewayEpoch } from '../shell/ConnectionBanner'
import { ipcMessage } from '../ui/ipcMessage'
import { useTwoClick } from '../ui/twoClick'

export const scanPrompt = (id: string, path: string) =>
  `Load the hermes-security:security-audit skill and run the existing security scan ${id} for ${path}. ` +
  'The scan is already started: read security_scan_get section summary and honor its user-supplied context, ' +
  'passing that context unchanged to every reviewer and validator instead of starting a new scan. Work through ' +
  'threat model, code review, validation and attack paths, and finish it with security_scan_finalize.'

/** Session titles are unique in Hermes: a repeat of the folder alone would leave a second scan's chat untitled. At most 100 characters. */
export const scanChatTitle = (folder: string, id: string) => {
  const tail = ` · ${id.replace(/^scan_/, '').slice(0, 6)}`
  return `Security scan · ${[...folder].slice(0, 100 - 16 - tail.length).join('')}${tail}`
}

type SecSection = 'scans' | 'findings' | 'repos'

interface SecSummary {
  scans?: number; findings?: number; repositories?: number
  open?: Record<string, number>; statuses?: Record<string, number>; profile?: string
}
interface ScanRow {
  scanId?: string; scan_id?: string; repoKey?: string; repo_key?: string; path?: string; root?: string
  status?: string; mode?: string; createdAt?: string; created_at?: string; summary?: string
  /** Findings per severity, indexed when the scan is sealed; null before that. */
  counts?: Record<string, number> | null
}
interface FindingRow {
  findingId?: string; finding_id?: string; title?: string; severity?: string; category?: string
  path?: string; root?: string; summary?: string; evidence?: string
  evidenceState?: string; evidence_state?: string; triage?: { state?: string; note?: string }; triageState?: string
}
interface RepoRow {
  repoKey?: string; repo_key?: string; root?: string; last_scan_status?: string
  unresolvedFindings?: number; unresolved_count?: number; lastScanAt?: string; last_scan_time?: string
}

const SEVERITIES = ['', 'critical', 'high', 'medium', 'low', 'informational'] as const
const TRIAGE_STATES = ['open', 'closed', 'accepted_risk', 'false_positive'] as const
const TRIAGE_LABELS: Record<string, string> = {
  open: 'Open', closed: 'Closed', accepted_risk: 'Accepted risk', false_positive: 'False positive'
}

const sevClass = (s?: string) => {
  const v = (s ?? '').toLowerCase()
  if (v === 'critical' || v === 'high') return 'bg-rk/15 text-rk'
  if (v === 'medium') return 'bg-ng/15 text-ng'
  return 'bg-sf3 text-tx2'
}

export function SecurityTab() {
  const [section, setSection] = useState<SecSection>('scans')
  const [summary, setSummary] = useState<SecSummary | null>(null)
  const [scans, setScans] = useState<ScanRow[]>([])
  const [findings, setFindings] = useState<FindingRow[]>([])
  const [repos, setRepos] = useState<RepoRow[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const gateway = useConnection().state

  const [query, setQuery] = useState('')
  const [sevFilter, setSevFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('open')
  const [selectedFinding, setSelectedFinding] = useState<FindingRow | null>(null)
  const [triageNote, setTriageNote] = useState('')
  const [busy, setBusy] = useState(false)

  const [showNew, setShowNew] = useState(false)
  const [scanPath, setScanPath] = useState('')
  const [scanMode, setScanMode] = useState<'standard' | 'deep' | 'diff'>('standard')
  const [scanContext, setScanContext] = useState('')
  const [launchedSessionId, setLaunchedSessionId] = useState<string | null>(null)
  const twoClick = useTwoClick()
  const confirmDeleteId = twoClick.armed

  const seqRef = useRef(0)
  const gatewayEpoch = useGatewayEpoch()

  const load = useCallback(async () => {
    const seq = ++seqRef.current
    setLoading(true); setError(null)
    try {
      const fqs = new URLSearchParams({
        limit: '50',
        ...(query.trim() ? { q: query.trim() } : {}),
        ...(sevFilter ? { severity: sevFilter } : {}),
        ...(statusFilter ? { status: statusFilter } : {})
      })
      const [sum, sc, fi, rp] = await Promise.all([
        window.plugins.rest<SecSummary>('hermes-security', '/summary'),
        window.plugins.rest<{ items?: ScanRow[] }>('hermes-security', '/scans?limit=50'),
        window.plugins.rest<{ items?: FindingRow[] }>('hermes-security', `/findings?${fqs.toString()}`),
        window.plugins.rest<{ items?: RepoRow[] }>('hermes-security', '/repositories?limit=50')
      ])
      if (seq !== seqRef.current) return
      setSummary(sum)
      setScans(Array.isArray(sc?.items) ? sc.items : [])
      setFindings(Array.isArray(fi?.items) ? fi.items : [])
      setRepos(Array.isArray(rp?.items) ? rp.items : [])
    } catch (err) {
      if (seq !== seqRef.current) return
      setError(ipcMessage(err))
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [query, sevFilter, statusFilter])

  // `load` changes with every key typed in the search field: wait for a pause before asking the plugin.
  useEffect(() => {
    if (gateway !== 'ready') return
    const timer = setTimeout(() => void load(), 250)
    return () => clearTimeout(timer)
  }, [gateway, gatewayEpoch, load])

  const pickRepoFolder = async () => {
    const picked = await window.files.pickDirectory().catch(() => null)
    if (picked) setScanPath(picked)
  }

  const startScan = async () => {
    const target = scanPath.trim()
    if (!target) return
    setBusy(true); setError(null); setNotice(null); setLaunchedSessionId(null)
    try {
      const created = await window.plugins.rest<{ scanId?: string; scan_id?: string }>('hermes-security', '/scans', {
        method: 'POST',
        timeoutMs: 60_000,
        body: { path: target, mode: scanMode, ...(scanContext.trim() ? { context: scanContext.trim() } : {}) }
      })
      const id = created.scanId || created.scan_id || ''
      if (!id) throw new Error('Backend created scan without an id.')
      // Launch the security-audit agent turn in a dedicated session and bind it to the scan (parity with Desktop plugin).
      const folder = target.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || target
      // The message names the profile whose store holds the scan. `session.create` takes no profile in any Hermes version: the shared client refuses the call.
      const owner = await window.plugins.rest<{ profile?: string }>('hermes-security', '/owner').catch(() => null)
      const profile = typeof owner?.profile === 'string' && owner.profile.trim() ? { profile: owner.profile.trim() } : {}
      const session = await window.gw.request<{ session_id?: string; stored_session_id?: string }>('session.create', {
        cwd: target,
        title: scanChatTitle(folder, id)
      })
      const sessionId = session?.session_id
      if (sessionId) {
        await window.gw.request('prompt.submit', {
          session_id: sessionId,
          submission_id: crypto.randomUUID(),
          text: scanPrompt(id, target),
          ...profile
        })
        await window.plugins.rest('hermes-security', `/scans/${encodeURIComponent(id)}/session`, {
          method: 'POST',
          body: { sessionId, storedSessionId: session.stored_session_id || sessionId }
        })
        setLaunchedSessionId(sessionId)
        setNotice(`Scan ${id} started in its own session.`)
      } else {
        setNotice(`Scan ${id} created.`)
      }
      setShowNew(false); setScanPath(''); setScanContext('')
      await load()
    } catch (err) {
      setError(ipcMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const scanAction = async (id: string, action: 'cancel' | 'resume') => {
    setBusy(true); setError(null)
    try {
      await window.plugins.rest('hermes-security', `/scans/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: {} })
      await load()
    } catch (err) { setError(ipcMessage(err)) } finally { setBusy(false) }
  }

  const deleteScan = async (id: string) => {
    if (!twoClick.confirm(id)) return
    setBusy(true); setError(null)
    try {
      // hermes-security deletes with POST /scans/{id}/delete and the exact body { confirm: id }; it has no DELETE route.
      await window.plugins.rest('hermes-security', `/scans/${encodeURIComponent(id)}/delete`, { method: 'POST', body: { confirm: id } })
      setNotice(`Deleted scan ${id}.`)
      await load()
    } catch (err) { setError(ipcMessage(err)) } finally { setBusy(false) }
  }

  const exportScan = async (id: string, format: 'md' | 'sarif' | 'json') => {
    try {
      // Without ?download=true the route answers an envelope { content, contentType, filename }: the report is its content.
      const { content } = await window.plugins.rest<{ content?: string }>('hermes-security', `/exports/${encodeURIComponent(id)}/${format}`)
      if (typeof content !== 'string') throw new Error('The export came back without a report.')
      const saved = await window.files.saveText(`security-${id}.${format}`, { [format]: content })
      if (saved) setNotice(`Exported to ${saved}`)
    } catch (err) { setError(ipcMessage(err)) }
  }

  const applyTriage = async (findingId: string, state: string) => {
    setBusy(true); setError(null)
    try {
      const updated = await window.plugins.rest<FindingRow>('hermes-security', `/findings/${encodeURIComponent(findingId)}/triage`, {
        method: 'POST',
        body: { state, ...(triageNote.trim() ? { note: triageNote.trim() } : {}) }
      })
      setSelectedFinding(updated)
      setTriageNote('')
      await load()
    } catch (err) { setError(ipcMessage(err)) } finally { setBusy(false) }
  }

  const openTotal = Object.values(summary?.open ?? {}).reduce((a, b) => a + (Number(b) || 0), 0)
  const tabs: Array<{ id: SecSection; label: string; count?: number }> = [
    { id: 'scans', label: 'Scans', count: summary?.scans },
    { id: 'findings', label: 'Findings', count: summary?.findings },
    { id: 'repos', label: 'Repositories', count: summary?.repositories }
  ]

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg" data-plugin-tab="security">
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-2 bg-sb pr-3 shadow-[inset_0_-1px_0_var(--ln-soft)]">
        <div className="flex h-9 items-center" role="tablist" aria-label="Security sections">
          {tabs.map(t => (
            <button key={t.id} type="button" role="tab" aria-selected={section === t.id} className="tab gap-1.5" onClick={() => setSection(t.id)}>
              <span>{t.label}</span>
              {typeof t.count === 'number' ? <span className="num text-xs text-tx3">{t.count}</span> : null}
            </button>
          ))}
        </div>
        <div className="ml-auto flex h-9 items-center gap-2">
          <button type="button" className="btn btn-primary !h-7 text-xs" title={showNew ? 'Close the form without starting a scan' : 'Show a form to scan a local repository'} onClick={() => setShowNew(v => !v)}>
            <Play size={12} strokeWidth={1.6} />{showNew ? 'Close form' : 'New scan'}
          </button>
          <button type="button" className="btn btn-quiet !h-7" disabled={loading} title={loading ? 'Hermes is still answering' : 'Read scans and findings from Hermes again'} onClick={() => void load()}>
            <RotateCw size={13} strokeWidth={1.5} className={loading ? 'animate-spin' : ''} />
            <span>{loading ? 'Loading' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-[1120px] space-y-5">
          <header className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <Shield size={18} strokeWidth={1.5} className="mt-0.5 shrink-0 text-ac" />
              <div>
                <h2 className="text-[18px] font-medium leading-6 text-tx">Security Review</h2>
                <p className="mt-0.5 text-xs text-tx2">Local repository security scans, evidence-backed findings, triage and SARIF/Markdown exports.</p>
              </div>
            </div>
          </header>

          {summary ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="set-card p-3.5">
                <div className="label">Scans</div>
                <div className="num mt-1 text-lg font-medium text-tx">{summary.scans ?? 0}</div>
              </div>
              <div className="set-card p-3.5">
                <div className="label">Open Findings</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className={`num text-lg font-medium ${openTotal > 0 ? 'text-rk' : 'text-ps'}`}>{openTotal}</span>
                  <span className="num text-xs text-tx3">{summary.findings ?? 0} total</span>
                </div>
              </div>
              <div className="set-card p-3.5">
                <div className="label">Repositories</div>
                <div className="num mt-1 text-lg font-medium text-tx">{summary.repositories ?? 0}</div>
              </div>
            </div>
          ) : null}

          {notice ? (
            <div className="set-card flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs text-ps" role="status">
              <span>{notice}</span>
              {launchedSessionId ? (
                <button type="button" className="btn btn-quiet !h-6 text-xs text-ac" onClick={() => useSessions.getState().select(launchedSessionId)}>
                  <ExternalLink size={12} strokeWidth={1.5} />Open scan session
                </button>
              ) : null}
            </div>
          ) : null}
          {error ? <div className="set-card px-4 py-2.5 text-xs text-rk" role="alert">{error}</div> : null}

          {showNew ? (
            <section className="set-card p-4 space-y-3" aria-label="Start security scan">
              <h3 className="text-sm font-medium text-tx">Start repository security scan</h3>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_auto_160px]">
                <input className="input !h-8 text-sm" placeholder="Local repository path (e.g. C:/Projects/my-repo)"
                  value={scanPath} onChange={e => setScanPath(e.target.value)} />
                <button type="button" className="btn !h-8 text-xs" title="Pick the repository folder to scan" onClick={() => void pickRepoFolder()}>
                  <FolderOpen size={13} strokeWidth={1.5} />Browse...
                </button>
                <select className="input !h-8 !py-1 text-xs" value={scanMode} onChange={e => setScanMode(e.target.value as 'standard' | 'deep' | 'diff')} aria-label="Scan mode">
                  <option value="standard">Standard scan</option>
                  <option value="deep">Deep scan</option>
                  <option value="diff">Changed files (diff)</option>
                </select>
              </div>
              <input className="input !h-8 text-sm" placeholder="Optional context or focus notes..." value={scanContext} onChange={e => setScanContext(e.target.value)} />
              <div className="flex justify-end gap-2">
                <button type="button" className="btn btn-quiet" onClick={() => setShowNew(false)}>Cancel</button>
                <button type="button" className="btn btn-primary" disabled={busy || !scanPath.trim()}
                  title={busy ? 'Hermes is busy with another request' : !scanPath.trim() ? 'Type or pick a repository folder first' : 'Create the scan and send Hermes its instructions in a new conversation. This costs model calls.'}
                  onClick={() => void startScan()}>
                  <Play size={12} strokeWidth={1.6} />Start scan
                </button>
              </div>
            </section>
          ) : null}

          {gateway !== 'ready' ? <p className="py-10 text-center text-sm text-tx3">Waiting for the Hermes gateway...</p> : null}

          {gateway === 'ready' && section === 'scans' ? (
            <section className="set-card" aria-label="Security scans">
              <div className="set-card-head">
                <h3 className="text-base font-medium text-tx">Scans</h3>
                <span className="num ml-auto text-xs text-tx3">{scans.length} scans</span>
              </div>
              {scans.length === 0 ? (
                <div className="px-4 py-8 text-center">
                  <CheckCircle2 size={22} strokeWidth={1.4} className="mx-auto text-tx3" />
                  <p className="mt-2 text-sm text-tx">No security scans yet</p>
                  <p className="mt-1 text-xs text-tx3">Click New scan above, or ask Hermes to run a security audit on a repository.</p>
                </div>
              ) : scans.map(s => {
                const id = s.scanId || s.scan_id || ''
                const st = String(s.status || '').toLowerCase()
                const running = st === 'running' || st === 'queued' || st === 'pending' || st === 'in_progress'
                const resumable = st === 'paused' || st === 'failed' || st === 'interrupted' || st === 'cancelled' || st === 'stopped'
                return (
                  <div key={id} className="set-row flex flex-wrap items-center gap-4">
                    <div className="min-w-[240px] flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="num text-sm font-medium text-tx">{s.root || s.repoKey || s.repo_key || s.path || id}</span>
                        {s.status ? <span className={`set-chip ${running ? 'bg-ac/15 text-ac' : st === 'completed' || st === 'finalized' ? 'bg-ps/15 text-ps' : 'bg-sf3 text-tx2'}`}>{s.status}</span> : null}
                        {s.mode ? <span className="set-chip bg-sf3 text-tx3">{s.mode}</span> : null}
                      </div>
                      <p className="num mt-0.5 text-xs text-tx3">{id} · {s.counts ? `${Object.values(s.counts).reduce((a, b) => a + (Number(b) || 0), 0)} findings` : 'findings are counted when the scan is sealed'}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {running ? (
                        <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={busy} aria-label={`Cancel scan ${id}`} title={`Stop scan ${id} in the security plugin`} onClick={() => void scanAction(id, 'cancel')}>
                          <Square size={12} strokeWidth={1.5} />Cancel
                        </button>
                      ) : resumable ? (
                        <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={busy} aria-label={`Resume scan ${id}`} title={`Continue scan ${id} where it stopped`} onClick={() => void scanAction(id, 'resume')}>
                          <Play size={12} strokeWidth={1.5} />Resume
                        </button>
                      ) : null}
                      <button type="button" className="btn btn-quiet !h-7 text-xs" aria-label={`Export scan ${id} as Markdown`} title="Save this scan's report as a Markdown file. You choose where." onClick={() => void exportScan(id, 'md')}>
                        <Download size={12} strokeWidth={1.5} />MD
                      </button>
                      <button type="button" className="btn btn-quiet !h-7 text-xs" aria-label={`Export scan ${id} as SARIF`} title="Save this scan's report as a SARIF file. You choose where." onClick={() => void exportScan(id, 'sarif')}>
                        SARIF
                      </button>
                      <button type="button" className={`btn btn-quiet !h-7 text-xs ${confirmDeleteId === id ? 'text-rk' : '!w-7 p-0'}`} disabled={busy}
                        aria-label={confirmDeleteId === id ? `Confirm delete scan ${id}` : `Delete scan ${id}`}
                        title={confirmDeleteId === id ? 'Click again to delete this scan. It cannot be brought back.' : 'Delete this scan and its findings. Takes a second click.'} onClick={() => void deleteScan(id)}>
                        {confirmDeleteId === id ? 'Delete?' : <Trash2 size={13} strokeWidth={1.5} />}
                      </button>
                    </div>
                  </div>
                )
              })}
            </section>
          ) : null}

          {gateway === 'ready' && section === 'findings' ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <label className="input flex !h-8 min-w-[220px] flex-1 items-center gap-1.5 !px-2.5 !py-0">
                  <Search size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
                  <input className="w-full bg-transparent text-xs text-tx outline-none placeholder:text-tx3"
                    placeholder="Filter findings..." value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void load() }} />
                </label>
                <select className="input !h-8 w-[140px] !py-1 text-xs" value={sevFilter} onChange={e => setSevFilter(e.target.value)} aria-label="Severity filter">
                  {SEVERITIES.map(s => <option key={s} value={s}>{s ? s : 'All severities'}</option>)}
                </select>
                <select className="input !h-8 w-[145px] !py-1 text-xs" value={statusFilter} onChange={e => setStatusFilter(e.target.value)} aria-label="Triage filter">
                  <option value="">All statuses</option>
                  {TRIAGE_STATES.map(st => <option key={st} value={st}>{TRIAGE_LABELS[st]}</option>)}
                </select>
              </div>

              {selectedFinding ? (
                <section className="set-card p-4 space-y-3" aria-label="Finding detail">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`set-chip ${sevClass(selectedFinding.severity)}`}>{selectedFinding.severity || 'info'}</span>
                        <h3 className="text-sm font-medium text-tx">{selectedFinding.title || selectedFinding.findingId || selectedFinding.finding_id}</h3>
                      </div>
                      {selectedFinding.path ? (
                        <p className="num mt-1 text-xs text-tx3">{selectedFinding.path}</p>
                      ) : null}
                    </div>
                    <button type="button" className="btn btn-quiet !h-7 text-xs" title="Close the details of this finding" onClick={() => setSelectedFinding(null)}>Close</button>
                  </div>
                  {selectedFinding.summary ? <p className="text-xs leading-5 text-tx2">{selectedFinding.summary}</p> : null}
                  {selectedFinding.evidence ? <pre className="num max-h-56 overflow-auto whitespace-pre-wrap rounded-md bg-sunk p-3 text-xs text-tx2">{selectedFinding.evidence}</pre> : null}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <input className="input !h-7 min-w-[200px] flex-1 text-xs" placeholder="Optional triage note..." value={triageNote} onChange={e => setTriageNote(e.target.value)} />
                    {TRIAGE_STATES.map(st => {
                      const fid = selectedFinding.findingId || selectedFinding.finding_id || ''
                      const cur = selectedFinding.triage?.state || selectedFinding.triageState
                      return (
                        <button key={st} type="button" className={`btn !h-7 text-xs ${cur === st ? 'btn-primary' : 'btn-quiet'}`} disabled={busy}
                          title={cur === st ? `This finding is already marked ${TRIAGE_LABELS[st].toLowerCase()}` : `Mark this finding as ${TRIAGE_LABELS[st].toLowerCase()}, with the note if you typed one`}
                          onClick={() => void applyTriage(fid, st)}>
                          {TRIAGE_LABELS[st]}
                        </button>
                      )
                    })}
                  </div>
                </section>
              ) : null}

              <section className="set-card" aria-label="Findings list">
                <div className="set-card-head">
                  <AlertTriangle size={15} strokeWidth={1.5} className="shrink-0 text-tx3" />
                  <h3 className="text-base font-medium text-tx">Findings</h3>
                  <span className="num ml-auto text-xs text-tx3">{findings.length} shown</span>
                </div>
                {findings.length === 0 ? (
                  <p className="px-4 py-8 text-center text-sm text-tx3">No findings match the current filters.</p>
                ) : findings.map(f => {
                  const fid = f.findingId || f.finding_id || ''
                  const triage = f.triage?.state || f.triageState || 'open'
                  return (
                    <button key={fid} type="button" className="set-row flex w-full items-start gap-3 text-left hover:bg-plate" title="Open the details of this finding" onClick={() => setSelectedFinding(f)}>
                      <span className={`set-chip mt-0.5 shrink-0 ${sevClass(f.severity)}`}>{f.severity || 'info'}</span>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium text-tx">{f.title || fid}</div>
                        <div className="num mt-0.5 truncate text-xs text-tx3">{f.path || f.category || fid}</div>
                      </div>
                      <span className="set-chip shrink-0 bg-sf3 text-tx2">{TRIAGE_LABELS[triage] ?? triage}</span>
                    </button>
                  )
                })}
              </section>
            </div>
          ) : null}

          {gateway === 'ready' && section === 'repos' ? (
            <section className="set-card" aria-label="Scanned repositories">
              <div className="set-card-head">
                <FolderGit2 size={15} strokeWidth={1.5} className="shrink-0 text-tx3" />
                <h3 className="text-base font-medium text-tx">Repositories</h3>
                <span className="num ml-auto text-xs text-tx3">{repos.length} repositories</span>
              </div>
              {repos.length === 0 ? (
                <p className="px-4 py-8 text-center text-sm text-tx3">No repositories scanned yet.</p>
              ) : repos.map((r, i) => (
                <div key={r.repoKey || r.repo_key || i} className="set-row flex flex-wrap items-center gap-4">
                  <div className="min-w-[240px] flex-1">
                    <div className="num text-sm font-medium text-tx">{r.root || r.repoKey || r.repo_key}</div>
                    {r.root ? <div className="num mt-0.5 text-xs text-tx3">{r.repoKey || r.repo_key}</div> : null}
                  </div>
                  {r.last_scan_status ? <span className="num text-xs text-tx3">last scan {r.last_scan_status}</span> : null}
                  <span className="set-chip num bg-sf3 text-tx2">{r.unresolvedFindings ?? r.unresolved_count ?? 0} open</span>
                </div>
              ))}
            </section>
          ) : null}
        </div>
      </div>
    </div>
  )
}
