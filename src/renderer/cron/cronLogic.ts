import type { CronEditable, CronFields } from '../../shared/types'
import type { SessionRow } from '../sessions/groupSessions'

/** One scheduled job as `cron.manage {action:'list'}` reports it. */
export interface CronJob {
  job_id: string; name: string; schedule: string
  next_run_at?: string | null; last_run_at?: string | null; last_status?: string | null
  enabled?: boolean; state?: string; paused_reason?: string | null; last_error?: string | null
  deliver?: string | null; prompt_preview?: string
  last_delivery_error?: string | null; last_fire_error?: string | { at?: string; detail?: string } | null
}

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

/** A cron expression in words for the common shapes; anything else is shown as it is written. */
export function humanSchedule(schedule: string): string {
  const parts = schedule.trim().split(/\s+/)
  if (parts.length !== 5) return schedule
  const [min, hour, dom, month, dow] = parts
  const at = (h: string, m: string) => `${h.padStart(2, '0')}:${m.padStart(2, '0')}`
  // These readings say nothing of days, so they hold only when every day matches.
  const everyDay = dom === '*' && month === '*' && (dow === '*' || dow === '?')
  if (min === '*' && hour === '*' && everyDay) return 'every minute'
  if (min.startsWith('*/') && hour === '*' && everyDay) return `every ${min.slice(2)} min`
  if (hour.startsWith('*/') && min === '0' && everyDay) return `every ${hour.slice(2)} hours`
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === '*' && month === '*' && (dow === '*' || dow === '?')) return `daily ${at(hour, min)}`
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === '*' && month === '*' && /^[0-7]$/.test(dow)) {
    const idx = Number(dow) % 7
    return `${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][idx]}s ${at(hour, min)}`
  }
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === '*' && month === '*') {
    if (dow === '1-5') return `Weekdays ${at(hour, min)}`
    if (/^[0-7](?:,[0-7])+$/.test(dow)) {
      const short = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
      const names = [...new Set(dow.split(',').map(d => short[Number(d) % 7]))]
      return `${names.join(', ')} ${at(hour, min)}`
    }
  }
  if (/^\d+$/.test(min) && hour === '*' && dom === '*' && month === '*' && dow === '*') return `hourly at :${min.padStart(2, '0')}`
  return schedule
}

/** Hermes ends a one-shot or repeat-limited job with `enabled: false, state: "completed"` (`"error"` when it cannot
 *  compute the next run): finished, not paused, and Hermes refuses to run it again. */
export const isFinished = (job: CronJob): boolean => job.state === 'completed' || job.state === 'error'
export const isPaused = (job: CronJob): boolean => !isFinished(job) && (job.enabled === false || job.state === 'paused')

/** When the job next runs, relative to now: "in 14 min", "due now", "paused", "completed", or "not scheduled". */
export function nextRunLabel(job: CronJob, now: number, timeZone?: string): string {
  if (isFinished(job)) return job.state === 'error' ? 'stopped: error' : 'completed'
  if (isPaused(job)) return job.paused_reason ? `paused: ${job.paused_reason}` : 'paused'
  if (!job.next_run_at) return 'not scheduled'
  const at = Date.parse(job.next_run_at)
  if (!Number.isFinite(at)) return 'not scheduled'
  const ms = at - now
  if (ms <= 0) return 'due now'
  if (ms < MIN) return `in ${Math.max(1, Math.round(ms / 1000))} s`
  if (ms < HOUR) return `in ${Math.round(ms / MIN)} min`
  if (ms < DAY) return `in ${Math.round(ms / HOUR)} h`
  void timeZone
  return `in ${Math.round(ms / DAY)} d`
}

/** Hermes stores a failed fire as `{ at, detail }`; older rows hold plain text. */
const fireError = (job: CronJob): string => { const e = job.last_fire_error; return typeof e === 'string' ? e : e?.detail ?? (e ? 'the job could not be started' : '') }

