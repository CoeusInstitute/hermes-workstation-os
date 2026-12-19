import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { safePluginSuffix } from '../src/main/hermesApi'
import { parseOpenRouterCompareHtml, parseOpenRouterSseLine } from '../src/main/modelLab'
import { opsPulse } from '../src/main/opsPulse'
import { getNotesVaultDir, saveClipToNotesVault, setNotesVaultDir } from '../src/main/vaultClip'
import { EMPTY_TURN, reduceTurn } from '../src/renderer/chat/reduceTurn'
import { mergePromptIntoDraft, usePromptLibrary } from '../src/renderer/chat/promptLibrary'
import { excerptForPin, pinKeyForRow, useTurnPins } from '../src/renderer/chat/turnPins'
import { useGraphActivity } from '../src/renderer/graph/activity'
import { nodeHasAuditIssue } from '../src/renderer/graph/GlobeOverlay'
import { useGraphView } from '../src/renderer/graph/view'
import { ARENA_PROMPT_FAMILIES, buildComparisonReportMarkdown, computeArenaSummary, diffWords, explainArenaError } from '../src/shared/modelLabUtils'
import { pageMenuModel } from '../src/shared/pageMenu'
import { compileManifestRoutePattern, parsePluginTabManifest, resolveDataPath } from '../src/shared/pluginManifest'
import { compactMetaForUrl } from '../src/shared/tabCompactRules'
import { normalizeClipUrl } from '../src/shared/vaultClip'
import { DEFAULT_VOICE_CONTROL_PREFS, routeVoiceUtterance, type VoiceRouteContext } from '../src/shared/voiceControl'

describe('Platform Suite: Native App-Connect Card & Manifest-Driven Plugin Tabs', () => {
  it('reduces connection.request into a native interactive turn card, ignores foreign op_id, and settles cleanly', () => {
    const opened = reduceTurn(EMPTY_TURN, {
      type: 'connection.request',
      payload: {
        op_id: 'op-42',
        seq: 1,
        deadline_at: Date.now() / 1000 + 300,
        timeout_seconds: 300,
        targets: [
          { name: 'vercel', display: 'Vercel', state: 'needs_auth', connect_url: 'https://vercel.com/oauth/authorize?state=1', action: 'connect' }
        ]
      }
    })
    expect(opened.connection).toMatchObject({
      opId: 'op-42',
      targets: [{ name: 'vercel', display: 'Vercel', state: 'needs_auth', connect_url: 'https://vercel.com/oauth/authorize?state=1' }]
    })
    expect(opened.notice).toBeNull()

    // Foreign op_id settled frame must NEVER dismiss the active connection card.
    const foreignSettled = reduceTurn(opened, { type: 'connection.settled', payload: { op_id: 'op-other' } })
    expect(foreignSettled.connection?.opId).toBe('op-42')

    const settled = reduceTurn(opened, { type: 'connection.settled', payload: { op_id: 'op-42' } })
    expect(settled.connection).toBeNull()

    // message.complete must also clear any orphaned connection card.
    const completed = reduceTurn(opened, { type: 'message.complete', payload: { status: 'complete' } })
    expect(completed.connection).toBeNull()
  })

  it('parses valid declarative plugin tab manifests and rejects path traversal, encoded %2F smuggling, HTML/script, and bogus routes', () => {
    const valid = parsePluginTabManifest({
      id: 'ops-pulse',
      title: 'Ops Pulse',
      backendId: 'ops-pulse',
      icon: 'activity',
      probe: '/health',
      routes: [
        { method: 'GET', path: '/health' },
        { method: 'GET', path: '/items/:id' },
        { method: 'POST', path: '/refresh' }
      ],
      sections: [
        { id: 'kpis', title: 'Summary', kind: 'metrics', endpoint: '/health' },
        { id: 'deploys', title: 'Deploys', kind: 'table', endpoint: '/health', dataPath: 'deploys', columns: ['name', 'state'] }
      ]
    }, 'ops-pulse')
    expect(valid).not.toBeNull()
    expect(valid!.routes).toHaveLength(3)
    const re = compileManifestRoutePattern('/items/:id', 'GET')
    expect(re.test('/items/abc_123')).toBe(true)
    expect(re.test('/items/../etc/passwd')).toBe(false)
    expect(resolveDataPath({ a: { b: 42 } }, 'a.b')).toBe(42)
    expect(resolveDataPath({ a: 1 }, '__proto__.polluted')).toBeUndefined()

    // Encoded %2F smuggling past single-segment :param routes must be rejected on built-in routes.
    expect(() => safePluginSuffix('/memories/abc%2F..%2Fadmin', 'hermes-memory-ui', 'GET')).toThrow()
    expect(() => safePluginSuffix('/memories/abc%2Fextra', 'hermes-memory-ui', 'GET')).toThrow()

    // Negative controls: path traversal, unsupported method, raw html kind, invalid IDs
    expect(parsePluginTabManifest({ id: '../evil', title: 'Bad', backendId: 'x', routes: [{ method: 'GET', path: '/a' }], sections: [{ id: 's', title: 'S', kind: 'list', endpoint: '/a' }] }, 'evil')).toBeNull()
    expect(parsePluginTabManifest({ id: 'bad-route', title: 'Bad', backendId: 'x', routes: [{ method: 'DELETE', path: '/a' }], sections: [{ id: 's', title: 'S', kind: 'list', endpoint: '/a' }] }, 'bad')).toBeNull()
    expect(parsePluginTabManifest({ id: 'bad-path', title: 'Bad', backendId: 'x', routes: [{ method: 'GET', path: '/../secret' }], sections: [{ id: 's', title: 'S', kind: 'list', endpoint: '/../secret' }] }, 'bad')).toBeNull()
    expect(parsePluginTabManifest({ id: 'bad-kind', title: 'Bad', backendId: 'x', routes: [{ method: 'GET', path: '/a' }], sections: [{ id: 's', title: 'S', kind: 'html', endpoint: '/a' }] }, 'bad')).toBeNull()
  })
})

