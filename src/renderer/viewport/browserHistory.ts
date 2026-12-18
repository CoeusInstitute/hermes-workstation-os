import { create } from 'zustand'
import { followOtherWindows } from '../ui/crossWindow'
import { createJSONStorage, persist } from 'zustand/middleware'

/** Visited pages and completed/failed browser downloads for the daily-driver BrowserDock. */

export interface HistoryEntry {
  id: string
  url: string
  title: string
  at: number
}

export interface DownloadEntry {
  id: string
  filename: string
  path: string
  failed: boolean
  at: number
}

const MAX_HISTORY = 300
const MAX_DOWNLOADS = 100
const ID = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2))

export function isHistoryUrl(url: string): boolean {
  const clean = (url || '').trim()
  return /^https?:\/\//i.test(clean)
}

interface BrowserHistoryState {
  history: HistoryEntry[]
  downloads: DownloadEntry[]
  recordVisit(url: string, title?: string, now?: number): void
  removeVisit(id: string): void
  removeDuplicates(): number
  clearHistory(): void
  recordDownload(item: { filename: string; path: string; failed?: boolean }, now?: number): void
  removeDownload(id: string): void
  clearDownloads(): void
}

/** Removes duplicate visits by normalized URL (keeping the newest visit per unique URL). */
export function dedupeHistoryEntries(entries: readonly HistoryEntry[]): { items: HistoryEntry[]; removed: number } {
  const seen = new Set<string>()
  const items: HistoryEntry[] = []
  for (const entry of entries) {
    const key = normalizeUrlKey(entry.url)
    if (seen.has(key)) continue
    seen.add(key)
    items.push(entry)
  }
  return { items, removed: entries.length - items.length }
}

/** How many duplicate history entries would be removed by `dedupeHistoryEntries`. */
export function countDuplicateHistory(entries: readonly HistoryEntry[]): number {
  return dedupeHistoryEntries(entries).removed
}

export const useBrowserHistory = create<BrowserHistoryState>()(
  persist(
    (set, get) => ({
      history: [],
      downloads: [],
      recordVisit: (url, title, now = Date.now()) => {
        if (!isHistoryUrl(url)) return
        const cleanTitle = (title || '').trim() || url
        set(s => {
          const first = s.history[0]
          // Update title in place if the same URL just loaded or refreshed within two minutes.
          if (first && first.url === url && now - first.at < 120_000) {
            return { history: [{ ...first, title: cleanTitle, at: now }, ...s.history.slice(1)] }
          }
          const entry: HistoryEntry = { id: ID(), url, title: cleanTitle, at: now }
          return { history: [entry, ...s.history].slice(0, MAX_HISTORY) }
        })
      },
      removeVisit: id => set(s => ({ history: s.history.filter(h => h.id !== id) })),
      removeDuplicates: () => {
        const { items, removed } = dedupeHistoryEntries(get().history)
        if (removed > 0) set({ history: items })
        return removed
      },
      clearHistory: () => set({ history: [] }),
      recordDownload: (item, now = Date.now()) => {
        if (!item.filename) return
        set(s => ({
          downloads: [{ id: ID(), filename: item.filename, path: item.path, failed: Boolean(item.failed), at: now }, ...s.downloads].slice(0, MAX_DOWNLOADS)
        }))
      },
      removeDownload: id => set(s => ({ downloads: s.downloads.filter(d => d.id !== id) })),
      clearDownloads: () => set({ downloads: [] })
    }),
    {
      name: 'hermes-workstation:v1:browser-activity',
      storage: createJSONStorage(() => localStorage)
    }
  )
)
followOtherWindows(useBrowserHistory)

export function historyGroupLabel(at: number, now = Date.now()): 'Today' | 'Yesterday' | 'Earlier' {
  const startOfDay = (ts: number) => {
    const d = new Date(ts)
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  }
  const today = startOfDay(now)
  const day = startOfDay(at)
  if (day >= today) return 'Today'
  if (day >= today - 86_400_000) return 'Yesterday'
  return 'Earlier'
}

export interface AddressSuggestion {
  url: string
  title: string
  kind: 'bookmark' | 'history' | 'url' | 'search'
  at?: number
}

const normalizeUrlKey = (raw: string): string => {
  try {
    const u = new URL(raw.trim())
    const path = u.pathname.replace(/\/+$/, '') || '/'
    return `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}${path}${u.search}${u.hash}`
  } catch {
    return raw.trim().toLowerCase().replace(/\/+$/, '')
  }
}

