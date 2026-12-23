import { create } from 'zustand'

export const STATUSBAR_VISIBLE_KEY = 'hermes-workstation:v1:statusbar-visible'
export const STATUSBAR_HIDDEN_KEY = 'hermes-workstation:v1:statusbar-hidden'

export type StatusBarItemId =
  | 'palette'
  | 'backend'
  | 'workspace'
  | 'agents'
  | 'voice-control'
  | 'canvas'
  | 'kanban'
  | 'cron'
  | 'terminal'
  | 'globe'
  | 'turn-timer'
  | 'context'
  | 'cache-hit'
  | 'speed'
  | 'prompt-cache'
  | 'clipboard'
  | 'sys-resources'
  | 'streamdeck'
  | 'panels'
  | 'appearance'

export interface StatusBarItemMeta {
  id: StatusBarItemId
  side: 'left' | 'right'
  label: string
  lockedVisible?: boolean
}

/** Ordered bar catalogue (left cluster then right) used by the right-click customize menu so it mirrors the rail. */
export const STATUSBAR_CATALOG: readonly StatusBarItemMeta[] = [
  { id: 'palette', side: 'left', label: 'Command palette', lockedVisible: true },
  { id: 'backend', side: 'left', label: 'Backend' },
  { id: 'workspace', side: 'left', label: 'Workspace folder' },
  { id: 'agents', side: 'left', label: 'Agents & sessions' },
  { id: 'voice-control', side: 'left', label: 'Fast voice control' },
  { id: 'canvas', side: 'left', label: 'Canvas & loadouts' },
  { id: 'kanban', side: 'left', label: 'Kanban queue' },
  { id: 'cron', side: 'left', label: 'Scheduled jobs' },
  { id: 'terminal', side: 'left', label: 'Terminal shortcut' },
  { id: 'globe', side: 'left', label: 'Knowledge globe' },
  { id: 'turn-timer', side: 'right', label: 'Turn timer' },
  { id: 'context', side: 'right', label: 'Context meter' },
  { id: 'cache-hit', side: 'right', label: 'Cache hit rate' },
  { id: 'speed', side: 'right', label: 'Throughput (t/s)' },
  { id: 'prompt-cache', side: 'right', label: 'Prompt cache TTL' },
  { id: 'clipboard', side: 'right', label: 'Clipboard history' },
  { id: 'sys-resources', side: 'right', label: 'System resources' },
  { id: 'streamdeck', side: 'right', label: 'Stream Deck' },
  { id: 'panels', side: 'right', label: 'Panel toggles' },
  { id: 'appearance', side: 'right', label: 'Appearance (Warm / Cool)' }
]

const VALID_IDS = new Set<string>(STATUSBAR_CATALOG.map(i => i.id))
const LOCKED_IDS = new Set<string>(STATUSBAR_CATALOG.filter(i => i.lockedVisible).map(i => i.id))

/** Opt-in items hidden by default so the rail stays sleek and breathable at 1100 px while exposing power metrics in one click. */
export const STATUSBAR_DEFAULT_HIDDEN: readonly StatusBarItemId[] = [
  'cron',
  'terminal',
  'globe',
  'turn-timer',
  'context',
  'cache-hit',
  'speed',
  'streamdeck',
  'panels'
]

export function sanitizeHiddenIds(raw: unknown): StatusBarItemId[] {
  if (!Array.isArray(raw)) return [...STATUSBAR_DEFAULT_HIDDEN]
  const out: StatusBarItemId[] = []
  const seen = new Set<string>()
  for (const id of raw) {
    if (typeof id === 'string' && VALID_IDS.has(id) && !LOCKED_IDS.has(id) && !seen.has(id)) {
      seen.add(id)
      out.push(id as StatusBarItemId)
    }
  }
  return out
}

function readVisible(): boolean {
  try { return localStorage.getItem(STATUSBAR_VISIBLE_KEY) !== '0' } catch { return true }
}

function readHidden(): StatusBarItemId[] {
  try {
    const raw = localStorage.getItem(STATUSBAR_HIDDEN_KEY)
    if (raw === null) return [...STATUSBAR_DEFAULT_HIDDEN]
    return sanitizeHiddenIds(JSON.parse(raw))
  } catch {
    return [...STATUSBAR_DEFAULT_HIDDEN]
  }
}

function writeStorage(key: string, value: string): void {
  try { localStorage.setItem(key, value) } catch { /* private or full storage keeps in-memory state */ }
}

