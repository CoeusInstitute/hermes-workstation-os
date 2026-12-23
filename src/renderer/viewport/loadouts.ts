import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import type { BrowserProfile } from '../../shared/browserProfiles'
import { cleanPopoutWindowSpec, type PopoutTab, type PopoutWindowSpec, type RemoteTab } from '../../shared/popout'
import type { CapSection } from '../plugins/CapabilitiesTab'
import { isKnownPluginTabId, pluginTabById, type PluginTabId } from '../plugins/registry'
import type { MailAccount, Tab } from './useTabs'

/**
 * Saved canvas tab loadouts: named sets of web, mail, file, terminal, and workspace tabs
 * (in exact canvas rail order, plus popped-out browser windows with their geometry, tabs,
 * and Work/Personal profiles) that open together in one click without duplicating already-open tabs.
 */
export type LoadoutItem =
  | { kind: 'web'; url: string; label?: string; profile?: BrowserProfile }
  | { kind: 'mail'; account: MailAccount }
  | { kind: 'file'; path: string }
  | { kind: 'terminal' }
  | { kind: 'artifacts' }
  | { kind: 'project' }
  | { kind: 'capabilities'; section?: CapSection }
  | { kind: 'model-lab' }
  | { kind: 'kanban' }
  | { kind: 'plugin'; pluginId: PluginTabId }

export interface TabLoadout {
  id: string
  name: string
  items: LoadoutItem[]
  /** 0-based index inside `items` of the tab that was active in the canvas when saved. */
  activeIndex?: number
  /** Popped-out browser windows captured alongside the canvas (geometry, ordered tabs, active tab, Work/Personal profiles). */
  windows?: PopoutWindowSpec[]
  updatedAt: number
}

const ID = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2))

/** Pre-seeded starter loadout tailored for Hermes Agent, OpenRouter, and GitHub workflows. */
export const DEFAULT_LOADOUTS: TabLoadout[] = [
  {
    id: 'starter-loadout',
    name: 'Starter workspace',
    updatedAt: 1795824000000,
    items: [
      { kind: 'web', url: 'https://github.com/', label: 'GitHub' },
      { kind: 'web', url: 'https://openrouter.ai/activity', label: 'OpenRouter' },
      { kind: 'web', url: 'https://hermes-agent.nousresearch.com/docs', label: 'Hermes Docs' }
    ]
  }
]

/** Normalizes a web URL for loadout deduplication (strips `www.`, trailing slash, and volatile query/hash). */
export function webTabKey(url: string): string {
  try {
    const u = new URL(url)
    const host = u.hostname.replace(/^www\./i, '').toLowerCase()
    const path = u.pathname.replace(/\/+$/, '') || '/'
    return `${u.protocol}//${host}${path}`
  } catch {
    return url.trim().toLowerCase().replace(/\/+$/, '')
  }
}

/** Captures every saveable open tab in strip order (skips permanent Graph, Settings, ephemeral chat panes, and blank web tabs). */
export function captureLoadoutItems(tabs: readonly Tab[]): LoadoutItem[] {
  const out: LoadoutItem[] = []
  for (const t of tabs) {
    if (t.kind === 'graph' || t.kind === 'settings' || t.kind === 'chat') continue
    if (t.kind === 'web') {
      const url = (t.url ?? '').trim()
      if (!url || url === 'about:blank') continue
      out.push({ kind: 'web', url, ...(t.title ? { label: t.title } : {}), ...(t.profile === 'personal' ? { profile: t.profile } : {}) })
    } else if (t.kind === 'mail') {
      out.push({ kind: 'mail', account: t.account })
    } else if (t.kind === 'file') {
      out.push({ kind: 'file', path: t.path })
    } else if (t.kind === 'terminal') {
      out.push({ kind: 'terminal' })
    } else if (t.kind === 'artifacts') {
      out.push({ kind: 'artifacts' })
    } else if (t.kind === 'project') {
      out.push({ kind: 'project' })
    } else if (t.kind === 'capabilities') {
      out.push({ kind: 'capabilities', ...(t.section ? { section: t.section } : {}) })
    } else if (t.kind === 'model-lab') {
      out.push({ kind: 'model-lab' })
    } else if (t.kind === 'kanban') {
      out.push({ kind: 'kanban' })
    } else if (t.kind === 'plugin') {
      out.push({ kind: 'plugin', pluginId: t.pluginId })
    }
  }
  return out
}

