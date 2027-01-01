import {
  Activity, AlertCircle, AppWindow, AudioLines, Blocks, CalendarClock, Check, ClipboardList, ClipboardPaste, Command, Copy, Cpu, EyeOff, Flame, Folder, FolderOpen,
  FolderTree, Gauge, Globe, Image as ImageIcon, KanbanSquare, Layers, LayoutGrid, LocateFixed, MicOff, Moon, PanelBottom, PanelLeft, PanelRight,
  Puzzle, Radio, RefreshCw, RotateCcw, Settings, Snowflake, Square, SquarePen, Sun, Terminal, Timer, Trash2, X, Zap,
  type LucideIcon
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { MAX_CLIPBOARD_HISTORY, type ClipboardHistoryEntry, type ConnStatus, type SystemResources } from '../../shared/types'
import type { PromptCacheMiss } from '../../../vendor/hermes-shared/src/gateway-contract.generated'
import { BackendPanel } from '../backend/Backend'
import { useOps } from '../backend/ops'
import { openBeside } from '../chat/panes'
import { useElsewhere } from '../chat/remoteFile'
import { useChat } from '../chat/useChat'
import { useVoicePrefs } from '../chat/voicePrefs'
import { useVoiceControl } from '../chat/voiceControlEngine'
import { useCronPanel } from '../cron/CronPanel'
import { isFailedStatus, isPaused } from '../cron/cronLogic'
import { useStatusPanel } from '../context/statusPanel'
import { useSubs } from '../context/subs'
import { useSubView } from '../context/SubAgentWindow'
import { useGraphData } from '../graph/graphStore'
import { usePalette } from '../palette/Palette'
import { timeUntil } from '../sessions/groupSessions'
import { useSessions } from '../sessions/useSessions'
import { useWatch } from '../sessions/watch'
import { useTwoClick } from '../ui/twoClick'
import { setAppearance, useAppearance } from '../ui/appearance'
import { askAbout } from '../../shared/askText'
import { AskRow } from '../ui/ContextMenu'
import { Menu, menuKeys } from '../ui/Menu'
import { TerminalSpinner } from '../ui/TerminalLoader'
import { pasteClipboardEntry } from '../ui/pasteTarget'
import { initialWindowFocus, subscribeWindowFocus } from '../ui/windowFocus'
import { remoteWindowCount, subscribeRemoteTabs } from '../viewport/bridgeHost'
import { restoreLoadoutWindows, useLoadouts } from '../viewport/loadouts'
import { activate, applyLoadout, openArtifacts, openCapabilities, openKanban, openProject, openSettings, openTerminal, openWeb, useTabs } from '../viewport/useTabs'
import { useKanbanStore } from '../kanban/useKanbanStore'
import { useWorkflowRecord } from '../viewport/useWorkflowRecord'
import { useConnection } from './ConnectionBanner'
import { usePanelControl } from './panelControl'
import {
  formatBytesGb, formatClockUntil, formatElapsed, formatMbGb, isDefaultStatusBarLayout, loadBarTone, loadTone,
  promptCacheNextTickMs, promptCacheStatus, STATUSBAR_CATALOG, type StatusBarItemId, useStatusBarPrefs
} from './statusBarPrefs'

const ICON = { size: 12, strokeWidth: 1.5 } as const
const MENU_ICON = { size: 13, strokeWidth: 1.5 } as const
const LIVE_SUB = new Set(['queued', 'running'])
const POLL_RESOURCES_MS = 5_000

const CONN_WORD: Record<ConnStatus['state'], string> = {
  ready: 'ready', connecting: 'connecting', reconnecting: 'reconnecting', down: 'unavailable', incompatible: 'incompatible'
}
const connDot = (state: ConnStatus['state']) => (state === 'ready' ? 'bg-ps' : state === 'connecting' || state === 'reconnecting' ? 'bg-ng' : 'bg-rk')

const ITEM_ICONS: Record<StatusBarItemId, LucideIcon> = {
  palette: Command,
  backend: Activity,
  workspace: Folder,
  agents: LocateFixed,
  'voice-control': AudioLines,
  canvas: LayoutGrid,
  kanban: KanbanSquare,
  cron: CalendarClock,
  terminal: Terminal,
  globe: Globe,
  'turn-timer': Timer,
  context: Gauge,
  'cache-hit': Layers,
  speed: Zap,
  'prompt-cache': Flame,
  clipboard: ClipboardList,
  'sys-resources': Cpu,
  streamdeck: Blocks,
  panels: PanelLeft,
  appearance: Sun
}

const toast = (text: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail: text }))
const compactNum = (n?: number) => (n === undefined ? '' : n >= 999_500 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))

function BackendItem() {
  const conn = useConnection()
  const hasUpdate = useOps(s => Boolean(!s.updateCheckFailed && s.updateInfo?.update_available))
  const updateWaits = useOps(s => s.gate !== null)
  const degraded = conn.state !== 'ready'
  return (
    <Menu
      title={hasUpdate ? 'Backend (Hermes update available)' : 'Backend'}
      tip={hasUpdate
        ? 'Open the backend panel: gateway state, restart, the log and Maintenance. A Hermes update is available.'
        : 'Open the backend panel: gateway state, restart, the log and Maintenance'}
      up
      align="left"
      width={440}
      className="h-full"
      trigger={`sb-item ${degraded ? (conn.state === 'down' || conn.state === 'incompatible' ? '!text-rk' : '!text-ng') : ''}`}
      icon={<span className={`h-1.5 w-1.5 shrink-0 rounded-full ${connDot(conn.state)}`} />}
      label={
        <span className="flex items-center gap-1">
          <span className={degraded ? '' : 'text-tx2'}>Backend</span>
          <span className={degraded ? '' : 'text-tx3'}>{CONN_WORD[conn.state]}</span>
          {updateWaits ? <span className="text-ac">· update waiting</span> : null}
          {hasUpdate ? <span className="ml-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-ac" aria-label="Hermes update available" /> : null}
        </span>
      }
    >
      {close => <BackendPanel close={close} conn={conn} />}
    </Menu>
  )
}

function WorkspaceItem() {
  const cwd = useSessions(s => s.rows.find(r => r.session_id === s.selected)?.cwd)
  // Another machine's folder: the same path here is some other folder, so only its text is offered.
  const elsewhere = useElsewhere(s => s.name)
  if (!cwd) return null
  const folder = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || cwd
  return (
    <Menu
      title={`Workspace ${folder}`}
      tip={`Open workspace actions for ${cwd}`}
      up
      align="left"
      width={272}
      className="h-full"
      trigger="sb-item max-w-[160px]"
      icon={<Folder {...ICON} className="shrink-0" />}
      label={<span className="truncate text-tx2">{folder}</span>}
    >
      {close => (
        <div className="py-0.5">
          <div className="num truncate px-2 py-1 text-xs text-tx3" title={cwd}>{cwd}</div>
          <div className="divider my-1" />
          {elsewhere ? null : <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openProject() }}>
            <FolderTree {...MENU_ICON} className="shrink-0 text-tx3" /><span className="flex-1">Open Project tab</span>
          </button>}
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openTerminal() }}>
            <Terminal {...MENU_ICON} className="shrink-0 text-tx3" /><span className="flex-1">Open PowerShell terminal</span>
          </button>
          {elsewhere ? null : <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); void window.files.reveal(cwd).catch(() => {}) }}>
            <FolderOpen {...MENU_ICON} className="shrink-0 text-tx3" /><span className="flex-1">Show in File Explorer</span>
          </button>}
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); void window.shell.copy(cwd).then(ok => { if (ok) toast('Folder path copied') }).catch(() => {}) }}>
            <Copy {...MENU_ICON} className="shrink-0 text-tx3" /><span className="flex-1">Copy folder path</span>
          </button>
        </div>
      )}
    </Menu>
  )
}

