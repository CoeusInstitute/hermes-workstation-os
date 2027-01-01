import { ArrowDownToLine, ArrowUpCircle, Copy, FolderOpen, GripHorizontal, ShieldCheck, Square, Stethoscope, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { UPDATE_CHANNELS, type BackendStatus, type OpId, type UpdateGateState, type UpdateTarget, type UpdateWork } from '../../shared/types'
import { FloatButtons } from '../ui/floatWindow'
import { keysOf, raiseFloat } from '../ui/host'
import { useModalDrag, useModalFocus, useScrimClose } from '../ui/Modal'
import { TerminalLoader } from '../ui/TerminalLoader'
import { useTwoClick } from '../ui/twoClick'
import { ipcMessage, OP_LABEL, updateTrackLabel, useOps, workLine } from './ops'
import { launchWorkstationUpdate, useWorkstationUpdate } from './workstationUpdate'

export const useMaintenance = create<{ open: boolean; setOpen(open: boolean): void }>(set => ({ open: false, setOpen: open => { if (open) raiseFloat('maintenance'); set({ open }) } }))

const ICON = { size: 14, strokeWidth: 1.5 } as const
// One width for every action in the right-hand column, so the column has two straight edges. The row's name says what runs.
const ACTION = 'btn w-24 justify-center'
const shortSha = (sha: string | null | undefined) => (sha ? sha.slice(0, 8) : '')

// What each operation is, in the words native Desktop uses where they are true of the command behind it.
const DIAGNOSTICS: Array<{ id: OpId; label: string; verb: string; description: string; tip: string; icon: React.ReactNode }> = [
  { id: 'doctor', label: 'Run doctor', verb: 'Run', description: 'Health-check the install, config, providers and tools. Takes about a minute.', tip: 'Run the Hermes doctor on this install. Takes about a minute.', icon: <Stethoscope {...ICON} /> },
  { id: 'audit', label: 'Security audit', verb: 'Run', description: 'Check installed packages, plugins and MCP servers against known vulnerabilities.', tip: 'Run the security audit on installed packages, plugins and MCP servers', icon: <ShieldCheck {...ICON} /> },
  { id: 'backup', label: 'Create backup', verb: 'Create', description: 'Zip config, memories, skills and sessions into the backups folder of the Hermes home.', tip: 'Create a backup zip in the backups folder of the Hermes home', icon: <ArrowDownToLine {...ICON} /> }
]
const CHANNEL_TEXT = {
  main: 'Main follows every commit merged into main. It does not combine unmerged branches.',
  canary: 'Canary follows published preview builds. A preview can be older than what you have.',
  stable: 'Stable follows published releases. Switching from Main can move this install back.'
}
const WAIT = 'Another operation is running. Wait until it ends, or stop it.'

const Section = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <section className="px-4 py-3">
    <h3 className="label mb-1">{label}</h3>
    {children}
  </section>
)

function Row({ label, description, icon, action }: { label: string; description: React.ReactNode; icon?: React.ReactNode; action: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 py-2">
      {icon ? <span className="shrink-0 text-tx3">{icon}</span> : null}
      <div className="min-w-0 flex-1">
        <div className="break-all text-sm font-medium text-tx">{label}</div>
        <div className="text-xs leading-5 text-tx2">{description}</div>
      </div>
      <div className="flex shrink-0 items-center gap-2">{action}</div>
    </div>
  )
}

/** What Hermes would have to finish before it can update, in its own names. */
function WorkList({ work }: { work: UpdateWork[] }) {
  return (
    <ul className="mt-2 space-y-1" aria-label="Running in Hermes">
      {work.map((item, i) => {
        const { title, detail } = workLine(item)
        return (
          <li key={i} className="rounded-md bg-sunk/60 px-2.5 py-1.5 text-xs">
            <div className="truncate text-tx" title={title}>{title}</div>
            <div className={item.waitingForUser ? 'text-ng' : 'text-tx2'}>{detail}</div>
          </li>
        )
      })}
    </ul>
  )
}

