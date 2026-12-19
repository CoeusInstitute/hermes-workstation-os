import { Activity, ArrowUpCircle, FileText, Power, RefreshCw, Wrench } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { OpsPulseSnapshot } from '../../main/opsPulse'
import type { BackendStatus, ConnStatus } from '../../shared/types'
import { useSessions } from '../sessions/useSessions'
import { openFile } from '../viewport/useTabs'
import { useMaintenance } from './Maintenance'
import { updateTrackLabel, useOps, useRestartWatch } from './ops'
import { launchWorkstationUpdate, useWorkstationUpdate } from './workstationUpdate'

const ICON = { size: 14, strokeWidth: 1.5 } as const
const WORD: Record<ConnStatus['state'], string> = { ready: 'Connected', connecting: 'Connecting', reconnecting: 'Reconnecting', down: 'Gateway unavailable', incompatible: 'Not compatible' }
const dotOf = (state: ConnStatus['state']) => (state === 'ready' ? 'bg-ps' : state === 'connecting' || state === 'reconnecting' ? 'bg-ng' : 'bg-rk')
const tone = (status: string) => (status === 'ok' || status === 'connected' || status === 'running' ? 'bg-ps' : status ? 'bg-ng' : 'bg-n2')
const pretty = (name: string) => name.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())
const sinceText = (iso: string | null) => { const at = iso ? new Date(iso) : null; return at && !Number.isNaN(at.getTime()) ? at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : null }

/** The backend at a glance, with the controls native Desktop keeps in its gateway popover: reconnect, restart, the log,
 *  and the way into Maintenance. Everything shown is read when the popover opens and again whenever the gateway reports. */
