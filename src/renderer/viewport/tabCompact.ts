import { compactMetaForUrl, type CompactHostMeta } from '../../shared/tabCompactRules'
import type { Tab } from './useTabs'

export type CompactTabMeta = CompactHostMeta

/** Returns compact single-word tab presentation metadata for common daily-driver apps, or null for all other tabs. */
export function compactTabMeta(tab: Tab): CompactTabMeta | null {
  if (tab.kind === 'settings') return { label: 'Settings' }
  if (tab.kind === 'model-lab') return { label: 'Model Lab' }
  if (tab.kind === 'plugin' && tab.pluginId === 'obsidian') return { label: 'Obsidian' }
  if (tab.kind === 'mail') return { label: tab.account === 'outlook' ? 'Outlook' : 'Gmail' }
  if (tab.kind !== 'web' || !tab.url) return null
  return compactMetaForUrl(tab.url)
}

export function compactTabLabel(tab: Tab): string | null {
  return compactTabMeta(tab)?.label ?? null
}
