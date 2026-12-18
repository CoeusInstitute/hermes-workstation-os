import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { applyManual, DEFAULT_PREFS, edgeScroll, filterSummary, folderChoices, groupSessions, hiddenByFilters, liveFolders, matchesFilters, MAX_MANUAL, moveInOrder, needsYou, parseOrder, parsePrefs, prefsChanged, pruneOrder, reorderSessions, type SessionRow, statusOf, stepTarget } from '../src/renderer/sessions/groupSessions'

// Wednesday 2026-11-11 15:00 local time.
const NOW = new Date(2026, 10, 11, 15, 0, 0).getTime() / 1000
const at = (m: number, d: number, h = 12) => new Date(2026, m - 1, d, h).getTime() / 1000
const row = (id: string, last: number, extra: Partial<SessionRow> = {}): SessionRow =>
  ({ session_id: id, title: id, source: 'local', model: 'm', message_count: 1, running: false, pinned: false, started_at: last, last_active_at: last, ...extra })
const ids = (rows: SessionRow[]) => rows.map(r => r.session_id)
const flat = (groups: ReturnType<typeof groupSessions>) => groups.flatMap(g => ids(g.rows))

const rows = [
  row('ask', at(11, 11, 14), { running: true, cwd: 'D:\\work\\alpha' }), // a question is waiting: also running
  row('run', at(11, 11, 13), { running: true, cwd: 'D:\\work\\alpha' }),
  row('sub', at(11, 11, 12), { subs: 2, cwd: 'D:\\work\\beta' }), // its own turn is over, its sub-agents work
  row('new', at(11, 11, 11), { cwd: 'D:\\work\\beta' }), // unread
  row('idle', at(11, 11, 10), { cwd: 'D:/work/alpha/' }), // the same folder, written the other way
  row('bare', at(11, 11, 9)),
  row('pin', at(11, 11, 8), { pinned: true, cwd: 'D:\\work\\gamma' }),
  row('cron', at(11, 11, 7), { source: 'cron', running: true, cwd: 'D:\\work\\alpha' })
]
const marks = { needs: new Set(['ask']), unread: new Set(['new', 'run', 'ask']) }
const only = (f: Parameters<typeof groupSessions>[2]) => flat(groupSessions(rows, NOW, { ...marks, ...f })).sort()

describe('status', () => {
  it('is one status per row, in Desktop\'s order: needs you, running, unread, idle', () => {
    expect(Object.fromEntries(rows.map(r => [r.session_id, statusOf(r, marks)]))).toEqual({ ask: 'needs', run: 'running', sub: 'running', new: 'unread', idle: 'idle', bare: 'idle', pin: 'idle', cron: 'running' })
  })
  it.each([
    ['needs', ['ask']], ['running', ['run', 'sub']], ['unread', ['new']], ['idle', ['bare', 'idle', 'pin']]
  ] as const)('%s alone lists exactly its rows (scheduled runs stay out, a pinned row is filtered too)', (status, want) => {
    expect(only({ statuses: [status] })).toEqual([...want])
  })
  it('several are alternatives; none (Any) is every row', () => {
    expect(only({ statuses: ['needs', 'unread'] })).toEqual(['ask', 'new'])
    expect(only({ statuses: [] })).toEqual(['bare', 'idle', 'new', 'pin', 'run', 'sub', 'ask'].sort())
  })
  it('a scheduled run is listed under its status once scheduled runs are shown', () => expect(only({ statuses: ['running'], includeCron: true })).toEqual(['cron', 'run', 'sub']))
  it('needs you is the open conversation when its own prompt waits, and the watched ones', () => {
    expect([...needsYou(['a', 'b'], 'o', true)].sort()).toEqual(['a', 'b', 'o'])
    expect([...needsYou(['a'], 'o', false)]).toEqual(['a'])
    expect([...needsYou([], null, true)]).toEqual([])
  })
})

