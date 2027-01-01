import { create } from 'zustand'
import type { InboxItem } from '../../shared/types'

interface InboxState {
  items: InboxItem[]; unread: number; loaded: boolean; available: boolean
  load(): Promise<void>
  markRead(session_id: string): Promise<void>
}

/** A gateway without the Inbox method answers JSON-RPC -32601 (or a plain "method not found"). */
const missingMethod = (error: unknown): boolean => {
  const text = String((error as Error)?.message ?? error)
  return (error as { code?: number })?.code === -32601 || text.includes('-32601') || /method not found|unknown method/i.test(text)
}

let loading: Promise<void> | null = null

/** The profile's Inbox: scheduled-job runs Hermes filed with `deliver=inbox`, read once and refreshed when schedules or sessions change. */
export const useInbox = create<InboxState>((set, get) => ({
  items: [],
  unread: 0,
  loaded: false,
  available: true,
  load: () => {
    if (loading) return loading
    if (!get().available) return Promise.resolve()
    loading = (async () => {
      try {
        const out = await window.gw.request<{ items?: InboxItem[]; unread_count?: number }>('inbox.list', { limit: 50 })
        const items = (Array.isArray(out?.items) ? out.items : []).filter(item => item && typeof item.session_id === 'string').map(item => ({
          session_id: item.session_id,
          job_id: String(item.job_id ?? ''),
          job_name: String(item.job_name ?? ''),
          delivered_at: Number(item.delivered_at ?? 0) || 0,
          preview: String(item.preview ?? ''),
          unread: item.unread === true,
          running: item.running === true
        }))
        const unread = typeof out?.unread_count === 'number' ? Math.max(0, out.unread_count) : items.filter(item => item.unread).length
        set({ items, unread, loaded: true, available: true })
      } catch (error) {
        if (missingMethod(error)) set({ available: false, loaded: true })
        else set({ loaded: true })
      } finally { loading = null }
    })()
    return loading
  },
  markRead: async session_id => {
    try {
      const out = await window.gw.request<{ session_id?: string; unread?: boolean }>('inbox.read', { session_id, read: true })
      set(state => {
        const items = state.items.map(item => (item.session_id === session_id ? { ...item, unread: out?.unread === true } : item))
        return { items, unread: items.filter(item => item.unread).length }
      })
    } catch { /* the item keeps its mark; opening it again asks again */ }
  }
}))

export const resetInbox = () => useInbox.setState({ items: [], unread: 0, loaded: false, available: true })
