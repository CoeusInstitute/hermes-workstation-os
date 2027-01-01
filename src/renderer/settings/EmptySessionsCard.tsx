import { useCallback, useEffect, useState } from 'react'
import { useGatewayEpoch } from '../shell/ConnectionBanner'
import { useSessions } from '../sessions/useSessions'
import { ipcMessage } from '../ui/ipcMessage'
import { useTwoClick } from '../ui/twoClick'

/** Empty-conversation clean-up: conversations with no stored messages at all, never live or archived ones. */
export function EmptySessionsCard() {
  const [count, setCount] = useState<number | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const twoClick = useTwoClick()
  const gatewayEpoch = useGatewayEpoch()

  const load = useCallback(async () => {
    try {
      const res = await window.settings.sessionsEmptyCount()
      setCount(Number(res?.count) || 0)
      setProblem(null)
    } catch (err) {
      setCount(null)
      setProblem(ipcMessage(err))
    }
  }, [])
  useEffect(() => { void load() }, [load, gatewayEpoch])

  const remove = async () => {
    if (busy) return
    setBusy(true); setProblem(null); setNotice(null)
    try {
      const res = await window.settings.sessionsEmptyDelete()
      const deleted = Number(res?.deleted) || 0
      setNotice(`Deleted ${deleted} empty ${deleted === 1 ? 'conversation' : 'conversations'}.`)
      void useSessions.getState().load()
      await load()
    } catch (err) { setProblem(ipcMessage(err)) } finally { setBusy(false) }
  }

  const armed = twoClick.armed === 'sessions-empty-delete'
  return (
    <section className="set-card" aria-label="Empty conversations" data-empty-sessions>
      <div className="set-card-head">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-medium text-tx">Empty conversations</h3>
          <p className="mt-0.5 text-xs text-tx2">Deletes conversations that have no stored messages at all. Conversations still running and archived ones are skipped. A deleted conversation cannot be brought back.</p>
        </div>
      </div>
      <div className="set-row flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-tx">Delete empty conversations{count !== null ? ` (${count})` : ''}</div>
          <p className="mt-0.5 text-xs text-tx2">{count === 0 ? 'There are no empty conversations to delete.' : 'Reads how many there are first, then deletes them all.'}</p>
        </div>
        {problem && count === null ? (
          <p className="text-xs text-rk" role="alert">Could not count empty conversations: {problem}</p>
        ) : count !== null ? (
          <button type="button" className={`btn btn-quiet !h-7 text-xs ${armed ? '!text-rk' : ''}`} disabled={busy || count === 0}
            title={count === 0 ? 'There are no empty conversations to delete' : armed ? 'Click again to delete every empty conversation. They cannot be brought back.' : 'Delete every empty conversation. Takes a second click.'}
            onClick={() => { if (twoClick.confirm('sessions-empty-delete')) void remove() }}>
            {busy ? 'Deleting...' : armed ? `Confirm delete (${count})` : `Delete empty conversations (${count})`}
          </button>
        ) : <span className="text-xs text-tx3">Counting empty conversations...</span>}
      </div>
      {notice ? <p className="px-4 py-2 text-xs text-ps" role="status">{notice}</p> : null}
      {problem && count !== null ? <p className="px-4 py-2 text-xs text-rk" role="alert">{problem}</p> : null}
    </section>
  )
}
