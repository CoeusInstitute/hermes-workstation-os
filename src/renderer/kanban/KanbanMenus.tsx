import {
  Archive, ArchiveRestore, ArrowDownUp, ArrowRightLeft, Bot, Check, CheckCheck, CheckSquare, ChevronLeft, ChevronRight, CirclePause, CircleSlash, Copy, Download,
  LayoutList, MessageSquare, MessageSquareReply, Pin, PinOff, Play, Plus, RefreshCw, RotateCcw, Settings2, Sparkles, Split, Square, SquareKanban, Trash2, Undo2,
  type LucideIcon,
} from 'lucide-react'
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BOARD_ORDER, DEFAULT_BOARD, PRIORITIES, columnMeta, moveRefusal, type BoardMeta, type KanbanTask } from '../../shared/kanban'
import { askAbout } from '../../shared/askText'
import { AskRow, ContextMenu, type MenuAt, MenuLine, MenuRow } from '../ui/ContextMenu'
import { useTwoClick } from '../ui/twoClick'
import {
  approveTask, assignTasks, copyText, deleteTasks, discussTask, exportBoard, holdTasks, moveTasks, planTask, prioritizeTasks, stopTasks,
} from './actions'
import { useKanbanStore } from './useKanbanStore'

/** The next working-hours start times worth one click. */
export function startTimes(now = new Date()): { label: string; at: Date }[] {
  const nine = (days: number) => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(9, 0, 0, 0); return d }
  const inHours = (h: number) => new Date(now.getTime() + h * 3_600_000)
  return [
    { label: 'In 1 hour', at: inHours(1) },
    { label: 'In 4 hours', at: inHours(4) },
    { label: 'Tomorrow at 9:00', at: nine(1) },
    { label: 'Monday at 9:00', at: nine(((8 - now.getDay()) % 7) || 7) },
  ]
}

export type CardMenuPage = 'main' | 'move' | 'assign' | 'hold' | 'priority'

