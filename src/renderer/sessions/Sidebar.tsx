import { Activity, AppWindow, Archive, ArchiveRestore, ArrowDownUp, BellRing, CalendarClock, CalendarDays, CalendarPlus, Check, ChevronRight, CircleDollarSign, CirclePause, Clock, Cloud, ExternalLink, Filter, FlaskConical, Folder, FolderPlus, FolderTree, KanbanSquare, Layers, List, ListOrdered, Mail, MessageSquare, MessageSquarePlus, Monitor, PanelTop, Pencil, Plug, Puzzle, RefreshCw, RotateCcw, Rows3, Search, Send, Server, Settings, SquarePen, Tag, Terminal, Trash2, type LucideIcon, Unplug, X, Zap } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { HermesInstance, SessionHit } from '../../shared/types'
import { queuedSettlement, type TurnState } from '../chat/reduceTurn'
import { liveStores, onPaneStoresChange, openBeside, paneStore } from '../chat/panes'
import { useChat } from '../chat/useChat'
import { Orb } from '../context/Orb'
import { orbFor } from '../context/orbMap'
import { PLUGIN_TABS, usePluginTabs } from '../plugins/registry'
import { terminalReady } from '../viewport/terminalRegistry'
import { openArtifacts, openCapabilities, openKanban, openModelLab, openPlugin, openProject, openSettings, openTerminal, openWeb, type Tab, useTabs } from '../viewport/useTabs'
import { useKanbanStore } from '../kanban/useKanbanStore'
import { askAbout } from '../../shared/askText'
import { askInChat } from '../ui/askInChat'
import { Menu, menuKeys } from '../ui/Menu'
import { AskRow, ContextMenu, menuAt, MenuRow, type MenuAt } from '../ui/ContextMenu'
import { useCronPanel } from '../cron/CronPanel'
import { isFailedStatus, isPaused } from '../cron/cronLogic'
import { InboxSection } from '../cron/InboxSection'
import { DeleteDialog } from './DeleteDialog'
import { exportSession } from './exportSession'
import { age, capRows, edgeScroll, filterSummary, type FolderChoice, folderChoices, GROUP_CAP, groupSessions, hiddenByFilters, type ListGroup, type ListOrder, type ListPrefs, liveFolders, needsYou, peerJobRows, peerOriginSummary, prefsChanged, readShared, reorderSessions, rowLabel, seenNow, sessionDotState, type SessionDotState, type SessionGroup, type SessionRow, STATUS_NAMES, STATUSES, type StatusId, stepTarget, timeUntil, toMarkRead, unreadOf } from './groupSessions'
import { newSessionKey } from '../shell/signals'
import { RowMenu } from './RowMenu'
import { askSession, checkTitle, type MutateAction, type RowAction, terminalCommand } from './rowActions'
import { mutateSession, shareRead } from './sessionActions'
import { useListPrefs, useSessionOrder, useSessions, watchSessions } from './useSessions'
import { useProjects, watchProjects } from './useProjects'
import { ipcMessage } from '../ui/ipcMessage'
import { useInstances } from './useInstances'
import { syncWatch, useWatch } from './watch'
import { tabFloat } from '../viewport/TabFloat'
import { useRowMenu } from '../ui/rowMenu'
import { initialWindowFocus, subscribeWindowFocus } from '../ui/windowFocus'
import { usePanelControl } from '../shell/panelControl'

const shortModel = (slug: string) => (slug ?? '').split('/').pop() ?? ''
const SEEN_KEY = 'hermes-workstation:v1:seen'
const readSeen = (): Record<string, number> => { try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') } catch { return {} } }

// What a row's orb shows, as one string, so a row is drawn again only when its orb changes and not on every streamed word.
const orbKey = (turn: TurnState | undefined, show: boolean) => {
  if (!turn || !show) return ''
  const plan = orbFor(turn)
  return [plan.loop, plan.speed, plan.alert ? 1 : 0, plan.word].join('|')
}
/** The orb of a session whose turn is running: for the open conversation its own turn, for one open beside its pane's, for any other the one watched from
 *  here. It is the same plan the status panel draws, so the row says what that session is doing right now. */
function useRowOrb(id: string, open: boolean, running: boolean) {
  const own = useChat(s => (open ? orbKey(s.turn, s.turn.busy) : ''))
  const tab = useTabs(s => s.tabs.find(t => t.kind === 'chat' && t.sessionId === id)?.id)
  const side = (tab ? paneStore(tab) : useChat)(s => (tab ? orbKey(s.turn, s.turn.busy) : '')) // a pane's session is not in the watch list
  const watched = useWatch(s => { const turn = open ? undefined : s.turns[id]; return orbKey(turn, running && Boolean(turn && (turn.busy || turn.prompt))) })
  const [loop, speed, alert, word] = (own || side || watched).split('|')
  return loop ? { loop, speed: Number(speed), alert: alert === '1', word: word.charAt(0).toUpperCase() + word.slice(1) } : null
}

/** The mime type of a row being dragged to a new place: any other drag (files from Explorer, a file row of the Project tab) is not ours. */
export const SESSION_DRAG = 'application/x-hw-session'

/** A background process with no turn running: dashes march round a prompt sign. Square, so it is never read as the thinking orb. */
const JobMark = () => (
  <span className="job-mark" data-job-mark aria-hidden="true">
    <svg width="28" height="28" viewBox="0 0 28 28"><rect x="2" y="2" width="24" height="24" rx="6" pathLength="48" /></svg>
    <Terminal size={13} strokeWidth={1.75} />
  </span>
)

const DOT_CLASS: Record<SessionDotState, string> = {
  alert: 'bg-rk session-dot-alert session-dot-pulse',
  error: 'bg-rk session-dot-alert session-dot-pulse',
  working: 'session-dot-working session-dot-pulse',
  done: 'bg-ps',
  idle: 'bg-n2'
}

function Row({ r, group, now, selected, unread, done, alert, errored, editing, cost, line, onSelect, onMenu, onRename, onCancel, onDragRow, onStep }: {
  r: SessionRow; group: string; now: number; selected: boolean; unread: boolean; done: boolean; alert: boolean; errored: boolean; editing: boolean; cost?: number; line?: 'before' | 'after'
  onSelect(): void; onMenu(x: number, y: number): void; onRename(title: string): void; onCancel(): void; onDragRow(): void; onStep(dir: -1 | 1): void
}) {
  const orb = useRowOrb(r.session_id, selected, r.running)
  // Sub-agents still working for this session. Its own turn may be over: it is waiting for them, and so still active.
  const subs = r.subs ?? 0
  const jobs = r.background?.length ?? 0
  const jobsLabel = jobs === 1 ? '1 background job' : `${jobs} background jobs`
  // Its own mark only while nothing else says the session is at work.
  const marching = jobs > 0 && !orb && !r.running && !subs
  // Dot: red pulsing for alert/error, blue pulsing whenever a model or a background process is at work, green when done and not yet selected, otherwise quiet.
  const dotState = sessionDotState({
    alert: alert || Boolean(orb?.alert),
    errored,
    working: Boolean(orb) || r.running || subs > 0 || jobs > 0,
    done: unread || done
  })
  const dot = dotState === 'idle' && selected ? 'bg-ln2' : DOT_CLASS[dotState]
  const dotTitle = dotState === 'alert'
    ? 'Hermes is waiting for your answer in this session'
    : dotState === 'error'
      ? 'This session hit an error'
      : dotState === 'working'
        ? (r.running || orb ? 'Hermes is working in this session' : subs ? `Waiting for ${subs === 1 ? 'its sub-agent' : `${subs} sub-agents`} to finish` : 'A background process is running in this session')
        : dotState === 'done'
          ? 'Done — new messages since you last opened this session'
          : undefined
  const shown = rowLabel(r) || 'Untitled'
  const [draft, setDraft] = useState(r.title ?? '')
  useEffect(() => { if (editing) setDraft(r.title ?? '') }, [editing]) // eslint-disable-line react-hooks/exhaustive-deps
  const title = editing ? (
    <input autoFocus aria-label="Session title" className="min-w-0 flex-1 rounded-sm bg-well px-1 text-sm text-tx outline-none" value={draft} onChange={e => setDraft(e.target.value)}
      onFocus={e => e.currentTarget.select()} onBlur={onCancel}
      onKeyDown={e => { if (e.key === 'Enter') onRename(draft); else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel() } }} />
  ) : <span className={`min-w-0 flex-1 truncate text-sm ${selected ? 'text-tx' : 'text-tx2'}`} title={shown}>{shown}</span>
  const origin = r.source === 'api_server' && r.peerFrom ? r.peerFrom : ''
  const metaText = `${jobs ? `${jobsLabel} · ` : ''}${orb ? `${orb.word} · ` : subs ? `${subs === 1 ? '1 sub-agent' : `${subs} sub-agents`} · ` : ''}${origin ? `${origin} · ` : ''}${shortModel(r.model)} · ${r.message_count} messages${cost !== undefined ? ` · $${cost.toFixed(2)}` : ''}`
  return (
    <div role="listitem" className="contents">
    <div role="button" tabIndex={0} data-session={r.session_id} data-group={group} data-peer-from={origin || undefined} draggable={!editing} data-live={orb ? orb.word : undefined} data-subs={subs || undefined} className={`row relative !items-stretch flex-col !gap-0 !py-1.5 ${orb || marching ? '!pr-11' : ''}`} aria-current={selected} aria-haspopup="menu"
      onClick={editing ? undefined : onSelect}
      onDragStart={e => { e.dataTransfer.setData(SESSION_DRAG, r.session_id); e.dataTransfer.effectAllowed = 'move'; onDragRow() }}
      onContextMenu={e => { e.preventDefault(); onMenu(e.clientX, e.clientY) }}
      onKeyDown={e => {
        if (editing || e.target !== e.currentTarget) return
        if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); onStep(e.key === 'ArrowUp' ? -1 : 1) } // moves the row one place; the focus stays on it
        else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect() }
        else if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') { e.preventDefault(); const box = e.currentTarget.getBoundingClientRect(); onMenu(box.left + 24, box.bottom) }
      }}>
      <span className="flex w-full items-center gap-2">
        <span data-dot={dotState} className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} title={dotTitle} />
        {title}
        {orb || marching ? null : <span className="num shrink-0 sb-meta">{age(r.last_active_at ?? r.started_at, now)}</span>}
      </span>
      <span className="num w-full truncate pl-3.5 sb-meta" title={metaText}>{jobs ? <><span className="text-tx2">{jobsLabel}</span> · </> : null}{orb ? <><span className={orb.alert ? 'text-rk' : 'text-tx2'}>{orb.word}</span> · </> : subs ? <><span className="text-tx2">{subs === 1 ? '1 sub-agent' : `${subs} sub-agents`}</span> · </> : null}{origin ? <><span className="text-tx2">{origin}</span> · </> : null}{shortModel(r.model)} · {r.message_count} messages{cost !== undefined ? <> · <span className="text-tx2">${cost.toFixed(2)}</span></> : null}</span>
      {/* In place of the age: a session at work is "now", and what it is doing is the more useful thing to show. */}
      {line ? <span aria-hidden data-drop-line={line} className={`pointer-events-none absolute inset-x-1 h-px bg-ac/40 ${line === 'before' ? '-top-px' : '-bottom-px'}`} /> : null}
      {orb ? <span className="absolute right-2 top-1/2 -translate-y-1/2" title={orb.alert ? `${orb.word}: Hermes is waiting for you in this session` : `${orb.word}: Hermes is working in this session`}><Orb loop={orb.loop} size={28} speed={orb.speed} tone={orb.alert ? 'alert' : 'normal'} /></span> : null}
      {marching ? <span className="absolute right-2 top-1/2 -translate-y-1/2" title={`Running in the background: ${r.background!.join(' · ')}`}><JobMark /></span> : null}
    </div>
    </div>
  )
}

