import { describe, expect, it } from 'vitest'
import { DEFAULT_VOICE_CONTROL_PREFS, matchUsedSite, routeVoiceUtterance, type VoiceRouteContext } from '../src/shared/voiceControl'

const web = (index: number, title: string, url: string, profile: 'work' | 'personal' = 'work') => ({ index, id: `t${index}`, kind: 'web' as const, title, url, profile })
const linkedin = web(12, 'www.linkedin.com', 'https://www.linkedin.com/feed/')
const SITES = ['x.com', 'github.com', 'linkedin.com', 'portal.azure.com', 'verified.examplebank.com', 'myaccounts.examplebank.com', 'examplebank.com', 'login.microsoftonline.com', 'duckduckgo.com', 'acme.institute', 'demo-report-app.azurewebsites.net', 'bbc.co.uk', 'mail.google.com', 'accounts.google.com']

const ctx = (overrides: Partial<VoiceRouteContext> = {}): VoiceRouteContext => ({
  source: 'main',
  activeTab: web(10, 'Example User on X', 'https://x.com/example/status/1'),
  tabs: [
    { index: 1, id: 'graph', kind: 'graph', title: 'Graph', url: '' },
    web(4, 'github.com', 'https://github.com/CoeusInstitute/hermes-workstation-os'),
    web(9, 'Models | OpenRouter', 'https://openrouter.ai/models'),
    web(10, 'Example User on X', 'https://x.com/example/status/1'),
    linkedin
  ],
  bookmarks: [{ title: 'LinkedIn Ads', url: 'https://www.linkedin.com/campaignmanager' }],
  loadouts: [],
  recipes: [],
  approvedApps: DEFAULT_VOICE_CONTROL_PREFS.approvedApps,
  hasDraft: false,
  hasAttachments: false,
  numbersActive: false,
  lastReceipt: null,
  now: 1_000_000,
  unprefixedHarness: 'smart',
  installedApps: ['Unsloth', 'Google Chrome', 'Phone Link', 'GitHub Desktop', 'GitHub Copilot'],
  pinnedFolders: [],
  usedSites: SITES,
  ...overrides
})
const closed = (overrides: Partial<VoiceRouteContext> = {}) => ctx({ tabs: ctx().tabs.filter(t => t.id !== linkedin.id), bookmarks: [], ...overrides })
const direct = (said: string, c = ctx()) => {
  const d = routeVoiceUtterance(said, c)
  return d.lane === 'direct' ? d.actions : d.lane
}

