/** A browser or file tab on its way between the canvas and a popout window of its own (revisions 51 & 99), and what may make the trip.
 *  Shared by main (which checks what a window sends) and the windows.
 *  `id` (revision 52) is the tab's own id: it travels with the tab, so the number Hermes knows it by stays the same in either window. */
import type { BrowserProfile } from './browserProfiles'

export type PopoutTab =
  | { kind: 'web'; url: string; title?: string; favicon?: string; id?: string; owner?: string; profile?: BrowserProfile }
  | { kind: 'mail'; account: 'outlook' | 'gmail' | 'gmail-work'; url?: string; title?: string; favicon?: string; id?: string; owner?: string; profile?: BrowserProfile }
  | { kind: 'file'; path: string; title?: string; id?: string; owner?: string }

/** What a popout window may hand back to the canvas: any popout tab (web, mail, or file). */
export type DockItem = PopoutTab

/** As many popout windows as this may be open at once; a slot is the window's name in the stored tabs and the saved positions. */
export const MAX_POPOUTS = 8

const MAX_URL = 8192
const text = (raw: unknown, max: number): string | undefined => (typeof raw === 'string' && raw.trim() ? raw.slice(0, max) : undefined)
/** A web address a tab may show: http, https, or the empty page a new tab starts on. Never `file:` (a file opens as a file tab, in a session of its own). */
const webUrl = (raw: unknown): string | undefined => {
  if (typeof raw !== 'string' || raw.length > MAX_URL) return undefined
  if (raw === 'about:blank') return raw
  try { return ['http:', 'https:'].includes(new URL(raw).protocol) ? raw : undefined } catch { return undefined }
}
/** A safe local Windows absolute file path (rejects relative paths, UNC `\\` / `//`, NUL bytes, and overly long paths). */
const localFilePath = (raw: unknown): string | undefined => {
  if (typeof raw !== 'string' || raw.length > 1024 || raw.includes('\0')) return undefined
  const trimmed = raw.trim()
  return /^[A-Za-z]:[\\/]/.test(trimmed) ? trimmed : undefined
}
// An icon address as a tab may keep it: https only, never a data: address (those stay in the window that received them).
const icon = (raw: unknown): string | undefined => (typeof raw === 'string' && raw.length <= 2048 && /^https:\/\//i.test(raw) ? raw : undefined)
/** A tab id as the windows make them (a UUID); anything else is dropped and the tab gets a new one. */
const tabId = (raw: unknown): string | undefined => (typeof raw === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw) ? raw.toLowerCase() : undefined)
/** A Hermes session id that opened a tab, carried across window moves so background sessions keep ownership of their own tabs. */
const ownerId = (raw: unknown): string | undefined => (typeof raw === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(raw) ? raw : undefined)
const without = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T

const profileOf = (raw: unknown): BrowserProfile | undefined => (raw === 'personal' ? 'personal' : raw === 'work' ? 'work' : undefined)

/** The tab a window asked to move, reduced to what a tab holds; null for anything else. */
export function cleanPopoutTab(raw: unknown): PopoutTab | null {
  const t = raw as { kind?: unknown; url?: unknown; path?: unknown; account?: unknown; title?: unknown; favicon?: unknown; id?: unknown; owner?: unknown; profile?: unknown } | null
  if (!t || typeof t !== 'object') return null
  const profile = profileOf(t.profile)
  if (t.kind === 'web') { const url = webUrl(t.url); return url ? without({ kind: 'web' as const, url, title: text(t.title, 300), favicon: icon(t.favicon), id: tabId(t.id), owner: ownerId(t.owner), profile }) : null }
  if (t.kind === 'mail' && (t.account === 'outlook' || t.account === 'gmail' || t.account === 'gmail-work')) return without({ kind: 'mail' as const, account: t.account as 'outlook' | 'gmail' | 'gmail-work', url: webUrl(t.url), title: text(t.title, 300), favicon: icon(t.favicon), id: tabId(t.id), owner: ownerId(t.owner), profile })
  if (t.kind === 'file') { const path = localFilePath(t.path); return path ? without({ kind: 'file' as const, path, title: text(t.title, 300), id: tabId(t.id), owner: ownerId(t.owner) }) : null }
  return null
}

/** A tab of a popout window as that window reports it (revisions 52 & 99), so the Workstation window can name it to Hermes and
 *  send Hermes's actions to the window that holds it. Kept in memory only: titles and live view notes are never written to disk. */
export interface RemoteTab {
  id: string
  kind: 'web' | 'mail' | 'file'
  url?: string
  path?: string
  account?: 'outlook' | 'gmail' | 'gmail-work'
  title?: string
  active?: boolean
  owner?: string
  profile?: BrowserProfile
  viewNote?: string
  dirty?: boolean
}
export const MAX_REMOTE_TABS = 60

