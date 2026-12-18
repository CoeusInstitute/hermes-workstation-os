/** Ids of tabs that have been active at least once this run; a browser tab only gets a <webview> after that. */
export const withActive = (seen: ReadonlySet<string>, active: string): ReadonlySet<string> =>
  seen.has(active) ? seen : new Set(seen).add(active)

/** Removes slept tab ids from the mounted set without allocating when none were present. */
export function withoutIds(seen: ReadonlySet<string>, ids: Iterable<string>): ReadonlySet<string> {
  let next: Set<string> | null = null
  for (const id of ids) {
    if (!seen.has(id)) continue
    next ??= new Set(seen)
    next.delete(id)
  }
  return next ?? seen
}

const sleepHolds = new Set<string>()
/** Marks a tab as holding unsaved in-page state (e.g. queued Annotate pins) so idle Tab Sleeping will not discard it. */
export function setTabSleepHold(id: string, held: boolean): void {
  if (held) sleepHolds.add(id)
  else sleepHolds.delete(id)
}
export const isTabSleepHeld = (id: string): boolean => sleepHolds.has(id)

export interface SleepGuard {
  active: string
  recordingTabId?: string | null
  isAudible?: (id: string) => boolean
  isPiloted?: (id: string) => boolean
  isHeld?: (id: string) => boolean
  isPinned?: (id: string) => boolean
}

const KEEP_AWAKE_MAIL_HOSTS = new Set([
  'mail.google.com',
  'outlook.cloud.microsoft',
  'outlook.office.com',
  'outlook.office365.com',
  'outlook.live.com'
])

/** Mail tabs and Gmail/Outlook web tabs stay awake by default unless explicitly opted into sleeping. */
export function isDefaultKeepAwake(tab: { kind: string; url?: string }): boolean {
  if (tab.kind === 'mail') return true
  if (tab.kind !== 'web' || !tab.url) return false
  try { return KEEP_AWAKE_MAIL_HOSTS.has(new URL(tab.url).hostname.toLowerCase()) } catch { return false }
}

/** Whether a web/mail tab is protected from automatic idle & LRU sleeping. */
export function isTabKeptAwake(tab: { kind: string; url?: string; keepAwake?: boolean }): boolean {
  if (tab.kind !== 'web' && tab.kind !== 'mail') return false
  if (typeof tab.keepAwake === 'boolean') return tab.keepAwake
  return isDefaultKeepAwake(tab)
}

/** Whether a background tab can safely be unmounted to reclaim its renderer process (signed-in cookies stay in persist:hw-browser). */
export function canSleepTab(tab: { id: string; kind: string }, guard: SleepGuard): boolean {
  if (tab.kind !== 'web' && tab.kind !== 'mail') return false
  if (tab.id === guard.active) return false
  if (guard.recordingTabId && tab.id === guard.recordingTabId) return false
  if (guard.isAudible?.(tab.id)) return false
  if (guard.isPiloted?.(tab.id)) return false
  if (guard.isHeld?.(tab.id)) return false
  if (guard.isPinned?.(tab.id)) return false
  return true
}

/** Default inactivity window (12 min) before a background web/mail tab's <webview> is unmounted automatically. */
export const IDLE_SLEEP_MS = 12 * 60_000

/** Maximum number of simultaneously mounted web/mail tabs kept hot in RAM before oldest idle background tabs sleep. */
export const MAX_HOT_PAGE_TABS = 5

/** Maximum number of simultaneously mounted clean file tabs kept hot in RAM (PDF webviews, videos, parsed decks/sheets) before oldest idle background file tabs sleep. */
export const MAX_HOT_FILE_TABS = 6

export interface FileSleepGuard {
  active: string
  isDirty?: (id: string) => boolean
  isPlaying?: (id: string) => boolean
  isPiloted?: (id: string) => boolean
  isHeld?: (id: string) => boolean
}

/** Whether a background file tab can safely be unmounted to reclaim PDF webview / media decoder / parsed document RAM.
 *  Never sleeps the active tab, a tab with unsaved edits, an actively playing media tab, or a tab held/piloted by Hermes. */