/** Everything that can be done to one card, or to all picked cards when it is opened on one of them. */
export function CardMenu({ tasks, at, page: first = 'main', inCard = false, onClose }: { tasks: KanbanTask[]; at: MenuAt; page?: CardMenuPage; /** Opened from the card's own window, where Open and Discuss are already in view. */ inCard?: boolean; onClose(): void }) {
  const profiles = useKanbanStore(s => s.profiles)
  const selected = useKanbanStore(s => s.selected)
  const { openTask, toggleSelected } = useKanbanStore.getState()
  const [page, setPage] = useState<CardMenuPage>(first)
  const twoClick = useTwoClick()
  const task = tasks[0]
  const one = tasks.length === 1
  const act = (fn: () => unknown) => () => { onClose(); void fn() }
  const all = (status: string) => tasks.every(t => t.status === status)
  const same = <T,>(of: (t: KanbanTask) => T): T | undefined => (tasks.every(t => of(t) === of(task)) ? of(task) : undefined)

  const back = (label: string) => (
    <>
      <button type="button" role="menuitem" className="menu-item !text-tx3" onClick={() => (first === 'main' ? setPage('main') : onClose())}>
        <ChevronLeft size={14} strokeWidth={1.5} className="shrink-0" /><span className="flex-1">{label}</span>
      </button>
      <MenuLine />
    </>
  )

  if (page === 'move') return (
    <ContextMenu at={at} label="Move to a lane" onClose={onClose}>
      {back('Move to')}
      {BOARD_ORDER.filter(s => tasks.some(t => !moveRefusal(t, s))).map(s => (
        <MenuRow key={s} dot={columnMeta(s).tone} label={columnMeta(s).label} hint={s === 'ready' ? 'starts it' : s === 'scheduled' ? 'on hold' : undefined} onPick={act(() => moveTasks(tasks, s))} />
      ))}
    </ContextMenu>
  )
  if (page === 'assign') return (
    <ContextMenu at={at} label="Choose an agent" onClose={onClose}>
      {back('Agent')}
      {profiles.map(p => <MenuRow key={p.name} icon={Bot} label={p.name} current={same(t => t.assignee) === p.name} onPick={act(() => assignTasks(tasks, p.name))} />)}
      <MenuLine />
      <MenuRow icon={CircleSlash} label="No agent" current={same(t => t.assignee) === null} onPick={act(() => assignTasks(tasks, null))} />
    </ContextMenu>
  )
  if (page === 'priority') return (
    <ContextMenu at={at} label="Choose a priority" onClose={onClose}>
      {back('Priority')}
      {[...PRIORITIES].reverse().map(p => <MenuRow key={p.value} icon={ArrowDownUp} label={p.label} current={same(t => Math.min(3, t.priority)) === p.value} onPick={act(() => prioritizeTasks(tasks, p.value))} />)}
    </ContextMenu>
  )
  if (page === 'hold') return (
    <ContextMenu at={at} label="Put on hold" onClose={onClose}>
      {back('Hold')}
      <MenuRow icon={CirclePause} label="Until I start it" onPick={act(() => holdTasks(tasks, null))} />
      <MenuLine />
      {startTimes().map(t => <MenuRow key={t.label} icon={Play} label={t.label} onPick={act(() => holdTasks(tasks, t.at))} />)}
    </ContextMenu>
  )

  const armed = twoClick.armed === 'delete'
  return (
    <ContextMenu at={at} label={one ? 'Card actions' : `Actions for ${tasks.length} cards`} onClose={onClose}>
      {inCard ? null : one ? (
        <>
          <MenuRow icon={SquareKanban} label="Open" onPick={act(() => openTask(task.id))} />
          <MenuRow icon={MessageSquare} label="Ask in chat" onPick={act(() => discussTask(task))} />
          <MenuLine />
        </>
      ) : <><p className="px-2.5 py-1 text-xs text-tx3">{tasks.length} cards</p><AskRow text={() => askAbout(`these cards on the Kanban board "${useKanbanStore.getState().boardSlug}": ${tasks.map(t => `"${t.title}" (${t.id})`).join(', ')}`)} onClose={onClose} /><MenuLine /></>}
      {inCard ? <><AskRow text={() => askAbout(`the Kanban card "${task.title}" (${task.id})`)} onClose={onClose} /><MenuLine /></> : null}
      {one && task.status === 'triage' ? (
        <>
          <MenuRow icon={Sparkles} label="Write the plan" onPick={act(() => planTask(task, false))} />
          <MenuRow icon={Split} label="Split into cards" onPick={act(() => planTask(task, true))} />
        </>
      ) : null}
      {one && !inCard && task.status === 'blocked' ? <MenuRow icon={MessageSquareReply} label="Answer" onPick={act(() => openTask(task.id))} /> : null}
      {one && task.status === 'review' ? <MenuRow icon={CheckCheck} label="Approve" onPick={act(() => approveTask(task))} /> : null}
      {one && !inCard && task.status === 'review' ? <MenuRow icon={Undo2} label="Send back with a note" onPick={act(() => openTask(task.id))} /> : null}
      {all('running') ? (
        <>
          <MenuRow icon={Square} label="Stop and hold" onPick={act(() => stopTasks(tasks))} />
          <MenuRow icon={RotateCcw} label="Restart" onPick={act(() => stopTasks(tasks, true))} />
        </>
      ) : null}
      {tasks.every(t => ['triage', 'scheduled', 'blocked'].includes(t.status)) ? <MenuRow icon={Play} label={all('blocked') ? 'Unblock and continue' : 'Start now'} onPick={act(() => moveTasks(tasks, 'ready'))} /> : null}
      {all('archived') ? <MenuRow icon={ArchiveRestore} label="Restore to Triage" onPick={act(() => moveTasks(tasks, 'triage'))} /> : null}
      {!all('running') && !all('archived') && !all('done') ? <MenuRow icon={CirclePause} label={all('scheduled') ? 'Change start time' : 'Hold'} more onPick={() => setPage('hold')} /> : null}
      <MenuRow icon={ArrowRightLeft} label="Move to" more onPick={() => setPage('move')} />
      <MenuRow icon={Bot} label="Agent" hint={same(t => t.assignee) ?? (one ? 'none' : undefined)} more onPick={() => setPage('assign')} />
      <MenuRow icon={ArrowDownUp} label="Priority" hint={one ? PRIORITIES[Math.max(0, Math.min(3, task.priority))].label : undefined} more onPick={() => setPage('priority')} />
      <MenuLine />
      {one && !inCard ? <MenuRow icon={CheckSquare} label={selected.includes(task.id) ? 'Unselect' : 'Select'} hint="Ctrl+click" onPick={act(() => toggleSelected(task.id))} /> : null}
      <MenuRow icon={Copy} label={one ? 'Copy card ID' : 'Copy card IDs'} onPick={act(() => copyText(tasks.map(t => t.id).join(' '), one ? task.id : `${tasks.length} card IDs`))} />
      <MenuLine />
      {all('archived') ? null : <MenuRow icon={Archive} label="Archive" onPick={act(() => moveTasks(tasks, 'archived'))} />}
      <MenuRow icon={Trash2} label={armed ? 'Click again to delete' : 'Delete'} danger onPick={() => { if (twoClick.confirm('delete')) act(() => deleteTasks(tasks))() }} />
    </ContextMenu>
  )
}