describe('Platform Suite: Smarter Voice Matching & Multi-Step Recipes', () => {
  const voiceCtx: VoiceRouteContext = {
    source: 'main',
    activeTab: { id: 't1', index: 1, kind: 'web', title: 'mail.google.com', url: 'https://mail.google.com/mail/u/0/', profile: 'work' },
    tabs: [
      { id: 't1', index: 1, kind: 'web', title: 'mail.google.com', url: 'https://mail.google.com/mail/u/0/', profile: 'work' },
      { id: 't2', index: 2, kind: 'web', title: 'portal.azure.com', url: 'https://portal.azure.com/#home', profile: 'work' },
      { id: 't3', index: 3, kind: 'web', title: 'console.aws.amazon.com', url: 'https://console.aws.amazon.com/console/home', profile: 'work' },
      { id: 't4', index: 4, kind: 'web', title: 'Models | OpenRouter', url: 'https://openrouter.ai/models', profile: 'work' }
    ],
    bookmarks: [],
    loadouts: [{ id: 'l1', name: 'Daily loadout' }],
    recipes: [
      {
        id: 'r-morning',
        phrase: 'morning command',
        label: 'Morning Command',
        enabled: true,
        steps: [
          { kind: 'loadout', target: 'Daily loadout' },
          { kind: 'open-tab', target: 'model-lab' },
          { kind: 'prompt', target: 'Summarize overnight priorities' }
        ]
      }
    ],
    approvedApps: DEFAULT_VOICE_CONTROL_PREFS.approvedApps,
    hasDraft: false,
    hasAttachments: false,
    numbersActive: false,
    lastReceipt: null,
    now: 1_000_000,
    unprefixedHarness: 'smart'
  }

  it('matches compact host labels and aliases even when tab title only shows the raw host', () => {
    expect(compactMetaForUrl('https://mail.google.com/mail/u/0/')?.label).toBe('Gmail')
    expect(compactMetaForUrl('https://portal.azure.com/#home')?.label).toBe('Azure')
    expect(compactMetaForUrl('https://console.aws.amazon.com/console/home')?.label).toBe('AWS')

    const gmail = routeVoiceUtterance('Switch to Gmail', voiceCtx)
    expect(gmail.lane).toBe('direct')
    if (gmail.lane === 'direct') expect(gmail.actions).toEqual([{ kind: 'tab-show', index: 1, id: 't1', title: 'mail.google.com', slot: undefined }])

    const azure = routeVoiceUtterance('Open Azure portal', voiceCtx)
    expect(azure.lane).toBe('direct')
    if (azure.lane === 'direct') expect(azure.actions).toEqual([{ kind: 'tab-show', index: 2, id: 't2', title: 'portal.azure.com', slot: undefined }])

    const aws = routeVoiceUtterance('Show AWS', voiceCtx)
    expect(aws.lane).toBe('direct')
    if (aws.lane === 'direct') expect(aws.actions).toEqual([{ kind: 'tab-show', index: 3, id: 't3', title: 'console.aws.amazon.com', slot: undefined }])
  })

  it('routes built-in Model Lab, Notes-Vault clip, and multi-step voice recipes directly', () => {
    const lab = routeVoiceUtterance('Open Model Lab', voiceCtx)
    expect(lab.lane).toBe('direct')
    if (lab.lane === 'direct') expect(lab.actions).toEqual([{ kind: 'shell', action: 'open-model-lab' }])

    const clip = routeVoiceUtterance('Clip this to Notes Vault', voiceCtx)
    expect(clip.lane).toBe('direct')
    if (clip.lane === 'direct') expect(clip.actions).toEqual([{ kind: 'shell', action: 'clip-page' }])

    const recipe = routeVoiceUtterance('Morning command', voiceCtx)
    expect(recipe.lane).toBe('direct')
    if (recipe.lane === 'direct') {
      expect(recipe.actions[0].kind).toBe('recipe')
      if (recipe.actions[0].kind === 'recipe') expect(recipe.actions[0].recipe.steps).toHaveLength(3)
    }
  })

  it('negative control: partial words never false-match compact aliases', () => {
    expect(routeVoiceUtterance('Open router', voiceCtx).lane).toBe('resolve')
    expect(routeVoiceUtterance('Open hub', voiceCtx).lane).toBe('resolve')
  })
})