/** `onFold`: the heading is a button that folds what is under it; `note` then says what is hidden. */
const SectionHead = ({ label, hint, folded, onFold, note, children }: { label: string; hint?: string; folded?: boolean; onFold?(): void; note?: string; children?: React.ReactNode }) => (
  <div className="flex items-center gap-2 px-2 pb-1 pt-3">
    {onFold ? (
      <button type="button" className="flex min-w-0 items-center gap-1 text-left hover:text-tx" aria-expanded={!folded} data-fold={label} title={folded ? `Show ${label.toLowerCase()}` : `Hide ${label.toLowerCase()}`} onClick={onFold}>
        <ChevronRight size={12} strokeWidth={1.5} className={`shrink-0 text-tx3 transition-transform ${folded ? '' : 'rotate-90'}`} />
        <span className="sb-label shrink-0">{label}</span>
        {note ? <span className="min-w-0 truncate sb-meta">{note}</span> : null}
      </button>
    ) : <span className="sb-label min-w-0 truncate" title={hint ?? label}>{label}</span>}
    <div className="divider flex-1" />
    {children}
  </div>
)

/** One choice in the Filter menu: the kind of thing, its name, and a check when it is on. The menu stays open so a whole view is set in one pass. */
const Choice = ({ icon: Icon, label, tip, on, onPick, note, hot }: { icon: LucideIcon; label: string; tip: string; on: boolean; onPick(): void; note?: number; hot?: boolean }) => (
  <button type="button" role="menuitem" className="menu-item" aria-current={on} title={tip} onClick={onPick}>
    <Icon size={14} strokeWidth={1.5} className={`shrink-0 ${hot ? 'text-rk' : 'text-tx3'}`} /><span className="min-w-0 flex-1 truncate">{label}</span>
    {note === undefined ? null : <span className="num shrink-0 text-xs text-tx3">{note}</span>}{on ? <Check size={14} strokeWidth={1.5} className="shrink-0 text-tx2" /> : null}
  </button>
)
const MenuHead = ({ children }: { children: string }) => <div className="label px-2 pb-0.5 pt-2">{children}</div>
/** A row of the Filter menu whose values open inline under it. One is open at a time, so the menu never grows past about 520 px. */
const Fold = ({ icon: Icon, label, value, tip, open, onToggle, children }: { icon: LucideIcon; label: string; value: string; tip: string; open: boolean; onToggle(): void; children: React.ReactNode }) => (
  <>
    <button type="button" role="menuitem" className="menu-item" aria-expanded={open} title={tip} onClick={onToggle}>
      <Icon size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="flex-1">{label}</span>
      <span className="max-w-24 truncate text-xs text-tx2">{value}</span>
      <ChevronRight size={14} strokeWidth={1.5} className={`shrink-0 text-tx3 transition-transform ${open ? 'rotate-90' : ''}`} />
    </button>
    {open ? <div className="pl-3">{children}</div> : null}
  </>
)
const STATUS_CHOICES: Array<[StatusId, string, LucideIcon, boolean]> = [
  ['needs', 'Show sessions with a question or an approval waiting for you', BellRing, true], ['running', 'Show sessions working now, waiting for their sub-agents or running a background process', Activity, false],
  ['unread', 'Show sessions with messages you have not seen', Mail, false], ['idle', 'Show sessions with nothing going on', CirclePause, false]
]
const ORDER_CHOICES: Array<[ListOrder, string, string, LucideIcon]> = [
  ['active', 'Last active', 'Put the sessions with the newest activity first', Clock], ['created', 'Created', 'Put the newest sessions first', CalendarPlus], ['messages', 'Messages', 'Put the longest conversations first', MessageSquare],
  ['cost', 'Cost', 'Put the most expensive sessions first', CircleDollarSign], ['manual', 'Manual', 'Use your own order, set by dragging a session. A focused session also moves with Alt+Up and Alt+Down.', ListOrdered]
]
const GROUP_CHOICES: Array<[ListGroup, string, string, LucideIcon]> = [
  ['date', 'Date', 'Group the sessions by day', CalendarDays], ['folder', 'Folder', 'Group the sessions by working folder', Folder], ['source', 'Source', 'Group the sessions by where they were started', Tag], ['project', 'Hermes project', 'Group the sessions by Hermes project', FolderTree], ['none', 'None', 'Show one list with no groups', List]
]

/** The Filter menu: Order and Group, then Status and Project (several values each), Scheduled runs, Archived and Reset. */
function FilterMenu({ prefs, setPrefs, folders, showArchived, setShowArchived, active, reset, projectsAvailable, canCreateProject, onNewProject }: {
  prefs: ListPrefs; setPrefs(patch: Partial<ListPrefs>): void; folders: FolderChoice[]; showArchived: boolean; setShowArchived(on: boolean): void; active: boolean; reset(): void
  projectsAvailable: boolean; canCreateProject: boolean; onNewProject(): void
}) {
  const [open, setOpen] = useState<'order' | 'group' | 'status' | 'project' | null>(null)
  const fold = (id: NonNullable<typeof open>) => ({ open: open === id, onToggle: () => setOpen(open === id ? null : id) })
  const named = prefs.folders.map(key => folders.find(f => f.key === key)?.label ?? 'a folder')
  const groupChoices = GROUP_CHOICES.filter(c => c[0] !== 'project' || projectsAvailable)
  return (
    <div>
      <MenuHead>View</MenuHead>
      <Fold icon={ArrowDownUp} label="Order" value={ORDER_CHOICES.find(c => c[0] === prefs.order)![1]} tip="Choose how the sessions are ordered" {...fold('order')}>
        {ORDER_CHOICES.map(([id, label, tip, icon]) => <Choice key={id} icon={icon} label={label} tip={tip} on={prefs.order === id} onPick={() => setPrefs({ order: id })} />)}
      </Fold>
      <Fold icon={Rows3} label="Group" value={(groupChoices.find(c => c[0] === prefs.group) ?? GROUP_CHOICES[0])[1]} tip="Choose how the sessions are grouped" {...fold('group')}>
        {groupChoices.map(([id, label, tip, icon]) => <Choice key={id} icon={icon} label={label} tip={tip} on={prefs.group === id} onPick={() => setPrefs({ group: id })} />)}
        {prefs.group === 'project' && projectsAvailable && canCreateProject ? (
          <>
            <div className="divider my-1" />
            <button type="button" role="menuitem" className="menu-item" title="Create a Hermes project from a folder" onClick={onNewProject}>
              <FolderPlus size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="flex-1">New project from folder…</span>
            </button>
          </>
        ) : null}
      </Fold>
      <MenuHead>Show</MenuHead>
      <Fold icon={Activity} label="Status" value={prefs.status.map(id => STATUS_NAMES[id]).join(', ') || 'Any'} tip="Show only sessions in these states. Pick as many as you like." {...fold('status')}>
        <Choice icon={List} label="Any" tip="Show every session, whatever it is doing" on={prefs.status.length === 0} onPick={() => setPrefs({ status: [] })} />
        {STATUS_CHOICES.map(([id, tip, icon, hot]) => (
          <Choice key={id} icon={icon} hot={hot} label={STATUS_NAMES[id]} tip={tip} on={prefs.status.includes(id)} onPick={() => setPrefs({ status: STATUSES.filter(s => (s === id ? !prefs.status.includes(s) : prefs.status.includes(s))) })} />
        ))}
      </Fold>
      <Fold icon={Folder} label="Project" value={named.length === 0 ? 'Any' : named.length === 1 ? named[0] : `${named.length} folders`} tip="Show only sessions started in these working folders. Pick as many as you like." {...fold('project')}>
        <Choice icon={List} label="Any" tip="Show sessions from every folder" on={prefs.folders.length === 0} onPick={() => setPrefs({ folders: [] })} />
        <div className="max-h-48 overflow-y-auto">
          {folders.map(f => (
            <Choice key={f.key} icon={Folder} label={f.label} note={f.count} tip={f.hint ?? 'Show sessions that have no working folder'} on={prefs.folders.includes(f.key)}
              onPick={() => setPrefs({ folders: prefs.folders.includes(f.key) ? prefs.folders.filter(k => k !== f.key) : [...prefs.folders, f.key] })} />
          ))}
        </div>
      </Fold>
      <Choice icon={CalendarClock} label="Scheduled runs" tip={prefs.cron ? 'Hide the sessions that scheduled jobs started' : 'Show the sessions that scheduled jobs started'} on={prefs.cron} onPick={() => setPrefs({ cron: !prefs.cron })} />
      <Choice icon={Archive} label="Archived" tip={showArchived ? 'Hide the archived sessions at the end of the list' : 'Show the archived sessions at the end of the list, to open or restore'} on={showArchived} onPick={() => setShowArchived(!showArchived)} />
      {active ? (
        <>
          <div className="divider my-1" />
          <button type="button" role="menuitem" className="menu-item" title="Put order, grouping, filters and the archived list back to how they start" onClick={reset}>
            <RotateCcw size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="flex-1">Reset</span>
          </button>
        </>
      ) : null}
    </div>
  )
}

