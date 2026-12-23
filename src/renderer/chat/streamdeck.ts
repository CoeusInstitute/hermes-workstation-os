import type {
  StreamDeckAck,
  StreamDeckCommand,
  StreamDeckPhase,
  StreamDeckState,
  StreamDeckSub,
  StreamDeckUsage
} from '../../shared/streamdeck'
import type { GwEvent } from '../../shared/types'
import { withLiveSubs } from '../context/subs'
import type { ActiveSub } from '../sessions/groupSessions'
import { useSessions } from '../sessions/useSessions'
import { useSettings } from '../settings/useSettings'
import { focusCompose, focusedCompose, onFocusCompose } from './ChatContext'
import type { TurnState } from './reduceTurn'
import { type ChatStore, useChat } from './useChat'
import { dialogOpen } from '../ui/host'

/**
 * Renderer half of the Stream Deck bridge.
 *
 * Follows whichever conversation is focused (the right column or a side-by-side chat pane), builds the
 * `DeskState` snapshot expected by the local Stream Deck bridge (status metadata only, never chat text), sends it to
 * main only when it changes, and runs the deck's four commands (`dictate`, `stop`, `send`, `newchat`)
 * through the same Composer and store paths the user clicks.
 */

export const SUB_LINGER_MS = 2000 // finished subagent keeps its check/cross on the Process Lane for 2 s
const TERMINAL = new Set(['completed', 'failed', 'error', 'timeout', 'interrupted', 'cancelled'])
const DEBOUNCE_MS = 120

export interface ComposerControl {
  dictationState(): 'idle' | 'recording' | 'transcribing'
  toggleDictation(): StreamDeckAck
  hasDraft(): boolean
  hasAttachments?(): boolean
  isFocused?(): boolean
  submitDraft(): Promise<StreamDeckAck>
  focus(): void
}

const composers = new Map<ChatStore, ComposerControl>()
const notifyListeners = new Set<() => void>()

export function registerComposer(store: ChatStore, control: ComposerControl): () => void {
  composers.set(store, control)
  notifyStreamDeck()
  return () => {
    if (composers.get(store) === control) composers.delete(store)
    notifyStreamDeck()
  }
}

export function composerFor(store: ChatStore): ComposerControl | undefined {
  return composers.get(store)
}

/** Called by Composer when dictation or voice-loop state changes so the deck updates immediately. */
export function notifyStreamDeck(): void {
  for (const fn of notifyListeners) fn()
}

export interface PhaseHold { phase: StreamDeckPhase; until: number }

/** Tracks short-lived phases (`compressing`, `verifying`, `adjusting`, `resuming`) that outlive the event that set them. */
export function nextPhaseHold(current: PhaseHold | null, ev: GwEvent, now: number): PhaseHold | null {
  const p = ev.payload ?? {}
  if (ev.type === 'message.start') return null
  if (ev.type === 'status.update') {
    const kind = String(p.kind ?? '')
    const text = String(p.text ?? '')
    if (kind === 'compacting') return { phase: 'compressing', until: now + 10 * 60_000 }
    if (kind === 'compacted') return null
    if (kind === 'goal') return { phase: 'verifying', until: now + 4_000 }
    if (kind === 'fallback' || /fall(ing)?\s?back/i.test(text)) return { phase: 'adjusting', until: now + 5_000 }
    if (/resum/i.test(text)) return { phase: 'resuming', until: now + 5_000 }
  }
  if (current?.phase === 'compressing' && /^(message|tool|reasoning)\./.test(ev.type)) return null
  return current && now <= current.until ? current : null
}

/** Todo count matching Desktop's bridge (excludes cancelled tasks). */
export function todoCountFromList(list: unknown): { done: number; total: number } | null {
  if (!Array.isArray(list)) return null
  const live = list.filter((t: any) => t && t.status !== 'cancelled')
  return live.length ? { done: live.filter((t: any) => t.status === 'completed').length, total: live.length } : null
}