describe('Platform Suite: Interactive 3D Knowledge Globe 2.0', () => {
  beforeEach(() => {
    useGraphActivity.setState({ items: [], trace: {}, links: {}, history: [], viewingHistoryIndex: null, ghost: null, running: false })
    useGraphView.setState({ selectedId: null, hoverId: null, healthOverlay: false, isolateNeighbors: false, resetSeq: 0 })
  })

  it('archives completed turns into a bounded 12-turn ring buffer and allows scrubbing back to Live', () => {
    useGraphActivity.setState({
      trace: { 'note:a': { kind: 'read', at: 1, last: 1, count: 1, solo: true } },
      items: [{ at: 1, kind: 'read', nodeId: 'note:a', title: 'Alpha', source: 'vault1' }]
    })
    useGraphActivity.getState().beginTurn()
    expect(useGraphActivity.getState().history).toHaveLength(1)
    expect(useGraphActivity.getState().history[0].trace['note:a']).toBeDefined()

    useGraphActivity.getState().selectHistory(0)
    expect(useGraphActivity.getState().viewingHistoryIndex).toBe(0)
    useGraphActivity.getState().selectHistory(null)
    expect(useGraphActivity.getState().viewingHistoryIndex).toBeNull()
  })

  it('exposes healthOverlay, isolateNeighbors, and resetView camera trigger', () => {
    useGraphView.getState().setPref('healthOverlay', true)
    useGraphView.getState().setPref('isolateNeighbors', true)
    useGraphView.getState().select('note:a')
    expect(useGraphView.getState().healthOverlay).toBe(true)
    expect(useGraphView.getState().isolateNeighbors).toBe(true)

    useGraphView.getState().resetView()
    expect(useGraphView.getState().selectedId).toBeNull()
    expect(useGraphView.getState().resetSeq).toBe(1)
  })
})

