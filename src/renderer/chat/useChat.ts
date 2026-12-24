import { create } from 'zustand'
import { EMPTY_PROMPT_SUGGESTION, PROMPT_SUGGESTION_FRAME_TYPES, type PromptSuggestionTrack, dismissPromptSuggestion, trackPromptSuggestion } from '@hermes/shared/prompt-suggestion'
import { deliveredFiles, showsAtOnce } from '../../shared/canvasFiles'
import { EMPTY_STORED_FILES, type StoredSessionFiles } from '../../shared/sessionFiles'
import { changedFiles } from './transcriptLogic'
import type { GwEvent, PickedAttachment, SessionCostBreakdown } from '../../shared/types'
import { useGraphActivity } from '../graph/activity'
import { useOpenTabs } from '../sessions/openTabs'
import { useSessions } from '../sessions/useSessions'
import { useTabs } from '../viewport/useTabs'
import { shouldAttach } from './attachPolicy'
import { adoptWatch, claimWatched, isWatched, paneClosed, paneOpened, releaseWatch, useWatch } from '../sessions/watch'
import { EMPTY_TURN, hasLiveSubs, heldRequest, type HeldStatus, noticeText, type Prompt, reduceTurn, seedTurn, type Step, type TurnState, queuedSettlement } from './reduceTurn'
import { appendRefsBeforeTag, cleanUserPrompt, hasWorkstationTag, stepsToRows, stripWorkstationTag } from './transcriptLogic'
import { bindReceipt, bindReply, branchable, explain, lastUser, rewindable } from './history'
import { applyPending, heldFor, keepHeld, type QueueEntry, saveSent, sentIn, textOnly, waitsAtHermes } from './queue'
import { busyMode, type BusyMode } from './busySend'
import { type AtItem, atItems } from './mentions'
import { NEW_SESSION_DRAFT_KEY, useDrafts } from './drafts'
import { type ControlAction, followUp, parseStanding, type Standing } from './standing'

let tagBuilder: (() => string) | null = null
/** Registers the live Workstation prompt-tag builder (set by App.tsx so useChat stays DOM-free in Node tests). */
export const setWorkstationTagBuilder = (fn: (() => string) | null) => { tagBuilder = fn }

export interface Row {
  role: 'user' | 'assistant' | 'tool' | 'system' | 'notice' | 'review'; row_kind?: string; text?: string; name?: string; context?: string
  /** Unix seconds, as stored rows have it; rows made in this window are stamped when they are made. */
  reasoning?: string; timestamp?: number; row_id?: number; display_kind?: string; display_metadata?: { display_text?: string; submission_id?: string; plugin_card?: { plugin_id: string; card_id: string } }
  /** On a message sent from this window: the id Hermes knows it by, until the turn's receipt gives it a `row_id`. */
  submission_id?: string
  /** On the last reply of a turn seen live: how long the turn took, in whole seconds. */
  duration_s?: number
  labels?: Array<{ text?: string }> | null; inline_diff?: string | null
  /** A stored tool row's result, as the tool returned it (JSON text). A file edit's result names the files and, for a patch, holds the diff. */
  content?: unknown
  /** Set on a tool row kept from the live turn when that action failed. */
  failed?: boolean
  /** Key of a `notification.show` notice so `notification.clear` can withdraw it cleanly. */
  noticeKey?: string
  /** Local image paths attached to an optimistic user message so thumbnails show immediately before transcript reload. */
  images?: string[]
  /** Local non-image file paths attached to an optimistic user message so filetype thumbnails show immediately. */
  files?: string[]
  /** In-memory data-URL thumbnails keyed by staged image path so optimistic bubbles keep rendering if staging moves. */
  thumbs?: Record<string, string>
}
/** Something attached to the next message. Images travel as `attachments` on the submit; media clips are staged via `media.attach`; other files ride as a reference line in the text. */
export interface Attachment { name: string; size: number; image: boolean; media?: boolean; path?: string; mime?: string; refText?: string; /** data URL for the chip */ thumb?: string }

/** What Hermes reports of a compression, for one line in the window. `detail` holds the token line and any note. */
export interface CompressResult { headline: string; detail: string; noop: boolean; aborted: boolean }

export interface ChatState {
  sessionId: string | null; subscriptionId: string | null; rows: Row[]; turn: TurnState
  generation: number | null; revision: number | null; cost: number | null; costBreakdown: SessionCostBreakdown | null
  /** Full-session persisted uploaded & generated files read from state.db (covers older pages and compacted turns). */
  storedFiles: StoredSessionFiles
  loading: boolean; error: string | null; attachments: Attachment[]
  /** Where the next older page of the transcript starts; null when the first message is on screen. */
  olderCursor: string | null; loadingOlder: boolean
  /** Model and effort picked before the first message; applied when the session is created. */
  draft: { model?: string; provider?: string; effort?: string }
  /** The session made ahead of its first message (see `prepare`) and still without one. Left like that, it is deleted. */
  warm: string | null
  /** Typing has begun in a new conversation: make its session now, so sending does not have to wait for it. */
  prepare(): void
  open(id: string | null): Promise<void>; onEvent(ev: GwEvent): void
  loadOlder(): Promise<void>; watch(): void; recover(): Promise<void>
  refreshCost(id: string): void
  /** Takes a row this window made itself (a review report) out of the conversation on screen. */
  dismiss(row: Row): void
  /** `carry`: a held message sent again takes the images/media/refs it carried, never what is in the message field now. */
  send(text: string, carry?: { images?: Array<{ path: string; mime: string }>; media?: string[]; refs?: string[] }, voiceTurn?: boolean): Promise<void>; stop(): Promise<void>; answer(prompt: Prompt, value: string): Promise<void>
  /** Messages waiting behind the running turn, oldest first: from this window's sends, from Hermes's list on resume and on `session.info`. */
  queue: QueueEntry[]
  /** Drops a waiting message (`prompt.cancel`). Refused for one Hermes has not answered yet. */
  removeQueued(id: string): Promise<void>
  /** Sends the messages Stop held, in order (one of them when `id` is given). The first starts a turn when none runs; the rest wait behind it. */
  resumeHeld(id?: string): Promise<void>
  /** Runs a waiting message now, as Desktop's Next does: the first in line by stopping the reply (Hermes starts it at once), another by
   *  stopping the reply with its text and taking its waiting copy out. Needs a running turn. */
  nextQueued(id: string): Promise<void>
  /** Changes a waiting message's text: it goes to the back of the queue under a new id (`prompt.replace_queued`). `text` is as typed, without the prompt tag. Needs `canReplace`. */
  replaceQueued(id: string, text: string): Promise<void>
  /** Hands a waiting message to the running turn now (`prompt.steer_queued`). Needs `canSteer` and a running turn. */
  steerQueued(id: string): Promise<void>
  /** Pushes new text into the running turn (`session.steer`). `steered`: the turn took it (shown as a held message). `undelivered`: no agent saw it, so `send` it as the next message. `rejected`: do not send it again. */
  steer(text: string): Promise<'steered' | 'undelivered' | 'rejected'>
  /** Stops the running turn and continues with `text` instead (`session.redirect`), with the same three answers as `steer`. */
  redirect(text: string): Promise<'steered' | 'undelivered' | 'rejected'>
  /** Hermes's busy input policy for the open session, read when a turn starts; null until then. */
  busyMode: BusyMode | null
  /** Drops `row` and everything after it (`session.mutate` rewind), reloads the transcript, and answers the message's text (no tag) to put back in the field. Only for a `rewindable` row, only while idle. */
  rewind(row: Row): Promise<{ text: string; removed: number }>
  /** Drops `row` and everything after it and sends `text` (as typed, without the tag) in its place. Same rules as `rewind`. */
  edit(row: Row, text: string): Promise<void>
  /** Runs a message again from where it was: `row`, else the last one. A failure leaves the conversation as it was stored. */
  retry(row?: Row): Promise<void>
  /** Compresses the conversation (`session.mutate` compress), leaves the window on it with the transcript, the fences and the figures read again. Only while idle. */
  compress(focus?: string): Promise<CompressResult>
  /** The `@` list for the text typed after the `@` (`complete.path`, rooted in the session's folder). Empty when it cannot be asked. */
  completeAt(query: string): Promise<AtItem[]>
  /** Next-prompt ghost suggestion state tracked across `message.start`, `message.complete`, and `prompt.suggestion` frames. */
  suggestion: PromptSuggestionTrack
  dismissSuggestion(): void
  /** The open conversation's goal, loop and heartbeat as Hermes last reported them: read with `session.control.read` when the conversation is opened or attached (Hermes answers only for one it holds live), kept current by `session.control.update`. Null until read. */
  standing: Standing | null
  /** The control running now (`session.control`); the strip's buttons wait for it. */
  standingBusy: ControlAction | null
  /** Runs one control of standing work (`session.control`, no fences). Answers a line to show when Hermes resumed a goal but its next step could not be sent now (a reply is running); '' otherwise. A refusal throws, in words. */
  /** `args` carries what an action needs (text, index, or expected_title for `goal.edit`). */
  control(action: ControlAction, args?: { text?: string; index?: number; expected_title?: string }): Promise<string>
  /** Makes a new conversation holding everything up to and including `row` (`session.mutate` branch, `through_message_id`), leaves the original as it is and opens the new one the way a click on its row does. Answers its id. Only for a `branchable` row, only while idle. */
  branch(row: Row): Promise<{ child: string; text: string }>
  answerBatch(requestId: string, result: { answers?: Record<string, string | null> | null; outcome?: 'submitted' | 'cancelled' }): Promise<void>
  answerServerPrompt(requestId: string, value: string): Promise<void>
  discardWarm(): void
  setModel(model: string, provider: string, confirm?: string): Promise<void>; setEffort(effort: string): Promise<void>
  detach(index: number): void
  attach(files: PickedAttachment[]): Promise<void>; attachBlob(name: string, base64: string, size: number): Promise<void>
}

// Custom error fields survive neither IPC nor the context bridge, so main sends them as JSON inside the message.
export function parseGatewayError(error: unknown): Error {
  const text = String((error as Error)?.message ?? error)
  const at = text.indexOf('{"gw":')
  if (at < 0) return error instanceof Error ? error : new Error(text)
  try {
    const parsed = JSON.parse(text.slice(at)).gw
    return Object.assign(new Error(parsed.message), { code: parsed.code, data: parsed.data })
  } catch {
    return new Error(text)
  }
}
const request = async <T = any>(method: string, params: Record<string, unknown>): Promise<T> => {
  try { return await window.gw.request<T>(method, params) } catch (error) { throw parseGatewayError(error) }
}
const PAGE = 200
export type ChatRole = 'main' | 'pane'
/** Which store holds each session open. A session is open in one store at a time: a second store opening it would attach it a second time, and the first to let go would cut the other's feed. */
const holders = new Map<string, object>()
/** A refusal of `session.control` in words: Hermes's own detail where it gives one (`goal_not_active`, `unsupported_command`), else the common reasons. */
const refusedControl = (error: unknown): Error => {
  const data = (error as { data?: { reason?: string; detail?: string } })?.data
  if (data?.reason === 'not_found') return new Error('Hermes no longer holds this conversation open, so its goal and loop cannot be changed from here. Send a message to bring it back, then try again.')
  return data?.detail ? new Error(data.detail) : explain(error)
}
/** Commands handled natively by Workstation (the gateway refuses them via `slash.exec` from a viewer, and Desktop runs them locally too). */
export const OWN_SLASH_NAMES: ReadonlySet<string> = new Set(['undo', 'retry', 'steer', 's', 'queue', 'q', 'compact', 'compress', 'new', 'clear', 'reset'])
const OWN_SLASH = new RegExp(`^\\/(${[...OWN_SLASH_NAMES].join('|')})(?:\\s+([\\s\\S]*))?$`, 'i')
/** What a failed typed slash command says. */
export const slashFailure = (text: string, message: string): string => `${text.split(' ')[0]} failed: ${message}`
// What this window sent behind a running reply is kept per conversation in `queue.ts` (`sentIn`): the store is emptied when a
// conversation is left, and the waiting messages must still be this window's when it is opened again.
const STALE_QUESTION = 'That question is no longer open: the connection dropped. Hermes will ask again if it still needs the answer.'
const transcript = (id: string, cursor?: string | null) =>
  request<{ rows: Row[]; next_cursor?: string | null }>('session.transcript', { session_id: id, limit: PAGE, order: 'latest', ...(cursor ? { cursor } : {}) })