export interface DeskSnapshotInput {
  sessionId: string | null
  hasComposer: boolean
  turn: TurnState
  cost: number | null
  delegated: ActiveSub[]
  rowModel: string | null
  draft: { model?: string; effort?: string }
  defaultModel: string | null
  dictation: 'idle' | 'recording' | 'transcribing'
  holdPhase: StreamDeckPhase | null
  todoOverride?: { done: number; total: number } | null
  subEndedAt: ReadonlyMap<string, number>
  now: number
}

/** Pure builder for the Stream Deck bridge `DeskState`. Never includes chat text or subagent goals. */
export function buildDeskState(input: DeskSnapshotInput): StreamDeckState {
  const { sessionId, hasComposer, turn, cost, delegated, rowModel, draft, defaultModel, dictation, holdPhase, todoOverride, subEndedAt, now } = input
  // On New session (lazy session creation: sessionId is null until first keystroke) report `__new__` so the deck
  // shows READY and lights Dictate/Send, while storedId stays null so the deck never queries state.db for it.
  const effectiveId = sessionId ?? (hasComposer ? '__new__' : null)
  const busy = Boolean(turn.busy)
  const approval = Boolean(busy && (turn.prompt?.kind === 'approval' || turn.prompt?.kind === 'server_prompt'))
  const clarifying = Boolean(busy && (turn.prompt?.kind === 'clarify' || turn.prompt?.kind === 'clarify_batch'))
  const runningTool = [...turn.tools].reverse().find(t => t.status === 'running')

  let phase: StreamDeckPhase
  if (holdPhase) phase = holdPhase
  else if (!busy) phase = 'idle'
  else if (clarifying) phase = 'tool'
  else if (turn.route.kind === 'moa') phase = turn.route.label === 'MoA Aggregator' ? 'merging' : 'sampling'
  else phase = turn.phase

  const tool = !busy
    ? null
    : clarifying
      ? { name: 'clarify' }
      : phase === 'tool' && runningTool
        ? { name: runningTool.name }
        : null

  const u = turn.usage
  const usageOut: StreamDeckUsage = {}
  if (u) {
    if (typeof u.context_used === 'number') usageOut.context_used = u.context_used
    if (typeof u.context_max === 'number') usageOut.context_max = u.context_max
    if (typeof u.context_percent === 'number') usageOut.context_percent = u.context_percent
    else if (u.context_max && u.context_max > 0) usageOut.context_percent = Math.round(((u.context_used ?? 0) / u.context_max) * 100)
    if (typeof u.calls === 'number') usageOut.calls = u.calls
    if (typeof u.avg_tps === 'number') usageOut.avg_tps = u.avg_tps
    if (typeof u.cache_hit_pct === 'number') usageOut.cache_hit_pct = u.cache_hit_pct
  }
  if (typeof cost === 'number') usageOut.cost_usd = cost
  const usage = Object.keys(usageOut).length > 0 ? usageOut : null

  const mergedSubs = withLiveSubs(turn.subs, sessionId ? delegated.filter(s => s.owner_agent_session_id === sessionId) : [])
  const subagents: StreamDeckSub[] = []
  for (const s of mergedSubs) {
    if (TERMINAL.has(s.status)) {
      const ended = subEndedAt.get(s.id)
      if (ended !== undefined && now - ended > SUB_LINGER_MS) continue
    }
    subagents.push({ id: s.id, n: s.index + 1, tool: s.tool ?? null, status: s.status })
  }

  return {
    sessionId: effectiveId,
    storedId: sessionId,
    profile: null, // main populates the active Hermes profile name
    busy,
    phase,
    tool,
    dictation,
    usage,
    approval,
    subagents,
    todo: todoOverride !== undefined ? todoOverride : turn.todos,
    model: turn.model || rowModel || draft.model || (!sessionId ? defaultModel : null) || null,
    effort: turn.effort || draft.effort || null
  }
}

