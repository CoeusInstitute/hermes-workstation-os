import { ArrowRight, Check, CornerDownLeft, Sparkles, X } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SessionCostBreakdown, SessionCostModelRow } from '../../shared/types'
import { shortModel } from '../chat/ModelMenus'
import { type Proc, shortCommand } from '../chat/processes'
import type { ActiveRoute, SubRow, TurnState } from '../chat/reduceTurn'
import { useSpeech } from '../chat/speech'
import { useChat } from '../chat/useChat'
import { useVoicePrefs } from '../chat/voicePrefs'
import { useSettings } from '../settings/useSettings'
import { previewPlace } from '../ui/HoverPreview'
import { subscribeWindowFocus } from '../ui/windowFocus'
import { ContextBreakdown } from './ContextBreakdown'
import { useStatusPanel } from './statusPanel'
import { Orb } from './Orb'
import { ORB_WORD, orbFor, toolOrb } from './orbMap'
import { useSubView } from './SubAgentWindow'
import { subSummary, useSubs } from './subs'
import { VoiceVisualizer } from './VoiceVisualizer'

const compact = (n?: number) => (n === undefined ? '' : n >= 999_500 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))
const fmtMoney = (n: number) => n > 0 && n < 0.0001 ? '<$0.0001' : `$${n.toFixed(n > 0 && n < 0.01 ? 4 : 2)}`
const clock = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` }

const TASK_LABELS: Record<string, string> = {
  background_review: 'review',
  title_generation: 'title',
  memory_query_rewrite: 'memory',
  cache_warm: 'cache warm',
  voice_chat: 'voice',
  tts_audio_tags: 'voice tags',
  compression: 'compression',
  vision: 'vision',
  web_extract: 'web',
  session_search: 'search'
}
export const formatCostTask = (task: string): string => TASK_LABELS[task] ?? task.replace(/_/g, ' ')

const ROLE_META: Record<SessionCostModelRow['role'], { label: string; cls: string }> = {
  main: { label: 'Main', cls: 'bg-ps/15 text-ps' },
  subagent: { label: 'Sub', cls: 'bg-ac/15 text-ac' },
  aux: { label: 'Aux', cls: 'bg-tx/[0.08] text-tx2' }
}

const COST_POPOVER_W = 384
const COST_LEAVE_MS = 160

/** Formats a model's share of total session cost without rounding non-zero spend down to 0% or inflating partial spend to 100%. */
function formatCostShare(cost: number, total: number, rowCount: number): { label: string; pct: number } {
  if (total <= 0 || cost <= 0) return { label: '0%', pct: 0 }
  const raw = (cost / total) * 100
  if (raw < 0.5) return { label: '<1%', pct: 3 }
  const rounded = Math.round(raw)
  if (rounded >= 100 && rowCount > 1 && cost < total - 1e-6) return { label: '99%', pct: 99 }
  return { label: `${Math.min(100, rounded)}%`, pct: Math.max(3, Math.min(100, rounded)) }
}

/** Rich glass hover popup on Session metrics Cost: total, Main / Aux / Sub-agents summary, and listed per-model spend. */
function CostHoverAnchor({
  breakdown,
  className,
  children
}: {
  breakdown: SessionCostBreakdown | null
  className?: string
  children: ReactNode
}) {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearLeave = () => {
    if (leaveTimer.current) { clearTimeout(leaveTimer.current); leaveTimer.current = null }
  }
  const openAt = (el: HTMLElement) => {
    clearLeave()
    if (!breakdown) return
    const box = el.getBoundingClientRect()
    const rows = breakdown.models?.length ?? 0
    const estHeight = Math.min(440, 172 + Math.min(rows, 5) * 66)
    setAt(previewPlace(box, { width: COST_POPOVER_W, height: estHeight }, { width: window.innerWidth, height: window.innerHeight }))
  }
  const scheduleClose = () => {
    clearLeave()
    leaveTimer.current = setTimeout(() => setAt(null), COST_LEAVE_MS)
  }

  useEffect(() => {
    if (!at) return
    const close = () => setAt(null)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    const offFocus = subscribeWindowFocus(focused => { if (!focused) close() })
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', close)
    return () => { offFocus(); window.removeEventListener('keydown', onKey); window.removeEventListener('resize', close) }
  }, [at])

  useEffect(() => () => clearLeave(), [])
  useEffect(() => { if (!breakdown) setAt(null) }, [breakdown])

  const models = breakdown?.models ?? []
  const denom = breakdown && breakdown.total > 0 ? breakdown.total : 0

  return (
    <span
      className={className}
      tabIndex={breakdown ? 0 : undefined}
      data-cost-anchor
      data-no-tooltip={breakdown ? 'true' : undefined}
      title={breakdown ? undefined : "Cost of this session so far, as recorded in Hermes's ledger"}
      onMouseEnter={e => openAt(e.currentTarget)}
      onMouseLeave={scheduleClose}
      onFocus={e => openAt(e.currentTarget)}
      onBlur={scheduleClose}
    >
      {children}
      {at && breakdown ? createPortal(
        <div
          role="tooltip"
          data-hover-preview
          data-cost-popover
          className="glass-menu fixed z-[120] rounded-lg p-3 text-xs text-tx"
          style={{ left: at.left, top: at.top, width: COST_POPOVER_W }}
          onMouseEnter={clearLeave}
          onMouseLeave={scheduleClose}
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="label">Session cost</span>
            <span className="num text-sm font-semibold text-tx">{fmtMoney(breakdown.total)}</span>
          </div>

          <div className="mt-2 grid grid-cols-3 gap-1.5">
            {[
              { label: 'Main', value: breakdown.main, tone: breakdown.main > 0 ? 'text-tx' : 'text-tx3' },
              { label: 'Aux', value: breakdown.aux, tone: breakdown.aux > 0 ? 'text-tx' : 'text-tx3' },
              { label: 'Sub-agents', value: breakdown.subagents, tone: breakdown.subagents > 0 ? 'text-tx' : 'text-tx3' }
            ].map(cat => (
              <div key={cat.label} className="plate rounded border border-ln-soft px-2 py-1.5">
                <div className="text-tx2">{cat.label}</div>
                <div className={`num mt-0.5 font-medium ${cat.tone}`}>{fmtMoney(cat.value)}</div>
              </div>
            ))}
          </div>

          {models.length > 0 ? (
            <>
              <div className="divider my-2.5" />
              <div className="mb-1.5 flex items-center justify-between">
                <span className="label">Models used</span>
                <span className="num text-tx2">{models.length} {models.length === 1 ? 'model' : 'models'}</span>
              </div>
              <div className="max-h-60 space-y-1.5 overflow-y-auto pr-0.5">
                {models.map(row => {
                  const role = ROLE_META[row.role]
                  const share = formatCostShare(row.cost, denom, models.length)
                  const vendor = row.model.includes('/') ? row.model.split('/')[0] : (row.provider || '')
                  const taskText = row.tasks?.length ? row.tasks.map(formatCostTask).join(', ') : ''
                  const meta = [
                    vendor,
                    row.calls > 0 ? `${row.calls} ${row.calls === 1 ? 'call' : 'calls'}` : '',
                    taskText
                  ].filter(Boolean).join(' · ')
                  return (
                    <div key={`${row.role}:${row.model}`} data-cost-model-row className="plate rounded border border-ln-soft px-2.5 py-2">
                      <div className="flex items-center gap-1.5">
                        <span className={`num shrink-0 rounded-sm px-1.5 py-0.5 text-xs ${role.cls}`}>{role.label}</span>
                        <span className="num min-w-0 flex-1 truncate font-medium text-tx">{shortModel(row.model) || row.model}</span>
                        <span className="num shrink-0 font-medium text-tx">{fmtMoney(row.cost)}</span>
                      </div>
                      <div className="mt-1 flex items-start justify-between gap-2">
                        <span className="min-w-0 flex-1 break-words leading-[16px] text-tx2">{meta || row.model}</span>
                        {denom > 0 ? <span className="num shrink-0 text-tx2">{share.label}</span> : null}
                      </div>
                      {denom > 0 ? (
                        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-tx/[0.12]">
                          {row.cost > 0 ? (
                            <div className={`h-full rounded-full ${row.role === 'main' ? 'bg-ps' : row.role === 'subagent' ? 'bg-ac' : 'bg-tx2'}`} style={{ width: `${share.pct}%` }} />
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </>
          ) : null}

          <p className="mt-2.5 leading-[16px] text-tx2">Billed charges where reported, estimates otherwise. Child totals include their aux calls.</p>
        </div>,
        document.body
      ) : null}
    </span>
  )
}

/** Seconds since the turn started, ticking once a second while it runs. */
function useElapsed(startedAt: number | null): string {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (startedAt === null) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [startedAt])
  return startedAt === null ? '' : clock(now - startedAt)
}

function Stat({ label, value, unit, title }: { label: string; value: string; unit?: string; title?: string }) {
  const missing = value === 'n/a'
  return (
    <div className="min-w-0" title={title}>
      <dt className="label">{label}</dt>
      <dd className={`num mt-0.5 truncate !leading-5 ${missing ? 'text-sm font-normal text-tx3' : 'text-md font-medium text-tx'}`}>
        {value}
        {unit && !missing ? <span className="ml-1 text-xs font-normal text-tx3">{unit}</span> : null}
      </dd>
    </div>
  )
}

const LIVE = new Set(['queued', 'running'])
// The open block's orb. The component keeps its dots inside the middle 83% of its canvas, so the canvas overhangs
// its box by that empty rim: the dots fill the box, and the rim costs the block no height.
const BOX = 112
const ORB = 136
const SUB_BOX = 28
const SUB_ORB = 34 // 28 / 0.83: keeps sub-agent dots full-sized inside their 28 px slot
const FINISHED_KEEP_MS = 4000
const RETURN_KEEP_MS = 4500
/** Brief hold after speech ends before crossfading back to the 4 metrics so consecutive spoken chunks do not flicker. */
export const VOICE_FADE_HOLD_MS = 450

/** Resolves the configured model id for an auxiliary route when the gateway event only names the task (vision, compression). */
function resolveAuxModel(route: ActiveRoute, fields: Array<{ key: string; value: unknown }>): string {
  if (route.model) return route.model
  if (route.task && route.kind === 'aux') {
    const val = fields.find(f => f.key === `auxiliary.${route.task}.model`)?.value
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return ''
}

/** Visual indicator in the gap between the status/detail lines and the horizontal context bar: shows whether this turn is
 *  on the main agent model or actively routed to an auxiliary / fallback / MoA model, and flags the return to main. */
function ModelRouteRail({ route, mainModel, busy, hasSession, reviewing }: { route: ActiveRoute; mainModel: string | null; busy: boolean; hasSession: boolean; reviewing: boolean }) {
  const fields = useSettings(s => s.fields)
  const [, setTick] = useState(0)
  const returning = route.kind === 'main' && Boolean(route.returnedFrom) && Date.now() - route.at < RETURN_KEEP_MS
  useEffect(() => {
    if (!returning) return
    const wait = Math.max(50, RETURN_KEEP_MS - (Date.now() - route.at) + 50)
    const timer = setTimeout(() => setTick(n => n + 1), wait)
    return () => clearTimeout(timer)
  }, [returning, route.at])

  const fallbackDefault = fields.find(f => f.key === 'model')?.value
  const effectiveMain = mainModel || (!hasSession && typeof fallbackDefault === 'string' ? fallbackDefault : '')
  const mainShort = shortModel(effectiveMain) || 'n/a'

  if (!busy && route.kind === 'main' && reviewing) {
    const reviewModel = resolveAuxModel({ kind: 'aux', task: 'background_review', at: 0 }, fields)
    const reviewShort = reviewModel && reviewModel !== 'auto' ? shortModel(reviewModel) : ''
    return (
      <div data-route-rail="review" data-review-indicator="open" className="route-rail flex h-5 items-center gap-2 overflow-hidden" title={`Self-improvement review active${reviewModel && reviewModel !== 'auto' ? ` (${reviewModel})` : ''}`}>
        <span className="num shrink-0 text-xs uppercase tracking-[0.06em] text-tx3">Main</span>
        <span className="route-track route-flow-review" aria-hidden="true" />
        <ArrowRight size={12} strokeWidth={1.6} className="shrink-0 text-[color:var(--g-new)]" aria-hidden="true" />
        <span className="route-badge flex min-w-0 items-center gap-1.5 rounded-sm bg-sf px-1.5 py-0.5 text-[color:var(--g-new)]">
          <Sparkles size={11} strokeWidth={1.6} className="shrink-0 animate-pulse" aria-hidden="true" />
          <span className="num shrink-0 text-xs uppercase tracking-[0.06em]">Self-improvement</span>
          {reviewShort ? <span className="num min-w-0 truncate text-xs text-tx">{reviewShort}</span> : null}
        </span>
      </div>
    )
  }

  if (route.kind !== 'main') {
    const auxFull = resolveAuxModel(route, fields)
    const auxShort = shortModel(auxFull)
    const caution = route.kind === 'fallback'
    const tag = route.kind === 'fallback' ? 'Fallback' : route.kind === 'moa' ? (route.label ?? 'MoA') : `Aux · ${route.label ?? 'Task'}`
    const tip = `Routed from main model (${effectiveMain || 'default'}) to ${tag}${auxFull ? `: ${auxFull}` : ''}${route.reason ? `\n${route.reason}` : ''}`
    return (
      <div data-route-rail={route.kind} data-route-task={route.task ?? ''} data-route-reason={route.reason || undefined} className="route-rail flex h-5 items-center gap-2 overflow-hidden" title={tip}>
        <span className="num shrink-0 text-xs uppercase tracking-[0.06em] text-tx3">Main</span>
        <span className={`route-track ${caution ? 'route-flow-caution' : 'route-flow'}`} aria-hidden="true" />
        <ArrowRight size={12} strokeWidth={1.6} className={`shrink-0 ${caution ? 'text-ng' : 'text-ac'}`} aria-hidden="true" />
        <span className={`route-badge flex min-w-0 items-center gap-1.5 rounded-sm px-1.5 py-0.5 ${caution ? 'bg-ng/15 text-ng' : 'bg-ac/15 text-act'}`}>
          <span className={`h-1.5 w-1.5 shrink-0 animate-pulse rounded-full ${caution ? 'bg-ng' : 'bg-ac'}`} />
          <span className="num shrink-0 text-xs uppercase tracking-[0.06em]">{tag}</span>
          {auxShort ? <span className="num min-w-0 truncate text-xs text-tx">{auxShort}</span> : null}
        </span>
      </div>
    )
  }

  const tip = effectiveMain
    ? `Active route: main agent model (${effectiveMain})${returning ? `, returned from ${route.returnedFrom}` : ''}`
    : 'Main agent model route'
  return (
    <div data-route-rail="main" data-route-returned={returning ? route.returnedFrom : undefined} className="route-rail flex h-5 items-center gap-2 overflow-hidden" title={tip}>
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full transition-colors ${returning ? 'bg-ps' : busy ? 'bg-ps' : 'bg-tx3'}`} />
      <span className="num shrink-0 text-xs uppercase tracking-[0.06em] text-tx3">Main</span>
      <span className={`num min-w-0 truncate text-xs ${mainShort === 'n/a' ? 'text-tx3' : hasSession ? 'text-tx2' : 'text-tx3'}`}>{mainShort}</span>
      <span className="h-px min-w-[12px] flex-1 bg-ln/55" aria-hidden="true" />
      {returning ? (
        <span className="num flex shrink-0 items-center gap-1 text-xs text-ps">
          <CornerDownLeft size={11} strokeWidth={1.6} aria-hidden="true" />
          <span>from {route.returnedFrom}</span>
        </span>
      ) : null}
    </div>
  )
}

