import { create } from 'zustand'
import type { GwEvent } from '../../shared/types'
import { hasLiveSubs, reduceTurn, seedTurn, type TurnState } from '../chat/reduceTurn'

/**
 * The turns running in conversations other than the one open here, so a row in the session list can show the same orb the
 * status panel would show for it. The window attaches to such a session to watch it (the one reason, besides writing, a
 * session is ever attached), keeps only what the orb needs, and lets go when the turn is over.
 *
 * One connection holds one subscription per session, shared by everyone who resumes it. So a subscription has exactly one
 * owner at a time, here, the open conversation (useChat) or a conversation open beside it in the canvas (a pane's store, see
 * `paneOpened`), and it is handed over, never detached, when the owner changes: a detach by the old owner would cut the new one off.
 */

interface WatchState { turns: Record<string, TurnState> }
export const useWatch = create<WatchState>(() => ({ turns: {} }))

/** More running sessions than this keep their plain pulsing dot: every orb is a drawing surface of its own. */
export const MAX_WATCHED = 8

const subs = new Map<string, string | null>() // session -> its subscription here; null while attaching
let epoch = 0 // bumped when the connection is replaced: an attach begun before that belongs to a dead connection
let openId: string | null = null
/** The sessions open in panes of the canvas: like the open conversation, they are never watched from here. */
const paneOwned = new Set<string>()
const owns = (id: string) => id === openId || paneOwned.has(id)
// The orb of a session that was just opened, kept for the moment between the list letting go of it and the conversation
// attaching (it reads the transcript first): without it the panel would start over at "waiting" in the middle of a tool.
const HANDOVER_TTL_MS = 10_000
const handover = new Map<string, { turn: TurnState; subscription: string | null; at: number }>()

// Only what the orb reads is kept: a background turn's text would grow for as long as it runs.
const lean = (turn: TurnState): TurnState => ({ ...turn, text: '', reasoning: '', steps: [], tools: turn.tools.filter(t => t.status === 'running') })
const keep = (id: string, turn: TurnState) => useWatch.setState(s => ({ turns: { ...s.turns, [id]: lean(turn) } }))
const forget = (id: string) => useWatch.setState(s => { const { [id]: _gone, ...turns } = s.turns; return { turns } })
const detach = (id: string, subscription: string | null) => {
  if (subscription) void window.gw.request('session.detach', { session_id: id, subscription_id: subscription }).catch(() => {})
}

function pruneHandover(): void {
  const now = Date.now()
  for (const [id, entry] of handover) {
    if (now - entry.at > HANDOVER_TTL_MS || !owns(id)) handover.delete(id)
  }
}

async function start(id: string): Promise<void> {
  const born = epoch
  subs.set(id, null)
  try {
    const snapshot = await window.gw.request<any>('session.resume', { session_id: id, omit_messages: true })
    if (born !== epoch) return // its subscription died with the old connection; the slot now belongs to a newer attach
    if (!subs.has(id)) { if (!owns(id)) detach(id, snapshot?.subscription_id ?? null); return } // let go of while attaching
    if (subs.get(id) === null) subs.set(id, snapshot?.subscription_id ?? null)
    if (!useWatch.getState().turns[id]) keep(id, seedTurn(snapshot))
  } catch {
    // Only clear if still our pending placeholder — never clobber an adopted real subscription.
    if (born === epoch && subs.get(id) === null) subs.delete(id)
  }
}

/** Brings the watched set in line with the sessions the list shows as running. The open conversation is never watched
 *  here: it has its own feed. */
export function syncWatch(running: string[], open: string | null): void {
  openId = open
  pruneHandover()
  const want = new Set(running.filter(id => !owns(id)).slice(0, MAX_WATCHED))
  for (const [id, subscription] of [...subs]) {
    const turn = useWatch.getState().turns[id]
    // Keep an already-attached subscription alive while its background sub-agents or post-turn review still work, even after the parent turn ends.
    if (want.has(id) || (!owns(id) && turn && (hasLiveSubs(turn.subs) || turn.reviewing))) continue
    subs.delete(id)
    forget(id)
    if (!owns(id)) detach(id, subscription) // opened here or in a pane, the conversation takes the subscription over instead
    else if (turn) handover.set(id, { turn: lean(turn), subscription, at: Date.now() })
  }
  for (const id of want) if (!subs.has(id)) void start(id)
}

/** A pane of the canvas opens `id`: from here on it owns the session, so it is no longer watched or detached from here. */
export const paneOpened = (id: string): void => { paneOwned.add(id) }
/** A pane let go of `id` (it closed, or moved to another conversation). Call after `adoptWatch` when the turn goes on. */
export const paneClosed = (id: string | null): void => { if (id) { paneOwned.delete(id); handover.delete(id) } }

/** The open conversation is being left while its turn runs or its sub-agents still work: its subscription carries on here. */
export function adoptWatch(id: string, subscription: string, turn: TurnState): void {
  subs.set(id, subscription)
  keep(id, turn)
}

/** True while a subscription to the session is held here (watched, or handed over): a detach by anyone else would cut its feed. */
export const isWatched = (id: string): boolean => subs.has(id) || paneOwned.has(id)

/** Reclaims an already-open subscription and its watched turn state when reopening a session left with live sub-agents. */
export function claimWatched(id: string): { turn: TurnState; subscription: string | null } | undefined {
  const handed = handover.get(id)
  const turn = useWatch.getState().turns[id] ?? handed?.turn
  const subscription = subs.has(id) ? (subs.get(id) ?? null) : (handed?.subscription ?? null)
  if (!turn) return undefined
  handover.delete(id)
  if (subs.delete(id)) forget(id)
  return { turn, subscription }
}

/** A watched session is being opened: the conversation owns the subscription from here on. Returns what its orb was showing. */
export function releaseWatch(id: string): TurnState | undefined {
  return claimWatched(id)?.turn
}

export function watchEvent(ev: GwEvent): void {
  // Hermes reclaimed a live session (a broadcast naming it in its payload): the subscription held here is gone with it,
  // so it is forgotten and the next list change attaches again if the session still runs.
  if (ev.type === 'session.reclaimed') {
    for (const gone of [ev.payload?.session_id, ev.payload?.stored_session_id]) {
      if (typeof gone === 'string') {
        handover.delete(gone)
        if (subs.delete(gone)) forget(gone)
      }
    }
    return
  }
  const id = ev.session_id
  if (!id) return
  const handed = handover.get(id)
  if (handed) {
    if (Date.now() - handed.at > HANDOVER_TTL_MS || !owns(id)) { handover.delete(id); return }
    handed.turn = lean(reduceTurn(handed.turn, ev))
    return
  }
  const turn = useWatch.getState().turns[id]
  if (!turn) return
  const next = reduceTurn(turn, ev)
  // When a post-turn review finishes on an otherwise idle watched session, release the subscription immediately instead of waiting for the next list sync.
  if (ev.type === 'status.update' && ev.payload?.kind === 'review_end' && !owns(id) && !next.busy && !next.reviewing && !hasLiveSubs(next.subs)) {
    const sub = subs.get(id) ?? null
    subs.delete(id)
    forget(id)
    detach(id, sub)
    return
  }
  keep(id, next)
}

/** The connection was replaced: every subscription died with it. The next list reload attaches again. The panes stay open (`paneOwned`). */
export function resetWatch(): void {
  epoch += 1
  subs.clear()
  handover.clear()
  useWatch.setState({ turns: {} })
}
