import { create } from 'zustand'
import {
  DEFAULT_BOARD,
  DEFAULT_KANBAN_FILTERS,
  TERMINAL_NOTIFY_KINDS,
  computeBoardCounts,
  errorDetail,
  filterAndSortBoard,
  formatKanbanReadSummary,
  moveCardOptimistic,
  normalizeBoard,
  removeCardOptimistic,
  type ActiveWorker,
  type BoardDiagnosticsResponse,
  type BoardMeta,
  type HomeChannel,
  type KanbanAgentProject,
  type KanbanBoard,
  type KanbanCounts,
  type KanbanEventFrame,
  type KanbanFilters,
  type KanbanProfile,
  type KanbanTask,
  type NoteContext,
  type OrchestrationSettings,
} from '../../shared/kanban'
import { openKanban, useTabs } from '../viewport/useTabs'

const BOARD_KEY = 'hermes-workstation:v1:kanban-board'
const PINS_KEY = 'hermes-workstation:v1:kanban-pins'
const PREFS_KEY = 'hermes-workstation:v1:kanban-prefs'

export interface KanbanPrefs {
  viewMode: 'board' | 'list'
  density: 'comfortable' | 'compact'
}

const DEFAULT_PREFS: KanbanPrefs = {
  viewMode: 'board',
  density: 'comfortable',
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? { ...fallback, ...parsed } : fallback
  } catch { return fallback }
}

function readStringArray(key: string): string[] {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
  } catch { return [] }
}

function readString(key: string, fallback: string): string {
  try { return localStorage.getItem(key) || fallback } catch { return fallback }
}

function writeJson(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* quota */ }
}

export function toast(detail: string | { text: string; actionLabel?: string; onAction?: () => void }): void {
  window.dispatchEvent(new CustomEvent('hw:toast', { detail }))
}

const seenEventByBoard = new Map<string, number>()
let nudgeTimer: ReturnType<typeof setTimeout> | null = null
let streaming = false
let refreshDebounce: ReturnType<typeof setTimeout> | null = null
let openCardTouched = false

const tabIsOpen = () => useTabs.getState().tabs.some(t => t.kind === 'kanban')

// One read of a thing in flight and at most one owed after it (Desktop 5727bce3a9): an older answer never lands last, and
// a stream of events neither restarts a slow read nor starves it.
const flights = new Map<string, { now?: Promise<void>; next?: Promise<void> }>()
function oneRead(key: string, read: () => Promise<void>): Promise<void> {
  const running = flights.get(key)
  if (running) return (running.next ??= running.now!.then(() => oneRead(key, read)))
  const flight: { now?: Promise<void>; next?: Promise<void> } = {}
  flights.set(key, flight)
  return (flight.now = read().finally(() => { flights.delete(key) }))
}

export interface KanbanStoreState {
  boardSlug: string
  pinnedBoards: string[]
  prefs: KanbanPrefs
  filters: KanbanFilters
  board: KanbanBoard | null
  boards: BoardMeta[]
  profiles: KanbanProfile[]
  projects: KanbanAgentProject[]
  orchestration: OrchestrationSettings | null
  diagnostics: BoardDiagnosticsResponse | null
  workers: ActiveWorker[]
  homeChannels: HomeChannel[]
  counts: KanbanCounts
  loading: boolean
  refreshing: boolean
  error: string | null
  streamState: 'idle' | 'live' | 'reconnecting'
  openTaskId: string | null
  newTaskLane: string | null
  /** The title a new card opens with, when it was said (voice). */
  newTaskTitle: string
  /** Cards picked with Ctrl+click or their tick box. In the store so `canvas read` reports which ones are selected. */
  selected: string[]
  /** What Hermes is doing to a card right now (planning takes up to 90 s), by card id. */
  busy: Record<string, string>
  taskDetailTick: number
  lastUpdatedAt: number

  setBoardSlug: (slug: string) => void
  togglePinBoard: (slug: string) => void
  reorderPinnedBoard: (slug: string, dir: -1 | 1) => void
  setPref: <K extends keyof KanbanPrefs>(key: K, value: KanbanPrefs[K]) => void
  setFilter: <K extends keyof KanbanFilters>(key: K, value: KanbanFilters[K]) => void
  clearFilters: () => void
  openTask: (taskId: string | null) => void
  requestNewTask: (lane: string | null, title?: string) => void
  setSelected: (ids: string[]) => void
  toggleSelected: (id: string) => void
  setBusy: (id: string, what: string | null) => void