export function BackendPanel({ close, conn }: { close(): void; conn: ConnStatus }) {
  const [status, setStatus] = useState<BackendStatus | null>(null)
  const [pulse, setPulse] = useState<OpsPulseSnapshot | null>(null)
  const [asking, setAsking] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [confirmWsDraft, setConfirmWsDraft] = useState(false)
  const run = useOps(s => s.run)
  const start = useOps(s => s.start)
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
    // No timer: the picture is redrawn when something happened (a turn ended, the list changed, the connection moved).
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
  const iconButton = 'icon-btn !h-7 !w-7'

  return (
    <div className="p-1 text-sm" data-backend-panel>
      <div className="flex items-center gap-2 px-2 py-1.5">
        <span className={`h-2 w-2 shrink-0 rounded-full ${dotOf(conn.state)}`} />
        <span className="font-medium text-tx">{WORD[conn.state]}</span>
        <span className="flex-1" />
        <button type="button" className={iconButton} aria-label="Reconnect" title="Drop the connection to the gateway and connect again. Nothing that is running is interrupted." onClick={reconnect}><RefreshCw {...ICON} /></button>
        <button type="button" className={`${iconButton} icon-btn-close`} aria-label="Restart gateway" title={restarting ? 'The gateway is restarting. This works again once it is back.' : 'Restart the Hermes gateway. It asks first, and interrupts every working session.'} disabled={restarting} onClick={() => setAsking(true)}><Power {...ICON} /></button>
      </div>
      <p className="num px-2 pb-1.5 text-xs leading-5 text-tx2">
        {status?.version ? `Hermes ${status.version}` : 'Hermes'}{status?.sha ? ` · ${status.sha.slice(0, 8)}` : ''}
        {status?.state ? ` · ${status.state}` : ''}{up ? ` since ${up}` : ''}
        {' · '}{working === 0 ? 'no session working' : `${working} ${working === 1 ? 'session' : 'sessions'} working`}
      </p>
      {conn.detail && conn.state !== 'ready' ? <p className="px-2 pb-1.5 text-xs leading-5 text-ng">{conn.detail}</p> : null}
      {asking ? (
        <div className="plate mx-1 mb-1.5 rounded-lg px-3 py-2.5 text-xs leading-5 text-tx2" role="alertdialog" aria-label="Restart the gateway">
          <p>
            Restart the Hermes gateway?{' '}
            {working > 0 ? <span className="text-ng">{working} {working === 1 ? 'session is' : 'sessions are'} working and will be interrupted, in this window and in any other.</span> : 'Nothing is working right now.'}
            {' '}Scheduled jobs that are running stop too. The window reconnects by itself.
          </p>
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" className="btn btn-quiet" autoFocus onClick={() => setAsking(false)}>Keep running</button>
            <button type="button" className="btn" onClick={restart}>Restart gateway</button>
          </div>
        </div>
      ) : null}
      {restarting ? <p className="px-2 pb-1.5 text-xs text-tx2" role="status">Restarting the gateway. {run?.lines.at(-1) ?? ''}</p> : null}
      {run?.id === 'restart' && !run.running && run.code !== 0 ? <p className="px-2 pb-1.5 text-xs text-rk" role="alert">{run.code === null ? 'The restart was stopped' : `The restart ended with exit code ${run.code}`}{run.lines.at(-1) ? `: ${run.lines.at(-1)}` : '.'}</p> : null}
      {note ? <p className="px-2 pb-1.5 text-xs text-tx2" role="status">{note}</p> : null}

      <div className="mx-1 mb-1.5 flex items-center gap-2 rounded-lg bg-bg3/80 px-2.5 py-2 text-xs">
        <ArrowUpCircle size={14} strokeWidth={1.5} className={updateInfo?.update_available ? 'shrink-0 text-ac' : 'shrink-0 text-tx3'} />
        <div className="min-w-0 flex-1">
          <div className="font-medium text-tx">
            {updateCheckFailed ? 'Update check failed' : updateInfo?.can_apply === false ? 'Externally managed' : updateInfo?.rollback_to ? 'Older release selected' : updateInfo?.held ? 'Holding current build' : updateInfo?.update_available ? 'Hermes update available' : updateInfo ? 'Hermes is up to date' : 'Updates'}
          </div>
          <div className="num truncate text-tx3">
            {updateInfo?.current_version || status?.version || 'Checking...'}
            {updateTrackLabel(updateInfo) ? ` · ${updateTrackLabel(updateInfo)}` : ''}
            {typeof updateInfo?.behind === 'number' && updateInfo.behind > 0 ? ` · ${updateInfo.behind} behind` : ''}
          </div>
        </div>
        <button type="button" className="btn btn-quiet !h-6 text-xs" title={checkingUpdate ? 'Checking for a newer Hermes' : 'Check whether a newer Hermes is available. Nothing is changed.'} disabled={checkingUpdate} onClick={() => void checkUpdates(true)}>
          {checkingUpdate ? 'Checking...' : 'Check'}
        </button>
        {updateInfo?.update_available && updateInfo?.can_apply && !updateCheckFailed ? (
          <button type="button" className="btn btn-primary !h-6 text-xs" title="Open Maintenance to update Hermes. Nothing starts until you confirm." onClick={() => { close(); useMaintenance.getState().setOpen(true) }}>
            Update...
          </button>
        ) : <button type="button" className="btn btn-secondary !h-6 text-xs" onClick={() => { close(); useMaintenance.getState().setOpen(true) }}>Update options</button>}
      </div>
      {updateMessage ? <p className={`px-2 pb-1.5 text-xs ${updateMessage.ok ? 'text-ps' : 'text-rk'}`} role="status">{updateMessage.text}</p> : null}

      <div className="mx-1 mb-1.5 flex items-center gap-2 rounded-lg bg-bg3/80 px-2.5 py-2 text-xs">
        <ArrowUpCircle size={14} strokeWidth={1.5} className={wsUpdate?.updateAvailable ? 'shrink-0 text-ac' : 'shrink-0 text-tx3'} />
        <div className="min-w-0 flex-1">
          <div className="font-medium text-tx">
            {wsError ? 'Workstation check failed' : wsUpdate?.updateAvailable ? 'Workstation UI update available' : wsUpdate ? 'Workstation UI is up to date' : 'Hermes-Workstation UI'}
          </div>
          <div className="num truncate text-tx3">
            {wsUpdate ? `v${wsUpdate.currentVersion}${wsUpdate.latestVersion && wsUpdate.updateAvailable ? ` -> v${wsUpdate.latestVersion}` : ''}${wsUpdate.latestCommitSha ? ` · ${wsUpdate.latestCommitSha.slice(0, 7)}` : ''}` : 'Check GitHub or open update session'}
          </div>
        </div>
        <button type="button" className="btn btn-quiet !h-6 text-xs" title={wsChecking ? 'Checking GitHub for a newer Hermes-Workstation build' : 'Check GitHub for a newer Hermes-Workstation UI release. Nothing is changed.'} disabled={wsChecking} onClick={() => void checkWs()}>
          {wsChecking ? 'Checking...' : 'Check'}
        </button>
        <button type="button" className={`btn !h-6 text-xs ${wsUpdate?.updateAvailable ? 'btn-primary' : 'btn-secondary'}`} title="Open a new session prefilled with Hermes-Workstation update instructions (not sent automatically)" onClick={() => triggerWsUpdate(false)}>
          Update
        </button>
      </div>
      {wsError ? <p className="px-2 pb-1.5 text-xs text-rk" role="status">{wsError}</p> : null}
      {confirmWsDraft ? (
        <div className="plate mx-1 mb-1.5 rounded-lg p-2.5 text-xs text-tx2" role="alertdialog" aria-label="Replace new session draft">
          <p>Your New Session tab already has an unsent draft. Replace it with the Hermes-Workstation update prompt?</p>
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" className="btn btn-quiet !h-6 text-xs" onClick={() => setConfirmWsDraft(false)}>Keep draft</button>
            <button type="button" className="btn btn-primary !h-6 text-xs" onClick={() => triggerWsUpdate(true)}>Replace draft</button>
          </div>
        </div>
      ) : null}

      {status ? (
        <>
          <div className="divider my-1" />
          <div className="flex flex-wrap gap-x-4 gap-y-1 px-2 py-1.5 text-xs text-tx2">
            {Object.entries(status.components).map(([name, value]) => <span key={name} className="flex items-center gap-1.5"><span className={`h-1.5 w-1.5 rounded-full ${tone(value)}`} />{pretty(name)} {value}</span>)}
            {status.diskUsedPercent !== null ? <span className="num">Disk {Math.round(status.diskUsedPercent)}% used</span> : null}
          </div>
          <div className="flex items-center gap-2 px-2 pt-1.5">
            <span className="label flex-1">Recent activity</span>
            <button type="button" className="btn btn-quiet !h-6 !px-1.5 text-xs" title={status.logPath} onClick={() => { close(); openFile(status.logPath) }}><FileText size={12} strokeWidth={1.5} />Open the log</button>
          </div>
          <pre className="num mx-2 mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-sunk/60 p-2 text-xs leading-5 text-tx2" data-backend-log>{status.log.length ? status.log.join('\n') : 'Nothing logged yet.'}</pre>
          {status.platforms.length ? (
            <>
              <div className="label px-2 pt-2.5">Messaging platforms</div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 px-2 py-1.5 text-xs text-tx2">
                {status.platforms.map(p => <span key={p.name} className="flex items-center gap-1.5"><span className={`h-1.5 w-1.5 rounded-full ${p.attention ? 'bg-ng' : tone(p.state)}`} />{pretty(p.name)} {p.state}</span>)}
              </div>
            </>
          ) : null}
        </>
      ) : <p className="px-2 pb-1.5 text-xs text-tx3">{conn.state === 'ready' ? 'Reading the gateway' : 'The gateway is not answering, so there is nothing to read from it.'}</p>}
      {pulse ? (
        <div className="mx-1 my-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-bg3/70 px-2.5 py-1.5 text-xs text-tx2" data-ops-pulse>
          <span className="flex items-center gap-1.5 text-tx">
            <Activity size={12} strokeWidth={1.6} className="text-ac" />Ops Pulse
          </span>
          <span className="num text-tx3" title="Coalesced TTL cache hits across backend, plugins, graph, and Model Lab">
            {pulse.hitRatePct}% cache ({pulse.totalHits} hits{pulse.coalesced > 0 ? ` · ${pulse.coalesced} coalesced` : ''})
          </span>
          {pulse.voice?.lastTranscribeMs !== undefined ? (
            <span className={`num ${pulse.voice.slowCpuFallback ? 'text-ng' : 'text-ps'}`} title={pulse.voice.slowCpuFallback ? 'Local speech took >550 ms; check GPU CUDA availability' : 'Last speech transcription latency'}>
              STT {pulse.voice.lastTranscribeMs}ms{pulse.voice.slowCpuFallback ? ' (slow)' : ''}
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="divider my-1" />
      <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); useMaintenance.getState().setOpen(true) }}>
        <Wrench {...ICON} className="shrink-0 text-tx3" /><span className="flex-1">Maintenance</span><span className="text-xs text-tx3">doctor, audit, backup, update</span>
      </button>
    </div>
  )
}