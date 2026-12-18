import { queuedSettlement } from '../chat/reduceTurn'
import { useChat } from '../chat/useChat'
import { isFailedStatus, isStopped } from '../cron/cronLogic'
import { useSessions } from '../sessions/useSessions'

const clean = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 180)
const NOTIFY_KEY = 'hermes-workstation:v1:notify'

/** Respects Settings -> Notifications toggle (on by default). */
export function notificationsEnabled(): boolean {
  try { return localStorage.getItem(NOTIFY_KEY) !== 'off' } catch { return true }
}

/** Native Desktop's rules: nothing for 4 s after a connection opens (a socket opening replays the approvals that wait), and one notice per kind and session per second. */
const QUIET_MS = 4000
const THROTTLE_MS = 1000
let quietUntil = 0
const lastSent = new Map<string, number>()

/** Away = hidden, or the OS window has lost focus (`data-focus`, kept by main.tsx, stays true while a canvas page has the focus). */
const away = (): boolean => document.hidden || document.documentElement.dataset.focus === 'false'

function sendNotice(kind: string, note: { title: string; body: string; sessionId?: string | null }): void {
  if (!notificationsEnabled()) return
  const now = Date.now()
  const key = `${kind}:${note.sessionId ?? ''}`
  if ((!kind.startsWith('job') && now < quietUntil) || now - (lastSent.get(key) ?? -Infinity) < THROTTLE_MS) return // a job's notice is no replay
  lastSent.set(key, now)
  void window.shell.notify(note)
}

/** Tell the user when something finishes while the window is out of sight: a reply in the open chat, and a scheduled job
 *  ending with a different result. In-app only; nothing leaves the machine and nothing is sent when the window is focused. */
export function watchNotifications(): () => void {
  let cronSeen: Record<string, string> = {}
  const remember = () => Object.fromEntries(useSessions.getState().jobs.map(j => [j.job_id, `${j.last_status ?? ''}|${j.last_run_at ?? ''}`]))

  quietUntil = Date.now() + QUIET_MS
  lastSent.clear()
  const offStatus = window.gw.onStatus(status => { if (status.state === 'ready') quietUntil = Date.now() + QUIET_MS })
  const off = window.gw.onEvent(event => {
    // C8: notify out-of-sight on replies (any watched session, not only the open one), approvals, clarifications, and errors.
    if (event.type === 'message.complete' && !queuedSettlement(event) && away()) {
      const sid = event.session_id ?? useChat.getState().sessionId
      const row = useSessions.getState().rows.find(r => r.session_id === sid)
      sendNotice('complete', {
        title: row?.title ? `Hermes: ${row.title}` : 'Hermes finished a turn',
        body: clean(String(event.payload?.text ?? '')) || 'The turn finished.',
        sessionId: sid
      })
    }
    if (event.type === 'approval.request' && away()) {
      const cmd = clean(String(event.payload?.command ?? event.payload?.description ?? ''))
      sendNotice('approval', { title: 'Hermes needs your approval', body: cmd || 'A command is waiting for your approval.', sessionId: event.session_id ?? useChat.getState().sessionId })
    }
    if (event.type === 'error' && away() && event.session_id) {
      const msg = clean(String(event.payload?.message ?? event.payload?.error ?? ''))
      if (msg) sendNotice('error', { title: 'Hermes turn failed', body: msg, sessionId: event.session_id })
    }
    // A question waits for its answer with no time limit, so one that arrives out of sight has to say so.
    if ((event.type === 'clarify.request' || event.type === 'clarify_batch.request' || event.type === 'server_prompt.request') && away()) {
      const firstQ = Array.isArray(event.payload?.questions)
        ? event.payload.questions[0]?.question
        : event.payload?.question || event.payload?.prompt || event.payload?.method
      sendNotice('input', { title: 'Hermes needs your input', body: clean(String(firstQ ?? '')) || 'A turn is waiting for your answer.', sessionId: event.session_id ?? useChat.getState().sessionId })
    }
    // Like the cases above: only while the window is out of sight (the list still reloads either way, for the Cron row and the panel).
    if (event.type === 'cron.changed') {
      const outOfSight = away()
      void useSessions.getState().loadJobs().then(() => {
        const next = remember()
        if (outOfSight && Object.keys(cronSeen).length > 0) {
          for (const job of useSessions.getState().jobs) {
            const now = next[job.job_id]
            if (now === cronSeen[job.job_id] || !job.last_run_at) continue
            const failed = isFailedStatus(job.last_status)
            sendNotice(`job${job.job_id}`, { title: `${failed ? 'Job failed' : isStopped(job.last_status) ? 'Job stopped' : 'Job finished'}: ${job.name}`, body: `${job.last_status ?? 'finished'} · ${job.schedule}`, sessionId: null })
          }
        }
        cronSeen = next
      })
    }
  })
  void useSessions.getState().loadJobs().then(() => { cronSeen = remember() })
  return () => { off(); offStatus() }
}