  refreshBoard: (silent?: boolean) => Promise<void>
  refreshMeta: () => Promise<void>
  refreshBoards: () => Promise<void>
  refreshTelemetry: () => Promise<void>
  refreshAll: () => Promise<void>
  optimisticMove: (taskId: string, toStatus: string) => void
  optimisticRemove: (taskId: string) => void
  nudgeDispatch: (immediate?: boolean) => Promise<void>

  startStream: () => void
  primeCounts: () => Promise<void>
}

export const useKanbanStore = create<KanbanStoreState>((set, get) => ({
  boardSlug: readString(BOARD_KEY, DEFAULT_BOARD),
  pinnedBoards: readStringArray(PINS_KEY),
  prefs: readJson<KanbanPrefs>(PREFS_KEY, DEFAULT_PREFS),
  filters: { ...DEFAULT_KANBAN_FILTERS },
  board: null,
  boards: [],
  profiles: [],
  projects: [],
  orchestration: null,
  diagnostics: null,
  workers: [],
  homeChannels: [],
  counts: { total: 0, running: 0, ready: 0, blocked: 0, review: 0, warnings: 0 },
  loading: false,
  refreshing: false,
  error: null,
  streamState: 'idle',
  openTaskId: null,
  newTaskLane: null,
  newTaskTitle: '',
  selected: [],
  busy: {},
  taskDetailTick: 0,
  lastUpdatedAt: 0,

  setBoardSlug(slug) {
    const clean = slug.trim() || DEFAULT_BOARD
    try { localStorage.setItem(BOARD_KEY, clean) } catch { /* ignore */ }
    // The old board's cards must not stay up under the new name: an action on one would go to the wrong board.
    set({ boardSlug: clean, openTaskId: null, error: null, selected: [], ...(clean === get().boardSlug ? {} : { board: null, diagnostics: null, workers: [], counts: computeBoardCounts(null) }) })
    void get().refreshBoard(false)
    void get().refreshTelemetry()
    if (streaming) {
      const since = seenEventByBoard.get(clean) ?? 0
      void window.kanban?.streamStart(clean, since).catch(() => {})
    }
  },

  togglePinBoard(slug) {
    const current = get().pinnedBoards
    const next = current.includes(slug) ? current.filter(s => s !== slug) : [...current, slug]
    writeJson(PINS_KEY, next)
    set({ pinnedBoards: next })
  },

  reorderPinnedBoard(slug, dir) {
    const current = [...get().pinnedBoards]
    const idx = current.indexOf(slug)
    const target = idx + dir
    if (idx < 0 || target < 0 || target >= current.length) return
    const [item] = current.splice(idx, 1)
    current.splice(target, 0, item)
    writeJson(PINS_KEY, current)
    set({ pinnedBoards: current })
  },

  setPref(key, value) {
    const next = { ...get().prefs, [key]: value }
    writeJson(PREFS_KEY, next)
    set({ prefs: next })
  },

  setFilter(key, value) {
    const prevArchived = get().filters.archived
    const next = { ...get().filters, [key]: value }
    set({ filters: next })
    if (key === 'archived' && Boolean(value) !== prevArchived) {
      void get().refreshBoard(true)
    }
  },

  clearFilters() {
    const hadArchived = get().filters.archived
    set({ filters: { ...DEFAULT_KANBAN_FILTERS } })
    if (hadArchived) void get().refreshBoard(true)
  },

  openTask(taskId) {
    set({ openTaskId: taskId })
  },

  requestNewTask(lane, title = '') {
    set({ newTaskLane: lane, newTaskTitle: title })
  },

  setSelected(ids) {
    set({ selected: ids })
  },

  toggleSelected(id) {
    const now = get().selected
    set({ selected: now.includes(id) ? now.filter(x => x !== id) : [...now, id] })
  },

  setBusy(id, what) {
    const { [id]: _gone, ...rest } = get().busy
    set({ busy: what ? { ...rest, [id]: what } : rest })
  },

  async refreshBoard(silent = false) {
    const api = window.kanban
    if (!api) return
    const slug = get().boardSlug || DEFAULT_BOARD
    const includeArchived = get().filters.archived
    // The answer for a board or an archive filter no longer on screen is dropped, a failure included.
    const stale = () => (get().boardSlug || DEFAULT_BOARD) !== slug || get().filters.archived !== includeArchived
    await oneRead(`board ${slug} ${includeArchived}`, async () => {
      if (stale()) return
      if (!silent && !get().board) set({ loading: true, error: null })
      else set({ refreshing: true })
      try {
        const raw = await api.board(slug, includeArchived)
        const data = normalizeBoard(raw) ?? { columns: [], tenants: [], assignees: [] }
        if (stale()) return
        const prevCursor = seenEventByBoard.get(slug) ?? 0
        if (typeof data.latest_event_id === 'number' && data.latest_event_id > prevCursor) {
          seenEventByBoard.set(slug, data.latest_event_id)
        }
        // A selected card that left the board is let go, so the count never names cards an action would miss.
        const alive = new Set(data.columns.flatMap(c => c.tasks.map(t => t.id)))
        const kept = get().selected.filter(id => alive.has(id))
        set({
          board: data,
          ...(kept.length === get().selected.length ? {} : { selected: kept }),
          counts: computeBoardCounts(data),
          loading: false,
          refreshing: false,
          error: null,
          lastUpdatedAt: Date.now(),
        })
      } catch (err) {
        if (stale()) return
        // If saved board slug was deleted/archived elsewhere, recover gracefully to default board
        const msg = errorDetail(err)
        if (slug !== DEFAULT_BOARD && /404|not found|unknown board/i.test(msg)) {
          try { localStorage.setItem(BOARD_KEY, DEFAULT_BOARD) } catch { /* ignore */ }
          set({ boardSlug: DEFAULT_BOARD, loading: false, refreshing: false })
          void get().refreshBoard(false)
          return
        }
        set({ loading: false, refreshing: false, error: msg })
      }
    })
  },

  async refreshMeta() {
    const api = window.kanban
    if (!api) return
    const [boardsRes, profilesRes, orchRes, projectsRes, channelsRes] = await Promise.allSettled([
      api.boards(),
      api.profiles(),
      api.getOrchestration(),
      api.projects(),
      api.homeChannels(),
    ])
    const patch: Partial<KanbanStoreState> = {}
    if (boardsRes.status === 'fulfilled') patch.boards = boardsRes.value.boards ?? []
    if (profilesRes.status === 'fulfilled') patch.profiles = profilesRes.value.profiles ?? []
    if (orchRes.status === 'fulfilled') patch.orchestration = orchRes.value
    if (projectsRes.status === 'fulfilled') patch.projects = projectsRes.value.projects ?? []
    if (channelsRes.status === 'fulfilled') patch.homeChannels = channelsRes.value.home_channels ?? channelsRes.value.channels ?? []
    set(patch)
  },

  async refreshBoards() {
    await oneRead('boards', async () => {
      try { set({ boards: (await window.kanban?.boards())?.boards ?? get().boards }) } catch { /* the switcher keeps its last list */ }
    })
  },

  async refreshTelemetry() {
    const api = window.kanban
    if (!api) return
    const slug = get().boardSlug || DEFAULT_BOARD
    await oneRead(`telemetry ${slug}`, async () => {
      const [diagsRes, workersRes] = await Promise.allSettled([
        api.diagnostics(slug),
        api.activeWorkers(slug),
      ])
      const patch: Partial<KanbanStoreState> = {}
      if ((get().boardSlug || DEFAULT_BOARD) !== slug) return
      if (diagsRes.status === 'fulfilled') patch.diagnostics = diagsRes.value
      if (workersRes.status === 'fulfilled') patch.workers = workersRes.value.workers ?? []
      set(patch)
    })
  },

  async refreshAll() {
    await Promise.all([get().refreshBoard(false), get().refreshMeta(), get().refreshTelemetry()])
  },

  optimisticMove(taskId, toStatus) {
    const b = get().board
    if (!b) return
    const next = moveCardOptimistic(b, taskId, toStatus)
    set({ board: next, counts: computeBoardCounts(next) })
  },

  optimisticRemove(taskId) {
    const b = get().board
    if (!b) return
    const next = removeCardOptimistic(b, taskId)
    set({ board: next, counts: computeBoardCounts(next) })
  },

  async nudgeDispatch(immediate = false) {
    const api = window.kanban
    if (!api) return
    const slug = get().boardSlug || DEFAULT_BOARD
    if (immediate) {
      if (nudgeTimer) { clearTimeout(nudgeTimer); nudgeTimer = null }
      try {
        const res = await api.dispatch(undefined, slug)
        const started = res?.spawned?.length ?? 0
        const idle = res?.skipped_unassigned?.length ?? 0
        toast(started ? `Started ${started} ${started === 1 ? 'card' : 'cards'}`
          : idle ? `Nothing started: ${idle} ready ${idle === 1 ? 'card has' : 'cards have'} no agent`
            : 'Nothing to start right now')
        void get().refreshBoard(true)
        void get().refreshTelemetry()
      } catch (err) {
        toast(`Could not start work: ${errorDetail(err)}`)
      }
      return
    }
    if (nudgeTimer) clearTimeout(nudgeTimer)
    nudgeTimer = setTimeout(() => {
      nudgeTimer = null
      void api.dispatch(undefined, slug).catch(() => {})
    }, 350)
  },

  // One stream for the life of the window, as Desktop keeps it: a blocked card alerts the user even with the tab closed.
  // Main reconnects it, and drops it when the window reloads.
  startStream() {
    const api = window.kanban
    if (!api || streaming) return
    streaming = true
    api.onEvent((frame: KanbanEventFrame) => {
      if (frame.type === 'status') {
        set({ streamState: frame.status === 'live' ? 'live' : frame.status === 'reconnecting' ? 'reconnecting' : 'idle' })
        return
      }
      const ev = frame.event
      if (frame.type !== 'event' || !ev) return
      const slug = frame.board || get().boardSlug || DEFAULT_BOARD
      if (ev.kind === 'heartbeat') {
        // Only the card's liveness changed: note it here, or a long run reads as "no signal" until the next real event.
        const b = get().board
        if (b && slug === get().boardSlug) set({ board: { ...b, columns: b.columns.map(c => c.status !== 'running' ? c : { ...c, tasks: c.tasks.map(t => t.id === ev.task_id ? { ...t, last_heartbeat_at: ev.created_at } : t) }) } })
        return
      }
      const prevSeen = seenEventByBoard.get(slug) ?? 0
      if (typeof ev.id === 'number' && ev.id > prevSeen) {
        seenEventByBoard.set(slug, ev.id)
        const notifySpec = TERMINAL_NOTIFY_KINDS[ev.kind]
        if (notifySpec && prevSeen > 0) {
          const title = findTask(ev.task_id)?.title || ev.task_id
          toast({
            text: `${notifySpec.title}: ${title}`,
            actionLabel: 'Open card',
            onAction: () => {
              openKanban()
              get().openTask(ev.task_id)
            },
          })
          // OS notification only when the Workstation window is away / unfocused
          const focused = document.documentElement.getAttribute('data-focus') !== 'false' && !document.hidden
          if (!focused) void window.shell.notify({ title: notifySpec.title, body: title })
        }
      }
      if (get().openTaskId === ev.task_id) openCardTouched = true
      // Not restarted by later events: agents writing steadily would push the read back for ever.
      refreshDebounce ??= setTimeout(() => {
        refreshDebounce = null
        void get().refreshBoard(true)
        if (tabIsOpen()) { void get().refreshTelemetry(); void get().refreshBoards() }
        if (openCardTouched) {
          openCardTouched = false
          set(s => ({ taskDetailTick: s.taskDetailTick + 1 }))
        }
      }, 180)
    })
    const slug = get().boardSlug || DEFAULT_BOARD
    void api.streamStart(slug, seenEventByBoard.get(slug) ?? 0).catch(() => {})
  },

  async primeCounts() {
    await get().refreshBoard(true)
    if (get().board) get().startStream() // not before a read succeeded: the gateway may still be starting
  },
}))