/** Sub-agents left to right: a small orb, its number and what it is doing; up to five, the rest behind "+n". Up to three
 *  stand side by side with their words beside them. Four and five would not fit the column that way, so they share the row
 *  in equal columns with the number and the word under each orb. A finished one shows its outcome for four seconds. */
export const MAX_SUB_ORBS = 5
function SubAgents({ subs }: { subs: SubRow[] }) {
  const openSub = useSubView(s => s.open)
  const finishedRef = useRef<Map<string, number>>(new Map())
  const [, setSweep] = useState(0)
  const now = Date.now()
  for (const s of subs) {
    if (!LIVE.has(s.status) && !finishedRef.current.has(s.id)) finishedRef.current.set(s.id, now)
  }
  useEffect(() => {
    const t = Date.now()
    const liveIds = new Set(subs.map(s => s.id))
    let soonest = Number.POSITIVE_INFINITY
    for (const [id, at] of finishedRef.current) {
      if (!liveIds.has(id) && t - at >= FINISHED_KEEP_MS) { finishedRef.current.delete(id); continue }
      const rem = FINISHED_KEEP_MS - (t - at)
      if (rem > 0 && rem < soonest) soonest = rem
    }
    if (!Number.isFinite(soonest)) return
    const timer = setTimeout(() => setSweep(n => n + 1), soonest + 50)
    return () => clearTimeout(timer)
  }, [subs])
  const shown = subs.filter(s => LIVE.has(s.status) || now - (finishedRef.current.get(s.id) ?? now) < FINISHED_KEEP_MS)
  if (shown.length === 0) return null
  const visible = shown.slice(0, MAX_SUB_ORBS)
  const extra = shown.slice(MAX_SUB_ORBS)
  const dense = visible.length > 3
  // Counted over every child, also the finished ones whose orbs have gone.
  const summary = subSummary(subs)
  return (
    <>
    {summary ? <p className="num mt-3 text-xs text-tx3" data-sub-summary>{summary}</p> : null}
    <div data-sub-strip={dense ? 'dense' : 'wide'} className={`${summary ? 'mt-1.5' : 'mt-3'} ${dense ? 'grid items-start gap-x-1' : 'flex flex-wrap items-center gap-x-5 gap-y-2'}`}
      style={dense ? { gridTemplateColumns: `repeat(${visible.length}, minmax(0, 1fr))${extra.length ? ' auto' : ''}` } : undefined}>
      {visible.map(s => {
        const loop = toolOrb(s.tool)
        const done = !LIVE.has(s.status)
        return (
          // A click opens that sub-agent's window: what it was asked, what it is doing, what it hands back.
          <button key={s.id} type="button" data-sub={s.id} title={`Show this sub-agent's process in a window. Asked to: ${s.goal}`} aria-label={`Sub-agent S${s.index + 1}: show its process`}
            className={`flex min-w-0 rounded p-1 transition-colors hover:bg-tx/[0.06] ${dense ? 'flex-col items-center gap-1 text-center' : '-m-1 items-center gap-2 text-left'}`} onClick={() => openSub(s.id)}>
            {done
              ? <span className="flex h-7 w-7 shrink-0 items-center justify-center">{s.status === 'completed' ? <Check size={16} strokeWidth={1.5} className="text-ps" /> : <X size={16} strokeWidth={1.5} className="text-rk" />}</span>
              : <span className="flex shrink-0 items-center justify-center" style={{ width: SUB_BOX, height: SUB_BOX }}><Orb loop={s.status === 'queued' ? 'breathe' : loop} size={SUB_ORB} /></span>}
            <div className="min-w-0 max-w-full">
              <div className="label leading-3">S{s.index + 1}</div>
              <div className={`num truncate text-xs uppercase text-tx2 ${dense ? 'tracking-[0.03em]' : 'tracking-[0.08em]'}`}>{done ? (s.status === 'completed' ? 'Done' : 'Failed') : s.status === 'queued' ? 'Queued' : ORB_WORD[loop] ?? 'Working'}</div>
            </div>
          </button>
        )
      })}
      {extra.length > 0 ? <button type="button" className={`num rounded-sm bg-sf2 px-2 py-1 text-xs text-tx2 hover:text-tx ${dense ? 'mt-1 self-start' : ''}`} title={`Show ${extra.length === 1 ? 'one more sub-agent' : `${extra.length} more sub-agents`} in a window. Asked to: ${extra.map(s => s.goal).join(', ')}`} onClick={() => openSub(extra[0].id)}>+{extra.length}</button> : null}
    </div>
    </>
  )
}

