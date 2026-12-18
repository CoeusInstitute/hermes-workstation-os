import { describe, expect, it } from 'vitest'
import { matchWindows } from '../src/main/windowsControl'
import {
  buildIntentRequest,
  DEFAULT_VOICE_CONTROL_PREFS,
  intentPrompt,
  parseIntentReply,
  resolveClarificationReply,
  routeVoiceUtterance,
  type VoiceClarification,
  type VoiceRouteContext
} from '../src/shared/voiceControl'

const ctx = (overrides: Partial<VoiceRouteContext> = {}): VoiceRouteContext => ({
  source: 'main',
  activeTab: { index: 3, id: 't3', kind: 'web', title: 'saadkamal/opensky', url: 'https://github.com/saadkamal/opensky', profile: 'work', active: true },
  tabs: [
    { index: 1, id: 'graph', kind: 'graph', title: 'Graph', url: '' },
    { index: 3, id: 't3', kind: 'web', title: 'saadkamal/opensky', url: 'https://github.com/saadkamal/opensky', profile: 'work', active: true },
    { index: 4, id: 't4', kind: 'web', title: 'Supabase', url: 'https://supabase.com/dashboard/project/abc', profile: 'work' },
    { index: 7, id: 't7', kind: 'web', title: 'Mercury', url: 'https://app.mercury.com/dashboard', profile: 'work' },
    { index: 14, id: 't14', kind: 'web', title: 'Mail - Outlook', url: 'https://outlook.cloud.microsoft/mail/', profile: 'work' }
  ],
  bookmarks: [{ title: 'Vercel Projects', url: 'https://vercel.com/example-projects' }],
  loadouts: [{ id: 'lo1', name: 'Daily Ops' }],
  recipes: [],
  approvedApps: DEFAULT_VOICE_CONTROL_PREFS.approvedApps,
  hasDraft: false,
  hasAttachments: false,
  numbersActive: false,
  lastReceipt: null,
  now: 1_000_000,
  unprefixedHarness: 'smart',
  ...overrides
})

const direct = (said: string, c = ctx()) => {
  const d = routeVoiceUtterance(said, c)
  return d.lane === 'direct' ? d.actions : d.lane
}