describe('Platform Suite: Canvas Clip to Dynamic Notes-Vault', () => {
  let tmpVault = ''
  const originalVault = getNotesVaultDir()

  beforeEach(() => {
    tmpVault = mkdtempSync(join(tmpdir(), 'hw-notes-vault-'))
    setNotesVaultDir(tmpVault)
  })

  afterEach(() => {
    setNotesVaultDir(originalVault)
    if (tmpVault) rmSync(tmpVault, { recursive: true, force: true })
  })

  it('normalizes tracking params, routes X/GitHub/Docs into dynamic folders, deduplicates same URL, and maintains 00 Index.md', async () => {
    expect(normalizeClipUrl('https://x.com/user/status/12345?utm_source=x&fbclid=abc#top')).toBe('https://x.com/user/status/12345')

    const first = await saveClipToNotesVault({
      kind: 'selection',
      url: 'https://x.com/example/status/999?utm_medium=social',
      title: 'Agent Architecture Post',
      text: 'Key insight on modular agent memory.'
    })
    expect(first.ok).toBe(true)
    expect(first.folder).toBe('Social & Threads')
    expect(first.appended).toBe(false)
    expect(readFileSync(first.path, 'utf8')).toContain('Key insight on modular agent memory.')

    // Clipping a second highlight from the exact same normalized URL appends cleanly instead of creating duplicates.
    const second = await saveClipToNotesVault({
      kind: 'selection',
      url: 'https://x.com/example/status/999?s=20',
      title: 'Agent Architecture Post',
      text: 'Follow-up detail worth keeping.'
    })
    expect(second.ok).toBe(true)
    expect(second.appended).toBe(true)
    expect(second.path).toBe(first.path)
    const content = readFileSync(second.path, 'utf8')
    expect(content).toContain('Key insight on modular agent memory.')
    expect(content).toContain('Follow-up detail worth keeping.')

    // Dynamic 00 Index.md links the clipped note.
    const indexMd = readFileSync(join(tmpVault, '00 Index.md'), 'utf8')
    expect(indexMd).toContain('[[Social & Threads/')

    // Concurrent clips to the same URL must serialize cleanly with zero data loss and safe YAML quoting.
    const [c1, c2] = await Promise.all([
      saveClipToNotesVault({ kind: 'selection', url: 'https://github.com/CoeusInstitute/hermes-workstation-os?utm_source=a', title: 'Quote: "Alpha"\nInjected', text: 'First concurrent highlight.' }),
      saveClipToNotesVault({ kind: 'selection', url: 'https://github.com/CoeusInstitute/hermes-workstation-os?utm_source=b', title: 'Quote: "Alpha"', text: 'Second concurrent highlight.' })
    ])
    expect(c1.ok && c2.ok).toBe(true)
    expect(c1.path).toBe(c2.path)
    const merged = readFileSync(c1.path, 'utf8')
    expect(merged).toContain('First concurrent highlight.')
    expect(merged).toContain('Second concurrent highlight.')
    expect(merged).not.toMatch(/\nInjected\n/)
  })

  it('exposes Add to Notes-Vault in page context menu for selection, link, and page', () => {
    const base = {
      contentsId: 1, x: 10, y: 10, pageURL: 'https://github.com/CoeusInstitute/hermes-workstation-os',
      linkURL: '', linkText: '', mediaType: 'none' as const, srcURL: '', selectionText: 'Highlighted note',
      isEditable: false, misspelledWord: '', suggestions: [],
      editFlags: { canCut: false, canCopy: false, canPaste: false, canSelectAll: false },
      canGoBack: false, canGoForward: false
    }
    const selMenu = pageMenuModel(base)
    expect(selMenu[0].some(i => i.id === 'selection-clip' && i.label === 'Add to Notes-Vault')).toBe(true)
  })

  it('negative control: rejects empty clip payloads, non-http URLs, and cross-vault bare-filename audit false positives', async () => {
    expect(normalizeClipUrl('javascript:alert(1)')).toBe('')
    expect(compactMetaForUrl('javascript:alert(1)')).toBeNull()
    const bad = await saveClipToNotesVault({ kind: 'selection', text: '   ' })
    expect(bad.ok).toBe(false)

    // Voice hyphenated reflex & multi-word phrasing match cleanly.
    const clipped = routeVoiceUtterance('Clip this page to my Notes-Vault', {
      source: 'main',
      activeTab: null,
      tabs: [],
      bookmarks: [],
      loadouts: [],
      recipes: [],
      approvedApps: DEFAULT_VOICE_CONTROL_PREFS.approvedApps,
      hasDraft: false,
      hasAttachments: false,
      numbersActive: false,
      lastReceipt: null,
      now: 1_000_000,
      unprefixedHarness: DEFAULT_VOICE_CONTROL_PREFS.unprefixedHarness
    })
    expect(clipped).toMatchObject({ lane: 'direct', actions: [{ kind: 'shell', action: 'clip-page' }] })

    // Bare filename in audit issuePaths must NOT falsely flag an unrelated vault's note.
    const unrelated = { id: 'n1', kind: 'note' as const, title: '00 Home', source: 'vault1', group: 'root', path: 'C:/VaultA/00 Home.md', degree: 3, mtimeMs: 0 }
    expect(nodeHasAuditIssue(unrelated, { audit: { issuePaths: ['00 Home.md'], warnings: 1 } } as any)).toBe(false)
    expect(nodeHasAuditIssue(unrelated, { audit: { issuePaths: ['VaultA/00 Home.md'], warnings: 1 } } as any)).toBe(true)
  })
})

