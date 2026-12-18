import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createAltForwarder, pickRelativeDisplay, resolveLocalFolder } from '../src/main/windowsControl'
import { downsampleToPcm16, encodeWavPcm16 } from '../src/renderer/chat/pcmRecorder'
import { showNumbersScript } from '../src/renderer/viewport/pageScripts'
import {
  buildHarnessClarification,
  DEFAULT_VOICE_CONTROL_PREFS,
  hasDeicticReference,
  isRestrictedSurface,
  resolveClarificationReply,
  routeVoiceUtterance,
  searchEngineUrl,
  type VoiceClarification,
  type VoiceRouteContext
} from '../src/shared/voiceControl'

const baseCtx = (overrides: Partial<VoiceRouteContext> = {}): VoiceRouteContext => ({
  source: 'webview',
  activeTab: { index: 3, id: 't3', kind: 'web', title: 'example-org/sample-repo', url: 'https://github.com/example-org/sample-repo', profile: 'work', active: true },
  tabs: [
    { index: 1, id: 'graph', kind: 'graph', title: 'Graph', url: '', active: false },
    { index: 2, id: 't2', kind: 'mail', title: 'Project evaluation - user@example.com', url: 'https://mail.google.com/mail/u/0/', profile: 'personal' },
    { index: 3, id: 't3', kind: 'web', title: 'example-org/sample-repo', url: 'https://github.com/example-org/sample-repo', profile: 'work', active: true },
    { index: 4, id: 't4', kind: 'web', title: 'Supabase', url: 'https://supabase.com/dashboard/project/abc', profile: 'work' },
    { index: 9, id: 't9', kind: 'web', title: 'Home / X', url: 'https://x.com/home', profile: 'work' },
    { index: 13, id: 't13', kind: 'mail', title: 'Inbox - Outlook', url: 'https://outlook.cloud.microsoft/mail/', profile: 'work' },
    { index: 15, id: 't15', kind: 'mail', title: 'Sent Items - Outlook', url: 'https://outlook.cloud.microsoft/mail/sentitems', profile: 'work', slot: '1' }
  ],
  bookmarks: [
    { title: 'Vercel Projects', url: 'https://vercel.com/example-projects', profile: 'work' },
    { title: 'Mercury Dashboard', url: 'https://app.mercury.com/dashboard', profile: 'work' }
  ],
  loadouts: [{ id: 'lo1', name: 'Daily Ops' }],
  recipes: [{ id: 'r1', phrase: 'deployment board', label: 'Deployment Board', enabled: true, steps: [{ kind: 'open-url', target: 'https://vercel.com/example-projects', profile: 'work' }] }],
  approvedApps: DEFAULT_VOICE_CONTROL_PREFS.approvedApps,
  hasDraft: false,
  hasAttachments: false,
  numbersActive: false,
  lastReceipt: null,
  now: 1_000_000,
  unprefixedHarness: 'clarify',
  foregroundApp: { processName: 'winword', title: 'Doc1 - Word' },
  ...overrides
})

