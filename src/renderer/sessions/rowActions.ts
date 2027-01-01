import { askAbout } from '../../shared/askText'
import type { SessionRow } from './groupSessions'
import { isWatched } from './watch'

/** What the gateway is asked to change about a session. */
export type MutateAction = 'pin' | 'unpin' | 'rename' | 'archive' | 'unarchive' | 'delete' | 'branch' | 'read' | 'unread'
/** Everything a row's menu offers: the gateway's changes, and what this window does itself. */
export type RowAction = Exclude<MutateAction, 'unarchive'> | 'ask' | 'copy-id' | 'export' | 'terminal' | 'beside'
export type MenuEntry = { action: RowAction; label: string } | 'divider'

/** The context menu for one row, in display order and grouped as native Desktop groups it: where to open it, what it is
 *  called and how it is marked, what to take from it, and the two that put it away. Marking the open conversation unread
 *  means nothing (it is being read), so that entry is left out for it. */
export const menuActions = (r: Pick<SessionRow, 'pinned'>, state: { unread?: boolean; open?: boolean } = {}): MenuEntry[] => [
  { action: 'beside', label: 'Open beside' },
  { action: 'terminal', label: 'Open in terminal' },
  { action: 'ask', label: 'Ask in chat' },
  'divider',
  { action: 'rename', label: 'Rename' },
  r.pinned ? { action: 'unpin', label: 'Unpin' } : { action: 'pin', label: 'Pin' },
  ...(state.open ? [] : [state.unread ? { action: 'read' as const, label: 'Mark as read' } : { action: 'unread' as const, label: 'Mark as unread' }]),
  'divider',
  { action: 'copy-id', label: 'Copy ID' },
  { action: 'branch', label: 'Branch' },
  { action: 'export', label: 'Export' },
  'divider',
  { action: 'archive', label: 'Archive' },
  { action: 'delete', label: 'Delete' }
]

/** What "Ask in chat" says about a session: Hermes finds it by its id. */
export const askSession = (id: string, title?: string | null): string => askAbout(`the Hermes session "${title || 'Untitled'}" (${id})`)

/** The command that hands a session to Hermes's own terminal interface, as native Desktop's "Open in terminal" runs it.
 *  Null for an id that is not plainly an id: it is typed into a shell. */
export const terminalCommand = (sessionId: string): string | null => (/^[A-Za-z0-9._-]{1,200}$/.test(sessionId) ? `hermes --tui --resume ${sessionId}` : null)

/** A rename needs a visible title; the gateway trims it, so we do too. */
export function checkTitle(raw: string): { title: string } | { error: string } {
  const title = raw.trim()
  return title ? { title } : { error: 'A title cannot be empty.' }
}

/** Each action is one revision-fenced `session.mutate` (gateway/session_mutations.py; payloads per hermes_state_mutations.validate_action).
 *  Delete is also fenced by the execution generation: without it the gateway answers invalid_params (seen live). */
export function mutation(action: MutateAction, title = ''): { operation: string; payload: Record<string, unknown> } {
  switch (action) {
    case 'pin': return { operation: 'sidebar', payload: { pinned: true } }
    case 'unpin': return { operation: 'sidebar', payload: { pinned: false } }
    case 'rename': return { operation: 'rename', payload: { title } }
    case 'archive': return { operation: 'archive', payload: { archived: true } }
    case 'unarchive': return { operation: 'archive', payload: { archived: false } }
    case 'delete': return { operation: 'delete', payload: {} }
    // From the end of the conversation: a copy that carries on separately. The gateway answers with the new session's id.
    case 'branch': return { operation: 'branch', payload: {} }
    case 'read': return { operation: 'sidebar', payload: { unread: false } }
    case 'unread': return { operation: 'sidebar', payload: { unread: true } }
  }
}

type Request = <T>(method: string, params: Record<string, unknown>) => Promise<T>

/**
 * Metadata writes are fenced by the row's revision, which only session.resume reports: attach, read it, detach at once,
 * then write. The session open in the chat already holds a subscription (a second resume could replace it), so its
 * `known` revision is used instead. One retry on a revision conflict, which carries the fresh revision.
 */
export async function applyToSession(request: Request, id: string, action: MutateAction, opts: { title?: string; known?: number | null; generation?: number | null } = {}): Promise<Record<string, unknown>> {
  let generation = opts.generation ?? undefined
  let revision = opts.known ?? undefined
  let unopenable = false
  if (revision === undefined) {
    const resumed = await request<{ revision?: number; execution_generation?: number; subscription_id?: string }>('session.resume', { session_id: id, omit_messages: true }).catch(error => {
      // A conversation whose stored receipt no longer opens can still be deleted: the refusal of the first try brings its fences.
      if (action !== 'delete' || error?.data?.reason !== 'storage_unavailable') throw error
      unopenable = true
      return { revision: 0, execution_generation: 0, subscription_id: undefined }
    })
    // A watched session shares this subscription with its row's orb: detaching it would freeze that orb.
    if (resumed.subscription_id && !isWatched(id)) await request('session.detach', { session_id: id, subscription_id: resumed.subscription_id }).catch(() => {})
    revision = resumed.revision
    generation = resumed.execution_generation
  }
  for (let attempt = 0; ; attempt += 1) {
    try {
      return (await request<Record<string, unknown> | null>('session.mutate', { session_id: id, request_id: crypto.randomUUID(), expected_revision: revision, ...(action === 'delete' || action === 'branch' ? { expected_generation: generation } : {}), ...mutation(action, opts.title) })) ?? {}
    } catch (error) {
      const data = (error as { data?: { reason?: string; revision?: number; execution_generation?: number } })?.data
      if (attempt > 0 || !(data?.reason === 'revision_conflict' || (unopenable && data?.reason === 'stale_generation')) || data.revision === undefined) throw error
      revision = data.revision
      if (unopenable) generation = data.execution_generation
    }
  }
}