export const findTask = (id: string): KanbanTask | undefined =>
  useKanbanStore.getState().board?.columns.flatMap(c => c.tasks).find(t => t.id === id)

/** What `cardNote` needs to be true for the dispatcher Hermes is running. */
export const noteContext = (o: OrchestrationSettings | null, now = Date.now() / 1000): NoteContext =>
  ({ defaultAgent: o?.default_assignee ?? '', autoPlan: o?.auto_decompose ?? true, now })

/** The tab's line in the prompt tag: which board, and which card is open, so "this card" needs no look-up. */
export function kanbanViewNote(): string {
  const { boardSlug, openTaskId } = useKanbanStore.getState()
  return `${openTaskId ? `card ${openTaskId}, ` : ''}board ${boardSlug}`
}

/** What `canvas read` answers on the Kanban tab. Always reads fresh: the tab may be behind another, or never drawn yet. */
export async function readKanbanForBridge(): Promise<string> {
  const store = useKanbanStore.getState()
  await Promise.all([store.refreshBoard(true), store.boards.length && store.orchestration ? undefined : store.refreshMeta()])
  const s = useKanbanStore.getState()
  if (s.error) throw new Error(`the board could not be read: ${s.error}`)
  return formatKanbanReadSummary({
    boardSlug: s.boardSlug,
    boardMeta: s.boards.find(b => b.slug === s.boardSlug) ?? null,
    board: s.board,
    filters: s.filters,
    openTaskId: s.openTaskId,
    openDetail: s.openTaskId ? await window.kanban?.task(s.openTaskId, s.boardSlug).catch(() => null) : null,
    selectedIds: s.selected,
    streamState: s.streamState,
    notes: noteContext(s.orchestration),
  })
}

