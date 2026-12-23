import { AlertTriangle, Bot, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import {
  STALE_HEARTBEAT_SECONDS, columnMeta, errorDetail, formatAgo, formatBytes, formatElapsed,
  type Diagnostic, type KanbanTask, type OrchestrationSettings, type RunInspect,
} from '../../shared/kanban'
import { GlassSelect } from '../ui/GlassSelect'
import { Modal } from '../ui/Modal'
import { TerminalSpinner } from '../ui/TerminalLoader'
import { useTwoClick } from '../ui/twoClick'
import { openWeb } from '../viewport/useTabs'
import { copyText, moveTasks, stopTasks } from './actions'
import type { MenuAt } from '../ui/ContextMenu'
import { CardMenu } from './KanbanMenus'
import { findTask, toast, useKanbanStore } from './useKanbanStore'

export type AgentsView = 'working' | 'problems' | 'settings'

/** One thing Hermes found wrong with a card, with the fixes it offers as buttons that do them. */
export function Problem({ problem, task, onNote }: { problem: Diagnostic; task: KanbanTask; onNote(): void }) {
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const serious = problem.severity === 'critical' || problem.severity === 'error'
  const fixes = (problem.actions ?? []).flatMap((a): { name: string; tip?: string; first?: boolean; run(e: { currentTarget: Element }): void }[] => {
    const payload = (k: string) => (typeof a.payload?.[k] === 'string' ? (a.payload[k] as string) : '')
    switch (a.kind) {
      case 'reclaim': return [{ name: 'Restart it', first: a.suggested, run: () => void stopTasks([task], true) }]
      case 'unblock': return [{ name: 'Unblock', first: a.suggested, run: () => void moveTasks([task], 'ready') }]
      case 'reassign': return [{ name: 'Give it to another agent', first: a.suggested, run: e => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4 }) } }]
      case 'comment': return [{ name: 'Add a note', first: a.suggested, run: onNote }]
      case 'cli_hint': return payload('command') ? [{ name: 'Copy the command', tip: `${a.label}: ${payload('command')}`, first: a.suggested, run: () => copyText(payload('command'), 'the command') }] : []
      case 'open_docs': return payload('url') ? [{ name: 'Read more', first: a.suggested, run: () => { openWeb(payload('url')) } }] : []
      default: return []
    }
  })
  return (
    <div className={`rounded-md px-3 py-2.5 ${serious ? 'float-card-rk' : 'float-card-ng'}`} data-problem={problem.kind}>
      <p className="flex items-center gap-2 text-sm font-medium text-tx"><AlertTriangle size={13} strokeWidth={1.7} className={`shrink-0 ${serious ? 'text-rk' : 'text-ng'}`} />{problem.title}</p>
      {problem.detail ? <p className="mt-1 text-xs text-tx2">{problem.detail}</p> : null}
      {fixes.length ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {fixes.map((f, i) => <button key={`${f.name}-${i}`} type="button" className={`btn !h-6 !px-2 text-xs ${f.first ? 'btn-secondary' : 'btn-quiet'}`} title={f.tip} onClick={f.run}>{f.name}</button>)}
        </div>
      ) : null}
      {menu ? <CardMenu tasks={[task]} at={menu} page="assign" onClose={() => setMenu(null)} /> : null}
    </div>
  )
}

function Setting({ title, help, children }: { title: string; help: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_260px] items-center gap-6 border-b border-ln-soft py-3 last:border-0">
      <div><p className="text-sm text-tx">{title}</p><p className="mt-0.5 text-xs text-tx3">{help}</p></div>
      <div className="flex justify-end">{children}</div>
    </div>
  )
}