const detach = (sessionId: string | null, subscriptionId: string | null) => {
  if (sessionId && subscriptionId) void request('session.detach', { session_id: sessionId, subscription_id: subscriptionId }).catch(() => {})
}

// A plugin card seen live has no `row_id`; the stored page is authoritative for one it already holds (Desktop: `withoutStoredPluginCards`).
const cardId = (r: Row) => (r.display_metadata?.plugin_card ? JSON.stringify([r.display_metadata.plugin_card.plugin_id, r.display_metadata.plugin_card.card_id]) : '')
const withoutStoredCards = (live: Row[], stored: Row[]): Row[] => { const have = new Set(stored.map(cardId)); return live.filter(r => r.row_id !== undefined || !cardId(r) || !have.has(cardId(r))) }

// The newest page replaces what is on screen, but rows already loaded from further back stay, and so do live cards, review reports, and notice rows the stored page does not hold.
export function mergeLatest(state: { rows: Row[]; olderCursor: string | null }, page: { rows: Row[]; next_cursor?: string | null }): { rows: Row[]; olderCursor: string | null } {
  const first = page.rows[0]?.row_id
  const older = first === undefined ? [] : state.rows.filter(r => r.row_id !== undefined && r.row_id < first)
  const cards = withoutStoredCards(state.rows.filter(r => r.row_id === undefined && cardId(r)), page.rows)
  const extras = state.rows.filter(r => r.row_id === undefined && (r.role === 'review' || r.role === 'notice'))
  return older.length
    ? { rows: [...older, ...page.rows, ...cards, ...extras], olderCursor: state.olderCursor }
    : { rows: [...page.rows, ...cards, ...extras], olderCursor: page.next_cursor ?? null }
}

interface TabSnapshot {
  rows: Row[]
  olderCursor: string | null
  cost: number | null
  costBreakdown: SessionCostBreakdown | null
  storedFiles: StoredSessionFiles
  standing: Standing | null
  attachments: Attachment[]
  turn: TurnState
  revision: number | null
  generation: number | null
  watched: number | undefined
  stale: boolean
}
/** Cap on cached right-panel inactive session snapshots and per-session rows kept in RAM (`PAGE = 200`). */
export const MAX_TAB_CACHE = 4
export const MAX_CACHED_ROWS = PAGE
/** Only retain inline data-URL thumbnails when no on-disk staged path exists or the base64 payload is tiny (<48 KB). */
export const INLINE_THUMB_MAX_CHARS = 65_536

/** In-memory cache of sessions open as tabs in the right-hand SessionTabs strip (rev 73). Never written to disk/localStorage;
 *  bounded by LRU (`MAX_TAB_CACHE`) and row count (`MAX_CACHED_ROWS`); entries are evicted immediately when a tab is closed,
 *  dropped from SessionTabs, moved to a canvas chat pane, or on reconnect. */
const tabCache = new Map<string, TabSnapshot>()
/** Lightweight per-session composer attachment metadata kept independently of `tabCache` LRU/row eviction so staged server-side
 *  images never vanish from the UI chip strip when switching back to a session whose transcript snapshot was evicted. */
const stagedAttachments = new Map<string, Attachment[]>()
useOpenTabs.subscribe(state => {
  const open = new Set(state.ids)
  for (const id of [...tabCache.keys()]) if (!open.has(id)) tabCache.delete(id)
  for (const id of [...stagedAttachments.keys()]) if (!open.has(id)) stagedAttachments.delete(id)
})
/** Clears cached right-panel session snapshots (tests / reconnect). */
export function clearSessionTabCache(): void { tabCache.clear(); stagedAttachments.clear() }
/** Current cached snapshot count (tests / diagnostics). */
export function sessionTabCacheSize(): number { return tabCache.size }

