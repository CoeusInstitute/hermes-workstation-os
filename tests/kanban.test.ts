import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { kanbanRefusal, visibleInTag } from '../src/shared/canvasPilot'
import {
  BOARD_ORDER,
  DEFAULT_KANBAN_FILTERS,
  STAGES,
  cardNote,
  columnMeta,
  computeBoardCounts,
  errorDetail,
  eventProse,
  filterAndSortBoard,
  formatKanbanReadSummary,
  formatTaskForChat,
  holdPatch,
  isAdminSummary,
  moveCardOptimistic,
  moveRefusal,
  normalizeBoard,
  overrideCreateFields,
  overridePatch,
  removeCardOptimistic,
  shortId,
  slugifyBoardName,
  type KanbanBoard,
  type KanbanTask,
  type KanbanTaskDetail,
  outcome,
} from '../src/shared/kanban'
import { routeVoiceUtterance } from '../src/shared/voiceControl'
import { captureLoadoutItems, loadoutItemLabel, validLoadouts } from '../src/renderer/viewport/loadouts'

const CLI = resolve(__dirname, '../cli/canvas.mjs')
const plan = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [CLI, '--plan', ...args], { encoding: 'utf8' }))

const makeTask = (over: Partial<KanbanTask> = {}): KanbanTask => ({
  id: 't_abc12345',
  title: 'Ship Workstation Kanban',
  status: 'ready',
  assignee: 'default',
  priority: 1,
  created_at: 1_700_000_000,
  ...over,
})

const makeBoard = (tasks: KanbanTask[]): KanbanBoard => {
  const by = new Map<string, KanbanTask[]>()
  for (const t of tasks) {
    const arr = by.get(t.status) ?? []
    arr.push(t)
    by.set(t.status, arr)
  }
  return {
    columns: [...by.entries()].map(([status, list]) => ({ status, count: list.length, tasks: list })),
    tenants: [...new Set(tasks.map(t => t.tenant).filter((x): x is string => Boolean(x)))],
    assignees: [...new Set(tasks.map(t => t.assignee).filter((x): x is string => Boolean(x)))],
    latest_event_id: 42,
    now: 1_700_000_500,
  }
}

