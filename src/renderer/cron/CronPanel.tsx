import { Copy, GripHorizontal, History, Loader, MessageSquare, Pause, Pencil, Play, Plus, Square, Trash2, X, Zap } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { useListPrefs, useSessions } from '../sessions/useSessions'
import { useGatewayEpoch } from '../shell/ConnectionBanner'
import { FloatButtons } from '../ui/floatWindow'
import { keysOf, raiseFloat } from '../ui/host'
import { useModalDrag, useModalFocus, useScrimClose } from '../ui/Modal'
import { TerminalLoader, TerminalSpinner } from '../ui/TerminalLoader'
import { useTwoClick } from '../ui/twoClick'
import type { CronBlueprint, CronRun } from '../../shared/types'
import { cronProblem, deliveryTargets, formNewJob, formOf, formUpdates, humanSchedule, isFinished, isPaused, latestRunFor, NEW_JOB, nextRunLabel, runLabel, statusTone, statusWord, toggleDelivery, type CronJob, type JobForm } from './cronLogic'
import { InboxSection } from './InboxSection'
import { useInbox } from './inboxStore'
import { askAbout } from '../../shared/askText'
import { copyText, useRowMenu } from '../ui/rowMenu'
import { ipcMessage } from '../ui/ipcMessage'

interface CronPanelState { open: boolean; setOpen(open: boolean): void }
export const useCronPanel = create<CronPanelState>(set => ({ open: false, setOpen: open => { if (open) raiseFloat('cron'); set({ open }) } }))

