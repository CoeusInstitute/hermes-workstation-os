import { AlertTriangle, Check, Clock, ExternalLink, KeyRound, Link2, Loader2, RefreshCw, ShieldAlert, ShieldCheck, SkipForward } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTabs } from '../viewport/useTabs'
import { ipcMessage } from '../ui/ipcMessage'

export interface ConnectionEnvField {
  name: string
  required?: boolean
  secret?: boolean
  default?: string
  prompt?: string | null
}

export interface ConnectionLaunchSpec {
  kind: 'remote' | 'stdio'
  target: string
  env?: string[] | null
  cwd?: string | null
  previous_target?: string | null
}

export interface ConnectionScanSpec {
  status: 'passed' | 'warnings' | 'failed'
  summary: string
}

export interface ConnectionTargetRow {
  name: string
  kind: 'connector' | 'mcp' | 'plugin' | 'skill' | string
  action: string
  state: 'pending' | 'initiated' | 'connected' | 'skipped' | 'failed' | 'expired' | 'not_connected' | string
  resolved?: boolean
  detail?: string | null
  instructions?: string | null
  connect_url?: string | null
  alias?: string | null
  display?: string | null
  description?: string | null
  tier?: string | null
  required_env?: ConnectionEnvField[] | null
  launch?: ConnectionLaunchSpec | null
  scan?: ConnectionScanSpec | null
  tool_count?: number | null
  missing_env?: string[] | null
}

export interface ConnectionRequestState {
  opId: string
  seq: number
  deadlineAt: number
  timeoutSeconds: number
  targets: ConnectionTargetRow[]
  display?: { suggested?: string[] } | null
  settled?: boolean
  settledBy?: string | null
}

const STATE_TONE: Record<string, string> = {
  connected: 'text-ps',
  pending: 'text-ac',
  initiated: 'text-ac',
  skipped: 'text-tx3',
  failed: 'text-rk',
  expired: 'text-ng'
}

const isResolvedState = (t: ConnectionTargetRow) =>
  t.resolved === true || t.state === 'connected' || t.state === 'skipped' || t.state === 'failed' || t.state === 'expired'

