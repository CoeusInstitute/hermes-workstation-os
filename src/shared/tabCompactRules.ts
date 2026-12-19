export interface HostCompactRule {
  label: string
  /** Spoken/typed aliases that identify this site/app even when its tab title only shows the parent host. */
  aliases?: readonly string[]
  /** Site serves a dark-on-transparent favicon (e.g. ChatGPT) that loses contrast on dark tabs. */
  darkInvert?: boolean
  /** Site serves a white-on-transparent favicon (e.g. GitHub dark favicon cached from dark mode) that washes out in light mode. */
  lightInvert?: boolean
  match(host: string, path: string): boolean
}

export interface CompactHostMeta {
  label: string
  aliases?: readonly string[]
  darkInvert?: boolean
  lightInvert?: boolean
}

const isDomain = (host: string, root: string): boolean => host === root || host.endsWith(`.${root}`)

// Ordered specific-before-generic so subpath/app rules match before parent domains.
// Shared between Canvas compact tab labels and Fast Voice Control tab matching.
// Customization tip: users or their Hermes agent can add frequently visited sites or internal apps here.
export const HOST_COMPACT_RULES: readonly HostCompactRule[] = [
  { label: 'Hermes', aliases: ['hermes', 'hermes docs'], match: h => h === 'hermes-agent.nousresearch.com' },
  { label: 'Nous', aliases: ['nous', 'nous research'], match: h => isDomain(h, 'nousresearch.com') },
  { label: 'OpenRouter', aliases: ['openrouter', 'open router'], match: h => isDomain(h, 'openrouter.ai') },
  { label: 'GitHub', aliases: ['github', 'git hub'], lightInvert: true, match: h => isDomain(h, 'github.com') },
  { label: 'Vercel', aliases: ['vercel'], match: h => isDomain(h, 'vercel.com') },
  { label: 'Supabase', aliases: ['supabase'], match: h => isDomain(h, 'supabase.com') },
  { label: 'Cloudflare', aliases: ['cloudflare'], match: h => isDomain(h, 'cloudflare.com') },
  { label: 'Azure', aliases: ['azure', 'azure portal'], match: h => h === 'portal.azure.com' || isDomain(h, 'azure.com') },
  { label: 'AWS', aliases: ['aws', 'amazon web services'], match: h => isDomain(h, 'console.aws.amazon.com') },
  { label: 'Teams', aliases: ['teams', 'microsoft teams'], match: h => h === 'teams.microsoft.com' || h === 'teams.cloud.microsoft' || h === 'teams.live.com' },
  { label: 'Gmail', aliases: ['gmail', 'google mail'], match: h => h === 'mail.google.com' },
  { label: 'Calendar', aliases: ['calendar', 'google calendar'], match: h => h === 'calendar.google.com' },
  { label: 'Drive', aliases: ['drive', 'google drive'], match: h => h === 'drive.google.com' },
  { label: 'Docs', aliases: ['docs', 'google docs'], match: h => h === 'docs.google.com' },
  { label: 'Outlook', aliases: ['outlook', 'outlook web', 'office mail'], match: h => h === 'outlook.cloud.microsoft' || h === 'outlook.office.com' || h === 'outlook.office365.com' || h === 'outlook.live.com' },
  { label: 'Linear', aliases: ['linear'], match: h => isDomain(h, 'linear.app') },
  { label: 'Notion', aliases: ['notion'], match: h => isDomain(h, 'notion.so') || isDomain(h, 'notion.site') },
  { label: 'Slack', aliases: ['slack'], match: h => isDomain(h, 'slack.com') },
  { label: 'Figma', aliases: ['figma'], match: h => isDomain(h, 'figma.com') },
  { label: 'LinkedIn', aliases: ['linkedin', 'linked in'], match: h => isDomain(h, 'linkedin.com') },
  { label: 'X', aliases: ['x', 'twitter'], match: h => isDomain(h, 'x.com') || isDomain(h, 'twitter.com') },
  { label: 'ChatGPT', aliases: ['chatgpt', 'chat gpt'], darkInvert: true, match: h => isDomain(h, 'chatgpt.com') || h === 'chat.openai.com' },
  { label: 'Claude', aliases: ['claude'], match: h => isDomain(h, 'claude.ai') },
  { label: 'YouTube', aliases: ['youtube', 'you tube'], match: h => isDomain(h, 'youtube.com') || h === 'youtu.be' },
  { label: 'Proton', aliases: ['proton', 'protonmail', 'proton mail'], match: h => isDomain(h, 'proton.me') || isDomain(h, 'protonmail.com') },
  { label: 'Stripe', aliases: ['stripe'], match: h => isDomain(h, 'stripe.com') }
]

/** Returns compact presentation & voice-matching metadata for a web URL, or null when no specific rule applies. */
export function compactMetaForUrl(url: string | null | undefined): CompactHostMeta | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    const host = parsed.hostname.toLowerCase()
    const path = parsed.pathname
    for (const rule of HOST_COMPACT_RULES) {
      if (rule.match(host, path)) {
        return {
          label: rule.label,
          ...(rule.aliases ? { aliases: rule.aliases } : {}),
          ...(rule.darkInvert ? { darkInvert: true } : {}),
          ...(rule.lightInvert ? { lightInvert: true } : {})
        }
      }
    }
    return null
  } catch {
    return null
  }
}
