import type { VoiceNarrateRequest } from '../../shared/types'
import { cleanUserPrompt } from './transcriptLogic'
import { fresh, isSpeaking, readAloud, speakable, speaking, stop as stopSpeech } from './speech'
import type { Step, TurnState } from './reduceTurn'

/**
 * Parallel conversational voice narrator.
 * Watches a session turn read-only without ever touching Hermes's prompt, model, tools, or transcript:
 *   1) While Hermes works (`turn.busy`), speaks an initial milestone once real work is underway (>= 6 s) and then
 *      a concise progress update with current insights and findings every 80 seconds while long processes continue
 *      (without repeating the elapsed clock), and announces immediately if Hermes pauses for approval or clarification.
 *   2) When a turn finishes, delivers an articulate first-person spoken briefing via stateless `voice.narrate`
 *      (falls back cleanly to `speakable()` if narration is unavailable or the reply is already brief plain prose).
 */

export const NARRATOR_TIMING = {
  initialDelayMs: 6_000,
  cooldownMs: 80_000,
  retryAfterEmptyMs: 10_000,
  maxProgressUpdates: 45,
  tickMs: 2_000,
  shortReplyChars: 350
} as const

export interface NarratorRow { role: string; text?: string; duration_s?: number }
export interface NarratorSnap {
  refreshCost?(id: string): void
  sessionId: string | null
  warm?: string | null
  rows: NarratorRow[]
  turn: Pick<TurnState, 'busy' | 'tools' | 'subs' | 'wait' | 'phase' | 'prompt'> & Partial<Pick<TurnState, 'reasoning' | 'text' | 'steps'>>
}

export interface NarratorDeps {
  snap(): NarratorSnap
  watch(fn: () => void): () => void
  /** True when the narrator should speak live progress updates & pause prompts. */
  shouldNarrate(): boolean
  /** True when this narrator itself should speak the completed turn's final briefing (false when voiceLoop owns final playback). */
  handleFinal(): boolean
  narrate(req: VoiceNarrateRequest): Promise<{ text: string }>
  speak(text: string): Promise<void>
  isSpeaking(): boolean
  /** Called when a new turn begins in the watched session (e.g. to promote a queued push-to-talk turn). */
  onTurnStart?(): void
  /** Called when another conversation takes the right column (a tab switch, or a new conversation getting its id). */
  onSessionChange?(): void
  /** Called when a completed turn's final reply is picked; returned disposer always runs when playback settles (even if a new turn bumped epoch). */
  onFinalStart?(): (() => void) | void
  /** Called after a completed turn's final spoken reply finishes without epoch interruption. */
  onFinalDone?(): void
  now?(): number
}

/** Extract clean, human-readable activity strings from the running turn's tools, subagents & phase. */
export function summarizeTurnActivity(turn: Pick<TurnState, 'tools' | 'subs' | 'wait' | 'phase'>): string[] {
  const out: string[] = []
  for (const t of turn.tools) {
    const detail = t.context ? `: ${t.context.slice(0, 70)}` : ''
    out.push(`${t.name} (${t.status})${detail}`)
  }
  for (const s of turn.subs) {
    const detail = s.tool ? ` via ${s.tool}` : s.goal ? `: ${s.goal.slice(0, 60)}` : ''
    out.push(`subagent ${s.status}${detail}`)
  }
  if (turn.wait.trim()) out.push(turn.wait.trim().slice(0, 80))
  else if (turn.phase && turn.phase !== 'idle') out.push(`phase: ${turn.phase}`)
  return out.slice(-12)
}