function Settings() {
  const profiles = useKanbanStore(s => s.profiles)
  const settings = useKanbanStore(s => s.orchestration)
  const { refreshMeta } = useKanbanStore.getState()
  const [tools, setTools] = useState<boolean | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    window.capabilities.toolsets().then(list => {
      const row = (Array.isArray(list) ? list : []).find((t: { name?: string }) => t?.name === 'kanban')
      if (alive && row) setTools(Boolean(row.enabled))
    }).catch(() => {})
    return () => { alive = false }
  }, [])

  const save = async (name: string, fn: () => Promise<unknown>, done = 'Saved') => {
    setBusy(name)
    try { await fn(); await refreshMeta(); toast(done) } catch (err) { toast(`Not saved: ${errorDetail(err)}`) } finally { setBusy(null) }
  }
  const set = (patch: Partial<OrchestrationSettings>) => save('settings', () => window.kanban!.setOrchestration(patch))
  if (!settings) return <p className="py-6 text-sm text-tx3">The settings have not loaded yet.</p>
  const box = (on: boolean, label: string, change: (next: boolean) => void) => <input type="checkbox" className="h-4 w-4" checked={on} disabled={busy !== null} aria-label={label} onChange={e => change(e.target.checked)} />
  const names = profiles.map(p => ({ value: p.name, label: p.name }))

  return (
    <>
      <Setting title="Plan ideas automatically" help="Hermes picks up cards in Triage, writes the plan and splits them if needed.">{box(settings.auto_decompose, 'Plan ideas automatically', v => void set({ auto_decompose: v }))}</Setting>
      <Setting title="Start planned cards right away" help="Off: they start at the next check, up to a minute later.">{box(settings.auto_promote_children, 'Start planned cards right away', v => void set({ auto_promote_children: v }))}</Setting>
      <Setting title="Agent for cards without one" help="Without a choice here, such cards stay in Ready and nobody starts them.">
        <GlassSelect label="Agent for cards without one" className="w-full" value={settings.default_assignee} options={[{ value: '', label: 'None, they wait' }, ...names]} onChange={v => void set({ default_assignee: v })} />
      </Setting>
      <Setting title="Agent that owns a split idea" help="It checks the parts when they are all done.">
        <GlassSelect label="Agent that owns a split idea" className="w-full" value={settings.orchestrator_profile} options={[{ value: '', label: `Active agent (${settings.active_profile ?? 'default'})` }, ...names]} onChange={v => void set({ orchestrator_profile: v })} />
      </Setting>
      {tools === null ? null : (
        <Setting title="Kanban tools in conversations" help="Off saves context. Hermes can still work with boards through its command line.">
          {box(tools, 'Kanban tools in conversations', v => void save('tools', async () => { await window.capabilities.toolsetToggle('kanban', v); setTools(v) }, v ? 'On from the next conversation' : 'Off from the next conversation'))}
        </Setting>
      )}
      <div className="pt-4">
        <h3 className="text-sm font-medium text-tx">What each agent is good at</h3>
        <p className="mt-0.5 text-xs text-tx3">Hermes reads this when it decides who gets a card.</p>
        <div className="mt-2 space-y-2">
          {profiles.map(p => {
            const text = drafts[p.name] ?? p.description ?? ''
            const changed = text.trim() !== (p.description ?? '').trim()
            return (
              <div key={p.name} className="flex items-center gap-2">
                <span className="flex w-36 shrink-0 items-center gap-1.5 text-xs text-tx"><Bot size={12} strokeWidth={1.6} className="shrink-0 text-tx3" /><span className="truncate" title={p.model ?? undefined}>{p.name}</span></span>
                <input className="input !h-8 truncate !py-0 text-sm" value={text} title={text || undefined} placeholder="Not described yet" aria-label={`What ${p.name} is good at`} onChange={e => setDrafts({ ...drafts, [p.name]: e.target.value })} />
                {changed
                  ? <button type="button" className="btn btn-primary shrink-0" disabled={busy !== null} onClick={() => void save(p.name, () => window.kanban!.describeProfile(p.name, text.trim()))}>Save</button>
                  : <button type="button" className="btn btn-secondary shrink-0" disabled={busy !== null} title="Hermes writes it from the agent's instructions and skills" onClick={() => void save(p.name, async () => {
                    const res = await window.kanban!.autoDescribeProfile(p.name, true)
                    if (!res.ok) throw new Error(res.reason || 'Hermes could not describe this agent')
                    setDrafts(({ [p.name]: _old, ...rest }) => rest)
                  }, 'Description written')}>{busy === p.name ? <TerminalSpinner size={12} /> : <Sparkles size={12} strokeWidth={1.6} />} Write</button>}
              </div>
            )
          })}
        </div>
      </div>
    </>
  )
}

