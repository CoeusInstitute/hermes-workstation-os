import { Pencil } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useDrafts } from '../chat/drafts'
import { liveStores, openBeside } from '../chat/panes'
import { useTurnPins } from '../chat/turnPins'
import { parseGatewayError } from '../chat/useChat'
import { Modal } from '../ui/Modal'
import { restoreFocus } from '../ui/restoreFocus'
import { TerminalLoader, TerminalSpinner } from '../ui/TerminalLoader'
import { terminalReady } from '../viewport/terminalRegistry'
import { openTerminal, useTabs } from '../viewport/useTabs'
import { exportSession } from './exportSession'
import type { SessionRow } from './groupSessions'
import { useOpenTabs } from './openTabs'
import { applyToSession, checkTitle, type MutateAction, terminalCommand } from './rowActions'
import { useSessions } from './useSessions'

const toast = (text: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail: text }))
const gatewayRequest = async <T,>(method: string, params: Record<string, unknown>): Promise<T> => {
  try { return await window.gw.request<T>(method, params) } catch (error) { throw parseGatewayError(error) }
}

/** Tells Hermes a conversation was read, or marks it unread, for every device. Never attaches (reading must not): an unknown revision is guessed, and
 *  the refusal brings the right one. `atOnce` (the user's own click) changes the row before Hermes answers, and a write that fails puts Hermes's answer back. The automatic report leaves the row alone:
 *  changed and put back, it would look newly unread and be reported again without end. */
export async function shareRead(row: SessionRow, read: boolean, atOnce: boolean): Promise<void> {
  const live = liveStores().map(s => s.getState()).find(s => s.sessionId === row.session_id)
  // shortcut: a list already on its way when this lands shows the old state until the next one; guard the row for a few seconds if that is ever seen.
  if (atOnce) useSessions.setState(s => ({ rows: s.rows.map(r => (r.session_id === row.session_id ? { ...r, unread: !read, last_read_at: read ? Date.now() / 1000 : 0 } : r)) }))
  try { await applyToSession(gatewayRequest, row.session_id, read ? 'read' : 'unread', { known: live?.revision ?? 0 }) } catch (error) { if (atOnce) void useSessions.getState().load(); throw error }
}

/** Runs a revision/generation-fenced gateway mutation on a session (pin, rename, branch, archive, delete) and syncs UI state across right column + beside panes. */
export async function mutateSession(row: SessionRow, action: MutateAction, title?: string): Promise<void> {
  // Look up fences across all live stores (right column + beside panes) so mutating a beside-pane session never triggers a redundant `session.resume`.
  const live = liveStores().map(s => s.getState()).find(s => s.sessionId === row.session_id)
  const done = await applyToSession(gatewayRequest, row.session_id, action, {
    title,
    known: live?.revision ?? undefined,
    generation: live?.generation ?? undefined
  })
  if (action === 'delete') {
    useDrafts.getState().clearDraft(row.session_id)
    useTurnPins.getState().clearSession(row.session_id)
  }
  if (action === 'archive' || action === 'delete') {
    const tabs = useOpenTabs.getState()
    if (tabs.ids.includes(row.session_id)) tabs.set(tabs.ids.filter(t => t !== row.session_id))
  }
  await useSessions.getState().load()
  if (action === 'branch' && typeof done.branched_session_id === 'string') useSessions.getState().select(done.branched_session_id)
  // `select(null)` drives `App.tsx`'s subscription to open the new session once (avoiding double `chat.open(null)` warm-session races).
  if ((action === 'archive' || action === 'delete') && useSessions.getState().selected === row.session_id) {
    useSessions.getState().select(null)
  }
}

export function copySessionId(sessionId: string): void {
  void window.shell.copy(sessionId).then(ok => { if (ok) toast('Session ID copied') })
}

export function openSessionBeside(sessionId: string): void {
  openBeside(sessionId)
}

export async function openSessionInTerminal(sessionId: string): Promise<void> {
  const command = terminalCommand(sessionId)
  if (!command) throw new Error('This session has an id that cannot be typed into a terminal.')
  openTerminal()
  const terminal = await terminalReady(useTabs.getState().active)
  terminal.type(`${command}\r`)
}

export async function exportSessionWithToast(row: SessionRow): Promise<void> {
  const path = await exportSession(row)
  if (path) toast(`Exported to ${path}`)
}

/** Compact glass modal for renaming a session from its right-panel tab without cramping a narrow tab strip. */
export function RenameDialog({ initial, busy, error, onSave, onCancel }: {
  initial: string; busy: boolean; error: string; onSave(title: string): void; onCancel(): void
}) {
  const [value, setValue] = useState(initial)
  const [localError, setLocalError] = useState('')
  const from = useRef(document.activeElement)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const previous = from.current
    input.current?.focus()
    input.current?.select()
    return () => restoreFocus(previous)
  }, [])
  const submit = () => {
    const checked = checkTitle(value)
    if ('error' in checked) { setLocalError(checked.error); return }
    setLocalError('')
    onSave(checked.title)
  }
  const shownError = localError || error
  return (
    <Modal
      title="Rename session"
      ariaLabel="Rename session"
      icon={<Pencil size={14} strokeWidth={1.6} />}
      widthClass="w-[min(400px,92vw)]"
      closeDisabled={busy}
      asForm
      onClose={onCancel}
      onSubmit={submit}
      footer={
        <>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onCancel}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? <TerminalSpinner /> : null}
            <span>{busy ? 'Saving…' : 'Save'}</span>
          </button>
        </>
      }
    >
      <input ref={input} className="input h-9 w-full text-sm" value={value} disabled={busy} aria-label="Session title"
        onChange={e => { setValue(e.target.value); if (localError) setLocalError('') }} />
      {busy ? <TerminalLoader className="mt-3" label="Updating session title" /> : null}
      {shownError ? <p role="alert" className="mt-2.5 rounded-md bg-rks px-2.5 py-2 text-xs text-rk">{shownError}</p> : null}
    </Modal>
  )
}
