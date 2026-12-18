import { AlertTriangle, Trash2 } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Modal } from '../ui/Modal'
import { restoreFocus } from '../ui/restoreFocus'
import { TerminalLoader, TerminalSpinner } from '../ui/TerminalLoader'

export function DeleteDialog({ title, busy, error, onDelete, onKeep }: { title: string; busy: boolean; error: string; onDelete(): void; onKeep(): void }) {
  const from = useRef(document.activeElement) // read in render, before the autofocus below moves it
  useEffect(() => {
    const previous = from.current
    return () => restoreFocus(previous)
  }, [])
  return (
    <Modal
      title="Delete this session?"
      subtitle="Permanent action"
      ariaLabel="Delete session"
      tone="danger"
      icon={<AlertTriangle size={15} strokeWidth={1.6} />}
      widthClass="w-[min(420px,92vw)]"
      closeDisabled={busy}
      onClose={onKeep}
      footer={
        <>
          <button type="button" className="btn btn-secondary" autoFocus disabled={busy} onClick={onKeep}>Keep it</button>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={onDelete}>
            {busy ? <TerminalSpinner tone="danger" /> : <Trash2 size={13} strokeWidth={1.6} />}
            <span>{busy ? 'Deleting…' : 'Delete session'}</span>
          </button>
        </>
      }
    >
      <p className="text-tx2">
        Removing <span className="font-medium text-tx">&quot;{title}&quot;</span> permanently erases its transcript from Hermes.
        <span className="mt-1 block text-xs text-rk">This cannot be undone.</span>
      </p>
      {busy ? <TerminalLoader className="mt-3" tone="danger" label="Purging session transcript" detail="Syncing" /> : null}
      {error ? <p role="alert" className="mt-3 rounded-md bg-rks px-2.5 py-2 text-xs text-rk">{error}</p> : null}
    </Modal>
  )
}
