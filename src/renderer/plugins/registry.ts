import {
  Activity, Blocks, BookMarked, BookOpen, Brain, Cpu, Database, FlaskConical,
  Globe, Layers, Puzzle, Radio, Shield, Sparkles, Terminal, type LucideIcon
} from 'lucide-react'
import { create } from 'zustand'
import type { DynamicPluginTabManifest } from '../../shared/pluginManifest'

/** Built-in and manifest-discovered Canvas plugin tab ids backed by `/api/plugins/<backendId>/*`. */
export type BuiltinPluginTabId = 'memory' | 'memory-wiki' | 'security' | 'obsidian'
export type PluginTabId = BuiltinPluginTabId | (string & {})

export interface PluginTabDef {
  id: PluginTabId
  backendId: string
  /** The entry of Hermes's plugin catalog that installs the backend (the catalog name can differ from the installed one). */
  catalogName: string
  title: string
  description: string
  icon: LucideIcon
  /** Optional when uninstalled; hidden from the `+` menu unless live/installed so uninstalled tabs never clutter navigation. */
  hideWhenUninstalled?: boolean
  /** Present for manifest-driven plugins discovered from `<hermesHome>/plugins/<id>/workstation-tab.json`. */
  manifest?: DynamicPluginTabManifest
}

const MANIFEST_ICONS: Record<string, LucideIcon> = {
  activity: Activity,
  blocks: Blocks,
  book: BookOpen,
  brain: Brain,
  cpu: Cpu,
  database: Database,
  flask: FlaskConical,
  globe: Globe,
  layers: Layers,
  puzzle: Puzzle,
  radio: Radio,
  shield: Shield,
  sparkles: Sparkles,
  terminal: Terminal
}

export const PLUGIN_TABS: readonly PluginTabDef[] = [
  {
    id: 'memory',
    backendId: 'hermes-memory-ui',
    catalogName: 'hermes-memory-ui',
    title: 'Memory',
    description: 'Built-in MEMORY.md / USER.md, Honcho & memory providers, session search',
    icon: Brain
  },
  {
    id: 'memory-wiki',
    backendId: 'memory-wiki',
    catalogName: 'hermes-memory-wiki',
    title: 'Memory Wiki',
    description: 'Subjects, daily logs and persistent memory derived from session history',
    icon: BookOpen,
    hideWhenUninstalled: true
  },
  {
    id: 'security',
    backendId: 'hermes-security',
    catalogName: 'hermes-security',
    title: 'Security',
    description: 'Repository security scans, evidence-backed findings and triage',
    icon: Shield
  },
  {
    id: 'obsidian',
    backendId: 'obsidian-memory',
    catalogName: 'obsidian-memory',
    title: 'Obsidian',
    description: 'Browse notes, links and folders across all Obsidian vaults',
    icon: BookMarked
  }
] as const

export function manifestToTabDef(manifest: DynamicPluginTabManifest): PluginTabDef {
  return {
    id: manifest.id,
    backendId: manifest.backendId,
    catalogName: manifest.catalogName,
    title: manifest.title,
    description: manifest.description,
    icon: MANIFEST_ICONS[manifest.icon] ?? Puzzle,
    manifest
  }
}

const KNOWN_DYNAMIC_KEY = 'hermes-workstation:v1:dynamic-plugins'

function readKnownDynamicIds(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KNOWN_DYNAMIC_KEY) ?? '[]')
    return Array.isArray(raw) ? raw.filter((x: unknown): x is string => typeof x === 'string' && /^[a-z0-9][a-z0-9_-]{0,47}$/i.test(x)) : []
  } catch {
    return []
  }
}

function writeKnownDynamicIds(ids: string[]): void {
  try { localStorage.setItem(KNOWN_DYNAMIC_KEY, JSON.stringify(ids)) } catch { /* ignore */ }
}

interface DynamicPluginStore {
  dynamicTabs: PluginTabDef[]
  status: Record<string, boolean>
  loaded: boolean
  refresh(force?: boolean): Promise<void>
}

export const usePluginTabs = create<DynamicPluginStore>(set => ({
  dynamicTabs: [],
  status: {},
  loaded: false,
  refresh: async (force = false) => {
    if (typeof window === 'undefined' || !window.plugins) return
    try {
      const [manifests, status] = await Promise.all([
        window.plugins.manifests?.(force).catch(() => [] as DynamicPluginTabManifest[]) ?? Promise.resolve([] as DynamicPluginTabManifest[]),
        window.plugins.status(force).catch(() => null)
      ])
      const tabs = manifests.map(manifestToTabDef)
      writeKnownDynamicIds(tabs.map(t => t.id))
      set(s => ({
        dynamicTabs: tabs,
        ...(status ? { status } : {}),
        loaded: status !== null ? true : s.loaded
      }))
    } catch {
      /* leave loaded untouched so a gateway-ready retry refreshes cleanly */
    }
  }
}))

/** Sent on the window when a plugin was installed, removed, switched on or off, so an open plugin tab checks its backend again. */
export const PLUGINS_CHANGED = 'hw:plugins-changed'

let pluginCatalogGen = 0
/** Marks the cached plugin catalog stale without eagerly importing CapabilitiesTab into the main boot chunk. */
export function invalidatePluginCatalogCache(): void { pluginCatalogGen += 1 }
export function pluginCatalogGeneration(): number { return pluginCatalogGen }

export const allPluginTabs = (): PluginTabDef[] => [
  ...PLUGIN_TABS,
  ...usePluginTabs.getState().dynamicTabs
]

export const pluginTabById = (id: string): PluginTabDef | undefined =>
  PLUGIN_TABS.find(p => p.id === id || p.backendId === id)
  ?? usePluginTabs.getState().dynamicTabs.find(p => p.id === id || p.backendId === id)

/** True for built-in plugins, currently discovered manifest plugins, or previously discovered manifest IDs persisted across cold hydration. */
export const isKnownPluginTabId = (id: string): boolean => Boolean(pluginTabById(id)) || readKnownDynamicIds().includes(id)