describe('project (working folder)', () => {
  it('one folder, written either way (slashes, case, trailing slash)', () => expect(only({ folders: ['d:/work/alpha'] })).toEqual(['ask', 'idle', 'run']))
  it('several folders are alternatives, including a pinned row and the no-folder choice', () => {
    expect(only({ folders: ['d:/work/beta', 'd:/work/gamma'] })).toEqual(['new', 'pin', 'sub'])
    expect(only({ folders: [''] })).toEqual(['bare'])
  })
  it('the values are the loaded folders, most sessions first, none last, same names told apart', () => {
    const more = [...rows, row('x', at(11, 11, 6), { cwd: 'D:\\old\\alpha' })]
    const c = folderChoices(more.filter(r => r.source !== 'cron'))
    expect(c.map(f => [f.key, f.label, f.count])).toEqual([['d:/work/alpha', 'alpha · work', 3], ['d:/work/beta', 'beta', 2], ['d:/old/alpha', 'alpha · old', 1], ['d:/work/gamma', 'gamma', 1], ['', 'No folder', 1]])
    expect(c[0].hint).toBe('D:\\work\\alpha')
  })
  it('a stored folder that no row has any more narrows nothing', () => {
    expect(liveFolders(['d:/work/beta', 'd:/gone'], rows)).toEqual(['d:/work/beta'])
    expect(liveFolders(['d:/gone'], rows)).toEqual([])
    expect(liveFolders(['d:/work/beta'], [])).toEqual([])
  })
})

describe('status and project together, with every grouping, order and search', () => {
  const both = { statuses: ['running', 'unread'] as const, folders: ['d:/work/alpha'] }
  it.each(['date', 'folder', 'source', 'none'] as const)('both filters hold at once with %s', group => {
    expect(flat(groupSessions(rows, NOW, { ...marks, statuses: [...both.statuses], folders: both.folders, group })).sort()).toEqual(['run'])
  })
  it.each(['active', 'created', 'messages', 'cost'] as const)('%s order keeps working under a filter', order => {
    const out = flat(groupSessions(rows, NOW, { ...marks, statuses: ['running'], order, costs: { sub: 5, run: 1 } }))
    expect(out).toEqual(order === 'cost' ? ['sub', 'run'] : ['run', 'sub'])
  })
  it('the search narrows inside the filter, and a pinned row hidden by the filter stays hidden', () => {
    expect(only({ statuses: ['running'], query: 'SUB' })).toEqual(['sub'])
    expect(only({ statuses: ['running'], query: 'pin' })).toEqual([])
  })
  it('the date groups of a filtered list keep only rows of the filter', () => {
    const g = groupSessions(rows, NOW, { ...marks, folders: ['d:/work/gamma'] })
    expect(g.map(x => [x.label, ids(x.rows)])).toEqual([['PINNED', ['pin']]])
  })
})

describe('the hidden count', () => {
  it('counts what the filters hide, not scheduled runs and not what the search hides', () => {
    expect(hiddenByFilters(rows, { ...marks, statuses: ['running'] })).toBe(5) // ask, new, idle, bare, pin
    expect(hiddenByFilters(rows, { ...marks, statuses: ['running'], includeCron: true })).toBe(5)
    expect(hiddenByFilters(rows, { ...marks, statuses: ['running'], query: 'idle' })).toBe(1)
    expect(hiddenByFilters(rows, { ...marks, statuses: ['running'], folders: ['d:/work/beta'] })).toBe(6)
    expect(hiddenByFilters(rows, marks)).toBe(0)
  })
  it('shown plus hidden is every listed row', () => {
    const f = { ...marks, statuses: ['needs', 'idle'] as const }
    expect(flat(groupSessions(rows, NOW, { ...f, statuses: [...f.statuses] })).length + hiddenByFilters(rows, { ...f, statuses: [...f.statuses] })).toBe(7)
  })
  it('matchesFilters is the one rule', () => expect(rows.filter(r => matchesFilters(r, { ...marks, folders: ['d:/work/gamma'] })).map(r => r.session_id)).toEqual(['pin']))
})