/** Extract freshest reasoning, interim text, and sub-agent findings so progress updates share real substance instead of generic status. */
const cleanInsight = (raw: string): string => raw
  .replace(/```[\s\S]*?(```|$)/g, ' ')
  .replace(/^\s*\|.*$/gm, ' ')
  .replace(/`([^`]+)`/g, '$1')
  .replace(/[*~#>]+/g, '')
  .replace(/\s+/g, ' ')
  .trim()

export function summarizeTurnInsights(
  turn: Pick<TurnState, 'subs'> & Partial<Pick<TurnState, 'reasoning' | 'text' | 'steps'>>,
  maxChars = 1400
): string {
  const parts: string[] = []
  const pushClean = (label: string, raw: string | undefined, tailMax: number) => {
    const cleaned = raw ? cleanInsight(raw) : ''
    if (!cleaned) return
    const clipped = cleaned.length > tailMax ? cleaned.slice(-tailMax).trim() : cleaned
    if (clipped.length >= 24 && parts.some(p => p.includes(clipped.slice(-80)))) return
    parts.push(`${label}: ${clipped}`)
  }
  const steps = Array.isArray(turn.steps) ? turn.steps : []
  const recentSteps = steps
    .filter((s): s is Extract<Step, { kind: 'thought' | 'text' }> => (s.kind === 'thought' || s.kind === 'text') && Boolean(s.text.trim()))
    .slice(-3)
  for (const s of recentSteps) {
    pushClean(s.kind === 'thought' ? 'Thinking' : 'Draft', s.text, 420)
  }
  pushClean('Live thinking', turn.reasoning, 480)
  pushClean('Live draft', turn.text, 360)
  for (const sub of turn.subs.slice(-3)) {
    if (sub.summary?.trim()) {
      pushClean(`Sub-agent S${sub.index + 1} finding`, sub.summary, 280)
    } else if (Array.isArray(sub.log) && sub.log.length > 0) {
      const latestThought = [...sub.log].reverse().find(e => e.kind === 'thought' && e.text.trim())
      if (latestThought) pushClean(`Sub-agent S${sub.index + 1}`, latestThought.text, 220)
    }
  }
  // Drop oldest whole sections from the front instead of slicing mid-label.
  while (parts.length > 1 && parts.join('\n').length > maxChars) parts.shift()
  const joined = parts.join('\n')
  return joined.length > maxChars ? joined.slice(0, maxChars).trim() : joined
}

/** Last user query in the session rows (gives the narrator context for what Hermes is solving). */
export function lastUserQuery(rows: NarratorRow[]): string {
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].role === 'user' && rows[i].text?.trim()) {
      const cleaned = cleanUserPrompt(rows[i].text!).trim()
      if (cleaned) return cleaned.slice(0, 300)
    }
  }
  return ''
}

/** Short plain prose replies speak instantly without an extra LLM hop; long or structured outputs get a conversational summary. */
export function shouldSummarizeFinal(rawReply: string, cleaned: string): boolean {
  if (!cleaned) return false
  if (cleaned.length >= NARRATOR_TIMING.shortReplyChars) return true
  return /```|^\s*\|.+\||^\s*#{1,6}\s|^\s*[-*]\s.+\n\s*[-*]\s/m.test(rawReply)
}

/** Sentence-bounded cap for timeout/unavailable fallback so dense replies never turn into multi-minute verbatim TTS. */
function capFallback(cleaned: string, max = 550): string {
  if (cleaned.length <= max) return cleaned
  const head = cleaned.slice(0, max)
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '))
  if (end > max / 3) return head.slice(0, end + 1).trim()
  const space = head.lastIndexOf(' ')
  return `${(space > 0 ? head.slice(0, space) : head).trim()}.`
}

/** Produce conversational spoken text for a completed reply, with concise fallback to `speakable()`. */
export async function narrateFinalReply(
  rawReply: string,
  userQuery: string,
  tools: string[],
  narrate: (req: VoiceNarrateRequest) => Promise<{ text: string }>
): Promise<string> {
  const cleaned = speakable(rawReply)
  if (!cleaned) return ''
  if (!shouldSummarizeFinal(rawReply, cleaned)) return cleaned
  try {
    // Let main's `buildNarrateInput` apply the single canonical head+tail cut (send up to 24k chars over IPC).
    const res = await narrate({ kind: 'final', userQuery, tools, assistantText: rawReply.length > 24_000 ? `${rawReply.slice(0, 12_000)}\n...\n${rawReply.slice(-12_000)}` : rawReply })
    const spoken = res?.text?.trim()
    return spoken || capFallback(cleaned)
  } catch {
    return capFallback(cleaned)
  }
}

function promptSummary(prompt: TurnState['prompt']): { key: string; summary: string } | null {
  if (!prompt) return null
  if (prompt.kind === 'approval') {
    return { key: `approval:${prompt.promptId}`, summary: `Approval requested for: ${prompt.description || prompt.command || 'a command'}` }
  }
  if (prompt.kind === 'clarify' || prompt.kind === 'clarify_batch') {
    const q = prompt.question || prompt.questions?.[0]?.question || 'a quick question'
    return { key: `clarify:${prompt.promptId}`, summary: `Clarification question: ${q}` }
  }
  if (prompt.kind === 'server_prompt') {
    return { key: `server:${prompt.promptId}`, summary: `Action required: ${prompt.serverMethod || 'confirmation'}` }
  }
  return null
}

