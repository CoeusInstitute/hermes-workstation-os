const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const dayClock = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
const yearDayClock = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })

/** A row's `timestamp` (unix seconds, as `session.transcript` reports it and as live rows are made): today the time only,
 *  any other day the date and the time, with the year when it is not this one. Empty for a row without one. */
export function formatStamp(seconds: number | undefined | null, now: number = Date.now()): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return ''
  const at = new Date(seconds * 1000)
  const today = new Date(now)
  if (at.toDateString() === today.toDateString()) return clock.format(at)
  return (at.getFullYear() === today.getFullYear() ? dayClock : yearDayClock).format(at)
}

/** How long a turn took (`Row.duration_s`, whole seconds), as Desktop's "turn took" shows it: `42s`, then `1:05`. */
export const formatDuration = (seconds: number): string => {
  const whole = Math.max(0, Math.round(seconds))
  return whole < 60 ? `${whole}s` : `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}