/** Right-click on a lane's head or its empty space. */
export function LaneMenu({ status, tasks, at, onAdd, onClose }: { status: string; tasks: KanbanTask[]; at: MenuAt; onAdd?(): void; onClose(): void }) {
  const prefs = useKanbanStore(s => s.prefs)
  const archived = useKanbanStore(s => s.filters.archived)
  const { setSelected, setPref, setFilter, refreshAll } = useKanbanStore.getState()
  const twoClick = useTwoClick()
  const act = (fn: () => unknown) => () => { onClose(); void fn() }
  const list = prefs.viewMode === 'list'
  return (
    <ContextMenu at={at} label={`${columnMeta(status).label} actions`} onClose={onClose}>
      {onAdd ? <MenuRow icon={Plus} label={`Add to ${columnMeta(status).label}`} onPick={act(onAdd)} /> : null}
      {tasks.length ? <MenuRow icon={CheckSquare} label="Select all here" hint={String(tasks.length)} onPick={act(() => setSelected(tasks.map(t => t.id)))} /> : null}
      {status === 'done' && tasks.length ? (
        <MenuRow icon={Archive} label={twoClick.armed === 'archive' ? `Click again to archive ${tasks.length}` : 'Archive all done'} onPick={() => { if (twoClick.confirm('archive')) act(() => moveTasks(tasks, 'archived'))() }} />
      ) : null}
      <AskRow text={() => askAbout(`${list ? 'the cards' : `the ${columnMeta(status).label} lane`} of the Kanban board "${useKanbanStore.getState().boardSlug}" (${tasks.length} cards)`)} onClose={onClose} />
      <MenuLine />
      <MenuRow icon={archived ? ArchiveRestore : Archive} label={archived ? 'Hide archived cards' : 'Show archived cards'} onPick={act(() => setFilter('archived', !archived))} />
      <MenuRow icon={list ? SquareKanban : LayoutList} label={list ? 'View as board' : 'View as list'} onPick={act(() => setPref('viewMode', list ? 'board' : 'list'))} />
      <MenuRow icon={RefreshCw} label="Refresh" hint="R" onPick={act(refreshAll)} />
    </ContextMenu>
  )
}

/** Right-click on a board's name, in the switcher or among the pinned ones. */
export function BoardMenu({ board, at, onEdit, onArchive, onClose }: { board: BoardMeta; at: MenuAt; onEdit(): void; onArchive(): void; onClose(): void }) {
  const pins = useKanbanStore(s => s.pinnedBoards)
  const { setBoardSlug, togglePinBoard, reorderPinnedBoard } = useKanbanStore.getState()
  const act = (fn: () => unknown) => () => { onClose(); void fn() }
  const pin = pins.indexOf(board.slug)
  return (
    <ContextMenu at={at} label={`${board.name} actions`} onClose={onClose}>
      <MenuRow icon={SquareKanban} label="Show this board" onPick={act(() => setBoardSlug(board.slug))} />
      <MenuRow icon={pin >= 0 ? PinOff : Pin} label={pin >= 0 ? 'Unpin from the bar' : 'Pin to the bar'} onPick={act(() => togglePinBoard(board.slug))} />
      {pin > 0 ? <MenuRow icon={ChevronLeft} label="Move left" onPick={act(() => reorderPinnedBoard(board.slug, -1))} /> : null}
      {pin >= 0 && pin < pins.length - 1 ? <MenuRow icon={ChevronRight} label="Move right" onPick={act(() => reorderPinnedBoard(board.slug, 1))} /> : null}
      <AskRow text={askAbout(`the Kanban board "${board.name}" (${board.slug})`)} onClose={onClose} />
      <MenuLine />
      <MenuRow icon={Settings2} label="Board settings" onPick={act(onEdit)} />
      <MenuRow icon={Download} label="Export" onPick={act(() => exportBoard(board.slug))} />
      <MenuRow icon={Copy} label="Copy board name for the CLI" onPick={act(() => copyText(board.slug, board.slug))} />
      {board.slug === DEFAULT_BOARD ? null : <><MenuLine /><MenuRow icon={Archive} label="Archive board" danger onPick={act(onArchive)} /></>}
    </ContextMenu>
  )
}