// The top list: every row is the same line of type. An icon, the name, and at most one quiet note at the right.
const NAV_LABEL = 'min-w-0 flex-1 truncate text-left text-sm'
const NAV_NOTE = 'shrink-0 sb-meta'

function KanbanSidebarNav() {
  const counts = useKanbanStore(s => s.counts)
  const active = counts.running + counts.ready
  const note = counts.blocked > 0
    ? `${counts.blocked} blocked`
    : counts.running > 0
      ? `${counts.running} running`
      : active > 0
        ? `${active} ready`
        : ''
  return (
    <button
      type="button"
      className="row w-full"
      data-nav="kanban"
      title="Open Kanban in the canvas: multi-agent task board, dispatcher queue, workers and diagnostics (Ctrl+Alt+N for new task)"
      onClick={() => openKanban()}
    >
      <KanbanSquare size={16} strokeWidth={1.5} className="shrink-0" />
      <span className={NAV_LABEL}>Kanban</span>
      {counts.blocked > 0 ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-rk" /> : counts.running > 0 ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-ps" /> : null}
      {note ? <span className={NAV_NOTE}>{note}</span> : null}
    </button>
  )
}

/** Scheduled jobs as one row of the top list: when the next one runs, and a red dot if a job's last run failed. The row
 *  opens the full list. The jobs are always there at one click, and the session list keeps the height they used to take. */
function CronRow({ minute }: { minute: number }) {
  const jobs = useSessions(s => s.jobs)
  const active = useMemo(() => jobs.filter(job => job.enabled !== false && job.state !== 'paused'), [jobs])
  const next = useMemo(() => active.map(job => job.next_run_at).filter(Boolean).sort()[0], [active])
  const failed = active.filter(job => isFailedStatus(job.last_status)).length
  return (
    <button type="button" className="row w-full" data-cron title={failed ? `Open the scheduled jobs. ${failed} ${failed === 1 ? 'job' : 'jobs'} failed on the last run.` : 'Open the list of scheduled jobs'} onClick={() => useCronPanel.getState().setOpen(true)}>
      <CalendarClock size={16} strokeWidth={1.5} className="shrink-0" /><span className={NAV_LABEL}>Cron jobs</span>
      {failed ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-rk" /> : null}
      <span className={NAV_NOTE}>{jobs.length === 0 ? 'none' : next ? `next ${timeUntil(next, minute * 60_000)}` : jobs.some(isPaused) ? 'paused' : 'none due'}</span>
    </button>
  )
}

/** The sessions whose own store in this window holds a question: the right column's and every conversation open beside's (those are not in the watch list). */
export const askingNow = () => liveStores().flatMap(store => { const { turn, sessionId } = store.getState(); return turn.prompt && sessionId ? [sessionId] : [] }).join('\n')
function subscribeStores(notify: () => void): () => void {
  const subs = new Map<unknown, () => void>()
  // Stores come and go only when tabs/panes mount or release; never poll on every streamed gateway token.
  const sync = () => {
    const live = liveStores()
    for (const store of live) if (!subs.has(store)) subs.set(store, store.subscribe(notify))
    for (const [store, off] of subs) if (!live.includes(store as never)) { off(); subs.delete(store) }
    notify()
  }
  sync()
  const offTabs = useTabs.subscribe(sync)
  const offPanes = onPaneStoresChange(sync)
  return () => { offTabs(); offPanes(); subs.forEach(off => off()) }
}

const INSTANCE_DOT: Record<HermesInstance['state'], string> = {
  online: 'bg-ps',
  connecting: 'session-dot-working session-dot-pulse',
  asleep: 'bg-ng',
  offline: 'bg-n2',
  unknown: 'bg-n2'
}

const instanceBadge = (inst: HermesInstance): string => {
  if (inst.kind === 'local') return inst.state === 'online' ? 'Local' : inst.state === 'connecting' ? 'Starting' : 'Offline'
  if (inst.state === 'connecting') return inst.kind === 'cloud' ? 'Waking…' : 'Connecting…'
  if (inst.kind === 'cloud') return inst.state === 'asleep' ? 'Asleep' : inst.state === 'online' ? 'Awake' : 'Offline'
  return inst.state === 'online' ? 'Online' : 'Offline'
}

type InstanceMenuAction = 'ask' | 'connect' | 'disconnect' | 'wake' | 'quick' | 'dashboard' | 'refresh'

function InstanceMenu({ inst, active, x, y, onPick, onClose }: {
  inst: HermesInstance; active: boolean; x: number; y: number
  onPick(action: InstanceMenuAction): void; onClose(): void
}) {
  const box = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('button')?.focus()
    const onDown = (event: MouseEvent) => { if (!box.current?.contains(event.target as Node)) close.current() }
    const onBlur = () => close.current()
    window.addEventListener('mousedown', onDown)
    window.addEventListener('blur', onBlur)
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('blur', onBlur) }
  }, [inst.id])

  const entries: Array<{ action: InstanceMenuAction; label: string; icon: LucideIcon } | 'divider'> = []
  if (!active) {
    entries.push({
      action: 'connect',
      label: inst.kind === 'cloud' && inst.state === 'asleep' ? 'Wake & connect' : 'Connect',
      icon: Plug
    })
  } else if (inst.kind !== 'local') {
    entries.push({ action: 'disconnect', label: 'Disconnect (back to Local)', icon: Unplug })
  }
  if (inst.kind === 'cloud') {
    entries.push({
      action: 'wake',
      label: inst.state === 'online' ? 'Check status' : 'Wake up',
      icon: Zap
    })
  } else if (inst.kind === 'lan') {
    entries.push({ action: 'wake', label: 'Check connection', icon: Zap })
  }
  if (inst.kind !== 'local') {
    entries.push({ action: 'quick', label: 'Quick message (Bot Chat)', icon: Send })
  }
  if (inst.dashboardUrl) {
    entries.push({ action: 'dashboard', label: 'Open cloud dashboard', icon: ExternalLink })
  }
  if (entries.length) entries.push('divider')
  entries.push({ action: 'ask', label: 'Ask in chat', icon: MessageSquarePlus }, { action: 'refresh', label: 'Refresh all instances', icon: RefreshCw })

  const width = 224
  const height = entries.reduce((sum, entry) => sum + (entry === 'divider' ? 9 : 32), 8)
  const left = Math.max(4, Math.min(x, window.innerWidth - width - 4))
  const top = Math.max(4, Math.min(y, window.innerHeight - height - 4))

  return (
    <div
      ref={box}
      role="menu"
      aria-label={`Actions for ${inst.name}`}
      data-instance-menu={inst.id}
      className="menu-panel fixed z-50"
      style={{ left, top, width }}
      onKeyDown={event => menuKeys(event, onClose)}
    >
      {entries.map((entry, index) => {
        if (entry === 'divider') return <div key={`d${index}`} className="divider my-1" />
        const Icon = entry.icon
        return (
          <button
            key={entry.action}
            type="button"
            role="menuitem"
            data-instance-menu-action={entry.action}
            className="menu-item"
            onClick={() => onPick(entry.action)}
          >
            <Icon size={14} strokeWidth={1.5} className="shrink-0 text-tx3" />
            <span className="flex-1">{entry.label}</span>
          </button>
        )
      })}
    </div>
  )
}