describe('Rev 97 voice: a tab is named by whole words, and a frequently visited site opens in a new tab when none is open', () => {
  const show = [{ kind: 'tab-show', index: 12, id: 't12', title: 'www.linkedin.com', slot: undefined }]
  const openNew = [{ kind: 'tab-open-url', url: 'https://linkedin.com/', label: 'linkedin.com' }]

  it('brings the LinkedIn tab to the front when it is open', () => {
    for (const said of ['Open LinkedIn', 'Open LinkedIn.', 'Open Linked In', 'Go to LinkedIn', 'Switch to LinkedIn', 'Pull up LinkedIn', 'Show me LinkedIn', 'Open the LinkedIn tab', 'Open my LinkedIn']) {
      expect(direct(said), said).toEqual(show)
    }
    expect(direct('Close LinkedIn')).toEqual([...show, { kind: 'tab-nav', action: 'close' }])
  })

  it('opens LinkedIn in a new tab when no tab of it is open', () => {
    for (const said of ['Open LinkedIn', 'Open Linked In', 'Go to LinkedIn', 'Pull up LinkedIn', 'Open the LinkedIn site', 'Open my LinkedIn']) {
      expect(direct(said, closed()), said).toEqual(openNew)
    }
    // Without the list of visited sites, the words go to the model as before (the control).
    expect(direct('Open LinkedIn', closed({ usedSites: undefined }))).toBe('resolve')
    // "the LinkedIn app" names Windows, where there is none: not a tab.
    expect(direct('Open the LinkedIn app', closed())).toBe('resolve')
    // Closing what is not open is not a reason to open it.
    expect(direct('Close LinkedIn', closed())).toBe('resolve')
  })

  it('never takes part of a word for a tab, a bookmark or a site', () => {
    // Regression: "open the link" showed the LinkedIn tab.
    for (const said of ['Open the link', 'Open link', 'Close the link', 'Open linked', 'Go to the link', 'Open hub', 'Open router', 'Open the port', 'Open git']) {
      expect(direct(said), said).toBe('resolve')
      expect(direct(said, closed()), said).toBe('resolve')
    }
    // Whole words still name a tab, by title or by host, said together or apart.
    expect(direct('Open GitHub')).toEqual([{ kind: 'tab-show', index: 4, id: 't4', title: 'github.com', slot: undefined }])
    expect(direct('Open Git Hub')).toEqual([{ kind: 'tab-show', index: 4, id: 't4', title: 'github.com', slot: undefined }])
    expect(direct('Open Open Router')).toEqual([{ kind: 'tab-show', index: 9, id: 't9', title: 'Models | OpenRouter', slot: undefined }])
    expect(direct('Open models')).toEqual([{ kind: 'tab-show', index: 9, id: 't9', title: 'Models | OpenRouter', slot: undefined }])
    expect(direct('Open X')).toEqual([{ kind: 'tab-show', index: 10, id: 't10', title: 'Example User on X', slot: undefined }])
    // A bookmark by a whole word of its title.
    expect(direct('Open ads', closed({ bookmarks: ctx().bookmarks }))).toEqual([{ kind: 'tab-open-url', url: 'https://www.linkedin.com/campaignmanager', label: 'LinkedIn Ads', profile: undefined }])
  })

  it('names a used site by its domain, and opens the domain or its one host', () => {
    expect(matchUsedSite(SITES, 'LinkedIn')).toBe('linkedin.com')
    expect(matchUsedSite(SITES, 'linked in')).toBe('linkedin.com')
    expect(matchUsedSite(SITES, 'x')).toBe('x.com')
    expect(matchUsedSite(SITES, 'azure')).toBe('portal.azure.com')
    expect(matchUsedSite(SITES, 'example bank')).toBe('examplebank.com')
    expect(matchUsedSite(SITES, 'google')).toBe('google.com')
    expect(matchUsedSite(SITES, 'duck duck go')).toBe('duckduckgo.com')
    expect(matchUsedSite(SITES, 'acme')).toBe('acme.institute')
    expect(matchUsedSite(SITES, 'bbc')).toBe('bbc.co.uk')
    expect(matchUsedSite(['shop.example.com:8443'], 'example')).toBe('shop.example.com:8443')
    // Part of a name, a subdomain, a suffix, a stop word, or a name two domains share: no site.
    for (const none of ['link', 'linked', 'portal', 'verified', 'login', 'com', 'institute', 'demo', 'it', 'the', '', 'youtube']) expect(matchUsedSite(SITES, none), none).toBeNull()
    expect(matchUsedSite(['linkedin.com', 'linkedin.cn'], 'linkedin')).toBeNull()
  })

  it('keeps an app, a folder and the Workstation ahead of a site of the same name', () => {
    const c = closed({ usedSites: [...SITES, 'chrome.com', 'settings.com', 'downloads.com'] })
    expect(direct('Open Chrome', c)).toEqual([{ kind: 'win-open-app', app: 'Google Chrome' }])
    expect(direct('Open settings', c)).toEqual([{ kind: 'shell', action: 'open-settings' }])
    expect(direct('Open downloads', c)).toEqual([{ kind: 'win-open-folder', query: 'downloads' }])
    // Two apps begin with "github": neither is opened, and the visited site is.
    expect(direct('Open GitHub', closed({ tabs: [ctx().tabs[0]] }))).toEqual([{ kind: 'tab-open-url', url: 'https://github.com/', label: 'github.com' }])
  })
})