/** Returns the 0-based index inside `captureLoadoutItems(tabs)` for the active tab, if saveable. */
export function captureActiveLoadoutIndex(tabs: readonly Tab[], activeId: string): number | undefined {
  let idx = 0
  for (const t of tabs) {
    if (t.kind === 'graph' || t.kind === 'settings' || t.kind === 'chat') continue
    if (t.kind === 'web') {
      const url = (t.url ?? '').trim()
      if (!url || url === 'about:blank') continue
    }
    if (t.id === activeId) return idx
    idx += 1
  }
  return undefined
}

/** Normalized signature of a popout window's tabs for deduplicating windows on loadout restore. */
export function popoutWindowSignature(tabs: readonly (PopoutTab | RemoteTab)[]): string {
  return tabs
    .map(t => (t.kind === 'mail' ? `mail:${t.account ?? ''}` : t.kind === 'file' ? `file:${(t.path ?? '').replace(/\\/g, '/').toLowerCase()}` : `web:${t.profile === 'personal' ? 'personal' : 'work'}:${webTabKey(t.url ?? '')}`))
    .join('|')
}

/** Restores a loadout's canvas tabs (in exact saved rail order) plus any saved popped-out browser windows without duplicating already-open windows. */
export async function restoreLoadoutWindows(windows: readonly PopoutWindowSpec[] | undefined): Promise<{ windowsOpened: number; windowsExisting: number }> {
  if (!windows?.length || !window.shell?.popout?.openWindow) return { windowsOpened: 0, windowsExisting: 0 }
  let openSigs = new Set<string>()
  try {
    const current = await window.shell.popout.allTabs()
    openSigs = new Set(Object.values(current ?? {}).map(list => popoutWindowSignature(list)).filter(Boolean))
  } catch { /* proceed */ }
  let windowsOpened = 0
  let windowsExisting = 0
  for (const spec of windows) {
    const sig = popoutWindowSignature(spec.tabs)
    if (sig && openSigs.has(sig)) {
      windowsExisting += 1
      continue
    }
    const ok = await window.shell.popout.openWindow(spec).catch(() => false)
    if (ok) {
      windowsOpened += 1
      if (sig) openSigs.add(sig)
    }
  }
  return { windowsOpened, windowsExisting }
}

export function loadoutItemLabel(item: LoadoutItem): string {
  if (item.kind === 'web') {
    const base = item.label || (() => { try { return new URL(item.url).hostname.replace(/^www\./i, '') } catch { return item.url } })()
    return item.profile === 'personal' ? `${base} (Personal)` : base
  }
  if (item.kind === 'mail') return item.account === 'gmail' ? 'Gmail (Personal)' : item.account === 'gmail-work' ? 'Gmail (Work)' : 'Outlook'
  if (item.kind === 'file') return item.path.split(/[\\/]/).pop() || item.path
  if (item.kind === 'terminal') return 'PowerShell'
  if (item.kind === 'artifacts') return 'Artifacts'
  if (item.kind === 'project') return 'Project'
  if (item.kind === 'capabilities') return 'Capabilities'
  if (item.kind === 'model-lab') return 'Model Lab'
  if (item.kind === 'kanban') return 'Kanban'
  return pluginTabById(item.pluginId)?.title ?? item.pluginId
}