/** Forgets the finish time of every sub-agent that is no longer in the focused turn, so the map cannot grow for the life of the window. */
export function pruneEnded(ended: Map<string, number>, subs: ReadonlyArray<{ id: string }>): void {
  for (const id of ended.keys()) if (!subs.some(s => s.id === id)) ended.delete(id)
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

export interface CommandDeps {
  getStore(): ChatStore
  getComposer(store: ChatStore): ComposerControl | undefined
  selectNewSession(): void
  focusMain(): void
  /** True while a dialog (`.scrim`) is open: a key must not act behind it. */
  modalOpen?(): boolean
  sleep?: (ms: number) => Promise<void>
  maxDictationWaitMs?: number
}

/** Runs one of the four Stream Deck key commands against the focused conversation. */
export async function executeStreamDeckCommand(cmd: StreamDeckCommand, deps: CommandDeps): Promise<StreamDeckAck> {
  const sleep = deps.sleep ?? wait
  const store = deps.getStore()

  if (cmd !== 'stop' && deps.modalOpen?.()) return { ok: false, reason: 'a dialog is open' }

  if (cmd === 'newchat') {
    deps.selectNewSession()
    deps.focusMain()
    deps.getComposer(useChat)?.focus()
    return { ok: true }
  }

  if (cmd === 'stop') {
    if (!store.getState().turn.busy) return { ok: false, reason: 'nothing running' }
    try {
      await store.getState().stop()
      return { ok: true }
    } catch (error) {
      return { ok: false, reason: String((error as Error)?.message ?? error) }
    }
  }

  const ctrl = deps.getComposer(store)
  if (!ctrl) return { ok: false, reason: 'composer not visible' }

  if (cmd === 'dictate') {
    return ctrl.toggleDictation()
  }

  if (cmd === 'send') {
    if (ctrl.dictationState() !== 'idle') {
      if (ctrl.dictationState() === 'recording') {
        const stopped = ctrl.toggleDictation()
        if (!stopped.ok) return stopped
      }
      const maxWait = deps.maxDictationWaitMs ?? 12_500
      const step = 100
      for (let elapsed = 0; elapsed < maxWait && ctrl.dictationState() !== 'idle'; elapsed += step) await sleep(step)
      if (ctrl.dictationState() !== 'idle') return { ok: false, reason: 'dictation still transcribing' }
      await sleep(150) // let React commit the transcribed words into the composer state
    }
    if (!ctrl.hasDraft()) return { ok: false, reason: 'draft is empty' }
    return ctrl.submitDraft()
  }

  return { ok: false, reason: `unknown command: ${String(cmd)}` }
}

/** Starts streaming focused-conversation status to main and handling Stream Deck key commands. */
export function watchStreamDeck(): () => void {
  if (typeof window === 'undefined' || !window.streamdeck) return () => {}

  const holds = new Map<string, PhaseHold>()
  const todos = new Map<string, { done: number; total: number } | null>()
  const subEndedAt = new Map<string, number>()

  let lastJson = ''
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let expiryTimer: ReturnType<typeof setTimeout> | null = null
  let unsubStore: (() => void) | null = null
  let watchedStore: ChatStore = focusedCompose()

  const scheduleExpiry = (delayMs: number) => {
    if (expiryTimer) clearTimeout(expiryTimer)
    expiryTimer = setTimeout(() => { expiryTimer = null; push(true) }, Math.max(20, delayMs))
  }

  const push = (immediate = false) => {
    if (!immediate) {
      if (debounceTimer) return
      debounceTimer = setTimeout(() => { debounceTimer = null; push(true) }, DEBOUNCE_MS)
      return
    }
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null }

    const now = Date.now()
    const store = focusedCompose()
    const chat = store.getState()
    const sid = chat.sessionId
    const ctrl = composerFor(store)

    // Stamp any newly finished subagents once so they linger for SUB_LINGER_MS (2 s) then clear.
    let nextExpiry: number | null = null
    pruneEnded(subEndedAt, chat.turn.subs)
    for (const s of chat.turn.subs) {
      if (TERMINAL.has(s.status)) {
        const at = subEndedAt.get(s.id) ?? now
        if (!subEndedAt.has(s.id)) subEndedAt.set(s.id, at)
        const left = at + SUB_LINGER_MS - now
        if (left > 0 && (nextExpiry === null || left < nextExpiry)) nextExpiry = left
      }
    }

    let holdPhase: StreamDeckPhase | null = null
    if (sid) {
      const h = holds.get(sid)
      if (h) {
        if (now <= h.until) {
          holdPhase = h.phase
          const left = h.until - now + 20
          if (nextExpiry === null || left < nextExpiry) nextExpiry = left
        } else {
          holds.delete(sid)
        }
      }
    }

    const sessions = useSessions.getState()
    const row = sid ? sessions.rows.find(r => r.session_id === sid) : undefined
    const defaultField = useSettings.getState().fields.find(f => f.key === 'model')?.value
    const defaultModel = typeof defaultField === 'string' && defaultField ? defaultField : null

    const state = buildDeskState({
      sessionId: sid,
      hasComposer: Boolean(ctrl),
      turn: chat.turn,
      cost: chat.cost,
      delegated: sessions.delegated,
      rowModel: row?.model ?? null,
      draft: chat.draft,
      defaultModel,
      dictation: ctrl?.dictationState() ?? 'idle',
      holdPhase,
      todoOverride: sid && todos.has(sid) ? todos.get(sid) : undefined,
      subEndedAt,
      now
    })

    if (nextExpiry !== null) scheduleExpiry(nextExpiry)

    const json = JSON.stringify(state)
    if (json === lastJson) return
    lastJson = json
    window.streamdeck.sendState(state)
  }

  const bindStore = () => {
    const next = focusedCompose()
    if (next === watchedStore && unsubStore) return
    unsubStore?.()
    watchedStore = next
    unsubStore = watchedStore.subscribe(() => push())
    push(true)
  }

  bindStore()
  const offFocus = onFocusCompose(() => bindStore())
  const offSessions = useSessions.subscribe(() => push())
  const offSettings = useSettings.subscribe(() => push())
  const offEvent = window.gw.onEvent(ev => {
    const sid = ev.session_id
    if (!sid) return
    const now = Date.now()
    if (ev.type === 'todo.updated') {
      todos.set(sid, todoCountFromList(ev.payload?.todos))
      if (todos.size > 64) todos.delete(todos.keys().next().value!) // oldest first: the list only overrides the deck's own count
      if (sid === focusedCompose().getState().sessionId) push(true)
      return
    }
    for (const [id, h] of holds) if (id !== sid && now > h.until) holds.delete(id) // push() ignores an expired hold anyway
    const prev = holds.get(sid) ?? null
    const next = nextPhaseHold(prev, ev, now)
    if (next) holds.set(sid, next)
    else holds.delete(sid)
    if (next !== prev && sid === focusedCompose().getState().sessionId) push(true)
  })

  const onNotify = () => push(true)
  notifyListeners.add(onNotify)

  const offCommand = window.streamdeck.onCommand(cmd =>
    executeStreamDeckCommand(cmd, {
      getStore: () => focusedCompose(),
      getComposer: store => composerFor(store),
      selectNewSession: () => useSessions.getState().select(null),
      focusMain: () => focusCompose(useChat),
      modalOpen: () => dialogOpen('.scrim')
    })
  )

  return () => {
    if (debounceTimer) clearTimeout(debounceTimer)
    if (expiryTimer) clearTimeout(expiryTimer)
    unsubStore?.()
    offFocus()
    offSessions()
    offSettings()
    offEvent()
    offCommand()
    notifyListeners.delete(onNotify)
  }
}
