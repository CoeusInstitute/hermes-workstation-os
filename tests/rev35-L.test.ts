import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { capRows, DEFAULT_PREFS, GROUP_CAP, groupSessions, parsePrefs, prefsChanged, type SessionRow } from '../src/renderer/sessions/groupSessions'

// Wednesday 2026-11-11 15:00 local time.
const NOW = new Date(2026, 10, 11, 15, 0, 0).getTime() / 1000
const at = (m: number, d: number, h = 12) => new Date(2026, m - 1, d, h).getTime() / 1000
const row = (id: string, last: number, extra: Partial<SessionRow> = {}): SessionRow =>
  ({ session_id: id, title: id, source: 'local', model: 'm', message_count: 1, running: false, pinned: false, started_at: last, last_active_at: last, ...extra })
const ids = (rows: SessionRow[]) => rows.map(r => r.session_id)
const shape = (groups: ReturnType<typeof groupSessions>) => groups.map(g => [g.label, ids(g.rows)])

describe('order', () => {
  // a: oldest start, newest activity, few messages. b: newest start, most messages. c: in between.
  const rows = [
    row('a', at(11, 11, 14), { started_at: at(11, 11, 8), message_count: 2 }),
    row('b', at(11, 11, 10), { started_at: at(11, 11, 13), message_count: 40 }),
    row('c', at(11, 11, 12), { started_at: at(11, 11, 10), message_count: 9 })
  ]
  const flat = (order: 'active' | 'created' | 'messages') => ids(groupSessions(rows, NOW, { order, group: 'none' })[0].rows)
  it('last active is newest activity first', () => expect(flat('active')).toEqual(['a', 'c', 'b']))
  it('created is newest start first', () => expect(flat('created')).toEqual(['b', 'c', 'a']))
  it('messages is the longest conversation first', () => expect(flat('messages')).toEqual(['b', 'c', 'a']))
  it('equal message counts fall back to the newest activity', () => {
    const tie = [row('old', at(11, 10), { message_count: 5 }), row('new', at(11, 11), { message_count: 5 })]
    expect(ids(groupSessions(tie, NOW, { order: 'messages', group: 'none' })[0].rows)).toEqual(['new', 'old'])
  })
  it('date buckets follow the created clock when ordered by created', () => {
    const r = row('x', at(11, 11, 9), { started_at: at(10, 1) }) // active today, started long ago
    expect(shape(groupSessions([r], NOW, { order: 'active' }))).toEqual([['TODAY', ['x']]])
    expect(shape(groupSessions([r], NOW, { order: 'created' }))).toEqual([['OLDER', ['x']]])
  })
  it('orders inside every group, and the group with the leading session comes first', () => {
    const f = [row('p', at(11, 11, 9), { cwd: 'C:\\w\\p', message_count: 3 }), row('q', at(11, 11, 8), { cwd: 'C:\\w\\q', message_count: 50 }), row('q2', at(11, 11, 7), { cwd: 'C:\\w\\q', message_count: 60 })]
    expect(shape(groupSessions(f, NOW, { group: 'folder', order: 'active' }))).toEqual([['p', ['p']], ['q', ['q', 'q2']]])
    expect(shape(groupSessions(f, NOW, { group: 'folder', order: 'messages' }))).toEqual([['q', ['q2', 'q']], ['p', ['p']]])
  })
})