describe('Rev 92 control-first 5-lane voice router', () => {
  it('explicit Query stages in Composer without auto-submitting; New Query opens fresh session', () => {
    expect(routeVoiceUtterance('Query review this scope doc against Alex email', baseCtx())).toEqual({
      lane: 'query-draft',
      text: 'review this scope doc against Alex email',
      newSession: false
    })
    expect(routeVoiceUtterance('New query audit workspace onboarding', baseCtx())).toEqual({
      lane: 'query-draft',
      text: 'audit workspace onboarding',
      newSession: true
    })
    expect(routeVoiceUtterance('Query send check my inbox', baseCtx())).toEqual({
      lane: 'hermes-submit',
      text: 'check my inbox',
      newSession: false,
      explicit: true
    })
    expect(routeVoiceUtterance('Ask Hermes update project scope', baseCtx())).toEqual({
      lane: 'hermes-submit',
      text: 'update project scope',
      newSession: false,
      explicit: true
    })
  })

  it('explicit Quick and Type prefixes always win over direct reflexes', () => {
    expect(routeVoiceUtterance('Quick what is 18 percent of 47000?', baseCtx())).toEqual({
      lane: 'quick-answer',
      question: 'what is 18 percent of 47000?',
      includePage: false,
      explicit: true
    })
    expect(routeVoiceUtterance('Type thanks Alex, reviewing today', baseCtx())).toEqual({
      lane: 'direct',
      actions: [{ kind: 'type', text: 'thanks Alex, reviewing today' }],
      label: 'Type text'
    })
  })

  it('routes core Workstation-UI and Canvas search commands directly with DuckDuckGo default', () => {
    expect(routeVoiceUtterance('Open a new session', baseCtx())).toMatchObject({ lane: 'direct', actions: [{ kind: 'shell', action: 'new-session' }] })
    expect(routeVoiceUtterance('Open voice settings', baseCtx())).toMatchObject({ lane: 'direct', actions: [{ kind: 'shell', action: 'open-voice-settings' }] })
    expect(routeVoiceUtterance('Search for WCAG contrast rules', baseCtx())).toEqual({
      lane: 'direct',
      actions: [{ kind: 'search', query: 'WCAG contrast rules', profile: 'work' }],
      label: 'Search: WCAG contrast rules'
    })
    expect(routeVoiceUtterance('Search personal for Portland weather', baseCtx())).toEqual({
      lane: 'direct',
      actions: [{ kind: 'search', query: 'Portland weather', profile: 'personal' }],
      label: 'Search (Personal): Portland weather'
    })
    expect(searchEngineUrl('Hermes Agent')).toBe('https://duckduckgo.com/?q=Hermes%20Agent')
  })

  it('keeps vault/email searches on the Hermes harness instead of DuckDuckGo', () => {
    const res = routeVoiceUtterance('Search my vault for architecture notes', baseCtx())
    expect(res.lane).toBe('clarify')
  })

  it('matches unique tabs, Loadouts, Bookmarks, Recipes, scroll follow-ups, and 2-step pure chains', () => {
    expect(routeVoiceUtterance('Show tab 4', baseCtx())).toMatchObject({ lane: 'direct', actions: [{ kind: 'tab-show', index: 4, id: 't4' }] })
    expect(routeVoiceUtterance('Open daily ops loadout', baseCtx())).toMatchObject({ lane: 'direct', actions: [{ kind: 'loadout', id: 'lo1' }] })
    expect(routeVoiceUtterance('Open deployment board', baseCtx())).toMatchObject({ lane: 'direct', actions: [{ kind: 'recipe' }] })
    expect(routeVoiceUtterance('Open Vercel Projects', baseCtx())).toMatchObject({ lane: 'direct', actions: [{ kind: 'tab-open-url', url: 'https://vercel.com/example-projects' }] })

    // Scroll follow-up strictly bound to same active tab within 15 s
    const receipt = { at: 995_000, action: 'page-scroll', summary: 'Scrolled down', tabId: 't3', direction: 'down' as const, tabIndex: 3 }
    expect(routeVoiceUtterance('A little more', baseCtx({ lastReceipt: receipt, now: 1_000_000 }))).toMatchObject({
      lane: 'direct',
      actions: [{ kind: 'page-scroll', direction: 'down', amount: 240, followUp: true }]
    })
    expect(routeVoiceUtterance('A little more', baseCtx({ tabs: [{ index: 9, id: 't9', kind: 'web', title: 'X', url: 'https://x.com', profile: 'work', active: true }], activeTab: { index: 9, id: 't9', kind: 'web', title: 'X', url: 'https://x.com', profile: 'work', active: true }, lastReceipt: receipt, now: 1_000_000 })).lane).not.toBe('direct')

    // Pure 2-step reflex chain runs together
    expect(routeVoiceUtterance('Switch to Supabase and scroll down', baseCtx())).toMatchObject({
      lane: 'direct',
      actions: [{ kind: 'tab-show', index: 4 }, { kind: 'page-scroll', direction: 'down', amount: 540 }]
    })
  })

  it('detects duplicate Personal vs Work targets and clarifies instead of guessing', () => {
    const ctx = baseCtx({
      tabs: [
        { index: 2, id: 'g1', kind: 'mail', title: 'Gmail Personal', url: 'https://mail.google.com/', profile: 'personal' },
        { index: 3, id: 'g2', kind: 'mail', title: 'Gmail Work', url: 'https://mail.google.com/mail/u/1/', profile: 'work' }
      ]
    })
    const res = routeVoiceUtterance('Switch to Gmail', ctx)
    expect(res.lane).toBe('clarify')
    if (res.lane === 'clarify') {
      expect(res.options.map(o => o.id)).toEqual(['personal', 'work'])
    }
  })

  it('routes Windows 11 app launch and 4-monitor placement directly', () => {
    expect(routeVoiceUtterance('Open calculator', baseCtx())).toMatchObject({ lane: 'direct', actions: [{ kind: 'win-open-app', app: 'calculator' }] })
    expect(routeVoiceUtterance('Move Outlook to my left monitor', baseCtx())).toMatchObject({
      lane: 'direct',
      actions: [{ kind: 'win-move-monitor', target: 'outlook', direction: 'left' }]
    })
  })

  it('blocks direct execution on negations, corrections, quotes, and risky outward actions', () => {
    const neg = routeVoiceUtterance("don't scroll down", baseCtx())
    expect(neg.lane).toBe('clarify')
    const risky = routeVoiceUtterance('Open settings and delete my account', baseCtx())
    expect(risky.lane).toBe('clarify')
    const quotes = routeVoiceUtterance('Open settings if it says "scroll down"', baseCtx())
    expect(quotes.lane).toBe('clarify')
  })

  it('routes simple self-contained questions to Fast Side-Answer without creating a session, while keeping harness cues in Hermes', () => {
    const simple = routeVoiceUtterance('What is 18 percent of 47,500?', baseCtx())
    expect(simple).toEqual({ lane: 'quick-answer', question: 'What is 18 percent of 47,500?', includePage: false, explicit: false })

    const page = routeVoiceUtterance('What is this page about?', baseCtx())
    expect(page).toEqual({ lane: 'quick-answer', question: 'What is this page about?', includePage: true, explicit: false })

    const harness = routeVoiceUtterance('Update my release plan in Obsidian', baseCtx())
    expect(harness.lane).toBe('clarify')
    if (harness.lane === 'clarify') {
      expect(harness.options.map(o => o.id)).toEqual(['this-session', 'new-session', 'query-box'])
    }
  })

  it('stages automatically when a draft already exists instead of overwriting it', () => {
    const res = routeVoiceUtterance('Update my release plan in Obsidian', baseCtx({ hasDraft: true }))
    expect(res).toEqual({ lane: 'query-draft', text: 'Update my release plan in Obsidian', newSession: false })
  })

  it('preserves active Spoken Clarification across utterance and resolves spoken replies strictly by whole phrase', () => {
    const pending: VoiceClarification = {
      id: 'cl-1',
      prompt: 'This session, new session, or query box?',
      transcript: 'Update my release plan in Obsidian',
      createdAt: 1000,
      expiresAt: 16000,
      options: [
        { id: 'this-session', label: 'This session', spokenMatches: ['this session', 'current'], decision: { lane: 'hermes-submit', text: 'Update my release plan in Obsidian', newSession: false, explicit: true } },
        { id: 'new-session', label: 'New session', spokenMatches: ['new session'], decision: { lane: 'hermes-submit', text: 'Update my release plan in Obsidian', newSession: true, explicit: true } },
        { id: 'query-box', label: 'Query box', spokenMatches: ['query box'], decision: { lane: 'query-draft', text: 'Update my release plan in Obsidian', newSession: false } }
      ]
    }
    const r1 = resolveClarificationReply('New session.', pending, 5000)
    expect(r1 && r1 !== 'cancel' ? r1.id : r1).toBe('new-session')
    const r2 = resolveClarificationReply('Query box', pending, 5000)
    expect(r2 && r2 !== 'cancel' ? r2.id : r2).toBe('query-box')
    expect(resolveClarificationReply('cancel', pending, 5000)).toBe('cancel')
    expect(resolveClarificationReply('new session and also open chrome', pending, 5000)).toBeNull()
    expect(resolveClarificationReply('new session', pending, 20000)).toBe('cancel')
  })

  it('blocks external page text extraction on restricted finance/health surfaces', () => {
    expect(isRestrictedSurface('https://app.mercury.com/dashboard', 'Mercury')).toBe(true)
    expect(isRestrictedSurface('https://portal.athenahealth.com', 'Athena')).toBe(true)
    expect(isRestrictedSurface('https://github.com/example-org/sample-repo', 'example-org/sample-repo')).toBe(false)
  })

  it('picks relative displays cleanly on a 4-monitor workstation layout and cancels Alt+Tab in AltForwarder', () => {
    const displays = [
      { id: 1, primary: false, workArea: { x: 0, y: 0, width: 1920, height: 1080 } },
      { id: 2, primary: true, workArea: { x: 1920, y: 0, width: 2560, height: 1440 } },
      { id: 3, primary: false, workArea: { x: 4480, y: 0, width: 1920, height: 1080 } },
      { id: 4, primary: false, workArea: { x: 1920, y: 1440, width: 2560, height: 1440 } }
    ]
    expect(pickRelativeDisplay(displays, { x: 3200, y: 700 }, 'left')?.id).toBe(1)
    expect(pickRelativeDisplay(displays, { x: 3200, y: 700 }, 'right')?.id).toBe(3)
    expect(pickRelativeDisplay(displays, { x: 3200, y: 700 }, 'bottom')?.id).toBe(4)
    expect(pickRelativeDisplay(displays, { x: 3200, y: 700 }, 'main')?.id).toBe(2)

    const events: string[] = []
    const feed = createAltForwarder({ source: 'main' }, ev => events.push(ev.type))
    feed({ type: 'keyDown', code: 'AltLeft', isAutoRepeat: false })
    feed({ type: 'keyDown', code: 'Tab' }) // Alt+Tab cancels cleanly
    feed({ type: 'keyUp', code: 'AltLeft' })
    expect(events).toEqual(['down', 'cancel'])
  })

  it('handles Whisper punctuation on prefixes, guards risky click labels, expired numbers, stopwords, and deictic receipt filtering', () => {
    // Whisper punctuation after single-word prefixes
    expect(routeVoiceUtterance('Query. Review this scope doc', baseCtx())).toEqual({ lane: 'query-draft', text: 'Review this scope doc', newSession: false })
    expect(routeVoiceUtterance('Hey Hermes! Check my inbox', baseCtx())).toEqual({ lane: 'hermes-submit', text: 'Check my inbox', newSession: false, explicit: true })
    expect(routeVoiceUtterance('Quick. What is 9 times 8?', baseCtx())).toEqual({ lane: 'quick-answer', question: 'What is 9 times 8?', includePage: false, explicit: true })
    expect(routeVoiceUtterance('Query.', baseCtx()).lane).toBe('noop')
    expect(routeVoiceUtterance('Hermes!', baseCtx()).lane).toBe('noop')

    // Risky click labels require physical confirmation (empty spokenMatches)
    const sendClick = routeVoiceUtterance('Click Send', baseCtx())
    expect(sendClick.lane).toBe('clarify')
    if (sendClick.lane === 'clarify') expect(sendClick.options[0].spokenMatches).toEqual([])
    expect(routeVoiceUtterance('Click Submit button', baseCtx()).lane).toBe('clarify')

    // Expired "click 7" never falls through to substring click; 31..48 number words work when active
    expect(routeVoiceUtterance('Click 7', baseCtx({ numbersActive: false })).lane).toBe('noop')
    expect(routeVoiceUtterance('Click forty-one', baseCtx({ numbersActive: true }))).toMatchObject({
      lane: 'direct',
      actions: [{ kind: 'page-numbers', action: 'click', number: 41 }]
    })

    // Stopwords never false-match tabs; Azure/codebase searches stay off DuckDuckGo
    expect(routeVoiceUtterance('Show me', baseCtx()).lane).not.toBe('direct')
    expect(routeVoiceUtterance('Look up our Azure subscription', baseCtx()).lane).toBe('clarify')
    expect(routeVoiceUtterance('Search the codebase for koffi', baseCtx()).lane).toBe('clarify')

    // Non-recursive escalation target & deictic receipt gate
    expect(buildHarnessClarification('Who is Alex?').lane).toBe('clarify')
    expect(hasDeicticReference('Summarize that')).toBe(true)
    expect(hasDeicticReference('Write a poem about dogs')).toBe(false)

    // Blur cancels held Left Alt forwarder so Alt+Tab never sticks the mic
    const evs: string[] = []
    const fwd = createAltForwarder({ source: 'webview' }, ev => evs.push(ev.type))
    fwd({ type: 'keyDown', code: 'AltLeft', isAutoRepeat: false })
    fwd.cancel()
    fwd({ type: 'keyUp', code: 'AltLeft' })
    expect(evs).toEqual(['down', 'cancel'])

    // showNumbersScript queries real [data-hw-ref] attributes tagged by lookScript
    expect(showNumbersScript(48)).toContain('[data-hw-ref]')
    expect(showNumbersScript(48)).not.toContain('window.__hw')
  })

  it('routes File Explorer folder commands, drive paths, app launch verbs, and window focus directly without falling into Hermes clarify', () => {
    expect(routeVoiceUtterance('Open the folder MyDocuments from File Explorer', baseCtx())).toEqual({
      lane: 'direct',
      actions: [{ kind: 'win-open-folder', query: 'mydocuments' }],
      label: 'Open "mydocuments" in File Explorer'
    })
    expect(routeVoiceUtterance('Open the folder MyDocuments', baseCtx())).toEqual({
      lane: 'direct',
      actions: [{ kind: 'win-open-folder', query: 'mydocuments' }],
      label: 'Open "mydocuments" folder'
    })
    expect(routeVoiceUtterance('Open the my documents folder in file explorer', baseCtx())).toEqual({
      lane: 'direct',
      actions: [{ kind: 'win-open-folder', query: 'my documents' }],
      label: 'Open "my documents" in File Explorer'
    })
    expect(routeVoiceUtterance('Open my documents', baseCtx())).toEqual({
      lane: 'direct',
      actions: [{ kind: 'win-open-folder', query: 'my documents' }],
      label: 'Open "my documents" in File Explorer'
    })
    expect(routeVoiceUtterance('Open MyDocuments', baseCtx())).toEqual({
      lane: 'direct',
      actions: [{ kind: 'win-open-folder', query: 'mydocuments' }],
      label: 'Open "mydocuments" in File Explorer'
    })
    expect(routeVoiceUtterance('Open file explorer to downloads', baseCtx())).toEqual({
      lane: 'direct',
      actions: [{ kind: 'win-open-folder', query: 'downloads' }],
      label: 'Open "downloads" in File Explorer'
    })
    expect(routeVoiceUtterance('Open the project-alpha folder in file explorer', baseCtx())).toEqual({
      lane: 'direct',
      actions: [{ kind: 'win-open-folder', query: 'project-alpha' }],
      label: 'Open "project-alpha" in File Explorer'
    })
    expect(routeVoiceUtterance('Open C:\\Projects', baseCtx())).toEqual({
      lane: 'direct',
      actions: [{ kind: 'win-open-folder', query: 'C:\\Projects' }],
      label: 'Open folder C:\\Projects'
    })
    expect(routeVoiceUtterance('Launch the cursor app', baseCtx())).toEqual({
      lane: 'direct',
      actions: [{ kind: 'win-open-app', app: 'cursor' }],
      label: 'Open cursor'
    })
    expect(routeVoiceUtterance('Switch to cursor', baseCtx())).toEqual({
      lane: 'direct',
      actions: [{ kind: 'win-focus-window', target: 'cursor' }],
      label: 'Focus cursor'
    })
    // Positive & negative controls on real local folder resolution (isolated synthetic temp tree)
    const dir = mkdtempSync(join(tmpdir(), 'hw-vc-'))
    try {
      const sub = join(dir, 'project-alpha')
      mkdirSync(sub, { recursive: true })
      expect(resolveLocalFolder('project alpha', [dir]).path?.toLowerCase()).toBe(sub.toLowerCase())
      expect(resolveLocalFolder('ProjectAlpha', [dir]).path?.toLowerCase()).toBe(sub.toLowerCase())
      expect(resolveLocalFolder('definitely-nonexistent-xyz-folder-999', [dir])).toEqual({})
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('downsamples Float32 PCM to 16-bit mono WAV with valid RIFF header in <1 ms scale', () => {
    const src = new Float32Array(48_000)
    for (let i = 0; i < src.length; i++) src[i] = Math.sin((2 * Math.PI * 440 * i) / 48_000) * 0.5
    const pcm = downsampleToPcm16([src], 48_000, 16_000)
    expect(pcm.length).toBe(16_000)
    const wav = encodeWavPcm16(pcm, 16_000)
    const view = new DataView(wav)
    expect(view.getUint32(24, true)).toBe(16_000)
    expect(view.getUint32(40, true)).toBe(32_000)
    expect(wav.byteLength).toBe(44 + 32_000)
  })
})