/** The update between the click and this window closing: what it waits for, and the way back. */
function UpdateWaiting({ gate }: { gate: UpdateGateState }) {
  const waiting = gate.phase === 'waiting' || gate.phase === 'countdown'
  return (
    <div className="plate mt-1 rounded-lg px-3 py-2.5 text-sm text-tx2" role="status" aria-label="Hermes update">
      <TerminalLoader label={gate.phase === 'countdown' ? 'Hermes is idle, updating in 10 seconds' : waiting ? 'Waiting for Hermes to be idle' : gate.phase === 'starting' ? 'Starting updater' : 'Updater started'} />
      <p className="mt-2 text-xs leading-5">
        {waiting ? 'Keep working: this window stays open and the update starts by itself. New work in Hermes makes it wait longer.' : 'This window closes when Hermes stops for the update.'}
        {gate.detail ? <span className="text-ng"> Hermes did not answer just now ({gate.detail}); asking again.</span> : null}
      </p>
      {gate.work.length ? <WorkList work={gate.work} /> : null}
      {waiting ? <div className="mt-2 flex justify-end"><button type="button" className="btn btn-secondary" onClick={() => void window.ops.updateCancel()}>Cancel update</button></div> : null}
    </div>
  )
}

/** Command center, Maintenance: Hermes's own doctor, security audit, backup and update, run from this window so native
 *  Desktop does not have to be opened for them. One runs at a time; its output is shown as it is printed. */