describe('Kanban shared workflow & board helpers', () => {
  it('offers a move only where Hermes accepts it and the card would stay', () => {
    const at = (status: string, parents = 0) => makeTask({ status, link_counts: { parents, children: 0 } })
    // Lanes only an agent can put a card in.
    expect(moveRefusal(at('ready'), 'running')).toMatch(/agents start work/i)
    expect(moveRefusal(at('ready'), 'review')).toMatch(/hands in/i)
    // Todo promotes a card that waits on nothing within a minute, so a drop there would start the work it meant to pause.
    expect(moveRefusal(at('ready'), 'todo')).toMatch(/waits? on another card/i)
    expect(moveRefusal(at('ready', 1), 'todo')).toBeNull()
    // Not in Hermes's table of manual moves.
    expect(moveRefusal(at('triage'), 'done')).toMatch(/cannot go straight/i)
    expect(moveRefusal(at('done'), 'blocked')).toMatch(/cannot go straight/i)
    expect(moveRefusal(at('ready'), 'ready')).toMatch(/already/i)
    for (const from of ['triage', 'scheduled', 'blocked', 'review', 'done', 'archived']) expect(moveRefusal(at(from), 'ready')).toBeNull()
    for (const from of BOARD_ORDER.filter(s => s !== 'scheduled')) expect(moveRefusal(at(from), 'scheduled')).toBeNull()
  })

  it('shows every lane in exactly one column', () => {
    expect(STAGES.flatMap(s => s.lanes).sort()).toEqual([...BOARD_ORDER].sort())
  })

  it('carries a start time the way the dashboard route reads it', () => {
    expect(holdPatch('2027-01-04T14:00:00.000Z')).toEqual({ status: 'scheduled', block_reason: 'SCHEDULED_UNTIL=2027-01-04T14:00:00.000Z' })
    expect(holdPatch().block_reason).not.toContain('SCHEDULED_UNTIL')
    expect(isAdminSummary(holdPatch().block_reason)).toBe(true)
    expect(isAdminSummary(holdPatch('2027-01-04T14:00:00.000Z').block_reason)).toBe(true)
    expect(isAdminSummary('Which staging project should I use?')).toBe(false)
  })

  it('says what is happening to a card, and warns when nothing will', () => {
    const now = 1_700_000_500
    const ctx = { defaultAgent: '', autoPlan: true, now }
    expect(cardNote(makeTask({ status: 'ready', assignee: null }), ctx)).toMatchObject({ tone: 'ng', text: expect.stringMatching(/will not start/i) })
    expect(cardNote(makeTask({ status: 'ready', assignee: null }), { ...ctx, defaultAgent: 'default' }).tone).toBeUndefined()
    expect(cardNote(makeTask({ status: 'running', last_heartbeat_at: now - 30, current_run_started_at: now - 600 }), ctx)).toMatchObject({ tone: 'ps', text: 'Working for 10m' })
    expect(cardNote(makeTask({ status: 'running', last_heartbeat_at: now - 200 }), ctx)).toMatchObject({ tone: 'ng', text: 'No signal for 3m' })
    expect(cardNote(makeTask({ status: 'blocked', block_kind: 'needs_input', latest_summary: 'Which one?' }), ctx)).toMatchObject({ tone: 'rk', text: 'Needs your answer', detail: 'Which one?' })
    expect(cardNote(makeTask({ status: 'triage' }), ctx)).toMatchObject({ text: 'Hermes plans and starts this next', quiet: true })
    expect(cardNote(makeTask({ status: 'triage', block_recurrences: 2 }), ctx)).toEqual({ text: 'Blocked again for the same reason, waiting for you', tone: 'rk', detail: undefined })
    expect(cardNote(makeTask({ status: 'todo', link_counts: { parents: 2, children: 0 } }), ctx).text).toBe('Waits for 2 other cards')
    expect(cardNote(makeTask({ status: 'scheduled', latest_summary: 'On hold until started by hand' }), ctx)).toEqual({ text: 'On hold until you start it' })
  })

  it('filters, sorts, focuses active lanes, and moves/removes optimistically', () => {
    const t1 = makeTask({ id: 't_111111', title: 'Alpha triage', status: 'triage', priority: 0, created_at: 100, tenant: 'infra' })
    const t2 = makeTask({ id: 't_222222', title: 'Urgent ready', status: 'ready', priority: 3, created_at: 200, assignee: 'reviewer' })
    const t3 = makeTask({ id: 't_333333', title: 'Low ready', status: 'ready', priority: 1, created_at: 50, assignee: 'default' })
    const board = makeBoard([t1, t2, t3])

    const counts = computeBoardCounts(board)
    expect(counts.total).toBe(3)
    expect(counts.ready).toBe(2)

    const activeOnly = filterAndSortBoard(board, { ...DEFAULT_KANBAN_FILTERS, focusActive: true })
    expect(activeOnly.map(c => c.status)).toEqual(['ready', 'running', 'review', 'blocked'])

    const byPriority = filterAndSortBoard(board, { ...DEFAULT_KANBAN_FILTERS, sort: 'priority' })
    const readyCol = byPriority.find(c => c.status === 'ready')!
    expect(readyCol.tasks.map(t => t.id)).toEqual(['t_222222', 't_333333'])

    const searched = filterAndSortBoard(board, { ...DEFAULT_KANBAN_FILTERS, search: 'alpha' })
    expect(searched.flatMap(c => c.tasks).map(t => t.id)).toEqual(['t_111111'])

    const moved = moveCardOptimistic(board, 't_111111', 'ready')
    expect(moved.columns.find(c => c.status === 'ready')?.tasks.some(t => t.id === 't_111111')).toBe(true)
    expect(moved.columns.find(c => c.status === 'triage')?.count).toBe(0)

    const removed = removeCardOptimistic(moved, 't_111111')
    expect(removed.columns.flatMap(c => c.tasks).some(t => t.id === 't_111111')).toBe(false)
  })

  it('produces clean model override patches and create payloads', () => {
    expect(overridePatch({ provider: 'openrouter', model: 'anthropic/claude-sonnet', effort: 'high' })).toEqual({
      model_override: 'anthropic/claude-sonnet',
      provider_override: 'openrouter',
      reasoning_effort: 'high',
    })
    expect(overridePatch({ provider: null, model: null, effort: null })).toEqual({
      clear_model_override: true,
      clear_reasoning_effort: true,
    })
    expect(overrideCreateFields({ provider: 'openrouter', model: 'x/y', effort: null })).toEqual({
      model_override: 'x/y',
      provider_override: 'openrouter',
    })
  })

  it('formats error details, event prose, board slugs, canvas read summaries, and chat briefs', () => {
    expect(errorDetail(new Error("Error invoking remote method 'kanban:task-patch': Error: 409: {\"detail\":\"open parents block ready\"}"))).toBe('open parents block ready')
    expect(shortId('t_deadbeef99')).toBe('deadbe')
    expect(slugifyBoardName('Platform — Q1!')).toBe('platform-q1')
    expect(columnMeta('running').tone).toBe('var(--ps)')
    expect(columnMeta(undefined).label).toBe('Todo')

    // Regression: real Hermes /api/plugins/kanban/board wire shape uses `columns: [{ name, tasks }]`
    const wire = normalizeBoard({
      columns: [{ name: 'triage', tasks: [makeTask({ id: 't_w1', status: 'triage' })] } as unknown as KanbanBoard['columns'][number]],
      tenants: [],
      assignees: [],
    })!
    expect(wire.columns[0].status).toBe('triage')
    expect(computeBoardCounts(wire).total).toBe(1)
    expect(filterAndSortBoard(wire, DEFAULT_KANBAN_FILTERS).find(c => c.status === 'triage')?.count).toBe(1)
    expect(eventProse({ id: 1, task_id: 't_1', kind: 'status', payload: { status: 'ready', requested_status: 'ready' }, created_at: 1 })).toBe('Moved to Ready')
    expect(eventProse({ id: 2, task_id: 't_1', kind: 'heartbeat', payload: null, created_at: 1 })).toBe('Heartbeat')
    expect(eventProse({ id: 3, task_id: 't_1', kind: 'completed', payload: { summary: 'Report written', missing_artifacts: ['report.pdf'] }, created_at: 1 })).toBe('Finished: Report written (file not found: report.pdf)')

    const board = makeBoard([makeTask({ id: 't_99', title: 'Audit gateway', status: 'blocked', block_kind: 'capability', priority: 2 })])
    const detail: KanbanTaskDetail = {
      task: { ...makeTask({ id: 't_99', title: 'Audit gateway' }), body: 'Check TLS and headers', created_by: 'alex', workspace_kind: 'worktree', workspace_path: 'D:/repo' },
      runs: [],
      comments: [],
      events: [],
      attachments: [],
      links: { parents: ['t_old'], children: [] },
      link_tasks: [{ id: 't_old', title: 'Rotate the certificate', status: 'archived' }],
    }
    const summary = formatKanbanReadSummary({
      boardSlug: 'default',
      board,
      filters: { ...DEFAULT_KANBAN_FILTERS, assignee: 'default' },
      openTaskId: 't_99',
      openDetail: detail,
      selectedIds: ['t_99'],
      streamState: 'live',
      notes: { defaultAgent: '', autoPlan: true, now: 1_700_000_500 },
    })
    expect(summary).toContain('board: default')
    expect(summary).toContain('Filtered view, other cards are hidden: @default')
    expect(summary).toContain('Selected in UI: t_99')
    expect(summary).toContain('- Audit gateway (t_99, @default, high): Needs access or a tool')
    expect(summary).toContain('Check TLS and headers')
    const brief = formatTaskForChat(detail, 'default')
    expect(brief).toContain('Waits on: t_old Rotate the certificate [archived]')
    expect(brief).toContain('`t_99`')
    expect(brief).toContain('Check TLS and headers')
    expect(brief).toContain('D:/repo')
  })
})