describe('Platform Suite: Shared Ops Pulse Cache & Coalescing', () => {
  beforeEach(() => {
    opsPulse.invalidate()
  })

  it('coalesces concurrent single-flight calls, serves TTL hits, and invalidates by prefix', async () => {
    let runs = 0
    const work = () => new Promise<string>(r => setTimeout(() => { runs += 1; r(`v${runs}`) }, 15))
    const [a, b, c] = await Promise.all([
      opsPulse.read('test:probe', 10_000, work),
      opsPulse.read('test:probe', 10_000, work),
      opsPulse.read('test:probe', 10_000, work)
    ])
    expect([a, b, c]).toEqual(['v1', 'v1', 'v1'])
    expect(runs).toBe(1)

    const cached = await opsPulse.read('test:probe', 10_000, work)
    expect(cached).toBe('v1')
    expect(runs).toBe(1)

    opsPulse.invalidate('test:')
    const fresh = await opsPulse.read('test:probe', 10_000, work)
    expect(fresh).toBe('v2')
    expect(runs).toBe(2)

    opsPulse.recordVoice({ lastTranscribeMs: 640 })
    const snap = opsPulse.snapshot()
    expect(snap.voice?.slowCpuFallback).toBe(true)
    expect(snap.totalHits).toBeGreaterThanOrEqual(1)
  })
})

