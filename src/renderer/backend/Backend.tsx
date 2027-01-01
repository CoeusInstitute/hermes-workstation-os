import { Activity, ArrowUpCircle, FileText, Power, RefreshCw, Stethoscope, Wrench } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { OpsPulseSnapshot } from '../../main/opsPulse'
import type { BackendStatus, ConnStatus } from '../../shared/types'
import { useSessions } from '../sessions/useSessions'
import { openFile } from '../viewport/useTabs'
import { useMaintenance } from './Maintenance'
import { runWorkstationDoctor, updateTrackLabel, useOps, useRestartWatch } from './ops'
import { launchWorkstationUpdate, useWorkstationUpdate } from './workstationUpdate'

const ICON = { size: 14, strokeWidth: 1.5 } as const
const WORD: Record<ConnStatus['state'], string> = { ready: 'Connected', connecting: 'Connecting', reconnecting: 'Reconnecting', down: 'Gateway unavailable', incompatible: 'Not compatible' }
const dotOf = (state: ConnStatus['state']) => (state === 'ready' ? 'bg-ps' : state === 'connecting' || state === 'reconnecting' ? 'bg-ng' : 'bg-rk')
const tone = (status: string) => (status === 'ok' || status === 'connected' || status === 'running' ? 'bg-ps' : status ? 'bg-ng' : 'bg-n2')
const pretty = (name: string) => name.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())
const sinceText = (iso: string | null) => { const at = iso ? new Date(iso) : null; return at && !Number.isNaN(at.getTime()) ? at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : null }