describe('Kanban canvas bridge, loadouts & voice routing', () => {
  it('exposes kanban in prompt tag and enforces kanbanRefusal permissions (positive control)', () => {
    expect(visibleInTag('kanban')).toBe(true)
    const now = 10_000
    // Foreground conversation may drive Kanban view
    expect(kanbanRefusal({ kind: 'kanban' }, { session: 's1', foreground: true }, undefined, now)).toBeNull()
    // Non-kanban tab is refused
    expect(kanbanRefusal({ kind: 'web' }, { session: 's1', foreground: true }, undefined, now)).toMatch(/not the Kanban tab/i)
    // Background session that does NOT own the tab is refused
    expect(kanbanRefusal({ kind: 'kanban', owner: 'other' }, { session: 'bg1', foreground: false }, undefined, now)).toMatch(/only the open conversation/i)
    // Background session that DOES own the tab is allowed
    expect(kanbanRefusal({ kind: 'kanban', owner: 'bg1' }, { session: 'bg1', foreground: false }, undefined, now)).toBeNull()
    // Active lock from another session is refused
    expect(kanbanRefusal({ kind: 'kanban' }, { session: 's2', foreground: true }, { session: 's1', at: now - 5_000 }, now)).toMatch(/another Hermes session/i)
  })

  it('plans canvas open kanban[:board] and canvas kanban subcommands cleanly', () => {
    expect(plan('open', 'kanban')).toEqual({ action: 'open', body: { kind: 'kanban' } })
    expect(plan('open', 'kanban:infra')).toEqual({ action: 'open', body: { kind: 'kanban', board: 'infra' } })
    expect(plan('kanban', 'board', 'infra')).toEqual({ action: 'kanban', body: { op: 'board', slug: 'infra' } })
    expect(plan('kanban', 'focus', 't_abc123')).toEqual({ action: 'kanban', body: { op: 'focus', taskId: 't_abc123' } })
    expect(plan('kanban', 'focus', '--clear')).toEqual({ action: 'kanban', body: { op: 'focus', taskId: '' } })
    expect(plan('kanban', 'filter', '--assignee', 'default', '--active', '--search', 'auth')).toEqual({
      action: 'kanban',
      body: { op: 'filter', assignee: 'default', active: true, search: 'auth' },
    })
    expect(plan('kanban', 'filter', '--clear')).toEqual({ action: 'kanban', body: { op: 'filter', clear: true } })
    expect(plan('kanban', 'refresh')).toEqual({ action: 'kanban', body: { op: 'refresh' } })
    expect(plan('kanban', 'new', 'triage')).toEqual({ action: 'kanban', body: { op: 'new', lane: 'triage' } })
  })

  it('round-trips kanban tabs in saved loadouts and matches voice open-kanban', () => {
    const items = captureLoadoutItems([{ id: 'graph', kind: 'graph' }, { id: 'kanban', kind: 'kanban' }])
    expect(items).toEqual([{ kind: 'kanban' }])
    expect(loadoutItemLabel({ kind: 'kanban' })).toBe('Kanban')
    const validated = validLoadouts([{ id: 'l1', name: 'Ops', items: [{ kind: 'kanban' }], updatedAt: 1 }])
    expect(validated[0].items).toEqual([{ kind: 'kanban' }])

    const routed = routeVoiceUtterance('open kanban', {
      source: 'main',
      activeTab: null,
      tabs: [],
      bookmarks: [],
      loadouts: [],
      recipes: [],
      approvedApps: [],
      hasDraft: false,
      hasAttachments: false,
      numbersActive: false,
      lastReceipt: null,
      unprefixedHarness: 'smart',
    })
    expect(routed.lane).toBe('direct')
    if (routed.lane === 'direct') {
      expect(routed.actions).toEqual([{ kind: 'shell', action: 'open-kanban' }])
    }
  })

  it('finishes a card with the words of its agent, but never with an open question', () => {
    expect(outcome({ status: 'review', latest_summary: ' Twelve charts match. ' }, 'Approved by hand')).toBe('Twelve charts match.')
    expect(outcome({ status: 'blocked', latest_summary: 'Which colour?' }, 'Marked done by hand')).toBe('Marked done by hand')
    expect(outcome({ status: 'ready', latest_summary: null }, 'Marked done by hand')).toBe('Marked done by hand')
  })
})
