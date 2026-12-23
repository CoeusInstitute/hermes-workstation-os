/** Every user action on a card. The board, the list, the right-click menu, the bulk bar and the card's own window all
 *  call these, so one action behaves, reports and refreshes the same way wherever it is started. */
import {
  columnMeta,
  errorDetail,
  formatTaskForChat,
  formatWhen,
  holdPatch,
  holdsDirectly,
  outcome,
  moveRefusal,
  priorityLabel,
  type KanbanPort,
  type KanbanTask,
  type KanbanTaskCreateInput,
} from '../../shared/kanban'
import { focusCompose } from '../chat/ChatContext'
import { useChat } from '../chat/useChat'
import { askInChat } from '../ui/askInChat'
import { toast, useKanbanStore } from './useKanbanStore'

const api = (): KanbanPort => window.kanban!
const store = () => useKanbanStore.getState()
const slug = () => store().boardSlug
const count = (n: number) => `${n} ${n === 1 ? 'card' : 'cards'}`

/** The board, its counts and an open card: read again here, so a change shows even while live updates are down. */
const refresh = () => {
  useKanbanStore.setState(s => ({ taskDetailTick: s.taskDetailTick + 1 }))
  return Promise.all([store().refreshBoard(true), store().refreshBoards(), store().refreshTelemetry()])
}
/** The agent a card without one would get: the dispatcher's own fallback, never the profile that merely happens to be active. */
const agentOf = (task: KanbanTask) => task.assignee || store().orchestration?.default_assignee || ''

/** Runs `fn` over the cards one after another (they share one database). Refused cards stay selected and say why. */
async function each(tasks: KanbanTask[], fn: (task: KanbanTask) => Promise<unknown>, done: string): Promise<boolean> {
  const failed: { task: KanbanTask; why: string }[] = []
  for (const task of tasks) {
    try { await fn(task) } catch (err) { failed.push({ task, why: errorDetail(err) }) }
  }
  toast(failed.length === 0 ? done : tasks.length === 1 ? failed[0].why : `${failed.length} of ${count(tasks.length)} refused. ${failed[0].why}`)
  const picked = store().selected
  if (picked.length && tasks.every(t => picked.includes(t.id))) store().setSelected(failed.map(f => f.task.id))
  await refresh()
  return failed.length === 0
}

export async function moveTasks(tasks: KanbanTask[], to: string): Promise<boolean> {
  const board = slug()
  if (to === 'scheduled') return holdTasks(tasks, null)
  const single = tasks.length === 1 ? tasks[0] : null
  const refused = single && moveRefusal(single, to)
  if (refused) { toast(refused); return false }
  for (const t of tasks) if (!moveRefusal(t, to)) store().optimisticMove(t.id, to)
  const starts = to === 'ready' && single
  const ok = await each(tasks, async t => {
    const why = moveRefusal(t, to)
    if (why) throw new Error(why)
    await api().patchTask(t.id, to === 'done' ? { status: to, summary: outcome(t, 'Marked done by hand') } : { status: to }, board)
  }, starts ? (agentOf(single) ? `${agentOf(single)} starts this within a minute` : 'Ready, but it has no agent, so it will not start')
    : `Moved ${single ? '' : `${count(tasks.length)} `}to ${columnMeta(to).label}`)
  if (to === 'ready' || to === 'done' || to === 'archived') void store().nudgeDispatch(false)
  return ok
}

async function park(id: string, status: string, board: string, until?: Date | null): Promise<void> {
  if (!holdsDirectly(status)) await api().patchTask(id, { status: 'todo' }, board)
  await api().patchTask(id, holdPatch(until?.toISOString()), board)
}

export function holdTasks(tasks: KanbanTask[], until: Date | null): Promise<boolean> {
  const board = slug()
  return each(tasks, t => park(t.id, t.status, board, until), until ? `Starts ${formatWhen(until.getTime() / 1000)}` : 'On hold until you start it')
}

export async function assignTasks(tasks: KanbanTask[], agent: string | null): Promise<boolean> {
  const board = slug()
  const ok = await each(tasks, t => api().reassignTask(t.id, agent, { reclaim: t.status === 'running' }, board),
    agent ? `Assigned to ${agent}` : 'Agent removed')
  if (agent) void store().nudgeDispatch(false)
  return ok
}

export const prioritizeTasks = (tasks: KanbanTask[], priority: number): Promise<boolean> => {
  const board = slug()
  return each(tasks, t => api().patchTask(t.id, { priority }, board), `Priority set to ${priorityLabel(priority)}`)
}

export const deleteTasks = (tasks: KanbanTask[]): Promise<boolean> => {
  const board = slug()
  if (tasks.some(t => t.id === store().openTaskId)) store().openTask(null)
  for (const t of tasks) store().optimisticRemove(t.id)
  return each(tasks, t => api().deleteTask(t.id, board), `Deleted ${count(tasks.length)}`)
}

