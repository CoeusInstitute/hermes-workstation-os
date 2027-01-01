import { useCallback, useEffect, useState } from 'react'
import { useGatewayEpoch } from '../shell/ConnectionBanner'
import { ipcMessage } from '../ui/ipcMessage'
import { useTwoClick } from '../ui/twoClick'

interface PendingWrite {
  id: string
  target?: string
  action?: string
  created_at?: number
  summary?: string
  stale?: boolean
  unpinned?: boolean
  origin?: string
}

/** Memory writes Hermes staged while `memory.write_approval` is on: approve or discard them here. */
export function MemoryPendingCard() {
  const [data, setData] = useState<{ write_approval?: boolean; items?: PendingWrite[] } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const twoClick = useTwoClick()
  const gatewayEpoch = useGatewayEpoch()

  const load = useCallback(async () => {
    try {
      setData(await window.settings.memoryPending())
      setProblem(null)
    } catch (err) {
      setProblem(ipcMessage(err))
    }
  }, [])
  useEffect(() => { void load() }, [load, gatewayEpoch])

  const act = async (id: string, kind: 'approve' | 'discard', ids?: string[]) => {
    setBusy(true); setProblem(null); setNotice(null)
    try {
      let count = 0
      let failed = 0
      let warnings = ''
      if (kind === 'approve') {
        const res = await window.settings.memoryPendingApprove(id, ids)
        count = res?.applied ?? 0
        failed = res?.failed?.length ?? 0
        warnings = res?.warnings?.length ? ` ${res.warnings.join(' ')}` : ''
      } else {
        const res = await window.settings.memoryPendingDiscard(id, ids)
        count = res?.discarded ?? 0
        failed = res?.failed?.length ?? 0
      }
      setNotice(`${kind === 'approve' ? 'Approved' : 'Discarded'} ${count} pending ${count === 1 ? 'write' : 'writes'}${failed ? `; ${failed} failed` : ''}.${warnings}`)
      await load()
    } catch (err) {
      setProblem(ipcMessage(err))
    } finally { setBusy(false) }
  }

  if (problem && !data) {
    return (
      <section className="set-card p-4" aria-label="Pending memory writes">
        <p className="text-xs text-ng">Hermes did not list pending memory writes{problem ? `: ${problem}` : '.'}</p>
      </section>
    )
  }
  if (!data) return null
  const items = Array.isArray(data.items) ? data.items : []
  if (items.length === 0 && !data.write_approval) return null
  const allIds = items.map(item => item.id)
  const armed = (id: string) => twoClick.armed === id

  return (
    <section className="set-card" aria-label="Pending memory writes" data-memory-pending>
      <div className="set-card-head flex-wrap items-center gap-3">
        <div className="min-w-[200px] flex-1">
          <h3 className="text-base font-medium text-tx">Pending Memory Writes</h3>
          <p className="mt-0.5 text-xs text-tx2">
            {items.length
              ? `Hermes is holding ${items.length} ${items.length === 1 ? 'write' : 'writes'} until you approve or discard ${items.length === 1 ? 'it' : 'them'}.`
              : 'Memory write approval is on. Writes Hermes stages while it works will wait here.'}
          </p>
        </div>
        {items.length > 1 ? (
          <div className="flex items-center gap-2">
            <button type="button" className={`btn btn-quiet !h-7 text-xs ${armed('pending:approve-all') ? '!text-rk' : ''}`} disabled={busy}
              title={armed('pending:approve-all') ? 'Click again to approve every pending memory write shown above.' : 'Approve every pending memory write listed here. Takes a second click.'}
              onClick={() => { if (twoClick.confirm('pending:approve-all')) void act('all', 'approve', allIds) }}>
              {armed('pending:approve-all') ? 'Confirm approve all' : 'Approve all'}
            </button>
            <button type="button" className={`btn btn-quiet !h-7 text-xs ${armed('pending:discard-all') ? '!text-rk' : ''}`} disabled={busy}
              title={armed('pending:discard-all') ? 'Click again to discard every pending memory write shown above.' : 'Discard every pending memory write listed here. Takes a second click.'}
              onClick={() => { if (twoClick.confirm('pending:discard-all')) void act('all', 'discard', allIds) }}>
              {armed('pending:discard-all') ? 'Confirm discard all' : 'Discard all'}
            </button>
          </div>
        ) : null}
      </div>
      {notice ? <p className="px-4 py-2 text-xs text-ps" role="status">{notice}</p> : null}
      {problem && data ? <p className="px-4 py-2 text-xs text-rk" role="alert">{problem}</p> : null}
      {items.map(item => {
        const approveId = `pending:approve:${item.id}`
        const discardId = `pending:discard:${item.id}`
        const when = typeof item.created_at === 'number' && item.created_at > 0 ? new Date(item.created_at * 1000).toLocaleString() : ''
        return (
          <div key={item.id} className="set-row flex flex-wrap items-start gap-3" data-pending-id={item.id}>
            <div className="min-w-[220px] flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-tx">{item.summary || `${item.action || 'write'} · ${item.target || 'memory'}`}</span>
                {item.target ? <span className="set-chip num bg-sf3 text-tx3">{item.target}</span> : null}
                {item.stale ? <span className="set-chip bg-ng/15 text-ng">Out of date</span> : null}
                {item.unpinned ? <span className="set-chip bg-sf3 text-tx3">Not pinned</span> : null}
              </div>
              <p className="num mt-0.5 text-xs text-tx3">{[item.action, typeWords(item.origin), when].filter(Boolean).join(' · ')}</p>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" className={`btn btn-quiet !h-7 text-xs ${armed(approveId) ? 'text-ps' : ''}`} disabled={busy}
                title={armed(approveId) ? 'Click again to apply this memory write.' : 'Apply this memory write to Hermes memory. Takes a second click.'}
                onClick={() => { if (twoClick.confirm(approveId)) void act(item.id, 'approve') }}>
                {armed(approveId) ? 'Confirm approve' : 'Approve'}
              </button>
              <button type="button" className={`btn btn-quiet !h-7 text-xs ${armed(discardId) ? 'text-rk' : ''}`} disabled={busy}
                title={armed(discardId) ? 'Click again to discard this memory write. It is not applied.' : 'Discard this memory write. Takes a second click.'}
                onClick={() => { if (twoClick.confirm(discardId)) void act(item.id, 'discard') }}>
                {armed(discardId) ? 'Confirm discard' : 'Discard'}
              </button>
            </div>
          </div>
        )
      })}
    </section>
  )
}

const typeWords = (origin?: string): string => (origin ? (origin === 'foreground' ? 'from this chat' : origin.replace(/_/g, ' ')) : '')
