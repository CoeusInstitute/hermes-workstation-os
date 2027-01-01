import {
  AlertTriangle, ChevronDown, Copy, Download, FileText, FolderOpen, MessageSquare, MoreHorizontal, Paperclip, Pencil, Play, Plus, Send, Terminal, Trash2, X,
} from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  QUIET_EVENTS, cardNote, columnMeta, errorDetail, eventProse, formatAgo, formatBytes, formatElapsed, formatWhen, isAdminSummary, overridePatch, priorityLabel,
  type HomeChannel, type KanbanLinkTask, type KanbanTask, type KanbanTaskDetail, type RunInspect, type TaskEstimate, type WorkerLog,
} from '../../shared/kanban'
import { ModelPicker, ThinkingPicker, shortModel, useModelCatalog } from '../chat/ModelMenus'
import { MdAnchor, safeMarkdownUrl } from '../ui/LinkContextMenu'
import { remarkWindowsPaths } from '../ui/windowsPaths'
import { Menu } from '../ui/Menu'
import { Modal } from '../ui/Modal'
import { TerminalLoader, TerminalSpinner } from '../ui/TerminalLoader'
import { useTwoClick } from '../ui/twoClick'
import { openFile, openTerminal } from '../viewport/useTabs'
import { Problem } from './AgentsModal'
import { approveTask, copyText, discussTask, moveTasks, noteTask, planTask, stopTasks } from './actions'
import type { MenuAt } from '../ui/ContextMenu'
import { CardMenu, type CardMenuPage } from './KanbanMenus'
import { noteContext, toast, useKanbanStore } from './useKanbanStore'

type Feed = 'notes' | 'history' | 'attempts' | 'log'

/** Notes typed but not sent, by card: Escape or a click on another card must not throw an answer away. */
const drafts = new Map<string, string>()

const Prose = ({ children }: { children: string }) => (
  <div className="prose-hw !text-[13px] !leading-5"><ReactMarkdown remarkPlugins={[remarkGfm, remarkWindowsPaths]} urlTransform={safeMarkdownUrl} components={{ a: MdAnchor }}>{children}</ReactMarkdown></div>
)

