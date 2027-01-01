// @vitest-environment jsdom
// The board keeps reading while agents write, and an older read never lands after a newer one (Desktop 5727bce3a9).
import { cleanup, render, screen } from '@testing-library/react'
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TaskModal } from '../src/renderer/kanban/TaskModal'
import { useKanbanStore } from '../src/renderer/kanban/useKanbanStore'
import { DEFAULT_KANBAN_FILTERS } from '../src/shared/kanban'

let version = 0
let emit: (frame: unknown) => void = () => {}
const pending: Array<() => void> = []
const board = vi.fn((_slug: string, archived: boolean) => {
  const title = `v${version}${archived ? ' archived' : ''}`
  return new Promise(resolve => pending.push(() => resolve({ columns: [{ name: 'ready', tasks: [{ id: 't', title, status: 'ready' }] }], tenants: [], assignees: [] })))
})
const title = () => useKanbanStore.getState().board?.columns.flatMap(c => c.tasks)[0]?.title
const flush = () => new Promise(resolve => setTimeout(resolve, 0))
/** Answers the newest waiting read first, then whatever was waiting behind it. */
const drain = async () => { while (pending.length) { pending.pop()!(); await flush() } }

beforeEach(() => {
  version = 0; pending.length = 0; board.mockClear()
  ;(window as any).kanban = { board, streamStart: async () => ({}), onEvent: (l: (frame: unknown) => void) => { emit = l }, diagnostics: async () => ({}), activeWorkers: async () => ({}), boards: async () => ({ boards: [] }) }
  ;(window as any).shell = { notify: vi.fn() }
  useKanbanStore.setState({ boardSlug: 'default', board: null, filters: { ...DEFAULT_KANBAN_FILTERS }, openTaskId: null, selected: [], error: null })
})
afterEach(async () => { vi.useRealTimers(); await drain() })

describe('kanban reads', () => {
  it('still reads under an event every 100 ms', async () => {
    vi.useFakeTimers()
    board.mockImplementation(async () => ({ columns: [], tenants: [], assignees: [] }))
    useKanbanStore.getState().startStream()
    for (let i = 1; i <= 10; i++) {
      emit({ type: 'event', board: 'default', event: { id: i, kind: 'updated', task_id: 't' } })
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(board.mock.calls.length).toBeGreaterThanOrEqual(4)
  })
})

describe('kanban read order', () => {
  const real = board.getMockImplementation()!
  beforeEach(() => { board.mockImplementation(real) }) // braces: a returned function would run as the hook's cleanup

  it('has one read in flight and one owed, so the newest is applied last', async () => {
    const store = useKanbanStore.getState()
    version = 1; const a = store.refreshBoard(true)
    version = 2; const b = store.refreshBoard(true)
    version = 3; const c = store.refreshBoard(true)
    expect(board).toHaveBeenCalledTimes(1)
    await drain()
    await Promise.all([a, b, c])
    expect(board).toHaveBeenCalledTimes(2)
    expect(title()).toBe('v3')
  })

  it('drops a slow read of a view that is no longer asked for', async () => {
    version = 1; void useKanbanStore.getState().refreshBoard(true)
    useKanbanStore.getState().setFilter('archived', true) // reads at once: another view
    expect(board).toHaveBeenCalledTimes(2)
    await drain() // the newer answers first, the older last
    expect(title()).toBe('v1 archived')
  })

  it('primes the counts through the same order, so a slow first read cannot overwrite a later one', async () => {
    version = 1; const primed = useKanbanStore.getState().primeCounts()
    version = 2; const later = useKanbanStore.getState().refreshBoard(true)
    await drain()
    await Promise.all([primed, later])
    expect(title()).toBe('v2')
  })
})

describe('an open card', () => {
  afterEach(() => cleanup())
  it('is not put back by a slower, older read of itself', async () => {
    const answers: Array<(title: string) => void> = []
    Object.assign((window as any).kanban, {
      task: () => new Promise(resolve => answers.push(title => resolve({ task: { id: 't', title, status: 'ready', created_at: 1, priority: 0 }, links: { parents: [], children: [] }, events: [], comments: [], runs: [], attachments: [] }))),
      homeChannels: async () => ({ home_channels: [] }), estimate: async () => ({ ok: false })
    })
    render(createElement(TaskModal, { taskId: 't', onClose: () => {} }))
    act(() => useKanbanStore.setState(s => ({ taskDetailTick: s.taskDetailTick + 1 })))
    expect(answers).toHaveLength(2)
    await act(async () => { answers[1]('Newer title'); await flush() })
    await act(async () => { answers[0]('Older title'); await flush() })
    expect(screen.getAllByText('Newer title').length).toBeGreaterThan(0)
    expect(screen.queryByText('Older title')).toBeNull()
  })
})