/** What went wrong with the last run, in one line: the run's own error, a failed fire, or a delivery that did not reach its target. */
export const cronProblem = (job: CronJob): string =>
  [job.last_error, fireError(job) && `fire: ${fireError(job)}`, job.last_delivery_error && `delivery: ${job.last_delivery_error}`].filter(Boolean).join(' · ')

const OK_STATUS = ['ok', 'success', 'succeeded', 'completed']
/** An operator's Stop is booked as `cancelled` with no error (cron/jobs.py): neither a success nor a failure. */
export const isStopped = (status: unknown): boolean => String(status ?? '').toLowerCase() === 'cancelled'
/** A last status that is a failure: anything Hermes books that is not a success and not an operator's Stop. */
export const isFailedStatus = (status: unknown): boolean => !!status && !OK_STATUS.includes(String(status).toLowerCase()) && !isStopped(status)
/** How the last run ended: ok, failed, still running, never run, or stopped by the operator. A run that finished but could not deliver is failed. */
export function statusTone(job: CronJob): 'ok' | 'failed' | 'running' | 'never' | 'paused' | 'stopped' {
  if (job.state === 'error') return 'failed'
  if (isPaused(job)) return 'paused'
  if (job.state === 'running' || job.last_status === 'running') return 'running'
  if (job.last_delivery_error || job.last_fire_error) return 'failed'
  const s = (job.last_status ?? '').toLowerCase()
  if (!s) return 'never'
  return isStopped(s) ? 'stopped' : OK_STATUS.includes(s) ? 'ok' : 'failed'
}

/** The status word of the last run: Hermes's own, except that a delivery or fire that failed is not called "ok". */
export const statusWord = (job: CronJob): string =>
  statusTone(job) === 'failed' && OK_STATUS.includes((job.last_status ?? '').toLowerCase()) ? (job.last_fire_error ? 'fire failed' : 'delivery failed') : job.last_status ?? 'not run yet'

/** What Hermes's run list gives of a run that has no session: `title` is `STATUS · reason` when the run failed, was stopped or missed (the
 *  reason is the ledger's own error, so it is the title), else `STATUS · <first line of the output file>`, which is the file's markdown
 *  header; `preview` is that same header, up to 180 characters. Native Desktop shows the title; this keeps the reason of a failure
 *  whole (bounded to 2 lines on screen, all of it in the tooltip) and, for the rest, the status Hermes wrote in the header. */
