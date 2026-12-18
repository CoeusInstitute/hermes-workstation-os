import { BookMarked, BookOpen, Brain, Shield, type LucideIcon } from 'lucide-react'

/** Built-in Canvas plugin tabs backed by the live Hermes gateway's `/api/plugins/<backendId>/*` routes. */
export type PluginTabId = 'memory' | 'memory-wiki' | 'security' | 'obsidian'

export interface PluginTabDef {
  id: PluginTabId
  backendId: string
  /** The entry of Hermes's plugin catalog that installs the backend (the catalog name can differ from the installed one). */
  catalogName: string
  title: string
  description: string
  icon: LucideIcon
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
    icon: BookOpen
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

/** Sent on the window when a plugin was installed, removed, switched on or off, so an open plugin tab checks its backend again. */
export const PLUGINS_CHANGED = 'hw:plugins-changed'

let pluginCatalogGen = 0
/** Marks the cached plugin catalog stale without eagerly importing CapabilitiesTab into the main boot chunk. */
export function invalidatePluginCatalogCache(): void { pluginCatalogGen += 1 }
export function pluginCatalogGeneration(): number { return pluginCatalogGen }

export const pluginTabById = (id: string): PluginTabDef | undefined =>
  PLUGIN_TABS.find(p => p.id === id || p.backendId === id)