/** Who is working, what is wrong, and how work is handed out. */
export function AgentsModal({ view, onView, onClose }: { view: AgentsView; onView(view: AgentsView): void; onClose(): void }) {
  const board = useKanbanStore(s => s.boardSlug)
  const workers = useKanbanStore(s => s.workers)
  const diagnostics = useKanbanStore(s => s.diagnostics)
  const { refreshTelemetry, refreshMeta, openTask } = useKanbanStore.getState()
  const [process, setProcess] = useState<Record<number, RunInspect>>({})
  const twoClick = useTwoClick()
  useEffect(() => { void refreshTelemetry(); void refreshMeta() }, [refreshTelemetry, refreshMeta])
  const now = Date.now() / 1000
  const rows = (diagnostics?.diagnostics ?? []).filter(r => r.diagnostics.length)
  const show = (id: string) => { onClose(); openTask(id) }

  return (
    <Modal title="Agents" subtitle="Who is working on this board, what needs fixing, and how work is handed out" icon={<Bot size={15} strokeWidth={1.6} />} onClose={onClose} widthClass="w-[min(820px,94vw)]">
      <div className="segmented" role="tablist" aria-label="Agents">
        {([['working', `At work ${workers.length || ''}`], ['problems', `Problems ${diagnostics?.count || ''}`], ['settings', 'Automation']] as [AgentsView, string][]).map(([id, name]) => (
          <button key={id} type="button" role="tab" aria-selected={view === id} onClick={() => onView(id)}>{name.trim()}</button>
        ))}
      </div>
      <div className="mt-3 max-h-[62vh] min-h-[180px] space-y-2 overflow-y-auto">
        {view === 'working' ? (workers.length ? workers.map(w => {
          const task = findTask(w.task_id)
          const quiet = w.last_heartbeat_at && now - w.last_heartbeat_at > STALE_HEARTBEAT_SECONDS
          const info = process[w.run_id]
          return (
            <div key={w.run_id} className="float-card flex items-center gap-3 rounded-md px-3 py-2.5">
              <span className={`h-2 w-2 shrink-0 rounded-full ${quiet ? 'bg-ng' : 'session-dot-pulse bg-ps'}`} />
              <div className="min-w-0 flex-1">
                <button type="button" className="block max-w-full truncate text-left text-sm font-medium text-tx hover:underline" onClick={() => show(w.task_id)}>{w.task_title || w.task_id}</button>
                <p className="text-xs text-tx3">{w.profile}, working for {formatElapsed(now - w.started_at)}{w.last_heartbeat_at ? <span className={quiet ? 'text-ng' : ''}>, last signal {formatAgo(w.last_heartbeat_at, now)}</span> : null}</p>
                {info ? <p className={`text-xs ${info.alive ? 'text-tx2' : 'text-ng'}`}>{info.alive ? `Alive, using ${Math.round(info.cpu_percent ?? 0)}% of a processor core and ${formatBytes(info.memory_rss_bytes ?? 0)} of memory` : `Its process is gone${info.reason ? ` (${info.reason})` : ''}`}</p> : null}
              </div>
              <button type="button" className="btn btn-quiet" title="Is its process alive, and how busy is it?" onClick={() => void window.kanban!.inspectRun(w.run_id, board).then(r => setProcess(p => ({ ...p, [w.run_id]: r })), err => toast(errorDetail(err)))}>Check</button>
              <button type="button" className={`btn ${twoClick.armed === `stop:${w.run_id}` ? 'btn-danger' : 'btn-secondary'}`} disabled={!task} title="Ends this attempt and puts the card on hold" onClick={() => { if (task && twoClick.confirm(`stop:${w.run_id}`)) void stopTasks([task]) }}>{twoClick.armed === `stop:${w.run_id}` ? 'Click again to stop' : 'Stop'}</button>
            </div>
          )
        }) : <p className="py-6 text-center text-sm text-tx3">No agent is working on this board.</p>) : null}

        {view === 'problems' ? (rows.length ? rows.map(row => {
          const task = findTask(row.task_id)
          return (
            <section key={row.task_id} className="space-y-1.5 pb-2">
              <button type="button" className="flex max-w-full items-center gap-2 text-left text-sm font-medium text-tx hover:underline" onClick={() => show(row.task_id)}>
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: columnMeta(row.task_status).tone }} /><span className="truncate">{row.task_title || row.task_id}</span>
              </button>
              {row.diagnostics.map((d, i) => (task
                ? <Problem key={`${d.kind}-${i}`} problem={d} task={task} onNote={() => show(row.task_id)} />
                : <p key={`${d.kind}-${i}`} className="text-xs text-tx2">{d.title}. {d.detail}</p>))}
            </section>
          )
        }) : <p className="py-6 text-center text-sm text-tx3">Nothing is wrong on this board.</p>) : null}

        {view === 'settings' ? <Settings /> : null}
      </div>
    </Modal>
  )
}
