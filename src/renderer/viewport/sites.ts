import { useBookmarks } from './bookmarks'
import { useLogins } from './logins'

/** The sites the user uses in the canvas's browser. Hermes is told of them, so a task on one of them can go through the
 *  canvas, where the user is likely signed in, instead of a browser that knows nothing of the user. Three sources, in this order:
 *  where the user has been (newest first), the sites the user saved a login for, and the sites the user bookmarked. Hosts only: no paths, no
 *  queries. Visits are kept in this window's own storage, like the bookmarks. */
const KEY = 'hermes-workstation:v1:sites'
const KEEP = 80

const read = (): Record<string, number> => { try { const value = JSON.parse(localStorage.getItem(KEY) || '{}'); return value && typeof value === 'object' ? value : {} } catch { return {} } }

/** The host of an address or of a site written without its scheme; empty for anything local or not a site. */
export function hostOf(value: string): string {
  let host = ''
  try { const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`); if (/^https?:$/.test(u.protocol)) host = u.host.replace(/^www\./, '').toLowerCase() } catch { /* not an address */ }
  return !host || !host.includes('.') || host === 'localhost' || /^127\.|^\[?::1/.test(host) ? '' : host
}

export function recordSite(url: string, now = Date.now()): void {
  const host = hostOf(url)
  if (!host) return
  const sites = read()
  if (now - (sites[host] ?? 0) < 60_000) return // one write a minute per site is enough
  sites[host] = now
  const kept = Object.entries(sites).sort((a, b) => b[1] - a[1]).slice(0, KEEP)
  try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept))) } catch { /* storage full: the list is a convenience */ }
}

/** Visits first (newest first), then saved logins, then bookmarks, each site once. */
export function mergeSites(visits: Record<string, number>, logins: string[], bookmarks: string[]): Array<{ host: string; last: number }> {
  const out = new Map<string, number>()
  for (const [host, last] of Object.entries(visits).sort((a, b) => b[1] - a[1])) out.set(host, last)
  for (const value of [...logins, ...bookmarks]) { const host = hostOf(value); if (host && !out.has(host)) out.set(host, 0) }
  return [...out].map(([host, last]) => ({ host, last }))
}

export function knownSites(): Array<{ host: string; last: number }> {
  const logins = useLogins.getState()
  if (!logins.loaded) void logins.refresh() // read once, for the next question; this one goes without them
  return mergeSites(read(), logins.items.map(login => login.site), useBookmarks.getState().nodes.filter(node => node.kind === 'link' && node.url).map(node => node.url!))
}