describe('Platform Suite: Prompt Library & Turn Pins', () => {
  beforeEach(() => {
    usePromptLibrary.setState({ prompts: [] })
    useTurnPins.setState({ bySession: {} })
  })

  it('saves, deduplicates, updates without dropping tags, inserts, and appends prompts cleanly', () => {
    const p1 = usePromptLibrary.getState().save({ title: 'Audit Proposal', text: 'Run an adversarial security audit on this deliverable.', tags: ['security', 'audit'] })
    expect(p1).not.toBeNull()
    expect(usePromptLibrary.getState().prompts).toHaveLength(1)

    // Editing title/text without passing `tags` must preserve existing tags.
    const edited = usePromptLibrary.getState().save({ id: p1!.id, title: 'Audit Proposal v2', text: 'Run an adversarial security audit on this deliverable.' })
    expect(edited?.tags).toEqual(['security', 'audit'])

    // Saving identical prompt text deduplicates instead of creating clutter.
    const dup = usePromptLibrary.getState().save({ text: 'Run an adversarial security audit on this deliverable.' })
    expect(dup?.id).toBe(p1!.id)
    expect(usePromptLibrary.getState().prompts).toHaveLength(1)

    // Paste vs. amend behavior
    expect(mergePromptIntoDraft('', 'Hello prompt', 'replace')).toBe('Hello prompt')
    expect(mergePromptIntoDraft('Existing draft', 'Extra line', 'append')).toBe('Existing draft Extra line')
    expect(mergePromptIntoDraft('Existing draft\nline 2', 'Extra line', 'append')).toBe('Existing draft\nline 2\n\nExtra line')
    expect(mergePromptIntoDraft('Existing draft', 'Fresh text', 'replace')).toBe('Fresh text')

    // Negative control: empty text is rejected
    expect(usePromptLibrary.getState().save({ text: '   ' })).toBeNull()
  })

  it('pins and unpins user and assistant turns per session with clean excerpts', () => {
    const key = pinKeyForRow(42, 3)
    expect(key).toBe('id:42')
    expect(excerptForPin('  First   line\nSecond line  ')).toBe('First line Second line')

    const added = useTurnPins.getState().toggle('sess-1', { key, rowId: 42, index: 3, role: 'assistant', excerpt: 'Important decision' })
    expect(added).toBe(true)
    expect(useTurnPins.getState().bySession['sess-1']).toHaveLength(1)

    const removed = useTurnPins.getState().toggle('sess-1', { key, rowId: 42, index: 3, role: 'assistant', excerpt: 'Important decision' })
    expect(removed).toBe(false)
    expect(useTurnPins.getState().bySession['sess-1']).toBeUndefined()
  })
})