/** Pure, testable turn narrator controller. Call `dispose()` on unmount. */
export function createTurnNarrator(deps: NarratorDeps): { dispose(): void } {
  const clock = deps.now ?? (() => Date.now())
  let disposed = false
  let epoch = 0
  let wasBusy = false
  let turnStartedAt = 0
  let lastSpokeAt = 0
  let lastAttemptAt = 0
  let spokenCount = 0
  let lastSig = ''
  let announcedPrompt: string | null = null
  let inFlight = false
  let previousUpdates: string[] = []
  let seen = new WeakSet<object>()
  let lastSession: string | null = deps.snap().sessionId
  let lastTools: string[] = []
  deps.snap().rows.forEach(r => seen.add(r))

  const resetTurn = (snap: NarratorSnap) => {
    epoch++
    turnStartedAt = clock()
    lastSpokeAt = 0
    lastAttemptAt = 0
    spokenCount = 0
    lastSig = ''
    announcedPrompt = null
    inFlight = false
    previousUpdates = []
    lastTools = []
    seen = new WeakSet<object>()
    snap.rows.forEach(r => seen.add(r))
  }

  const maybeProgress = () => {
    if (disposed || !deps.shouldNarrate()) return
    const snap = deps.snap()
    if (!snap.turn.busy) return

    // 1. Immediate pause notification when Hermes stops for approval or clarification (never blocked by progress inFlight)
    const p = promptSummary(snap.turn.prompt)
    if (p && p.key !== announcedPrompt) {
      announcedPrompt = p.key
      const mine = epoch
      const activity = summarizeTurnActivity(snap.turn)
      void deps.narrate({ kind: 'prompt', userQuery: lastUserQuery(snap.rows), tools: activity, assistantText: p.summary })
        .then(res => {
          const line = res?.text?.trim() || 'I paused and need your input.'
          const cur = deps.snap()
          if (disposed || mine !== epoch || !deps.shouldNarrate() || !cur.turn.busy || promptSummary(cur.turn.prompt)?.key !== p.key) return
          previousUpdates = [...previousUpdates.slice(-3), line]
          lastSpokeAt = clock()
          return deps.speak(line).catch(() => {})
        })
        .catch(() => {})
      return
    }

    // 2. Initial milestone (>= 6 s) and 80-second insight updates while long processes continue (never reciting the elapsed clock)
    if (inFlight) return
    if (spokenCount >= NARRATOR_TIMING.maxProgressUpdates) return
    if (deps.isSpeaking()) return
    const now = clock()
    if (now - turnStartedAt < NARRATOR_TIMING.initialDelayMs) return
    if (lastSpokeAt > 0 && now - lastSpokeAt < NARRATOR_TIMING.cooldownMs) return
    if (lastAttemptAt > 0 && lastAttemptAt > lastSpokeAt && now - lastAttemptAt < NARRATOR_TIMING.retryAfterEmptyMs) return

    const activity = summarizeTurnActivity(snap.turn)
    if (activity.length === 0) return
    const insights = summarizeTurnInsights(snap.turn)
    const sig = `${activity.join('|')}::${insights.slice(-120)}`
    const sameStage = Boolean(lastSig && sig === lastSig)
    const toolsForPrompt = sameStage
      ? [...activity, 'still on the same long-running step']
      : activity

    lastTools = activity
    lastAttemptAt = now
    const mine = epoch
    inFlight = true
    void deps.narrate({
      kind: 'progress',
      userQuery: lastUserQuery(snap.rows),
      tools: toolsForPrompt,
      ...(insights ? { assistantText: insights } : {}),
      previousUpdates
    })
      .then(res => {
        if (mine === epoch) inFlight = false
        const line = res?.text?.trim()
        if (!line || disposed || mine !== epoch || !deps.shouldNarrate() || !deps.snap().turn.busy || deps.isSpeaking()) return
        lastSig = sig
        spokenCount++
        lastSpokeAt = clock()
        previousUpdates = [...previousUpdates.slice(-3), line]
        return deps.speak(line).catch(() => {})
      })
      .catch(() => { if (mine === epoch) inFlight = false })
  }

  const speakFinished = () => {
    if (disposed || !deps.shouldNarrate() || !deps.handleFinal()) return
    const mine = epoch
    // Store flips `busy: false` one microtask before committing the final row: inspect after tick 0.
    setTimeout(() => {
      if (disposed || mine !== epoch || !deps.shouldNarrate() || !deps.handleFinal()) return
      const snap = deps.snap()
      if (snap.turn.busy) return
      const reply = fresh(snap.rows, seen)
      snap.rows.forEach(r => seen.add(r))
      if (!reply) return // no reply yet (a stop, or the busy flag blinking): a one-shot voice stays armed rather than going silent
      const release = deps.onFinalStart?.()
      void narrateFinalReply(reply, lastUserQuery(snap.rows), lastTools, deps.narrate)
        .then(spoken => {
          if (!spoken || disposed || mine !== epoch || !deps.shouldNarrate() || !deps.handleFinal()) return
          return deps.speak(spoken).catch(() => {})
        })
        .catch(() => {})
        .finally(() => {
          if (!disposed) {
            release?.()
            if (mine === epoch) deps.onFinalDone?.()
          }
        })
    }, 0)
  }

  const onStore = () => {
    if (disposed) return
    const snap = deps.snap()
    if (snap.sessionId !== lastSession) {
      // A brand-new conversation receiving its warm session id mid-turn is the same conversation: keep narrating its first turn.
      if (lastSession === null && snap.sessionId !== null && snap.warm === snap.sessionId) {
        lastSession = snap.sessionId
      } else {
        lastSession = snap.sessionId
        wasBusy = snap.turn.busy
        resetTurn(snap)
        // The voice belongs to the conversation in the right column: leaving it silences its update or briefing at once.
        if (speaking().who === 'narrator') stopSpeech()
        deps.onSessionChange?.()
        return
      }
    }
    if (snap.turn.busy && !wasBusy) {
      wasBusy = true
      deps.onTurnStart?.()
      resetTurn(snap)
    } else if (!snap.turn.busy && wasBusy) {
      wasBusy = false
      const finalActivity = summarizeTurnActivity(snap.turn)
      if (finalActivity.length > 0) lastTools = finalActivity
      epoch++ // cancel any in-flight progress update from the turn that just ended
      inFlight = false
      speakFinished()
      return
    }
    if (snap.turn.busy) {
      const liveActivity = summarizeTurnActivity(snap.turn)
      if (liveActivity.length > 0) lastTools = liveActivity
      maybeProgress()
    }
  }

  const unwatch = deps.watch(onStore)
  const timer = setInterval(maybeProgress, NARRATOR_TIMING.tickMs)
  if (deps.snap().turn.busy) { wasBusy = true; resetTurn(deps.snap()) }

  return {
    dispose() {
      disposed = true
      epoch++
      unwatch()
      clearInterval(timer)
      if (speaking().who === 'narrator') stopSpeech()
    }
  }
}

