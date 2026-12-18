import type { Tab } from './useTabs'

interface HostRule {
  label: string
  /** Site serves a dark-on-transparent favicon (e.g. ChatGPT) that loses contrast on dark tabs. */
  darkInvert?: boolean
  /** Site serves a white-on-transparent favicon (e.g. GitHub dark favicon cached from dark mode) that washes out in light mode. */
  lightInvert?: boolean
  match(host: string, path: string): boolean
}

export interface CompactTabMeta {
  label: string
  darkInvert?: boolean
  lightInvert?: boolean
}

const isDomain = (host: string, root: string): boolean => host === root || host.endsWith(`.${root}`)

// Ordered specific-before-generic so subpath/app rules match before parent domains.
// Customization tip: users or their Hermes agent can add frequently visited sites or internal apps here.
const HOST_RULES: HostRule[] = [
  { label: 'Hermes', match: h => h === 'hermes-agent.nousresearch.com' },
  { label: 'Nous', match: h => isDomain(h, 'nousresearch.com') },
  { label: 'OpenRouter', match: h => isDomain(h, 'openrouter.ai') },
  { label: 'GitHub', lightInvert: true, match: h => isDomain(h, 'github.com') },
  { label: 'Vercel', match: h => isDomain(h, 'vercel.com') },
  { label: 'Supabase', match: h => isDomain(h, 'supabase.com') },
  { label: 'Cloudflare', match: h => isDomain(h, 'cloudflare.com') },
  { label: 'Azure', match: h => h === 'portal.azure.com' || isDomain(h, 'azure.com') },
  { label: 'AWS', match: h => isDomain(h, 'console.aws.amazon.com') },
  { label: 'Teams', match: h => h === 'teams.microsoft.com' || h === 'teams.cloud.microsoft' || h === 'teams.live.com' },
  { label: 'Gmail', match: h => h === 'mail.google.com' },
  { label: 'Calendar', match: h => h === 'calendar.google.com' },
  { label: 'Drive', match: h => h === 'drive.google.com' },
  { label: 'Docs', match: h => h === 'docs.google.com' },
  { label: 'Outlook', match: h => h === 'outlook.cloud.microsoft' || h === 'outlook.office.com' || h === 'outlook.office365.com' || h === 'outlook.live.com' },
  { label: 'Linear', match: h => isDomain(h, 'linear.app') },
  { label: 'Notion', match: h => isDomain(h, 'notion.so') || isDomain(h, 'notion.site') },
  { label: 'Slack', match: h => isDomain(h, 'slack.com') },
  { label: 'Figma', match: h => isDomain(h, 'figma.com') },
  { label: 'LinkedIn', match: h => isDomain(h, 'linkedin.com') },
  { label: 'X', match: h => isDomain(h, 'x.com') || isDomain(h, 'twitter.com') },
  { label: 'ChatGPT', darkInvert: true, match: h => isDomain(h, 'chatgpt.com') || h === 'chat.openai.com' },
  { label: 'Claude', match: h => isDomain(h, 'claude.ai') },
  { label: 'YouTube', match: h => isDomain(h, 'youtube.com') || h === 'youtu.be' },
  { label: 'Proton', match: h => isDomain(h, 'proton.me') || isDomain(h, 'protonmail.com') },
  { label: 'Stripe', match: h => isDomain(h, 'stripe.com') }
]

/** Returns compact single-word tab presentation metadata for common daily-driver apps, or null for all other tabs. */
export function compactTabMeta(tab: Tab): CompactTabMeta | null {
  if (tab.kind === 'settings') return { label: 'Settings' }
  if (tab.kind === 'plugin' && tab.pluginId === 'obsidian') return { label: 'Obsidian' }
  if (tab.kind === 'mail') return { label: tab.account === 'outlook' ? 'Outlook' : 'Gmail' }
  if (tab.kind !== 'web' || !tab.url) return null
  try {
    const parsed = new URL(tab.url)
    const host = parsed.hostname.toLowerCase()
    const path = parsed.pathname
    for (const rule of HOST_RULES) if (rule.match(host, path)) return { label: rule.label, darkInvert: rule.darkInvert, lightInvert: rule.lightInvert }
    return null
  } catch {
    return null
  }
}

export function compactTabLabel(tab: Tab): string | null {
  return compactTabMeta(tab)?.label ?? null
}
