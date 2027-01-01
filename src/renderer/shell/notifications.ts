import { queuedSettlement } from '../chat/reduceTurn'
import { useChat } from '../chat/useChat'
import { isFailedStatus, isStopped } from '../cron/cronLogic'
import { useSessions } from '../sessions/useSessions'

const clean = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 180)
const NOTIFY_KEY = 'hermes-workstation:v1:notify'

export type NoticeKind = 'complete' | 'approval' | 'error' | 'input' | 'job'

export const NOTIFICATION_KINDS: ReadonlyArray<{ id: NoticeKind; label: string; description: string }> = [
  { id: 'complete', label: 'Reply finished', description: 'A reply finished in a conversation while the window is out of sight.' },
  { id: 'approval', label: 'Approval needed', description: 'A command waits for your approval, also in another conversation while this one is open.' },
  { id: 'error', label: 'Turn failed', description: 'A turn ended with an error while the window is out of sight.' },
  { id: 'input', label: 'Question waiting', description: 'Hermes asked a question, also in another conversation while this one is open.' },
  { id: 'job', label: 'Scheduled job finished', description: 'A scheduled job ended, failed or stopped while the window is out of sight.' }
]

export interface NotificationPrefs {
  /** The master switch. */
  off: boolean
  kinds: Record<NoticeKind, boolean>
}

const allOn = (): Record<NoticeKind, boolean> => ({ complete: true, approval: true, error: true, input: true, job: true })

/** Reads the stored preferences. The old single value ('off') still switches everything off. */
export function parseNotificationPrefs(raw: string | null): NotificationPrefs {
  if (raw === 'off') return { off: true, kinds: allOn() }
  if (!raw || raw === 'on') return { off: false, kinds: allOn() }
  try {
    const v = JSON.parse(raw) as { off?: unknown; kinds?: Record<string, unknown> } | null
    if (v && typeof v === 'object') {
      const kinds = allOn()
      for (const kind of NOTIFICATION_KINDS) if (typeof v.kinds?.[kind.id] === 'boolean') kinds[kind.id] = v.kinds[kind.id] as boolean
      return { off: v.off === true, kinds }
    }
  } catch { /* older plain value */ }
  return { off: false, kinds: allOn() }
}

export function readNotificationPrefs(): NotificationPrefs {
  try { return parseNotificationPrefs(localStorage.getItem(NOTIFY_KEY)) } catch { return parseNotificationPrefs(null) }
}

export function writeNotificationPrefs(prefs: NotificationPrefs): void {
  try { localStorage.setItem(NOTIFY_KEY, JSON.stringify(prefs)) } catch { /* a blocked store only loses persistence */ }
}

/** Respects the master switch (on by default). */
export function notificationsEnabled(): boolean {
  return !readNotificationPrefs().off
}

/** Native Desktop's rules: nothing for 4 s after a connection opens (a socket opening replays the approvals that wait), and one notice per kind and session per second. */
const QUIET_MS = 4000
const THROTTLE_MS = 1000
let quietUntil = 0
const lastSent = new Map<string, number>()

/** Away = hidden, or the OS window has lost focus (`data-focus`, kept by main.tsx, stays true while a canvas page has the focus). */
const away = (): boolean => document.hidden || document.documentElement.dataset.focus === 'false'

/** An approval or question in another conversation still matters while this window is focused on a different chat. */
const otherConversation = (sessionId?: string | null): boolean => {
  const open = useChat.getState().sessionId
  return Boolean(open && sessionId && sessionId !== open)
}

function sendNotice(kind: NoticeKind, note: { title: string; body: string; sessionId?: string | null }, throttleKey = ''): void {
  const prefs = readNotificationPrefs()
  if (prefs.off || !prefs.kinds[kind]) return
  const now = Date.now()
  const key = `${kind}:${note.sessionId ?? ''}:${throttleKey}`
  if ((kind !== 'job' && now < quietUntil) || now - (lastSent.get(key) ?? -Infinity) < THROTTLE_MS) return // a job's notice is no replay
  lastSent.set(key, now)
  void window.shell.notify(note)
}

/** Tell the user when something finishes while the window is out of sight: a reply in the open chat, and a scheduled job
 *  ending with a different result. Approvals and questions also surface from another conversation while focused. */
export function watchNotifications(): () => void {
  let cronSeen: Record<string, string> = {}
  const remember = () => Object.fromEntries(useSessions.getState().jobs.map(j => [j.job_id, `${j.last_status ?? ''}|${j.last_run_at ?? ''}`]))

  quietUntil = Date.now() + QUIET_MS
  lastSent.clear()
  const offStatus = window.gw.onStatus(status => { if (status.state === 'ready') quietUntil = Date.now() + QUIET_MS })
  const off = window.gw.onEvent(event => {
    // C8: notify out-of-sight on replies (any watched session, not only the open one), approvals, clarifications, and errors.
    // A silent completion is a wake Hermes chose not to answer: nothing finished that was asked for.
    if (event.type === 'message.complete' && !queuedSettlement(event) && !event.payload?.silent && away()) {
      const sid = event.session_id ?? useChat.getState().sessionId
      const row = useSessions.getState().rows.find(r => r.session_id === sid)
      sendNotice('complete', {
        title: row?.title ? `Hermes: ${row.title}` : 'Hermes finished a turn',
        body: clean(String(event.payload?.text ?? '')) || 'The turn finished.',
        sessionId: sid
      })
    }
    if (event.type === 'approval.request' && (away() || otherConversation(event.session_id))) {
      // The command of a scheduled or a paid job is a placeholder (`<cronjob_manage> ...`): its description says what it is.
      const described = /^(schedule|spend)/.test(String(event.payload?.approval_kind ?? ''))
      const cmd = clean(String((described ? event.payload?.description : event.payload?.command ?? event.payload?.description) ?? ''))
      sendNotice('approval', { title: 'Hermes needs your approval', body: cmd || 'A command is waiting for your approval.', sessionId: event.session_id ?? useChat.getState().sessionId })
    }
    if (event.type === 'error' && away() && event.session_id) {
      const msg = clean(String(event.payload?.message ?? event.payload?.error ?? ''))
      if (msg) sendNotice('error', { title: 'Hermes turn failed', body: msg, sessionId: event.session_id })
    }
    // A question waits for its answer with no time limit, so one that arrives out of sight or in another conversation has to say so.
    if ((event.type === 'clarify.request' || event.type === 'clarify_batch.request' || event.type === 'server_prompt.request') && (away() || otherConversation(event.session_id))) {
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
            sendNotice('job', { title: `${failed ? 'Job failed' : isStopped(job.last_status) ? 'Job stopped' : 'Job finished'}: ${job.name}`, body: `${job.last_status ?? 'finished'} · ${job.schedule}`, sessionId: null }, job.job_id)
          }
        }
        cronSeen = next
      })
    }
  })
  void useSessions.getState().loadJobs().then(() => { cronSeen = remember() })
  return () => { off(); offStatus() }
}