/** Set-compared so order differences or duplicates never falsely enable "Reset to defaults". */
export function isDefaultStatusBarLayout(hidden: readonly StatusBarItemId[]): boolean {
  const set = new Set(hidden)
  return set.size === STATUSBAR_DEFAULT_HIDDEN.length && STATUSBAR_DEFAULT_HIDDEN.every(id => set.has(id))
}

interface StatusBarPrefsState {
  visible: boolean
  hidden: StatusBarItemId[]
  setVisible(visible: boolean): void
  toggleVisible(): void
  setItemVisible(id: StatusBarItemId, visible: boolean): void
  resetLayout(): void
}

export const useStatusBarPrefs = create<StatusBarPrefsState>((set, get) => ({
  visible: readVisible(),
  hidden: readHidden(),
  setVisible: visible => {
    if (get().visible === visible) return
    writeStorage(STATUSBAR_VISIBLE_KEY, visible ? '1' : '0')
    set({ visible })
  },
  toggleVisible: () => get().setVisible(!get().visible),
  setItemVisible: (id, visible) => {
    if (LOCKED_IDS.has(id)) return
    const cur = get().hidden
    const isVisible = !cur.includes(id)
    if (isVisible === visible) return
    const next = visible ? cur.filter(item => item !== id) : [...cur, id]
    writeStorage(STATUSBAR_HIDDEN_KEY, JSON.stringify(next))
    set({ hidden: next })
  },
  resetLayout: () => {
    const next = [...STATUSBAR_DEFAULT_HIDDEN]
    writeStorage(STATUSBAR_HIDDEN_KEY, JSON.stringify(next))
    set({ hidden: next })
  }
}))

/** Pure prompt-cache TTL logic matching Hermes Desktop's `usePromptCacheState` / `@hermes/shared`.
 *  `warmUntil` is epoch seconds; `0` means explicitly invalidated (cold), null/undefined/negative means unknown. */
export function promptCacheStatus(warmUntil: number | null | undefined, nowMs: number): { live?: boolean; timeLeft?: string } {
  if (typeof warmUntil !== 'number' || !Number.isFinite(warmUntil) || warmUntil < 0) return {}
  const leftMs = warmUntil * 1000 - nowMs
  if (leftMs <= 0) return { live: false }
  const leftSec = Math.floor(leftMs / 1000)
  if (leftSec < 60) return { live: true, timeLeft: '<1m' }
  const mins = Math.floor(leftSec / 60)
  if (mins < 60) return { live: true, timeLeft: `${mins}m` }
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return { live: true, timeLeft: m > 0 ? `${h}h ${m}m` : `${h}h` }
}

/** Epoch ms when `promptCacheStatus` next changes label (each minute floor boundary, then exact expiry), avoiding 1 s polling. */
export function promptCacheNextTickMs(warmUntil: number, nowMs: number): number {
  const deadlineMs = warmUntil * 1000
  const leftMs = deadlineMs - nowMs
  if (leftMs <= 0) return deadlineMs
  const leftSec = Math.floor(leftMs / 1000)
  if (leftSec < 60) return deadlineMs
  const currentMins = Math.floor(leftSec / 60)
  return deadlineMs - currentMins * 60_000 + 1
}

export function formatClockUntil(warmUntil: number): string {
  return new Date(warmUntil * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export function formatElapsed(elapsedMs: number): string {
  const s = Math.max(0, Math.floor(elapsedMs / 1000))
  const sec = String(s % 60).padStart(2, '0')
  const min = Math.floor(s / 60) % 60
  const hrs = Math.floor(s / 3600)
  return hrs > 0 ? `${hrs}:${String(min).padStart(2, '0')}:${sec}` : `${String(min).padStart(2, '0')}:${sec}`
}

export function formatBytesGb(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 GB'
  return `${(bytes / (1024 ** 3)).toFixed(decimals)} GB`
}

export function formatMbGb(mb: number, decimals = 1): string {
  if (!Number.isFinite(mb) || mb < 0) return '0 GB'
  return `${(mb / 1024).toFixed(decimals)} GB`
}

/** Semantic load colour token for resource bars and figures (neutral < 75%, caution 75-89%, alert >= 90%). */
export function loadTone(percent: number | null | undefined): 'text-tx3' | 'text-ng' | 'text-rk' {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return 'text-tx3'
  if (percent >= 90) return 'text-rk'
  if (percent >= 75) return 'text-ng'
  return 'text-tx3'
}

export function loadBarTone(percent: number | null | undefined): 'bg-ps' | 'bg-ac' | 'bg-ng' | 'bg-rk' {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return 'bg-ps'
  if (percent >= 90) return 'bg-rk'
  if (percent >= 75) return 'bg-ng'
  if (percent >= 55) return 'bg-ac'
  return 'bg-ps'
}