function AgentsItem() {
  const subs = useSubs()
  const rows = useSessions(s => s.rows)
  const delegated = useSessions(s => s.delegated)
  const select = useSessions(s => s.select)
  const openAsking = useChat(s => Boolean(s.turn.prompt))
  const watchedAsking = useWatch(s => Object.values(s.turns).some(t => Boolean(t.prompt)))
  const waiting = openAsking || watchedAsking

  const liveSubs = subs.filter(s => LIVE_SUB.has(s.status))
  const failedSubs = subs.filter(s => !LIVE_SUB.has(s.status) && s.status !== 'completed')
  const runningSessions = useMemo(() => rows.filter(r => r.running || (r.subs ?? 0) > 0), [rows])
  const totalLiveSubs = Math.max(liveSubs.length, delegated.length)

  const badge = waiting
    ? 'waiting'
    : totalLiveSubs > 0
      ? `${totalLiveSubs} ${totalLiveSubs === 1 ? 'sub' : 'subs'}`
      : runningSessions.length > 0
        ? `${runningSessions.length} active`
        : failedSubs.length > 0
          ? `${failedSubs.length} failed`
          : null

  return (
    <Menu
      title="Agents and active sessions"
      tip={waiting
        ? 'Open agents panel. Hermes is waiting for your approval or answer.'
        : totalLiveSubs > 0 || runningSessions.length > 0
          ? 'Inspect live sub-agents and running sessions across the gateway'
          : 'Inspect sub-agents and active sessions'}
      up
      align="left"
      width={320}
      className="h-full"
      trigger={`sb-item ${waiting ? '!text-rk' : failedSubs.length > 0 && !totalLiveSubs ? '!text-rk' : ''}`}
      icon={
        waiting
          ? <AlertCircle {...ICON} className="shrink-0 text-rk" />
          : totalLiveSubs > 0 || runningSessions.length > 0
            ? <TerminalSpinner size={14} loop="vortex" />
            : <LocateFixed {...ICON} className="shrink-0" />
      }
      label={
        <span className="flex items-center gap-1">
          <span className={waiting ? '' : 'text-tx2'}>Agents</span>
          {badge ? <span className={`num ${waiting ? 'text-rk' : 'text-tx3'}`}>{badge}</span> : null}
        </span>
      }
    >
      {close => (
        <div className="py-0.5" data-statusbar-agents-panel>
          <div className="label px-2 py-1">Sub-agents in this session</div>
          {subs.length === 0 ? (
            <p className="px-2 pb-1.5 text-xs text-tx3">No sub-agents in the open conversation.</p>
          ) : (
            <div className="max-h-40 overflow-y-auto">
              {subs.map(sub => {
                const live = LIVE_SUB.has(sub.status)
                const failed = !live && sub.status !== 'completed'
                return (
                  <button key={sub.id} type="button" role="menuitem" className="menu-item" onClick={() => { close(); useSubView.getState().open(sub.id) }}>
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${live ? 'animate-pulse bg-ac' : failed ? 'bg-rk' : 'bg-ps'}`} />
                    <span className="num shrink-0 text-xs text-tx">S{sub.index + 1}</span>
                    <span className="min-w-0 flex-1 truncate text-xs text-tx2">{sub.goal || sub.tool || sub.status}</span>
                    <span className="num shrink-0 text-xs text-tx3">{sub.status}</span>
                  </button>
                )
              })}
            </div>
          )}
          <div className="divider my-1" />
          <div className="label px-2 py-1">Running sessions ({runningSessions.length})</div>
          {runningSessions.length === 0 ? (
            <p className="px-2 pb-1.5 text-xs text-tx3">No sessions running right now.</p>
          ) : (
            <div className="max-h-40 overflow-y-auto">
              {runningSessions.map(r => (
                <div key={r.session_id} className="flex items-center gap-1 pr-1">
                  <button type="button" role="menuitem" className="menu-item min-w-0 flex-1" onClick={() => { close(); select(r.session_id) }}>
                    <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-ac" />
                    <span className="min-w-0 flex-1 truncate">{r.title || 'Untitled'}</span>
                    {r.subs ? <span className="num shrink-0 text-xs text-tx3">{r.subs} sub</span> : null}
                  </button>
                  <button type="button" className="icon-btn !h-6 !w-6 shrink-0" aria-label={`Open ${r.title || 'session'} beside`} title="Open this session beside in the canvas"
                    onClick={() => { close(); openBeside(r.session_id) }}>
                    <AppWindow size={12} strokeWidth={1.5} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="divider my-1" />
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); select(null) }}>
            <SquarePen {...MENU_ICON} className="shrink-0 text-tx3" /><span className="flex-1">New session</span><span className="num text-xs text-tx3">Ctrl+N</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); useCronPanel.getState().setOpen(true) }}>
            <CalendarClock {...MENU_ICON} className="shrink-0 text-tx3" /><span className="flex-1">Scheduled jobs</span>
          </button>
        </div>
      )}
    </Menu>
  )
}

function CanvasItem() {
  const tabs = useTabs(s => s.tabs)
  const popouts = useSyncExternalStore(subscribeRemoteTabs, remoteWindowCount, () => 0)
  const loadouts = useLoadouts(s => s.loadouts)
  const recordPhase = useWorkflowRecord(s => s.phase)
  const recordSteps = useWorkflowRecord(s => s.steps)
  const recording = recordPhase === 'recording'
  const hasWebTab = tabs.some(t => t.kind === 'web' || t.kind === 'mail')

  return (
    <Menu
      title="Canvas tabs and loadouts"
      tip={recording
        ? 'Workflow recording is active in the canvas browser. Click to stop or switch tabs.'
        : 'Open canvas views, apply saved tab loadouts, open a browser window or control workflow recording'}
      up
      align="left"
      width={276}
      className="h-full"
      trigger={`sb-item ${recording ? '!text-rk' : ''}`}
      icon={recording
        ? <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-rk" />
        : <LayoutGrid {...ICON} className="shrink-0" />}
      label={
        recording
          ? <span className="tabular-nums">Rec · {recordSteps} {recordSteps === 1 ? 'step' : 'steps'}</span>
          : (
            <span className="flex items-center gap-1 tabular-nums">
              <span className="text-tx2">{tabs.length} {tabs.length === 1 ? 'tab' : 'tabs'}</span>
              {popouts > 0 ? <span className="text-tx3">· {popouts} win</span> : null}
            </span>
          )
      }
    >
      {close => (
        <div className="py-0.5" data-statusbar-canvas-panel>
          {recording ? (
            <>
              <button type="button" role="menuitem" className="menu-item !text-rk" onClick={() => { close(); void useWorkflowRecord.getState().toggle(msg => toast(msg)) }}>
                <Square {...MENU_ICON} className="shrink-0 text-rk" /><span className="flex-1">Stop workflow recording</span><span className="num text-xs">{recordSteps}</span>
              </button>
              <div className="divider my-1" />
            </>
          ) : null}
          <div className="label px-2 py-1">Quick open</div>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); activate('graph') }}>
            <Globe {...MENU_ICON} className="shrink-0 text-tx3" /><span className="flex-1">Knowledge globe</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openWeb('about:blank') }}>
            <LayoutGrid {...MENU_ICON} className="shrink-0 text-tx3" /><span className="flex-1">New browser tab</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openTerminal() }}>
            <Terminal {...MENU_ICON} className="shrink-0 text-tx3" /><span className="flex-1">PowerShell terminal</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openProject() }}>
            <FolderTree {...MENU_ICON} className="shrink-0 text-tx3" /><span className="flex-1">Project</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openArtifacts() }}>
            <Layers {...MENU_ICON} className="shrink-0 text-tx3" /><span className="flex-1">Artifacts</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openKanban() }}>
            <KanbanSquare {...MENU_ICON} className="shrink-0 text-tx3" /><span className="flex-1">Kanban</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openCapabilities() }}>
            <Puzzle {...MENU_ICON} className="shrink-0 text-tx3" /><span className="flex-1">Capabilities</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openSettings() }}>
            <Settings {...MENU_ICON} className="shrink-0 text-tx3" /><span className="flex-1">Settings</span><span className="num text-xs text-tx3">Ctrl+,</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); void window.shell.popout.open(null).catch(() => {}) }}>
            <AppWindow {...MENU_ICON} className="shrink-0 text-tx3" /><span className="flex-1">New browser window</span>
          </button>
          {loadouts.length > 0 ? (
            <>
              <div className="divider my-1" />
              <div className="label px-2 py-1">Saved loadouts</div>
              {loadouts.map(l => (
                <button key={l.id} type="button" role="menuitem" className="menu-item" onClick={() => {
                  close()
                  const res = applyLoadout(l.items, l.activeIndex)
                  void restoreLoadoutWindows(l.windows).then(w => {
                    const parts: string[] = []
                    if (res.opened > 0) parts.push(`${res.opened} ${res.opened === 1 ? 'tab' : 'tabs'}`)
                    if (w.windowsOpened > 0) parts.push(`${w.windowsOpened} browser ${w.windowsOpened === 1 ? 'window' : 'windows'}`)
                    toast(parts.length ? `Opened ${parts.join(' & ')} from ${l.name}` : `Restored ${l.name} tab layout`)
                  })
                }}>
                  <Layers {...MENU_ICON} className="shrink-0 text-ac" />
                  <span className="min-w-0 flex-1 truncate">{l.name}</span>
                  <span className="num shrink-0 text-xs text-tx3">{l.items.length}{l.windows?.length ? ` +${l.windows.length}w` : ''}</span>
                </button>
              ))}
            </>
          ) : null}
          {!recording && hasWebTab ? (
            <>
              <div className="divider my-1" />
              <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); void useWorkflowRecord.getState().toggle(msg => toast(msg)) }}>
                <Radio {...MENU_ICON} className="shrink-0 text-tx3" /><span className="flex-1">Record browser workflow</span>
              </button>
            </>
          ) : null}
        </div>
      )}
    </Menu>
  )
}

function KanbanStatusItem() {
  const counts = useKanbanStore(s => s.counts)
  const active = counts.running + counts.ready + counts.blocked + counts.review
  if (active === 0) return null
  const parts = [
    counts.running ? `${counts.running} running` : '',
    counts.ready ? `${counts.ready} ready` : '',
    counts.blocked ? `${counts.blocked} blocked` : '',
    counts.review ? `${counts.review} review` : ''
  ].filter(Boolean)
  const label = counts.blocked > 0
    ? `${counts.blocked} blocked`
    : counts.running > 0
      ? `${counts.running} running`
      : `${active} queued`
  return (
    <button
      type="button"
      className="sb-item"
      data-statusbar-item="kanban"
      title={`Open Kanban board (${parts.join(' · ')})`}
      onClick={() => openKanban()}
    >
      <KanbanSquare {...ICON} className="shrink-0" />
      <span className={counts.blocked > 0 ? 'text-rk' : counts.running > 0 ? 'text-ps' : 'text-tx2'}>{label}</span>
    </button>
  )
}

function CronItem() {
  const jobs = useSessions(s => s.jobs)
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000))
  useEffect(() => {
    const bump = () => { if (!document.hidden) setMinute(Math.floor(Date.now() / 60_000)) }
    const id = setInterval(bump, 30_000)
    document.addEventListener('visibilitychange', bump)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', bump) }
  }, [])
  const active = useMemo(() => jobs.filter(j => j.enabled !== false && j.state !== 'paused'), [jobs])
  const next = useMemo(() => active.map(j => j.next_run_at).filter(Boolean).sort()[0], [active])
  const failed = active.filter(j => isFailedStatus(j.last_status)).length
  const detail = failed ? `${failed} failed` : next ? `next ${timeUntil(next, minute * 60_000)}` : jobs.some(isPaused) ? 'paused' : `${jobs.length}`
  return (
    <button type="button" className={`sb-item ${failed ? '!text-rk' : ''}`} data-statusbar-item="cron"
      title={failed ? `Open scheduled jobs. ${failed} ${failed === 1 ? 'job' : 'jobs'} failed on the last run.` : 'Open the scheduled jobs panel'}
      onClick={() => useCronPanel.getState().setOpen(true)}>
      <CalendarClock {...ICON} className="shrink-0" />
      <span className={failed ? '' : 'text-tx2'}>Cron</span>
      <span className="num">{detail}</span>
    </button>
  )
}

function GlobeItem() {
  const nodes = useGraphData(s => s.data?.nodes.length)
  return (
    <button type="button" className="sb-item" data-statusbar-item="globe"
      title="Jump to the 3D Knowledge globe in the canvas"
      onClick={() => activate('graph')}>
      <Globe {...ICON} className="shrink-0" />
      <span className="text-tx2">Graph</span>
      {nodes ? <span className="num">{nodes}</span> : null}
    </button>
  )
}

function TurnTimerItem() {
  const busy = useChat(s => s.turn.busy)
  const startedAt = useChat(s => s.turn.startedAt)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!busy || startedAt === null) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [busy, startedAt])
  if (!busy || startedAt === null) return null
  return (
    <span className="sb-text" data-statusbar-item="turn-timer" title="Elapsed time for the running turn">
      <TerminalSpinner size={14} loop="converge" />
      <span className="num text-tx2">{formatElapsed(now - startedAt)}</span>
    </span>
  )
}

function ContextItem() {
  const u = useChat(s => s.turn.usage)
  const cost = useChat(s => s.cost)
  const collapsed = useStatusPanel(s => s.collapsed)
  const toggleMetrics = useStatusPanel(s => s.toggle)
  const percent = u?.context_max ? u.context_percent ?? Math.round(((u.context_used ?? 0) / u.context_max) * 100) : null
  const barTone = percent === null ? 'bg-n2' : percent >= 85 ? 'bg-rk' : percent >= 60 ? 'bg-ac' : 'bg-ps'
  return (
    <Menu
      title="Context window usage"
      tip={percent === null ? 'Context window usage is measured once a turn runs' : `Context window ${percent}% used (${compactNum(u?.context_used)} / ${compactNum(u?.context_max)}). Click for summary.`}
      up
      align="right"
      width={256}
      className="h-full"
      trigger="sb-item"
      icon={
        <span className="inline-block h-1.5 w-8 shrink-0 overflow-hidden bg-n2" aria-hidden="true">
          {percent !== null ? <span className={`block h-full ${barTone}`} style={{ width: `${Math.min(100, Math.max(4, percent))}%` }} /> : null}
        </span>
      }
      label={<span className="num text-tx2">{percent === null ? '—' : `${percent}%`}</span>}
    >
      {close => (
        <div className="p-2 text-xs">
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-medium text-tx">Context window</span>
            <span className="num text-tx2">{u?.context_max ? `${compactNum(u.context_used)} / ${compactNum(u.context_max)}` : 'n/a'}</span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden bg-n2">
            {percent !== null ? <div className={`h-full ${barTone}`} style={{ width: `${Math.min(100, Math.max(2, percent))}%` }} /> : null}
          </div>
          <div className="num mt-2 grid grid-cols-2 gap-1 text-tx3">
            <span>Calls: <span className="text-tx2">{u?.calls ?? 'n/a'}</span></span>
            <span>Cost: <span className="text-tx2">{cost === null ? 'n/a' : `$${cost.toFixed(2)}`}</span></span>
            <span>Cache: <span className="text-tx2">{u?.cache_hit_pct !== undefined ? `${Math.round(u.cache_hit_pct)}%` : 'n/a'}</span></span>
            <span>Speed: <span className="text-tx2">{u?.avg_tps ? `${Math.round(u.avg_tps)} t/s` : 'n/a'}</span></span>
          </div>
          <div className="divider my-2" />
          <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); toggleMetrics() }}>
            <Layers {...MENU_ICON} className="shrink-0 text-tx3" />
            <span className="flex-1">{collapsed ? 'Expand Session metrics' : 'Collapse Session metrics'}</span>
          </button>
        </div>
      )}
    </Menu>
  )
}

// Native Desktop's words for Hermes's codes (its i18n/en_prompt_cache.ts); a code this window does not know is shown as it is.
const MISS_CAUSE: Record<string, string> = {
  compaction: 'compaction', route_change: 'model or route switch', new_session: 'new chat', tools_changed: 'tool list changed', system_changed: 'system prompt changed',
  history_changed: 'earlier messages changed', effort_changed: 'reasoning effort changed', thinking_changed: 'thinking mode changed', expired: 'cache had expired',
  upstream_changed: 'another upstream served it', scope_changed: 'cache scope changed', unexplained: "no change found on Hermes' side"
}
const MISS_CONFIDENCE: Record<string, string> = { expected: 'expected', likely: 'likely', possible: 'possible', unknown: 'cause unknown' }

/** Why the last reply missed the prompt cache, as Hermes accounts for it (`cache_miss` on the usage tick). */
function CacheMiss({ miss, state }: { miss: PromptCacheMiss; state: string }) {
  const { last, children } = miss
  const unreported = miss.observed === 'unreported'
  return (
    <div className="space-y-1 p-2 text-xs text-tx3" data-cache-miss>
      <p>{state}</p>
      <div className="divider" />
      <p className="font-medium text-tx">Last cache miss</p>
      {unreported ? <p>{last || miss.expected + miss.surprises > 0 ? "The latest reply didn't report cache reads." : "This provider doesn't report cache reads, so a miss can't be seen."}</p> : null}
      {last ? (
        <>
          <p className="text-tx2">{MISS_CAUSE[last.cause] ?? last.cause} · {MISS_CONFIDENCE[last.confidence] ?? last.confidence} · {formatClockUntil(last.at)}</p>
          <p className="num">Read {last.read_tokens.toLocaleString()} · wrote {last.write_tokens?.toLocaleString() ?? 'not reported'} tokens</p>
        </>
      ) : unreported ? null : <p>No cache miss in this chat yet.</p>}
      <p>Expected rebuilds: {miss.expected} · unexpected misses: {miss.surprises}</p>
      {miss.recached_tokens > 0 ? <p>About {miss.recached_tokens.toLocaleString()} tokens not read from cache (Hermes estimate)</p> : null}
      {children ? <p>Sub-agents: {children.expected} expected · {children.surprises} unexpected</p> : null}
      <p>{miss.scope === 'child' ? 'Scope: this sub-agent.' : 'Scope: this chat.'} Keep-alives are not counted.</p>
    </div>
  )
}

function PromptCacheItem() {
  const warmUntil = useChat(s => s.turn.usage?.cache_warm_until)
  const hitPct = useChat(s => s.turn.usage?.cache_hit_pct)
  const miss = useChat(s => s.turn.usage?.cache_miss)
  const [clock, setClock] = useState(() => ({ now: Date.now(), warmUntil }))
  if (!Object.is(clock.warmUntil, warmUntil)) setClock({ now: Date.now(), warmUntil })
  const state = promptCacheStatus(warmUntil, clock.now)

  useEffect(() => {
    if (!state.live || typeof warmUntil !== 'number') return
    const wait = Math.max(50, promptCacheNextTickMs(warmUntil, Date.now()) - Date.now() + 50)
    const id = window.setTimeout(() => setClock({ now: Date.now(), warmUntil }), wait)
    return () => window.clearTimeout(id)
  }, [state.live, clock.now, warmUntil])

  // A route with no known cache window still has a pill once there is a miss account to open.
  if (state.live === undefined && !miss) return null
  const hitNote = typeof hitPct === 'number' ? ` (${Math.round(hitPct)}% hit rate)` : ''
  const tip = state.live === undefined ? `This route doesn't say how long its prompt cache lasts${hitNote}.`
    : state.live && typeof warmUntil === 'number'
      ? `Prompt cache is warm until ${formatClockUntil(warmUntil)}${hitNote}. The next message reuses cached prefix tokens.`
      : `Prompt cache expired${hitNote}. The next message will re-cache the prompt prefix.`
  const tone = state.live === undefined ? '' : state.live ? '!text-ps' : '!text-ng'
  const icon = state.live === undefined ? <Layers {...ICON} className="shrink-0" /> : state.live ? <Flame {...ICON} className="shrink-0" /> : <Snowflake {...ICON} className="shrink-0" />
  const label = <span className="num">{state.live === undefined ? 'Cache' : state.live ? `Cache live · ${state.timeLeft}` : 'Cache cold'}</span>
  if (!miss) return <span className={`sb-text ${tone}`} data-statusbar-item="prompt-cache" title={tip}>{icon}{label}</span>
  return (
    <span className="flex" data-statusbar-item="prompt-cache">
      <Menu title="Prompt cache" tip={`${tip} Click for the last cache miss.`} up align="right" width={300} className="h-full" trigger={`sb-item ${tone}`} icon={icon} label={label}>
        {() => <CacheMiss miss={miss} state={tip} />}
      </Menu>
    </span>
  )
}

function ResourceMeter({ label, value, percent, note }: { label: string; value: string; percent: number | null; note?: string }) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="min-w-0 truncate text-tx2">{label}{note ? <span className="ml-1.5 text-tx3">{note}</span> : null}</span>
        <span className="num shrink-0 whitespace-nowrap text-tx">{value}</span>
      </div>
      <div className="h-1.5 w-full overflow-hidden bg-n2">
        {percent !== null ? <div className={`h-full transition-[width] duration-300 ${loadBarTone(percent)}`} style={{ width: `${Math.min(100, Math.max(2, percent))}%` }} /> : null}
      </div>
    </div>
  )
}

function formatAgeShort(copiedAt: number, nowMs: number): string {
  const sec = Math.max(0, Math.floor((nowMs - copiedAt) / 1000))
  if (sec < 5) return 'just now'
  if (sec < 60) return `${sec}s ago`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m ago`
  const hrs = Math.floor(min / 60)
  return `${hrs}h ago`
}

function formatClipBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function ClipboardItem() {
  const [entries, setEntries] = useState<ClipboardHistoryEntry[]>([])
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const two = useTwoClick()

  const refresh = () => {
    setNowMs(Date.now())
    const api = window.shell?.clipboardHistory
    if (!api) return
    void api.list().then(next => { if (Array.isArray(next)) setEntries(next) }).catch(() => {})
  }

  useEffect(() => {
    const api = window.shell?.clipboardHistory
    if (!api) return
    let live = true
    void api.list().then(next => { if (live && Array.isArray(next)) setEntries(next) }).catch(() => {})
    const off = api.onChange?.(next => { if (live && Array.isArray(next)) { setEntries(next); setNowMs(Date.now()) } })
    return () => {
      live = false
      off?.()
      if (flashTimer.current) clearTimeout(flashTimer.current)
    }
  }, [])

  const recopy = (id: string) => {
    const api = window.shell?.clipboardHistory
    if (!api) return
    void api.recopy(id).then(ok => {
      if (!ok) return
      setCopiedId(id)
      if (flashTimer.current) clearTimeout(flashTimer.current)
      flashTimer.current = setTimeout(() => setCopiedId(cur => (cur === id ? null : cur)), 1400)
      toast('Copied back to clipboard')
    }).catch(() => {})
  }

  const paste = (id: string, close: () => void) => {
    close()
    void pasteClipboardEntry(id).then(res => {
      toast(res.label)
    }).catch(() => {})
  }

  return (
    <span className="h-full" data-statusbar-item="clipboard" onMouseDown={refresh}>
      <Menu
        title="Clipboard history"
        tip={entries.length
          ? `Open clipboard history (${entries.length} recent ${entries.length === 1 ? 'item' : 'items'}). Re-copy or paste previous text and images.`
          : `Open clipboard history (last ${MAX_CLIPBOARD_HISTORY} copied text snippets and images)`}
        up
        align="right"
        width={408}
        className="h-full"
        trigger="sb-item"
        icon={<ClipboardList {...ICON} className="shrink-0" />}
        label={
          <span className="flex items-center gap-1">
            <span className="text-tx2">Clipboard</span>
            {entries.length > 0 ? <span className="num text-tx3">{entries.length}</span> : null}
          </span>
        }
      >
        {close => (
          <div className="p-2.5 pb-3" data-clipboard-panel>
            <div className="mb-2.5 flex items-center justify-between gap-2 px-0.5">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-tx">Clipboard history</span>
                <span className="num plate rounded border border-ln-soft px-1.5 py-0.5 text-xs text-tx2">{entries.length} / {MAX_CLIPBOARD_HISTORY}</span>
              </div>
              <button
                type="button"
                className={`btn btn-quiet !h-6 !px-2 text-xs ${two.armed === 'clear' ? '!text-rk' : ''}`}
                disabled={entries.length === 0}
                title={two.armed === 'clear'
                  ? 'Click again to clear all saved clipboard history items from memory'
                  : 'Clear all saved clipboard history items from memory. Takes a second click.'}
                onClick={() => { if (two.confirm('clear')) void window.shell?.clipboardHistory?.clear().catch(() => {}) }}
              >
                <Trash2 size={12} strokeWidth={1.5} />
                <span>{two.armed === 'clear' ? 'Clear all?' : 'Clear'}</span>
              </button>
            </div>

            {entries.length === 0 ? (
              <div className="plate rounded-md border border-ln-soft px-3 py-4 text-center text-xs text-tx2">
                <p>No recent clipboard items yet.</p>
                <p className="mt-1 text-tx3">The last {MAX_CLIPBOARD_HISTORY} text snippets or images copied on Windows appear here (kept in memory only).</p>
              </div>
            ) : (
              <div className="max-h-[420px] space-y-2 overflow-y-auto pr-0.5">
                {entries.map((entry, index) => {
                  const isTop = index === 0
                  const justCopied = copiedId === entry.id
                  const age = formatAgeShort(entry.copiedAt, nowMs)
                  const meta = entry.kind === 'image'
                    ? ['Image', entry.width && entry.height ? `${entry.width}×${entry.height}` : '', formatClipBytes(entry.bytes), age].filter(Boolean).join(' · ')
                    : [`${entry.charCount ?? entry.preview.length} chars`, entry.lineCount && entry.lineCount > 1 ? `${entry.lineCount} lines` : '', age].filter(Boolean).join(' · ')
                  return (
                    <div key={entry.id} data-clipboard-entry={entry.kind} className={`plate rounded-md border p-2.5 transition-colors ${isTop ? 'border-ln2' : 'border-ln-soft'}`}>
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          {entry.kind === 'image' && entry.thumbDataUrl ? (
                            <div className="mb-2 flex items-center justify-center overflow-hidden rounded border border-ln-soft bg-tx/[0.04] p-1.5">
                              <img src={entry.thumbDataUrl} alt="Clipboard image preview" className="max-h-24 max-w-full rounded-sm object-contain" />
                            </div>
                          ) : (
                            <p className="line-clamp-2 whitespace-pre-wrap break-words text-xs leading-[18px] text-tx" title={entry.preview}>
                              {entry.preview}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          className={`icon-btn -mr-1 -mt-1 ml-auto !h-6 shrink-0 ${two.armed === `rm:${entry.id}` ? '!w-auto px-1.5 !text-rk' : '!w-6 text-tx2 hover:text-tx'}`}
                          aria-label={two.armed === `rm:${entry.id}` ? 'Click again to remove clipboard item' : 'Remove clipboard item'}
                          title={two.armed === `rm:${entry.id}`
                            ? 'Click again to remove this item from clipboard history'
                            : 'Remove this item from clipboard history. Takes a second click.'}
                          onClick={() => { if (two.confirm(`rm:${entry.id}`)) void window.shell?.clipboardHistory?.remove(entry.id).catch(() => {}) }}
                        >
                          {two.armed === `rm:${entry.id}` ? <span className="text-xs">Remove?</span> : <X size={12} strokeWidth={1.6} />}
                        </button>
                      </div>

                      <div className="mt-2 flex items-center justify-between gap-2" data-clipboard-row-footer>
                        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                          {isTop ? <span className="num shrink-0 rounded-sm bg-ps/15 px-1.5 py-0.5 text-xs text-ps">Active</span> : null}
                          {entry.kind === 'image' ? <ImageIcon size={12} strokeWidth={1.5} className="shrink-0 text-tx2" aria-hidden="true" /> : null}
                          <span className="num min-w-0 truncate text-xs text-tx2" title={meta}>{meta}</span>
                        </div>
                        <div className="ml-auto flex shrink-0 items-center gap-1.5" data-clipboard-actions>
                          <button
                            type="button"
                            data-clipboard-recopy={entry.id}
                            className="btn btn-quiet !h-6 !px-2 text-xs"
                            title="Put this item back at the top of the Windows clipboard"
                            onClick={() => recopy(entry.id)}
                          >
                            {justCopied ? <Check size={12} strokeWidth={1.6} className="text-ps" /> : <Copy size={12} strokeWidth={1.5} />}
                            <span>{justCopied ? 'Copied' : 'Copy'}</span>
                          </button>
                          <button
                            type="button"
                            data-clipboard-paste={entry.id}
                            className="btn !h-6 bg-ac/15 !px-2.5 text-xs text-tx hover:bg-ac/25"
                            title={entry.kind === 'image' ? 'Paste or attach this image into your active field or chat' : 'Paste this text into your active field, page, terminal, or chat'}
                            onClick={() => paste(entry.id, close)}
                          >
                            <ClipboardPaste size={12} strokeWidth={1.5} />
                            <span>Paste</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </Menu>
    </span>
  )
}

function SystemResourcesItem() {
  const [sample, setSample] = useState<SystemResources | null>(null)
  const [focused, setFocused] = useState(() => !document.hidden && (document.hasFocus() || initialWindowFocus()))
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => subscribeWindowFocus(setFocused), [])

  const fetchSample = async (alive: () => boolean) => {
    try {
      const next = await window.ops.systemResources()
      if (alive()) setSample(next)
    } catch { /* ignore transient IPC error */ }
  }

  useEffect(() => {
    if (!focused) return
    let live = true
    let timer: number | null = null
    const tick = async () => {
      if (!live || document.hidden) return
      await fetchSample(() => live)
      if (live) timer = window.setTimeout(() => void tick(), POLL_RESOURCES_MS)
    }
    void tick()
    return () => {
      live = false
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [focused])

  const gpu = sample?.gpu ?? null
  const vramPct = gpu && gpu.vramTotalMb > 0 ? Math.round((gpu.vramUsedMb / gpu.vramTotalMb) * 100) : null
  const cpuText = sample?.cpuPercent !== null && sample?.cpuPercent !== undefined ? `${sample.cpuPercent}%` : '—'

  return (
    <Menu
      title="System resources"
      tip={sample
        ? `Inspect workstation CPU, RAM${gpu ? `, ${gpu.name} utilization, VRAM and temperature` : ''} (refreshes every 5 s while focused)`
        : 'Inspect workstation CPU, RAM and GPU resources'}
      up
      align="right"
      width={284}
      className="h-full"
      trigger="sb-item"
      icon={<Cpu {...ICON} className="shrink-0" />}
      label={
        sample ? (
          <span className="num flex items-center gap-1.5">
            <span className={loadTone(sample.cpuPercent)}>CPU {cpuText}</span>
            <span className="text-tx3/60">·</span>
            <span className={loadTone(sample.ramPercent)}>RAM {sample.ramPercent}%</span>
            {gpu ? (
              <>
                <span className="text-tx3/60">·</span>
                <span className={loadTone(gpu.utilPercent)}>GPU {gpu.utilPercent}%</span>
              </>
            ) : null}
          </span>
        ) : <span className="num">CPU · RAM</span>
      }
    >
      {() => (
        <div className="space-y-2.5 p-2.5" data-statusbar-resources-panel>
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-medium text-tx">System resources</div>
              {gpu ? <div className="truncate text-xs text-tx3">{gpu.name}</div> : null}
            </div>
            <button type="button" className="icon-btn -mr-1 !h-6 !w-6 shrink-0" aria-label="Refresh system resources" title="Sample CPU, RAM and GPU now"
              onClick={() => void fetchSample(() => mounted.current)}>
              <RefreshCw size={12} strokeWidth={1.5} />
            </button>
          </div>
          {sample ? (
            <>
              <ResourceMeter label="CPU" note={`${sample.cpuCores} threads`} value={cpuText} percent={sample.cpuPercent} />
              <ResourceMeter label="Memory" value={`${formatBytesGb(sample.ramUsedBytes)} / ${formatBytesGb(sample.ramTotalBytes, 0)} (${sample.ramPercent}%)`} percent={sample.ramPercent} />
              {gpu ? (
                <>
                  <ResourceMeter label="GPU load" note={gpu.tempC !== null ? `${gpu.tempC}°C` : undefined} value={`${gpu.utilPercent}%`} percent={gpu.utilPercent} />
                  <ResourceMeter label="VRAM" value={`${formatMbGb(gpu.vramUsedMb)} / ${formatMbGb(gpu.vramTotalMb, 0)} (${vramPct ?? 0}%)`} percent={vramPct} />
                </>
              ) : null}
            </>
          ) : (
            <p className="text-xs text-tx3">Reading workstation sensors…</p>
          )}
        </div>
      )}
    </Menu>
  )
}

function StreamDeckItem() {
  const [status, setStatus] = useState<{ connected: boolean; configured: boolean }>({ connected: false, configured: false })
  useEffect(() => {
    if (!window.streamdeck?.status) return
    let live = true
    void window.streamdeck.status().then(next => { if (live && next) setStatus(next) }).catch(() => {})
    const off = window.streamdeck.onStatus?.(next => { if (live && next) setStatus(next) })
    return () => { live = false; off?.() }
  }, [])
  return (
    <span
      className="sb-text"
      data-statusbar-item="streamdeck"
      title={status.connected
        ? 'Connected to the local Stream Deck bridge socket (127.0.0.1:47321)'
        : status.configured
          ? 'Waiting for the local Stream Deck bridge (127.0.0.1:47321)'
          : 'Stream Deck bridge is opt-in (set HERMES_WORKSTATION_STREAMDECK=1 or HERMES_STREAMDECK_URL to enable)'}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${status.connected ? 'bg-ps' : 'bg-n2'}`} />
      <span>{status.connected ? 'Deck live' : 'Deck off'}</span>
    </span>
  )
}

function PanelsItem() {
  const leftCollapsed = usePanelControl(s => s.leftCollapsed)
  const rightCollapsed = usePanelControl(s => s.rightCollapsed)
  const toggleLeft = usePanelControl(s => s.toggleLeft)
  const toggleRight = usePanelControl(s => s.toggleRight)
  return (
    <span className="inline-flex h-full items-center" data-statusbar-item="panels">
      <button type="button" className={`sb-item !px-1.5 ${!leftCollapsed ? 'text-tx2' : ''}`} aria-label={leftCollapsed ? 'Show sessions panel' : 'Hide sessions panel'}
        aria-pressed={!leftCollapsed} title={leftCollapsed ? 'Show the sessions panel (Ctrl+B)' : 'Hide the sessions panel (Ctrl+B)'} onClick={toggleLeft}>
        <PanelLeft size={13} strokeWidth={1.5} />
      </button>
      <button type="button" className={`sb-item !px-1.5 ${!rightCollapsed ? 'text-tx2' : ''}`} aria-label={rightCollapsed ? 'Show conversation panel' : 'Hide conversation panel'}
        aria-pressed={!rightCollapsed} title={rightCollapsed ? 'Show the conversation and metrics panel (Ctrl+Alt+B)' : 'Hide the conversation and metrics panel (Ctrl+Alt+B)'} onClick={toggleRight}>
        <PanelRight size={13} strokeWidth={1.5} />
      </button>
    </span>
  )
}

function AppearanceItem() {
  const appearance = useAppearance()
  return (
    <span className="inline-flex h-full items-center gap-1.5 pl-1" data-statusbar-item="appearance">
      <div className="segmented-rail" role="group" aria-label="Colour tone">
        <button type="button" aria-pressed={appearance.tone === 'warm'} title="Use the warm colour tone" onClick={() => setAppearance({ tone: 'warm' })}>Warm</button>
        <button type="button" aria-pressed={appearance.tone === 'cool'} title="Use the cool colour tone" onClick={() => setAppearance({ tone: 'cool' })}>Cool</button>
      </div>
      <button type="button" className="sb-item !px-1.5" aria-label={appearance.mode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        title={appearance.mode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        onClick={() => setAppearance({ mode: appearance.mode === 'dark' ? 'light' : 'dark' })}>
        {appearance.mode === 'dark' ? <Sun size={13} strokeWidth={1.5} /> : <Moon size={13} strokeWidth={1.5} />}
      </button>
    </span>
  )
}

function StatusBarMenu({ at, onClose }: { at: { x: number; y: number }; onClose(): void }) {
  const hidden = useStatusBarPrefs(s => s.hidden)
  const setItemVisible = useStatusBarPrefs(s => s.setItemVisible)
  const resetLayout = useStatusBarPrefs(s => s.resetLayout)
  const setVisible = useStatusBarPrefs(s => s.setVisible)
  const panel = useRef<HTMLDivElement>(null)
  const isDefault = isDefaultStatusBarLayout(hidden)

  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    panel.current?.focus()
    const close = () => onCloseRef.current()
    const onDown = (event: MouseEvent) => { if (!panel.current?.contains(event.target as Node)) close() }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); close() } }
    const offFocus = subscribeWindowFocus(focused => { if (!focused) close() })
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', close)
    return () => { offFocus(); window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey, true); window.removeEventListener('resize', close) }
  }, [])

  const width = 248
  const left = Math.max(8, Math.min(at.x, window.innerWidth - width - 8))
  const bottom = Math.max(30, window.innerHeight - at.y + 4)

  return createPortal(
    <>
      <div className="fixed inset-0 z-[104]" onMouseDown={event => { event.preventDefault(); onClose() }} onContextMenu={event => { event.preventDefault(); onClose() }} />
      <div
        ref={panel}
        tabIndex={-1}
        role="menu"
        aria-label="Customize status bar"
        data-statusbar-menu
        className="menu-panel no-drag fixed z-[105] flex max-h-[calc(100vh-44px)] flex-col overflow-hidden outline-none"
        style={{ left, bottom, width }}
        onKeyDown={event => menuKeys(event, onClose)}
      >
        <div className="label flex shrink-0 items-center gap-2 px-2 py-1">
          <PanelBottom {...MENU_ICON} className="shrink-0" />
          <span>Status bar</span>
        </div>
        <div className="divider my-1 shrink-0" />
        <div className="min-h-0 flex-1 overflow-y-auto">
          {STATUSBAR_CATALOG.map(item => {
            const Icon = ITEM_ICONS[item.id]
            const checked = Boolean(item.lockedVisible) || !hidden.includes(item.id)
            return (
              <button
                key={item.id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={checked}
                disabled={item.lockedVisible}
                className="menu-item !py-1"
                title={item.lockedVisible ? `${item.label} stays visible so you can always reach commands` : checked ? `Hide ${item.label} from the status bar` : `Show ${item.label} in the status bar`}
                onClick={() => setItemVisible(item.id, !checked)}
              >
                <Icon {...MENU_ICON} className="shrink-0 text-tx3" />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {checked ? <Check size={13} strokeWidth={1.5} className="shrink-0 text-tx2" /> : null}
              </button>
            )
          })}
        </div>
        <div className="divider my-1 shrink-0" />
        <div className="shrink-0">
          <AskRow text={askAbout('the Workstation status bar')} onClose={onClose} />
          <button type="button" role="menuitem" className="menu-item !py-1" disabled={isDefault}
            title={isDefault ? 'Status bar items are already set to their defaults' : 'Restore the default set of status bar items'}
            onClick={() => resetLayout()}>
            <RotateCcw {...MENU_ICON} className="shrink-0 text-tx3" />
            <span className="flex-1">Reset to defaults</span>
          </button>
          <button type="button" role="menuitem" className="menu-item !py-1"
            title="Hide the status bar. Press Ctrl+Shift+S or use Command Palette (Ctrl+K) to bring it back."
            onClick={() => { onClose(); setVisible(false) }}>
            <EyeOff {...MENU_ICON} className="shrink-0 text-tx3" />
            <span className="flex-1">Hide status bar</span>
            <span className="num text-xs text-tx3">Ctrl+Shift+S</span>
          </button>
        </div>
      </div>
    </>,
    document.body
  )
}

function VoiceControlItem() {
  const prefs = useVoiceControl(s => s.prefs)
  const warmState = useVoiceControl(s => s.warmState)
  const warmInfo = useVoiceControl(s => s.warmInfo)
  const phase = useVoiceControl(s => s.phase)
  const traces = useVoiceControl(s => s.traces)
  const setPrefs = useVoiceControl(s => s.setPrefs)
  const warmEngine = useVoiceControl(s => s.warmEngine)

  const off = prefs.mode === 'off'
  const observe = prefs.mode === 'observe'
  const globalArmed = !off && prefs.scope === 'global'
  const dot = off
    ? 'bg-n2'
    : phase === 'listening'
      ? 'bg-ac animate-pulse'
      : warmState === 'warming'
        ? 'bg-ng animate-pulse'
        : warmState === 'error'
          ? 'bg-rk'
          : observe
            ? 'bg-ng'
            : 'bg-ps'
  const text = off
    ? 'Voice off'
    : phase === 'listening'
      ? 'Listening'
      : warmState === 'warming'
        ? 'Warming GPU'
        : observe
          ? 'Voice observe'
          : globalArmed
            ? 'Global Alt'
            : 'Voice ready'

  return (
    <span className="inline-flex h-full items-center" data-statusbar-item="voice-control">
      <Menu
        title="Fast voice control"
        tip="Left Alt fast voice control: mode, global Windows arming, privacy pause, GPU warm-up, and recent timings"
        up
        align="left"
        width={300}
        className="h-full"
        trigger={`sb-item ${globalArmed ? '!text-ac' : ''}`}
        icon={<span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />}
        label={<span className={off ? 'text-tx3' : globalArmed ? 'text-ac' : 'text-tx2'}>{text}</span>}
      >
        {close => (
          <div className="space-y-1.5 p-1">
            <div className="flex items-center justify-between px-1.5 py-0.5">
              <span className="label">Fast Voice Control</span>
              <span className="num text-xs text-tx3">
                {warmState === 'ready' ? `${warmInfo?.provider || 'local'} warm` : warmState === 'warming' ? 'warming…' : warmState === 'error' ? 'check GPU' : 'standby'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1 px-1" role="group" aria-label="Voice control rollout mode">
              {(['off', 'observe', 'on'] as const).map(m => (
                <button
                  key={m}
                  type="button"
                  role="menuitemradio"
                  aria-checked={prefs.mode === m}
                  className={`btn !h-7 justify-center text-xs ${prefs.mode === m ? 'btn-primary' : 'btn-quiet'}`}
                  onClick={() => setPrefs({ mode: m })}
                >
                  {m === 'off' ? 'Off' : m === 'observe' ? 'Observe' : 'On'}
                </button>
              ))}
            </div>
            <div className="divider my-1" />
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={globalArmed}
              className="menu-item"
              onClick={() => setPrefs({ scope: globalArmed ? 'workstation' : 'global', ...(off ? { mode: 'on' } : {}) })}
            >
              <Globe {...MENU_ICON} className={`shrink-0 ${globalArmed ? 'text-ac' : 'text-tx3'}`} />
              <span className="flex-1">Global Windows Left Alt</span>
              {globalArmed ? <Check size={13} strokeWidth={1.6} className="shrink-0 text-ac" /> : null}
            </button>
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={prefs.privacyPaused}
              className="menu-item"
              onClick={() => setPrefs({ privacyPaused: !prefs.privacyPaused })}
            >
              <EyeOff {...MENU_ICON} className={`shrink-0 ${prefs.privacyPaused ? 'text-ng' : 'text-tx3'}`} />
              <span className="flex-1">Privacy pause (block page reads)</span>
              {prefs.privacyPaused ? <Check size={13} strokeWidth={1.6} className="shrink-0 text-ng" /> : null}
            </button>
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              disabled={warmState === 'warming'}
              onClick={() => { close(); void warmEngine(true); toast('Warming local GPU speech engine…') }}
            >
              <RefreshCw {...MENU_ICON} className={`shrink-0 text-tx3 ${warmState === 'warming' ? 'animate-spin' : ''}`} />
              <span className="flex-1">Pre-warm GPU speech now</span>
            </button>
            {warmState === 'ready' ? (
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                onClick={() => { close(); useVoiceControl.getState().releaseWarmLease(); toast('Released Workstation GPU speech lease') }}
              >
                <Snowflake {...MENU_ICON} className="shrink-0 text-tx3" />
                <span className="flex-1">Release GPU speech lease</span>
              </button>
            ) : null}
            {traces.length > 0 ? (
              <>
                <div className="divider my-1" />
                <div className="px-2 py-0.5 text-xs text-tx3">Recent Left Alt routes</div>
                <div className="space-y-1 px-1.5">
                  {traces.slice(0, 3).map(tr => (
                    <div key={tr.id} className="flex items-center justify-between gap-2 text-xs">
                      <span className="min-w-0 flex-1 truncate text-tx2" title={tr.transcript}>{tr.summary}</span>
                      <span className="num shrink-0 text-tx3">{tr.totalMs ?? 0} ms</span>
                    </div>
                  ))}
                </div>
              </>
            ) : null}
            <div className="divider my-1" />
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => { close(); openSettings('voice', 'conversation') }}
            >
              <Settings {...MENU_ICON} className="shrink-0 text-tx3" />
              <span className="flex-1">Voice control settings…</span>
            </button>
          </div>
        )}
      </Menu>
    </span>
  )
}

function LiveVoiceRailChip() {
  const active = useVoicePrefs(s => s.prefs.conversation)
  const muted = useVoicePrefs(s => s.muted)
  if (!active) return null
  return (
    <span className="inline-flex h-full items-center" data-statusbar-item="voice-live">
      <button type="button" className={`sb-item ${muted ? '!text-rk' : '!text-ac'}`}
        title={muted ? 'Voice chat is muted. Click to unmute microphone' : 'Voice chat microphone is live. Click to mute'}
        onClick={() => useVoicePrefs.getState().setMuted(!muted)}>
        {muted ? <MicOff {...ICON} className="shrink-0" /> : <AudioLines {...ICON} className="shrink-0" />}
        <span>{muted ? 'Voice muted' : 'Voice live'}</span>
      </button>
      <button type="button" className="sb-item !px-1.5 hover:!text-rk" aria-label="End voice chat" title="End hands-free voice chat (Esc)"
        onClick={() => useVoicePrefs.getState().set({ conversation: false })}>
        <Square size={9} strokeWidth={2} className="fill-current" />
      </button>
    </span>
  )
}

/** Full-width bottom status rail spanning beneath Sessions, Canvas and Conversation columns. */
export function StatusBar() {
  const visible = useStatusBarPrefs(s => s.visible)
  const hidden = useStatusBarPrefs(s => s.hidden)
  const cacheHit = useChat(s => s.turn.usage?.cache_hit_pct)
  const avgTps = useChat(s => s.turn.usage?.avg_tps)
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null)

  if (!visible) return null
  const shown = (id: StatusBarItemId) => !hidden.includes(id)

  return (
    <>
      <footer
        data-statusbar
        aria-label="Status bar"
        className="no-drag flex h-[26px] shrink-0 select-none items-stretch justify-between gap-2 border-t border-ln bg-sb px-1.5 text-xs text-tx3"
        onContextMenu={event => { event.preventDefault(); setMenuAt({ x: event.clientX, y: event.clientY }) }}
      >
        <div className="flex min-w-0 items-stretch gap-0.5 overflow-x-clip">
          <button type="button" className="sb-item !px-1.5" data-statusbar-item="palette" aria-label="Search everything"
            title="Open command palette to search sessions, notes, skills, commands and actions (Ctrl+K)"
            onClick={() => usePalette.getState().toggle()}>
            <Command size={13} strokeWidth={1.5} />
          </button>
          {shown('backend') ? <BackendItem /> : null}
          {shown('workspace') ? <WorkspaceItem /> : null}
          {shown('agents') ? <AgentsItem /> : null}
          {shown('voice-control') ? <VoiceControlItem /> : null}
          <LiveVoiceRailChip />
          {shown('canvas') ? <CanvasItem /> : null}
          {shown('kanban') ? <KanbanStatusItem /> : null}
          {shown('cron') ? <CronItem /> : null}
          {shown('terminal') ? (
            <button type="button" className="sb-item" data-statusbar-item="terminal" title="Open a new PowerShell terminal tab in the canvas" onClick={() => openTerminal()}>
              <Terminal {...ICON} className="shrink-0" /><span className="text-tx2">Terminal</span>
            </button>
          ) : null}
          {shown('globe') ? <GlobeItem /> : null}
        </div>

        <div className="flex min-w-0 shrink-0 items-stretch gap-0.5 overflow-x-clip">
          {shown('turn-timer') ? <TurnTimerItem /> : null}
          {shown('context') ? <ContextItem /> : null}
          {shown('cache-hit') ? (
            <span className="sb-text" data-statusbar-item="cache-hit" title="Share of prompt tokens served from the provider's cache in this session">
              <Layers {...ICON} className="shrink-0" />
              <span className="num text-tx2">{typeof cacheHit === 'number' && Number.isFinite(cacheHit) ? `${Math.round(cacheHit)}%` : '—'}</span>
            </span>
          ) : null}
          {shown('speed') ? (
            <span className="sb-text" data-statusbar-item="speed" title="Rolling output throughput in tokens per second">
              <Zap {...ICON} className="shrink-0" />
              <span className="num text-tx2">{typeof avgTps === 'number' && Number.isFinite(avgTps) && avgTps > 0 ? `${Math.round(avgTps)} t/s` : '—'}</span>
            </span>
          ) : null}
          {shown('prompt-cache') ? <PromptCacheItem /> : null}
          {shown('clipboard') ? <ClipboardItem /> : null}
          {shown('sys-resources') ? <SystemResourcesItem /> : null}
          {shown('streamdeck') ? <StreamDeckItem /> : null}
          {shown('panels') ? <PanelsItem /> : null}
          {shown('appearance') ? <AppearanceItem /> : null}
        </div>
      </footer>
      {menuAt ? <StatusBarMenu at={menuAt} onClose={() => setMenuAt(null)} /> : null}
    </>
  )
}