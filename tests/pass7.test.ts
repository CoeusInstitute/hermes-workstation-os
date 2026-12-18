import { describe, expect, it } from 'vitest'
import { composerText, rank, score, sections } from '../src/renderer/palette/paletteLogic'
import { statusTone, humanSchedule, latestRunFor, nextRunLabel, type CronJob } from '../src/renderer/cron/cronLogic'

const NOW = new Date(2026, 10, 12, 9, 0, 0).getTime()

describe('palette ranking', () => {
  const items = [
    { id: 's1', kind: 'session' as const, title: 'Build alternative Hermes desktop UI shell', detail: 'claude-fable-5.2' },
    { id: 's2', kind: 'session' as const, title: 'Fix session harvest cron', detail: 'claude-opus-5.5' },
    { id: 'n1', kind: 'note' as const, title: 'Hermes Workstation', detail: '04 Tools & Plugins' },
    { id: 'c1', kind: 'command' as const, title: '/compact', detail: 'Compress the conversation' }
  ]
  it('puts an exact title first, then a title prefix, then a word start, then a detail match', () => {
    expect(rank(items, 'hermes workstation')[0].id).toBe('n1')
    expect(rank(items, 'hermes').map(i => i.id).slice(0, 2)).toEqual(['n1', 's1'])
    expect(rank(items, 'cron')[0].id).toBe('s2')
    expect(rank(items, 'fable')[0].id).toBe('s1')
  })
  it('finds letters in order, and nothing when they are not there', () => {
    expect(score('hw', 'Hermes Workstation')).toBeGreaterThan(0)
    expect(rank(items, 'zzz')).toEqual([])
  })
  it('keeps every item for an empty query, capped by the limit', () => {
    expect(rank(items, '   ').length).toBe(4)
    expect(rank(items, '', 2).length).toBe(2)
  })
  it('groups in action, session, note, skill, command order', () => {
    expect(sections([...items, { id: 'a', kind: 'action', title: 'New session' } as any]).map(s => s.label))
      .toEqual(['Actions', 'Sessions', 'Notes', 'Commands'])
  })
  it('fills the message field for commands and skills only', () => {
    expect(composerText('command', '/compact')).toBe('/compact ')
    expect(composerText('skill', 'demo-skill')).toBe('/demo-skill ')
    expect(composerText('session', 'Fix cron')).toBe('')
  })
})

describe('cron labels', () => {
  it('reads common schedules in words', () => {
    expect(humanSchedule('0 8 * * *')).toBe('daily 08:00')
    expect(humanSchedule('15 8 * * *')).toBe('daily 08:15')
    expect(humanSchedule('*/15 * * * *')).toBe('every 15 min')
    expect(humanSchedule('30 * * * *')).toBe('hourly at :30')
    expect(humanSchedule('0 12 * * 3')).toBe('Wednesdays 12:00')
    expect(humanSchedule('which day')).toBe('which day')
  })
  it('says when the next run is, or why there is none', () => {
    const job = (patch: Partial<CronJob> = {}): CronJob => ({ job_id: 'j', name: 'n', schedule: '0 8 * * *', enabled: true, state: 'scheduled', ...patch })
    expect(nextRunLabel(job({ next_run_at: new Date(NOW + 14 * 60_000).toISOString() }), NOW)).toBe('in 14 min')
    expect(nextRunLabel(job({ next_run_at: new Date(NOW + 3 * 3600_000).toISOString() }), NOW)).toBe('in 3 h')
    expect(nextRunLabel(job({ next_run_at: new Date(NOW - 1000).toISOString() }), NOW)).toBe('due now')
    expect(nextRunLabel(job({ enabled: false, paused_reason: 'paused by hand' }), NOW)).toBe('paused: paused by hand')
    expect(nextRunLabel(job({ next_run_at: null }), NOW)).toBe('not scheduled')
  })
  it('tones the last run', () => {
    const job = (patch: Partial<CronJob> = {}) => ({ job_id: 'j', name: 'n', schedule: '* * * * *', ...patch }) as CronJob
    expect(statusTone(job({ last_status: 'ok' }))).toBe('ok')
    expect(statusTone(job({ last_status: 'error' }))).toBe('failed')
    expect(statusTone(job({ state: 'running' }))).toBe('running')
    expect(statusTone(job({}))).toBe('never')
    expect(statusTone(job({ enabled: false }))).toBe('paused')
  })
  it('finds the newest scheduled run of a job by its title', () => {
    const rows = [
      { session_id: 'a', title: 'Sample Digest 8am · Nov 11 08:00', source: 'cron', started_at: 1, last_active_at: 1 } as any,
      { session_id: 'b', title: 'Sample Digest 8am · Nov 12 08:00', source: 'cron', started_at: 2, last_active_at: 2 } as any,
      { session_id: 'c', title: 'Sample Digest 8am extra', source: 'local', started_at: 3, last_active_at: 3 } as any,
      { session_id: 'd', title: 'Sample Digest 1pm · Nov 12 13:00', source: 'cron', started_at: 4, last_active_at: 4 } as any
    ]
    expect(latestRunFor({ job_id: 'j', name: 'Sample Digest 8am', schedule: '0 8 * * *' }, rows)?.session_id).toBe('b')
    expect(latestRunFor({ job_id: 'j', name: 'Nothing', schedule: '0 8 * * *' }, rows)).toBeUndefined()
  })
})