/** What a stored loadout may hold: only the kinds this build knows, each with the fields it needs; anything else is dropped. */
function validItem(i: unknown): i is LoadoutItem {
  const x = i as Record<string, unknown> | null
  if (!x || typeof x !== 'object') return false
  switch (x.kind) {
    case 'web': return typeof x.url === 'string' && (x.label === undefined || typeof x.label === 'string') && (x.profile === undefined || x.profile === 'work' || x.profile === 'personal')
    case 'mail': return x.account === 'outlook' || x.account === 'gmail' || x.account === 'gmail-work'
    case 'file': return typeof x.path === 'string'
    case 'plugin': return typeof x.pluginId === 'string' && isKnownPluginTabId(x.pluginId)
    case 'capabilities': return x.section === undefined || typeof x.section === 'string'
    case 'terminal': case 'artifacts': case 'project': case 'model-lab': case 'kanban': return true
    default: return false
  }
}

export function validLoadouts(raw: unknown): TabLoadout[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap(l => {
    if (!l || typeof l.id !== 'string' || typeof l.name !== 'string' || !Array.isArray(l.items)) return []
    const items = l.items.filter(validItem)
    const windows = Array.isArray(l.windows) ? l.windows.map(cleanPopoutWindowSpec).filter((w: PopoutWindowSpec | null): w is PopoutWindowSpec => Boolean(w)) : undefined
    const activeIndex = typeof l.activeIndex === 'number' && Number.isInteger(l.activeIndex) && l.activeIndex >= 0 && l.activeIndex < items.length ? l.activeIndex : undefined
    return [{
      id: l.id,
      name: l.name,
      items,
      ...(typeof l.updatedAt === 'number' ? { updatedAt: l.updatedAt } : {}),
      ...(activeIndex !== undefined ? { activeIndex } : {}),
      ...(windows && windows.length > 0 ? { windows } : {})
    } as TabLoadout]
  })
}

export interface SaveLoadoutOptions {
  activeId?: string
  windows?: PopoutWindowSpec[]
}

interface LoadoutsState {
  loadouts: TabLoadout[]
  seeded: boolean
  save(name: string, tabs: readonly Tab[], overwriteId?: string, opts?: SaveLoadoutOptions): TabLoadout | null
  remove(id: string): void
}

export const useLoadouts = create<LoadoutsState>()(
  persist(
    (set, get) => ({
      loadouts: DEFAULT_LOADOUTS,
      seeded: true,
      save: (name, tabs, overwriteId, opts) => {
        const clean = name.trim().slice(0, 60)
        const items = captureLoadoutItems(tabs)
        const windows = (opts?.windows ?? []).map(cleanPopoutWindowSpec).filter((w): w is PopoutWindowSpec => Boolean(w))
        if (!clean || (items.length === 0 && windows.length === 0)) return null
        const activeIndex = opts?.activeId ? captureActiveLoadoutIndex(tabs, opts.activeId) : undefined
        const now = Date.now()
        const current = get().loadouts
        const match = overwriteId
          ? current.find(l => l.id === overwriteId)
          : current.find(l => l.name.toLowerCase() === clean.toLowerCase())
        const nextEntry: TabLoadout = {
          id: match?.id ?? ID(),
          name: clean,
          items,
          ...(activeIndex !== undefined ? { activeIndex } : {}),
          ...(windows.length > 0 ? { windows } : {}),
          updatedAt: now
        }
        set({
          seeded: true,
          loadouts: match
            ? current.map(l => (l.id === match.id ? nextEntry : l))
            : [...current, nextEntry]
        })
        return nextEntry
      },
      remove: id => set(s => ({ seeded: true, loadouts: s.loadouts.filter(l => l.id !== id) }))
    }),
    {
      name: 'hermes-workstation:v1:loadouts',
      storage: createJSONStorage(() => localStorage),
      merge: (saved, current) => {
        const s = saved as Partial<LoadoutsState> | undefined
        if (s && s.seeded && Array.isArray(s.loadouts)) {
          return { ...current, seeded: true, loadouts: validLoadouts(s.loadouts) }
        }
        return current
      }
    }
  )
)
