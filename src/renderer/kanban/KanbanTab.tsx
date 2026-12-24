import {
  Activity, AlertTriangle, Archive, ArrowDownUp, ArrowRight, Bot, Check, ChevronDown, CircleSlash, ChevronUp, ChevronsUp, Filter, FolderPlus, LayoutList, Link2, MessageSquare, MessageSquareReply, MoreHorizontal, Play, Plus,
  Search, Sparkles, SquareKanban, Tag, Upload, X,
} from 'lucide-react'
import { type CSSProperties, type DragEvent, type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import {
  DEFAULT_BOARD, STAGES, activeFilters, cardNote, columnMeta, errorDetail, filterAndSortBoard, formatAgo, moveRefusal, priorityLabel, shortId,
  type BoardMeta, type KanbanSort, type KanbanTask, type NoteContext, type StartLane,
} from '../../shared/kanban'
import { focusCompose } from '../chat/ChatContext'
import { useChat } from '../chat/useChat'
import { Menu } from '../ui/Menu'
import { TerminalLoader, TerminalSpinner } from '../ui/TerminalLoader'
import { AgentsModal, type AgentsView } from './AgentsModal'
import { createCard, importBoard, moveTasks } from './actions'
import { BoardEditorModal, DeleteBoardModal, NewTaskModal } from './KanbanDialogs'
import { type MenuAt, MenuLine, MenuRow, menuAt } from '../ui/ContextMenu'
import { BoardMenu, CardMenu, type CardMenuPage, LaneMenu } from './KanbanMenus'
import { TaskModal } from './TaskModal'
import { noteContext, toast, useKanbanStore } from './useKanbanStore'
import { useHost } from '../ui/host'

const DONE_SHOWN = 12
/** Lanes new work can be put in by hand: the others are reached by an agent or by a link. */
const ADD_TO: Record<string, { lane: StartLane; ask: string }> = {
  triage: { lane: 'triage', ask: 'Describe an idea' },
  todo: { lane: 'ready', ask: 'Add a card that waits on another' },
  scheduled: { lane: 'scheduled', ask: 'Add a card on hold' },
  ready: { lane: 'ready', ask: 'What should an agent do now?' },
}
const SORT_LABELS: Record<KanbanSort, string> = { dispatch: 'Order agents take them', priority: 'Priority', newest: 'Newest first', oldest: 'Oldest first' }

type OpenMenu =
  | { kind: 'card'; at: MenuAt; tasks: KanbanTask[]; page?: CardMenuPage }
  | { kind: 'lane'; at: MenuAt; status: string; tasks: KanbanTask[] }
  | { kind: 'board'; at: MenuAt; board: BoardMeta }

const TONE = { ps: 'text-ps', ng: 'text-ng', rk: 'text-rk' } as const

/** Wall clock for "Working for 21m" and the like. It rests while the tab is behind another. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now() / 1000)
  useEffect(() => {
    if (!active) return
    setNow(Date.now() / 1000)
    const id = setInterval(() => setNow(Date.now() / 1000), 10_000)
    return () => clearInterval(id)
  }, [active])
  return now
}

function Tick({ on, label, onToggle, always }: { on: boolean; label: string; onToggle(): void; always: boolean }) {
  return (
    <button type="button" role="checkbox" aria-checked={on} aria-label={`Select ${label}`} title="Select this card (Ctrl+click)" data-always={always || undefined} className="kb-tick"
      onClick={e => { e.stopPropagation(); onToggle() }}>
      {on ? <Check size={11} strokeWidth={2.4} /> : null}
    </button>
  )
}

/** Priority reads by its arrow and its word, never by a colour: amber and red on this board mean that something is wrong. */
function Facts({ task }: { task: KanbanTask }) {
  const waiting = task.link_counts?.children ?? 0
  const Arrow = task.priority >= 3 ? ChevronsUp : ChevronUp
  return (
    <>
      {task.priority > 0 ? <span className={`kb-fact ${task.priority >= 2 ? 'font-medium text-tx' : 'text-tx2'}`} title={`Priority: ${priorityLabel(task.priority)}`}><Arrow size={12} strokeWidth={2} className="-mr-0.5" />{priorityLabel(task.priority)}</span> : null}
      {task.tenant ? <span className="max-w-full truncate" title="Label">#{task.tenant}</span> : null}
      {task.warnings?.count ? <span className="kb-fact text-ng" title={`${task.warnings.count} ${task.warnings.count === 1 ? 'problem' : 'problems'} found on this card`}><AlertTriangle size={11} strokeWidth={1.7} />{task.warnings.count}</span> : null}
      {task.comment_count ? <span className="kb-fact" title={`${task.comment_count} ${task.comment_count === 1 ? 'note' : 'notes'}`}><MessageSquare size={11} strokeWidth={1.6} />{task.comment_count}</span> : null}
      {waiting ? <span className="kb-fact" title={`${waiting} other ${waiting === 1 ? 'card waits' : 'cards wait'} for this one`}><Link2 size={11} strokeWidth={1.6} />{waiting}</span> : null}
    </>
  )
}

function Card({ task, notes, busy, selected, picking, dragging, inMenu, onOpen, onToggle, onMenu, onAgent, onDrag }: {
  task: KanbanTask; notes: NoteContext; busy?: string; selected: boolean; picking: boolean; dragging: boolean; inMenu: boolean
  onOpen(): void; onToggle(): void; onMenu(at: MenuAt): void; onAgent(at: MenuAt): void; onDrag(on: boolean): void
}) {
  const note = cardNote(task, notes)
  const done = task.status === 'done' || task.status === 'archived'
  const pct = task.progress?.total ? Math.round((task.progress.done / task.progress.total) * 100) : null
  const lonely = task.status === 'ready' && note.tone === 'ng'
  return (
    <div className="kb-card group" draggable data-task-id={task.id} data-selected={selected || undefined} data-done={done || undefined} data-dragging={dragging || undefined} data-menu={inMenu || undefined}
      data-arc={busy ? 'busy' : task.status === 'running' ? (note.tone === 'ng' ? 'stale' : 'running') : undefined}
      onClick={(e: MouseEvent) => { if ((e.target as Element).closest('.btn')) return; if (e.ctrlKey || e.metaKey || e.shiftKey) onToggle(); else onOpen() }}
      onContextMenu={e => onMenu(menuAt(e))}
      onDragStart={(e: DragEvent) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', task.id); onDrag(true) }}
      onDragEnd={() => onDrag(false)}>
      <div className="flex items-start gap-2">
        {/* The title is the button, so the keyboard and screen readers get one plain control per card. */}
        <button type="button" className={`min-w-0 flex-1 text-balance text-left text-sm font-medium ${done ? 'line-clamp-2 text-tx2' : 'line-clamp-4 text-tx'}`}>{task.title}</button>
        <Tick on={selected} label={task.title} always={picking} onToggle={onToggle} />
      </div>
      {busy ? <p className="flex items-center gap-1.5 text-xs text-ac"><TerminalSpinner size={12} />{busy}</p>
        : note.quiet ? null
          : (
            <p className={`flex items-baseline gap-1.5 text-xs ${note.tone ? TONE[note.tone] : 'text-tx3'}`}>
              {task.status === 'running' ? <span className={`h-1.5 w-1.5 shrink-0 -translate-y-px rounded-full ${note.tone === 'ng' ? 'bg-ng' : 'session-dot-pulse bg-ps'}`} /> : null}
              <span className="min-w-0 flex-1">{note.text}</span>
              {task.progress?.total ? <span className="num shrink-0 text-tx3">{task.progress.done} of {task.progress.total}</span> : null}
            </p>
          )}
      {pct !== null && !done ? <div className="h-1 overflow-hidden rounded-full bg-sf3"><div className="h-full rounded-full bg-ps" style={{ width: `${pct}%` }} /></div> : null}
      {/* What an agent asks the user is the point of a blocked card, so it is never cut short here. */}
      {note.detail && !done ? <p className={`text-xs text-tx2 ${task.status === 'blocked' ? 'line-clamp-[12]' : 'line-clamp-3'}`}>{note.detail}</p> : null}
      {task.status === 'blocked' ? <button type="button" className="btn btn-secondary !h-7 self-start text-xs" onClick={onOpen}><MessageSquareReply size={12} strokeWidth={1.6} /> Answer</button> : null}
      {lonely ? <button type="button" className="btn btn-secondary !h-7 self-start text-xs" onClick={e => { onAgent(menuAt(e)) }}><Bot size={12} strokeWidth={1.6} /> Choose an agent</button> : null}
      {!done && (task.assignee || task.priority > 0 || task.tenant || task.comment_count || task.link_counts?.children || task.warnings?.count) ? (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-tx3">
          {task.assignee ? <span className="kb-fact max-w-full" title={`Agent: ${task.assignee}`}><Bot size={12} strokeWidth={1.6} className="shrink-0" /><span className="truncate">{task.assignee}</span></span> : null}
          <Facts task={task} />
        </div>
      ) : null}
    </div>
  )
}

/** One line under a lane's head. Enter adds and stays open for the next; Escape closes. */
function QuickAdd({ status, onClose }: { status: string; onClose(): void }) {
  const defaultAgent = useKanbanStore(s => s.orchestration?.resolved_default_assignee ?? '')
  const { requestNewTask } = useKanbanStore.getState()
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const { lane, ask } = ADD_TO[status]
  const add = async () => {
    if (!title.trim() || busy) return
    setBusy(true)
    try {
      await createCard({ title: title.trim(), status: lane, assignee: lane === 'triage' ? undefined : defaultAgent || undefined })
      setTitle('')
    } catch (err) {
      toast(errorDetail(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="kb-add">
      <input autoFocus className="input !h-8 !py-0 text-sm" value={title} placeholder={ask} aria-label={ask} onChange={e => setTitle(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') void add(); else if (e.key === 'Escape') { e.stopPropagation(); onClose() } }} />
      <div className="mt-1.5 flex flex-wrap items-center justify-end gap-1.5">
        <span className="mb-1 w-full text-xs text-tx3">{lane === 'ready' ? `${defaultAgent || 'An agent'} starts it right away` : lane === 'triage' ? 'Hermes plans it' : 'Stays until you start it'}</span>
        <button type="button" className="btn btn-quiet -ml-1 mr-auto !h-6 !px-2 text-xs" onClick={() => { onClose(); requestNewTask(status) }}>More options</button>
        <button type="button" className="btn btn-primary !h-6 !px-2 text-xs" disabled={!title.trim() || busy} onClick={() => void add()}>{busy ? <TerminalSpinner size={11} /> : lane === 'ready' ? 'Start' : 'Add'}</button>
      </div>
    </div>
  )
}

/** A board with no cards: the path a card takes, and the two ways to make the first one. */
function Starter() {
  const { requestNewTask } = useKanbanStore.getState()
  const askHermes = () => {
    focusCompose(useChat)
    window.dispatchEvent(new CustomEvent('hw:compose', { detail: { text: 'Break this down into Kanban cards and show me the board before anything starts: ', append: true } }))
  }
  const steps: [string, string][] = [
    ['Plan', 'Hermes writes the steps'],
    ['Ready', 'An agent picks it up'],
    ['In progress', 'The agent works on it'],
    ['Needs you', 'It has a question for you'],
    ['Done', 'You get the result'],
  ]
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 pb-6 pt-[14vh]" data-kanban-starter>
      <div className="w-full max-w-[900px]">
        <h2 className="text-lg font-semibold text-tx">Give your agents something to do</h2>
        <p className="mt-1.5 text-sm text-tx2">Each piece of work is a card. Agents move it along this path on their own and stop only when they need you.</p>
        <ol className="kb-path mt-6">
          {steps.map(([name, what], i) => (
            <li key={name}><span className="flex items-center gap-2 text-sm font-medium text-tx"><span className="num text-xs text-tx3">{i + 1}</span>{name}</span><span className="text-xs text-tx2">{what}</span></li>
          ))}
        </ol>
        <div className="mt-6 flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-primary !h-8" onClick={() => requestNewTask('ready')}><Play size={13} strokeWidth={1.8} /> Give an agent a task</button>
          <button type="button" className="btn btn-secondary !h-8" onClick={() => requestNewTask('triage')}><Sparkles size={13} strokeWidth={1.6} /> Describe a rough idea</button>
          <button type="button" className="btn btn-quiet !h-8" title="Starts a message to Hermes, who makes the cards" onClick={askHermes}><MessageSquare size={13} strokeWidth={1.6} /> Talk it through with Hermes</button>
        </div>
      </div>
    </div>
  )
}

/** Read again whenever the switcher opens: live updates cover the board on screen, not one an agent has just made elsewhere. */
function BoardList({ children }: { children: ReactNode }) {
  useEffect(() => { void useKanbanStore.getState().refreshBoards() }, [])
  return <div className="max-h-72 overflow-y-auto">{children}</div>
}

export default function KanbanTab({ active }: { active: boolean }) {
  const { boardSlug, pinnedBoards, prefs, filters, board, boards, orchestration, diagnostics, counts, error, streamState, openTaskId, newTaskLane, newTaskTitle, selected, busy } = useKanbanStore()
  const { setBoardSlug, setPref, setFilter, clearFilters, openTask, requestNewTask, setSelected, toggleSelected, refreshAll, refreshBoard, nudgeDispatch, startStream } = useKanbanStore.getState()

  const [agents, setAgents] = useState<AgentsView | null>(null)
  const [boardModal, setBoardModal] = useState<{ mode: 'create' | 'edit'; board?: BoardMeta } | null>(null)
  const [archiveBoard, setArchiveBoard] = useState<BoardMeta | null>(null)
  const [menu, setMenu] = useState<OpenMenu | null>(null)
  const [dragged, setDragged] = useState<KanbanTask[]>([])
  const [over, setOver] = useState<string | null>(null)
  const [adding, setAdding] = useState<string | null>(null)
  const [allDone, setAllDone] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const host = useHost()
  const now = useNow(active)

  useEffect(() => { void refreshAll(); startStream() }, [refreshAll, startStream])
  useEffect(() => { setAdding(null); setMenu(null); setAllDone(false) }, [boardSlug])
  // The live stream carries every change. Without it, look once a minute while the tab is in view.
  useEffect(() => {
    if (!active || streamState === 'live') return
    const id = setInterval(() => void refreshBoard(true), 60_000)
    return () => clearInterval(id)
  }, [active, streamState, refreshBoard])

  const modal = Boolean(openTaskId || newTaskLane || boardModal || archiveBoard || agents || menu)
  useEffect(() => {
    if (!active || modal) return
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      // Only from the board or from nowhere: a letter typed at another panel's button is not for this tab.
      if (el && el !== host.document.body && !root.current?.contains(el)) return
      if (el?.closest('input, textarea, [contenteditable=true]') || e.ctrlKey || e.metaKey || e.altKey) return
      const key = e.key.toLowerCase()
      if (key === 'n') { e.preventDefault(); requestNewTask('ready') }
      else if (key === '/') { e.preventDefault(); search.current?.focus() }
      else if (key === 'r') { e.preventDefault(); void refreshAll() }
      else if (key === 'escape') setSelected([])
    }
    host.addEventListener('keydown', onKey)
    return () => host.removeEventListener('keydown', onKey)
  }, [active, modal, requestNewTask, refreshAll, setSelected, host])

  const lanes = useMemo(() => new Map(filterAndSortBoard(board, filters).map(c => [c.status as string, c.tasks])), [board, filters])
  const notes = useMemo(() => noteContext(orchestration, now), [orchestration, now])
  const meta = boards.find(b => b.slug === boardSlug)
  const pins = pinnedBoards.map(p => boards.find(b => b.slug === p)).filter((b): b is BoardMeta => Boolean(b))
  const chips = activeFilters(filters)
  const problems = diagnostics?.count ?? 0
  const empty = board !== null && counts.total === 0 && !filters.archived
  const all = [...lanes.values()].flat()
  const picked = all.filter(t => selected.includes(t.id))
  /** An action on a picked card is an action on all of them. */
  const withPicked = (task: KanbanTask) => (picked.length > 1 && selected.includes(task.id) ? picked : [task])

  const stages = STAGES.map(s => (s.id === 'done' && filters.archived ? { ...s, lanes: [...s.lanes, 'archived' as const] } : s))
    .map(s => ({ ...s, lanes: s.lanes.filter(l => lanes.has(l)) })).filter(s => s.lanes.length)

  /** Todo opens the full window: a card belongs there only once it is told what it waits on. */
  const addTo = (status: string) => (!ADD_TO[status] ? undefined : status === 'todo' ? () => requestNewTask('todo') : () => setAdding(status))

  const card = (task: KanbanTask) => (
    <Card key={task.id} task={task} notes={notes} busy={busy[task.id]} selected={selected.includes(task.id)} picking={selected.length > 0} dragging={dragged.includes(task)} inMenu={menu?.kind === 'card' && menu.tasks.includes(task)}
      onOpen={() => openTask(task.id)} onToggle={() => toggleSelected(task.id)}
      onMenu={at => setMenu({ kind: 'card', at, tasks: withPicked(task) })}
      onAgent={at => setMenu({ kind: 'card', at, tasks: [task], page: 'assign' })}
      onDrag={on => { setDragged(on ? withPicked(task) : []); if (!on) setOver(null) }} />
  )

  const lane = (status: string, stage: { label: string; lanes: string[] }) => {
    const tasks = lanes.get(status) ?? []
    const m = columnMeta(status)
    const sole = stage.lanes.length === 1
    const refusal = dragged.length ? dragged.map(t => moveRefusal(t, status)).find(why => why !== null) ?? null : null
    const shown = status === 'done' && !allDone ? tasks.slice(0, DONE_SHOWN) : tasks
    const add = addTo(status)
    return (
      <section key={status} data-lane={status} aria-label={m.label} className="kb-lane"
        data-drop={dragged.length ? (refusal ? 'no' : 'yes') : undefined} data-over={over === status || undefined}
        onContextMenu={e => setMenu({ kind: 'lane', at: menuAt(e), status, tasks })}
        onDragOver={e => { if (!dragged.length) return; e.preventDefault(); e.dataTransfer.dropEffect = refusal ? 'none' : 'move'; if (over !== status) setOver(status) }}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(o => (o === status ? null : o)) }}
        onDrop={e => { e.preventDefault(); const cards = dragged; setDragged([]); setOver(null); if (cards.length && !refusal) void moveTasks(cards, status) }}>
        <header className={sole ? 'kb-head' : 'kb-subhead'} title={m.help}>
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: tasks.length ? m.tone : 'var(--ln2)' }} />
          <h3 className={`min-w-0 truncate ${sole ? 'text-sm font-semibold text-tx' : `text-xs font-medium ${tasks.length ? 'text-tx2' : 'text-tx3'}`}`}>{sole ? stage.label : m.label}</h3>
          <span className={`num text-xs ${status === 'blocked' && tasks.length ? 'font-medium text-rk' : 'text-tx3'}`}>{tasks.length}</span>
          <span className="flex-1" />
          {status === 'ready' && tasks.length ? <button type="button" className="icon-btn !h-6 !w-6" aria-label="Start ready cards now" title="Start these now instead of within a minute" onClick={() => void nudgeDispatch(true)}><Play size={12} strokeWidth={1.7} /></button> : null}
          {add ? <button type="button" className="icon-btn !h-6 !w-6" aria-label={`Add to ${m.label}`} title={`${ADD_TO[status].ask}. ${m.help}`} onClick={() => (adding === status ? setAdding(null) : add())}><Plus size={13} strokeWidth={1.7} /></button> : null}
        </header>
        {over === status && refusal ? <p className="px-3 pb-2 text-xs text-ng">{refusal}</p> : null}
        {adding === status ? <QuickAdd status={status} onClose={() => setAdding(null)} /> : null}
        {shown.length ? <div className="kb-cards">{shown.map(card)}</div> : sole && adding !== status ? <p className="px-3 py-2 text-xs text-tx3">{chips.length ? 'No match here.' : m.empty}</p> : null}
        {tasks.length > shown.length ? <button type="button" className="btn btn-quiet mx-2 mb-2 !h-7 text-xs" onClick={() => setAllDone(true)}>Show {tasks.length - shown.length} more</button> : null}
      </section>
    )
  }

  const list = (
    <div className="min-h-0 flex-1 overflow-auto bg-bg" onContextMenu={e => setMenu({ kind: 'lane', at: menuAt(e), status: 'list', tasks: all })}>
      {all.length === 0 ? <p className="p-6 text-center text-sm text-tx3">No card matches the filter.</p> : (
        <table className="kb-table">
          <thead><tr><th className="w-9" /><th>Card</th><th className="w-[104px]">Lane</th><th className="w-[33%]">What is happening</th><th className="w-[132px]">Agent</th><th className="w-[204px]">Details</th><th className="w-[84px]">Created</th></tr></thead>
          <tbody>
            {all.map(t => {
              const note = cardNote(t, notes)
              return (
                <tr key={t.id} data-task-id={t.id} className={selected.includes(t.id) ? 'is-sel group' : 'group'} onClick={e => (e.ctrlKey || e.metaKey || e.shiftKey ? toggleSelected(t.id) : openTask(t.id))}
                  onContextMenu={e => setMenu({ kind: 'card', at: menuAt(e), tasks: withPicked(t) })}>
                  <td><Tick on={selected.includes(t.id)} label={t.title} always onToggle={() => toggleSelected(t.id)} /></td>
                  <td><button type="button" className="line-clamp-2 w-full text-left text-sm font-medium text-tx">{t.title}</button></td>
                  <td><span className="flex items-center gap-2 text-tx2"><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: columnMeta(t.status).tone }} />{columnMeta(t.status).label}</span></td>
                  <td><p className="line-clamp-2"><span className={note.tone ? TONE[note.tone] : 'text-tx2'}>{busy[t.id] ?? note.text}</span>{note.detail ? <span className="text-tx3">. {note.detail}</span> : null}</p></td>
                  <td className="truncate text-tx2">{t.assignee ?? ''}</td>
                  <td><span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-tx3"><Facts task={t} /></span></td>
                  <td className="whitespace-nowrap text-tx3">{formatAgo(t.created_at, now)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </div>
  )

  let body: ReactNode
  if (!board) {
    body = error
      ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <p className="text-sm text-tx2">The board could not be loaded. {error}</p>
          <button type="button" className="btn btn-secondary" onClick={() => void refreshAll()}>Try again</button>
        </div>
      )
      : <div className="flex flex-1 items-center justify-center p-8"><div className="w-full max-w-md"><TerminalLoader label="Loading the board" /></div></div>
  } else if (empty) body = <Starter />
  else if (prefs.viewMode === 'list') body = list
  else {
    body = (
      <div className="kb-board" style={{ '--kb-cols': stages.length } as CSSProperties} data-dragging={dragged.length > 0 || undefined}>
        {stages.map(stage => (
          <div key={stage.id} data-stage={stage.id} className="kb-col">
            {stage.lanes.length > 1 ? (
              <header className="kb-head"><h3 className="text-sm font-semibold text-tx">{stage.label}</h3><span className="num text-xs text-tx3">{stage.lanes.reduce((n, l) => n + (lanes.get(l)?.length ?? 0), 0)}</span></header>
            ) : null}
            <div className="kb-scroll">{stage.lanes.map(l => lane(l, stage))}</div>
          </div>
        ))}
      </div>
    )
  }

  const people = board?.assignees ?? []
  return (
    <div ref={root} data-kanban-root className="kb-root relative flex h-full min-h-0 flex-col bg-bg">
      <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-ln-soft bg-sb px-3 py-1.5">
        <Menu align="left" width={300} title="Boards" tip="Switch, add or manage boards" trigger="btn"
          label={<><SquareKanban size={14} strokeWidth={1.6} className="text-ac" /><span className="max-w-[180px] truncate">{meta?.name ?? boardSlug}</span><span className="num text-xs font-normal text-tx3">{counts.total}</span><ChevronDown size={13} strokeWidth={1.5} className="text-tx3" /></>}>
          {close => (
            <>
              <BoardList>
                {boards.map(b => (
                  <div key={b.slug} className="group/board relative" onContextMenu={e => { const at = menuAt(e); close(); setMenu({ kind: 'board', at, board: b }) }}>
                    <button type="button" role="menuitem" className="menu-item !pr-9" aria-current={b.slug === boardSlug || undefined} onClick={() => { close(); setBoardSlug(b.slug) }}>
                      <span className="min-w-0 flex-1 truncate">{b.name}</span>
                      {b.counts?.blocked ? <span className="shrink-0 text-xs text-rk">{b.counts.blocked} blocked</span> : b.counts?.running ? <span className="shrink-0 text-xs text-ps">{b.counts.running} running</span> : null}
                      <span className="num shrink-0 text-xs text-tx3">{b.total}</span>
                    </button>
                    <button type="button" className="icon-btn absolute right-1 top-1/2 !h-6 !w-6 -translate-y-1/2" aria-label={`Actions for ${b.name}`} title="Settings, pin, export and archive"
                      onClick={e => { const at = menuAt(e); close(); setMenu({ kind: 'board', at, board: b }) }}><MoreHorizontal size={13} strokeWidth={1.6} /></button>
                  </div>
                ))}
              </BoardList>
              <MenuLine />
              <MenuRow icon={FolderPlus} label="New board" onPick={() => { close(); setBoardModal({ mode: 'create' }) }} />
              <MenuRow icon={Upload} label="Import a board" onPick={() => { close(); void importBoard() }} />
            </>
          )}
        </Menu>
        {pins.length ? (
          <div className="segmented" role="group" aria-label="Pinned boards">
            {pins.map(b => (
              <button key={b.slug} type="button" aria-pressed={b.slug === boardSlug} title={`Show ${b.name}. Right-click for more`} onClick={() => setBoardSlug(b.slug)} onContextMenu={e => setMenu({ kind: 'board', at: menuAt(e), board: b })}>
                <span className="max-w-[120px] truncate">{b.name}</span>{b.counts?.blocked ? <span className="h-1.5 w-1.5 rounded-full bg-rk" /> : null}
              </button>
            ))}
          </div>
        ) : null}
        {streamState === 'live' ? null : <span className="text-xs text-ng" title="Changes made elsewhere show within a minute until the connection is back">{streamState === 'reconnecting' ? 'Reconnecting' : 'Live updates off'}</span>}

        <div className="ml-auto flex flex-wrap items-center gap-2">
          {problems ? <button type="button" className="btn !text-ng" title="See what is wrong and how to fix it" onClick={() => setAgents('problems')}><AlertTriangle size={13} strokeWidth={1.7} /> {problems} {problems === 1 ? 'problem' : 'problems'}</button> : null}
          {empty ? null : <>
          <label className="input flex !h-7 !w-52 items-center gap-2 !px-2.5 !py-0">
            <Search size={13} strokeWidth={1.6} className="shrink-0 text-tx3" />
            <input ref={search} className="w-full min-w-0 bg-transparent text-sm text-tx outline-none placeholder:text-tx3" value={filters.search} placeholder="Find a card" aria-label="Find a card" title="Find by title, text, agent, label or ID (/)"
              onChange={e => setFilter('search', e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { setFilter('search', ''); e.currentTarget.blur() } }} />
          </label>
          <Menu align="right" width={250} title="Filter and sort" trigger="btn" label={<><Filter size={13} strokeWidth={1.6} className={chips.length ? 'text-ac' : ''} /> Filter</>}>
            {() => (
              <>
                <div className="label px-2.5 pb-1 pt-1.5">Agent</div>
                <MenuRow icon={Bot} label="Any" current={!filters.assignee} onPick={() => setFilter('assignee', '')} />
                {people.map(p => <MenuRow key={p} icon={Bot} label={p} current={filters.assignee === p} onPick={() => setFilter('assignee', p)} />)}
                <MenuRow icon={CircleSlash} label="No agent" current={filters.assignee === '__unassigned__'} onPick={() => setFilter('assignee', '__unassigned__')} />
                {board?.tenants.length ? (
                  <>
                    <MenuLine />
                    <div className="label px-2.5 pb-1 pt-1">Label</div>
                    <MenuRow icon={Tag} label="Any" current={!filters.tenant} onPick={() => setFilter('tenant', '')} />
                    {board.tenants.map(t => <MenuRow key={t} icon={Tag} label={t} current={filters.tenant === t} onPick={() => setFilter('tenant', t)} />)}
                  </>
                ) : null}
                <MenuLine />
                <div className="label px-2.5 pb-1 pt-1">Sort</div>
                {(Object.keys(SORT_LABELS) as KanbanSort[]).map(s => <MenuRow key={s} icon={ArrowDownUp} label={SORT_LABELS[s]} current={filters.sort === s} onPick={() => setFilter('sort', s)} />)}
                <MenuLine />
                <div className="label px-2.5 pb-1 pt-1">Show</div>
                <MenuRow icon={Activity} label="Active work only" current={filters.focusActive} onPick={() => setFilter('focusActive', !filters.focusActive)} />
                <MenuRow icon={Archive} label="Archived cards too" current={filters.archived} onPick={() => setFilter('archived', !filters.archived)} />
              </>
            )}
          </Menu>
          <div className="segmented" role="group" aria-label="View">
            <button type="button" aria-pressed={prefs.viewMode === 'board'} aria-label="Board" title="View as a board" onClick={() => setPref('viewMode', 'board')}><SquareKanban size={13} strokeWidth={1.6} /></button>
            <button type="button" aria-pressed={prefs.viewMode === 'list'} aria-label="List" title="View as a list" onClick={() => setPref('viewMode', 'list')}><LayoutList size={13} strokeWidth={1.6} /></button>
          </div>
          </>}
          <button type="button" className="btn" title="Agents at work, problems and automation settings" onClick={() => setAgents('working')}><Bot size={13} strokeWidth={1.6} /> Agents{counts.running ? <span className="num text-xs font-normal text-ps">{counts.running}</span> : null}</button>
          <button type="button" className={`btn ${empty ? 'btn-secondary' : 'btn-primary'}`} title="Add a card (N)" onClick={() => requestNewTask('ready')}><Plus size={14} strokeWidth={1.8} /> New card</button>
        </div>
      </header>

      {chips.length ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-ln-soft px-3 py-1.5 text-xs text-tx3">
          <span>Showing {all.length} of {counts.total}</span>
          {chips.map(c => (
            <button key={c.key} type="button" className="kb-chip" title="Remove this filter" onClick={() => setFilter(c.key, c.key === 'focusActive' ? false : '')}>{c.text}<X size={11} strokeWidth={1.8} /></button>
          ))}
          <button type="button" className="btn btn-quiet !h-6 !px-2 text-xs" onClick={clearFilters}>Clear</button>
        </div>
      ) : null}
      {error && board ? (
        <div className="flex shrink-0 items-center gap-3 border-b border-ln-soft bg-rks px-3 py-1.5 text-xs text-tx">
          <span className="min-w-0 flex-1 truncate">These cards may be out of date. {error}</span>
          <button type="button" className="btn !h-6 text-xs" onClick={() => void refreshAll()}>Try again</button>
        </div>
      ) : null}

      {body}

      {selected.length ? (
        <div role="region" aria-label="Selected cards" className="menu-panel absolute bottom-4 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 text-sm">
          <span className="pl-2 text-tx">{selected.length} selected</span>
          <button type="button" className="btn btn-secondary" disabled={!picked.length} onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ kind: 'card', at: { x: r.left, y: r.top - 12, up: true }, tasks: picked }) }}>Actions <ArrowRight size={13} strokeWidth={1.6} /></button>
          <button type="button" className="icon-btn" aria-label="Clear the selection" title="Clear the selection (Esc)" onClick={() => setSelected([])}><X size={14} strokeWidth={1.6} /></button>
        </div>
      ) : null}

      {menu?.kind === 'card' ? <CardMenu tasks={menu.tasks} at={menu.at} page={menu.page} onClose={() => setMenu(null)} /> : null}
      {menu?.kind === 'lane' ? <LaneMenu status={menu.status} tasks={menu.tasks} at={menu.at} onAdd={addTo(menu.status)} onClose={() => setMenu(null)} /> : null}
      {menu?.kind === 'board' ? <BoardMenu board={menu.board} at={menu.at} onEdit={() => setBoardModal({ mode: 'edit', board: menu.board })} onArchive={() => setArchiveBoard(menu.board)} onClose={() => setMenu(null)} /> : null}

      {openTaskId ? <TaskModal key={openTaskId} taskId={openTaskId} onClose={() => openTask(null)} /> : null}
      {newTaskLane ? <NewTaskModal key={newTaskTitle} initialLane={newTaskLane} onClose={() => requestNewTask(null)} /> : null}
      {agents ? <AgentsModal view={agents} onView={setAgents} onClose={() => setAgents(null)} /> : null}
      {boardModal ? <BoardEditorModal mode={boardModal.mode} board={boardModal.board} onClose={() => setBoardModal(null)} /> : null}
      {archiveBoard ? <DeleteBoardModal board={archiveBoard} onClose={() => setArchiveBoard(null)} /> : null}
    </div>
  )
}