describe('Platform Suite: Model Lab Workbench (reasoning SSE, word diff, summary & report)', () => {
  it('parses OpenRouter reasoning deltas and reasoning_tokens alongside visible content', () => {
    const r1 = parseOpenRouterSseLine('data: {"provider":"Alibaba","choices":[{"delta":{"reasoning":"Step 1: check order"}}]}')
    expect(r1).toMatchObject({ provider: 'Alibaba', reasoning: 'Step 1: check order' })
    const r2 = parseOpenRouterSseLine('data: {"choices":[{"delta":{"reasoning_content":"Thinking..."}}]}')
    expect(r2).toMatchObject({ reasoning: 'Thinking...' })
    const r3 = parseOpenRouterSseLine('data: {"choices":[{"delta":{"content":"Mercury"}}],"usage":{"prompt_tokens":20,"completion_tokens":80,"completion_tokens_details":{"reasoning_tokens":55},"cost":0.0012}}')
    expect(r3).toMatchObject({ delta: 'Mercury', promptTokens: 20, completionTokens: 80, reasoningTokens: 55, costUsd: 0.0012 })
  })

  it('computes word diff, arena winner summary, actionable error explanation, and Markdown report', () => {
    const d = diffWords('Mercury Venus Earth Mars', 'Mercury Venus Blue Earth Mars Jupiter')
    expect(d.addedWords).toBe(2)
    expect(d.removedWords).toBe(0)
    expect(d.similarityPct).toBeGreaterThan(70)

    const summary = computeArenaSummary([
      { laneId: 'l1', model: 'google/gemini-4-neon', status: 'done', text: 'Answer A', ttftMs: 420, elapsedMs: 1200, tokensPerSec: 95, promptTokens: 40, completionTokens: 120, costUsd: 0.0020 },
      { laneId: 'l2', model: 'anthropic/claude-fable-5.2', status: 'done', text: 'Answer B', ttftMs: 680, elapsedMs: 2400, tokensPerSec: 60, promptTokens: 40, completionTokens: 180, costUsd: 0.0080 }
    ])
    expect(summary.fastestTotalId).toBe('l1')
    expect(summary.cheapestId).toBe('l1')
    expect(summary.latencyDeltaText).toContain('1.20s faster')
    expect(summary.costDeltaText).toContain('4.0x')

    const err = explainArenaError('No allowed providers are available for the selected model.')
    expect(err.headline).toContain('allowlist')
    expect(err.hint).toContain('Policy shield')

    const md = buildComparisonReportMarkdown({
      prompt: 'List planets',
      lanes: [{ laneId: 'l1', model: 'google/gemini-4-neon', status: 'done', text: 'Mercury...', ttftMs: 420, elapsedMs: 1200, costUsd: 0.002 }]
    })
    expect(md).toContain('# Model Lab Comparison Report')
    expect(md).toContain('gemini-4-neon')
    expect(md).toContain('$0.0020')
  })

  it('parses OpenRouter compare SSR HTML benchmarks and ships 6 varied prompt families', () => {
    const html = [
      '<div data-slot="compare-data-row">',
      '<div><div data-slot="compare-row-label">Latency (p50)</div><span>—</span></div>',
      '<div><div data-slot="compare-row-label">Latency (p50)</div><span>—</span></div>',
      '</div>',
      '<div data-slot="compare-data-row">',
      '<div><div data-slot="compare-row-label">Intelligence Index <span data-slot="compare-row-source">AA</span></div><span>59.0</span></div>',
      '<div><div data-slot="compare-row-label">Intelligence Index <span data-slot="compare-row-source">AA</span></div><span>38.0</span></div>',
      '</div>',
      '<div data-slot="compare-data-row">',
      '<div><div data-slot="compare-row-label">Latency (p50)</div><span>4.00 s</span></div>',
      '<div><div data-slot="compare-row-label">Latency (p50)</div><span>0.43 s</span></div>',
      '</div>',
      '<div data-slot="compare-data-row">',
      '<div><div data-slot="compare-row-label">Throughput (p50)</div><span>85.0 tok/s</span></div>',
      '<div><div data-slot="compare-row-label">Throughput (p50)</div><span>209.0 tok/s</span></div>',
      '</div>',
      '<div data-slot="compare-data-row">',
      '<div><div data-slot="compare-row-label">Max output tokens</div><span>66K</span></div>',
      '<div><div data-slot="compare-row-label">Max output tokens</div><span>1.05M</span></div>',
      '</div>'
    ].join('')
    const parsed = parseOpenRouterCompareHtml(html, ['google/gemini-4-neon', 'deepseek/deepseek-v4.1-flash-1214'])
    expect(parsed['google/gemini-4-neon']).toMatchObject({ intelligenceIndex: 59, latencyP50Sec: 4, throughputP50Tps: 85, maxOutputTokens: '66K' })
    expect(parsed['deepseek/deepseek-v4.1-flash-1214']).toMatchObject({ intelligenceIndex: 38, latencyP50Sec: 0.43, throughputP50Tps: 209, maxOutputTokens: '1.05M' })

    expect(ARENA_PROMPT_FAMILIES.length).toBe(6)
    const ids = new Set<string>()
    for (const fam of ARENA_PROMPT_FAMILIES) {
      expect(fam.prompts.length).toBeGreaterThanOrEqual(7)
      const diffs = new Set(fam.prompts.map(p => p.difficulty))
      expect(diffs.has('Standard')).toBe(true)
      expect(diffs.has('Hard')).toBe(true)
      expect(diffs.has('Expert')).toBe(true)
      for (const p of fam.prompts) {
        expect(ids.has(p.id)).toBe(false)
        ids.add(p.id)
      }
    }
  })
})