export type DefaultNarratorHooks = Pick<NarratorDeps, 'onTurnStart' | 'onSessionChange' | 'onFinalStart' | 'onFinalDone'>

export async function narrateForSession({ sessionId, refreshCost }: NarratorSnap, req: VoiceNarrateRequest) {
  if (!window.voice?.narrate) return { text: '' }
  try { return await window.voice.narrate({ ...req, sessionId }) }
  finally { if (sessionId) refreshCost?.(sessionId) }
}

/** Helper used by `useVoice` to build a default renderer narrator wired to `window.voice.narrate` + shared speech player. */
export function startDefaultNarrator(
  store: { getState(): NarratorSnap; subscribe(fn: () => void): () => void },
  shouldNarrate: () => boolean,
  handleFinal: () => boolean,
  hooks?: DefaultNarratorHooks
): () => void {
  const n = createTurnNarrator({
    snap: () => store.getState(),
    watch: fn => store.subscribe(fn),
    shouldNarrate,
    handleFinal,
    narrate: req => narrateForSession(store.getState(), req),
    speak: text => readAloud(text, 'narrator'),
    isSpeaking,
    onTurnStart: hooks?.onTurnStart,
    onSessionChange: hooks?.onSessionChange,
    onFinalStart: hooks?.onFinalStart,
    onFinalDone: hooks?.onFinalDone
  })
  return () => n.dispose()
}

export type { Step }