export const createChat = (role: ChatRole = 'main', moveTo?: (child: string) => void) => create<ChatState>((set, get) => {
  // A pane (a conversation open beside the right column, in the canvas) never touches what belongs to the window: the sidebar's
  // selection, the globe, the canvas in view, the session's cost for Session metrics, a new session (its conversation always exists).
  const pane = role === 'pane'
  const self = {}
  let costTimer: ReturnType<typeof setTimeout> | null = null
  const clearCostTimer = () => { if (costTimer) { clearTimeout(costTimer); costTimer = null } }
  let costSeq = 0
  const refreshCost = (id: string) => {
    if (pane || get().sessionId !== id) return
    const seq = ++costSeq
    const readBreakdown = window.shell?.sessionCostBreakdown
    if (typeof readBreakdown === 'function') {
      void readBreakdown(id).then(costBreakdown => {
        if (seq === costSeq && get().sessionId === id) set({ cost: costBreakdown?.total ?? null, costBreakdown })
      }).catch(() => {})
      return
    }
    void window.shell?.sessionCost?.(id).then(cost => {
      if (seq === costSeq && get().sessionId === id) set({ cost, costBreakdown: null })
    }).catch(() => {})
  }
  // Coalesce bursts without starving the display when usage events keep arriving.
  const scheduleCostRefresh = (id: string, delayMs = 450) => {
    if (pane || costTimer) return
    costTimer = setTimeout(() => { costTimer = null; if (get().sessionId === id) refreshCost(id) }, delayMs)
  }
  const refreshFiles = (id: string) => {
    const read = window.shell?.sessionFiles
    if (!read) return
    void read(id).then(storedFiles => { if (get().sessionId === id && storedFiles) set({ storedFiles }) }).catch(() => {})
  }

  // Attaching (session.resume) fires the gateway's session-open plugin hooks, so it happens only to watch a live turn or to write.
  let attaching: { id: string; done: Promise<void> } | null = null
  function attachNow(id: string, force = false): Promise<void> {
    if (get().sessionId !== id || (get().subscriptionId && !force)) return Promise.resolve()
    if (attaching?.id === id) return attaching.done
    const done = (async () => {
      const resumed = await request('session.resume', { session_id: id, omit_messages: true })
      // Another session was picked while this loaded. One connection holds one subscription per session, so it is let go only when no one else owns it now.
      if (get().sessionId !== id) { if (!holders.has(id) && !isWatched(id)) detach(id, resumed?.subscription_id ?? null); return }
      const seeded = seedTurn(resumed)
      // It was being watched from the session list: its orb and running tools carry on from where they were instead of starting over at "waiting".
      const handed = releaseWatch(id)
      const currentTurn = get().turn
      const keepRich = currentTurn.busy && seeded.busy && (currentTurn.steps.length > 0 || currentTurn.text.length > 0 || currentTurn.reasoning.length > 0)
      const live = keepRich
        ? {
            phase: currentTurn.phase, verb: currentTurn.verb, face: currentTurn.face, startedAt: currentTurn.startedAt,
            tools: currentTurn.tools, steps: currentTurn.steps, reasoning: currentTurn.reasoning, text: currentTurn.text, route: currentTurn.route
          }
        : handed?.busy && seeded.busy
          ? {
              phase: handed.phase, verb: handed.verb, face: handed.face, startedAt: handed.startedAt, tools: handed.tools, route: handed.route,
              ...(handed.tools.length ? { steps: handed.tools.map(t => ({ kind: 'tool' as const, id: t.id })) } : {})
            }
          : {}
      set(state => ({
        subscriptionId: resumed?.subscription_id ?? null, generation: resumed?.execution_generation ?? null, revision: resumed?.revision ?? null,
        // What waits behind a running turn (the snapshot's `pending`; the shared client also copies it to `info.pending_submissions`).
        queue: foldPending(id, state.queue, resumed?.pending ?? resumed?.info?.pending_submissions).queue,
        // An idle session's snapshot carries no context figures; the ones read from its stats stay.
        // The sub-agents heard of so far stay, with what each has done: the snapshot says nothing of them. They come from the
        // watcher when the session was being watched, otherwise from this conversation itself (a re-attach after a reconnect).
        // A clarify batch or secret prompt arrives as a server request before this reply resolves; the snapshot does not list it.
        // A first message is on its way (the orb is already waiting): an idle snapshot must not take that back, or a second Enter would not wait behind it.
        turn: { ...seeded, ...live, ...(committed && state.turn.busy && !seeded.busy ? { busy: true, phase: 'waiting' as const, startedAt: state.turn.startedAt } : {}), prompt: seeded.prompt ?? heldRequest(state.turn.prompt) ?? heldRequest(handed?.prompt), subs: handed?.subs.length ? handed.subs : state.turn.subs, model: seeded.model ?? state.turn.model, provider: seeded.provider ?? state.turn.provider, effort: seeded.effort ?? state.turn.effort, usage: seeded.usage?.context_max ? seeded.usage : { ...(state.turn.usage ?? {}), ...(seeded.usage ?? {}) } }
      }))
      // The snapshot says nothing of goals and loops: ask for them now that Hermes holds the conversation for us, after the call that needed the attach.
      setTimeout(() => void readStanding(id), 0)
    })().finally(() => { if (attaching?.id === id) attaching = null })
    attaching = { id, done }
    return done
  }

  const rowOf = (id: string) => useSessions.getState().rows.find(row => row.session_id === id)
  // Check `useWatch` too: a session whose turn is running before `session.list` refreshes (or beyond the 200-row cap) must never be detached on return.
  const watchedBusy = (id: string) => Boolean(useWatch.getState().turns[id]?.busy)
  // The open session's message count when its transcript was last read, to notice messages written in another client.
  let watched: number | undefined

  // A session that is only being read shows its model and figures from read-only calls.
  function seedIdle(id: string) {
    const model = rowOf(id)?.model
    if (model) set(state => ({ turn: { ...state.turn, model: state.turn.model ?? model } }))
    // The gateway reports usage only for sessions it holds live; a stored one is read from Hermes's ledger, like its cost.
    // Deferred: opening a session must not queue three gateway calls before the transcript paints.
    setTimeout(() => void window.shell.sessionFigures(id).then(({ provider, ...figures }) => {
      if (get().sessionId !== id || get().subscriptionId) return
      set(state => ({ turn: { ...state.turn, provider: state.turn.provider ?? provider ?? null, usage: { ...(state.turn.usage ?? {}), ...figures } } }))
    }).catch(() => {}), 900)
  }

  const discard = (id: string, revision: unknown, generation: unknown) =>
    void request('session.mutate', { session_id: id, request_id: crypto.randomUUID(), expected_revision: revision, expected_generation: generation, operation: 'delete', payload: {} }).catch(() => {})

  // Sending, attaching, changing the model and the first keystroke all need a session: the first of them creates it, and the
  // rest wait for that same one. Creating takes the gateway three to five seconds (it builds the agent: plugins, tools), which
  // is why it starts at the first keystroke and not at Enter.
  let creating: Promise<string> | null = null
  let moves = 0 // every change of conversation, so a create that ends after the user moved on knows it
  let committed = false // a message is waiting for the session: it must be made even if the user has looked elsewhere meanwhile
  let modelSeq = 0
  let effortSeq = 0
  let createdMeta: { id: string; revision: number | null; generation: number | null; model: string | null; provider: string | null; effort: string | null } | null = null
  // Pending model/effort switches (including picks made while `session.create` was in flight) that `send` waits for before submitting.
  const routeOps = new Set<{ id: string | null; done: Promise<unknown> }>()
  const trackRoute = <T>(id: string | null, run: Promise<T>): Promise<T> => {
    const entry = { id, done: run.then(() => {}, () => {}) }
    routeOps.add(entry)
    void entry.done.finally(() => routeOps.delete(entry))
    return run
  }
  const flushRoutes = async (id: string) => {
    const wait = [...routeOps].filter(op => op.id === null || op.id === id)
    if (wait.length) await Promise.all(wait.map(op => op.done))
  }
  async function ensureSession(): Promise<string> {
    const existing = get().sessionId
    if (existing) { await attachNow(existing); return existing }
    if (pane) throw new Error('This conversation is not open.') // a pane always shows an existing session: it never makes one
    if (creating) return creating
    const at = moves
    const sentDraft = { ...get().draft }
    creating = (async () => {
      // Same launch policy as native Desktop (main sets source gui). No title: a title is an identity on create.
      const created = await request('session.create', { ...(sentDraft.model ? { model: sentDraft.model, provider: sentDraft.provider } : {}), ...(sentDraft.effort ? { reasoning: sentDraft.effort } : {}) })
      const id = created.session_id as string
      const seeded = seedTurn(created)
      createdMeta = { id, revision: created.revision ?? null, generation: created.execution_generation ?? null, model: seeded.model, provider: seeded.provider, effort: seeded.effort }
      if (moves !== at) {
        if (!committed) {
          // Made for a conversation the user has already left without sending anything: it would only be an empty row in the list.
          discard(id, created.revision, created.execution_generation)
          throw new Error('the new session was no longer wanted')
        }
        // The user sent a message and immediately clicked another session while this one was still initializing (A12):
        // return the new session id so the prompt submits there, WITHOUT clobbering the session now on screen.
        // But when the screen shows the new conversation again (no session yet), this session is its own: adopt it below.
        if (get().sessionId !== null) return id
      }
      // Keep the optimistic wait: a fresh session reports `running: false` until the gateway admits the prompt, and adopting that
      // snapshot would flip the orb back to Ready for the four or five seconds admission takes.
      // Also preserve any model/effort picked while `session.create` was in flight so the dropdown never flashes back while its queued mutate runs.
      const waiting = get().turn
      const liveDraft = get().draft
      const keepModel = Boolean(liveDraft.model && (liveDraft.model !== sentDraft.model || liveDraft.provider !== sentDraft.provider))
      const keepEffort = Boolean(liveDraft.effort && liveDraft.effort !== sentDraft.effort)
      set({
        sessionId: id, subscriptionId: created.subscription_id ?? null, generation: created.execution_generation ?? null, revision: created.revision ?? null, draft: {},
        rows: get().rows,
        turn: {
          ...seeded,
          ...(keepModel ? { model: liveDraft.model ?? seeded.model, provider: liveDraft.provider ?? seeded.provider } : {}),
          ...(keepEffort ? { effort: liveDraft.effort ?? seeded.effort } : {}),
          busy: waiting.busy, phase: waiting.busy ? 'waiting' : 'idle', startedAt: waiting.startedAt
        },
        error: null, cost: null, costBreakdown: null, warm: id
      })
      useSessions.getState().select(id)
      holders.set(id, self)
      return id
    })().finally(() => { creating = null })
    return creating
  }

  // Model and effort are revision-fenced mutations of this one session; a conflict carries the fresh fences, so retry once.
  async function mutate(operation: string, payload: Record<string, unknown>, target?: { id: string; revision: number | null; generation: number | null }) {
    const id = target?.id ?? await ensureSession()
    // Fences are kept here too: a switch of conversation during the call must neither write them into the other conversation nor read its fences.
    let revision = get().sessionId === id ? get().revision : (target?.revision ?? null)
    let generation = get().sessionId === id ? get().generation : (target?.generation ?? null)
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const out = await request('session.mutate', { session_id: id, request_id: crypto.randomUUID(), expected_revision: revision, expected_generation: generation, operation, payload })
        revision = out?.revision ?? revision; generation = out?.execution_generation ?? generation
        if (get().sessionId === id) set({ revision, generation })
        return out
      } catch (error) {
        const data = (error as any)?.data
        const conflict = data?.reason === 'revision_conflict' || data?.reason === 'stale_generation'
        if (!conflict || attempt === 1) throw error
        revision = data.revision ?? revision; generation = data.execution_generation ?? generation
        if (get().sessionId === id) set({ revision, generation })
      }
    }
  }

  const note = (text: string, noticeKey?: string) => set(state => {
    const nextRow: Row = { role: 'notice', text, timestamp: Date.now() / 1000, ...(noticeKey ? { noticeKey } : {}) }
    if (noticeKey && state.rows.some(r => r.role === 'notice' && r.noticeKey === noticeKey)) {
      return { rows: state.rows.map(r => (r.role === 'notice' && r.noticeKey === noticeKey ? nextRow : r)) }
    }
    return { rows: [...state.rows, nextRow] }
  })
  // A message made in this window: stamped now, and known by its `submission_id` until the turn's receipt gives it a stored id.
  const userRow = (text: string, key: string, images?: string[], files?: string[], thumbs?: Record<string, string>): Row => ({
    role: 'user', text, timestamp: Date.now() / 1000, submission_id: key,
    ...(images && images.length ? { images } : {}),
    ...(files && files.length ? { files } : {}),
    ...(thumbs && Object.keys(thumbs).length ? { thumbs } : {})
  })
  const pendingThumbs = (list: Attachment[]): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const a of list) if (a.image && a.path && a.thumb) out[a.path] = a.thumb
    return out
  }
  const refPath = (ref: string): string => {
    const trimmed = ref.trim()
    if (!/^@(?:file|image):/i.test(trimmed)) return ''
    return trimmed.replace(/^@(?:file|image):/i, '').replace(/:\d+(?:-\d+)?$/, '').replace(/^`([^`]+)`$/, '$1').replace(/^"([^"]+)"$/, '$1').replace(/^'([^']+)'$/, '$1').trim()
  }
  const pendingFilePaths = (list: Attachment[], refs?: string[]): string[] => {
    if (refs) return refs.map(refPath).filter(Boolean)
    return list.filter(a => !a.image && !a.refText?.startsWith('@folder:')).map(a => a.path || (a.refText ? refPath(a.refText) : '')).filter(Boolean)
  }
  // A text typed to be sent from here carries the Workstation tag, unless it already has one (a stored message sent again).
  const withTag = (text: string) => (hasWorkstationTag(text) || !tagBuilder ? text : text + tagBuilder())

  // Hermes's pending list into the queue. A waiting message is shown in the queue only; when its turn starts it gets
  // its bubble here, once (a message sent straight from this window already has one).
  function foldPending(id: string, queue: QueueEntry[], pending: unknown, shown?: ReadonlySet<string>) {
    const sent = sentIn(id)
    const next = applyPending(queue, pending, shown, sent)
    // Hermes's list is the whole truth: what it no longer names (started, taken back, cancelled) is forgotten, except a send still on its way.
    if (Array.isArray(pending)) {
      const gone = [...sent.keys()].filter(key => !next.queue.some(e => e.id === key))
      for (const key of gone) sent.delete(key)
      if (gone.length) saveSent()
    }
    return next
  }
  function takePending(pending: unknown) {
    const { queue, rows, sessionId } = get()
    if (!sessionId) return
    const shown = new Set(rows.map(row => row.submission_id).filter((id): id is string => Boolean(id)))
    const next = foldPending(sessionId, queue, pending, shown)
    const begun = next.started.filter(e => !shown.has(e.id))
    set(state => ({ queue: next.queue, rows: begun.length ? [...state.rows, ...begun.map(e => userRow(e.text, e.id, e.images?.map(i => i.path), e.refs?.map(refPath).filter(Boolean)))] : state.rows }))
    for (const e of begun) heldStep(e.id, null)
  }
  const unqueue = (id: string) => set(state => ({ queue: state.queue.filter(e => e.id !== id) }))
  const saveHeld = () => { const id = get().sessionId; if (id) keepHeld(id, get().queue) }
  // Standing work (goal, loop, heartbeat). Every event and every action's answer bumps `standingSeq`, so a read that began before
  // them cannot land over newer state; a change of conversation bumps it too.
  let standingSeq = 0
  const takeStanding = (raw: unknown) => {
    const next = parseStanding(raw)
    if (!next) return
    standingSeq += 1
    set({ standing: next })
  }
  // Hermes answers `session.control.read` only for a conversation it holds live (`not_found` otherwise): that is not a failure, there is just nothing to show.
  async function readStanding(id: string) {
    const at = standingSeq
    try {
      const out = await request('session.control.read', { session_id: id })
      const next = parseStanding(out?.control)
      if (next && get().sessionId === id && standingSeq === at) set({ standing: next })
    } catch { /* nothing held live, or no controls */ }
  }
  // A correction of the running turn: `session.steer` joins it at its next step, `session.redirect` stops it and goes on
  // with the text. Both answer `queued` or `redirected` when the turn has it, `rejected` otherwise (`delivered: false`
  // when nothing saw it, so it is safe to send as a message; a plain `rejected` may have been delivered: never resend).
  async function correct(verb: 'steer' | 'redirect', text: string): Promise<'steered' | 'undelivered' | 'rejected'> {
    const { sessionId, generation, turn } = get()
    const body = text.trim()
    if (!sessionId || !turn.busy || generation === null) throw new Error('No reply is running, so there is nothing to correct. Send it as a message.')
    if (!body) throw new Error('There is nothing to send.')
    let out: any
    try { out = await request(`session.${verb}`, { session_id: sessionId, text: body, execution_generation: generation }) } catch (error) { throw explain(error) }
    if (out?.status !== 'queued' && out?.status !== 'redirected') return out?.delivered === false ? 'undelivered' : 'rejected'
    if (get().sessionId === sessionId) set(state => ({ turn: { ...state.turn, steps: [...state.turn.steps, { kind: 'user', text: body, status: verb === 'steer' ? 'steered' : 'redirected', key: crypto.randomUUID(), at: Date.now() / 1000 }] } }))
    return 'steered'
  }
  // The held message of the live turn that stands for a queue entry: changed, or taken away with `null`.
  const heldStep = (id: string, change: Partial<{ text: string; status: HeldStatus; key: string }> | null) =>
    set(state => ({ turn: { ...state.turn, steps: state.turn.steps.flatMap((step): Step[] => (step.kind === 'user' && step.key === id ? (change ? [{ ...step, ...change }] : []) : [step])) } }))

  // A rewind, a retry and a compression need the conversation still: Hermes refuses them with a turn running or a message waiting.
  function idle(): string {
    const { sessionId, turn, queue } = get()
    if (!sessionId) throw new Error('Open a conversation first.')
    if (turn.busy) throw new Error('A reply is still running. Stop it first.')
    if (waitsAtHermes(queue)) throw new Error('Messages are waiting behind the reply. Send or remove them first.')
    return sessionId
  }
  const saved = (row: Row) => {
    if (!rewindable(row)) throw new Error('This message has no saved copy yet. It can be used once its reply has finished, or after the conversation is opened again.')
  }
  // Reads the conversation again and puts it on screen exactly as stored.
  async function reload(id: string) {
    const page = await transcript(id)
    if (get().sessionId === id) set({ rows: page.rows, olderCursor: page.next_cursor ?? null })
    refreshCost(id)
    refreshFiles(id)
  }
  // `rewind` takes back the user row `target_message_id` and everything after it (gateway: persistence/authority `_rewind`).
  const cut = async (row: Row) => { try { return await mutate('rewind', { target_message_id: row.row_id }) } catch (error) { throw explain(error) } }

  async function submit(id: string, text: string, shown = text, optimistic = true, held = false, own: { key?: string; voiceTurn?: boolean; plain?: boolean; images?: Array<{ path: string; mime: string }>; refs?: string[] } = {}): Promise<any> {
    // Every prompt passes through here: the globe lets go of the last turn's trace now, not when the reply starts. A message
    // sent into a running turn is part of that turn, so its trace stays.
    if (!held && !pane && get().sessionId === id) useGraphActivity.getState().beginTurn()
    const key = own.key ?? crypto.randomUUID()
    // `plain`: a rewind's resend (or a send that already snapshotted attachments pre-await) never takes what is waiting in another session's message field.
    const pending = own.plain ? [] : get().attachments
    const images = own.images ?? pending.filter(a => a.image && a.path).map(a => ({ path: a.path, mime: a.mime ?? 'image/png' }))
    const files = pendingFilePaths(pending, own.refs)
    const thumbs = pendingThumbs(pending)
    // A held message's references come with it; one its text already holds (Hermes's list gives the whole body back) is not added twice.
    // Place `@file:`/`@folder:` refs BEFORE any trailing `[workstation-ui: ...]` tag so the hidden tag stays at the end.
    const refs = (own.refs ?? pending.filter(a => !a.image && a.refText).map(a => a.refText as string)).filter(ref => !text.includes(ref))
    const body = appendRefsBeforeTag(text, refs)
    // Added to the screen here (optimistic) or by the caller under `own.key`: only then is there a row and an orb to take back on a failure.
    const added = optimistic || own.key !== undefined
    // Optimistic on both ends: the bubble appears at once, and the orb and timer start before the gateway admits the turn
    // (a new session takes about four seconds to admit), so nothing looks stuck while the agent is being set up.
    if (optimistic) {
      if (get().sessionId === id) set(state => ({
        rows: [...state.rows, userRow(shown, key, images.map(i => i.path).filter((p): p is string => Boolean(p)), files, thumbs)], error: null, attachments: [],
        turn: { ...state.turn, busy: true, reviewing: false, phase: state.turn.busy ? state.turn.phase : 'waiting', startedAt: state.turn.startedAt ?? Date.now() }
      }))
    } else if (get().sessionId === id) {
      set(own.plain ? { error: null } : { error: null, attachments: [] })
    }
    try {
      // The gateway refuses a submit without its own id; Desktop stamps a UUID the same way.
      // An attached image reaches the model only when its staged path rides on the submit.
      // A held message (`queued`) always waits for the turn to end: the steer is its own, explicit call.
      return await request('prompt.submit', { session_id: id, text: body, submission_id: key, ...(own.voiceTurn ? { voice_turn: true } : {}), ...(held ? { queued: true } : {}), ...(images.length ? { attachments: images } : {}) })
    } catch (error) {
      // Another conversation is on screen now: its rows, orb and message field are not this failure's to touch.
      if (get().sessionId !== id) throw error
      const restore = own.plain ? {} : { attachments: pending }
      set(state => (held ? { error: `Message not sent: ${(error as Error).message}`, ...restore }
        : { rows: added ? state.rows.filter(row => row.submission_id !== key) : state.rows, error: `Message not sent: ${(error as Error).message}`, ...restore, ...(added ? { turn: { ...state.turn, busy: false, phase: 'idle' as const, startedAt: null } } : {}) }))
      throw error
    }
  }

  // A message that waits behind the running turn: its line in the turn, its entry in the queue, and how Hermes took it.
  // A function of its own because Resume sends several at once: the second must wait behind the first even in the
  // instant before Hermes says the first has started (seen live: it went out as a second turn and showed as a bubble).
  // Sends still on their way: Stop waits for them, or one would land as a queued admission after its sweep and start by itself.
  const sending = new Set<Promise<unknown>>()
  function sendBehind(text: string, carry?: { images?: Array<{ path: string; mime: string }>; media?: string[]; refs?: string[] }, voiceTurn?: boolean): Promise<void> {
    const run = sendBehindNow(text, carry, voiceTurn), tracked = run.catch(() => {})
    sending.add(tracked)
    void tracked.then(() => sending.delete(tracked))
    return run
  }
  async function sendBehindNow(text: string, carry?: { images?: Array<{ path: string; mime: string }>; media?: string[]; refs?: string[] }, voiceTurn?: boolean): Promise<void> {
    const key = crypto.randomUUID()
    const steps = (change: (steps: Step[]) => Step[]) => set(state => ({ turn: { ...state.turn, steps: change(state.turn.steps) } }))
    const pendingList = carry ? [] : get().attachments
    const carried = carry?.images ?? pendingList.filter(a => a.image && a.path).map(a => ({ path: a.path as string, mime: a.mime ?? 'image/png' }))
    const carriedMedia = carry?.media ?? pendingList.filter(a => a.media && a.path).map(a => a.path as string)
    const carriedFiles = pendingFilePaths(pendingList, carry?.refs)
    const carriedThumbs = pendingThumbs(pendingList)
    if (!carry && pendingList.length) set({ attachments: [] })
    steps(list => [...list, {
      kind: 'user', text, status: 'sending', key, at: Date.now() / 1000,
      ...(carried.length ? { images: carried.map(i => i.path) } : {}),
      ...(carriedFiles.length ? { files: carriedFiles } : {}),
      ...(Object.keys(carriedThumbs).length ? { thumbs: carriedThumbs } : {})
    }])
    // The references ride in the text sent, but only the entry can say them again when Stop holds it or a move needs it.
    const refs = (carry?.refs ?? pendingList.filter(a => !a.image && a.refText).map(a => a.refText as string)).filter(ref => !text.includes(ref))
    set(state => ({ queue: [...state.queue, { id: key, text, status: 'sending', canSteer: false, canReplace: false, local: true, ...(carried.length ? { images: carried } : {}), ...(carriedMedia.length ? { media: carriedMedia } : {}), ...(refs.length ? { refs } : {}) }] }))
    try {
      const id = await ensureSession()
      await flushRoutes(id)
      // Re-stage carried media clips when resuming a held message after Stop.
      if (carry?.media?.length) {
        for (const mp of carry.media) { try { await request('media.attach', { session_id: id, path: mp }) } catch { /* best-effort */ } }
      }
      sentIn(id).set(key, { ...(carried.length ? { images: carried } : {}), ...(carriedMedia.length ? { media: carriedMedia } : {}), ...(refs.length ? { refs } : {}) }) // this window's, also after a change of conversation
      saveSent()
      const out = await submit(id, text, text, false, true, { key, plain: true, images: carried, refs, voiceTurn })
      const status = typeof out?.status === 'string' ? out.status : undefined
      const held: HeldStatus = status === 'queued' || status === 'steered' || status === 'redirected' ? status : 'sent'
      if (get().sessionId === id) steps(list => list.map(step => (step.kind === 'user' && step.key === key ? { ...step, status: held } : step)))
      // Only a message Hermes queued waits in the queue, and there alone: its held line in the turn would become a
      // bubble when that turn ends, before the message has run (and stay if it is then removed).
      if (status === 'queued' && typeof out?.admission_id === 'string') {
        if (get().sessionId === id) {
          set(state => ({ queue: state.queue.map(e => (e.id === key ? { ...e, status: 'queued', admissionId: out.admission_id } : e)) }))
          heldStep(key, null)
        }
      } else if (get().sessionId === id) {
        unqueue(key)
      }
    } catch (error) {
      if (!carry && pendingList.length) set({ attachments: pendingList })
      steps(list => list.filter(step => !(step.kind === 'user' && step.key === key)))
      unqueue(key)
      throw error
    }
  }

  // A slash command is resolved by the gateway: it either runs and prints, or expands into the message to send.
  async function runSlash(id: string, command: string, depth = 0): Promise<void> {
    const out = await request('slash.exec', { session_id: id, command })
    if (get().sessionId !== id) return // another conversation is on screen now: never land notices or follow-ups there
    if (out?.notice) note(String(out.notice))
    if (out?.type === 'alias' && out.target && depth < 3) return runSlash(id, `/${String(out.target).replace(/^\//, '')}`, depth + 1)
    if (out?.type === 'send' || out?.type === 'skill') {
      if (!out.message) return note(`${command}: nothing to send`)
      const tagged = String(out.message) + (tagBuilder ? tagBuilder() : '')
      await submit(id, tagged, command)
      return
    }
    note(String(out?.output ?? out?.message ?? `${command}: done`))
  }

  // The gateway refuses typed /undo, /retry, /steer (/s), /queue (/q), /compact, /compress, /new, /clear and /reset from a viewer; run them natively as Desktop does.
  async function ownCommand(name: string, arg: string): Promise<void> {
    if (name === 'retry') return get().retry() // the last message of the user's, run again from where it was
    if (name === 'new' || name === 'clear' || name === 'reset') {
      if (pane) return note('Close this tab or start a new conversation in the right column.')
      useSessions.getState().select(null)
      await get().open(null)
      return
    }
    if (name === 'compact' || name === 'compress') {
      const at = get().sessionId
      const out = await get().compress(arg)
      if (get().sessionId === at) note([out.headline, out.detail].filter(Boolean).join('\n'))
      return
    }
    if (name === 'undo') {
      const back = arg ? Number(arg) : 1
      if (!/^[1-9]\d*$/.test(arg || '1')) return note('Usage: /undo [N] takes back your last N messages with everything after them and puts the last one back in the message field.')
      const mine = get().rows.filter(row => row.role === 'user' && !row.display_kind)
      const target = mine[mine.length - back]
      if (!target) return note('There is nothing to undo.')
      const out = await get().rewind(target)
      if (out.text) window.dispatchEvent(new CustomEvent('hw:compose', { detail: out.text })) // as the Rewind button does: nothing typed is lost
      return note('Undone: that message and everything after it is gone from the conversation. Its text is back in the message field.')
    }
    const isSteer = name === 'steer' || name === 's'
    if (!arg) return note(isSteer ? 'Usage: /steer <text> adds the text to the running reply at its next step.' : 'Usage: /queue <text> sends the text when the running reply ends, or at once when none runs.')
    if (isSteer && get().sessionId && get().turn.busy) {
      const took = await get().steer(arg)
      if (took === 'steered') return
      if (took === 'rejected') throw new Error('Hermes refused the steer. /queue sends it when the reply ends.')
    }
    // /queue, a steer with no reply running, and a steer that no agent saw (the reply had just ended): the text goes as the next message.
    await get().send(withTag(arg))
  }

  return {
    sessionId: null, subscriptionId: null, rows: [], turn: EMPTY_TURN, generation: null, revision: null, cost: null, costBreakdown: null, storedFiles: EMPTY_STORED_FILES,
    loading: false, error: null, attachments: [], draft: {}, olderCursor: null, loadingOlder: false, warm: null, queue: [], busyMode: null, standing: null, standingBusy: null, suggestion: EMPTY_PROMPT_SUGGESTION,

    dismissSuggestion: () => set(state => ({ suggestion: dismissPromptSuggestion(state.suggestion) })),

    refreshCost,
    prepare: () => { if (!get().sessionId && !creating) void ensureSession().catch(() => {}) },

    open: async id => {
      const previous = get()
      if (previous.sessionId === id) return
      if (id && holders.get(id) && holders.get(id) !== self) { set({ error: 'That conversation is already open somewhere else in this window.' }); return }
      moves += 1
      clearCostTimer()
      costSeq++
      // Rev 73+: keep recently visited SessionTabs warm in RAM (capped by LRU & row limit) so tabbing stays instant
      // without pinning scrolled-back mega-transcripts or base64 image buffers indefinitely.
      const openTabIds = useOpenTabs.getState().ids
      if (!pane && previous.sessionId && previous.sessionId !== previous.warm && openTabIds.includes(previous.sessionId)) {
        // Strip inline base64 thumbs only when an on-disk path exists (so unstaged images keep their preview) and retain
        // staged attachment metadata independently of `tabCache` eviction so composer chips never desync from server-staged files.
        const compactAttachments = previous.attachments.map(a => (a.thumb && a.path ? { ...a, thumb: undefined } : a))
        if (compactAttachments.length > 0) stagedAttachments.set(previous.sessionId, compactAttachments)
        else stagedAttachments.delete(previous.sessionId)
        if (!previous.loading && !previous.error && previous.rows.length <= MAX_CACHED_ROWS) {
          const compactRows = previous.rows.map(r => (r.thumbs ? { ...r, thumbs: undefined } : r))
          tabCache.delete(previous.sessionId)
          tabCache.set(previous.sessionId, {
            rows: compactRows,
            olderCursor: previous.olderCursor,
            cost: previous.cost,
            costBreakdown: previous.costBreakdown,
            storedFiles: previous.storedFiles,
            standing: previous.standing,
            attachments: compactAttachments,
            turn: previous.turn,
            revision: previous.revision,
            generation: previous.generation,
            watched: rowOf(previous.sessionId)?.message_count ?? watched,
            stale: false
          })
          while (tabCache.size > MAX_TAB_CACHE) {
            const oldest = tabCache.keys().next().value
            if (oldest !== undefined) tabCache.delete(oldest)
          }
        }
      }
      // A session made ahead of a message that never came is deleted; one left in mid-turn, reviewing, or with live sub-agents is
      // watched on from the session list on the subscription it already has; any other is simply let go.
      if (previous.sessionId && previous.sessionId === previous.warm) discard(previous.sessionId, previous.revision, previous.generation)
      else if (previous.sessionId && previous.subscriptionId && (previous.turn.busy || previous.turn.reviewing || hasLiveSubs(previous.turn.subs))) adoptWatch(previous.sessionId, previous.subscriptionId, previous.turn)
      else detach(previous.sessionId, previous.subscriptionId)
      standingSeq += 1
      if (previous.sessionId && holders.get(previous.sessionId) === self) holders.delete(previous.sessionId)
      if (id) holders.set(id, self)
      if (pane) {
        if (id) { tabCache.delete(id); stagedAttachments.delete(id) } // a conversation opened in a canvas pane owns its live state there
        paneClosed(previous.sessionId)
        if (id) paneOpened(id)
      } // after adoptWatch above: the turn that goes on is the watch list's now

      const keptAttachments = !pane && id && openTabIds.includes(id) ? (stagedAttachments.get(id) ?? []) : []
      if (id && !pane) stagedAttachments.delete(id)
      const cached = !pane && id && openTabIds.includes(id) ? tabCache.get(id) : undefined
      if (cached && id) {
        tabCache.delete(id)
        watched = cached.watched
        set({
          warm: null, sessionId: id, subscriptionId: null, rows: cached.rows, turn: cached.turn, draft: {},
          generation: cached.generation, revision: cached.revision, error: null, loading: false,
          cost: cached.cost, costBreakdown: cached.costBreakdown, storedFiles: cached.storedFiles, attachments: keptAttachments.length ? keptAttachments : cached.attachments, olderCursor: cached.olderCursor,
          loadingOlder: false, queue: heldFor(id), standing: cached.standing, standingBusy: null, suggestion: EMPTY_PROMPT_SUGGESTION
        })
        const row = rowOf(id)
        const running = shouldAttach(row, 'select') || watchedBusy(id)
        const countChanged = row?.message_count !== undefined && cached.watched !== undefined && row.message_count !== cached.watched
        if (running) {
          void attachNow(id).catch(() => {})
        } else {
          const watchedSub = claimWatched(id)
          const liveSubs = Boolean(watchedSub && hasLiveSubs(watchedSub.turn.subs))
          const reviewing = Boolean(watchedSub?.turn.reviewing)
          const clearStaleBusy = cached.turn.busy
            ? { busy: false, phase: 'idle' as const, text: '', reasoning: '', wait: '', startedAt: null, face: '', verb: '', steps: [], tools: [], prompt: null, notice: null, noticeOp: null }
            : {}
          if (watchedSub?.subscription && (liveSubs || reviewing)) {
            set(state => ({
              subscriptionId: watchedSub.subscription,
              turn: { ...state.turn, ...clearStaleBusy, ...(liveSubs ? { subs: watchedSub.turn.subs } : {}), reviewing }
            }))
          } else {
            if (watchedSub?.subscription) detach(id, watchedSub.subscription)
            // Never keep a stale busy or reviewing cue when no live subscription can deliver completion events.
            if (cached.turn.busy || cached.turn.reviewing) {
              set(state => ({ turn: { ...state.turn, ...clearStaleBusy, reviewing: false } }))
            }
          }
        }
        // A tab cached while busy (or before session.list caught up) reconciles if no longer running and no live watched turn was reclaimed.
        const needsRefresh = cached.stale || countChanged || (cached.turn.busy && !running)
        // Background review or worker costs can change without a transcript change.
        refreshCost(id)
        if (needsRefresh) {
          // Silently reconcile new rows without blanking the transcript or showing "Loading conversation".
          void transcript(id).then(page => {
            if (get().sessionId !== id) return
            set(state => mergeLatest(state, page))
            watched = rowOf(id)?.message_count ?? watched
            refreshFiles(id)
            if (!get().subscriptionId) seedIdle(id)
            void readStanding(id)
          }).catch(() => {})
        }
        return
      }

      set({ warm: null, sessionId: id, subscriptionId: null, rows: [], turn: EMPTY_TURN, draft: {}, generation: null, revision: null, error: null, loading: Boolean(id), cost: null, costBreakdown: null, storedFiles: EMPTY_STORED_FILES, attachments: keptAttachments, olderCursor: null, loadingOlder: false, queue: id ? heldFor(id) : [], standing: null, standingBusy: null, suggestion: EMPTY_PROMPT_SUGGESTION })
      if (!id) return
      try {
        // Reading a conversation never attaches to it. The shell attaches only when a turn is running there, or when you write.
        const page = await transcript(id)
        if (get().sessionId !== id) return
        set({ rows: page.rows, loading: false, olderCursor: page.next_cursor ?? null })
        watched = rowOf(id)?.message_count
        refreshCost(id)
        refreshFiles(id)
        seedIdle(id)
        // Not an attach: a read of what Hermes holds live. A conversation it does not hold answers not_found and shows nothing.
        void readStanding(id)
        void useSessions.getState().refreshDelegated()
        if (shouldAttach(rowOf(id), 'select') || watchedBusy(id)) await attachNow(id)
        else {
          // If this window already held a subscription while background sub-agents or post-turn review kept running, take it back without calling session.resume.
          const watchedSub = claimWatched(id)
          const liveSubs = Boolean(watchedSub && hasLiveSubs(watchedSub.turn.subs))
          const reviewing = Boolean(watchedSub?.turn.reviewing)
          if (watchedSub?.subscription && (liveSubs || reviewing)) {
            set(state => ({
              subscriptionId: watchedSub.subscription,
              turn: { ...state.turn, ...(liveSubs ? { subs: watchedSub.turn.subs } : {}), reviewing }
            }))
          } else if (watchedSub?.subscription) {
            detach(id, watchedSub.subscription)
          }
        }
      } catch (error) {
        if (get().sessionId === id) set({ loading: false, error: String((error as Error).message) })
      }
    },

    onEvent: ev => {
      const { sessionId, turn } = get()
      // Hermes reclaimed an idle live session (broadcast, so no session_id of its own): the subscription is gone, and the next send must resume.
      if (ev.type === 'session.reclaimed') {
        const reclaimed = ev.payload?.session_id ?? ev.payload?.stored_session_id
        if (!pane && typeof reclaimed === 'string' && tabCache.has(reclaimed)) {
          const snap = tabCache.get(reclaimed)!
          snap.stale = true
          if (snap.turn.reviewing) snap.turn = { ...snap.turn, reviewing: false }
        }
        if (sessionId && (ev.payload?.session_id === sessionId || ev.payload?.stored_session_id === sessionId)) {
          set(state => ({ subscriptionId: null, ...(state.turn.reviewing ? { turn: { ...state.turn, reviewing: false } } : {}) }))
        }
        return
      }
      // Keyed notices (rate limits, credits recovery) carry an optional scope: 'session' clears only the emitting session, 'account' or absent clears across all live views.
      if (ev.type === 'notification.clear') {
        const key = typeof ev.payload?.key === 'string' ? ev.payload.key.trim() : ''
        const scope = ev.payload?.scope
        if (key && !pane) {
          for (const [cid, snap] of tabCache) {
            if (scope === 'session' && ev.session_id !== cid) continue
            if (snap.rows.some(r => r.role === 'notice' && r.noticeKey === key)) snap.rows = snap.rows.filter(r => !(r.role === 'notice' && r.noticeKey === key))
          }
        }
        const matches = scope === 'session' ? Boolean(sessionId && ev.session_id === sessionId) : true
        if (key && matches) set(state => (state.rows.some(r => r.role === 'notice' && r.noticeKey === key) ? { rows: state.rows.filter(r => !(r.role === 'notice' && r.noticeKey === key)) } : state))
        return
      }
      // Keep cached right-panel session tabs live while the user is looking at a sibling tab so returning mid-turn or after completion loses nothing.
      if (!pane && ev.session_id && ev.session_id !== sessionId) {
        const cached = tabCache.get(ev.session_id)
        if (!cached || queuedSettlement(ev)) return
        if (ev.type === 'session.control.update') { const next = parseStanding(ev.payload?.control); if (next) cached.standing = next; return }
        if (ev.type === 'review.summary') {
          const t = String(ev.payload?.text ?? '').trim()
          if (t) cached.rows = [...cached.rows, { role: 'review', text: t, timestamp: Date.now() / 1000 }]
          if (cached.turn.reviewing) cached.turn = { ...cached.turn, reviewing: false }
          return
        }
        if (ev.type === 'plugin.card') {
          const t = String(ev.payload?.text ?? '').trim(), plugin_id = ev.payload?.plugin_id, card_id = ev.payload?.card_id
          if (t && typeof plugin_id === 'string' && plugin_id && typeof card_id === 'string' && card_id && !cached.rows.some(r => cardId(r) === JSON.stringify([plugin_id, card_id]))) {
            cached.rows = [...cached.rows, { role: 'system', display_kind: 'plugin_card', text: t, display_metadata: { display_text: t, plugin_card: { plugin_id, card_id } }, timestamp: Date.now() / 1000 }]
          }
          return
        }
        if (ev.type === 'error') {
          const failedTools = cached.turn.tools.map(t => (t.status === 'running' ? { ...t, status: 'failed' as const } : t))
          const flushed = stepsToRows(cached.turn.steps, failedTools).map(row => ({ ...row, timestamp: row.timestamp ?? Date.now() / 1000 }))
          if (flushed.length) cached.rows = [...cached.rows, ...flushed]
          cached.turn = reduceTurn(cached.turn, ev)
          if (ev.execution_generation !== undefined) cached.generation = ev.execution_generation
          cached.stale = true
          return
        }
        let seen = ev
        if (ev.type === 'session.info') {
          const rev = ev.payload?.revision, gen = ev.payload?.execution_generation, known = cached.revision
          if (typeof rev === 'number' && typeof known === 'number' && rev < known) {
            seen = { ...ev, payload: { ...ev.payload, model: undefined, provider: undefined, reasoning_effort: undefined } }
          } else {
            if (typeof rev === 'number') cached.revision = rev
            if (typeof gen === 'number') cached.generation = gen
          }
        }
        cached.turn = reduceTurn(cached.turn, seen)
        if (ev.execution_generation !== undefined) cached.generation = ev.execution_generation
        if (ev.type === 'message.complete') {
          const kept = stepsToRows(cached.turn.steps, cached.turn.tools)
          const reply = typeof ev.payload?.text === 'string' ? ev.payload.text.trim() : ''
          const unshown = Boolean(reply) && !kept.some(row => row.role === 'assistant' && row.text) && (!kept.length || !ev.payload?.response_reused)
          const done: Row[] = unshown ? [...kept, { role: 'assistant', text: reply }] : kept
          const now = Date.now()
          const stamped = done.map(row => ({ ...row, timestamp: row.timestamp ?? now / 1000 }))
          const unsavedReason = typeof ev.payload?.unsaved === 'string' && ev.payload.unsaved.trim() ? ev.payload.unsaved.trim() : ''
          const unsavedRow: Row[] = unsavedReason ? [{ role: 'notice', text: `This reply could not be saved to disk (${unsavedReason}). Free space before continuing or it will be missing when you reopen the chat.`, timestamp: now / 1000 }] : []
          cached.rows = [...bindReceipt(cached.rows, ev.payload?.persisted_turn), ...bindReply(stamped, ev.payload?.persisted_turn), ...unsavedRow]
          cached.turn = { ...cached.turn, text: '', reasoning: '', tools: [], steps: [] }
          // Do not overwrite an unsaved reply on return with a stored transcript page that lacks it.
          if (!unsavedReason) cached.stale = true
        }
        return
      }
      if (!sessionId || ev.session_id !== sessionId) return
      // A waiting message that was cancelled or steered settles with a completion of its own: the running turn goes on.
      if (queuedSettlement(ev)) return
      if (PROMPT_SUGGESTION_FRAME_TYPES.has(ev.type)) {
        const nextSuggestion = trackPromptSuggestion(get().suggestion, ev)
        if (nextSuggestion !== get().suggestion) set({ suggestion: nextSuggestion })
        if (ev.type === 'prompt.suggestion') return
      }
      // Hermes publishes the goal, loop and heartbeat whole each time one changes (a verdict, a wakeup, a control used in any client).
      if (ev.type === 'session.control.update') return takeStanding(ev.payload?.control)
      if (ev.type === 'shell.unsupported_request') {
        const peerName = typeof ev.payload?.peerName === 'string' && ev.payload.peerName.trim() ? ev.payload.peerName.trim() : ''
        if (peerName) return note(`Hermes is waiting for an answer on ${peerName}. Answer this prompt directly on ${peerName} (install peerlink-control there to answer from Workstation).`)
        return note(`Hermes asked for something only a person can answer (${ev.payload?.method}). This window cannot show that prompt, so it was declined. Open this conversation in Hermes Desktop and ask again.`)
      }
      // What Hermes did by itself after the turn (its background review: a skill patched, a memory saved). It arrives once
      // the turn is over and is not part of the stored transcript, so it is kept as a row of its own while the conversation is open.
      if (ev.type === 'review.summary') {
        const text = String(ev.payload?.text ?? '').trim()
        set(state => ({
          ...(text ? { rows: [...state.rows, { role: 'review' as const, text, timestamp: Date.now() / 1000 }] } : {}),
          ...(state.turn.reviewing ? { turn: { ...state.turn, reviewing: false } } : {})
        }))
        scheduleCostRefresh(sessionId, 300)
        return
      }
      // A plugin's card (`ctx.post_card`): Hermes already stored the row, so a reload shows the same one; it is added once per plugin and card.
      if (ev.type === 'plugin.card') {
        const text = String(ev.payload?.text ?? '').trim(), plugin_id = ev.payload?.plugin_id, card_id = ev.payload?.card_id
        if (text && typeof plugin_id === 'string' && plugin_id && typeof card_id === 'string' && card_id) set(state => (state.rows.some(r => cardId(r) === JSON.stringify([plugin_id, card_id])) ? state : { rows: [...state.rows, { role: 'system', display_kind: 'plugin_card', text, display_metadata: { display_text: text, plugin_card: { plugin_id, card_id } }, timestamp: Date.now() / 1000 }] }))
        return
      }
      // Hermes's own notices that matter to the user (a goal or loop verdict, a warning such as a model switch that did not happen) say so once, as a notice row.
      if (ev.type === 'notification.show' || ev.type === 'status.update') {
        const said = noticeText(ev)
        const noticeKey = ev.type === 'notification.show' && typeof ev.payload?.key === 'string' && ev.payload.key.trim() ? ev.payload.key.trim() : undefined
        if (said && (noticeKey || get().rows[get().rows.length - 1]?.text !== said)) note(said, noticeKey)
        if (ev.type === 'notification.show') return
      }
      if (ev.type === 'error') {
        scheduleCostRefresh(sessionId)
        const { steps, tools } = turn
        const failedTools = tools.map(t => (t.status === 'running' ? { ...t, status: 'failed' as const } : t))
        const flushed = stepsToRows(steps, failedTools).map(row => ({ ...row, timestamp: row.timestamp ?? Date.now() / 1000 }))
        const nextTurn = reduceTurn(turn, ev)
        set(state => ({
          rows: flushed.length ? [...state.rows, ...flushed] : state.rows,
          turn: nextTurn,
          generation: ev.execution_generation ?? state.generation
        }))
        return
      }
      let seen = ev
      if (ev.type === 'session.info') {
        // Idle `session.info` carries the fences: an older one must not put the model back, a newer one is what the next mutation is fenced on.
        const rev = ev.payload?.revision, gen = ev.payload?.execution_generation, known = get().revision
        if (typeof rev === 'number' && typeof known === 'number' && rev < known) seen = { ...ev, payload: { ...ev.payload, model: undefined, provider: undefined, reasoning_effort: undefined } }
        else set({ ...(typeof rev === 'number' ? { revision: rev } : {}), ...(typeof gen === 'number' ? { generation: gen } : {}) })
      }
      set({ turn: reduceTurn(turn, seen), generation: ev.execution_generation ?? get().generation })
      // Hermes lists what waits behind the running turn on every `session.info` it publishes for the queue.
      if (ev.type === 'session.info') takePending(ev.payload?.pending ?? ev.payload?.pending_submissions)
      // What Enter does while this reply runs is Hermes's policy for the session, so it is asked for as the turn starts.
      if (ev.type === 'message.start') void request('config.get', { session_id: sessionId, key: 'busy' }).then(out => { if (get().sessionId === sessionId) set({ busyMode: busyMode(out?.value) }) }).catch(() => {})
      if (ev.type === 'session.usage' || ev.type === 'subagent.complete' || (ev.type === 'status.update' && ev.payload?.kind === 'review_end')) scheduleCostRefresh(sessionId)
      if (ev.type === 'message.complete') {
        clearCostTimer()
        refreshCost(sessionId)
        scheduleCostRefresh(sessionId, 1200)
        refreshFiles(sessionId)
        // The turn is already on screen: its thoughts, actions and text become rows where they stand, with no refetch (the
        // 200-row refetch was the pause after the last token). The stored rows load again when the session is next opened.
        const { steps, tools } = get().turn
        const kept = stepsToRows(steps, tools)
        // A reply that arrived whole, with nothing streamed, still shows, also after tool rows (a reused reply is already in the turn's rows).
        const reply = typeof ev.payload?.text === 'string' ? ev.payload.text.trim() : ''
        const unshown = Boolean(reply) && !kept.some(row => row.role === 'assistant' && row.text) && (!kept.length || !ev.payload?.response_reused)
        const done: Row[] = unshown ? [...kept, { role: 'assistant', text: reply }] : kept
        // What the reply delivers goes up in the canvas as the turn ends: this is how Hermes shows its work in this window.
        // Only here, for a turn seen live; a conversation that is merely opened shows its files as chips and opens nothing.
        const delivered = deliveredFiles(done.filter(row => row.role === 'assistant').map(row => row.text ?? '').join('\n'))
        if (delivered.length) {
          const canvas = useTabs.getState()
          const quiet = pane || !showsAtOnce(canvas.tabs.find(tab => tab.id === canvas.active)?.kind) // a pane never takes the canvas from itself or from the user
          for (const path of delivered) canvas.openFile(path, quiet)
        }
        // A file this turn edited that is open in the canvas is read again there, so the tab never shows the text from
        // before the edit (a tab holding edits that are not saved is left alone; saving it will say the file changed).
        const edited = changedFiles([{ role: 'user' }, ...done]).map(file => file.path)
        if (edited.length) useTabs.getState().refresh(edited)
        // Rows made now carry the time they were made; the turn's last reply says how long the turn took (message.start to here, as Desktop measures it).
        const now = Date.now()
        const took = turn.startedAt ? Math.max(1, Math.round((now - turn.startedAt) / 1000)) : 0
        let lastReply = -1
        done.forEach((row, i) => { if (row.role === 'assistant' && row.text) lastReply = i })
        const stamped = done.map((row, i) => ({ ...row, timestamp: row.timestamp ?? now / 1000, ...(i === lastReply && took ? { duration_s: took } : {}) }))
        // The turn's receipt gives the message that started it its stored id, so it can be rewound to, edited or run again.
        const unsavedReason = typeof ev.payload?.unsaved === 'string' && ev.payload.unsaved.trim() ? ev.payload.unsaved.trim() : ''
        const unsavedRow: Row[] = unsavedReason ? [{ role: 'notice', text: `This reply could not be saved to disk (${unsavedReason}). Free space before continuing or it will be missing when you reopen the chat.`, timestamp: now / 1000 }] : []
        set(state => ({ rows: [...bindReceipt(state.rows, ev.payload?.persisted_turn), ...bindReply(stamped, ev.payload?.persisted_turn), ...unsavedRow], turn: { ...state.turn, text: '', reasoning: '', tools: [], steps: [] } }))
      }
    },

    loadOlder: async () => {
      const { sessionId: id, olderCursor, loadingOlder } = get()
      if (!id || !olderCursor || loadingOlder) return
      set({ loadingOlder: true })
      try {
        const page = await transcript(id, olderCursor)
        if (get().sessionId === id) set(state => ({ rows: [...page.rows, ...withoutStoredCards(state.rows, page.rows)], olderCursor: page.next_cursor ?? null }))
      } catch (error) {
        if (get().sessionId === id) set({ error: `Earlier messages did not load: ${(error as Error).message}` })
      } finally {
        if (get().sessionId === id) set({ loadingOlder: false })
      }
    },

    // The session list changed: attach if a turn started in the open session elsewhere, and pick up messages written elsewhere.
    watch: () => {
      const { sessionId: id, subscriptionId, rows, loading } = get()
      if (!id || subscriptionId || loading) return
      const row = rowOf(id)
      if (shouldAttach(row, 'list-update')) { void attachNow(id).catch(() => {}); return }
      if (row?.message_count === watched) return
      watched = row?.message_count
      const last = rows[rows.length - 1]?.row_id
      void transcript(id).then(page => {
        if (get().sessionId !== id || get().subscriptionId) return
        if (page.rows[page.rows.length - 1]?.row_id !== last) { set(state => mergeLatest(state, page)); refreshCost(id); refreshFiles(id); seedIdle(id) }
      }).catch(() => {})
    },

    // The socket was replaced (gateway restart or a dropped connection): the old subscription died with it.
    recover: async () => {
      if (!pane) tabCache.clear()
      const id = get().sessionId
      if (!id) return
      const wasAttached = Boolean(get().subscriptionId) // then a turn may be mid-flight: go back to watching it
      set(state => ({ subscriptionId: null, generation: null, revision: null, turn: { ...EMPTY_TURN, usage: state.turn.usage, model: state.turn.model, provider: state.turn.provider, effort: state.turn.effort, subs: state.turn.subs } }))
      try {
        const page = await transcript(id)
        if (get().sessionId !== id) return
        set(state => mergeLatest(state, page))
        refreshFiles(id)
        await useSessions.getState().load()
        if (wasAttached || shouldAttach(rowOf(id), 'select')) await attachNow(id)
      } catch (error) {
        if (get().sessionId === id) set({ error: String((error as Error).message) })
      }
    },

    send: async (text, carry, voiceTurn) => {
      const command = OWN_SLASH.exec(text.trim())
      if (command) return ownCommand(command[1].toLowerCase(), (command[2] ?? '').trim())
      const slash = text.startsWith('/')
      // Sent while a turn runs: the message waits at the end of that turn with how Hermes took it (into the turn, or queued
      // for after it). Appended to the rows it landed above the turn's own work, out of sight .
      // A first message still creating its conversation counts: a second Enter must wait behind it, not start a second turn.
      if (!slash && (get().sessionId || creating) && get().turn.busy) return sendBehind(text, carry, voiceTurn)
      // Optimistic from the first click: a new session takes seconds to admit, and the orb and the question must move at once.
      const key = crypto.randomUUID()
      const pendingAtSend = carry ? [] : get().attachments
      const snapImages = carry?.images ?? pendingAtSend.filter(a => a.image && a.path).map(a => ({ path: a.path as string, mime: a.mime ?? 'image/png' }))
      const snapRefs = carry?.refs ?? pendingAtSend.filter(a => !a.image && a.refText).map(a => a.refText as string)
      const attachedImages = snapImages.map(a => a.path)
      const attachedFiles = pendingFilePaths(pendingAtSend, carry?.refs)
      const attachedThumbs = pendingThumbs(pendingAtSend)
      if (!slash) set(state => ({
        rows: [...state.rows, userRow(text, key, attachedImages, attachedFiles, attachedThumbs)], error: null,
        ...(!carry ? { attachments: [] } : {}),
        turn: { ...state.turn, busy: true, reviewing: false, phase: state.turn.busy ? state.turn.phase : 'waiting', startedAt: state.turn.startedAt ?? Date.now() }
      }))
      let id: string
      const at = moves
      committed = true
      try { id = await ensureSession() } catch (error) {
        // Only the row it added, and only while that conversation is still the one on screen.
        if (!slash && moves === at) set(state => ({ rows: state.rows.filter(row => row.submission_id !== key), ...(!carry ? { attachments: pendingAtSend } : {}), turn: { ...state.turn, busy: false, phase: 'idle', startedAt: null } }))
        throw error
      } finally { committed = false }
      const graduated = get().warm === id
      if (graduated) set({ warm: null }) // only clear warm when this exact session graduated (never strand a new warm session after a tab switch)
      if (graduated && get().sessionId === id) useDrafts.getState().migrateDraft(NEW_SESSION_DRAFT_KEY, id)
      await flushRoutes(id)
      if (slash) {
        try {
          await runSlash(id, text)
          return
        } catch (error) {
          if (get().sessionId !== id) throw error
          const msg = String((error as Error).message ?? error)
          // C1: if Hermes reports unknown command (e.g. a pasted Unix path `/c/Users/...`), fall back to a plain send.
          if (!/unknown command|unrecognized command|not a valid command|invalid command/i.test(msg)) {
            set({ error: slashFailure(text, msg) })
            throw error
          }
          const tagged = text + (tagBuilder ? tagBuilder() : '')
          await submit(id, tagged, text, true)
          return
        }
      }
      // Re-stage carried media clips when resuming a held message after Stop.
      if (carry?.media?.length) {
        for (const mp of carry.media) { try { await request('media.attach', { session_id: id, path: mp }) } catch { /* best-effort */ } }
      }
      // Pass pre-await snapshotted attachments with `plain: true` so switching tabs during `ensureSession()` never leaks or wipes another session's attachments.
      try {
        await submit(id, text, text, false, false, { key, plain: true, images: snapImages, refs: snapRefs, voiceTurn })
      } catch (error) {
        if (!carry && pendingAtSend.length && get().sessionId === id) set({ attachments: pendingAtSend })
        throw error
      }
    },

    stop: async () => {
      const { sessionId, generation } = get()
      if (!sessionId || generation === null) throw new Error('the conversation is still starting, so there is nothing to stop yet. Try again in a few seconds.')
      // Stop means stop. Hermes starts the next waiting message the moment a reply is stopped (seen live), so the waiting
      // messages of this window are taken back first and held here until the user resumes them, as native Desktop holds its queue.
      // shortcut: a message queued from another client stays in Hermes's queue (what it carries is not known here) and runs.
      if (sending.size) await Promise.all([...sending]) // a send in flight becomes a `queued` entry (or fails) before the sweep looks
      const mine = (get().sessionId === sessionId ? get().queue : []).filter(e => e.status === 'queued' && e.local && e.admissionId) // shortcut: after a switch during that wait the other conversation's queue is not swept, as before the sweep was made
      if (mine.length) {
        const asHeld = (e: QueueEntry): QueueEntry => ({ ...e, status: 'held', admissionId: undefined, canSteer: false, canReplace: false })
        // Marked held before the calls, so the strip says so at once and a list from Hermes that no longer names them keeps them.
        set(state => ({ queue: state.queue.map(e => (mine.some(m => m.id === e.id) ? { ...e, status: 'held' as const } : e)) }))
        const taken = await Promise.all(mine.map(entry => request('prompt.cancel', { session_id: sessionId, admission_id: entry.admissionId }).then(() => true, () => false)))
        const back = mine.filter((_, i) => taken[i])
        if (get().sessionId !== sessionId) {
          // Another conversation is on screen now: what was taken back belongs to this one, so it is held there and not shown here.
          keepHeld(sessionId, [...heldFor(sessionId), ...back.map(asHeld)])
        } else {
          // Stated again from the copies taken at the click: Hermes's lists arrive between the take-backs (after the first it
          // still names the second, after the second not any more) and an entry may have been turned back or dropped meanwhile.
          // One that was not taken back (it started, or the call failed) is Hermes's again, as its list says.
          set(state => {
            const lost = new Set(mine.filter((_, i) => !taken[i]).map(e => e.id))
            const rest = state.queue.filter(e => !back.some(b => b.id === e.id)).map(e => (lost.has(e.id) && e.status === 'held' ? { ...e, status: 'queued' as const } : e))
            // Messages an earlier Stop held come first, then these, then what waits at Hermes.
            return { queue: [...rest.filter(e => e.status === 'held'), ...back.map(asHeld), ...rest.filter(e => e.status !== 'held')] }
          })
          saveHeld()
        }
      }
      // The wait above can outlast a turn: the interrupt names the generation as it is now, not as it was at the click.
      await request('session.interrupt', { session_id: sessionId, execution_generation: (get().sessionId === sessionId ? get().generation : null) ?? generation })
    },

    resumeHeld: async only => {
      const sid = get().sessionId
      let started = false
      for (const entry of get().queue.filter(e => e.status === 'held' && (!only || e.id === only))) {
        // The list was taken once: a second Resume, or Send on one row, may have sent this entry while an earlier one was awaited.
        if (get().sessionId !== sid) return // what is left of a conversation no longer on screen stays held there
        if (!get().queue.some(e => e.id === entry.id && e.status === 'held')) continue
        unqueue(entry.id)
        saveHeld()
        // The first starts a turn when none runs (through `send`, with its bubble); every other one waits behind it.
        const carry = { images: entry.images ?? [], ...(entry.media?.length ? { media: entry.media } : {}), refs: entry.refs }
        try { if (started || get().turn.busy) await sendBehind(entry.text, carry); else await get().send(entry.text, carry); started = true } catch (error) {
          // Not sent: it is held again, at the front, with what it carries.
          if (get().sessionId === sid) { set(state => ({ queue: [entry, ...state.queue.filter(e => e.id !== entry.id)] })); saveHeld() } else keepHeld(sid as string, [entry, ...heldFor(sid as string)])
          throw error
        }
      }
    },

    nextQueued: async id => {
      const { sessionId, generation, turn, queue } = get()
      const entry = queue.find(e => e.id === id)
      if (!sessionId || !entry?.admissionId || entry.status !== 'queued') throw new Error('This message cannot be sent next.')
      if (!turn.busy || generation === null) throw explain({ data: { reason: 'session_idle' } })
      if (queue.find(e => e.status === 'queued')?.id === id) {
        // The first in line: stopping the reply is enough. Hermes starts it at once (seen live), with everything it carries.
        try { await request('session.interrupt', { session_id: sessionId, execution_generation: generation }) } catch (error) { throw explain(error) }
        return
      }
      // Hermes's queue cannot be reordered. A later message goes as the text the reply is stopped with, then its waiting
      // copy is taken out. Only its text travels that way, so one that carries more keeps its place.
      if (!entry.local) throw new Error('This message was queued from another window, so what it carries is not known here. It runs when its turn comes.')
      if (!textOnly(entry)) throw new Error('This message carries an image or a file, so it can only run when its turn comes. Remove the ones before it, or wait.')
      const took = await get().redirect(stripWorkstationTag(entry.text))
      if (took !== 'steered') throw new Error(took === 'undelivered' ? 'The reply had already ended. The message is still waiting and runs in its turn.' : 'Hermes refused to stop the reply for it. The message is still waiting.')
      if (!get().queue.some(e => e.id === id && e.status === 'queued')) return
      try { await request('prompt.cancel', { session_id: sessionId, admission_id: entry.admissionId }) } catch (error) { throw new Error(`It runs now, but could not be taken out of the queue, so it will also run afterwards: ${explain(error).message}`) }
      unqueue(id)
    },

    removeQueued: async id => {
      const { sessionId, queue } = get()
      const entry = queue.find(e => e.id === id)
      if (!sessionId || !entry) return // it has left the queue meanwhile
      if (entry.status === 'held') { unqueue(id); saveHeld(); return } // only here: nothing to tell Hermes
      if (entry.status === 'unknown') {
        // A turn lost when the gateway restarted: acknowledging it (never run again) lets the messages behind it go.
        if (!entry.admissionId || typeof entry.generation !== 'number') throw new Error('Hermes has not said which turn was lost. Open the conversation again, then remove it.')
        try { await request('prompt.resolve_unknown', { session_id: sessionId, admission_id: entry.admissionId, execution_generation: entry.generation }) } catch (error) { throw explain(error) }
        unqueue(id)
        return
      }
      if (!entry.admissionId) throw new Error('Hermes has not accepted that message yet. Try again in a moment.')
      try { await request('prompt.cancel', { session_id: sessionId, admission_id: entry.admissionId }) } catch (error) { throw explain(error) }
      unqueue(id)
      heldStep(id, null)
    },

    replaceQueued: async (id, text) => {
      const { sessionId, queue } = get()
      const entry = queue.find(e => e.id === id)
      const body = withTag(text)
      if (entry?.status === 'held') {
        if (!stripWorkstationTag(body).trim()) throw new Error('A message cannot be empty.')
        set(state => ({ queue: state.queue.map(e => (e.id === id ? { ...e, text: body } : e)) }))
        saveHeld()
        return
      }
      if (!sessionId || !entry?.admissionId) throw new Error('This message cannot be changed.')
      if (!stripWorkstationTag(body).trim()) throw new Error('A message cannot be empty.')
      if (!entry.canReplace) {
        // Hermes offers its one-step replace only for some sessions (`queued_controls`); elsewhere the same result takes
        // two steps, ordered so that a failure between them can only leave both messages waiting, never neither.
        // The new text first: if it cannot be sent, nothing has changed and the old message still waits. What the old one carried goes with it.
        await get().send(body, { images: entry.images ?? [], refs: entry.refs })
        // Then the old one, unless it has started meanwhile: cancelling a message that runs would stop its turn.
        const old = get().queue.find(e => e.id === id)
        if (!old?.admissionId || old.status !== 'queued') return
        try { await request('prompt.cancel', { session_id: sessionId, admission_id: old.admissionId }) } catch (error) { throw new Error(`The new text is waiting, but the old message could not be removed (${explain(error).message}). Remove it by hand.`) }
        unqueue(id)
        return
      }
      // The edit is a new admission at the back of the queue, known by its own submission id.
      const key = crypto.randomUUID()
      let out: any
      try { out = await request('prompt.replace_queued', { session_id: sessionId, admission_id: entry.admissionId, submission_id: key, text: body }) } catch (error) { throw explain(error) }
      if (get().sessionId !== sessionId) return
      set(state => ({ queue: [...state.queue.filter(e => e.id !== id), { ...entry, id: key, text: body, admissionId: out?.admission_id ?? entry.admissionId, canSteer: false, canReplace: false }] }))
      heldStep(id, { key, text: body })
    },

    steerQueued: async id => {
      const { sessionId, turn, queue } = get()
      const entry = queue.find(e => e.id === id)
      if (!sessionId || !entry?.admissionId) throw new Error('This message cannot be steered.')
      if (!turn.busy) throw explain({ data: { reason: 'session_idle' } })
      if (!entry.canSteer) {
        // A steer carries text only: an image, media clip, or a file the text does not name, would be lost with the waiting copy.
        if (!textOnly(entry)) throw new Error('This message carries an image or a file, which a steer cannot take. It runs when its turn comes.')
        // No one-step transfer for this session: steer with its text, and only once the running reply has it take the
        // waiting copy out of the queue, so the message is never lost and never runs twice unnoticed.
        const took = await get().steer(stripWorkstationTag(entry.text))
        if (took !== 'steered') throw new Error(took === 'undelivered' ? 'The running reply could not take it. The message is still waiting.' : 'Hermes refused to steer with it. The message is still waiting.')
        // Started meanwhile (its own turn began): cancelling it now would stop that turn.
        if (get().sessionId !== sessionId || !get().queue.some(e => e.id === id && e.status === 'queued')) return
        try { await request('prompt.cancel', { session_id: sessionId, admission_id: entry.admissionId }) } catch (error) { throw new Error(`It was sent into the running reply, but could not be taken out of the queue, so it will also run afterwards: ${explain(error).message}`) }
        if (get().sessionId === sessionId) unqueue(id)
        return
      }
      try { await request('prompt.steer_queued', { session_id: sessionId, admission_id: entry.admissionId }) } catch (error) { throw explain(error) }
      if (get().sessionId !== sessionId) return
      unqueue(id)
      set(state => ({ turn: { ...state.turn, steps: [...state.turn.steps, { kind: 'user', text: entry.text, status: 'steered', key: id, at: Date.now() / 1000 }] } }))
    },

    steer: text => correct('steer', text),
    redirect: text => correct('redirect', text),

    rewind: async row => {
      const id = idle()
      saved(row)
      const out = await cut(row)
      await reload(id).catch(error => { if (get().sessionId === id) set({ error: `The conversation was rewound, but it could not be read again: ${(error as Error).message}` }) })
      return { text: cleanUserPrompt(row.text), removed: Number(out?.rewound_count ?? 0) }
    },

    edit: async (row, text) => {
      const id = idle()
      saved(row)
      const body = withTag(text)
      if (!stripWorkstationTag(body).trim()) throw new Error('A message cannot be empty.')
      if (body.startsWith('/')) throw new Error('A command cannot be sent from an edit. Type it in the message field.')
      await ensureSession() // attached before anything moves on screen: the attach would otherwise reset the orb it is about to start
      const before = get().rows
      const at = before.findIndex(r => r.row_id === row.row_id)
      if (at < 0) throw new Error('That message is not on screen any more.')
      const key = crypto.randomUUID()
      // Optimistic, like a send: what Hermes is about to drop leaves the screen, the edited message takes its place and the orb starts.
      set(state => ({ rows: [...before.slice(0, at), userRow(body, key)], error: null, turn: { ...state.turn, busy: true, phase: 'waiting', startedAt: Date.now() } }))
      try { await cut(row) } catch (error) {
        if (get().sessionId === id) set(state => ({ rows: before, error: (error as Error).message, turn: { ...state.turn, busy: false, phase: 'idle', startedAt: null } }))
        throw error
      }
      try { await submit(id, body, body, false, false, { key, plain: true }) } catch (error) {
        await reload(id).catch(() => {}) // the cut landed: show what is stored, not the guess above
        throw error
      }
    },

    retry: async row => {
      const target = row ?? lastUser(get().rows)
      if (!target) throw new Error('There is no message to run again.')
      // Without the tag it was sent with (or gateway attached-context expansion): `edit` adds today's tag cleanly.
      await get().edit(target, cleanUserPrompt(target.text ?? ''))
    },

    compress: async focus => {
      const id = idle()
      const topic = focus?.trim()
      let out: any
      try { out = await mutate('compress', topic ? { focus: topic } : {}) } catch (error) { throw explain(error) }
      const summary = out?.summary ?? {}
      const noop = out?.status === 'noop' || out?.status === 'preview' || Boolean(summary.noop)
      // A rewritten conversation moves the fences (mutate took the new revision and generation from the receipt), so attach again
      // for the snapshot's figures and read the transcript as stored: it shows the compaction in place.
      if (!noop) {
        try { await attachNow(id, true); await reload(id) } catch (error) { if (get().sessionId === id) set({ error: `The conversation was compressed, but it could not be read again: ${(error as Error).message}` }) }
      }
      return { headline: String(summary.headline || (noop ? 'Nothing to compress' : 'Compressed')), detail: [summary.token_line, summary.note].filter(Boolean).join('\n'), noop, aborted: Boolean(summary.aborted || summary.refused_would_grow) }
    },

    completeAt: async query => {
      try {
        const id = get().sessionId ?? (creating ? await creating : null)
        if (!id) return []
        // Hermes lists a folder only for a session it holds, and typing a message is a reason to hold it.
        await attachNow(id)
        return atItems((await request('complete.path', { session_id: id, word: `@${query}` }))?.items)
      } catch {
        return [] // completion is advice: a failure leaves the list empty, never an error
      }
    },

    control: async (action, args = {}) => {
      const { sessionId } = get()
      if (!sessionId) throw new Error('Open a conversation first.')
      if (get().standingBusy) return ''
      set({ standingBusy: action })
      try {
        let out: any
        try { out = await request('session.control', { session_id: sessionId, action, args }) } catch (error) { throw refusedControl(error) }
        if (get().sessionId !== sessionId) return '' // another conversation is on screen: its goal and its next step are not this answer's
        takeStanding(out?.control)
        // Resuming a goal answers with the text of its next step: the gateway never submits it, the client does (a hidden turn, as Desktop sends it).
        const next = followUp(out?.dispatch)
        if (!next) return ''
        if (get().turn.busy || waitsAtHermes(get().queue)) return 'Goal resumed. A reply is running, so its next step was not sent: Hermes judges the goal when that reply ends.'
        const id = await ensureSession()
        try { await submit(id, next, next, false, false, { plain: true }) } catch (error) { throw new Error(`The goal was resumed, but its next step could not be sent: ${(error as Error).message}`) }
        return ''
      } finally { if (get().sessionId === sessionId) set({ standingBusy: null }) }
    },

    branch: async row => {
      const id = idle()
      if (!branchable(row)) throw new Error('This message has no saved copy yet. It can be branched from once its reply has finished, or after the conversation is opened again.')
      // A reply ends the copy (tool results that answer it are kept with it). One of the user's own messages is where the copy
      // turns off: it holds what came before, and the message goes to the message field to be changed and sent. A copy
      // ending on a message nobody answered would answer nothing and start with two of the user's messages in a row (seen live).
      let through = row.row_id
      const text = row.role === 'user' ? cleanUserPrompt(row.text ?? '') : ''
      if (row.role === 'user') {
        const earlier = get().rows.map(r => r.row_id).filter((n): n is number => typeof n === 'number' && n > 0 && n < row.row_id)
        if (!earlier.length) {
          if (get().olderCursor) throw new Error('The messages before this one are not loaded. Scroll to the top to load them, then branch from here.')
          if (pane) throw new Error('This is the first message, so nothing comes before it to branch from. Branch from its reply instead.')
          useSessions.getState().select(null) // the first message: nothing comes before it, so the copy is a new conversation
          return { child: '', text }
        }
        through = Math.max(...earlier)
      }
      let out: any
      // What the original holds is not touched.
      try { out = await mutate('branch', { through_message_id: through }) } catch (error) { throw explain(error) }
      const child = out?.branched_session_id
      if (typeof child !== 'string' || !child) throw new Error('Hermes made the branch but did not say where it is. Look for it in the session list.')
      // The same steps as a click on the row's Branch in the session list: read the list again, then open the new conversation.
      await useSessions.getState().load().catch(() => {})
      if (pane) { moveTo?.(child); void get().open(child) } else useSessions.getState().select(child) // a branch made in a pane opens in that pane
      return { child, text }
    },

    discardWarm: () => {
      const { warm, revision, generation } = get()
      if (warm) { discard(warm, revision, generation); set({ warm: null }) }
    },

    dismiss: row => set(state => ({ rows: state.rows.filter(r => r !== row) })),

    answer: async (prompt, value) => {
      const { sessionId } = get()
      if (!sessionId) return
      const base = { session_id: sessionId, execution_generation: prompt.generation, prompt_id: prompt.promptId }
      if (prompt.kind === 'clarify') await request('clarify.respond', { ...base, answer: value })
      else await request('approval.respond', { ...base, choice: value })
    },

    answerBatch: async (requestId, result) => {
      const sid = get().sessionId
      if (!(await window.gw.respondClarify(requestId, result))) throw new Error(STALE_QUESTION)
      if (get().sessionId === sid) set(state => ({ turn: { ...state.turn, prompt: null, notice: null } }))
    },

    answerServerPrompt: async (requestId, value) => {
      const sid = get().sessionId
      if (!(await window.gw.respondServerRequest(requestId, { value }))) throw new Error(STALE_QUESTION)
      if (get().sessionId === sid) set(state => ({ turn: { ...state.turn, prompt: null, notice: null } }))
    },

    setModel: async (model, provider, confirm) => {
      const seq = ++modelSeq
      const currentId = get().sessionId
      if (!currentId) {
        set(state => ({ draft: { ...state.draft, model, provider }, turn: { ...state.turn, model, provider } }))
        if (!creating) return
        const atMove = moves
        const inflight = creating
        return trackRoute(null, (async () => {
          let id: string
          try { id = await inflight } catch { return }
          if (seq !== modelSeq || (moves !== atMove && !committed)) return
          const meta = createdMeta?.id === id ? createdMeta : null
          const revert = () => { if (get().sessionId === id && seq === modelSeq && meta) set(state => ({ turn: { ...state.turn, model: meta.model, provider: meta.provider } })) }
          try {
            const out = await mutate('model', { model, provider, ...(confirm ? { confirm } : {}) }, meta ? { id, revision: meta.revision, generation: meta.generation } : undefined)
            if (out?.status === 'confirmation_required') {
              revert()
              const msg = String(out.confirm_message || `Switching to ${model} requires confirmation.`)
              throw Object.assign(new Error(msg), { confirmToken: typeof out.confirm === 'string' && out.confirm ? out.confirm : undefined, sessionId: id })
            }
            if (out?.status === 'deferred') { revert(); return }
            if (get().sessionId === id && seq === modelSeq) set(state => ({ turn: { ...state.turn, model, provider } }))
          } catch (error) {
            revert()
            if (error && typeof error === 'object' && !('sessionId' in error)) Object.assign(error, { sessionId: id })
            throw error
          }
        })())
      }
      const at = currentId
      return trackRoute(at, (async () => {
        const out = await mutate('model', { model, provider, ...(confirm ? { confirm } : {}) })
        if (out?.status === 'confirmation_required') {
          const msg = String(out.confirm_message || `Switching to ${model} requires confirmation.`)
          throw Object.assign(new Error(msg), { confirmToken: typeof out.confirm === 'string' && out.confirm ? out.confirm : undefined, sessionId: at })
        }
        // shortcut: a guarded model picked mid-turn defers its confirmation ask to a later `session.updated` event; subscribe to `session.updated` if mid-turn guarded switching is needed.
        if (out?.status === 'deferred') return
        if (get().sessionId === at && seq === modelSeq) set(state => ({ turn: { ...state.turn, model, provider } }))
      })())
    },

    setEffort: async effort => {
      const seq = ++effortSeq
      const currentId = get().sessionId
      if (!currentId) {
        set(state => ({ draft: { ...state.draft, effort }, turn: { ...state.turn, effort } }))
        if (!creating) return
        const atMove = moves
        const inflight = creating
        return trackRoute(null, (async () => {
          let id: string
          try { id = await inflight } catch { return }
          if (seq !== effortSeq || (moves !== atMove && !committed)) return
          const meta = createdMeta?.id === id ? createdMeta : null
          try {
            await mutate('reasoning', { effort }, meta ? { id, revision: meta.revision, generation: meta.generation } : undefined)
            if (get().sessionId === id && seq === effortSeq) set(state => ({ turn: { ...state.turn, effort } }))
          } catch (error) {
            if (get().sessionId === id && seq === effortSeq && meta) set(state => ({ turn: { ...state.turn, effort: meta.effort } }))
            throw error
          }
        })())
      }
      const at = currentId
      return trackRoute(at, (async () => {
        await mutate('reasoning', { effort })
        if (get().sessionId === at && seq === effortSeq) set(state => ({ turn: { ...state.turn, effort } }))
      })())
    },

    // Hermes stages images and audio/video media clips until the next turn starts, so removing either chip calls `image.detach` (per OpenRPC contract).
    detach: index => {
      const { sessionId, attachments } = get()
      const gone = attachments[index]
      if (sessionId && (gone?.image || gone?.media) && gone.path) void request('image.detach', { session_id: sessionId, path: gone.path }).catch(() => {})
      set(state => ({ attachments: state.attachments.filter((_a, i) => i !== index) }))
    },

    attach: async files => {
      let id: string
      try { id = await ensureSession() } catch (error) { return set({ error: `${files.map(file => file.name).join(', ')} was not attached: ${(error as Error).message}` }) }
      for (const file of files) {
        if (file.error) { if (get().sessionId === id) set({ error: `${file.name} was not attached: ${file.error}` }); continue }
        try {
          let staged: any
          let isMedia = false
          if (file.image && file.base64) {
            staged = await request('image.attach_bytes', { session_id: id, content_base64: file.base64, filename: file.name })
          } else if (file.media && file.path) {
            try {
              staged = await request('media.attach', { session_id: id, path: file.path })
              if (staged?.attached === false) {
                staged = await request('file.attach', { session_id: id, path: file.path, name: file.name })
              } else {
                isMedia = true
              }
            } catch {
              staged = await request('file.attach', { session_id: id, path: file.path, name: file.name })
            }
          } else {
            staged = await request('file.attach', { session_id: id, path: file.path, name: file.name })
          }
          if (get().sessionId !== id) continue // another conversation is on screen now: the file was staged in the first one
          const inlineThumb = file.image && file.base64 && (!staged?.path || file.base64.length <= INLINE_THUMB_MAX_CHARS)
            ? `data:${staged?.mime ?? 'image/png'};base64,${file.base64}`
            : undefined
          set(state => ({ attachments: [...state.attachments, { name: file.name, size: file.size, image: file.image, ...(isMedia ? { media: true } : {}), path: staged?.path ?? file.path, mime: staged?.mime, refText: staged?.ref_text, ...(inlineThumb ? { thumb: inlineThumb } : {}) }] }))
        } catch (error) {
          if (get().sessionId === id) set({ error: `${file.name} was not attached: ${explain(error).message}` })
        }
      }
    },

    attachBlob: async (name, base64, size) => {
      let id: string | null = null
      try {
        id = await ensureSession()
        const staged = await request('image.attach_bytes', { session_id: id, content_base64: base64, filename: name })
        if (get().sessionId !== id) return
        const inlineThumb = !staged?.path || base64.length <= INLINE_THUMB_MAX_CHARS
          ? `data:${staged?.mime ?? 'image/png'};base64,${base64}`
          : undefined
        set(state => ({ attachments: [...state.attachments, { name, size, image: true, path: staged?.path, mime: staged?.mime, ...(inlineThumb ? { thumb: inlineThumb } : {}) }] }))
      } catch (error) {
        if (!id || get().sessionId === id) set({ error: `${name} was not attached: ${(error as Error).message}` })
      }
    }
  }
})

/** The right column's conversation. A pane of the canvas has a store of its own (`createChat('pane')`, see panes.ts). */
export const useChat = createChat()
export type ChatStore = typeof useChat