export function canSleepFileTab(tab: { id: string; kind: string }, guard: FileSleepGuard): boolean {
  if (tab.kind !== 'file') return false
  if (tab.id === guard.active) return false
  if (guard.isDirty?.(tab.id)) return false
  if (guard.isPlaying?.(tab.id)) return false
  if (guard.isPiloted?.(tab.id)) return false
  if (guard.isHeld?.(tab.id)) return false
  return true
}

/** Returns mounted background clean file tab ids whose last activity is older than `idleMs`. */
export function idleFileTabsToSleep(
  tabs: ReadonlyArray<{ id: string; kind: string }>,
  isMounted: (id: string) => boolean,
  lastActiveAt: Readonly<Record<string, number>>,
  now: number,
  idleMs: number,
  guard: FileSleepGuard
): string[] {
  const out: string[] = []
  for (const tab of tabs) {
    if (!isMounted(tab.id) || !canSleepFileTab(tab, guard)) continue
    const last = lastActiveAt[tab.id]
    if (last !== undefined && now - last >= idleMs) out.push(tab.id)
  }
  return out
}

/** Returns the least-recently-used sleepable background file tab ids exceeding `maxHot` mounted file tabs. */
export function overflowFileTabsToSleep(
  tabs: ReadonlyArray<{ id: string; kind: string }>,
  isMounted: (id: string) => boolean,
  lastActiveAt: Readonly<Record<string, number>>,
  maxHot: number,
  guard: FileSleepGuard
): string[] {
  const limit = Math.max(1, Math.trunc(maxHot))
  let mountedCount = 0
  const candidates: Array<{ id: string; at: number }> = []
  for (const tab of tabs) {
    if (tab.kind !== 'file' || !isMounted(tab.id)) continue
    mountedCount += 1
    if (canSleepFileTab(tab, guard)) candidates.push({ id: tab.id, at: lastActiveAt[tab.id] ?? 0 })
  }
  const excess = mountedCount - limit
  if (excess <= 0 || candidates.length === 0) return []
  candidates.sort((a, b) => a.at - b.at)
  return candidates.slice(0, excess).map(c => c.id)
}

/** Returns mounted background web/mail tab ids (whether visited or background-warmed) whose last activity is older than `idleMs`. */
export function idleTabsToSleep(
  tabs: ReadonlyArray<{ id: string; kind: string }>,
  isMounted: (id: string) => boolean,
  lastActiveAt: Readonly<Record<string, number>>,
  now: number,
  idleMs: number,
  guard: SleepGuard
): string[] {
  const out: string[] = []
  for (const tab of tabs) {
    if (!isMounted(tab.id) || !canSleepTab(tab, guard)) continue
    const last = lastActiveAt[tab.id]
    if (last !== undefined && now - last >= idleMs) out.push(tab.id)
  }
  return out
}

/** Returns the least-recently-used sleepable background web/mail tab ids exceeding `maxHot` mounted page tabs. */
export function overflowTabsToSleep(
  tabs: ReadonlyArray<{ id: string; kind: string }>,
  isMounted: (id: string) => boolean,
  lastActiveAt: Readonly<Record<string, number>>,
  maxHot: number,
  guard: SleepGuard
): string[] {
  const limit = Math.max(1, Math.trunc(maxHot))
  let mountedCount = 0
  const candidates: Array<{ id: string; at: number }> = []
  for (const tab of tabs) {
    if ((tab.kind !== 'web' && tab.kind !== 'mail') || !isMounted(tab.id)) continue
    mountedCount += 1
    if (canSleepTab(tab, guard)) candidates.push({ id: tab.id, at: lastActiveAt[tab.id] ?? 0 })
  }
  const excess = mountedCount - limit
  if (excess <= 0 || candidates.length === 0) return []
  candidates.sort((a, b) => a.at - b.at)
  return candidates.slice(0, excess).map(c => c.id)
}