/** The line under the word: what exactly is happening right now, in the harness's own terms. */
function detail(turn: TurnState, hasSession: boolean, jobs: Proc[]): string {
  if (turn.prompt?.kind === 'approval') return 'Hermes needs your approval below'
  if (turn.prompt?.kind === 'clarify' || turn.prompt?.kind === 'clarify_batch' || turn.prompt?.kind === 'server_prompt') return 'Hermes is waiting for your answer below'
  const running = turn.tools.find(t => t.status === 'running')
  if (running) return `${running.name}${running.context ? `  ${running.context}` : ''}`
  if (turn.busy) return turn.phase === 'writing' ? 'Writing the answer' : turn.step ? `Step ${turn.step}` : 'Starting'
  if (jobs.length) return jobs.length === 1 ? `Background: ${shortCommand(jobs[0].command)}` : `${jobs.length} background processes`
  if (turn.reviewing) return 'Self-improvement review active'
  return hasSession ? 'Waiting for your message' : 'Open a session or start a new one'
}

/** What the agent is doing (orb, word, detail), how full the context is, and what the session has used. */
export function StatusBlock() {
  const collapsed = useStatusPanel(s => s.collapsed)
  const turn = useChat(s => s.turn)
  const cost = useChat(s => s.cost)
  const costBreakdown = useChat(s => s.costBreakdown)
  const hasSession = useChat(s => Boolean(s.sessionId))
  const costLabel = cost === null ? 'n/a' : fmtMoney(cost)
  const speech = useSpeech()
  const voiceConversation = useVoicePrefs(s => s.prefs.conversation)
  const visEnabled = useVoicePrefs(s => s.prefs.visualizer.enabled)
  const dictating = useVoicePrefs(s => s.dictating)
  const voiceLive = visEnabled && (speech.state !== 'idle' || voiceConversation || dictating)
  const [showVoice, setShowVoice] = useState(voiceLive)
  useEffect(() => {
    if (voiceLive) { setShowVoice(true); return }
    const timer = setTimeout(() => setShowVoice(false), VOICE_FADE_HOLD_MS)
    return () => clearTimeout(timer)
  }, [voiceLive])
  const processes = useChat(s => s.processes)
  const jobs = processes.filter(p => p.running)
  const plan = orbFor(turn, jobs.length)
  const subs = useSubs()
  // With no turn running, the clock is that of the longest-running background process.
  const elapsed = useElapsed(turn.busy ? turn.startedAt : jobs.reduce<number | null>((first, p) => (p.startedAt !== null && (first === null || p.startedAt < first) ? p.startedAt : first), null))
  const u = turn.usage
  const percent = u?.context_max ? u.context_percent ?? Math.round(((u.context_used ?? 0) / u.context_max) * 100) : null
  const tone = plan.alert ? 'text-rk' : turn.busy || jobs.length ? 'text-tx' : 'text-tx2'

  if (collapsed) {
    // One 44 px line that uses the whole width: what Hermes is doing, active aux/sub-agent pills, then the four figures.
    const openSub = useSubView.getState().open
    const liveSubs = subs.filter(s => LIVE.has(s.status))
    const figure = (label: string, value: string, title?: string) => (
      <span className="flex items-baseline gap-1.5 whitespace-nowrap" title={title}>
        <span className="label">{label}</span><span className="num text-tx2">{value}</span>
      </span>
    )
    return (
      <div data-status-block="collapsed" className="flex h-11 items-center gap-3 bg-sb px-3 shadow-[inset_0_-1px_0_var(--ln)]">
        <Orb loop={plan.loop} size={32} speed={plan.speed} opacity={plan.opacity} tone={plan.alert ? 'alert' : 'normal'} />
        <span className={`shrink-0 truncate font-mono text-xs uppercase tracking-[0.06em] ${tone}`}>{plan.word}</span>
        {turn.route.kind !== 'main' ? (
          <span data-route-rail={turn.route.kind} data-route-reason={turn.route.reason || undefined} title={turn.route.reason || undefined} className={`num shrink-0 rounded-sm px-1.5 py-0.5 text-xs uppercase tracking-[0.06em] ${turn.route.kind === 'fallback' ? 'bg-ng/15 text-ng' : 'bg-ac/15 text-ac'}`}>
            {turn.route.kind === 'fallback' ? 'Fallback' : `Aux · ${turn.route.label ?? 'Task'}`}
          </span>
        ) : !turn.busy && turn.reviewing ? (
          <span data-review-indicator="collapsed" className="num flex shrink-0 items-center gap-1 rounded-sm bg-sf px-1.5 py-0.5 text-xs uppercase tracking-[0.06em] text-[color:var(--g-new)]" title="Self-improvement review is running in the background">
            <Sparkles size={11} strokeWidth={1.6} className="shrink-0 animate-pulse" aria-hidden="true" />
            <span>Reviewing</span>
          </span>
        ) : null}
        {liveSubs.length > 0 ? (
          <button type="button" data-sub={liveSubs[0].id} title={liveSubs.length === 1 ? 'Show the active sub-agent in a window' : `Show the first of ${liveSubs.length} active sub-agents in a window`}
            className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs text-tx2 hover:bg-tx/[0.06]" onClick={() => openSub(liveSubs[0].id)}>
            <span className="flex h-5 w-5 items-center justify-center"><Orb loop={toolOrb(liveSubs[0].tool)} size={24} /></span>
            <span className="num">{liveSubs.length === 1 ? `S${liveSubs[0].index + 1}` : `${liveSubs.length} subs`}</span>
          </button>
        ) : null}
        <span className="flex min-w-0 flex-1 items-baseline justify-end gap-4 overflow-hidden">
          {figure('ctx', percent === null ? 'n/a' : `${percent}%`)}
          <CostHoverAnchor breakdown={costBreakdown} className="inline-flex">
            {figure('cost', costLabel)}
          </CostHoverAnchor>
          {figure('calls', u?.calls !== undefined ? String(u.calls) : 'n/a')}
          {figure('cache', u?.cache_hit_pct !== undefined ? `${u.cache_hit_pct}%` : 'n/a')}
        </span>
      </div>
    )
  }
  // Three parts on one 112 px band: the orb (with 10 px left/right breathing room), the center column (status/detail
  // grouped over model route rail + context bar), and the fixed-width right slot that holds the 2x2 metrics grid and
  // crossfades smoothly to the circular audio visualizer whenever voice is speaking or listening.
  return (
    <div data-status-block="open" className="status-block bg-sb px-3.5 py-3 shadow-[inset_0_-1px_0_var(--ln)]">
      <div className="status-main flex items-stretch gap-3.5">
        <span data-orb-slot className="box-content flex shrink-0 items-center justify-center self-center px-[10px]" style={{ width: BOX, height: BOX }}>
          <Orb loop={plan.loop} size={ORB} speed={plan.speed} opacity={plan.opacity} tone={plan.alert ? 'alert' : 'normal'} />
        </span>
        <div className="flex min-w-[140px] flex-1 flex-col justify-between">
          <div>
            <div className={`truncate font-mono text-[24px] uppercase leading-7 tracking-[0.08em] ${tone}`}>{plan.word}</div>
            {/* The turn's clock ends the detail line, over the context figures, so the column keeps one right edge of numbers. */}
            {(() => {
              const detailText = detail(turn, hasSession, jobs)
              return (
            <div className="num mt-1 flex h-4 items-baseline gap-3 text-xs text-tx2">
              <span title={detailText} className={`min-w-0 flex-1 truncate ${!turn.busy && !turn.prompt && turn.reviewing && !jobs.length ? 'text-[color:var(--g-new)]' : ''}`}>
                {turn.busy && turn.face && !turn.prompt ? <span className="mr-2 text-tx3" aria-hidden="true">{turn.face}</span> : null}
                {detailText}
              </span>
              {elapsed ? <span className="shrink-0 text-tx3" title={turn.busy ? 'Time this turn has been running' : 'Time the background process has been running'}>{elapsed}</span> : null}
            </div>
              )
            })()}
          </div>
          <div className="flex flex-col gap-1.5">
            <ModelRouteRail route={turn.route} mainModel={turn.model} busy={turn.busy} hasSession={hasSession} reviewing={turn.reviewing} />
            <ContextBreakdown percent={percent} used={u?.context_used} max={u?.context_max} />
          </div>
        </div>
        <div className="status-right" data-voice-active={showVoice ? 'true' : 'false'}>
          <dl className="status-stats status-layer" data-metrics-layer data-visible={showVoice ? 'false' : 'true'} aria-hidden={showVoice}>
            <Stat label="Cache" value={u?.cache_hit_pct !== undefined ? `${u.cache_hit_pct}%` : 'n/a'} title="Share of prompt tokens served from the provider's cache. Hermes reports it for this session." />
            <CostHoverAnchor breakdown={costBreakdown} className="min-w-0">
              <Stat label="Cost" value={costLabel} />
            </CostHoverAnchor>
            <span className="status-stats-rule" aria-hidden="true" />
            <Stat label="Calls" value={u?.calls !== undefined ? String(u.calls) : 'n/a'} title="Number of model calls Hermes has made in this session. One reply can take several." />
            {turn.todos
              ? <Stat label="Todo" value={`${turn.todos.done}/${turn.todos.total}`} title="Tasks finished out of all the tasks in Hermes's own to-do list" />
              : <Stat label="Speed" value={u?.avg_tps ? String(Math.round(u.avg_tps)) : 'n/a'} unit="t/s" title="Average speed of Hermes's replies in this session, in tokens per second" />}
          </dl>
          <div className="status-voice status-layer" data-voice-layer data-visible={showVoice ? 'true' : 'false'} aria-hidden={!showVoice}>
            {showVoice ? <VoiceVisualizer speech={speech} active /> : null}
          </div>
        </div>
      </div>
      <SubAgents subs={subs} />
    </div>
  )
}