const fmtBytesShort = (n: number) => (n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`)

/** Turns verbose gateway log lines (with hex IDs and key=value dumps) into scannable single-line summaries; full text remains in hover title. */
export function formatBackendLogLine(raw: string): { time: string; summary: string; meta: string; raw: string } {
  const m = raw.match(/^(\d{2}:\d{2}:\d{2})\s+(.*)$/)
  const time = m ? m[1] : ''
  const rest = (m ? m[2] : raw).trim()
  const platform = rest.match(/platform=([\w-]+)/)?.[1]
  const msgLen = rest.match(/msg_len=(\d+)/)?.[1]
  if (/^inbound message:/i.test(rest)) {
    const bits = [platform, msgLen ? fmtBytesShort(Number(msgLen)) : ''].filter(Boolean).join(' · ')
    return { time, summary: 'Inbound message', meta: bits, raw }
  }
  if (/^response ready:/i.test(rest)) {
    return { time, summary: 'Response ready', meta: platform ?? '', raw }
  }
  if (/^outbound message:/i.test(rest)) {
    const bits = [platform, msgLen ? fmtBytesShort(Number(msgLen)) : ''].filter(Boolean).join(' · ')
    return { time, summary: 'Outbound message', meta: bits, raw }
  }
  return { time, summary: rest, meta: '', raw }
}

/** The backend at a glance, with the controls native Desktop keeps in its gateway popover: reconnect, restart, the log,
 *  and the way into Maintenance. Everything shown is read when the popover opens and again whenever the gateway reports. */
export function BackendPanel({ close, conn }: { close(): void; conn: ConnStatus }) {
  const [status, setStatus] = useState<BackendStatus | null>(null)
  const [pulse, setPulse] = useState<OpsPulseSnapshot | null>(null)
  const [asking, setAsking] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [confirmWsDraft, setConfirmWsDraft] = useState(false)
  const run = useOps(s => s.run)
  const updateInfo = useOps(s => s.updateInfo)
  const updateCheckFailed = useOps(s => s.updateCheckFailed)
  const wsUpdate = useWorkstationUpdate(s => s.info)
  const wsChecking = useWorkstationUpdate(s => s.checking)
  const wsError = useWorkstationUpdate(s => s.error)
  const checkWs = useWorkstationUpdate(s => s.check)
  const triggerWsUpdate = (force = false) => {
    const out = launchWorkstationUpdate({ force })
    if (out === 'confirm-draft') { setConfirmWsDraft(true); return }
    setConfirmWsDraft(false)
    close()
  }
  const checkingUpdate = useOps(s => s.checkingUpdate)
  const updateMessage = useOps(s => s.updateMessage)
  const driftNotice = useOps(s => s.driftNotice)
  const gate = useOps(s => s.gate)
  const checkUpdates = useOps(s => s.checkUpdates)
  const restartingGw = useOps(s => s.restartingGw)
  const setRestartingGw = useOps(s => s.setRestartingGw)
  const working = useSessions(s => s.rows.filter(r => r.running).length)
  const restarting = restartingGw || (run?.id === 'restart' && run.running)

  useRestartWatch(restartingGw, conn.state, () => { setRestartingGw(false); setNote('Gateway restarted.') },
    () => { setRestartingGw(false); setNote('The connection never dropped, so the restart may not have happened. Open the log to see.') })

  useEffect(() => {
    let live = true
    const load = () => {
      void window.ops.status().then(next => { if (live) setStatus(next) }).catch(() => {})
      void window.ops.pulse?.().then(next => { if (live) setPulse(next) }).catch(() => {})
    }
    load()
    const off = window.gw.onEvent(ev => { if (ev.type === 'message.complete' || ev.type === 'sessions.changed' || ev.type === 'gateway.ready') load() })
    return () => { live = false; off() }
  }, [conn.state, restarting])

  const reconnect = () => void window.ops.reconnect().then(done => setNote(done ? 'Reconnecting to the gateway.' : 'There is no connection to drop; the window is already trying to connect.')).catch(() => {})
  const restart = () => {
    if (restarting) return
    setAsking(false); setRestartingGw(true); setNote('Restarting Hermes gateway...')
    void window.ops.gatewayRestart().catch(err => {
      const msg = String((err as Error)?.message ?? err)
      if (!/fetch failed|abort|reset|socket|ECONN/i.test(msg)) { setRestartingGw(false); setNote(`Restart failed: ${msg}`) }
    })
  }
  const up = sinceText(status?.since ?? null)
  const iconButton = 'icon-btn !h-7 !w-7 text-tx2 hover:text-tx'
  const compEntries = status ? Object.entries(status.components) : []
  const allHealthy = compEntries.length > 0 && compEntries.every(([, v]) => v === 'ok' || v === 'connected' || v === 'running')
  const diskPct = status && status.diskUsedPercent !== null ? Math.round(status.diskUsedPercent) : null
  const diskTone = diskPct !== null ? (diskPct >= 90 ? 'bg-rk' : diskPct >= 80 ? 'bg-ng' : 'bg-ps') : 'bg-ps'
  const parsedLog = status?.log.length ? status.log.slice(-8).map(formatBackendLogLine) : []

  return (
    <div className="space-y-2.5 p-2 text-sm" data-backend-panel>
      {/* Status Hero */}
      <div className="space-y-1 px-1">
        <div className="flex items-center gap-2">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${dotOf(conn.state)}`} />
          <span className="text-sm font-semibold text-tx">{WORD[conn.state]}</span>
          <span className={`set-chip ${working > 0 ? 'bg-ac/15 text-ac' : 'bg-sf2 text-tx2'}`}>
            {working === 0 ? 'Idle' : `${working} working`}
          </span>
          <span className="flex-1" />
          <button type="button" className={iconButton} aria-label="Reconnect" title="Drop the connection to the gateway and connect again. Nothing that is running is interrupted." onClick={reconnect}><RefreshCw {...ICON} /></button>
          <button type="button" className={`${iconButton} icon-btn-close`} aria-label="Restart gateway" title={restarting ? 'The gateway is restarting. This works again once it is back.' : 'Restart the Hermes gateway. It asks first, and interrupts every working session.'} disabled={restarting} onClick={() => setAsking(true)}><Power {...ICON} /></button>
        </div>
        <p className="num text-xs text-tx2" title={status?.sha ? `Commit ${status.sha}` : undefined}>
          {status?.version ? `Hermes ${status.version}` : 'Hermes'}
          {up ? ` · up since ${up}` : ''}
          {status?.sha ? <span className="text-tx3"> · {status.sha.slice(0, 8)}</span> : null}
        </p>
      </div>

      {conn.detail && conn.state !== 'ready' ? <p className="rounded-md border border-ng/40 bg-ng/10 px-2.5 py-1.5 text-xs leading-5 text-tx">{conn.detail}</p> : null}
      {asking ? (
        <div className="float-card rounded-lg px-3 py-2.5 text-xs leading-5 text-tx2" role="alertdialog" aria-label="Restart the gateway">
          <p className="text-tx">
            Restart the Hermes gateway?{' '}
            {working > 0 ? <span className="text-ng">{working} {working === 1 ? 'session is' : 'sessions are'} working and will be interrupted, in this window and in any other.</span> : 'Nothing is working right now.'}
            {' '}Scheduled jobs that are running stop too. The window reconnects by itself.
          </p>
          <div className="mt-2.5 flex justify-end gap-2">
            <button type="button" className="btn btn-secondary !h-7 text-xs" autoFocus onClick={() => setAsking(false)}>Keep running</button>
            <button type="button" className="btn btn-danger !h-7 text-xs" onClick={restart}>Restart gateway</button>
          </div>
        </div>
      ) : null}
      {restarting ? <p className="px-1 text-xs text-tx2" role="status">Restarting the gateway. {run?.lines.at(-1) ?? ''}</p> : null}
      {run?.id === 'restart' && !run.running && run.code !== 0 ? <p className="px-1 text-xs text-rk" role="alert">{run.code === null ? 'The restart was stopped' : `The restart ended with exit code ${run.code}`}{run.lines.at(-1) ? `: ${run.lines.at(-1)}` : '.'}</p> : null}
      {note ? <p className="px-1 text-xs text-tx2" role="status">{note}</p> : null}

      {/* System Health & Disk */}
      {status ? (
        <div className="float-well space-y-2 rounded-lg p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="label !text-tx2">Services</span>
            <span className={`set-chip ${allHealthy ? 'bg-ps/15 text-ps' : 'bg-ng/15 text-ng'}`}>
              {allHealthy ? `All ok (${compEntries.length}/${compEntries.length})` : 'Check services'}
            </span>
          </div>
          {compEntries.length > 0 ? (
            <div className="grid grid-cols-2 gap-1.5 text-xs">
              {compEntries.map(([name, value]) => (
                <div key={name} className="flex items-center gap-1.5 rounded bg-bg2 px-2 py-1 text-tx">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${tone(value)}`} />
                  <span className="truncate">{pretty(name)}</span>
                  <span className="ml-auto text-tx2">{value}</span>
                </div>
              ))}
            </div>
          ) : null}
          {diskPct !== null ? (
            <div className="flex items-center gap-2.5 pt-0.5 text-xs">
              <span className="shrink-0 text-tx2">Disk</span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-bg2">
                <div className={`h-full rounded-full ${diskTone}`} style={{ width: `${Math.min(100, Math.max(2, diskPct))}%` }} />
              </div>
              <span className="num shrink-0 text-tx">{diskPct}%</span>
            </div>
          ) : null}
        </div>
      ) : <p className="px-1 text-xs text-tx2">{conn.state === 'ready' ? 'Reading the gateway…' : 'The gateway is not answering, so there is nothing to read from it.'}</p>}

      {/* Updates & Drift */}
      <div className="float-card flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs">
        <ArrowUpCircle size={14} strokeWidth={1.6} className={updateInfo?.update_available ? 'shrink-0 text-ac' : 'shrink-0 text-tx2'} />
        <div className="min-w-0 flex-1">
          <div className="font-medium text-tx">
            {gate ? 'Update waits for Hermes' : updateCheckFailed ? 'Update check failed' : updateInfo?.can_apply === false ? 'Externally managed' : updateInfo?.rollback_to ? 'Older release selected' : updateInfo?.held ? 'Holding current build' : updateInfo?.update_available ? 'Hermes update available' : updateInfo ? 'Hermes is up to date' : 'Updates'}
          </div>
          <div
            className="num truncate text-tx2"
            title={`${updateInfo?.update_available ? 'Installed ' : ''}${updateInfo?.current_version || status?.version || ''}${updateTrackLabel(updateInfo) ? ` · ${updateTrackLabel(updateInfo)}` : ''}${typeof updateInfo?.behind === 'number' && updateInfo.behind > 0 ? ` · ${updateInfo.behind} behind` : updateInfo?.update_available && updateInfo?.behind === -1 ? ' · newer commits ready' : ''}`}
          >
            {updateInfo?.update_available ? 'Installed ' : ''}{updateInfo?.current_version || status?.version || 'Checking...'}
            {updateTrackLabel(updateInfo) ? ` · ${updateTrackLabel(updateInfo)}` : ''}
            {typeof updateInfo?.behind === 'number' && updateInfo.behind > 0 ? ` · ${updateInfo.behind} behind` : updateInfo?.update_available && updateInfo?.behind === -1 ? ' · newer commits ready' : ''}
          </div>
        </div>
        <button type="button" className="btn btn-secondary !h-6 !px-2 text-xs" title={checkingUpdate ? 'Checking for a newer Hermes' : 'Check whether a newer Hermes is available. Nothing is changed.'} disabled={checkingUpdate} onClick={() => void checkUpdates(true)}>
          {checkingUpdate ? 'Checking...' : 'Check'}
        </button>
        {updateInfo?.update_available && updateInfo?.can_apply && !updateCheckFailed ? (
          <button type="button" className="btn btn-secondary !h-6 !px-2 text-xs !text-ac" title="Open Maintenance to update Hermes. Nothing starts until you confirm." onClick={() => { close(); useMaintenance.getState().setOpen(true) }}>
            Update...
          </button>
        ) : <button type="button" className="btn btn-secondary !h-6 !px-2 text-xs" onClick={() => { close(); useMaintenance.getState().setOpen(true) }}>Options</button>}
      </div>

      <div className="float-card flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs">
        <ArrowUpCircle size={14} strokeWidth={1.6} className={wsUpdate?.updateAvailable ? 'shrink-0 text-ac' : 'shrink-0 text-tx2'} />
        <div className="min-w-0 flex-1">
          <div className="font-medium text-tx">
            {wsError ? 'Workstation check failed' : wsUpdate?.updateAvailable ? 'Workstation UI update available' : wsUpdate ? 'Workstation UI is up to date' : 'Hermes-Workstation UI'}
          </div>
          <div className="num truncate text-tx2">
            {wsUpdate ? `v${wsUpdate.currentVersion}${wsUpdate.latestVersion && wsUpdate.updateAvailable ? ` -> v${wsUpdate.latestVersion}` : ''}${wsUpdate.latestCommitSha ? ` · ${wsUpdate.latestCommitSha.slice(0, 7)}` : ''}` : 'Check GitHub or open update session'}
          </div>
        </div>
        <button type="button" className="btn btn-secondary !h-6 !px-2 text-xs" title={wsChecking ? 'Checking GitHub for a newer Hermes-Workstation build' : 'Check GitHub for a newer Hermes-Workstation UI release. Nothing is changed.'} disabled={wsChecking} onClick={() => void checkWs()}>
          {wsChecking ? 'Checking...' : 'Check'}
        </button>
        <button type="button" className={`btn !h-6 !px-2 text-xs ${wsUpdate?.updateAvailable ? 'btn-primary' : 'btn-secondary'}`} title="Open a new session prefilled with Hermes-Workstation update instructions (not sent automatically)" onClick={() => triggerWsUpdate(false)}>
          Update
        </button>
      </div>
      {wsError ? <p className="px-1 text-xs text-rk" role="status">{wsError}</p> : null}
      {confirmWsDraft ? (
        <div className="float-card rounded-lg p-2.5 text-xs text-tx2" role="alertdialog" aria-label="Replace new session draft">
          <p className="text-tx">Your New Session tab already has an unsent draft. Replace it with the Hermes-Workstation update prompt?</p>
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" className="btn btn-secondary !h-6 text-xs" onClick={() => setConfirmWsDraft(false)}>Keep draft</button>
            <button type="button" className="btn btn-primary !h-6 text-xs" onClick={() => triggerWsUpdate(true)}>Replace draft</button>
          </div>
        </div>
      ) : null}

      {driftNotice ? (
        <div className="float-card-ng flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs" data-workstation-drift>
          <Stethoscope size={14} strokeWidth={1.6} className="shrink-0 text-ng" />
          <div className="min-w-0 flex-1">
            <div className="font-medium text-tx">Different Hermes versions</div>
            <div className="num truncate text-tx2">Yours is {driftNotice.toSha?.slice(0, 8)}, this build was made with {driftNotice.clientSha?.slice(0, 8)}</div>
          </div>
          <button type="button" className="btn btn-primary !h-6 whitespace-nowrap !px-2 text-xs" onClick={() => { close(); void runWorkstationDoctor(driftNotice) }}>
            Run Doctor
          </button>
        </div>
      ) : null}
      {updateMessage ? <p className={`px-1 text-xs ${updateMessage.ok ? 'text-ps' : 'text-rk'}`} role="status">{updateMessage.text}</p> : null}

      {/* Recent Activity */}
      {status ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="label !text-tx2">Recent activity</span>
            <button type="button" className="btn btn-quiet !h-6 !px-2 text-xs text-tx2 hover:text-tx" title={status.logPath} onClick={() => { close(); openFile(status.logPath) }}>
              <FileText size={12} strokeWidth={1.6} />Open log
            </button>
          </div>
          <div className="float-well max-h-36 space-y-1 overflow-y-auto rounded-lg px-2.5 py-2 pb-2.5 text-xs" data-backend-log>
            {parsedLog.length === 0 ? (
              <p className="text-tx2">Nothing logged yet.</p>
            ) : parsedLog.map((entry, idx) => (
              <div key={`${entry.time}-${idx}`} className="flex items-baseline gap-2 leading-5" title={entry.raw}>
                {entry.time ? <span className="num shrink-0 text-tx3">{entry.time}</span> : null}
                <span className="min-w-0 flex-1 truncate text-tx">{entry.summary}</span>
                {entry.meta ? <span className="num shrink-0 text-tx2">{entry.meta}</span> : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Messaging Platforms & Ops Pulse */}
      {status?.platforms.length || pulse ? (
        <div className="float-well space-y-1.5 rounded-lg px-2.5 py-2 text-xs">
          {status?.platforms.length ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="label !text-tx2">Platforms</span>
              {status.platforms.map(p => (
                <span key={p.name} className="inline-flex items-center gap-1.5 text-tx">
                  <span className={`h-1.5 w-1.5 rounded-full ${p.attention ? 'bg-ng' : tone(p.state)}`} />
                  {pretty(p.name)} <span className="text-tx2">{p.state}</span>
                </span>
              ))}
            </div>
          ) : null}
          {pulse ? (
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1" data-ops-pulse>
              <span className="inline-flex items-center gap-1.5 font-medium text-tx">
                <Activity size={12} strokeWidth={1.6} className="text-ac" />Ops Pulse
              </span>
              <span className="num text-tx2" title="Coalesced TTL cache hits across backend, plugins, graph, and Model Lab">
                {pulse.hitRatePct}% cache ({pulse.totalHits} {pulse.totalHits === 1 ? 'hit' : 'hits'}{pulse.coalesced > 0 ? ` · ${pulse.coalesced} coalesced` : ''})
              </span>
              {pulse.voice?.lastTranscribeMs !== undefined ? (
                <span className={`num ${pulse.voice.slowCpuFallback ? 'text-ng' : 'text-ps'}`} title={pulse.voice.slowCpuFallback ? 'Local speech took longer than expected for this engine' : 'Last speech transcription latency'}>
                  STT {pulse.voice.lastTranscribeMs}ms{pulse.voice.slowCpuFallback ? ' (slow)' : ''}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="divider" />
      <button type="button" role="menuitem" className="menu-item !py-2" onClick={() => { close(); useMaintenance.getState().setOpen(true) }}>
        <Wrench {...ICON} className="shrink-0 text-tx2" />
        <span className="font-medium text-tx">Maintenance</span>
        <span className="ml-auto flex items-center gap-1">
          {['doctor', 'audit', 'backup', 'update'].map(tag => (
            <span key={tag} className="rounded bg-sf2 px-1.5 py-0.5 text-xs text-tx2">{tag}</span>
          ))}
        </span>
      </button>
    </div>
  )
}