/** Native glass card for `connection.request` (`manage_connections` / `manage_catalog`), replacing the Desktop fallback. */
export function ConnectionCard({
  sessionId,
  request,
  onUpdated
}: {
  sessionId: string
  request: ConnectionRequestState
  onUpdated?(snapshot: Partial<ConnectionRequestState> & { settled?: boolean }): void
}) {
  const [envValues, setEnvValues] = useState<Record<string, Record<string, string>>>(() => {
    const init: Record<string, Record<string, string>> = {}
    for (const t of request.targets) {
      if (!t.required_env?.length) continue
      init[t.name] = Object.fromEntries(t.required_env.map(f => [f.name, f.default ?? '']))
    }
    return init
  })
  const [busy, setBusy] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000))
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  // Merge any new `required_env` defaults arriving on subsequent `connection.update` frames without clobbering typed input.
  useEffect(() => {
    setEnvValues(prev => {
      let changed = false
      const next = { ...prev }
      for (const t of request.targets) {
        if (!t.required_env?.length) continue
        const existing = next[t.name] ?? {}
        let rowChanged = false
        const merged = { ...existing }
        for (const f of t.required_env) {
          if (!(f.name in merged)) { merged[f.name] = f.default ?? ''; rowChanged = true }
        }
        if (rowChanged) { next[t.name] = merged; changed = true }
      }
      return changed ? next : prev
    })
  }, [request.targets])

  useEffect(() => {
    if (!request.deadlineAt || request.settled) return
    const timer = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [request.deadlineAt, request.settled])

  const owner = { type: 'session', session_id: sessionId }
  const remainingSec = request.deadlineAt > 0 ? Math.max(0, Math.round(request.deadlineAt - nowSec)) : null
  const remainingLabel = remainingSec === null ? null
    : remainingSec >= 60 ? `${Math.floor(remainingSec / 60)}m ${remainingSec % 60}s` : `${remainingSec}s`

  const respondTarget = async (target: ConnectionTargetRow, status: 'approved' | 'skipped') => {
    setBusy(`${target.name}:${status}`)
    setError(null)
    try {
      const env = status === 'approved' && target.required_env?.length ? envValues[target.name] ?? {} : undefined
      if (status === 'approved' && target.required_env?.length) {
        const missing = target.required_env.filter(f => f.required && !(env?.[f.name] ?? '').trim())
        if (missing.length > 0) {
          setError(`Enter required ${missing.map(m => m.name).join(', ')} before approving.`)
          setBusy(null)
          return
        }
      }
      await window.gw.request('connection.respond', {
        owner,
        op_id: request.opId,
        result: {
          targets: [{ name: target.name, status, ...(env ? { env } : {}) }]
        }
      })
    } catch (err) {
      if (alive.current) setError(`Could not send decision: ${ipcMessage(err)}`)
    } finally {
      if (alive.current) setBusy(null)
    }
  }

  const continueWithout = async () => {
    setBusy('continue')
    setError(null)
    try {
      await window.gw.request('connection.respond', {
        owner,
        op_id: request.opId,
        result: { settled_by: 'continue' }
      })
    } catch (err) {
      if (alive.current) setError(`Could not continue: ${ipcMessage(err)}`)
    } finally {
      if (alive.current) setBusy(null)
    }
  }

  const wakeAndRefresh = async () => {
    setChecking(true)
    setError(null)
    try {
      await window.gw.request('connectors.operation.wake', { owner, op_id: request.opId }).catch(() => {})
      const snap = await window.gw.request<Record<string, any>>('connectors.operation.status', { owner, op_id: request.opId })
      if (!alive.current) return
      if (snap && typeof snap === 'object') {
        onUpdated?.({
          seq: typeof snap.seq === 'number' ? snap.seq : request.seq,
          deadlineAt: typeof snap.deadline_at === 'number' ? snap.deadline_at : request.deadlineAt,
          targets: Array.isArray(snap.targets) ? snap.targets : request.targets,
          settled: snap.settled === true,
          settledBy: typeof snap.settled_by === 'string' ? snap.settled_by : null
        })
      }
    } catch (err) {
      if (alive.current) setError(`Status check failed: ${ipcMessage(err)}`)
    } finally {
      if (alive.current) setChecking(false)
    }
  }

  const openAuthUrl = (url: string) => {
    if (/^https?:\/\//i.test(url)) useTabs.getState().openWeb(url, false, true, undefined, 'work')
  }

  const hasBrowserAuth = request.targets.some(t => Boolean(t.connect_url && /^https?:\/\//i.test(t.connect_url)) && !isResolvedState(t))
  const pendingCount = request.targets.filter(t => !isResolvedState(t)).length

  return (
    <div className="alert-ring mx-3 mb-2" data-prompt="connection_request">
      <div className="card max-h-[56vh] space-y-2.5 overflow-y-auto p-3" role="group" aria-label="Connect apps and tools">
        <div className="flex flex-wrap items-center gap-2">
          <Link2 size={14} strokeWidth={1.6} className="shrink-0 text-ac" />
          <span className="text-sm font-medium text-tx">
            {request.display ? 'Connect apps' : `Hermes requests ${request.targets.length === 1 ? 'a connection' : `${request.targets.length} connections`}`}
          </span>
          <span className="flex-1" />
          {remainingLabel ? (
            <span className="num flex items-center gap-1 text-xs text-tx3" title="Time remaining before this request expires">
              <Clock size={12} strokeWidth={1.5} />{remainingLabel}
            </span>
          ) : null}
          {hasBrowserAuth ? (
            <button type="button" className="btn btn-quiet !h-6 text-xs" disabled={checking} title="Poll Hermes now after finishing sign-in in the browser" onClick={() => void wakeAndRefresh()}>
              <RefreshCw size={12} strokeWidth={1.5} className={checking ? 'animate-spin' : ''} />
              {checking ? 'Checking…' : 'Check status'}
            </button>
          ) : null}
        </div>

        {request.targets.length === 0 && request.display?.suggested?.length ? (
          <p className="text-xs text-tx2">
            Suggested apps: {request.display.suggested.join(', ')}. Use Capabilities or continue in chat.
          </p>
        ) : null}

        <div className="space-y-2">
          {request.targets.map(target => {
            const resolved = isResolvedState(target)
            const title = target.display || target.name
            const fields = target.required_env ?? []
            const rowBusy = busy !== null
            return (
              <div key={`${target.kind}:${target.name}`} className="space-y-2 rounded-md border border-ln/80 bg-sunk/40 p-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-tx">{title}</span>
                  {target.alias ? <span className="num rounded bg-sf2 px-1.5 py-0.5 text-xs text-tx2">{target.alias}</span> : null}
                  <span className="rounded bg-sf2 px-1.5 py-0.5 text-xs text-tx3">{target.kind} · {target.action}</span>
                  {target.tier ? <span className="rounded bg-sf2 px-1.5 py-0.5 text-xs text-tx3">{target.tier}</span> : null}
                  <span className="flex-1" />
                  <span className={`num text-xs font-medium ${STATE_TONE[target.state] ?? 'text-tx2'}`}>{target.state}</span>
                </div>

                {target.description ? <p className="text-xs text-tx2">{target.description}</p> : null}
                {target.instructions ? <p className="text-xs text-tx2">{target.instructions}</p> : null}
                {target.detail ? <p className="text-xs text-tx3">{target.detail}</p> : null}

                {target.launch ? (
                  <div className="rounded bg-bg2/80 px-2 py-1.5 text-xs text-tx2">
                    <div className="num break-all text-tx">
                      <span className="mr-1.5 text-tx3">{target.launch.kind}:</span>{target.launch.target}
                    </div>
                    {target.launch.previous_target ? (
                      <div className="num mt-0.5 break-all text-tx3">replaces: {target.launch.previous_target}</div>
                    ) : null}
                    {target.launch.cwd ? <div className="num mt-0.5 text-tx3">cwd: {target.launch.cwd}</div> : null}
                  </div>
                ) : null}

                {target.scan ? (
                  <div className={`flex items-center gap-1.5 text-xs ${target.scan.status === 'passed' ? 'text-ps' : target.scan.status === 'failed' ? 'text-rk' : 'text-ng'}`}>
                    {target.scan.status === 'passed' ? <ShieldCheck size={13} strokeWidth={1.6} /> : target.scan.status === 'failed' ? <ShieldAlert size={13} strokeWidth={1.6} /> : <AlertTriangle size={13} strokeWidth={1.6} />}
                    <span>Scan {target.scan.status}: {target.scan.summary}</span>
                  </div>
                ) : null}

                {!resolved && fields.length > 0 ? (
                  <div className="space-y-1.5 pt-1">
                    {fields.map(field => (
                      <label key={field.name} className="block space-y-1">
                        <span className="flex items-center gap-1.5 text-xs text-tx2">
                          <KeyRound size={12} strokeWidth={1.5} className="text-tx3" />
                          <span className="num">{field.name}</span>
                          {field.required ? <span className="text-ac">required</span> : <span className="text-tx3">optional</span>}
                        </span>
                        <input
                          type={field.secret ? 'password' : 'text'}
                          autoComplete="off"
                          className="input h-7 w-full text-xs"
                          placeholder={field.prompt || `Enter ${field.name}`}
                          value={envValues[target.name]?.[field.name] ?? ''}
                          onChange={e => setEnvValues(prev => ({
                            ...prev,
                            [target.name]: { ...(prev[target.name] ?? {}), [field.name]: e.target.value }
                          }))}
                        />
                      </label>
                    ))}
                  </div>
                ) : null}

                {!resolved ? (() => {
                  const safeAuthUrl = target.connect_url && /^https?:\/\//i.test(target.connect_url) ? target.connect_url : null
                  return (
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {safeAuthUrl ? (
                        <button type="button" className="btn btn-primary !h-7 text-xs" disabled={rowBusy} onClick={() => openAuthUrl(safeAuthUrl)}>
                          <ExternalLink size={12} strokeWidth={1.6} />Connect in Canvas
                        </button>
                      ) : null}
                      {fields.length > 0 || !safeAuthUrl ? (
                        <button type="button" className={`btn ${safeAuthUrl ? 'btn-secondary' : 'btn-primary'} !h-7 text-xs`} disabled={rowBusy} onClick={() => void respondTarget(target, 'approved')}>
                          {busy === `${target.name}:approved` ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} strokeWidth={1.7} />}
                          Approve {target.action || 'connection'}
                        </button>
                      ) : null}
                      <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={rowBusy} onClick={() => void respondTarget(target, 'skipped')}>
                        <SkipForward size={12} strokeWidth={1.5} />Skip
                      </button>
                    </div>
                  )
                })() : null}
              </div>
            )
          })}
        </div>

        {error ? <p role="alert" className="text-xs text-rk">{error}</p> : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ln/60 pt-2">
          <span className="text-xs text-tx3">
            {pendingCount > 0 ? `${pendingCount} pending ${pendingCount === 1 ? 'item' : 'items'}` : 'Waiting for Hermes to continue'}
          </span>
          <button type="button" className="btn btn-secondary !h-7 text-xs" disabled={busy !== null} onClick={() => void continueWithout()}>
            {busy === 'continue' ? 'Continuing…' : 'Continue without connecting'}
          </button>
        </div>
      </div>
    </div>
  )
}