const dot: Record<string, string> = { ok: 'bg-ps', failed: 'bg-rk', running: 'bg-ac', never: 'bg-n2', paused: 'bg-ng', stopped: 'bg-n2' }
const dotTip: Record<string, string> = { ok: 'The last run succeeded', failed: 'The last run failed', running: 'Running now', never: 'Has not run yet', paused: 'Paused: it does not run on its schedule', stopped: 'The last run was stopped by you. That is not a failure.' }
const ago = (ms: number | null | undefined) => {
  if (!ms) return 'never'
  const m = Math.round((Date.now() - ms) / 60000)
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`
}

const LOCAL_ONLY = [{ id: 'local', name: 'Local (save only)', ready: true }]

/** Every scheduled job in one place: when it next runs, how the last run ended, edit, pause or resume, and the recent runs
 *  (sessions, and the output of runs that have none). This is the full list, not the sidebar's three. */
export function CronPanel() {
  const open = useCronPanel(s => s.open)
  const setOpen = useCronPanel(s => s.setOpen)
  const jobs = useSessions(s => s.jobs) as CronJob[]
  const rows = useSessions(s => s.rows)
  const [busy, setBusy] = useState<string | null>(null)
  const working = useRef(false) // busy is state, stale within one tick: two same-tick clicks would both pass it
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now())
  // Jobs this window started with Run now and that are still running (main knows; the list is read when the panel opens).
  const [running, setRunning] = useState<string[]>([])
  const [live, setLive] = useState<string[]>([]) // what Hermes itself runs now, whoever started it
  // The job form, for a new job (no `id`) or an edit (`orig` is what Hermes held when it was opened: only changed fields are sent).
  const [editor, setEditor] = useState<{ id?: string; orig: JobForm } | null>(null)
  const [values, setValues] = useState<JobForm>(NEW_JOB)
  const [targets, setTargets] = useState(LOCAL_ONLY)
  const hasInbox = useInbox(st => st.loaded && st.available)
  const [blueprints, setBlueprints] = useState<CronBlueprint[]>([])
  const [template, setTemplate] = useState<{ key: string; values: Record<string, string> } | null>(null)
  const [runs, setRuns] = useState<Record<string, CronRun[]>>({}) // newest runs per job, from Hermes's run history route
  const [openRuns, setOpenRuns] = useState<string | null>(null)
  const showCron = useListPrefs(s => s.prefs.cron)
  const setListPrefs = useListPrefs(s => s.set)
  const gatewayEpoch = useGatewayEpoch()
  const twoClick = useTwoClick()
  const confirmDelete = twoClick.armed
  const drag = useModalDrag(open, 'window', { title: 'Scheduled jobs', name: 'cron', onClose: () => setOpen(false) })
  useModalFocus(drag.panelRef, open)
  const scrimHandlers = useScrimClose(() => setOpen(false), open)

  // Refresh delivery targets if the job editor stays open across a gateway restart.
  useEffect(() => {
    if (!open || !editor || gatewayEpoch <= 1) return
    void window.ops.cronTargets().then(list => setTargets(list.length ? list : LOCAL_ONLY)).catch(() => setTargets(LOCAL_ONLY))
  }, [open, editor, gatewayEpoch])

  const editorRef = useRef(editor)
  editorRef.current = editor
  const formLockedRef = useRef(false)
  const inFlightJobs = useRef(new Set<string>())

  useEffect(() => {
    if (!open) return
    setError(null)
    setEditor(null)
    setTemplate(null)
    setOpenRuns(null)
    void useSessions.getState().loadJobs()
    void window.ops.cronRunning().then(setRunning).catch(() => {})
    const readLive = () => { void window.ops.cronLive().then(setLive).catch(() => {}) }
    readLive()
    const off = window.gw.onEvent(ev => { if (ev.type === 'cron.changed') { void useSessions.getState().loadJobs(); readLive() } })
    // A run started here ended: Hermes's own record of the job now says how, and the session list holds the run.
    const offDone = window.ops.onCronDone(({ jobId, code, error }: { jobId: string; code: number | null; error?: string }) => {
      setRunning(list => list.filter(id => id !== jobId))
      setLive(list => list.filter(id => id !== jobId))
      void useSessions.getState().loadJobs()
      void useSessions.getState().load()
      const name = () => useSessions.getState().jobs.find((j: CronJob) => j.job_id === jobId)?.name ?? jobId
      if (error) setError(`${name()}: ${error}`)
      else if (code) setError(`${name()}: the run ended with exit code ${code}. Open last run shows what happened.`)
    })
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault(); e.stopImmediatePropagation()
      if (editorRef.current && !formLockedRef.current) { setEditor(null); setTemplate(null) }
      else setOpen(false)
    }
    const offKeys = keysOf(drag.panelRef, onKey)
    return () => { off(); offDone(); clearInterval(timer); offKeys() }
  }, [open, setOpen, drag.panelRef])

  // Run history follows the jobs: read again when a job's last run or status moves (the route reads a database, so not at every list load).
  const stamp = jobs.map(j => `${j.job_id}|${j.last_run_at ?? ''}|${j.last_status ?? ''}`).join(';')
  useEffect(() => {
    if (!open) return
    let gone = false
    void (async () => {
      for (const job of useSessions.getState().jobs as CronJob[]) {
        try {
          const found = await window.ops.cronRuns(job.job_id)
          if (gone) return
          setRuns(all => ({ ...all, [job.job_id]: found }))
        } catch { /* a failed read leaves the row as it was */ }
      }
    })()
    return () => { gone = true }
  }, [open, stamp])

  const sorted = useMemo(() => {
    const at = (iso: string | null | undefined) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY }
    return [...jobs].sort((a, b) => at(a.next_run_at) - at(b.next_run_at))
  }, [jobs])

  const cronCall = async (params: Record<string, unknown>) => {
    const res = await window.gw.request<{ error?: string; ok?: boolean; message?: string }>('cron.manage', params)
    // B10: cron.manage returns application errors inside a 200 JSON result (`{ error: "..." }`) rather than throwing.
    if (res && (res.error || res.ok === false)) throw new Error(String(res.error || res.message || 'Cron operation refused'))
    return res
  }

  const toggle = async (job: CronJob) => {
    setBusy(job.job_id)
    setError(null)
    try {
      await cronCall({ action: isPaused(job) ? 'resume' : 'pause', name: job.job_id || job.name })
      await useSessions.getState().loadJobs()
    } catch (e) {
      setError(`${job.name}: ${ipcMessage(e)}`)
      void useSessions.getState().loadJobs() // it may have been deleted or changed elsewhere
    } finally { setBusy(null) }
  }

  const runNow = async (job: CronJob) => {
    if (inFlightJobs.current.has(job.job_id)) return
    inFlightJobs.current.add(job.job_id)
    setError(null)
    setRunning(list => (list.includes(job.job_id) ? list : [...list, job.job_id]))
    try { await window.ops.cronRun(job.job_id) } catch (e) {
      setRunning(list => list.filter(id => id !== job.job_id))
      setError(`${job.name}: ${ipcMessage(e)}`)
    } finally { inFlightJobs.current.delete(job.job_id) }
  }

  const stop = async (job: CronJob) => {
    if (inFlightJobs.current.has(job.job_id)) return
    inFlightJobs.current.add(job.job_id)
    setError(null)
    try {
      if (!(await window.ops.cronCancel(job.job_id))) setError(`${job.name}: Hermes has no run of it to stop.`)
    } catch (e) { setError(`${job.name}: ${ipcMessage(e)}`) }
    finally { inFlightJobs.current.delete(job.job_id) }
    // Hermes books the stop at the run's next check, a second or two on.
    setTimeout(() => void useSessions.getState().loadJobs(), 2500)
    void useSessions.getState().loadJobs()
  }

  const loadBlueprints = () => {
    const read = window.ops.cronBlueprints
    if (!read) { setBlueprints([]); return }
    void read().then(list => setBlueprints(Array.isArray(list) ? list : [])).catch(() => setBlueprints([]))
  }
  const openForm = (next: { id?: string; orig: JobForm }) => {
    setEditor(next); setValues(next.orig); setTemplate(null); setError(null)
    void window.ops.cronTargets().then(list => setTargets(list.length ? list : LOCAL_ONLY)).catch(() => setTargets(LOCAL_ONLY))
    if (!next.id) loadBlueprints()
  }
  // An edit reads the job from Hermes first (the list lacks skills, script, workdir, timezone and the missed-run choice).
  const editJob = async (job: CronJob) => {
    if (working.current) return
    working.current = true
    setBusy('open'); setError(null)
    try { openForm({ id: job.job_id, orig: formOf(await window.ops.cronJob(job.job_id)) }) } catch (e) { setError(`${job.name}: ${ipcMessage(e)}`) } finally { working.current = false; setBusy(null) }
  }
  const saveJob = async () => {
    if (!editor || working.current) return
    const changes = editor.id ? formUpdates(editor.orig, values) : null
    if (changes && !Object.keys(changes).length) { setEditor(null); return }
    working.current = true
    setBusy('form'); setError(null)
    try {
      if (editor.id && changes) await window.ops.cronUpdate(editor.id, changes)
      else await window.ops.cronCreate(formNewJob(values))
      setEditor(null)
      await useSessions.getState().loadJobs()
    } catch (e) {
      setError(`${editor.id ? 'Edit' : 'Create'} failed: ${ipcMessage(e)}`)
    } finally { working.current = false; setBusy(null) }
  }
  const saveTemplate = async () => {
    if (!template || working.current) return
    working.current = true
    setBusy('form'); setError(null)
    try {
      await window.ops.cronBlueprintCreate({ blueprint: template.key, values: template.values })
      setTemplate(null); setEditor(null)
      await useSessions.getState().loadJobs()
    } catch (e) {
      setError(`Create failed: ${ipcMessage(e)}`)
    } finally { working.current = false; setBusy(null) }
  }
  const formLocked = busy === 'form' || busy === 'open' // a save or a read of the job is in flight: no other form may open or close under it
  formLockedRef.current = formLocked
  const complete = !!values.name.trim() && !!values.schedule.trim() && (!!editor?.id || !!values.prompt.trim() || !!values.script.trim())
  const set = (patch: Partial<JobForm>) => setValues(v => ({ ...v, ...patch }))
  const chosen = deliveryTargets(values.deliver)
  // Hermes takes `inbox` as a target but leaves it out of its list of them, so it is offered wherever Hermes has an Inbox.
  const offered = hasInbox && !targets.some(t => t.id === 'inbox') ? [{ id: 'inbox', name: 'Inbox', ready: true }, ...targets] : targets
  const deliverOptions = [...offered.filter(t => t.id !== 'local'), ...chosen.filter(id => !offered.some(t => t.id === id)).map(id => ({ id, name: id, ready: true }))]
  const pickedTemplate = template ? blueprints.find(b => b.key === template.key) ?? null : null

  const removeJob = async (job: CronJob) => { if (twoClick.confirm(job.job_id)) await dropJob(job) }
  const dropJob = async (job: CronJob) => {
    setBusy(job.job_id); setError(null)
    try {
      await cronCall({ action: 'remove', name: job.job_id || job.name })
      await useSessions.getState().loadJobs()
    } catch (e) {
      setError(`${job.name}: ${ipcMessage(e)}`)
      void useSessions.getState().loadJobs()
    } finally { setBusy(null) }
  }

  const actions = useRowMenu()
  if (!open) return null
  return (
    <div className="scrim fixed inset-0 z-[95] flex items-start justify-center pt-[10vh]" role="dialog" aria-modal="true" aria-label="Scheduled jobs" {...scrimHandlers}>
      {drag.wrap(<div ref={drag.panelRef} tabIndex={-1} style={drag.style} className="modal-card glass no-drag w-[min(760px,94vw)] overflow-hidden outline-none">
        <div className={`modal-head ${drag.dragging ? 'cursor-grabbing' : 'cursor-grab'}`} title="Drag to move this dialog, also out to another screen. Double-click to re-center." {...drag.handleProps}>
          <span className="flex-1 text-[15px] font-semibold text-tx">Scheduled jobs</span>
          <span className="num text-xs text-tx3">{sorted.length} {sorted.length === 1 ? 'job' : 'jobs'}</span>
          <button type="button" className="btn btn-primary !h-7 text-xs" disabled={formLocked} onClick={() => (editor ? (setEditor(null), setTemplate(null)) : openForm({ orig: NEW_JOB }))}>
            <Plus size={12} strokeWidth={1.6} />{editor ? 'Cancel' : 'New job'}
          </button>
          <GripHorizontal size={14} strokeWidth={1.5} className="modal-grip shrink-0" aria-hidden="true" />
          <FloatButtons />
          <button type="button" className="icon-btn !h-7 !w-7" aria-label="Close" title="Close the list of scheduled jobs (Esc)" onClick={() => setOpen(false)}><X size={14} strokeWidth={1.5} /></button>
        </div>
        {busy ? (
          <div className="border-b border-ln-soft px-4 py-2">
            <TerminalLoader label={busy === 'form' ? 'Saving scheduled job' : 'Updating scheduled job'} />
          </div>
        ) : null}
        <div className="border-b border-ln-soft px-4 py-2">
          <InboxSection showEmpty onOpen={() => setOpen(false)} />
          <label className="mt-2 flex items-center gap-1.5 text-xs text-tx2" title="Show the runs of scheduled jobs in the Sessions list, under Scheduled runs">
            <input type="checkbox" checked={showCron} onChange={e => setListPrefs({ cron: e.target.checked })} />Show scheduled runs in the list
          </label>
        </div>
        {editor ? (
          <div className="space-y-2.5 border-b border-ln bg-bg3/80 px-4 py-3">
            <p className="text-xs text-tx3">{editor.id ? 'Edit this job. Only what you change is saved; everything else about it stays as Hermes holds it.' : template ? 'Start from a template. Fill in its slots and Hermes creates the job.' : 'New scheduled job.'}</p>
            {!editor.id && blueprints.length > 0 ? (
              <select className="input !h-8 !py-1 w-full text-xs" aria-label="Start from a template" value={template?.key ?? ''}
                onChange={e => {
                  const bp = blueprints.find(b => b.key === e.target.value)
                  if (!bp) { setTemplate(null); return }
                  setTemplate({ key: bp.key, values: Object.fromEntries(bp.fields.map(f => [f.name, String(f.default ?? '')])) })
                }}>
                <option value="">Start from blank</option>
                {blueprints.map(b => <option key={b.key} value={b.key}>{b.title}</option>)}
              </select>
            ) : null}
            {pickedTemplate && template ? (
              <div className="space-y-2 rounded-md bg-bg2/60 p-2">
                <p className="text-xs text-tx2">{pickedTemplate.description}</p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {pickedTemplate.fields.map(field => {
                    const value = template.values[field.name] ?? ''
                    const change = (next: string) => setTemplate(t => (t ? { ...t, values: { ...t.values, [field.name]: next } } : t))
                    const options = Array.isArray(field.options) ? field.options : []
                    return (
                      <label key={field.name} className="flex min-w-0 flex-col gap-1 text-xs text-tx2">
                        <span className="label">{field.label}</span>
                        {options.length > 0 && (field.type === 'enum' || field.type === 'weekdays') ? (
                          <select className="input !h-8 !py-1 text-xs" aria-label={field.label} value={value} onChange={e => change(e.target.value)}>
                            {[...(value && !options.includes(value) ? [value] : []), ...options].map(option => <option key={option} value={option}>{option}</option>)}
                          </select>
                        ) : (
                          <input className="input !h-8 text-xs" aria-label={field.label} placeholder={field.help || ''} value={value} onChange={e => change(e.target.value)} />
                        )}
                      </label>
                    )
                  })}
                </div>
                <div className="flex justify-end gap-2">
                  <button type="button" className="btn btn-secondary !h-8 text-xs" disabled={formLocked} onClick={() => setTemplate(null)}>Cancel</button>
                  <button type="button" className="btn btn-primary !h-8 text-xs" disabled={busy === 'form'} title="Fill in the template and create the job from it" onClick={() => void saveTemplate()}>
                    {busy === 'form' ? <><TerminalSpinner /><span>Creating…</span></> : 'Create from template'}
                  </button>
                </div>
              </div>
            ) : (
            <>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <input className="input !h-8 text-xs" aria-label="Job name" placeholder="Job name" value={values.name} onChange={e => set({ name: e.target.value })} />
              <input className="input num !h-8 text-xs" aria-label="Cron schedule" placeholder="Cron schedule (e.g. 0 9 * * 1-5)" value={values.schedule} onChange={e => set({ schedule: e.target.value })} />
            </div>
            <div className="flex flex-wrap gap-1.5 text-xs">
              {[['Daily 9am', '0 9 * * *'], ['Weekdays 8:15am', '15 8 * * 1-5'], ['Mon noon', '0 12 * * 1'], ['Thu noon', '0 12 * * 4'], ['Hourly', '0 * * * *']].map(([label, expr]) => (
                <button key={expr} type="button" className="btn btn-quiet !h-6 !px-2 text-xs" title={`Fill in the schedule ${expr}`} onClick={() => set({ schedule: expr })}>{label}</button>
              ))}
            </div>
            <textarea className="input min-h-[64px] w-full resize-y py-1.5 text-xs" aria-label="Prompt" placeholder="Prompt Hermes should run on schedule..." value={values.prompt} onChange={e => set({ prompt: e.target.value })} />
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <input className="input num !h-8 text-xs" aria-label="Skills" placeholder="Skills (comma separated)" value={values.skills} onChange={e => set({ skills: e.target.value })} />
              <input className="input num !h-8 text-xs" aria-label="Script" placeholder="Script (inside the scripts folder)" value={values.script} onChange={e => set({ script: e.target.value })} />
              <input className="input num !h-8 text-xs" aria-label="Working folder" placeholder="Working folder" value={values.workdir} onChange={e => set({ workdir: e.target.value })} />
              <input className="input num !h-8 text-xs" aria-label="Time zone" placeholder="Time zone (IANA)" value={values.timezone} onChange={e => set({ timezone: e.target.value })} />
              <select className="input !h-8 !py-1 text-xs sm:col-span-2" aria-label="Missed runs" value={values.catchUp} onChange={e => set({ catchUp: e.target.value as JobForm['catchUp'] })}>
                <option value="default">Missed runs: follow Hermes's default</option>
                <option value="run">Missed runs: run once to catch up</option>
                <option value="skip">Missed runs: skip them</option>
              </select>
              <input className="input num !h-8 text-xs" aria-label="Model" placeholder="Model (empty follows Hermes's default)" value={values.model} onChange={e => set({ model: e.target.value })} />
              <input className="input num !h-8 text-xs" aria-label="Provider" placeholder="Provider (empty follows Hermes's default)" value={values.provider} onChange={e => set({ provider: e.target.value })} />
              <input className="input num !h-8 text-xs" aria-label="Run limit" type="number" min={1} placeholder="Stop after N runs" value={values.repeat} onChange={e => set({ repeat: e.target.value })} />
              <label className="flex items-center gap-1.5 text-xs text-tx2" title="Give each run the output of the last one">
                <input type="checkbox" checked={values.remember} onChange={e => set({ remember: e.target.checked })} />Remember last run
              </label>
            </div>
            <fieldset className="text-xs" aria-label="Deliver to">
              <legend className="label mb-1">Deliver to</legend>
              <div className="flex flex-wrap gap-x-3 gap-y-1">
                {deliverOptions.map(t => {
                  const on = chosen.includes(t.id)
                  return (
                    <label key={t.id} className={`flex items-center gap-1.5 ${!t.ready && !on ? 'text-tx3' : 'text-tx2'}`} title={!t.ready ? `${t.name} has no home channel set yet` : `Send each run to ${t.name}`}>
                      <input type="checkbox" aria-label={t.name} checked={on} disabled={!t.ready && !on}
                        onChange={e => set({ deliver: toggleDelivery(values.deliver, t.id, e.target.checked) })} />
                      <span>{t.ready ? t.name : `${t.name} (no home channel set)`}</span>
                    </label>
                  )
                })}
              </div>
              <p className="mt-1 text-xs text-tx3">Nothing checked saves each run without sending it anywhere.</p>
            </fieldset>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn btn-secondary !h-8 text-xs" disabled={formLocked} onClick={() => setEditor(null)}>Cancel</button>
              <button type="button" className="btn btn-primary !h-8 text-xs" disabled={busy === 'form' || !complete} title={complete ? undefined : 'Fill in a name, a schedule and a prompt first'} onClick={() => void saveJob()}>
                {busy === 'form' ? <><TerminalSpinner /><span>Saving…</span></> : editor.id ? 'Save changes' : 'Create scheduled job'}
              </button>
            </div>
            </>
            )}
          </div>
        ) : null}
        <div className="max-h-[58vh] overflow-y-auto p-2">
          {sorted.length === 0 ? <p className="px-2 py-3 text-sm text-tx3">No scheduled jobs.</p> : sorted.map(job => {
            const here = running.includes(job.job_id)
            const started = here || live.includes(job.job_id) || statusTone(job) === 'running' // a run Hermes reports as running counts, whoever started it
            const tone = started ? 'running' : statusTone(job)
            const paused = isPaused(job)
            const finished = isFinished(job)
            const history = runs[job.job_id] ?? []
            // The run history names a session by id; the title match is the fallback while that is not read.
            const sessionId = history[0] ? (history[0].source === 'cron' ? history[0].id : undefined) : latestRunFor(job, rows)?.session_id
            const last = job.last_run_at ? Date.parse(job.last_run_at) : null
            return (
              <div key={job.job_id} className="rounded-lg px-2 py-2 hover:bg-tx/[0.06]" onContextMenu={e => actions.open(e, job.name, askAbout(`the scheduled job "${job.name}"`), [
                started ? { icon: Square, label: 'Stop this run', on: () => stop(job) } : { icon: Zap, label: 'Run now', off: paused || finished, on: () => runNow(job) },
                { icon: Pencil, label: 'Edit', off: formLocked, on: () => editJob(job) },
                { icon: paused ? Play : Pause, label: paused ? 'Resume' : 'Pause', off: busy === job.job_id || finished, on: () => toggle(job) },
                'line',
                Boolean(sessionId) && { icon: MessageSquare, label: 'Open last run', on: () => { setOpen(false); useSessions.getState().select(sessionId!) } },
                history.length > 0 && { icon: History, label: openRuns === job.job_id ? 'Hide recent runs' : 'Show recent runs', on: () => setOpenRuns(id => (id === job.job_id ? null : job.job_id)) },
                { icon: Copy, label: 'Copy name', on: () => copyText(job.name) },
                Boolean(cronProblem(job)) && { icon: Copy, label: 'Copy the error', on: () => copyText(cronProblem(job)!) },
                'line',
                { icon: Trash2, label: 'Delete', off: busy === job.job_id, sure: 'Click again: cannot be undone', on: () => dropJob(job) }
              ])}>
                <div className="flex items-center gap-2">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot[tone]}`} title={dotTip[tone] ?? tone} />
                  <span className="min-w-0 flex-1 truncate text-sm text-tx">{job.name}</span>
                  <span className="num shrink-0 text-xs text-tx3">{humanSchedule(job.schedule)}</span>
                  <span className={`num w-[90px] shrink-0 text-right text-xs ${tone === 'failed' ? 'text-rk' : 'text-tx2'}`}>{nextRunLabel(job, now)}</span>
                  <button type="button" className="btn btn-quiet !h-6 !w-6 shrink-0 p-0" aria-label={started ? `${job.name} is running` : `Run ${job.name} now`}
                    title={started ? 'This job is running now. You can run it again when it ends.' : finished ? 'This job has finished and Hermes does not run it again' : paused ? 'This job is paused. Resume it to run it now.' : 'Run this job once now. Its schedule stays as it is.'} disabled={started || paused || finished} onClick={() => void runNow(job)}>
                    {started ? <Loader size={12} strokeWidth={1.5} className="animate-spin text-ac" /> : <Zap size={12} strokeWidth={1.5} />}
                  </button>
                  {started ? <button type="button" className="btn btn-quiet !h-6 !w-6 shrink-0 p-0" aria-label={`Stop ${job.name}`} title="Stop this run. The job stays scheduled and runs again at its next time." onClick={() => void stop(job)}><Square size={11} strokeWidth={1.5} /></button> : null}
                  <button type="button" className="btn btn-quiet !h-6 !w-6 shrink-0 p-0" aria-label={`Edit ${job.name}`} title="Edit this job's name, schedule, prompt, delivery and the settings beside them" disabled={formLocked} onClick={() => void editJob(job)}><Pencil size={12} strokeWidth={1.5} /></button>
                  <button type="button" className="btn btn-quiet !h-6 !w-6 shrink-0 p-0" aria-label={paused ? `Resume ${job.name}` : `Pause ${job.name}`}
                    title={finished ? 'This job has finished, so there is nothing to pause or resume' : paused ? 'Resume this job so it runs on its schedule again' : 'Pause this job so it stops running on its schedule'} disabled={busy === job.job_id || finished} onClick={() => void toggle(job)}>
                    {paused ? <Play size={12} strokeWidth={1.5} /> : <Pause size={12} strokeWidth={1.5} />}
                  </button>
                  <button type="button" className={`btn btn-quiet !h-6 shrink-0 ${confirmDelete === job.job_id ? '!px-2 text-xs text-rk' : '!w-6 p-0'}`}
                    aria-label={confirmDelete === job.job_id ? `Confirm delete ${job.name}` : `Delete ${job.name}`}
                    title={confirmDelete === job.job_id ? 'Click again to delete this job. It cannot be brought back.' : 'Delete this job from Hermes. Takes a second click.'}
                    disabled={busy === job.job_id} onClick={() => void removeJob(job)}>
                    {confirmDelete === job.job_id ? 'Delete?' : <Trash2 size={12} strokeWidth={1.5} />}
                  </button>
                </div>
                <div className="num mt-0.5 flex items-center gap-2 pl-3.5 text-xs text-tx3">
                  <span className="shrink-0 whitespace-nowrap">{started ? <span className="text-ac">{here ? 'running now, started here' : 'running now'}</span> : <>last {ago(last)}, <span className={tone === 'failed' ? 'text-rk' : ''}>{statusWord(job)}</span></>}</span>
                  <span className="ml-auto flex shrink-0 gap-3">
                    {history.length ? <button type="button" className="text-tx2 underline decoration-ln2 underline-offset-2 hover:text-tx" aria-expanded={openRuns === job.job_id} onClick={() => setOpenRuns(id => (id === job.job_id ? null : job.job_id))}>Runs</button> : null}
                    {sessionId ? <button type="button" className="text-tx2 underline decoration-ln2 underline-offset-2 hover:text-tx" onClick={() => { setOpen(false); useSessions.getState().select(sessionId) }}>Open last run</button> : null}
                  </span>
                </div>
                {cronProblem(job) ? <p className="num mt-0.5 line-clamp-2 pl-3.5 text-xs text-rk [overflow-wrap:anywhere]" title={cronProblem(job)}>{cronProblem(job)}</p> : null}
                {openRuns === job.job_id ? (
                  <ul className="num mt-1 space-y-0.5 pl-3.5 text-xs text-tx2" aria-label={`Recent runs of ${job.name}`}>
                    {history.map(run => (
                      <li key={run.id} className="flex items-center gap-2">
                        {run.source === 'cron'
                          ? <button type="button" className="min-w-0 flex-1 truncate text-left underline decoration-ln2 underline-offset-2 hover:text-tx" title={run.title} onClick={() => { setOpen(false); useSessions.getState().select(run.id) }}>{runLabel(run)}</button>
                          : <span className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]" title={run.title}>{runLabel(run)}</span>}
                        <span className="shrink-0 text-tx3">{ago(run.at * 1000)}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            )
          })}
        </div>
        {actions.menu}
        {error ? <p role="alert" className="px-4 pb-2 text-xs text-rk">{error}</p> : null}
        <div className="divider" />
        <p className="px-4 py-2 text-xs text-tx3">Run now runs a job once, as Hermes runs it on schedule; its schedule stays as it is. Edit saves only what you change. Pause stops future runs; resuming keeps the schedule. Jobs run without this window, so closing it changes nothing.</p>
      </div>)}
    </div>
  )
}
