import { gatewayFailureKind, type GatewayFailureKind } from '@hermes/shared/gateway-failure'
import type { Row } from './useChat'

/** A user message can be rewound to, edited or run again only through its stored id: Hermes's `rewind` names the row by it.
 *  Rows read from storage have one; a message sent in this window gets its own when the turn that carried it ends (`bindReceipt`). */
export const rewindable = (row: Row | undefined): row is Row & { row_id: number } =>
  row?.role === 'user' && !row.display_kind && typeof row.row_id === 'number' && row.row_id > 0 && Boolean(row.text?.trim())

/** A conversation can be branched from a message of either side that has its stored id: `session.mutate` branch names the last row to copy by it. */
export const branchable = (row: Row | undefined): row is Row & { row_id: number } =>
  (row?.role === 'user' || row?.role === 'assistant') && !row.display_kind && typeof row.row_id === 'number' && row.row_id > 0 && Boolean(row.text?.trim())

/** The last message the user sent (retry runs this one, never an earlier one when it has no stored id). */
export function lastUser(rows: Row[]): Row | undefined {
  for (let i = rows.length - 1; i >= 0; i -= 1) if (rows[i].role === 'user' && !rows[i].display_kind) return rows[i]
  return undefined
}

/** The message a failed turn answered, when a person sent it. A turn Hermes started itself (a sub-agent's report, a finished process, a wake) has none:
 *  running the message before it again would drop the finished reply in between (Desktop's `failedTurnRetryField`). */
export function failedQuestion(rows: Row[]): Row | undefined {
  const started = [...rows].reverse().find(row => row.role === 'user')
  return started && !started.display_kind ? started : undefined
}

/** Gives the on-screen message a turn carried its stored id. `message.complete.persisted_turn` names it with the
 *  `submission_id` this window sent it under, so the match is exact; anything else binds nothing. */
export function bindReceipt(rows: Row[], receipt: { user_row_id?: unknown; submission_id?: unknown } | null | undefined): Row[] {
  const id = receipt?.user_row_id
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || typeof receipt?.submission_id !== 'string') return rows
  const at = rows.findIndex(row => row.role === 'user' && row.row_id === undefined && row.submission_id === receipt.submission_id)
  return at < 0 ? rows : rows.map((row, i) => (i === at ? { ...row, row_id: id } : row))
}

/** Gives the turn's last reply (the rows the turn leaves on screen) its stored id, from the same receipt: `final_assistant_row_id` is set only
 *  when that row's text is exactly the reply, so it is bound to the last reply with text, and to nothing else. */
export function bindReply(rows: Row[], receipt: { final_assistant_row_id?: unknown } | null | undefined): Row[] {
  const id = receipt?.final_assistant_row_id
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return rows
  let at = -1
  rows.forEach((row, i) => { if (row.role === 'assistant' && row.text && row.row_id === undefined) at = i })
  return at < 0 ? rows : rows.map((row, i) => (i === at ? { ...row, row_id: id } : row))
}

// `data.reason` of a refusal from Hermes's session authority (gateway/session_*.py), in words.
const REASONS: Record<string, string> = {
  session_busy: 'A reply or a queued message is still running. Stop it or wait for it, then try again.',
  unknown_execution: 'Hermes lost a turn in this conversation when it restarted. Remove the message marked lost from the waiting messages above the message field, then try again.',
  admission_started: 'That message has already started running.',
  session_idle: 'No reply is running, so there is nothing to steer.',
  steer_unavailable: 'The running reply cannot take a steer right now. The message stays in the queue.',
  unsupported_control: 'Hermes cannot do that to this message.',
  not_found: 'That message is not waiting any more.',
  queue_full: 'The queue is full.',
  stale_generation: 'The conversation moved on while you were doing that. Try again.',
  revision_conflict: 'The conversation changed while you were doing that. Try again.',
  compression_checkpoint_required: 'Hermes wants a checkpoint before it compresses this conversation.'
}

const TRANSPORT_COPY: Record<GatewayFailureKind, string> = {
  no_reply: 'Hermes is still busy and did not reply in time. Wait a moment before trying again.',
  disconnected: 'The connection to Hermes dropped. Reconnecting automatically.',
  connection_changed: 'Hermes reconnected on a new link while this was running. Try again.',
  not_connected: 'Not connected to Hermes right now.',
  unreachable: 'Could not reach Hermes. Check that the local gateway is running.',
  restarting: 'Hermes is restarting. This window reconnects by itself.'
}

/** A refusal from Hermes as an error a person can read; the code and data stay on it. */
export function explain(error: unknown): Error {
  const { reason, detail } = ((error as { data?: { reason?: string; detail?: string } })?.data ?? {})
  const kind = !reason ? gatewayFailureKind(error) : null
  const text = /^compacted:/.test(detail ?? '')
    ? 'That message was summarized when the conversation was compressed, so it cannot be rewound to.'
    : (REASONS[reason ?? ''] ?? (reason === 'invalid_params' && detail ? `Hermes refused it: ${detail}.` : '')) || (kind ? TRANSPORT_COPY[kind] : '')
  return text ? Object.assign(new Error(text), { code: (error as { code?: number }).code, data: (error as { data?: unknown }).data }) : error instanceof Error ? error : new Error(String(error))
}