describe('Rev 93 voice: commands act, and a question is asked only between two real meanings', () => {
  it('closes a Windows app or a named tab instead of asking where to send the words', () => {
    expect(direct('Please close the Teams app.')).toEqual([{ kind: 'win-close-app', target: 'teams' }])
    expect(direct('Can you close Teams?')).toEqual([{ kind: 'win-close-app', target: 'teams' }])
    expect(direct('Quit Notepad')).toEqual([{ kind: 'win-close-app', target: 'notepad' }])
    expect(direct('Close Supabase')).toEqual([{ kind: 'tab-show', index: 4, id: 't4', title: 'Supabase', slot: undefined }, { kind: 'tab-nav', action: 'close' }])
    expect(direct('Close tab')).toEqual([{ kind: 'tab-nav', action: 'close' }])
    // Only an app known by name is closed outright. Everything else is the model's to read, never a guess at a window or a tab.
    for (const said of ['Close the Supabase app', 'Close the deal', 'Close the deal with Acme', 'Close all tabs', 'Close everything', 'Shut down the computer', 'Quit smoking', 'Close the door', 'Maximize profits']) {
      expect(direct(said), said).toBe('resolve')
    }
    // "the app" is not a tab whose address begins with app. (Mercury is tab 7 here).
    for (const said of ['Close the app', 'Quit the app', 'Exit the app', 'Close the window', 'Close the tab please']) {
      const got = direct(said)
      expect(Array.isArray(got) && got.some(a => a.kind === 'tab-show'), said).toBe(false)
    }
    // The Workstation window in front is never closed by voice.
    expect(direct('Close this window')).toBe('resolve')
    expect(direct('Close this window', ctx({ source: 'global' }))).toEqual([{ kind: 'win-close-app', target: 'this' }])
  })

  it('names windows, volume and media directly', () => {
    expect(direct('Minimize Teams')).toEqual([{ kind: 'win-state', state: 'minimize', target: 'teams' }])
    expect(direct('Maximize window')).toEqual([{ kind: 'win-state', state: 'maximize' }])
    expect(direct('Volume up')).toEqual([{ kind: 'win-media', key: 'volume-up' }])
    expect(direct('Mute')).toEqual([{ kind: 'win-media', key: 'mute' }])
    expect(direct('Pause the music')).toEqual([{ kind: 'win-media', key: 'play-pause' }])
    expect(direct('Stop')).toEqual([{ kind: 'shell', action: 'stop-turn' }])
  })

  it('asks Windows or Workstation once when a name is both, and honours a hint or a remembered answer', () => {
    const asked = routeVoiceUtterance('Open Outlook', ctx())
    expect(asked.lane).toBe('clarify')
    if (asked.lane !== 'clarify') return
    expect(asked.prompt).toBe('Do you mean outlook in Windows, or the tab in Workstation?')
    expect(asked.options.map(o => o.remember)).toEqual([{ target: 'outlook', surface: 'windows' }, { target: 'outlook', surface: 'workstation' }])
    expect(direct('Open the Outlook app')).toEqual([{ kind: 'win-open-app', app: 'outlook' }])
    expect(direct('Open Outlook in Windows')).toEqual([{ kind: 'win-open-app', app: 'outlook' }])
    expect(direct('Open the Outlook tab')).toEqual([{ kind: 'tab-show', index: 14, id: 't14', title: 'Mail - Outlook', slot: undefined }])
    expect(direct('Open Outlook', ctx({ surfaceChoice: { outlook: 'windows' } }))).toEqual([{ kind: 'win-open-app', app: 'outlook' }])
    expect(direct('Open Outlook', ctx({ surfaceChoice: { outlook: 'workstation' } }))).toEqual([{ kind: 'tab-show', index: 14, id: 't14', title: 'Mail - Outlook', slot: undefined }])
    // Only one meaning: no question.
    expect(direct('Open Supabase')).toEqual([{ kind: 'tab-show', index: 4, id: 't4', title: 'Supabase', slot: undefined }])
    expect(direct('Open Excel')).toEqual([{ kind: 'win-open-app', app: 'excel' }])
  })

  it('sends unmatched words to the intent model or to Hermes, never to the three-way question, unless he chose it', () => {
    expect(routeVoiceUtterance('Get the Vercel dashboard on screen', ctx()).lane).toBe('resolve')
    // A command in polite question form is a command, not a question for the quick answer.
    expect(routeVoiceUtterance('Could you put Cursor on my left screen?', ctx()).lane).toBe('resolve')
    expect(direct('Pull up Supabase')).toEqual([{ kind: 'tab-show', index: 4, id: 't4', title: 'Supabase', slot: undefined }])
    expect(routeVoiceUtterance('Can you tidy up my tabs?', ctx()).lane).toBe('resolve')
    expect(routeVoiceUtterance('Update my release plan in Obsidian', ctx())).toEqual({ lane: 'hermes-submit', text: 'Update my release plan in Obsidian', newSession: false, explicit: false })
    expect(routeVoiceUtterance('What is the capital of France?', ctx()).lane).toBe('quick-answer')
    expect(routeVoiceUtterance('Get the Vercel dashboard on screen', ctx({ unprefixedHarness: 'clarify' })).lane).toBe('clarify')
    expect(DEFAULT_VOICE_CONTROL_PREFS.unprefixedHarness).toBe('smart')
  })

  it('gives the model names only, and never the title of a restricted page', () => {
    const req = buildIntentRequest('pull up the bank', ctx(), ['ms-teams', 'ms-teams', 'OUTLOOK'])
    expect(req.tabs).toContain('4. Supabase (supabase.com)')
    // A bank, health or client page is not named to the model at all.
    expect(req.tabs.join(' ')).not.toMatch(/mercury/i)
    expect(req.tabs.find(t => t.startsWith('3.'))).toBe('3. saadkamal/opensky (github.com) [active]')
    expect(req.openApps).toEqual(['ms-teams', 'OUTLOOK'])
    const prompt = intentPrompt(req)
    expect(prompt?.input).toContain('COMMAND: "pull up the bank"')
    expect(prompt?.instructions).toContain('"kind":"win-close-app"')
    expect(intentPrompt({ transcript: '  ' })).toBeNull()
    expect(intentPrompt({ transcript: 'x', tabs: 'not a list' })?.input).toContain('TABS: none')
  })

  it('runs only checked actions of the model reply', () => {
    const c = ctx()
    const said = 'pull up the supabase thing'
    expect(parseIntentReply('{"do":[{"kind":"tab-show","index":4}]}', said, c)).toEqual({ lane: 'direct', actions: [{ kind: 'tab-show', index: 4, id: 't4', title: 'Supabase', slot: undefined }], label: 'Tab 4 · Supabase' })
    // A fence, a bare action and a second object are all read.
    expect(parseIntentReply('```json\n{"kind":"win-open-app","app":"Microsoft Excel"}\n```', said, c)).toMatchObject({ lane: 'direct', actions: [{ kind: 'win-open-app', app: 'excel' }] })
    expect(parseIntentReply('{"kind":"nope"}{"do":[{"kind":"win-media","key":"mute"}]}', said, c)).toMatchObject({ lane: 'direct', actions: [{ kind: 'win-media', key: 'mute' }] })
    expect(parseIntentReply('{"do":[{"kind":"tab-close","index":4}]}', said, c)).toMatchObject({ actions: [{ kind: 'tab-show', index: 4 }, { kind: 'tab-nav', action: 'close' }] })
    expect(parseIntentReply('{"hermes":true}', said, c)).toEqual({ lane: 'hermes-submit', text: said, newSession: false, explicit: false })
    expect(parseIntentReply('{"quick":true}', said, c)).toMatchObject({ lane: 'quick-answer', question: said, explicit: false })
    expect(parseIntentReply('{"quick":true}', "don't close teams", c)).toMatchObject({ lane: 'hermes-submit' })
    // Refused: an unknown shape, a tab that is not open, an app off the approved list, a non-web address, one bad step of two, too many steps.
    for (const bad of [
      '{"do":[{"kind":"run","command":"del *"}]}',
      '{"do":[{"kind":"tab-show","index":99}]}',
      '{"do":[{"kind":"win-open-app","app":"regedit"}]}',
      '{"do":[{"kind":"tab-open-url","url":"file:///C:/Users"}]}',
      '{"do":[{"kind":"tab-show","index":4},{"kind":"shell","action":"send-draft"}]}',
      '{"do":[{"kind":"tab-nav","action":"next"},{"kind":"tab-nav","action":"next"},{"kind":"tab-nav","action":"next"},{"kind":"tab-nav","action":"next"}]}',
      '{"do":[{"kind":"type","text":"hello"}]}',
      'no json here',
      ''
    ]) expect(parseIntentReply(bad, said, c), bad).toBeNull()
    expect(parseIntentReply('{"do":[{"kind":"win-open-app","app":"teams"}]}', said, ctx({ approvedApps: ['excel'] }))).toBeNull()
  })

  it('keeps the guards of the direct lanes on the model lane', () => {
    const c = ctx()
    // A risky label needs the physical click; with another step beside it the plan is void.
    const click = parseIntentReply('{"do":[{"kind":"page-click-label","label":"Send"}]}', 'hit the send thing', c)
    expect(click).toMatchObject({ lane: 'clarify', options: [{ id: 'confirm-click', spokenMatches: [] }] })
    expect(parseIntentReply('{"do":[{"kind":"page-click-label","label":"Delete"},{"kind":"tab-nav","action":"close"}]}', 'x', c)).toBeNull()
    // Negations and outward verbs are never acted on: Hermes gets the words.
    expect(parseIntentReply('{"do":[{"kind":"win-close-app","target":"teams"}]}', "don't close teams", c)).toMatchObject({ lane: 'hermes-submit' })
    expect(parseIntentReply('{"do":[{"kind":"page-click-label","label":"Continue"}]}', 'pay the invoice', c)).toMatchObject({ lane: 'hermes-submit' })
  })

  it('turns the model question into options he can speak, and needs two that stand', () => {
    const c = ctx()
    const reply = '{"ask":"Do you mean in Windows or in Workstation?","options":[{"label":"Windows app","do":[{"kind":"win-focus-window","target":"outlook"}]},{"label":"Workstation tab","do":[{"kind":"tab-show","index":14}]},{"label":"Ask Hermes","hermes":true}]}'
    const d = parseIntentReply(reply, 'bring up my mail', c)
    expect(d?.lane).toBe('clarify')
    if (d?.lane !== 'clarify') return
    expect(d.prompt).toBe('Do you mean in Windows or in Workstation?')
    expect(d.options.map(o => o.label)).toEqual(['Windows app', 'Workstation tab', 'Ask Hermes'])
    const pending: VoiceClarification = { id: 'c1', prompt: d.prompt, transcript: d.transcript, createdAt: 0, expiresAt: 30_000, options: d.options }
    const pick = (said: string) => { const r = resolveClarificationReply(said, pending, 1000); return r && r !== 'cancel' ? r.id : r }
    expect(pick('Windows app')).toBe('model-0')
    expect(pick('the second one')).toBe('model-1')
    expect(pick('workstation tab please')).toBe('model-1')
    expect(pick('3')).toBe('model-2')
    expect(pick('never mind')).toBe('cancel')
    expect(pick('workstation tab and then close teams and open excel')).toBeNull()
    // A new short command is never read as an answer because it shares one word with an option.
    const asked = routeVoiceUtterance('Open Outlook', c)
    if (asked.lane !== 'clarify') throw new Error('expected the Windows or Workstation question')
    const surface: VoiceClarification = { id: 'c2', prompt: asked.prompt, transcript: asked.transcript, createdAt: 0, expiresAt: 30_000, options: asked.options }
    const answer = (said: string) => { const r = resolveClarificationReply(said, surface, 1000); return r && r !== 'cancel' ? r.id : r }
    for (const said of ['new tab', 'close the tab', 'close hermes', 'open the app', 'next tab']) expect(answer(said), said).toBeNull()
    expect(answer('in Windows please')).toBe('surface-windows')
    expect(answer('Windows.')).toBe('surface-windows')
    expect(answer('the tab')).toBe('surface-workstation')
    expect(answer('um, workstation')).toBe('surface-workstation')
    // One option left after the checks is not a question.
    expect(parseIntentReply('{"ask":"Which?","options":[{"label":"A","do":[{"kind":"bogus"}]},{"label":"B","hermes":true}]}', 'x', c)).toBeNull()
  })

  it('matches an app by its process before a word in a title, and never this app', () => {
    const w = (processName: string, title: string) => ({ hwnd: title, processName, title, rect: { left: 0, top: 0, right: 800, bottom: 600 } })
    const all = [w('ms-teams', 'Chat | Microsoft Teams'), w('msedge', 'Teams pricing - Edge'), w('Hermes Workstation', 'Teams audit - Hermes Workstation'), w('Code', 'notes.md - Visual Studio Code')]
    expect(matchWindows(all, 'teams', 'Hermes Workstation').map(m => m.processName)).toEqual(['ms-teams'])
    expect(matchWindows(all, 'visual studio code', 'Hermes Workstation').map(m => m.processName)).toEqual(['Code'])
    expect(matchWindows(all, 'hermes workstation', 'Hermes Workstation')).toEqual([])
    expect(matchWindows(all, 'pricing', 'Hermes Workstation').map(m => m.processName)).toEqual(['msedge'])
    expect(matchWindows(all, '', 'Hermes Workstation')).toEqual([])
    // A known app is its own process only: Notepad++ is not Notepad, by process or by title.
    const pads = [w('notepad++', 'new 1 - Notepad++'), w('ApplicationFrameHost', 'Calculator'), w('ApplicationFrameHost', 'Settings')]
    expect(matchWindows(pads, 'notepad', 'Hermes Workstation')).toEqual([])
    // A Store app is known by the title of its frame window.
    expect(matchWindows(pads, 'calculator', 'Hermes Workstation').map(m => m.title)).toEqual(['Calculator'])
    expect(matchWindows(pads, 'settings', 'Hermes Workstation').map(m => m.title)).toEqual(['Settings'])
    expect(matchWindows(all, 'vscode', 'Hermes Workstation').map(m => m.processName)).toEqual(['Code'])
    expect(matchWindows([w('Spotify', 'Spotify Premium'), w('SpotifyHelperApp', 'x')], 'spotify', '').map(m => m.processName)).toEqual(['Spotify'])
    // Part of a process name, and a window whose owner cannot be read, are still found when no own app is excluded.
    expect(matchWindows([w('WindowsTerminal', 'PowerShell')], 'terminal', '').map(m => m.processName)).toEqual(['WindowsTerminal'])
    expect(matchWindows([w('', 'Task Manager')], 'task manager', '').map(m => m.title)).toEqual(['Task Manager'])
  })
})