describe('group', () => {
  it('date: the default buckets', () => {
    const rows = [row('t', at(11, 11, 9)), row('y', at(11, 10)), row('o', at(10, 1))]
    expect(shape(groupSessions(rows, NOW))).toEqual([['TODAY', ['t']], ['YESTERDAY', ['y']], ['OLDER', ['o']]])
  })
  it('folder: last segment as heading, whole path as hover, sessions without one last', () => {
    const rows = [
      row('none', at(11, 11, 14)),
      row('w', at(11, 11, 13), { cwd: 'C:\\Projects\\hermes-workstation-os\\' }),
      row('w2', at(11, 11, 12), { cwd: 'c:/projects/hermes-workstation-os' }), // same folder, written another way
      row('h', at(11, 11, 11), { cwd: '/home/m' })
    ]
    const groups = groupSessions(rows, NOW, { group: 'folder' })
    expect(shape(groups)).toEqual([['hermes-workstation-os', ['w', 'w2']], ['m', ['h']], ['No folder', ['none']]])
    expect(groups[0].hint).toBe('C:\\Projects\\hermes-workstation-os\\')
  })
  it('folder: two folders with the same name are told apart by their parent', () => {
    const rows = [row('a', at(11, 11, 13), { cwd: 'C:\\x\\docs' }), row('b', at(11, 11, 12), { cwd: 'C:\\y\\docs' })]
    expect(groupSessions(rows, NOW, { group: 'folder' }).map(g => g.label)).toEqual(['docs · x', 'docs · y'])
  })
  it('source: this window and Desktop together, command line, scheduled, sub-agent', () => {
    const rows = [
      row('gui', at(11, 11, 14), { source: 'gui' }), row('local', at(11, 11, 13), { source: 'local' }), row('tui', at(11, 11, 12), { source: 'tui' }),
      row('cli', at(11, 11, 11), { source: 'cli' }), row('cron', at(11, 11, 10), { source: 'cron' }), row('sub', at(11, 11, 9), { source: 'tool' }),
      row('tg', at(11, 11, 8), { source: 'telegram' }), row('blank', at(11, 11, 7), { source: '' })
    ]
    expect(shape(groupSessions(rows, NOW, { group: 'source', includeCron: true }))).toEqual([
      ['Desktop & Workstation', ['gui', 'local']], ['Command line', ['tui', 'cli']], ['Scheduled runs', ['cron']], ['Sub-agents', ['sub']], ['Telegram', ['tg']], ['Other', ['blank']]
    ])
  })
  it('none: one flat list', () => {
    const rows = [row('t', at(11, 11, 9)), row('o', at(10, 1))]
    expect(shape(groupSessions(rows, NOW, { group: 'none' }))).toEqual([['ALL SESSIONS', ['t', 'o']]])
  })
  it.each(['date', 'folder', 'source', 'none'] as const)('pinned stays on top with %s', group => {
    const rows = [row('new', at(11, 11, 14), { cwd: '/a' }), row('pin', at(1, 1), { pinned: true, cwd: '/b' })]
    const groups = groupSessions(rows, NOW, { group })
    expect(groups[0].label).toBe('PINNED')
    expect(ids(groups[0].rows)).toEqual(['pin'])
  })
})

describe('filters and search combine with every grouping', () => {
  const rows = [
    row('run', at(11, 11, 9), { running: true, cwd: '/a', title: 'build the thing' }), row('idle', at(11, 11, 8), { cwd: '/a' }),
    row('sub', at(11, 11, 7), { subs: 2, cwd: '/b' }), row('cron', at(11, 11, 6), { source: 'cron', running: true, cwd: '/b' })
  ]
  it.each(['date', 'folder', 'source', 'none'] as const)('only running (sub-agents count, cron stays out) with %s', group => {
    const all = groupSessions(rows, NOW, { group, statuses: ['running'] }).flatMap(g => ids(g.rows))
    expect(all.sort()).toEqual(['run', 'sub'])
    expect(groupSessions(rows, NOW, { group, statuses: ['running'], includeCron: true }).flatMap(g => ids(g.rows)).sort()).toEqual(['cron', 'run', 'sub'])
  })
  it.each(['date', 'folder', 'source', 'none'] as const)('search keeps working with %s and drops empty groups', group => {
    const groups = groupSessions(rows, NOW, { group, query: 'BUILD' })
    expect(groups.flatMap(g => ids(g.rows))).toEqual(['run'])
  })
})

