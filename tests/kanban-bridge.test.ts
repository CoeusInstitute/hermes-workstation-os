// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useChat } from '../src/renderer/chat/useChat'
import { useKanbanStore } from '../src/renderer/kanban/useKanbanStore'
import { handleBridgeRequest, resetAgentUse } from '../src/renderer/viewport/bridgeHost'
import { useTabs } from '../src/renderer/viewport/useTabs'
import { DEFAULT_KANBAN_FILTERS } from '../src/shared/kanban'

const task = (id: string, status: string, over = {}) => ({ id, title: `Card ${id}`, status, assignee: 'default', priority: 0, created_at: 1, link_counts: { parents: 0, children: 0 }, ...over })
const boards: Record<string, ReturnType<typeof task>[]> = {
  default: [task('t_one', 'ready')],
  roadmap: [task('t_two', 'blocked', { block_kind: 'needs_input', latest_summary: 'Which project?' }), task('t_three', 'done')],
}
let request = 0
const as = (session: string, action: string, args: Record<string, unknown> = {}) =>
  handleBridgeRequest({ id: `r${++request}`, action, args: { ...args, session } } as never) as Promise<{ message: string; text: string }>

describe('an agent driving the Kanban tab through the canvas bridge', () => {
  beforeEach(() => {
    resetAgentUse()
    useChat.setState({ sessionId: 'open-chat' } as never)
    useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', owner: {} } as never)
    useKanbanStore.setState({ boardSlug: 'default', board: null, boards: [], filters: DEFAULT_KANBAN_FILTERS, openTaskId: null, newTaskLane: null, selected: [], error: null })
    ;(window as any).shell = { popout: { list: vi.fn().mockResolvedValue([]) }, notify: vi.fn() }
    ;(window as any).kanban = {
      boards: async () => ({ current: 'default', boards: Object.keys(boards).map(slug => ({ slug, name: slug, total: boards[slug].length })) }),
      board: async (slug: string) => ({ columns: ['ready', 'blocked', 'done'].map(name => ({ name, tasks: boards[slug].filter(t => t.status === name) })), tenants: [], assignees: ['default'], latest_event_id: 1 }),
      task: async (id: string, slug: string) => {
        const hit = boards[slug].find(t => t.id === id)
        if (!hit) throw new Error('404')
        return { task: { ...hit, body: 'Full text of the card' }, runs: [], comments: [], events: [], attachments: [], links: { parents: [], children: [] } }
      },
      profiles: async () => ({ profiles: [] }), projects: async () => ({ projects: [] }), getOrchestration: async () => ({ default_assignee: '', auto_decompose: true }),
      homeChannels: async () => ({ home_channels: [] }), diagnostics: async () => ({ count: 0, diagnostics: [] }), activeWorkers: async () => ({ workers: [], count: 0 }),
      streamStart: async () => ({ ok: true }), onEvent: () => () => {},
    }
  })

  it('lets the session that opened the tab drive it, and nobody else behind the window', async () => {
    await as('helper', 'open', { kind: 'kanban', board: 'roadmap' })
    expect(useKanbanStore.getState().boardSlug).toBe('roadmap')
    expect((await as('helper', 'kanban', { op: 'focus', taskId: 't_two' })).message).toBe('Opened card t_two: Card t_two [blocked].')
    await expect(as('stranger', 'kanban', { op: 'board', slug: 'default' })).rejects.toThrow(/another Hermes session|only the open conversation/)
    await expect(as('stranger', 'open', { kind: 'kanban', board: 'default' })).rejects.toThrow(/another Hermes session|only the open conversation/)
    expect(useKanbanStore.getState().boardSlug).toBe('roadmap')
  })

  it('answers with what is on screen, and refuses what does not exist instead of reporting success', async () => {
    await expect(as('open-chat', 'open', { kind: 'kanban', board: 'nope' })).rejects.toThrow('no board "nope"; there is: default, roadmap')
    expect(useTabs.getState().tabs.some(t => t.kind === 'kanban')).toBe(false)
    await as('open-chat', 'open', { kind: 'kanban', board: 'roadmap' })
    await expect(as('open-chat', 'kanban', { op: 'focus', taskId: 't_one' })).rejects.toThrow(/no card t_one on board "roadmap"/)
    await expect(as('open-chat', 'kanban', { op: 'filter', assignee: 'ghost' })).rejects.toThrow(/no agent "ghost"/)
    await expect(as('open-chat', 'kanban', { op: 'filter', sort: 'bogus' })).rejects.toThrow(/no sort "bogus"/)
    await expect(as('open-chat', 'kanban', { op: 'new', lane: 'running' })).rejects.toThrow(/no lane to start in "running"/)
    expect((await as('open-chat', 'kanban', { op: 'filter', search: 'two' })).message).toMatch(/^Filtered: 1 of 2 cards in view/)
    expect((await as('open-chat', 'kanban', { op: 'filter', clear: true })).message).toBe('Cleared the filters: 2 of 2 cards in view.')
  })

  it('reads the open card in full', async () => {
    await as('open-chat', 'open', { kind: 'kanban', board: 'roadmap' })
    await as('open-chat', 'kanban', { op: 'focus', taskId: 't_two' })
    const { text } = await as('open-chat', 'read')
    expect(text).toContain('Card t_two (t_two, @default): Needs your answer. Which project?')
    expect(text).toContain('Full text of the card')
  })
})