/** What a popout window says its tabs are, reduced to that; a tab without a proper id is left out (it could not be named). */
export function cleanRemoteTabs(raw: unknown): RemoteTab[] {
  if (!Array.isArray(raw)) return []
  const out: RemoteTab[] = []
  const seen = new Set<string>()
  for (const item of raw.slice(0, MAX_REMOTE_TABS)) {
    const tab = cleanPopoutTab(item)
    if (!tab?.id || seen.has(tab.id)) continue
    seen.add(tab.id)
    const meta = item as { active?: unknown; viewNote?: unknown; dirty?: unknown }
    out.push(without({
      id: tab.id,
      kind: tab.kind,
      url: tab.kind === 'file' ? undefined : tab.url,
      path: tab.kind === 'file' ? tab.path : undefined,
      account: tab.kind === 'mail' ? tab.account : undefined,
      title: tab.title,
      active: meta.active === true ? true : undefined,
      owner: tab.owner,
      profile: tab.kind === 'file' ? undefined : tab.profile,
      viewNote: tab.kind === 'file' ? text(meta.viewNote, 60) : undefined,
      dirty: tab.kind === 'file' && meta.dirty === true ? true : undefined
    }))
  }
  return out
}

/** What the Workstation window may ask of a tab in a popout window: bridge actions on that tab, and nothing of the window's own. */
export const FAR_ACTIONS = ['read', 'act', 'loginFill', 'close', 'activate'] as const
export type FarAction = typeof FAR_ACTIONS[number]

/** What a popout window may send back to the canvas. A file is named by a full local Windows path only; the canvas opens it through its own guarded reader. */
export function cleanDockItem(raw: unknown): DockItem | null {
  return cleanPopoutTab(raw)
}

/** The first free slot, or null when every one is in use. */
export const freeSlot = (used: Iterable<string>): string | null => {
  const taken = new Set(used)
  for (let n = 1; n <= MAX_POPOUTS; n += 1) if (!taken.has(String(n))) return String(n)
  return null
}

/** A popout window's saved screen geometry for tab loadouts. */
export interface PopoutBounds { x: number; y: number; width: number; height: number }

/** A complete popout window snapshot (position, maximized state, ordered tabs, active tab) for saving/restoring loadouts. */
export interface PopoutWindowSpec {
  slot?: string
  bounds?: PopoutBounds
  maximized?: boolean
  tabs: PopoutTab[]
  activeIndex?: number
}

const finiteCoord = (v: unknown, min: number, max: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? Math.round(v) : null

export function cleanPopoutBounds(raw: unknown): PopoutBounds | undefined {
  const b = raw as Record<string, unknown> | null
  if (!b || typeof b !== 'object') return undefined
  const x = finiteCoord(b.x, -50_000, 50_000)
  const y = finiteCoord(b.y, -50_000, 50_000)
  const width = finiteCoord(b.width, 320, 12_000)
  const height = finiteCoord(b.height, 240, 12_000)
  return x !== null && y !== null && width !== null && height !== null ? { x, y, width, height } : undefined
}

/** Validates a multi-tab popout window payload sent from the Workstation window to main when restoring a saved loadout. */
export function cleanPopoutWindowSpec(raw: unknown): PopoutWindowSpec | null {
  const w = raw as { slot?: unknown; bounds?: unknown; maximized?: unknown; tabs?: unknown; activeIndex?: unknown } | null
  if (!w || typeof w !== 'object' || !Array.isArray(w.tabs)) return null
  const tabs: PopoutTab[] = []
  for (const item of w.tabs.slice(0, MAX_REMOTE_TABS)) {
    const clean = cleanPopoutTab(item)
    if (clean) tabs.push(clean)
  }
  if (tabs.length === 0) return null
  const bounds = cleanPopoutBounds(w.bounds)
  const idx = typeof w.activeIndex === 'number' && Number.isInteger(w.activeIndex) && w.activeIndex >= 0 && w.activeIndex < tabs.length ? w.activeIndex : 0
  return without({
    slot: isSlot(w.slot) ? w.slot : undefined,
    bounds,
    maximized: w.maximized === true ? true : undefined,
    tabs,
    activeIndex: idx
  })
}

/** A slot as it may appear in a window's address: '1' to '8'. */
export const isSlot = (raw: unknown): raw is string => typeof raw === 'string' && /^[1-8]$/.test(raw)

/** One transferred tab arriving in another Workstation or popout window, optionally at a specific strip slot. */
export interface TabTransfer { tab: PopoutTab; insertIndex?: number }

/** Outcome of dropping a dragged tab outside its source window. */
export type PopoutDropOutcome = 'claimed' | 'merged' | 'opened' | 'moved' | 'full' | 'ignored'

export interface DropWindowCandidate<T = unknown> {
  window: T
  bounds: PopoutBounds
  focusedAt: number
  visible: boolean
  minimized: boolean
}

/** Picks the topmost visible, non-minimized window whose bounds contain `point`, breaking ties by most recent focus. */
export function pickDropTargetWindow<T>(point: { x: number; y: number }, candidates: readonly DropWindowCandidate<T>[]): T | null {
  let best: DropWindowCandidate<T> | null = null
  for (const c of candidates) {
    if (!c.visible || c.minimized) continue
    const b = c.bounds
    if (point.x < b.x || point.x > b.x + b.width || point.y < b.y || point.y > b.y + b.height) continue
    if (!best || c.focusedAt >= best.focusedAt) best = c
  }
  return best ? best.window : null
}
