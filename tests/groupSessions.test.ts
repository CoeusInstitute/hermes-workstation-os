import { describe, expect, it } from 'vitest'
import { age, groupSessions, mergeSessions, type SessionRow, timeUntil } from '../src/renderer/sessions/groupSessions'

// Wednesday 2026-11-11 15:00 local time.
const NOW = new Date(2026, 10, 11, 15, 0, 0).getTime() / 1000
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime() / 1000
const row = (id: string, last: number, extra: Partial<SessionRow> = {}): SessionRow =>
  ({ session_id: id, title: id, source: 'local', model: 'm', message_count: 1, running: false, pinned: false, started_at: last, last_active_at: last, ...extra })

describe('groupSessions', () => {
  const rows = [
    row('today', at(2026, 11, 11, 9)),
    row('yesterday', at(2026, 11, 10)),
    row('monday', at(2026, 11, 9)),
    row('lastweek', at(2026, 11, 4)),
    row('old', at(2026, 10, 1)),
    row('pinned-old', at(2026, 9, 1), { pinned: true }),
    row('cron', at(2026, 11, 11, 13), { source: 'cron' })
  ]

  it('buckets by recency with pinned first and hides cron runs by default', () => {
    const groups = groupSessions(rows, NOW)
    expect(groups.map(g => [g.label, g.rows.map(r => r.session_id)])).toEqual([
      ['PINNED', ['pinned-old']],
      ['TODAY', ['today']],
      ['YESTERDAY', ['yesterday']],
      ['EARLIER THIS WEEK', ['monday']],
      ['LAST WEEK', ['lastweek']],
      ['OLDER', ['old']]
    ])
  })
  it('can include cron runs', () => {
    expect(groupSessions(rows, NOW, { includeCron: true })[1].rows.map(r => r.session_id)).toEqual(['cron', 'today'])
  })
  it('filters by a case-insensitive title match and drops empty groups', () => {
    expect(groupSessions(rows, NOW, { query: 'YESTER' }).map(g => g.label)).toEqual(['YESTERDAY'])
  })
  it('sorts each group newest first', () => {
    const two = [row('a', at(2026, 11, 11, 8)), row('b', at(2026, 11, 11, 10))]
    expect(groupSessions(two, NOW)[0].rows.map(r => r.session_id)).toEqual(['b', 'a'])
  })
  it('falls back to started_at for live rows without last_active_at', () => {
    const bare = { ...row('bare', at(2026, 11, 11, 9)), last_active_at: undefined }
    expect(groupSessions([bare], NOW)[0].label).toBe('TODAY')
  })
})

describe('mergeSessions', () => {
  it('keeps live rows first, marks them, and drops a stored duplicate', () => {
    const merged = mergeSessions([row('a', 2)], [row('a', 1), row('b', 1)])
    expect(merged.map(r => [r.session_id, r.live, r.last_active_at])).toEqual([['a', true, 2], ['b', false, 1]])
  })
})

describe('time labels', () => {
  const now = new Date(2026, 10, 11, 15, 0, 0).getTime()
  const plus = (minutes: number) => new Date(now + minutes * 60_000).toISOString()
  it('formats time until a run', () => {
    expect([timeUntil(plus(9), now), timeUntil(plus(19 * 60), now), timeUntil(plus(3 * 1440), now), timeUntil(plus(-5), now), timeUntil('nonsense', now)])
      .toEqual(['in 9 min', 'in 19 hr', 'in 3 d', 'due', 'due'])
  })
  it('formats age', () => {
    expect([age(NOW - 30, NOW), age(NOW - 7200, NOW), age(NOW - 3 * 86_400, NOW)]).toEqual(['1m', '2h', '3d'])
  })
})