/** Picks one card of this board by typing part of its title. */
export function CardPicker({ label, exclude, onPick }: { label: string; exclude: readonly string[]; onPick(task: KanbanTask): void }) {
  const board = useKanbanStore(s => s.board)
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const hits = (board?.columns ?? []).flatMap(c => c.tasks).filter(t => t.status !== 'archived' && !exclude.includes(t.id) && (!q || `${t.title} ${t.id}`.toLowerCase().includes(q)))
  return (
    <Menu align="right" width={340} title={label} trigger="btn btn-quiet !h-6 !px-2 text-xs" flipHeight={320} label={<><Plus size={12} strokeWidth={1.7} /> Add</>}>
      {close => (
        <>
          <input autoFocus className="input mb-1 !h-8 !py-0 text-sm" value={query} placeholder="Find a card" aria-label="Find a card" onChange={e => setQuery(e.target.value)} />
          <div className="max-h-64 overflow-y-auto">
            {hits.length === 0 ? <p className="px-2.5 py-2 text-xs text-tx3">No other card matches.</p> : hits.slice(0, 40).map(t => (
              <button key={t.id} type="button" role="menuitem" className="menu-item" onClick={() => { close(); setQuery(''); onPick(t) }}>
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: columnMeta(t.status).tone }} />
                <span className="min-w-0 flex-1 truncate">{t.title}</span>
                <span className="shrink-0 text-xs text-tx3">{columnMeta(t.status).label}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </Menu>
  )
}

/** An estimate in one line, for a field; its reasoning goes in the tooltip or below. */
export const sizeText = (e: TaskEstimate): string =>
  e.ok ? [e.complexity, e.est_tokens ? `about ${e.est_tokens.toLocaleString()} tokens` : ''].filter(Boolean).join(', ') || 'No estimate' : e.reason || 'No estimate this time'

const Section = ({ title, action, children }: { title: string; action?: ReactNode; children?: ReactNode }) => (
  <section className="border-t border-ln-soft pt-2.5">
    <div className="flex min-h-6 items-center justify-between gap-2"><h4 className="text-xs font-medium text-tx2">{title}</h4>{action}</div>
    {children}
  </section>
)

export function TaskModal({ taskId, onClose }: { taskId: string; onClose(): void }) {
  const boardSlug = useKanbanStore(s => s.boardSlug)
  const boardName = useKanbanStore(s => s.boards.find(b => b.slug === s.boardSlug)?.name ?? s.boardSlug)
  const profiles = useKanbanStore(s => s.profiles)
  const orchestration = useKanbanStore(s => s.orchestration)
  const tick = useKanbanStore(s => s.taskDetailTick)
  const planning = useKanbanStore(s => s.busy[taskId])
  const mainProvider = useModelCatalog(s => s.options?.provider)
  const { openTask, refreshBoard, nudgeDispatch } = useKanbanStore.getState()

  const [detail, setDetail] = useState<KanbanTaskDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [channels, setChannels] = useState<HomeChannel[]>([])
  const [feed, setFeed] = useState<Feed>('notes')
  const [edit, setEdit] = useState<{ title: string; body: string } | null>(null)
  const [text, setText] = useState(drafts.get(taskId) ?? '')
  const [working, setWorking] = useState<string | null>(null)
  const [estimate, setEstimate] = useState<TaskEstimate | null>(null)
  const [log, setLog] = useState<WorkerLog | null>(null)
  const [process, setProcess] = useState<{ run: string; info: RunInspect } | null>(null)
  const [menu, setMenu] = useState<{ at: MenuAt; page?: CardMenuPage } | null>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const twoClick = useTwoClick()

  const issued = useRef(0)
  const shown = useRef(0)
  const load = useCallback(async () => {
    const mine = ++issued.current
    const late = () => { if (mine < shown.current) return true; shown.current = mine; return false } // an older read never replaces a newer one
    try {
      const [next, home] = await Promise.all([
        window.kanban!.task(taskId, boardSlug),
        window.kanban!.homeChannels(taskId, boardSlug).catch(() => ({ home_channels: [] as HomeChannel[] })),
      ])
      if (late()) return
      setDetail(next)
      setChannels(home.home_channels ?? [])
      setError(null)
    } catch (err) {
      if (!late()) setError(errorDetail(err))
    }
  }, [taskId, boardSlug])
  useEffect(() => { void load() }, [load, tick])

  // The window opens before the card has loaded, so its first focus went to Close; the note field receives focus next.
  const ready = detail !== null
  useEffect(() => { if (ready) composer.current?.focus() }, [ready])
  // A button that did its work often leaves with the lane it belonged to, and focus with it: Escape would then reach nothing.
  useEffect(() => { const doc = composer.current?.ownerDocument; if (ready && !working && doc?.activeElement === doc?.body) composer.current?.focus() }, [ready, working, detail])

  const status = detail?.task.status
  useEffect(() => {
    if (feed !== 'log') return
    const read = () => void window.kanban!.taskLog(taskId, 80_000, boardSlug).then(setLog, () => setLog({ task_id: taskId, exists: false, size_bytes: 0, content: '', truncated: false }))
    read()
    if (status !== 'running') return
    const id = setInterval(read, 3000)
    return () => clearInterval(id)
  }, [feed, status, taskId, boardSlug])

  /** Runs one change, then shows the card as Hermes now has it. Returns false when it was refused, and says why. */
  const run = async (name: string, fn: () => Promise<unknown>, done?: string): Promise<boolean> => {
    setWorking(name)
    try {
      await fn()
      if (done) toast(done)
      await Promise.all([load(), refreshBoard(true)])
      return true
    } catch (err) {
      toast(errorDetail(err))
      return false
    } finally {
      setWorking(null)
    }
  }
  /** For shared actions, which report for themselves. */
  const act = async (name: string, fn: () => Promise<unknown>) => { setWorking(name); try { await fn(); await load() } finally { setWorking(null) } }
  const write = (value: string) => { setText(value); if (value) drafts.set(taskId, value); else drafts.delete(taskId) }

  if (!detail) {
    return (
      <Modal title="Card" onClose={onClose} widthClass="w-[min(1040px,95vw)]">
        {error ? <div className="flex items-center gap-3 py-6"><p className="flex-1 text-sm text-tx2">This card could not be opened. {error}</p><button type="button" className="btn btn-secondary" onClick={() => void load()}>Try again</button></div>
          : <TerminalLoader label="Opening the card" />}
      </Modal>
    )
  }

  const { task } = detail
  // The detail route has the links but not the counts the board sends, and the note and the menus need them.
  const card: KanbanTask = { ...task, link_counts: { parents: detail.links.parents.length, children: detail.links.children.length } }
  const meta = columnMeta(task.status)
  const note = cardNote(card, noteContext(orchestration))
  const problems = task.diagnostics ?? []
  const parts = detail.child_results ?? []
  const partsDone = parts.filter(p => p.status === 'done').length
  const history = detail.events.filter(e => !QUIET_EVENTS.has(e.kind)).reverse()
  const agent = profiles.find(p => p.name === (task.assignee || orchestration?.default_assignee || orchestration?.active_profile))
  const provider = task.provider_override || agent?.provider || mainProvider || 'openrouter'
  const link = (id: string): KanbanLinkTask => detail.link_tasks?.find(t => t.id === id) ?? { id, title: id, status: 'archived' }
  const menuFrom = (e: { currentTarget: Element }, page?: CardMenuPage) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ at: { x: r.left, y: r.bottom + 4 }, page }) }
  const saveOverride = (next: { provider: string | null; model: string | null; effort: string | null }, done: string) =>
    run('model', () => window.kanban!.patchTask(taskId, overridePatch(next), boardSlug), done)

  const send = (then?: 'continue' | 'restart') => act('note', async () => { if (await noteTask(card, text.trim(), then)) { write(''); setFeed('notes') } })
  const ask = task.status === 'blocked' ? 'Answer, or say what to do next' : task.status === 'running' ? 'Tell the agent something while it works' : task.status === 'review' ? 'What should change?' : 'Add a note for whoever works on this'
  const canSend = Boolean(text.trim()) && !working

  const prop = (label: string, value: ReactNode, page: CardMenuPage, hint: string) => (
    <div className="kb-prop">
      <span>{label}</span>
      <button type="button" className="input flex !h-[30px] items-center gap-2 !px-2.5 !py-0 text-left text-sm text-tx hover:bg-sf3" title={hint} aria-haspopup="menu" onClick={e => menuFrom(e, page)}>
        <span className="flex min-w-0 flex-1 items-center gap-2 truncate">{value}</span><ChevronDown size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
      </button>
    </div>
  )
  // The last card this one waits on is what keeps it from starting.
  const freed = task.status === 'todo' && detail.links.parents.length === 1 ? 'Nothing holds this card any more, so it starts within a minute' : 'Link removed'
  const linkRows = (ids: string[], remove: (id: string) => Promise<unknown>, done = 'Link removed') => ids.map(link).map(t => (
    <div key={t.id} className="flex items-center gap-2">
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: columnMeta(t.status).tone }} title={columnMeta(t.status).label} />
      <button type="button" className="min-w-0 flex-1 truncate py-1 text-left text-xs text-tx hover:underline" title={`${t.title} (${columnMeta(t.status).label})`} onClick={() => openTask(t.id)}>{t.title}</button>
      <button type="button" className="icon-btn !h-6 !w-6" aria-label={`Remove the link to ${t.title}`} title="Remove this link" onClick={() => void run('link', () => remove(t.id), done)}><X size={12} strokeWidth={1.6} /></button>
    </div>
  ))

  return (
    <Modal
      title={task.title}
      subtitle={`${boardName}, added ${formatAgo(task.created_at)}${task.created_by ? ` by ${task.created_by}` : ''}`}
      icon={<span className="block h-2.5 w-2.5 rounded-full" style={{ background: meta.tone }} />}
      onClose={onClose}
      widthClass="w-[min(1040px,95vw)]"
      dataAttr={{ 'data-kanban-card': taskId }}
      footer={
        <>
          <button type="button" className="btn btn-quiet" title="Puts this card in your message to Hermes" onClick={() => { void discussTask(card); onClose() }}><MessageSquare size={13} strokeWidth={1.6} /> Discuss with Hermes</button>
          <button type="button" className="btn btn-quiet mr-auto" aria-haspopup="menu" onClick={e => menuFrom(e)}><MoreHorizontal size={14} strokeWidth={1.6} /> More</button>
          {working || planning ? <span className="flex items-center gap-2 text-xs text-tx3"><TerminalSpinner size={12} />{planning}</span> : null}
          {task.status === 'triage' ? (
            <>
              <button type="button" className="btn btn-secondary" disabled={Boolean(working || planning)} title="Skip planning and give it to an agent as it is" onClick={() => void act('start', () => moveTasks([card], 'ready'))}>Start as is</button>
              <button type="button" className="btn btn-secondary" disabled={Boolean(working || planning)} title="One card with a clear goal and a way to check it" onClick={() => void act('plan', () => planTask(card, false))}>Write the plan</button>
              <button type="button" className="btn btn-primary" disabled={Boolean(working || planning)} title="Hermes makes one card per step and starts what can start" onClick={() => void act('plan', () => planTask(card, true))}>Split into cards</button>
            </>
          ) : null}
          {task.status === 'scheduled' ? <button type="button" className="btn btn-primary" disabled={Boolean(working)} onClick={() => void act('start', () => moveTasks([card], 'ready'))}><Play size={13} strokeWidth={1.7} /> Start now</button> : null}
          {task.status === 'ready' ? <button type="button" className="btn btn-primary" disabled={Boolean(working) || note.tone === 'ng'} onClick={() => void act('start', () => nudgeDispatch(true))}><Play size={13} strokeWidth={1.7} /> Start now</button> : null}
          {task.status === 'running' ? <button type="button" className="btn btn-secondary" disabled={Boolean(working)} onClick={() => void act('stop', () => stopTasks([card]))}>Stop and hold</button> : null}
          {task.status === 'blocked' ? <button type="button" className="btn btn-secondary" disabled={Boolean(working)} onClick={() => void act('start', () => moveTasks([card], 'ready'))}>Continue without an answer</button> : null}
          {task.status === 'review' ? <button type="button" className="btn btn-primary" disabled={Boolean(working)} onClick={() => void act('approve', () => approveTask(card))}>Approve</button> : null}
          {task.status === 'done' ? <button type="button" className="btn btn-secondary" disabled={Boolean(working)} title="Cards that waited on this one go back to waiting" onClick={() => void act('start', () => moveTasks([card], 'ready'))}>Run again</button> : null}
          {task.status === 'archived' ? <button type="button" className="btn btn-secondary" disabled={Boolean(working)} onClick={() => void act('restore', () => moveTasks([card], 'triage'))}>Restore to Triage</button> : null}
        </>
      }
    >
      <div className="-mx-[18px] -my-4 grid h-[min(66vh,640px)] grid-cols-[minmax(0,1fr)_330px]">
        <div className="flex min-h-0 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-[18px] py-4">
            <div className={`rounded-md px-3 py-2.5 ${note.tone ? `float-card-${note.tone}` : 'float-card'}`} data-card-note>
              <p className="text-sm font-medium text-tx">{planning ?? note.text}</p>
              {note.detail && task.status !== 'done' ? <div className="mt-1 max-h-40 overflow-y-auto"><Prose>{note.detail}</Prose></div> : null}
              {task.status === 'ready' && note.tone ? <button type="button" className="btn btn-secondary mt-2" onClick={e => menuFrom(e, 'assign')}>Choose an agent</button> : null}
            </div>
            {problems.map((p, i) => <Problem key={`${p.kind}-${i}`} problem={p} task={card} onNote={() => composer.current?.focus()} />)}

            {edit === null ? (
              <div className="group">
                {task.body?.trim() ? <Prose>{task.body}</Prose> : <p className="text-sm text-tx3">No details. An agent works better with a goal and a way to check it.</p>}
                <button type="button" className="btn btn-secondary mt-2.5 !h-6 !px-2 text-xs" onClick={() => setEdit({ title: task.title, body: task.body ?? '' })}><Pencil size={11} strokeWidth={1.6} /> Edit</button>
              </div>
            ) : (
              <form className="space-y-2" onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEdit(null) } }}
                onSubmit={e => { e.preventDefault(); if (edit.title.trim()) void run('edit', () => window.kanban!.patchTask(taskId, { title: edit.title.trim(), body: edit.body }, boardSlug)).then(ok => { if (ok) setEdit(null) }) }}>
                <input className="input !h-9 !py-0 text-sm font-medium" value={edit.title} aria-label="Title" onChange={e => setEdit({ ...edit, title: e.target.value })} />
                <textarea autoFocus rows={9} className="input resize-y text-sm" value={edit.body} aria-label="Details" onChange={e => setEdit({ ...edit, body: e.target.value })} />
                <div className="flex justify-end gap-2">
                  <button type="button" className="btn btn-quiet" onClick={() => setEdit(null)}>Cancel</button>
                  <button type="submit" className="btn btn-primary" disabled={!edit.title.trim() || Boolean(working)}>Save</button>
                </div>
              </form>
            )}

            {task.result?.trim() || (task.status === 'done' && note.detail) ? (
              <section className="float-card-ps rounded-md px-3 py-2.5">
                <div className="flex items-center justify-between gap-2"><h4 className="text-sm font-medium text-tx">Result</h4>
                  <button type="button" className="icon-btn !h-6 !w-6" aria-label="Copy the result" title="Copy the result" onClick={() => copyText(task.result?.trim() || note.detail!, 'the result')}><Copy size={12} strokeWidth={1.6} /></button></div>
                <Prose>{task.result?.trim() || note.detail!}</Prose>
              </section>
            ) : null}

            {parts.length ? (
              <section>
                <div className="flex items-center justify-between text-xs"><h4 className="font-medium text-tx2">Parts</h4><span className="num text-tx3">{partsDone} of {parts.length} done</span></div>
                <div className="my-1.5 h-1 overflow-hidden rounded-full bg-sf3"><div className="h-full rounded-full bg-ps" style={{ width: `${(partsDone / parts.length) * 100}%` }} /></div>
                {parts.map(p => (
                  <button key={p.id} type="button" className="flex w-full items-center gap-2 rounded px-1 py-1 text-left hover:bg-plate" onClick={() => openTask(p.id)}>
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: columnMeta(p.status).tone }} />
                    <span className="min-w-0 shrink-0 max-w-[60%] truncate text-xs text-tx">{p.title}</span>
                    <span className="min-w-0 flex-1 truncate text-xs text-tx3">{isAdminSummary(p.latest_summary) ? columnMeta(p.status).label : p.latest_summary}</span>
                  </button>
                ))}
              </section>
            ) : null}

            <section>
              <div className="segmented" role="tablist" aria-label="Card record">
                {([['notes', `Notes ${detail.comments.length || ''}`], ['history', 'History'], ['attempts', `Attempts ${detail.runs.length || ''}`], ['log', 'Log']] as [Feed, string][]).map(([id, name]) => (
                  <button key={id} type="button" role="tab" aria-selected={feed === id} onClick={() => setFeed(id)}>{name.trim()}</button>
                ))}
              </div>
              <div className="mt-3 space-y-2.5">
                {feed === 'notes' ? (detail.comments.length ? detail.comments.map(c => (
                  <div key={c.id}>
                    <p className="text-xs text-tx3"><span className="font-medium text-tx2">{c.author}</span> {formatAgo(c.created_at)}</p>
                    <Prose>{c.body}</Prose>
                  </div>
                )) : <p className="text-xs text-tx3">No notes yet.</p>) : null}
                {feed === 'history' ? history.map(ev => (
                  <div key={ev.id} className="flex items-baseline gap-3 text-xs"><span className="min-w-0 flex-1 text-tx2">{eventProse(ev)}</span><span className="shrink-0 text-tx3" title={formatWhen(ev.created_at)}>{formatAgo(ev.created_at)}</span></div>
                )) : null}
                {feed === 'attempts' ? (detail.runs.length ? [...detail.runs].reverse().map(r => {
                  const live = !r.ended_at
                  const seen = process?.run === String(r.id) ? process.info : null
                  return (
                    <div key={String(r.id)} className="float-card rounded-md px-3 py-2 text-xs">
                      <div className="flex items-center gap-2">
                        <span className={`font-medium ${live ? 'text-ps' : r.outcome === 'completed' ? 'text-tx' : 'text-ng'}`}>{live ? 'Working' : (r.outcome || r.status).replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())}</span>
                        <span className="min-w-0 flex-1 truncate text-tx3">{r.profile}, {formatElapsed((r.ended_at ?? Date.now() / 1000) - r.started_at)}, started {formatAgo(r.started_at)}</span>
                        {live ? <button type="button" className="btn btn-quiet !h-6 !px-2 text-xs" title="Is its process alive, and how busy is it?" onClick={() => void run('inspect', async () => setProcess({ run: String(r.id), info: await window.kanban!.inspectRun(r.id, boardSlug) }))}>Check</button> : null}
                      </div>
                      {seen ? <p className="mt-1 text-tx2">{seen.alive ? `Alive, using ${Math.round(seen.cpu_percent ?? 0)}% of a processor core and ${formatBytes(seen.memory_rss_bytes ?? 0)} of memory` : `Its process is gone${seen.reason ? ` (${seen.reason})` : ''}`}</p> : null}
                      {isAdminSummary(r.summary) ? null : <p className="mt-1 text-tx2">{r.summary}</p>}
                      {r.error ? <p className="mt-1 text-rk">{r.error}</p> : null}
                    </div>
                  )
                }) : <p className="text-xs text-tx3">No agent has worked on this yet.</p>) : null}
                {feed === 'log' ? (log?.content ? (
                  <div className="float-well rounded-md">
                    <div className="flex items-center justify-between gap-2 px-3 pt-1.5 text-xs text-tx3"><span>{log.truncated ? 'The last 80 KB' : 'All of it'}</span>
                      <button type="button" className="icon-btn !h-6 !w-6" aria-label="Copy the log" title="Copy the log" onClick={() => copyText(log.content, 'the log')}><Copy size={12} strokeWidth={1.6} /></button></div>
                    <pre className="mono max-h-80 overflow-auto whitespace-pre-wrap px-3 pb-3 text-xs text-tx2">{log.content}</pre>
                  </div>
                ) : <p className="text-xs text-tx3">{log ? 'No log. One is written when an agent starts.' : 'Reading the log'}</p>) : null}
              </div>
            </section>
          </div>

          <div className="shrink-0 border-t border-ln-soft px-[18px] py-3" data-card-composer>
            <textarea ref={composer} rows={2} className="input text-sm" value={text} placeholder={ask} aria-label={ask} onChange={e => write(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && canSend) { e.preventDefault(); void send(task.status === 'blocked' || task.status === 'review' ? 'continue' : undefined) } }} />
            <div className="mt-2 flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-xs text-tx3">{task.status === 'running' ? 'The agent reads it within moments' : 'The agent reads every note before it starts'}</span>
              {task.status === 'running' ? <button type="button" className="btn btn-quiet" disabled={!canSend} title="Stops this attempt and starts a new one that reads your note first" onClick={() => void send('restart')}>Send and restart</button> : null}
              {task.status === 'blocked' || task.status === 'review' ? <button type="button" className="btn btn-quiet" disabled={!canSend} onClick={() => void send()}>Only add the note</button> : null}
              {task.status === 'blocked' || task.status === 'review'
                ? <button type="button" className={`btn ${task.status === 'blocked' ? 'btn-primary' : 'btn-secondary'}`} disabled={!canSend} title="Ctrl+Enter" onClick={() => void send('continue')}><Send size={12} strokeWidth={1.6} /> {task.status === 'blocked' ? 'Answer and continue' : 'Send back with this note'}</button>
                : <button type="button" className="btn btn-secondary" disabled={!canSend} title="Ctrl+Enter" onClick={() => void send()}><Send size={12} strokeWidth={1.6} /> {task.status === 'running' ? 'Send to the agent' : 'Add note'}</button>}
            </div>
          </div>
        </div>

        <aside className="min-h-0 space-y-3 overflow-y-auto border-l border-ln-soft bg-sb px-4 py-4">
          <div className="space-y-1.5">
            {prop('Lane', <><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: meta.tone }} />{meta.label}</>, 'move', meta.help)}
            {prop('Agent', task.assignee ?? (orchestration?.default_assignee ? `${orchestration.default_assignee} (default)` : 'No agent'), 'assign', task.status === 'running' ? 'Another agent starts it over' : 'Who works on this')}
            {prop('Priority', priorityLabel(task.priority), 'priority', 'Higher priority starts first')}
            {task.status === 'scheduled' ? prop('Starts', task.scheduled_until ? formatWhen(task.scheduled_until) : 'When you start it', 'hold', 'Change the start time') : null}
            <div className="kb-prop">
              <span>Model</span>
              <ModelPicker className="min-w-0" value={task.model_override ?? ''} providerSlug={provider} title="Model for this card" placeholder={agent?.model ? shortModel(agent.model) : "The agent's own"} clearLabel="The agent's own model" allowCustom onError={toast}
                onSelect={id => void saveOverride({ provider: id ? provider : null, model: id || null, effort: task.reasoning_effort ?? null }, id ? `Uses ${shortModel(id)} from its next start` : "Uses the agent's own model")} />
            </div>
            <div className="kb-prop">
              <span>Thinking</span>
              <span className="flex items-center gap-1">
                <ThinkingPicker className="min-w-0 flex-1" model={task.model_override ?? agent?.model} providerSlug={provider} value={task.reasoning_effort} title="Thinking level for this card" placeholder="The agent's own" trigger="input flex !h-[30px] w-full items-center !px-2.5 !py-0 text-left text-sm hover:bg-sf3"
                  onSelect={level => void saveOverride({ provider: task.provider_override ?? null, model: task.model_override ?? null, effort: level }, 'Thinking level set')} />
                {task.reasoning_effort ? <button type="button" className="icon-btn !h-7 !w-7" aria-label="Use the agent's own thinking level" title="Use the agent's own thinking level" onClick={() => void saveOverride({ provider: task.provider_override ?? null, model: task.model_override ?? null, effort: null }, "Uses the agent's own level")}><X size={12} strokeWidth={1.6} /></button> : null}
              </span>
            </div>
            {task.status === 'done' || task.status === 'archived' ? null : (
              <div className="kb-prop">
                <span>Size</span>
                <button type="button" className="input flex !h-[30px] items-center gap-2 !px-2.5 !py-0 text-left text-sm hover:bg-sf3" disabled={Boolean(working)} title={estimate?.rationale ?? 'Hermes judges how big this is'} onClick={() => void run('estimate', async () => setEstimate(await window.kanban!.estimateTask(taskId, boardSlug)))}>
                  {working === 'estimate' ? <TerminalSpinner size={11} /> : null}<span className={`truncate ${estimate?.ok ? 'text-tx' : 'text-tx3'}`}>{estimate ? sizeText(estimate) : 'Estimate it'}</span>
                </button>
              </div>
            )}
          </div>

          <Section title="Waits on" action={<CardPicker label="Add a card this one waits on" exclude={[taskId, ...detail.links.parents, ...detail.links.children]} onPick={t => void run('link', () => window.kanban!.addLink(t.id, taskId, boardSlug), 'It waits for that card now')} />}>
            {detail.links.parents.length ? linkRows(detail.links.parents, id => window.kanban!.deleteLink(id, taskId, boardSlug), freed) : <p className="text-xs text-tx3">Nothing.</p>}
          </Section>
          <Section title="Holds up" action={<CardPicker label="Add a card that waits on this one" exclude={[taskId, ...detail.links.parents, ...detail.links.children]} onPick={t => void run('link', () => window.kanban!.addLink(taskId, t.id, boardSlug), 'That card waits for this one now')} />}>
            {detail.links.children.length ? linkRows(detail.links.children, id => window.kanban!.deleteLink(taskId, id, boardSlug)) : <p className="text-xs text-tx3">Nothing.</p>}
          </Section>

          <Section title="Files" action={<button type="button" className="btn btn-quiet !h-6 !px-2 text-xs" title="The agent can read files attached here" onClick={() => void run('file', () => window.kanban!.uploadAttachment(taskId, boardSlug))}><Paperclip size={12} strokeWidth={1.6} /> Attach</button>}>
            {detail.attachments.length ? detail.attachments.map(a => {
              const armed = twoClick.armed === `file:${a.id}`
              return (
                <div key={String(a.id)} className="flex items-center gap-1.5">
                  <FileText size={12} strokeWidth={1.6} className="shrink-0 text-tx3" />
                  <button type="button" className="min-w-0 flex-1 truncate py-1 text-left text-xs text-tx hover:underline" title={`Open ${a.filename} in the canvas`} onClick={() => { openFile(a.stored_path); onClose() }}>{a.filename}</button>
                  {typeof a.size === 'number' ? <span className="num shrink-0 text-xs text-tx3">{formatBytes(a.size)}</span> : null}
                  <button type="button" className="icon-btn !h-6 !w-6" aria-label={`Save a copy of ${a.filename}`} title="Save a copy" onClick={() => void window.kanban!.saveAttachment(a.id, a.filename, boardSlug).then(r => { if (r.ok) toast(`Saved ${a.filename}`) }, err => toast(errorDetail(err)))}><Download size={12} strokeWidth={1.6} /></button>
                  <button type="button" className={`icon-btn !h-6 !w-6 ${armed ? '!bg-rk !text-aci' : ''}`} aria-label={armed ? `Click again to remove ${a.filename}` : `Remove ${a.filename}`} title={armed ? 'Click again to remove it' : 'Remove'} onClick={() => { if (twoClick.confirm(`file:${a.id}`)) void run('file', () => window.kanban!.deleteAttachment(a.id, boardSlug), 'File removed') }}><Trash2 size={12} strokeWidth={1.6} /></button>
                </div>
              )
            }) : <p className="text-xs text-tx3">None.</p>}
          </Section>

          <Section title="Workspace" action={task.workspace_path ? (
            <span className="flex">
              <button type="button" className="icon-btn !h-6 !w-6" aria-label="Show in Explorer" title="Show in Explorer" onClick={() => void window.files.reveal(task.workspace_path!)}><FolderOpen size={12} strokeWidth={1.6} /></button>
              <button type="button" className="icon-btn !h-6 !w-6" aria-label="Open a terminal" title="Opens a terminal tab and copies the command that goes to this folder" onClick={() => { void window.shell.copy(`cd "${task.workspace_path}"`); openTerminal(); toast('Terminal opened. Paste to go to the workspace'); onClose() }}><Terminal size={12} strokeWidth={1.6} /></button>
              <button type="button" className="icon-btn !h-6 !w-6" aria-label="Copy the path" title="Copy the path" onClick={() => copyText(task.workspace_path!, 'the path')}><Copy size={12} strokeWidth={1.6} /></button>
            </span>
          ) : undefined}>
            <p className="break-all text-xs text-tx3">{task.workspace_path ?? 'Made when an agent starts.'}{task.branch_name ? <><br />Branch {task.branch_name}</> : null}</p>
          </Section>

          {channels.length ? (
            <Section title="Also tell me in">
              {channels.map(c => (
                <label key={c.platform} className="flex cursor-pointer items-center gap-2 py-1 text-xs text-tx">
                  <input type="checkbox" checked={Boolean(c.subscribed)} onChange={() => void run('channel', () => window.kanban!.setHomeSubscribe(taskId, c.platform, !c.subscribed, boardSlug))} />
                  <span className="capitalize">{c.platform}</span><span className="min-w-0 truncate text-tx3">{c.name}</span>
                </label>
              ))}
            </Section>
          ) : null}

          <Section title="Details">
            <dl className="grid grid-cols-[76px_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs text-tx2 [&_dt]:text-tx3">
              <dt>Card ID</dt><dd><button type="button" className="mono hover:underline" title="Copy the card ID" onClick={() => copyText(task.id, task.id)}>{task.id}</button></dd>
              {task.tenant ? <><dt>Label</dt><dd>#{task.tenant}</dd></> : null}
              {task.skills?.length ? <><dt>Skills</dt><dd>{task.skills.join(', ')}</dd></> : null}
              {task.goal_mode ? <><dt>Keeps going</dt><dd>until the goal is met{task.goal_max_turns ? `, at most ${task.goal_max_turns} rounds` : ''}</dd></> : null}
              {task.max_runtime_seconds ? <><dt>Time limit</dt><dd>{formatElapsed(task.max_runtime_seconds)}</dd></> : null}
              {task.consecutive_failures ? <><dt>Failures</dt><dd className="text-ng" title={task.last_failure_error ?? undefined}><AlertTriangle size={11} strokeWidth={1.7} className="mr-1 inline" />{task.consecutive_failures} in a row</dd></> : null}
            </dl>
          </Section>
        </aside>
      </div>
      {menu ? <CardMenu tasks={[card]} at={menu.at} page={menu.page} inCard onClose={() => { setMenu(null); void load() }} /> : null}
    </Modal>
  )
}