describe('the cap', () => {
  const many = Array.from({ length: GROUP_CAP + 5 }, (_, i) => row(`r${i}`, at(11, 11, 9) - i))
  it('folds a group of more than 30 to its first 30 and opens fully', () => {
    const g = groupSessions(many, NOW)[0]
    expect(g.rows).toHaveLength(GROUP_CAP + 5)
    expect(ids(capRows(g.rows, false))).toEqual(ids(g.rows.slice(0, GROUP_CAP)))
    expect(capRows(g.rows, true)).toHaveLength(GROUP_CAP + 5)
  })
  it('leaves a group of exactly 30 alone', () => expect(capRows(many.slice(0, GROUP_CAP), false)).toHaveLength(GROUP_CAP))
})

describe('preferences', () => {
  it('an unknown stored value falls back to its default, field by field', () => {
    expect(parsePrefs(JSON.stringify({ order: 'tokens', group: 'folder', status: 'yes', folders: 7, cron: true }))).toEqual({ order: 'active', group: 'folder', status: [], folders: [], cron: true })
  })
  it.each([null, '', 'not json', '[]', '7', 'null'])('unreadable %j gives the defaults', raw => expect(parsePrefs(raw)).toEqual(DEFAULT_PREFS))
  it('says when anything differs from the defaults', () => {
    expect(prefsChanged(DEFAULT_PREFS)).toBe(false)
    expect(prefsChanged({ ...DEFAULT_PREFS, order: 'created' })).toBe(true)
    expect(prefsChanged({ ...DEFAULT_PREFS, group: 'none' })).toBe(true)
    expect(prefsChanged({ ...DEFAULT_PREFS, status: ['running'] })).toBe(true)
    expect(prefsChanged({ ...DEFAULT_PREFS, cron: true })).toBe(true)
  })
})

describe('the stored object', () => {
  const KEY = 'hermes-workstation:v1:session-list'
  let store: Record<string, string>
  beforeEach(() => {
    store = {}
    vi.stubGlobal('localStorage', { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v }, removeItem: (k: string) => { delete store[k] } })
    vi.resetModules()
  })
  it('is restored at start, written as one object on change, and reset puts the defaults back', async () => {
    store[KEY] = JSON.stringify({ order: 'messages', group: 'source', status: ['running'], folders: [], cron: false })
    const { useListPrefs } = await import('../src/renderer/sessions/useSessions')
    expect(useListPrefs.getState().prefs).toEqual({ order: 'messages', group: 'source', status: ['running'], folders: [], cron: false })
    useListPrefs.getState().set({ group: 'folder' })
    expect(JSON.parse(store[KEY])).toEqual({ order: 'messages', group: 'folder', status: ['running'], folders: [], cron: false })
    useListPrefs.getState().reset()
    expect(useListPrefs.getState().prefs).toEqual(DEFAULT_PREFS)
    expect(JSON.parse(store[KEY])).toEqual(DEFAULT_PREFS)
  })
  it('starts from the defaults when nothing or garbage is stored', async () => {
    store[KEY] = '{{'
    const { useListPrefs } = await import('../src/renderer/sessions/useSessions')
    expect(useListPrefs.getState().prefs).toEqual(DEFAULT_PREFS)
  })
})

describe('the Filter menu (source pinned: it renders in the DOM)', () => {
  const src = readFileSync('src/renderer/sessions/Sidebar.tsx', 'utf8')
  it('stays one menu in the permanent header, and Reset filters resets the stored choices', () => {
    expect(src.match(/<Menu bare/g)).toHaveLength(1)
    expect(src.indexOf('<Menu bare')).toBeLessThan(src.indexOf('data-scroll="sessions"'))
    expect(src).toContain("setQuery(''); resetAll()")
    expect(src).toContain('const resetAll = () => { resetPrefs(); setShowArchived(false) }')
  })
})