const SORTS = ['dispatch', 'priority', 'newest', 'oldest'] as const
const NEW_LANES = ['triage', 'todo', 'scheduled', 'ready']

/** Runs `canvas kanban <op>` (and the board of `canvas open kanban:<slug>`). It changes what is on screen, never a card. Every
 *  answer states what is on screen afterwards, and a board, card or value that does not exist is an error, not a success. */
export async function driveKanbanFromBridge(op: string, args: Record<string, unknown> = {}): Promise<string> {
  const store = useKanbanStore.getState()
  const word = (k: string) => (typeof args[k] === 'string' ? (args[k] as string).trim() : '')
  const oneOf = (what: string, value: string, all: readonly string[]) => {
    if (!all.includes(value)) throw new Error(`no ${what} "${value}"; there is: ${all.join(', ') || 'none'}`)
  }
  const visible = () => {
    const s = useKanbanStore.getState()
    const n = filterAndSortBoard(s.board, s.filters).reduce((sum, c) => sum + c.count, 0)
    return `${n} of ${s.counts.total} cards in view`
  }
  switch (op) {
    case 'board': {
      const slug = word('slug')
      if (!slug) throw new Error('board slug is required')
      await store.refreshBoards()
      oneOf('board', slug, useKanbanStore.getState().boards.map(b => b.slug))
      store.setBoardSlug(slug)
      await store.refreshBoard(true)
      const s = useKanbanStore.getState()
      if (s.error) throw new Error(s.error)
      return `Showing board "${slug}": ${visible()}.`
    }
    case 'focus': {
      const taskId = word('taskId')
      if (!taskId) {
        store.openTask(null)
        return 'Closed the open card.'
      }
      const hit = await window.kanban?.task(taskId, store.boardSlug).catch(() => null)
      if (!hit) throw new Error(`no card ${taskId} on board "${store.boardSlug}"; if it is on another board, switch first with canvas kanban board <slug>`)
      store.openTask(taskId)
      return `Opened card ${taskId}: ${hit.task.title} [${hit.task.status}].`
    }
    case 'filter': {
      if (args.clear) {
        store.clearFilters()
        return `Cleared the filters: ${visible()}.`
      }
      if (args.sort !== undefined) oneOf('sort', word('sort'), SORTS)
      if (word('assignee') && word('assignee') !== '__unassigned__') oneOf('agent', word('assignee'), store.board?.assignees ?? [])
      if (word('tenant')) oneOf('label', word('tenant'), store.board?.tenants ?? [])
      if (typeof args.search === 'string') store.setFilter('search', args.search)
      if (typeof args.assignee === 'string') store.setFilter('assignee', word('assignee'))
      if (typeof args.tenant === 'string') store.setFilter('tenant', word('tenant'))
      if (typeof args.active === 'boolean') store.setFilter('focusActive', args.active)
      if (typeof args.archived === 'boolean') store.setFilter('archived', args.archived)
      if (args.sort !== undefined) store.setFilter('sort', word('sort') as (typeof SORTS)[number])
      return `Filtered: ${visible()}. The user sees the filter above the board; clear it with canvas kanban filter --clear when done.`
    }
    case 'refresh': {
      await store.refreshAll()
      const s = useKanbanStore.getState()
      if (s.error) throw new Error(s.error)
      return `Refreshed: ${visible()}.`
    }
    case 'new': {
      const lane = word('lane') || 'ready'
      oneOf('lane to start in', lane, NEW_LANES)
      store.requestNewTask(lane)
      return `Opened the New card window for ${lane}. Nothing is created until confirmed.`
    }
    default:
      throw new Error(`kanban takes board, focus, filter, refresh or new, not "${op}"`)
  }
}