const looksLikeAddress = (raw: string): boolean => {
  const t = raw.trim()
  if (!t) return false
  if (/^(https?|file|about):/i.test(t)) return true
  if (/^localhost(:|\/|$)/i.test(t)) return true
  return t.includes('.') && !/\s/.test(t)
}

const toAddressUrl = (raw: string): string => {
  const t = raw.trim()
  if (/^(https?|file|about):/i.test(t)) return t
  if (/^localhost(:|\/|$)/i.test(t)) return `http://${t}`
  if (t.includes('.') && !/\s/.test(t)) return `https://${t}`
  return `https://duckduckgo.com/?q=${encodeURIComponent(t)}`
}

/**
 * Ranks address-bar suggestions from browser history + saved bookmarks for live keystroke autocomplete (rev 73).
 * Deduplicates by normalized URL, prefers host/URL/title prefix matches and recency, and appends a direct Go/Search row.
 */
export function buildAddressSuggestions(
  query: string,
  history: readonly HistoryEntry[],
  bookmarks: readonly { kind: string; title?: string; url?: string }[] = [],
  limit = 8
): AddressSuggestion[] {
  const q = query.trim()
  const lower = q.toLowerCase()
  const tokens = lower ? lower.split(/\s+/).filter(Boolean) : []

  // Collect unique URLs across history (most recent first) and bookmarks.
  const byKey = new Map<string, { url: string; title: string; bookmarked: boolean; at: number }>()
  for (const h of history) {
    if (!isHistoryUrl(h.url)) continue
    const key = normalizeUrlKey(h.url)
    const prev = byKey.get(key)
    if (!prev) {
      byKey.set(key, { url: h.url, title: h.title || h.url, bookmarked: false, at: h.at })
    } else if (h.at > prev.at) {
      prev.at = h.at
      if (h.title && h.title !== h.url) prev.title = h.title
    }
  }
  for (const b of bookmarks) {
    if (b.kind !== 'link' || !b.url || !isHistoryUrl(b.url)) continue
    const key = normalizeUrlKey(b.url)
    const prev = byKey.get(key)
    if (!prev) {
      byKey.set(key, { url: b.url, title: (b.title || '').trim() || b.url, bookmarked: true, at: 0 })
    } else {
      prev.bookmarked = true
      if (b.title?.trim() && (!prev.title || prev.title === prev.url)) prev.title = b.title.trim()
    }
  }

  if (!tokens.length) {
    return [...byKey.values()]
      .sort((a, b) => (b.at - a.at) || Number(b.bookmarked) - Number(a.bookmarked))
      .slice(0, limit)
      .map(item => ({ url: item.url, title: item.title, kind: item.bookmarked ? 'bookmark' : 'history', at: item.at }))
  }

  const scored: Array<{ score: number; at: number; item: AddressSuggestion }> = []
  for (const entry of byKey.values()) {
    let host = ''
    let bare = entry.url.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '')
    try {
      const u = new URL(entry.url)
      host = u.hostname.toLowerCase().replace(/^www\./, '')
      bare = `${host}${u.pathname}${u.search}${u.hash}`.toLowerCase()
    } catch { /* fallback to bare */ }
    const titleLower = entry.title.toLowerCase()
    const hay = `${bare} ${titleLower}`
    if (!tokens.every(tok => hay.includes(tok))) continue

    let score = 0
    if (host.startsWith(lower)) score += 100
    else if (bare.startsWith(lower)) score += 85
    else if (titleLower.startsWith(lower) || titleLower.includes(` ${lower}`)) score += 65
    else if (host.includes(lower)) score += 50
    else if (titleLower.includes(lower)) score += 35
    else score += 25
    if (entry.bookmarked) score += 12
    scored.push({ score, at: entry.at, item: { url: entry.url, title: entry.title, kind: entry.bookmarked ? 'bookmark' : 'history', at: entry.at } })
  }

  scored.sort((a, b) => (b.score - a.score) || (b.at - a.at))
  const results = scored.slice(0, Math.max(1, limit - 1)).map(s => s.item)

  const directUrl = toAddressUrl(q)
  const isAddr = looksLikeAddress(q)
  const exactAlreadyTop = isAddr && results.length > 0 && normalizeUrlKey(results[0].url) === normalizeUrlKey(directUrl)
  if (!exactAlreadyTop) {
    const action: AddressSuggestion = isAddr
      ? { url: directUrl, title: directUrl.replace(/^https?:\/\//i, ''), kind: 'url' }
      : { url: directUrl, title: `Search for "${q}"`, kind: 'search' }
    // Put direct URL navigation at the bottom unless nothing matched; put search fallback at the bottom too so history wins Enter after ArrowDown.
    results.push(action)
  }
  return results.slice(0, limit)
}