describe('preferences', () => {
  it('an old stored running: true reads as Status Running; the new field wins when both are there', () => {
    expect(parsePrefs(JSON.stringify({ order: 'active', group: 'date', running: true, cron: false })).status).toEqual(['running'])
    expect(parsePrefs(JSON.stringify({ running: false })).status).toEqual([])
    expect(parsePrefs(JSON.stringify({ running: true, status: ['unread'] })).status).toEqual(['unread'])
  })
  it('unknown values fall back per field: a bad status is dropped, a bad folder entry too', () => {
    const p = parsePrefs(JSON.stringify({ status: ['idle', 'bogus', 'needs', 3], folders: ['d:/a', 4, null], group: 'nope' }))
    expect(p).toEqual({ ...DEFAULT_PREFS, status: ['needs', 'idle'], folders: ['d:/a'] })
  })
  it('the filters make the preference differ (the dot) and read as words (the tooltip)', () => {
    expect(prefsChanged({ ...DEFAULT_PREFS, status: ['idle'] })).toBe(true)
    expect(prefsChanged({ ...DEFAULT_PREFS, folders: ['d:/a'] })).toBe(true)
    expect(prefsChanged({ ...DEFAULT_PREFS, status: [], folders: [] })).toBe(false)
    expect(filterSummary({ status: ['running', 'unread'], folders: ['a', 'b'] })).toBe('Running or Unread, 2 folders')
    expect(filterSummary({ status: [], folders: ['a'] })).toBe('1 folder')
    expect(filterSummary(DEFAULT_PREFS)).toBe('')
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
  it('restores an old running: true as Status Running, writes the new fields, and Reset clears them', async () => {
    store[KEY] = JSON.stringify({ order: 'active', group: 'date', running: true, cron: false })
    const { useListPrefs } = await import('../src/renderer/sessions/useSessions')
    expect(useListPrefs.getState().prefs.status).toEqual(['running'])
    useListPrefs.getState().set({ folders: ['d:/work/alpha'] })
    expect(JSON.parse(store[KEY])).toEqual({ order: 'active', group: 'date', status: ['running'], folders: ['d:/work/alpha'], cron: false })
    useListPrefs.getState().reset()
    expect(JSON.parse(store[KEY])).toEqual(DEFAULT_PREFS)
  })
})

describe('the Filter menu (source pinned: it renders in the DOM)', () => {
  const src = readFileSync('src/renderer/sessions/Sidebar.tsx', 'utf8')
  it('stays one menu; the values of Status and Project open inline, one at a time, never a second panel', () => {
    expect(src.match(/<Menu bare/g)).toHaveLength(1)
    expect(src).toContain("setOpen(open === id ? null : id)")
    expect(src).toContain('aria-expanded={open}')
    expect(src).toContain('max-h-48 overflow-y-auto')
  })
  it('says the hidden count in one quiet line with its own Reset, and leaves the open conversation alone', () => {
    expect(src).toContain('hidden by filters')
    expect(src).toContain("onClick={() => setPrefs({ status: [], folders: [] })}")
    expect(src).toContain('hiddenByFilters(filtered,')
    expect(src).not.toMatch(/select\(null\)[^\n]*(hidden|filters)/)
  })
  it('keeps the empty-state Reset and the row menu\'s switch and line easy to find', () => {
    expect(src).toContain("setQuery(''); resetAll()")
    expect(src).toContain('switch (action) {')
    expect(src.match(/<RowMenu /g)).toHaveLength(1)
  })
})

describe('manual order: the pure logic', () => {
  const R = [row('a', at(11, 11, 14)), row('b', at(11, 11, 13)), row('c', at(11, 11, 12)), row('d', at(11, 11, 11))]
  it('applies the stored order; a session it does not know stands first, newest activity first', () => {
    expect(ids(applyManual(R, ['d', 'b', 'a']))).toEqual(['c', 'd', 'b', 'a'])
    expect(ids(applyManual([row('n1', at(11, 11, 8)), row('n2', at(11, 11, 9)), ...R], ['c']))).toEqual(['a', 'b', 'd', 'n2', 'n1', 'c'])
    expect(ids(applyManual(R, []))).toEqual(['a', 'b', 'c', 'd'])
  })
  it('Order Manual runs through one list with Group Date, and PINNED keeps its own manual order', () => {
    const rs = [...R, row('p1', at(11, 1), { pinned: true }), row('p2', at(11, 2), { pinned: true }), row('old', at(9, 1))]
    const g = groupSessions(rs, NOW, { order: 'manual', manual: ['old', 'p1', 'p2', 'd', 'c'] })
    expect(g.map(x => [x.label, ids(x.rows)])).toEqual([['PINNED', ['p1', 'p2']], ['ALL SESSIONS', ['a', 'b', 'old', 'd', 'c']]])
    expect(groupSessions(rs, NOW, { order: 'manual', manual: ['p2', 'p1'] })[0].rows.map(r => r.session_id)).toEqual(['p2', 'p1'])
  })
  it('with Group Folder or Source the manual order holds inside each group, and the group with the leading row comes first', () => {
    const rs = [row('x1', at(11, 11, 14), { cwd: 'D:\\p\\x' }), row('x2', at(11, 11, 13), { cwd: 'D:\\p\\x' }), row('y1', at(11, 11, 12), { cwd: 'D:\\p\\y' }), row('y2', at(11, 11, 11), { cwd: 'D:\\p\\y' })]
    const g = groupSessions(rs, NOW, { order: 'manual', group: 'folder', manual: ['y2', 'x2', 'y1', 'x1'] })
    expect(g.map(x => ids(x.rows))).toEqual([['y2', 'y1'], ['x2', 'x1']])
    // x rows are in the order, the y rows are new: they stand first, so their group does
    expect(groupSessions(rs.map(r => ({ ...r, source: r.session_id.startsWith('x') ? 'cli' : 'local' })), NOW, { order: 'manual', group: 'source', manual: ['x2', 'x1'] }).map(x => ids(x.rows))).toEqual([['y1', 'y2'], ['x2', 'x1']])
  })
  it('a filter hides rows without taking their place: they come back where they were', () => {
    const stored = ['a', 'b', 'c', 'd']
    // c is hidden; b is dragged before a: c keeps its slot in the stored order
    expect(moveInOrder(stored, ['a', 'b', 'd'], 'b', 'a')).toEqual(['b', 'a', 'c', 'd'])
    expect(moveInOrder(['a', 'c', 'b'], ['a', 'b'], 'b', 'a')).toEqual(['b', 'c', 'a'])
  })
  it('moves one id before or after another; an unknown row stands first and is placed with the rest', () => {
    expect(moveInOrder(['a', 'b', 'c'], ['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b'])
    expect(moveInOrder(['a', 'b', 'c'], ['a', 'b', 'c'], 'a', 'c', true)).toEqual(['b', 'c', 'a'])
    expect(moveInOrder(['a', 'b'], ['n', 'a', 'b'], 'b', 'n')).toEqual(['b', 'n', 'a'])
    expect(moveInOrder(['a', 'b'], ['a', 'b'], 'a', 'a')).toEqual(['a', 'b'])
    expect(moveInOrder(['a', 'b'], ['a', 'b'], 'a', 'zzz')).toEqual(['a', 'b'])
  })
  it('reads only a list of ids, drops repeats, keeps at most 500', () => {
    expect(parseOrder('["a","b","a",3,null,""]')).toEqual(['a', 'b'])
    expect(parseOrder('{"a":1}')).toEqual([])
    expect(parseOrder('nonsense')).toEqual([])
    expect(parseOrder(null)).toEqual([])
    const many = Array.from({ length: 700 }, (_, i) => `s${i}`)
    expect(parseOrder(JSON.stringify(many))).toHaveLength(MAX_MANUAL)
    expect(moveInOrder(many, many, 's699', 's0')).toHaveLength(MAX_MANUAL)
    expect(moveInOrder(many, many, 's699', 's0')[0]).toBe('s699')
  })
  it('drops the sessions that are gone; an empty list (a failed load) drops nothing', () => {
    expect(pruneOrder(['a', 'gone', 'c'], R)).toEqual(['a', 'c'])
    expect(pruneOrder(['a', 'gone'], [])).toEqual(['a', 'gone'])
  })
  it('a drop that changes nothing is none; while another order is chosen the order on screen is the start, the rest follow newest first', () => {
    const visible = ['b', 'a']
    expect(reorderSessions({ rows: R, visible, manualOn: false, stored: [], id: 'a', target: 'b', after: true })).toBeNull()
    expect(reorderSessions({ rows: R, visible, manualOn: false, stored: ['d', 'c'], id: 'a', target: 'b', after: false })).toEqual(['a', 'b', 'c', 'd'])
    // Manual already: the stored order is the base, not the screen
    expect(reorderSessions({ rows: R, visible, manualOn: true, stored: ['d', 'b', 'a', 'c'], id: 'a', target: 'b', after: false })).toEqual(['d', 'a', 'b', 'c'])
  })
  it('Alt+Up and Alt+Down step to the neighbour in the same group; none at its edge', () => {
    expect(stepTarget(['a', 'b', 'c'], 'b', -1)).toEqual({ target: 'a', after: false })
    expect(stepTarget(['a', 'b', 'c'], 'b', 1)).toEqual({ target: 'c', after: true })
    expect(stepTarget(['a', 'b', 'c'], 'a', -1)).toBeNull()
    expect(stepTarget(['a', 'b', 'c'], 'c', 1)).toBeNull()
    expect(stepTarget(['a'], 'zz', 1)).toBeNull()
  })
  it('the list scrolls by itself near its top and bottom edge, faster the nearer, never in the middle', () => {
    expect(edgeScroll(300, 100, 500)).toBe(0)
    expect(edgeScroll(100, 100, 500)).toBe(-14)
    expect(edgeScroll(120, 100, 500)).toBe(-7)
    expect(edgeScroll(500, 100, 500)).toBe(14)
    expect(edgeScroll(490, 100, 500)).toBe(11)
  })
  it('manual is a known order when stored, and Reset puts it back to Last active', () => {
    expect(parsePrefs(JSON.stringify({ order: 'manual' })).order).toBe('manual')
    expect(prefsChanged({ ...DEFAULT_PREFS, order: 'manual' })).toBe(true)
  })
})

describe('manual order: the stored array', () => {
  const KEY = 'hermes-workstation:v1:session-order'
  let store: Record<string, string>
  beforeEach(() => {
    store = {}
    vi.stubGlobal('localStorage', { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v }, removeItem: (k: string) => { delete store[k] } })
    vi.resetModules()
  })
  it('is read at start, written on every change, pruned when the list loads, and untouched by Reset', async () => {
    store[KEY] = JSON.stringify(['a', 'gone', 'b'])
    const { useSessionOrder, useListPrefs } = await import('../src/renderer/sessions/useSessions')
    expect(useSessionOrder.getState().ids).toEqual(['a', 'gone', 'b'])
    useSessionOrder.getState().prune([row('a', 1), row('b', 2)])
    expect(JSON.parse(store[KEY])).toEqual(['a', 'b'])
    useSessionOrder.getState().prune([])
    expect(JSON.parse(store[KEY])).toEqual(['a', 'b'])
    useSessionOrder.getState().set(['b', 'a'])
    useListPrefs.getState().set({ order: 'manual' })
    useListPrefs.getState().reset()
    expect(useListPrefs.getState().prefs.order).toBe('active')
    expect(JSON.parse(store[KEY])).toEqual(['b', 'a'])
  })
  it('the list load prunes the order', () => expect(readFileSync('src/renderer/sessions/useSessions.ts', 'utf8')).toContain('useSessionOrder.getState().prune(rows)'))
})

describe('manual order: the wiring in the sidebar (source pinned: it renders in the DOM)', () => {
  const src = readFileSync('src/renderer/sessions/Sidebar.tsx', 'utf8')
  it('Order has Manual with an icon, and the drag carries its own mime type and ignores every other', () => {
    expect(src).toContain("['manual', 'Manual',")
    expect(src).toContain("ListOrdered]")
    expect(src).toContain("export const SESSION_DRAG = 'application/x-hw-session'")
    expect(src.match(/types\.includes\(SESSION_DRAG\)\) return/g)).toHaveLength(2)
    expect(src).not.toMatch(/dataTransfer\.files/)
  })
  it('a row is draggable unless its title is being edited, and a drop is allowed only inside its own group, on a row, never on Show N more', () => {
    expect(src).toContain('draggable={!editing}')
    expect(src).toContain('data-group={group}')
    expect(src).toContain("closest<HTMLElement>('[data-session][data-group]')")
    expect(src).toContain('row.dataset.group !== from.group')
    expect(src).toMatch(/<button key=\{h\.session_id\}[^>]*data-session=\{h\.session_id\}(?![^>]*draggable)/) // "In all sessions" rows
  })
  it('the landing place is a thin accent line at low strength; the list scrolls itself at its edges', () => {
    expect(src).toContain('h-px bg-ac/40')
    expect(src).toContain('edgeScroll(e.clientY, box.top, box.bottom)')
  })
  it('Alt+Up and Alt+Down move a row and the focus stays on it; a drop while another order is on switches to Manual', () => {
    expect(src).toContain("e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')")
    expect(src).toContain('refocus.current = id')
    expect(src).toContain("if (prefs.order !== 'manual') setPrefs({ order: 'manual' })")
    expect(src).toContain('manual: manualIds')
  })
  it('Open beside is in the row menu switch', () => {
    expect(src).toContain("case 'beside': return openBeside(r.session_id)")
    expect(src).toMatch(/import \{[^}]*\bliveStores\b[^}]*\bopenBeside\b[^}]*\bpaneStore\b[^}]*\} from '\.\.\/chat\/panes'/) // audit 36: and the stores a row's orb and Needs you read
  })
})