const INSTANCES_FOLDED = 'hermes-workstation:v1:instances-folded'
function InstancesSection() {
  const instances = useInstances(s => s.instances)
  const activeId = useInstances(s => s.activeId)
  const refreshing = useInstances(s => s.refreshing)
  const switching = useInstances(s => s.switching)
  const error = useInstances(s => s.error)
  const load = useInstances(s => s.load)
  const selectInstance = useInstances(s => s.select)
  const wakeInstance = useInstances(s => s.wake)
  const quickSend = useInstances(s => s.quickSend)

  const [quickId, setQuickId] = useState<string | null>(null)
  const [quickText, setQuickText] = useState('')
  const [quickBusy, setQuickBusy] = useState(false)
  const [quickResult, setQuickResult] = useState<{ id: string; ok: boolean; text: string } | null>(null)
  const [instMenu, setInstMenu] = useState<{ inst: HermesInstance; x: number; y: number } | null>(null)
  const [folded, setFolded] = useState(() => { try { return localStorage.getItem(INSTANCES_FOLDED) === '1' } catch { return false } })
  const fold = () => { const next = !folded; setFolded(next); try { localStorage.setItem(INSTANCES_FOLDED, next ? '1' : '0') } catch { /* ignore */ } }
  const current = instances.find(i => i.id === activeId)

  const toast = (text: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail: text }))

  const pickMenu = (inst: HermesInstance, action: InstanceMenuAction) => {
    setInstMenu(null)
    if (action === 'ask') { askInChat(askAbout(`the Hermes instance "${inst.name}"`)); return }
    if (action === 'connect') { void selectInstance(inst.id); return }
    if (action === 'disconnect') { void selectInstance('local'); return }
    if (action === 'quick') { setQuickId(inst.id); setQuickResult(null); return }
    if (action === 'dashboard' && inst.dashboardUrl) { openWeb(inst.dashboardUrl); return }
    if (action === 'refresh') { void load(true); return }
    if (action === 'wake') {
      toast(inst.kind === 'cloud' ? `Waking ${inst.name}…` : `Checking ${inst.name}…`)
      void wakeInstance(inst.id).then(res => {
        if (res.ok) toast(inst.kind === 'cloud' ? `${inst.name} is awake` : `${inst.name} is online`)
        else toast(res.error || `${inst.name} is offline`)
      })
    }
  }

  const sendQuick = async (inst: HermesInstance) => {
    const body = quickText.trim()
    if (!body || quickBusy) return
    setQuickBusy(true)
    setQuickResult(null)
    try {
      const res = await quickSend(inst.id, body)
      if (res.ok) {
        setQuickText('')
        setQuickResult({ id: inst.id, ok: true, text: res.reply?.trim() || 'Delivered to Bot Chat.' })
      } else {
        setQuickResult({ id: inst.id, ok: false, text: res.error || 'Could not send message.' })
      }
    } finally {
      setQuickBusy(false)
    }
  }

  return (
    <div className="shrink-0 px-2" data-instances-section>
      <SectionHead label="Instances" folded={folded} onFold={fold} note={folded ? current?.name : undefined}>
        <button
          type="button"
          className="icon-btn !h-6 !w-6"
          aria-label="Refresh connected instances"
          title="Refresh connected Nous Cloud and home-network Hermes instances"
          disabled={refreshing}
          onClick={() => void load(true)}
        >
          <RefreshCw size={13} strokeWidth={1.5} className={refreshing ? 'animate-spin text-ac' : ''} />
        </button>
      </SectionHead>
      {folded ? null : <div className="max-h-[176px] overflow-y-auto" role="list" aria-label="Hermes instances">
        {instances.map(inst => {
          const active = inst.id === activeId
          const Icon = inst.kind === 'local' ? Monitor : inst.kind === 'cloud' ? Cloud : Server
          const isQuick = quickId === inst.id
          const tip = [
            `${inst.name} (${inst.detail})`,
            inst.note,
            inst.kind === 'cloud' && inst.state === 'asleep'
              ? 'Sleeping on Nous Cloud. Click to wake and open its sessions directly here.'
              : active
                ? 'Active Hermes instance shown in Sessions below.'
                : 'Click to switch Sessions and chat directly to this Hermes instance.'
          ].filter(Boolean).join(' · ')
          return (
            <div key={inst.id} role="listitem" className="mb-0.5">
              <div
                className="row group w-full gap-1.5"
                data-instance={inst.id}
                data-instance-kind={inst.kind}
                data-instance-state={inst.state}
                data-quick-open={isQuick ? 'true' : undefined}
                aria-current={active ? 'true' : undefined}
                onContextMenu={e => { e.preventDefault(); setInstMenu({ inst, x: e.clientX, y: e.clientY }) }}
                onKeyDown={e => {
                  if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
                    e.preventDefault()
                    const box = e.currentTarget.getBoundingClientRect()
                    setInstMenu({ inst, x: box.left + 24, y: box.bottom })
                  }
                }}
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  disabled={switching && !active}
                  title={tip}
                  onClick={() => void selectInstance(inst.id)}
                >
                  <span className={`h-2 w-2 shrink-0 rounded-full ${INSTANCE_DOT[inst.state]}`} aria-hidden="true" />
                  <Icon size={14} strokeWidth={1.5} className="shrink-0 text-tx2" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{inst.name}</span>
                  <span
                    className={`sb-meta inst-status shrink-0 text-right${inst.state === 'online' ? ' inst-status-connected' : ''}`}
                    data-instance-badge={inst.id}
                  >
                    {instanceBadge(inst)}
                  </span>
                </button>
                {inst.kind !== 'local' ? (
                  <div className="inst-acts">
                    <button
                      type="button"
                      className={`icon-btn !h-5 !w-5 ${isQuick ? '!text-ac' : ''}`}
                      data-instance-quick={inst.id}
                      aria-label={`Quick message ${inst.name}`}
                      title={`Send a fast direct Bot Chat message to ${inst.name} without switching sessions`}
                      onClick={e => {
                        e.stopPropagation()
                        setQuickId(cur => (cur === inst.id ? null : inst.id))
                        setQuickResult(null)
                      }}
                    >
                      <Send size={11} strokeWidth={1.6} />
                    </button>
                    {inst.dashboardUrl ? (
                      <button
                        type="button"
                        className="icon-btn !h-5 !w-5"
                        data-instance-dashboard={inst.id}
                        aria-label={`Open ${inst.name} cloud dashboard`}
                        title={`Open ${inst.name}'s Nous Cloud dashboard in a canvas browser tab`}
                        onClick={e => { e.stopPropagation(); openWeb(inst.dashboardUrl!) }}
                      >
                        <ExternalLink size={11} strokeWidth={1.6} />
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
              {inst.error ? <p role="alert" className="px-2 pb-1 sb-meta !text-rk">{inst.error}</p> : null}
              {isQuick ? (
                <form
                  className="mx-1 mb-1 mt-1 rounded-md border border-ln-soft bg-bg3 p-1.5"
                  data-instance-quick-form={inst.id}
                  onSubmit={e => { e.preventDefault(); void sendQuick(inst) }}
                >
                  <div className="flex items-center gap-1">
                    <input
                      className="input !h-6 min-w-0 flex-1 !px-2 text-xs"
                      autoFocus
                      disabled={quickBusy}
                      aria-label={`Direct message to ${inst.name}`}
                      placeholder={`Message ${inst.name} (Bot Chat)…`}
                      value={quickText}
                      onChange={e => setQuickText(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setQuickId(null) } }}
                    />
                    <button
                      type="submit"
                      className="btn btn-primary !h-6 shrink-0 !px-2 text-xs"
                      disabled={quickBusy || !quickText.trim()}
                      title={`Send directly to ${inst.name}'s Bot Chat`}
                    >
                      {quickBusy ? '…' : 'Send'}
                    </button>
                  </div>
                  {quickResult && quickResult.id === inst.id ? (
                    <div className="mt-1.5 flex items-start gap-1.5 text-xs">
                      <p className={`min-w-0 flex-1 line-clamp-3 whitespace-pre-wrap break-words ${quickResult.ok ? 'text-tx2' : 'text-rk'}`}>
                        {quickResult.text}
                      </p>
                      {quickResult.ok ? (
                        <button
                          type="button"
                          className="btn btn-quiet !h-5 shrink-0 !px-1.5 text-xs text-ac"
                          title={`Switch Sessions to ${inst.name}`}
                          onClick={() => { setQuickId(null); void selectInstance(inst.id) }}
                        >
                          Open
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </form>
              ) : null}
            </div>
          )
        })}
      </div>}
      {error ? <p role="alert" className="px-2 pb-1 sb-meta !text-rk">{error}</p> : null}
      {instMenu ? (
        <InstanceMenu
          inst={instMenu.inst}
          active={instMenu.inst.id === activeId}
          x={instMenu.x}
          y={instMenu.y}
          onPick={action => pickMenu(instMenu.inst, action)}
          onClose={() => setInstMenu(null)}
        />
      ) : null}
    </div>
  )
}

export function Sidebar() {
  const { rows, selected, loading, error, select, truncated, olderDone, olderUnavailable, olderLoading, loadOlder } = useSessions()
  const openMessages = useChat(s => s.rows.length)
  const warm = useChat(s => s.warm) // made ahead of its first message: not a conversation to list yet
  const activeInstanceId = useInstances(s => s.activeId)
  const activeInstance = useInstances(s => s.instances.find(i => i.id === s.activeId) ?? null)
  const selectInstance = useInstances(s => s.select)
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const focus = () => { searchRef.current?.focus(); searchRef.current?.select() }
    window.addEventListener('hw:session-search', focus)
    return () => window.removeEventListener('hw:session-search', focus)
  }, [])
  const { prefs, set: setPrefs, reset: resetPrefs } = useListPrefs()
  const projectsAvailable = useProjects(s => s.available)
  const projectList = useProjects(s => s.projects)
  const effectiveGroup = prefs.group === 'project' && !projectsAvailable ? 'date' : prefs.group
  const includeCron = prefs.cron
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set()) // groups of more than 30 rows that were opened up
  const [foldedProjects, setFoldedProjects] = useState<Set<string>>(new Set())
  const [editingProject, setEditingProject] = useState<string | null>(null)
  const [projectDraft, setProjectDraft] = useState('')
  const [pluginsOpen, setPluginsOpen] = useState(() => { try { return localStorage.getItem('hermes-workstation:v1:nav-plugins-open') !== '0' } catch { return true } })
  const togglePluginsNav = () => setPluginsOpen(v => { const next = !v; try { localStorage.setItem('hermes-workstation:v1:nav-plugins-open', next ? '1' : '0') } catch { /* ignore */ } return next })
  const [nativeError, setNativeError] = useState('')
  const [seen, setSeen] = useState(readSeen)
  const [menu, setMenu] = useState<{ row: SessionRow; x: number; y: number } | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<SessionRow | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000))
  useEffect(() => watchSessions(), [])
  // Hermes projects are read only while the list is grouped by project, and only on this device.
  useEffect(() => {
    if (effectiveGroup !== 'project' || activeInstanceId !== 'local') return
    return watchProjects()
  }, [effectiveGroup, activeInstanceId])
  useEffect(() => {
    if (!projectsAvailable && prefs.group === 'project') setPrefs({ group: 'date' })
  }, [projectsAvailable, prefs.group, setPrefs])
  // Sessions the list shows as running are watched, so their rows can mirror their orbs. A scheduled run only while shown.
  useEffect(() => syncWatch(rows.filter(r => r.running && (includeCron || r.source !== 'cron')).map(r => r.session_id), selected), [rows, selected, includeCron])
  useEffect(() => {
    const bump = () => { if (!document.hidden) setMinute(Math.floor(Date.now() / 60_000)) }
    const t = setInterval(bump, 30_000)
    document.addEventListener('visibilitychange', bump)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', bump) }
  }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (newSessionKey(event)) { event.preventDefault(); select(null) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [select])
  // What is on screen counts as seen: remember its message count. A folded right column and a conversation tab behind another tab are not on screen.
  const beside = useTabs(s => s.tabs.flatMap(t => (t.kind === 'chat' && (s.active === t.id || s.out[t.id]) ? [t.sessionId] : [])).join('\n'))
  const folded = usePanelControl(s => s.rightCollapsed)
  const viewing = useMemo(() => new Set([folded ? null : selected, ...beside.split('\n')].filter((id): id is string => Boolean(id))), [selected, folded, beside])
  useEffect(() => {
    const next = seenNow(rows, seen, viewing, truncated)
    if (!next) return
    setSeen(next)
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(next)) } catch { /* ignore */ }
  }, [rows, viewing, openMessages, seen, truncated])
  // Hermes keeps what was read for every device, so it hears of what is open here while this window is in front.
  const [focused, setFocused] = useState(initialWindowFocus)
  useEffect(() => subscribeWindowFocus(setFocused), [])
  const reported = useRef<ReadonlySet<string>>(new Set())
  const told = useRef(new Map<string, string>())
  useEffect(() => {
    if (!focused) return
    const due = toMarkRead(rows, viewing, reported.current, told.current)
    reported.current = viewing
    for (const r of due) void shareRead(r, true, false).catch(() => {}) // the next message in it tries again
  }, [rows, viewing, focused])

  const now = minute * 60
  const filtered = useMemo(() => rows.filter(r => r.session_id !== warm), [rows, warm])
  // Status is decided from what the list and the watch already hold: no call per row. A question is known for the open conversation, the one beside it and the watched (running) ones.
  const asking = useWatch(s => Object.keys(s.turns).filter(id => s.turns[id].prompt).join('\n'))
  const openAsking = useChat(s => Boolean(s.turn.prompt))
  const openError = useChat(s => Boolean(s.turn.error))
  const watchedErrored = useWatch(s => Object.keys(s.turns).filter(id => Boolean(s.turns[id].error)).join('\n'))
  const storesAsking = useSyncExternalStore(subscribeStores, askingNow)
  const needs = useMemo(() => needsYou([...(asking ? asking.split('\n') : []), ...(storesAsking ? storesAsking.split('\n') : [])], selected, openAsking), [asking, storesAsking, selected, openAsking])
  // Track background sessions that errored or finished while not actively selected so their dot stays red or green until brought to front.
  const [erroredIds, setErroredIds] = useState<Set<string>>(() => new Set())
  const [doneUnviewed, setDoneUnviewed] = useState<Set<string>>(() => new Set())
  const prevActive = useRef<Set<string>>(new Set())
  const viewingRef = useRef(viewing)
  viewingRef.current = viewing
  useEffect(() => {
    return window.gw.onEvent(ev => {
      const id = ev.session_id
      if (!id) return
      if (ev.type === 'error' || (ev.type === 'message.complete' && (ev.payload?.status === 'failed' || ev.payload?.status === 'error' || Boolean(ev.payload?.error)))) {
        setErroredIds(prev => (prev.has(id) ? prev : new Set(prev).add(id)))
        setDoneUnviewed(prev => { if (!prev.has(id)) return prev; const n = new Set(prev); n.delete(id); return n })
      } else if (ev.type === 'message.start') {
        setErroredIds(prev => { if (!prev.has(id)) return prev; const n = new Set(prev); n.delete(id); return n })
        setDoneUnviewed(prev => { if (!prev.has(id)) return prev; const n = new Set(prev); n.delete(id); return n })
      } else if (ev.type === 'message.complete' && !queuedSettlement(ev) && !viewingRef.current.has(id)) {
        setDoneUnviewed(prev => (prev.has(id) ? prev : new Set(prev).add(id)))
      }
    })
  }, [])
  useEffect(() => {
    const nowActive = new Set(rows.filter(r => r.running || (r.subs ?? 0) > 0).map(r => r.session_id))
    const present = new Set(rows.map(r => r.session_id))
    const newlyDone = [...prevActive.current].filter(id => !nowActive.has(id) && present.has(id) && !viewing.has(id))
    prevActive.current = nowActive
    if (newlyDone.length) {
      setDoneUnviewed(prev => {
        const next = new Set(prev)
        newlyDone.forEach(id => next.add(id))
        return next
      })
    }
  }, [rows, viewing])
  useEffect(() => {
    if (viewing.size === 0) return
    setDoneUnviewed(prev => {
      let changed = false
      for (const id of viewing) if (prev.has(id)) { changed = true; break }
      if (!changed) return prev
      const n = new Set(prev)
      for (const id of viewing) n.delete(id)
      return n
    })
    setErroredIds(prev => {
      let changed = false
      for (const id of viewing) if (prev.has(id)) { changed = true; break }
      if (!changed) return prev
      const n = new Set(prev)
      for (const id of viewing) n.delete(id)
      return n
    })
  }, [viewing])
  const allErrored = useMemo(() => {
    const out = new Set(erroredIds)
    if (selected && openError) out.add(selected)
    if (watchedErrored) watchedErrored.split('\n').forEach(id => { if (id) out.add(id) })
    return out
  }, [erroredIds, selected, openError, watchedErrored])
  const unreadIds = useMemo(() => unreadOf(rows, seen, viewing), [rows, seen, viewing])
  const isUnread = (r: SessionRow) => unreadIds.has(r.session_id)
  const shownRows = useMemo(() => filtered.filter(r => includeCron || r.source !== 'cron'), [filtered, includeCron])
  const folders = useMemo(() => folderChoices(shownRows), [shownRows])
  const liveF = useMemo(() => liveFolders(prefs.folders, filtered), [prefs.folders, filtered])
  const narrowed = prefs.status.length > 0 || liveF.length > 0
  const filters = useMemo(() => ({ statuses: prefs.status, folders: liveF, needs, unread: unreadIds }), [prefs.status, liveF, needs, unreadIds])
  // Cost is not in the list rows: Hermes's ledger is read once for all of them when that order is chosen, and refreshed on row updates.
  const [costs, setCosts] = useState<Record<string, number>>({})
  const byCost = prefs.order === 'cost'
  useEffect(() => {
    if (!byCost) return
    if (activeInstanceId !== 'local') { setCosts({}); return }
    let live = true
    const timer = setTimeout(() => { void window.shell.sessionCosts().then(c => { if (live) setCosts(c) }).catch(() => {}) }, 150)
    return () => { live = false; clearTimeout(timer) }
  }, [byCost, rows, activeInstanceId])
  const manualIds = useSessionOrder(s => s.ids)
  const groupProjects = useMemo(() => (effectiveGroup === 'project' && activeInstanceId === 'local' ? projectList : []), [effectiveGroup, activeInstanceId, projectList])
  const groups = useMemo(() => groupSessions(filtered, now, { query, includeCron, ...filters, order: prefs.order, group: effectiveGroup, costs, manual: manualIds, projects: groupProjects }), [filtered, query, includeCron, filters, prefs.order, effectiveGroup, now, costs, manualIds, groupProjects])
  const peerRows = useMemo(() => peerJobRows(filtered, { query, ...filters, order: prefs.order, costs, manual: manualIds }), [filtered, query, filters, prefs.order, costs, manualIds])
  const peerWaiting = useMemo(() => peerRows.filter(r => needs.has(r.session_id)), [peerRows, needs])
  const peerOrigins = useMemo(() => peerOriginSummary(peerRows), [peerRows])
  const [peerOpen, setPeerOpen] = useState(false)
  const [peerMenu, setPeerMenu] = useState<MenuAt | null>(null)
  const showAllPeers = peerOpen || Boolean(query.trim() || prefs.status.length > 0)
  const visiblePeerRows = showAllPeers ? peerRows : peerWaiting
  // A row dragged to a new place: the drag is ours only with our own mime type; the line shows where it lands, inside its own group.
  const dragged = useRef<{ id: string; group: string } | null>(null)
  const [line, setLine] = useState<{ id: string; after: boolean } | null>(null)
  const refocus = useRef<string | null>(null)
  useEffect(() => { if (refocus.current) { document.querySelector<HTMLElement>(`[data-session="${CSS.escape(refocus.current)}"]`)?.focus(); refocus.current = null } })
  const move = (id: string, target: string, after: boolean) => {
    const visible = [...groups.flatMap(g => g.rows.map(r => r.session_id)), ...visiblePeerRows.map(r => r.session_id)]
    const next = reorderSessions({ rows: filtered, visible, manualOn: prefs.order === 'manual', stored: manualIds, id, target, after })
    if (!next) return
    useSessionOrder.getState().set(next)
    if (prefs.order !== 'manual') setPrefs({ order: 'manual' })
  }
  const dropPlace = (e: React.DragEvent<HTMLElement>): { id: string; after: boolean } | null => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-session][data-group]')
    const from = dragged.current
    if (!from || !row || row.dataset.group !== from.group || row.dataset.session === from.id) return null
    const box = row.getBoundingClientRect()
    return { id: row.dataset.session!, after: e.clientY > box.top + box.height / 2 }
  }
  const step = (group: SessionGroup, id: string, dir: -1 | 1) => {
    const to = stepTarget(capRows(group.rows, unfolded.has(group.key)).map(r => r.session_id), id, dir) // only the rows drawn: a row never moves into the fold
    if (!to) return
    refocus.current = id
    move(id, to.target, to.after)
  }
  const hidden = useMemo(() => hiddenByFilters(filtered, { query, includeCron, ...filters }), [filtered, query, includeCron, filters])
  // Older sessions are not in the loaded list: from three characters on, Hermes's full-text search adds them below the local matches.
  const [hits, setHits] = useState<SessionHit[]>([])
  const needle = query.trim()
  useEffect(() => {
    if (needle.length < 3) { setHits([]); return }
    let stale = false // an answer for an older query must not replace a newer one
    const timer = setTimeout(() => { void window.sessionSearch.find(needle).then(found => { if (!stale) setHits(found) }).catch(() => { if (!stale) setHits([]) }) }, 300)
    return () => { stale = true; clearTimeout(timer) }
  }, [needle])
  const more = useMemo(() => { const shown = new Set(groups.flatMap(g => g.rows.map(r => r.session_id))); return needle.length < 3 ? [] : hits.filter(h => !shown.has(h.session_id)) }, [hits, groups, needle])
  const closeMenu = () => { const id = menu?.row.session_id; setMenu(null); if (id) document.querySelector<HTMLElement>(`[data-session="${CSS.escape(id)}"]`)?.focus() }
  const dynamicPlugins = usePluginTabs(s => s.dynamicTabs)
  const pluginStatus = usePluginTabs(s => s.status)
  const pluginsLoaded = usePluginTabs(s => s.loaded)
  const visiblePluginTabs = useMemo(() => {
    const builtins = PLUGIN_TABS.filter(p => !p.hideWhenUninstalled || (pluginsLoaded && pluginStatus[p.backendId] === true))
    return [...builtins, ...dynamicPlugins]
  }, [dynamicPlugins, pluginStatus, pluginsLoaded])
  const [archiveRev, setArchiveRev] = useState(0)
  // Metadata writes go through the shared `mutateSession` helper (fenced across right column + beside panes, cleans up open tabs).
  const act = async (r: SessionRow, action: MutateAction, title?: string): Promise<boolean> => {
    setBusy(true); setActionError('')
    try {
      await mutateSession(r, action, title)
      if (action === 'archive' || action === 'unarchive') setArchiveRev(n => n + 1)
      return true
    } catch (error) {
      setActionError(`Could not ${action} "${r.title || 'Untitled'}": ${(error as Error).message}`)
      return false
    } finally { setBusy(false) }
  }
  const toast = (text: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail: text }))
  // This window's own mark (the count of messages seen), for rows whose read state Hermes does not keep.
  const markSeen = (r: SessionRow, count: number) => { const next = { ...seen, [r.session_id]: count }; setSeen(next); try { localStorage.setItem(SEEN_KEY, JSON.stringify(next)) } catch { /* ignore */ } }
  const pick = (r: SessionRow, action: RowAction) => {
    setMenu(null); setActionError('')
    const failed = (what: string) => (error: unknown) => setActionError(`Could not ${what} "${r.title || 'Untitled'}": ${(error as Error).message}`)
    switch (action) {
      case 'rename': return setEditing(r.session_id)
      case 'delete': return setDeleting(r)
      case 'beside': return openBeside(r.session_id)
      case 'ask': return askInChat(askSession(r.session_id, r.title))
      case 'unread': case 'read':
        markSeen(r, action === 'read' ? r.message_count : Math.max(0, r.message_count - 1))
        return r.last_read_at === undefined ? undefined : void shareRead(r, action === 'read', true).catch(failed(`mark as ${action}`))
      case 'copy-id': return void window.shell.copy(r.session_id).then(ok => { if (ok) toast('Session ID copied') })
      case 'export': return void exportSession(r).then(path => { if (path) toast(`Exported to ${path}`) }).catch(failed('export'))
      case 'terminal': {
        // Hermes's own terminal interface on this session, in a PowerShell tab of the canvas.
        const command = terminalCommand(r.session_id)
        if (!command) return setActionError('This session has an id that cannot be typed into a terminal.')
        openTerminal()
        return void terminalReady(useTabs.getState().active).then(terminal => terminal.type(`${command}\r`)).catch(failed('open in a terminal'))
      }
      default: return void act(r, action)
    }
  }
  const rename = async (r: SessionRow, raw: string) => {
    const checked = checkTitle(raw)
    if ('error' in checked) return setActionError(checked.error)
    if (checked.title === r.title) return setEditing(null)
    if (await act(r, 'rename', checked.title)) setEditing(null)
  }
  // Archived conversations are not in the list Hermes sends: they are read on request and shown last. Not remembered
  // across a restart: the list starts without them.
  const [showArchived, setShowArchived] = useState(false)
  const [archived, setArchived] = useState<Array<{ id: string; title?: string; display_name?: string; last_active?: number }> | null>(null)
  useEffect(() => {
    if (!showArchived) { setArchived(null); return }
    let live = true
    void window.settings.archivedSessions().then(res => { if (live) setArchived(Array.isArray(res?.sessions) ? res.sessions : []) }).catch(() => { if (live) setArchived([]) })
    return () => { live = false }
  }, [showArchived, rows.length, archiveRev])
  const activeFilters = prefsChanged({ ...prefs, folders: liveF }) || showArchived
  const resetAll = () => { resetPrefs(); setShowArchived(false) }

  // The main list: every row opens in the canvas, and what can stand in a window of its own can go straight there.
  const actions = useRowMenu()
  const navMenu = (e: React.MouseEvent, name: string, openIt: () => unknown, find: ((t: Tab) => boolean) | null) => {
    const tab = find ? useTabs.getState().tabs.find(find) : undefined
    actions.open(e, name, askAbout(`the ${name} page of the Workstation`), [
      { icon: PanelTop, label: 'Open in canvas', on: () => { if (tab) tabFloat(tab.id)?.dock(); openIt() } },
      find && { icon: AppWindow, label: 'Open in its own window', on: async () => {
        openIt()
        // Its window is made from the tab, which is drawn a moment after it exists.
        for (let i = 0; i < 40; i += 1) { const t = useTabs.getState().tabs.find(find); const float = t && tabFloat(t.id); if (float) { if (!useTabs.getState().out[t.id]) float.moveOut(); return } await new Promise(done => setTimeout(done, 50)) }
      } },
      Boolean(tab) && { icon: X, label: 'Close its tab', on: () => useTabs.getState().close(tab!.id) }
    ])
  }
  const toggleProjectFold = (id: string) => setFoldedProjects(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next })
  const projectAct = async (what: string, run: () => Promise<void>): Promise<boolean> => {
    setBusy(true); setActionError('')
    try { await run(); return true }
    catch (error) { setActionError(`Could not ${what}: ${(error as Error).message}`); return false }
    finally { setBusy(false) }
  }
  const createProject = async () => {
    setActionError('')
    let dir: string | null = null
    try { dir = await window.files.pickDirectory() }
    catch (error) { setActionError(`Could not choose a folder: ${ipcMessage(error)}`); return }
    if (!dir) return
    const name = dir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'Project'
    await projectAct(`create a project for "${name}"`, () => useProjects.getState().create(name, dir!))
  }
  const renameProject = async (project: { id: string; label: string }, raw: string) => {
    const name = raw.trim()
    if (!name) { setActionError('A project name cannot be empty.'); return }
    if (name === project.label) { setEditingProject(null); return }
    if (await projectAct(`rename "${project.label}"`, () => useProjects.getState().rename(project.id, name))) setEditingProject(null)
  }
  const projectMenu = (e: React.MouseEvent, project: { id: string; label: string }) => {
    actions.open(e, `${project.label} project`, askAbout(`the Hermes project "${project.label}"`), [
      { icon: Pencil, label: 'Rename project', on: () => { setEditingProject(project.id); setProjectDraft(project.label) } },
      { icon: Archive, label: 'Archive project', hint: 'Hides it from this list. Sessions stay.', on: () => void projectAct(`archive "${project.label}"`, () => useProjects.getState().archive(project.id)) },
      { icon: Trash2, label: 'Delete project', hint: 'Removes only the project. Sessions and files stay.', sure: 'Click again: sessions and files stay', on: () => void projectAct(`delete "${project.label}"`, () => useProjects.getState().remove(project.id)) }
    ])
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="drag-region h-2 shrink-0" aria-hidden="true" />
      <nav className="shrink-0 px-2 pt-2" aria-label="Main">
        {/* Ten rows of 28 px, then it scrolls. The session search below stays in reach. */}
        <div className="max-h-[280px] overflow-y-auto" data-nav-rows>
        <button type="button" className="row w-full" title="Start a new conversation in the right column (Ctrl+N)" onClick={() => select(null)}>
          <SquarePen size={16} strokeWidth={1.5} className="shrink-0" /><span className={NAV_LABEL}>New session</span><kbd className={`${NAV_NOTE} font-sans`}>Ctrl N</kbd>
        </button>
        <button type="button" className="row w-full" data-nav="artifacts" onContextMenu={e => navMenu(e, 'Artifacts', openArtifacts, null)} title="Open Artifacts in the canvas: images, files and links from recent sessions" onClick={() => openArtifacts()}>
          <Layers size={16} strokeWidth={1.5} className="shrink-0" /><span className={NAV_LABEL}>Artifacts</span>
        </button>
        <button type="button" className="row w-full" data-nav="project" onContextMenu={e => navMenu(e, 'Project', openProject, t => t.kind === 'project')} title="Open Project in the canvas: the conversation's folder, its files and git changes" onClick={() => openProject()}>
          <FolderTree size={16} strokeWidth={1.5} className="shrink-0" /><span className={NAV_LABEL}>Project</span>
        </button>
        <button type="button" className="row w-full" data-nav="capabilities" onContextMenu={e => navMenu(e, 'Capabilities', () => openCapabilities(), null)} title="Open Capabilities in the canvas: skills, plugins, MCP connectors and toolsets" onClick={() => openCapabilities()}>
          <Puzzle size={16} strokeWidth={1.5} className="shrink-0" /><span className={NAV_LABEL}>Capabilities</span>
        </button>
        <div onContextMenu={e => navMenu(e, 'Kanban', () => openKanban(), t => t.kind === 'kanban')}><KanbanSidebarNav /></div>
        <button type="button" className="row w-full" data-nav="model-lab" onContextMenu={e => navMenu(e, 'Model Lab', openModelLab, t => t.kind === 'model-lab')} title="Open Model Lab & Prompt Arena in the canvas: compare models side by side and inspect workload telemetry" onClick={() => openModelLab()}>
          <FlaskConical size={16} strokeWidth={1.5} className="shrink-0" /><span className={NAV_LABEL}>Model Lab</span>
        </button>
        <button type="button" className="row w-full" data-nav="plugins-group" aria-expanded={pluginsOpen} title={pluginsOpen ? 'Hide the plugin tabs in this list' : 'Show the plugin tabs in this list'} onClick={togglePluginsNav}>
          <ChevronRight size={15} strokeWidth={1.5} className={`shrink-0 text-tx3 transition-transform ${pluginsOpen ? 'rotate-90' : ''}`} />
          <span className={NAV_LABEL}>Plugins</span>
          <span className={NAV_NOTE}>{visiblePluginTabs.length}</span>
        </button>
        {pluginsOpen ? (
          <div className="pl-3">
            {visiblePluginTabs.map(p => {
              const Icon = p.icon
              return (
                <button key={p.id} type="button" className="row w-full" data-nav={p.id} onContextMenu={e => navMenu(e, p.title, () => openPlugin(p.id), t => t.kind === 'plugin' && t.pluginId === p.id)} title={`Open ${p.title} in the canvas: ${p.description}`} onClick={() => openPlugin(p.id)}>
                  <Icon size={15} strokeWidth={1.5} className="shrink-0" /><span className={NAV_LABEL}>{p.title}</span>
                </button>
              )
            })}
          </div>
        ) : null}
        <div onContextMenu={e => actions.open(e, 'Cron jobs', askAbout('my scheduled jobs'), [{ icon: CalendarClock, label: 'Open the list', on: () => useCronPanel.getState().setOpen(true) }, { icon: RefreshCw, label: 'Check again', on: () => useSessions.getState().loadJobs() }])}><CronRow minute={minute} /></div>
        {actions.menu}
        <button type="button" className="row w-full" title="Open Settings in the canvas (Ctrl+,)" onClick={() => openSettings()}>
          <Settings size={16} strokeWidth={1.5} className="shrink-0" /><span className={NAV_LABEL}>Settings</span><kbd className={`${NAV_NOTE} font-sans`}>Ctrl ,</kbd>
        </button>
        <button type="button" className="row w-full" title="Open Hermes Desktop, the native Hermes app, in its own window" onClick={() => { void window.shell.openNative().then(setNativeError) }}>
          <ExternalLink size={16} strokeWidth={1.5} className="shrink-0" /><span className={NAV_LABEL}>Open Hermes Desktop</span>
        </button>
        </div>
        {nativeError ? <p role="alert" className="px-2 sb-meta !text-rk">Hermes Desktop did not open: {nativeError}</p> : null}
        <label className="row mt-1 w-full cursor-text">
          <Search size={16} strokeWidth={1.5} className="shrink-0" />
          <input ref={searchRef} className="w-full bg-transparent text-sm text-tx outline-none placeholder:text-tx2" placeholder="Search sessions" value={query} onChange={e => setQuery(e.target.value)} aria-label="Search sessions" />
          {query ? (
            <button type="button" className="icon-btn !h-5 !w-5 shrink-0" aria-label="Clear session search" title="Clear the session search" onClick={e => { e.preventDefault(); setQuery('') }}>
              <X size={12} strokeWidth={1.5} />
            </button>
          ) : null}
        </label>
      </nav>
      <InstancesSection />
      {error ? <p role="alert" className="px-3 sb-meta !text-rk">Could not load sessions: {error}</p> : null}
      {actionError && !deleting ? <p role="alert" className="px-3 sb-meta !text-rk">{actionError}</p> : null}
      {/* Permanent Sessions header with Filter button so enabling "Only running" can never hide the control that turns it off. */}
      <div className="shrink-0 px-2">
        <SectionHead label={activeInstanceId !== 'local' && activeInstance ? `Sessions · ${activeInstance.name}` : 'Sessions'}>
          {activeInstanceId !== 'local' ? (
            <button
              type="button"
              className="btn btn-quiet !h-5 !px-1.5 text-xs text-ac"
              data-back-to-local
              title="Switch back to This device's local sessions"
              onClick={() => void selectInstance('local')}
            >
              Local
            </button>
          ) : null}
          <Menu bare title={activeFilters ? `Order, group and filter sessions (changed${narrowed ? `: ${filterSummary({ status: prefs.status, folders: liveF })}` : ''})` : 'Order, group and filter sessions'} tip={activeFilters ? `Choose how the sessions are ordered, grouped and filtered. This view is changed${narrowed ? `: ${filterSummary({ status: prefs.status, folders: liveF })}` : ''}.` : 'Choose how the sessions are ordered, grouped and filtered'} width={224}
            icon={<span className="relative inline-flex"><Filter size={14} strokeWidth={1.5} className={activeFilters ? 'text-ac' : ''} />{activeFilters ? <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-ac" /> : null}</span>}>
            {close => <FilterMenu prefs={prefs} setPrefs={setPrefs} folders={folders} showArchived={showArchived} setShowArchived={setShowArchived} active={activeFilters} reset={resetAll} projectsAvailable={projectsAvailable} canCreateProject={activeInstanceId === 'local'} onNewProject={() => { close(); void createProject() }} />}
          </Menu>
        </SectionHead>
        {activeInstance?.kind === 'lan' && activeInstance.state === 'online' && activeInstance.peerControl === false ? (
          <p data-lan-no-plugin className="mb-1 rounded bg-bg3 px-2.5 py-1.5 text-xs text-tx2">
            Live runs and prompts need peerlink-control on {activeInstance.name}. Answer prompts directly on {activeInstance.name}.
          </p>
        ) : null}
      </div>
      <div className="fade-bottom min-h-0 flex-1 overflow-y-auto px-2 pb-10" data-scroll="sessions" role="list" aria-label="Sessions"
        onDragOver={e => {
          if (!e.dataTransfer.types.includes(SESSION_DRAG)) return // files from Explorer and the Project tab's rows are not ours
          const box = e.currentTarget.getBoundingClientRect()
          e.currentTarget.scrollTop += edgeScroll(e.clientY, box.top, box.bottom)
          const place = dropPlace(e)
          if (!place) { setLine(null); return } // not a place a row may land: no preventDefault, so no drop
          e.preventDefault(); e.dataTransfer.dropEffect = 'move'
          setLine(l => (l && l.id === place.id && l.after === place.after ? l : place))
        }}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setLine(null) }}
        onDragEnd={() => { dragged.current = null; setLine(null) }}
        onDrop={e => {
          if (!e.dataTransfer.types.includes(SESSION_DRAG)) return
          const place = dropPlace(e), from = dragged.current
          e.preventDefault(); setLine(null); dragged.current = null
          if (place && from) move(from.id, place.id, place.after)
        }}>
        <InboxSection collapsible />
        {groups.map((group, index) => {
          const project = effectiveGroup === 'project' ? projectList.find(p => p.id === group.key) : undefined
          const projectFolded = project ? foldedProjects.has(project.id) : false
          const activeRow = (r: SessionRow) => r.running || (r.subs ?? 0) > 0 || Boolean(r.background?.length) || needs.has(r.session_id)
          const rowsShown = projectFolded ? group.rows.filter(activeRow) : capRows(group.rows, unfolded.has(group.key))
          return (
          <section key={group.key} data-project-group={project?.id}>
            {project ? (
              <div className="flex items-center gap-2 px-2 pb-1 pt-3" onContextMenu={e => projectMenu(e, project)}>
                {editingProject === project.id ? (
                  <input autoFocus aria-label="Project name" className="min-w-0 flex-1 rounded-sm bg-well px-1 text-sm text-tx outline-none" value={projectDraft} onChange={e => setProjectDraft(e.target.value)}
                    onFocus={e => e.currentTarget.select()} onBlur={() => setEditingProject(null)}
                    onKeyDown={e => { if (e.key === 'Enter') void renameProject(project, projectDraft); else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditingProject(null) } }} />
                ) : (
                  <button type="button" className="flex min-w-0 items-center gap-1 text-left hover:text-tx" aria-expanded={!projectFolded} data-fold={`project:${project.id}`}
                    title={projectFolded ? `Show the sessions of ${project.label}` : `Hide the sessions of ${project.label}`} onClick={() => toggleProjectFold(project.id)}>
                    <ChevronRight size={12} strokeWidth={1.5} className={`shrink-0 text-tx3 transition-transform ${projectFolded ? '' : 'rotate-90'}`} />
                    <span className="sb-label min-w-0 truncate" title={project.hint}>{project.label}</span>
                  </button>
                )}
                <div className="divider flex-1" />
                {projectFolded ? <span className="num shrink-0 sb-meta">{group.rows.length}</span> : null}
              </div>
            ) : group.label !== 'TODAY' && !(group.label === 'ALL SESSIONS' && index === 0) ? <SectionHead label={group.label} hint={group.hint} /> : null}
            {rowsShown.map(r => (
              <Row key={r.session_id} r={r} group={group.key} line={line?.id === r.session_id ? (line.after ? 'after' : 'before') : undefined} now={now} selected={selected === r.session_id} unread={isUnread(r)} done={doneUnviewed.has(r.session_id) && !(readShared(r) && !r.unread)} alert={needs.has(r.session_id)} errored={allErrored.has(r.session_id)} editing={editing === r.session_id} cost={byCost ? costs[r.session_id] ?? 0 : undefined}
                onSelect={() => select(r.session_id)} onMenu={(x, y) => setMenu({ row: r, x, y })} onRename={raw => void rename(r, raw)} onCancel={() => { setEditing(null); setActionError('') }}
                onDragRow={() => { dragged.current = { id: r.session_id, group: group.key } }} onStep={dir => step(group, r.session_id, dir)} />
            ))}
            {project && !projectFolded && group.rows.length === 0 && project.sessionIds.length === 0 ? <p className="px-2 sb-meta">No sessions yet.</p> : null}
            {projectFolded && group.rows.length > 0 && rowsShown.length === 0 ? <p className="px-2 sb-meta">Folded. {group.rows.length} {group.rows.length === 1 ? 'session' : 'sessions'} hidden.</p> : null}
            {!projectFolded && group.rows.length > GROUP_CAP && !unfolded.has(group.key) ? (
              <button type="button" className="row w-full sb-meta" title={`Show the other ${group.rows.length - GROUP_CAP} sessions of this group`} onClick={() => setUnfolded(new Set(unfolded).add(group.key))}>
                Show {group.rows.length - GROUP_CAP} more
              </button>
            ) : null}
          </section>
          )
        })}
        {peerRows.length > 0 ? (
          <section data-peer-jobs>
            <div className="flex items-center gap-2 px-2 pb-1 pt-3">
              <button
                type="button"
                data-peer-jobs-toggle
                aria-expanded={showAllPeers}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-tx2 hover:text-tx"
                title={`Peer jobs${peerOrigins ? ` from ${peerOrigins}` : ''} (${peerRows.length})${peerWaiting.length ? ` · ${peerWaiting.length} needs you` : ''}`}
                onClick={() => setPeerOpen(v => !v)}
                onContextMenu={e => setPeerMenu(menuAt(e))}
              >
                <ChevronRight size={13} strokeWidth={1.5} className={`shrink-0 text-tx3 transition-transform ${showAllPeers ? 'rotate-90' : ''}`} />
                <span className="sb-label shrink-0">Peer jobs</span>
                {peerWaiting.length > 0 ? (
                  <span data-dot="alert" className="h-1.5 w-1.5 shrink-0 rounded-full bg-rk session-dot-alert session-dot-pulse" title="Hermes is waiting for your answer in a peer job" />
                ) : null}
                {peerOrigins ? <span className="min-w-0 truncate sb-meta">{peerOrigins}</span> : null}
                <span className="num shrink-0 sb-meta">{peerRows.length}</span>
              </button>
              <div className="divider w-4 shrink-0" />
            </div>
            {visiblePeerRows.map(r => (
              <Row key={r.session_id} r={r} group="PEER_JOBS" line={line?.id === r.session_id ? (line.after ? 'after' : 'before') : undefined} now={now} selected={selected === r.session_id} unread={isUnread(r)} done={doneUnviewed.has(r.session_id) && !(readShared(r) && !r.unread)} alert={needs.has(r.session_id)} errored={allErrored.has(r.session_id)} editing={editing === r.session_id} cost={byCost ? costs[r.session_id] ?? 0 : undefined}
                onSelect={() => select(r.session_id)} onMenu={(x, y) => setMenu({ row: r, x, y })} onRename={raw => void rename(r, raw)} onCancel={() => { setEditing(null); setActionError('') }}
                onDragRow={() => { dragged.current = { id: r.session_id, group: 'PEER_JOBS' } }} onStep={dir => step({ key: 'PEER_JOBS', label: 'Peer jobs', rows: visiblePeerRows }, r.session_id, dir)} />
            ))}
          </section>
        ) : null}
        {more.length ? (
          <section data-search-hits>
            <SectionHead label="In all sessions" />
            {more.map(h => (
              <button key={h.session_id} type="button" data-session={h.session_id} className="row !items-stretch w-full flex-col !gap-0 !py-1.5 text-left" aria-current={selected === h.session_id} onClick={() => select(h.session_id)}>
                <span className="w-full min-w-0 truncate text-sm text-tx2" title={h.title || h.snippet}>{h.title || h.snippet || 'Untitled'}</span>
                <span className="num w-full truncate sb-meta">{h.title ? h.snippet : shortModel(h.model ?? '')}</span>
              </button>
            ))}
          </section>
        ) : null}
        {showArchived ? (
          <section data-archived>
            <SectionHead label="ARCHIVED" hint="Open an archived session to read it, or restore it to the list" />
            {archived === null ? <p className="px-2 sb-meta">Loading...</p> : archived.length === 0 ? <p className="px-2 sb-meta">None archived.</p> : archived.map(a => {
              const name = a.title || a.display_name || 'Untitled'
              return (
                <div key={a.id} className="row w-full !py-1" data-session={a.id} aria-current={selected === a.id}>
                  <button type="button" className="min-w-0 flex-1 truncate text-left text-sm text-tx3" title={`Open ${name} to read it. It is archived.`} onClick={() => select(a.id)}>{name}</button>
                  {a.last_active ? <span className="num shrink-0 sb-meta">{age(a.last_active, now)}</span> : null}
                  <button type="button" className="icon-btn !h-6 !w-6 shrink-0" aria-label={`Restore ${name} to the list`} title="Restore this session to the list" disabled={busy} onClick={() => void act({ session_id: a.id, title: name } as SessionRow, 'unarchive')}>
                    <ArchiveRestore size={13} strokeWidth={1.5} />
                  </button>
                </div>
              )
            })}
          </section>
        ) : null}
        {truncated && !olderDone && !olderUnavailable ? (
          <button type="button" data-load-older className="row w-full justify-center sb-meta" title="Read the next older sessions from Hermes" disabled={olderLoading}
            onClick={() => void loadOlder()}>
            {olderLoading ? 'Loading older sessions...' : 'Load older sessions'}
          </button>
        ) : null}
        {hidden > 0 && (groups.length > 0 || more.length > 0) ? (
          <p className="flex items-center gap-2 px-2 pt-3 sb-meta" data-hidden-count>
            <span className="num">{hidden} {hidden === 1 ? 'session' : 'sessions'} hidden by filters</span>
            <button type="button" className="text-ac hover:underline" title="Clear the Status and Project filters" onClick={() => setPrefs({ status: [], folders: [] })}>Reset</button>
          </p>
        ) : null}
        {groups.length === 0 && peerRows.length === 0 && !error && !more.length && !showArchived ? (
          <div className="px-2 pt-3 text-xs text-tx3">
            <p>{loading ? 'Loading sessions...' : query || narrowed ? 'No session matches.' : 'No sessions yet.'}</p>
            {(query || activeFilters) ? (
              <button type="button" className="mt-1.5 sb-meta !text-ac hover:underline" onClick={() => { setQuery(''); resetAll() }}>
                Reset filters
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {menu ? <RowMenu row={menu.row} x={menu.x} y={menu.y} unread={isUnread(menu.row)} open={menu.row.session_id === selected} onPick={action => pick(menu.row, action)} onClose={closeMenu} /> : null}
      {peerMenu ? (
        <ContextMenu at={peerMenu} label="Peer jobs actions" onClose={() => setPeerMenu(null)}>
          <MenuRow icon={ChevronRight} label={peerOpen ? 'Collapse peer jobs' : 'Expand peer jobs'} onPick={() => { setPeerMenu(null); setPeerOpen(v => !v) }} />
          <AskRow text={askAbout(`the Peer jobs group (${peerRows.length}${peerOrigins ? ` from ${peerOrigins}` : ''})`)} onClose={() => setPeerMenu(null)} />
        </ContextMenu>
      ) : null}
      {deleting ? <DeleteDialog title={deleting.title || 'Untitled'} busy={busy} error={actionError} onKeep={() => { setDeleting(null); setActionError('') }} onDelete={() => void act(deleting, 'delete').then(ok => { if (ok) setDeleting(null) })} /> : null}
    </div>
  )
}
