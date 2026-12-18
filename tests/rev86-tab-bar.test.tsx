import { describe, expect, it } from 'vitest'
import { compactTabLabel } from '../src/renderer/viewport/tabCompact'
import type { Tab } from '../src/renderer/viewport/useTabs'

const web = (url: string): Tab => ({ id: 't1', kind: 'web', url })

describe('Rev 86: Compact single-word labels for frequently used canvas tabs', () => {
  it('maps common developer and productivity apps to their single-word tab label', () => {
    const cases: Array<[Tab, string]> = [
      [web('https://hermes-agent.nousresearch.com/docs'), 'Hermes'],
      [web('https://nousresearch.com/'), 'Nous'],
      [web('https://openrouter.ai/activity'), 'OpenRouter'],
      [web('https://vercel.com/dashboard'), 'Vercel'],
      [web('https://www.linkedin.com/feed/'), 'LinkedIn'],
      [web('https://github.com/example-org'), 'GitHub'],
      [web('https://supabase.com/dashboard/project/abc'), 'Supabase'],
      [web('https://mail.google.com/mail/u/0/'), 'Gmail'],
      [{ id: 'm1', kind: 'mail', account: 'gmail' }, 'Gmail'],
      [{ id: 'm2', kind: 'mail', account: 'gmail-work' }, 'Gmail'],
      [{ id: 'p1', kind: 'plugin', pluginId: 'obsidian' }, 'Obsidian'],
      [{ id: 's1', kind: 'settings' }, 'Settings'],
      [{ id: 'm3', kind: 'mail', account: 'outlook' }, 'Outlook'],
      [web('https://outlook.cloud.microsoft/mail/inbox'), 'Outlook'],
      [web('https://teams.microsoft.com/v2/'), 'Teams'],
      [web('https://portal.azure.com/'), 'Azure'],
      [web('https://linear.app/team/inbox'), 'Linear'],
      [web('https://www.notion.so/workspace'), 'Notion'],
      [web('https://app.slack.com/client'), 'Slack'],
      [web('https://www.figma.com/files'), 'Figma'],
      [web('https://x.com/home'), 'X'],
      [web('https://twitter.com/home'), 'X'],
      [web('https://chatgpt.com/'), 'ChatGPT'],
      [web('https://claude.ai/'), 'Claude'],
      [web('https://www.youtube.com/watch?v=123'), 'YouTube'],
      [web('https://mail.proton.me/u/0/inbox'), 'Proton'],
      [web('https://dashboard.stripe.com/'), 'Stripe']
    ]
    for (const [tab, expected] of cases) {
      expect(compactTabLabel(tab)).toBe(expected)
    }
  })

  it('leaves non-listed sites and non-matching workspace tabs untouched (null)', () => {
    expect(compactTabLabel(web('https://example.org/app'))).toBeNull()
    expect(compactTabLabel(web('https://random-demo.vercel.app/'))).toBeNull()
    expect(compactTabLabel({ id: 'g', kind: 'graph' })).toBeNull()
    expect(compactTabLabel({ id: 'f', kind: 'file', path: 'C:/notes.md' })).toBeNull()
    expect(compactTabLabel({ id: 't', kind: 'terminal', n: 1 })).toBeNull()
    expect(compactTabLabel({ id: 'p2', kind: 'plugin', pluginId: 'security' })).toBeNull()
  })
})
