import { Inbox } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useSessions } from '../sessions/useSessions'
import { useInbox } from './inboxStore'

const ago = (seconds: number) => {
  const m = Math.max(0, Math.round(Date.now() / 1000 - seconds) / 60)
  return m < 1 ? 'just now' : m < 60 ? `${Math.round(m)} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`
}

/** Results Hermes filed into the Inbox. The unread count sits on the header, so it is seen without opening anything. */
export function InboxSection({ collapsible = false, showEmpty = false, onOpen }: { collapsible?: boolean; showEmpty?: boolean; onOpen?(id: string): void }) {
  const items = useInbox(s => s.items)
  const unread = useInbox(s => s.unread)
  const available = useInbox(s => s.available)
  const loaded = useInbox(s => s.loaded)
  const load = useInbox(s => s.load)
  const markRead = useInbox(s => s.markRead)
  const [open, setOpen] = useState(!collapsible)
  useEffect(() => { void load() }, [load])

  if (!available) return null
  if (!showEmpty && items.length === 0 && unread === 0) return null
  const openItem = (id: string, wasUnread: boolean) => {
    useSessions.getState().select(id)
    if (wasUnread) void markRead(id)
    onOpen?.(id)
  }
  const rows = (
    <ul className="space-y-0.5" aria-label="Inbox results">
      {items.length === 0 ? <li className="px-2 py-1.5 sb-meta">{loaded ? 'Nothing in the Inbox yet.' : 'Reading the Inbox...'}</li> : items.map(item => (
        <li key={item.session_id}>
          <button type="button" data-inbox-item={item.session_id} className="row w-full !items-start flex-col !gap-0 !py-1.5 text-left" title={item.preview || item.job_name}
            onClick={() => openItem(item.session_id, item.unread)}>
            <span className="flex w-full items-center gap-2">
              {item.unread ? <span data-inbox-unread-dot className="h-1.5 w-1.5 shrink-0 rounded-full bg-ac" title="Unread" /> : <span className="h-1.5 w-1.5 shrink-0" />}
              <span className="min-w-0 flex-1 truncate text-sm text-tx2">{item.job_name || 'Scheduled run'}</span>
              <span className="num shrink-0 sb-meta">{ago(item.delivered_at)}</span>
            </span>
            {item.preview ? <span className="num w-full truncate pl-3.5 sb-meta">{item.preview}</span> : null}
          </button>
        </li>
      ))}
    </ul>
  )
  return (
    <section data-inbox className="px-1">
      {collapsible ? (
        <button type="button" className="flex w-full items-center gap-2 px-2 pb-1 pt-3 text-left hover:text-tx" aria-expanded={open}
          title={unread ? `${unread} unread ${unread === 1 ? 'result' : 'results'} in the Inbox` : 'Results of scheduled jobs filed to the Inbox'}
          onClick={() => setOpen(v => !v)}>
          <Inbox size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
          <span className="sb-label shrink-0">Inbox</span>
          {unread > 0 ? <span data-inbox-unread className="num rounded-full bg-ac/15 px-1.5 text-xs font-medium text-act">{unread}</span> : null}
        </button>
      ) : (
        <div className="flex items-center gap-2 px-2 pb-1 pt-2">
          <Inbox size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
          <span className="sb-label shrink-0">Inbox</span>
          {unread > 0 ? <span data-inbox-unread className="num rounded-full bg-ac/15 px-1.5 text-xs font-medium text-act">{unread}</span> : null}
        </div>
      )}
      {open ? rows : null}
    </section>
  )
}