/** Takes the card back from its agent, which ends the agent's process. Hermes puts it in Ready, where it would start again
 *  at once, so a stop also parks it; a restart leaves it there on purpose. */
export const stopTasks = (tasks: KanbanTask[], restart = false): Promise<boolean> => {
  const board = slug()
  return each(tasks, async t => {
    await api().reclaimTask(t.id, restart ? 'restarted from Workstation' : 'stopped from Workstation', board)
    // A stopped reviewer leaves its card in Review, any other agent in Ready: ask, do not assume.
    if (!restart) await park(t.id, (await api().task(t.id, board)).task.status, board)
  }, restart ? 'Restarting' : 'Stopped and put on hold').then(ok => { if (restart) void store().nudgeDispatch(false); return ok })
}

/** `split` lets Hermes fan the idea out into several cards; without it the idea becomes one planned card. */
export async function planTask(task: KanbanTask, split: boolean): Promise<void> {
  const board = slug()
  store().setBusy(task.id, split ? 'Hermes is splitting this up' : 'Hermes is writing the plan')
  try {
    if (split) {
      const res = await api().decomposeTask(task.id, board)
      toast(!res.ok ? res.reason || 'Hermes could not split this card' : res.child_ids?.length ? `Split into ${count(res.child_ids.length)}` : 'Planned as one card')
    } else {
      const res = await api().specifyTask(task.id, board)
      toast(res.ok ? 'Plan written' : res.reason || 'Hermes could not plan this card')
    }
  } catch (err) {
    toast(`Planning failed: ${errorDetail(err)}`)
  } finally {
    store().setBusy(task.id, null)
    await refresh()
  }
}

/** Adds a note and, with `then`, acts on it. The note goes first: an agent that starts again reads it on its first turn. */
export async function noteTask(task: KanbanTask, text: string, then?: 'continue' | 'restart'): Promise<boolean> {
  const board = slug()
  try {
    await api().addComment(task.id, text, board)
  } catch (err) {
    toast(`The note was not saved: ${errorDetail(err)}`)
    return false
  }
  if (then === 'restart') await stopTasks([task], true)
  else if (then === 'continue') await moveTasks([task], 'ready')
  else { toast('Note added'); await refresh() }
  return true
}

export const approveTask = (task: KanbanTask): Promise<boolean> => {
  const board = slug()
  return each([task], t => api().patchTask(t.id, { status: 'done', summary: outcome(t, 'Approved by hand') }, board), 'Approved')
    .then(ok => { void store().nudgeDispatch(false); return ok })
}

/** Creates a card and says what happens to it next. Throws, so the form that asked keeps what was typed. */
export async function createCard(input: KanbanTaskCreateInput): Promise<void> {
  const { task, warning } = await api().createTask(input, slug())
  const lane = task?.status ?? input.status ?? 'ready'
  toast(warning || (lane === 'ready' ? (agentOf(task) ? `Added. ${agentOf(task)} starts it within a minute` : 'Added to Ready, but it has no agent, so it will not start') : `Added to ${columnMeta(lane).label}`))
  await refresh()
  if (lane === 'ready') void store().nudgeDispatch(false)
}

export async function discussTask(task: KanbanTask): Promise<void> {
  try {
    const text = formatTaskForChat(await api().task(task.id, slug()), slug())
    focusCompose(useChat)
    askInChat(text)
    toast('Added to your message to Hermes')
  } catch (err) {
    toast(`Could not read the card: ${errorDetail(err)}`)
  }
}

export function copyText(text: string, what: string): void {
  // Through main: the page's own clipboard refuses while one of its popups has the focus in another window.
  void window.shell.copy(text).then(ok => toast(ok ? `Copied ${what}` : 'The clipboard did not accept it'), () => toast('The clipboard did not accept it'))
}

export async function exportBoard(board: string): Promise<void> {
  try {
    const res = await api().exportBoard(board, `${board}-board.tar.gz`)
    if (res.ok) toast(`Exported to ${res.path}`)
  } catch (err) {
    toast(`Export failed: ${errorDetail(err)}`)
  }
}

export async function importBoard(): Promise<void> {
  try {
    const res = await api().importBoard()
    if (!res.ok) return
    await store().refreshBoards()
    if (res.slug) store().setBoardSlug(res.slug)
    toast(`Imported ${res.slug ?? 'the board'}${res.renamed ? ' under a new name' : ''}${res.warnings?.length ? `. ${res.warnings[0]}` : ''}`)
  } catch (err) {
    toast(`Import failed: ${errorDetail(err)}`)
  }
}