const REASONED = ['FAILED', 'CANCELLED', 'MISSED']
export function runLabel(run: { source: string; title: string; preview?: string; id: string }): string {
  if (run.source !== 'cron_output') return run.title || run.id
  const [status] = run.title.split(' · ')
  if (REASONED.includes(status) && run.title.length > status.length) return run.title.slice(0, 300)
  const note = /Script gate returned[^*#]*|\*\*Status:\*\*\s*[^*#]*|[^.*#]*agent run suppressed[^.*#]*/i.exec(run.preview || run.title)?.[0].replace(/^\*\*Status:\*\*\s*/, '').replace(/…$/, '').trim()
  return note ? `${status} · ${note}` : status || run.id
}

/** The newest run of one job: scheduled runs are sessions titled "<job name> · <date>" with source `cron`. */
export function latestRunFor(job: CronJob, rows: SessionRow[]): SessionRow | undefined {
  const name = job.name.toLowerCase()
  return rows
    .filter(r => r.source === 'cron' && r.title.toLowerCase().startsWith(name + ' · '))
    .sort((a, b) => (b.last_active_at ?? b.started_at) - (a.last_active_at ?? a.started_at))[0]
}


/** The job form's fields as typed. `skills` is a comma list; `catchUp` is Desktop's missed-run choice (`default` stores nothing). */
export interface JobForm {
  name: string; schedule: string; prompt: string; deliver: string; skills: string; script: string; workdir: string; timezone: string
  catchUp: 'default' | 'run' | 'skip'; model: string; provider: string; repeat: string; remember: boolean; contextFrom: string[]
}
export const NEW_JOB: JobForm = { name: '', schedule: '0 9 * * 1-5', prompt: '', deliver: 'local', skills: '', script: '', workdir: '', timezone: '', catchUp: 'default', model: '', provider: '', repeat: '', remember: false, contextFrom: [] }
export const formOf = (job: CronEditable): JobForm => ({
  name: job.name, schedule: job.schedule, prompt: job.prompt, deliver: job.deliver || 'local', skills: job.skills.join(', '), script: job.script, workdir: job.workdir, timezone: job.timezone,
  catchUp: job.catch_up === true ? 'run' : job.catch_up === false ? 'skip' : 'default',
  model: job.model ?? '', provider: job.provider ?? '', repeat: job.repeat ? String(job.repeat) : '',
  remember: (job.context_from ?? []).some(ref => ref.trim().toLowerCase() === 'self'), contextFrom: job.context_from ?? []
})
const list = (text: string) => text.split(/[\n,]/).map(item => item.trim()).filter(Boolean)
const CATCH_UP = { default: null, run: true, skip: false } as const
/** Destinations checked in the form: `local` (save only) is the empty selection, never a checkbox. */
export const deliveryTargets = (deliver: string): string[] => deliver.split(',').map(item => item.trim()).filter(item => item && item !== 'local')
export const toggleDelivery = (deliver: string, target: string, checked: boolean): string => {
  const current = deliveryTargets(deliver)
  const next = checked ? [...new Set([...current, target])] : current.filter(item => item !== target)
  return next.length ? next.join(',') : 'local'
}
const repeatOf = (text: string): number | null => { const n = Number.parseInt(text.trim(), 10); return Number.isFinite(n) && n > 0 ? n : null }

/** What an edit sends: only the fields the person changed, so everything else on the job (toolsets, monitor, state ...) stays as
 *  Hermes holds it. A field emptied is cleared with null (script, workdir, timezone, model, provider, repeat, the remembered run,
 *  the missed-run choice) or an empty list (skills). Clearing the model also clears the provider pin, or Hermes keeps the pair. */
export function formUpdates(orig: JobForm, now: JobForm): CronFields {
  const out: CronFields = {}
  for (const key of ['name', 'prompt', 'schedule', 'deliver'] as const) if (now[key] !== orig[key]) out[key] = now[key].trim()
  for (const key of ['script', 'workdir', 'timezone'] as const) if (now[key] !== orig[key]) out[key] = now[key].trim() || null
  if (JSON.stringify(list(now.skills)) !== JSON.stringify(list(orig.skills))) out.skills = list(now.skills)
  if (now.catchUp !== orig.catchUp) out.catch_up = CATCH_UP[now.catchUp]
  if (now.model !== orig.model) { out.model = now.model.trim() || null; if (!now.model.trim()) out.provider = null }
  if (now.provider !== orig.provider) out.provider = now.provider.trim() || null
  if (now.repeat.trim() !== orig.repeat.trim()) out.repeat = repeatOf(now.repeat)
  if (now.remember !== orig.remember) {
    const others = orig.contextFrom.filter(ref => ref.trim().toLowerCase() !== 'self')
    const next = now.remember ? [...others, 'self'] : others
    out.context_from = next.length ? next : null
  }
  return out
}

/** What a new job sends: the fields filled in, `local` delivery unless another target was chosen. */
export function formNewJob(now: JobForm): CronFields {
  const out: CronFields = { name: now.name.trim(), schedule: now.schedule.trim(), prompt: now.prompt.trim(), deliver: now.deliver.trim() || 'local' }
  if (list(now.skills).length) out.skills = list(now.skills)
  for (const key of ['script', 'workdir', 'timezone'] as const) if (now[key].trim()) out[key] = now[key].trim()
  if (now.catchUp !== 'default') out.catch_up = CATCH_UP[now.catchUp]
  if (now.model.trim()) { out.model = now.model.trim(); if (now.provider.trim()) out.provider = now.provider.trim() }
  if (now.repeat.trim()) out.repeat = repeatOf(now.repeat)
  if (now.remember) out.context_from = ['self']
  return out
}