export function Maintenance() {
  const open = useMaintenance(s => s.open)
  const setOpen = useMaintenance(s => s.setOpen)
  const { run, error, start, stop, updateInfo, updateCheckFailed, checkingUpdate, updateMessage, saveChannel, gate } = useOps()
  const wsUpdate = useWorkstationUpdate(s => s.info)
  const wsChecking = useWorkstationUpdate(s => s.checking)
  const wsError = useWorkstationUpdate(s => s.error)
  const checkWs = useWorkstationUpdate(s => s.check)
  const [confirmWsDraft, setConfirmWsDraft] = useState(false)
  const triggerWsUpdate = (force = false) => {
    const out = launchWorkstationUpdate({ force })
    if (out === 'confirm-draft') { setConfirmWsDraft(true); return }
    setConfirmWsDraft(false)
    setOpen(false)
  }
  const [work, setWork] = useState<UpdateWork[] | null>(null)
  const stopTwice = useTwoClick()
  const [status, setStatus] = useState<BackendStatus | null>(null)
  const [confirming, setConfirming] = useState<'save' | 'install' | null>(null)
  const [choice, setChoice] = useState<UpdateTarget | null>(null)
  const [branches, setBranches] = useState<string[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [launching, setLaunching] = useState(false)
  const [runDoctorAfter, setRunDoctorAfter] = useState(true)
  const [filter, setFilter] = useState('')
  const [updateNote, setUpdateNote] = useState<{ text: string; bad: boolean } | null>(null)
  const log = useRef<HTMLPreElement>(null)
  const openGen = useRef(0)
  const drag = useModalDrag(open, 'window', { title: 'Maintenance', name: 'maintenance', onClose: () => setOpen(false) })
  useModalFocus(drag.panelRef, open)
  const scrimHandlers = useScrimClose(() => setOpen(false), open)

  useEffect(() => {
    if (!open) return
    const gen = ++openGen.current
    setConfirming(null)
    setChoice(null)
    setBranches(null)
    setLoading(false)
    setLaunching(false)
    setRunDoctorAfter(true)
    setFilter('')
    setUpdateNote(null)
    void window.ops.status().then(next => { if (openGen.current === gen) setStatus(next) }).catch(() => { if (openGen.current === gen) setStatus(null) })
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); setOpen(false) } }
    const offKeys = keysOf(drag.panelRef, onKey)
    return () => { openGen.current += 1; offKeys() }
  }, [open, setOpen, drag.panelRef])
  useEffect(() => window.ops.onUpdateEnded?.(() => setUpdateNote(null)), []) // "has started" beside the reason it ended would mislead
  // The log follows what is printed.
  useEffect(() => { const el = log.current; if (el) el.scrollTop = el.scrollHeight }, [run?.lines.length, open])

  if (!open) return null
  const busy = run?.running === true || checkingUpdate || launching || loading || gate !== null
  const saved = UPDATE_CHANNELS.find(c => c === (updateInfo?.channel || updateInfo?.branch))
  const target = choice ?? saved
  const channel = UPDATE_CHANNELS.find(c => c === target)
  const name = channel || (target ? `origin/${target.slice(7)}` : '')
  const checked = run?.id === 'update-check' && !run.running && run.target === (target ?? undefined) ? run.update : null
  const known = !!saved && !updateCheckFailed && target === saved && updateInfo?.update_available === true && updateInfo.can_apply === true
  const atWork = (work?.length ?? 0) > 0
  const rollback = Boolean(checked ? checked.rollback : known && updateInfo?.rollback_to)
  const canUpdate = updateInfo?.can_apply !== false && (checked ? !checked.failed && !checked.upToDate && (!channel || checked.channel === channel) : known)
  const selectable = updateInfo?.channel_selectable === true && updateInfo.can_apply === true
  const choose = (next: UpdateTarget) => {
    setChoice(next); setConfirming(null); setUpdateNote(null); setBranches(null)
    useOps.setState({ updateMessage: null })
  }
  const browse = async () => {
    const gen = openGen.current
    setLoading(true); setUpdateNote(null); setFilter('')
    try { const list = await window.ops.updateBranches(); if (openGen.current === gen) setBranches(list) }
    catch (failure) { if (openGen.current === gen) setUpdateNote({ text: ipcMessage(failure), bad: true }) }
    finally { if (openGen.current === gen) setLoading(false) }
  }
  const matches = branches?.filter(b => b.toLowerCase().includes(filter.trim().toLowerCase()))
  const reread = () => { const gen = openGen.current; void window.ops.updateWork?.().then(now => { if (openGen.current === gen) setWork(now) }).catch(() => {}) }
  const review = async () => {
    if (!target) return
    const gen = openGen.current
    setChoice(target); setConfirming('install'); setWork(null)
    useOps.setState({ updateMessage: null })
    // Main asks again before it starts anything, so an answer that does not come only leaves the list out.
    const now = await window.ops.updateWork?.().catch(() => null)
    if (openGen.current === gen) setWork(now ?? null)
  }
  const update = async (stopWork = false) => {
    if (!target || !canUpdate || busy) return
    const gen = openGen.current
    setConfirming(null); setLaunching(true)
    try {
      // Desktop can be opened while the update waits, so the dialog's word on closing it covers that too.
      const { reopens, waiting } = await window.ops.update({ closeDesktop: status?.desktopRunning === true || atWork, target, rollback, ...(runDoctorAfter ? {} : { runDoctor: false }), ...(stopWork ? { stopWork } : {}) })
      if (openGen.current === gen) setLaunching(false)
      if (waiting) return // the waiting card says the rest
      if (openGen.current === gen) {
        const afterNote = reopens
          ? (runDoctorAfter ? ' and opens again to run /hermes-workstation-doctor when the update is done.' : ' and opens again when the update is done.')
          : '; open it again when the update is done.'
        setUpdateNote({ text: `The Hermes updater has started in its own window. The Workstation closes when Hermes stops for it${afterNote}`, bad: false })
      }
    } catch (failure) {
      if (openGen.current === gen) {
        setLaunching(false)
        setUpdateNote({ text: ipcMessage(failure), bad: true })
      }
    }
  }
  const ended = run && !run.running
    ? run.code === 0
      ? { text: 'Finished', tone: 'text-ps' }
      : run.code === null
        ? { text: 'Stopped', tone: 'text-tx2' }
        : run.id === 'doctor' && run.code === 1
          ? { text: 'Finished: doctor reported something to look at', tone: 'text-ng' }
          : { text: `Ended with exit code ${run.code}`, tone: 'text-ng' }
    : null

  return (
    <div className="scrim fixed inset-0 z-[95] flex items-start justify-center pt-[8vh]" role="dialog" aria-modal="true" aria-label="Maintenance" {...scrimHandlers}>
      {drag.wrap(<div ref={drag.panelRef} tabIndex={-1} style={drag.style} className="modal-card glass no-drag flex max-h-[84vh] w-[min(760px,94vw)] flex-col overflow-hidden outline-none">
        <div className={`modal-head ${drag.dragging ? 'cursor-grabbing' : 'cursor-grab'}`} title="Drag to move this dialog, also out to another screen. Double-click to re-center." {...drag.handleProps}>
          <span className="text-[15px] font-semibold text-tx">Maintenance</span>
          <span className="num flex-1 text-xs text-tx3">{status?.version ? `Hermes ${status.version}${status.sha ? ` · ${shortSha(status.sha)}` : ''}` : ''}</span>
          <GripHorizontal size={14} strokeWidth={1.5} className="modal-grip shrink-0" aria-hidden="true" />
          <FloatButtons />
          <button type="button" className="icon-btn !h-7 !w-7" aria-label="Close" title="Close Maintenance (Esc)" onClick={() => setOpen(false)}><X {...ICON} /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <Section label="Diagnostics">
            {DIAGNOSTICS.map(op => (
              <Row key={op.id} icon={op.icon} label={op.label} description={op.description}
                action={<button type="button" className={ACTION} disabled={busy || !!confirming} data-op={op.id} aria-label={op.label} title={busy ? (run?.id === op.id ? 'Running now. Its output is below.' : WAIT) : op.tip} onClick={() => void start(op.id)}>{busy && run?.id === op.id ? 'Running' : op.verb}</button>} />
            ))}
          </Section>
          <div className="divider mx-4" />
          <Section label="Hermes update">
            <div className="flex flex-wrap items-center gap-2 pt-1" role="group" aria-label="Update target">
              {UPDATE_CHANNELS.map(c => (
                <button type="button" key={c} className={`btn ${channel === c ? 'btn-primary' : 'btn-secondary'}`} disabled={busy || !!confirming || (!selectable && c !== saved)}
                  aria-pressed={channel === c} title={CHANNEL_TEXT[c]} onClick={() => choose(c)}>{c === 'main' ? 'Main · every commit' : c === 'stable' ? 'Stable' : 'Canary'}</button>
              ))}
              {selectable ? <button type="button" className="btn btn-secondary" aria-expanded={branches !== null} disabled={busy || !!confirming} onClick={() => branches ? setBranches(null) : void browse()}>Other branch…</button> : null}
              <span className="ml-auto text-xs text-tx2">Default: {saved || updateTrackLabel(updateInfo) || 'unknown'}</span>
            </div>
            {loading || launching || checkingUpdate ? <TerminalLoader className="mt-2" label={loading ? 'Loading origin branches' : launching ? 'Starting updater' : 'Checking Hermes'} /> : null}
            {branches && matches ? (
              <div className="plate mt-2 rounded-lg p-2">
                <input aria-label="Filter origin branches" className="input w-full" placeholder="Find an experimental branch by name" value={filter} onChange={e => setFilter(e.target.value)} />
                <div className="my-1 text-xs text-tx2">{matches.length > 30 ? `First 30 of ${matches.length} matches. Type to narrow.` : `${matches.length} matches`} · Select one branch, not a merge of all branches.</div>
                <div className="max-h-32 overflow-y-auto">
                  {matches.slice(0, 30).map(b => <button type="button" disabled={busy || !!confirming} className="menu-item break-all" key={b} onClick={() => choose(`branch:${b}`)}>{b}</button>)}
                </div>
              </div>
            ) : null}
            <Row label={name ? `Target: ${name}` : 'Configured target'}
              description={channel ? CHANNEL_TEXT[channel] : target ? 'Experimental code. Hermes may switch branches or merge into the current checkout according to its branch policy. Your default is not changed.' : 'Check the configured target to see its channel.'}
              action={<>
                {selectable && channel && channel !== saved ? <button type="button" className="btn btn-secondary" disabled={busy || !!confirming} onClick={() => setConfirming('save')}>Make default</button> : null}
                <button type="button" className="btn btn-secondary" disabled={busy || !!confirming} data-op="update-plan" title="Show the running services and how Hermes would restart them. Nothing is installed." onClick={() => void start('update-plan')}>Restart plan</button>
              </>} />
            <Row label={status?.version ? `Hermes ${status.version}` : 'Hermes'}
              description={
                rollback ? <span className="text-ng">This release is older than the installed build. Installing it rolls Hermes back.</span>
                  : checked?.upToDate && run?.lines.some(line => /holding at this build/i.test(line)) ? 'Holding this build until a compatible release is available.'
                  : checked ? (checked.failed ? 'The update check failed: see the output below.' : checked.upToDate ? `Up to date${checked.channel ? ` on the ${checked.channel} channel` : ''}.` : `An update is available for ${name}.`)
                  : known ? `An update is available${updateTrackLabel(updateInfo) ? ` (${updateTrackLabel(updateInfo)})` : ''}.`
                    : target === saved && updateInfo?.held ? updateInfo.message || 'Holding the current build.'
                    : target === saved && (updateCheckFailed || updateInfo?.can_apply === false) ? updateInfo?.message || 'Update check failed.'
                    : target === saved && updateInfo?.behind === 0 ? `Up to date · ${updateTrackLabel(updateInfo)}.`
                      : 'Check this target without installing it or changing the default.'
              }
              action={<>
                <button type="button" className={ACTION} disabled={busy || !!confirming} data-op="update-check" aria-label="Check for update" title="Check this target without installing it" onClick={() => { setUpdateNote(null); void start('update-check', target ?? undefined) }}>{run?.running && run.id === 'update-check' ? 'Checking' : 'Check'}</button>
                {canUpdate ? <button type="button" className={`btn ${rollback ? 'btn-danger' : 'btn-primary'}`} disabled={busy || !!confirming || !target} onClick={() => void review()}>{rollback ? 'Review rollback' : 'Update now'}</button> : null}
              </>} />
            {confirming === 'save' && channel ? (
              <div className="plate rounded-lg p-3 text-sm text-tx2" role="alertdialog" aria-label="Change default channel">
                Save {channel} for future Hermes updates on this install? Nothing installs now. {CHANNEL_TEXT[channel]}
                <div className="mt-2 flex justify-end gap-2">
                  <button type="button" className="btn btn-secondary" autoFocus onClick={() => setConfirming(null)}>Cancel</button>
                  <button type="button" className="btn btn-primary" disabled={busy || !selectable} onClick={() => { setConfirming(null); void saveChannel(channel) }}>Save default</button>
                </div>
              </div>
            ) : null}
            {updateMessage ? <p role="status" className={`text-xs ${updateMessage.ok ? 'text-ps' : 'text-rk'}`}>{updateMessage.text}</p> : null}
            {confirming === 'install' && (!canUpdate || !target) ? <button type="button" className="btn btn-secondary" onClick={() => setConfirming(null)}>Target changed. Dismiss</button> : null}
            {confirming === 'install' && canUpdate && target ? (
              <div className="plate mt-1 rounded-lg px-3 py-2.5 text-sm text-tx2" role="alertdialog" aria-label="Update Hermes">
                <p>
                  <strong className="break-all text-tx">{rollback ? 'Roll back to' : 'Install'} {name} for this run only. </strong>
                  {!channel ? 'Only install experimental code you trust. ' : null}
                  This starts Hermes's own updater in a window of its own. The Workstation closes for the update and opens again when it is done.
                  {status?.desktopRunning ? <> <span className="text-ng">Hermes Desktop is open and will be closed</span>, because the update rebuilds it.</> : atWork ? ' Hermes Desktop is closed too if it is open by then, because the update rebuilds it.' : null}
                </p>
                {atWork ? <>
                  <p className="mt-2 text-tx">Hermes is still working, and it does not update until this has ended:</p>
                  <WorkList work={work!} />
                </> : null}
                <label className="mt-2.5 flex cursor-pointer items-start gap-2 text-xs leading-5 text-tx">
                  <input type="checkbox" className="mt-1 shrink-0 accent-[color:var(--ac)]" checked={runDoctorAfter} onChange={e => setRunDoctorAfter(e.target.checked)} />
                  <span>Run <span className="num text-tx">/hermes-workstation-doctor</span> after reopen to review and merge new changes</span>
                </label>
                <div className="mt-2 flex justify-end gap-2">
                  <button type="button" className="btn btn-secondary" autoFocus onClick={() => setConfirming(null)}>Not now</button>
                  {atWork ? <button type="button" className="btn btn-danger" disabled={busy} title="Interrupt what is listed above and update now. Work that was cut off may have to be started again." onClick={() => { if (stopTwice.confirm('stop')) void update(true); else reread() }}>{stopTwice.armed === 'stop' ? 'Click again to stop it' : 'Stop it and update'}</button> : null}
                  <button type="button" className={`btn ${rollback || !channel ? 'btn-danger' : 'btn-primary'}`} disabled={busy} title={atWork ? 'The Workstation stays open. The update starts by itself when Hermes is idle.' : undefined} onClick={() => void update()}>{rollback ? 'Roll back' : 'Update'} {atWork ? 'when idle' : 'Hermes'}</button>
                </div>
              </div>
            ) : null}
            {gate ? <UpdateWaiting gate={gate} /> : null}
            {updateNote ? <p className={`text-xs leading-5 ${updateNote.bad ? 'text-rk' : 'text-tx2'}`} role="status">{updateNote.text}</p> : null}
          </Section>
          <div className="divider mx-4" />
          <Section label="Workstation UI update">
            <Row
              icon={<ArrowUpCircle {...ICON} />}
              label="Hermes-Workstation UI"
              description={wsUpdate
                ? wsUpdate.updateAvailable
                  ? `Newer Workstation build available on GitHub (v${wsUpdate.currentVersion} -> v${wsUpdate.latestVersion}${wsUpdate.latestCommitSha ? `, ${wsUpdate.latestCommitSha.slice(0, 7)}` : ''}).`
                  : `Up to date on v${wsUpdate.currentVersion}${wsUpdate.latestCommitSha ? ` (${wsUpdate.latestCommitSha.slice(0, 7)})` : ''}.`
                : 'Check GitHub for newer Hermes-Workstation UI updates, or open a new session prefilled with update instructions (unsent).'}
              action={<>
                <button type="button" className={ACTION} disabled={wsChecking} title="Check GitHub for a newer Hermes-Workstation UI version. Nothing is changed." onClick={() => void checkWs()}>{wsChecking ? 'Checking' : 'Check'}</button>
                <button type="button" className={`btn ${wsUpdate?.updateAvailable ? 'btn-primary' : 'btn-secondary'}`} title="Open a new session tab prefilled with Hermes-Workstation update instructions so you can review or pick a model before sending" onClick={() => triggerWsUpdate(false)}>Update UI</button>
              </>}
            />
            {wsError ? <p role="status" className="text-xs text-rk">{wsError}</p> : null}
            {confirmWsDraft ? (
              <div className="plate rounded-lg p-3 text-sm text-tx2" role="alertdialog" aria-label="Replace new session draft">
                Your New Session tab already holds an unsent draft. Replace it with the Hermes-Workstation update prompt?
                <div className="mt-2 flex justify-end gap-2">
                  <button type="button" className="btn btn-secondary" autoFocus onClick={() => setConfirmWsDraft(false)}>Keep draft</button>
                  <button type="button" className="btn btn-primary" onClick={() => triggerWsUpdate(true)}>Replace draft</button>
                </div>
              </div>
            ) : null}
          </Section>
          {error ? <p role="alert" className="px-4 pb-2 text-xs text-rk">{error}</p> : null}
          {run ? (
            <>
              <div className="divider mx-4" />
              <Section label="Output">
                <div className="mb-1.5 flex items-center gap-2 text-xs">
                  <span className="font-medium text-tx">{OP_LABEL[run.id]}</span>
                  {run.running ? <span className="flex items-center gap-1.5 text-tx2"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-ac" />Running</span> : <span className={ended?.tone}>{ended?.text}</span>}
                  <span className="flex-1" />
                  {run.running ? <button type="button" className="btn btn-danger !h-7 text-xs" onClick={() => void stop()}><Square size={11} strokeWidth={1.5} />Stop</button> : null}
                  <button type="button" className="btn btn-secondary !h-7 text-xs" title="Copy this output to the clipboard" onClick={() => void window.shell.copy(run.lines.join('\n'))}><Copy {...ICON} />Copy</button>
                </div>
                {run.running ? <TerminalLoader className="mb-2" label={`Running ${OP_LABEL[run.id]}`} /> : null}
                <pre ref={log} data-ops-log className="num max-h-[36vh] min-h-[72px] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-sunk/60 p-3 text-xs leading-5 text-tx2">{run.lines.join('\n')}</pre>
                {run.archive && !run.running && run.code === 0 ? (
                  <div className="mt-2 flex items-center gap-2 text-xs text-tx2">
                    <span className="num min-w-0 flex-1 truncate" title={run.archive}>Saved to {run.archive}</span>
                    <button type="button" className="btn btn-quiet" onClick={() => { setOpen(false); void window.files.reveal(run.archive!) }}><FolderOpen {...ICON} />Reveal in Explorer</button>
                  </div>
                ) : null}
              </Section>
            </>
          ) : null}
        </div>
      </div>)}
    </div>
  )
}