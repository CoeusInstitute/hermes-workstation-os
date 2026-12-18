import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  catalogArt, catalogImageUrl, describeInstall, describeRemove, describeToggle, describeUpdate, describeUpdateAll, hasWords, reviewOf, trimCatalog
} from '../src/shared/pluginOutcome'

const read = (path: string) => readFileSync(path, 'utf8')

describe('plugin catalog', () => {
  const raw = {
    entries: [
      { name: 'zeta', tier: 'community', description: 'A community thing', installed: false, readme: true, capability_summary: 'x'.repeat(5000) },
      { name: 'hermes-memory-wiki', tier: 'official', category: 'desktop', description: 'Memory Wiki dashboard tab', installed: false, update_available: false },
      { name: 'apify', tier: 'verified', description: 'Web scraping', installed: true, update_available: true, capabilities: { provides_tools: ['a', 'b'], provides_hooks: ['h'], requires_env: ['APIFY_TOKEN'] } },
      { name: 'alpha', tier: 'community', description: 'First by name' },
      { tier: 'community' }, null
    ]
  }

  it('keeps only the fields the list shows and puts reviewed plugins first', () => {
    const { entries } = trimCatalog(raw)
    expect(entries.map(e => e.name)).toEqual(['hermes-memory-wiki', 'apify', 'alpha', 'zeta'])
    expect(Object.keys(entries[0]).sort()).toEqual(['category', 'description', 'docs', 'env', 'featured', 'hooks', 'image', 'installed', 'maintainer', 'name', 'repo', 'stars', 'tier', 'title', 'tools', 'update_available', 'version'])
    expect(entries[1]).toMatchObject({ installed: true, update_available: true, tools: 2, hooks: 1, env: ['APIFY_TOKEN'] })
    expect(entries[0]).toMatchObject({ tools: 0, hooks: 0, env: [] })
    expect(JSON.stringify(entries).length).toBeLessThan(1600)
    expect(trimCatalog(null).entries).toEqual([])
  })

  it('finds an entry the first fifty by name never showed', () => {
    const { entries } = trimCatalog(raw)
    const find = (query: string) => entries.filter(e => hasWords(`${e.name} ${e.description} ${e.tier}`, query)).map(e => e.name)
    expect(find('memory wiki')).toEqual(['hermes-memory-wiki'])
    expect(find('OFFICIAL')).toEqual(['hermes-memory-wiki'])
    expect(find('  ')).toHaveLength(4)
  })

  it('takes stars from the published snapshot, marks the curated picks, and orders a tier by stars', () => {
    const feed = [{ name: 'zeta', stars: 40 }, { name: 'alpha', stars: 7 }, { name: 'apify', stars: 'many' }, null]
    const { entries } = trimCatalog(raw, feed)
    expect(entries.map(e => e.name)).toEqual(['hermes-memory-wiki', 'apify', 'zeta', 'alpha'])
    expect(entries.map(e => e.stars)).toEqual([null, null, 40, 7])
    // hermes-memory-wiki is the second of Hermes's own curated picks (vendor catalog-curation.json).
    expect(entries.map(e => e.featured)).toEqual([2, 0, 0, 0])
    expect(trimCatalog(raw, 'not a feed').entries).toHaveLength(4)
  })

  it('takes artwork only from https on a GitHub host, and keeps the address out of what the window gets', () => {
    const sha = 'https://raw.githubusercontent.com/o/r/abc/banner.png'
    expect(catalogImageUrl(sha)).toBe(sha)
    expect(catalogImageUrl('https://user-images.githubusercontent.com/1/x.png')).toBe('https://user-images.githubusercontent.com/1/x.png')
    for (const bad of ['http://raw.githubusercontent.com/o/r/x.png', 'https://evil.example/x.png', 'https://githubusercontent.com.evil.example/x.png',
      'file:///C:/Users/x/secret.png', 'javascript:alert(1)', '', null, 42]) expect(catalogImageUrl(bad)).toBeNull()
    const pictured = { entries: [{ name: 'a', image: sha }, { name: 'b', image: 'https://evil.example/x.png' }, { name: 'c' }] }
    expect([...catalogArt(pictured)]).toEqual([['a', sha]])
    const { entries } = trimCatalog(pictured)
    expect(entries.map(e => e.image)).toEqual([true, false, false])
    expect(JSON.stringify(entries)).not.toContain('githubusercontent')
    expect(entries.filter(e => hasWords(e.name, 'nothing-like-this'))).toEqual([])
  })
})

describe('what Hermes answered to a plugin change', () => {
  it('a disable says the running gateway keeps the plugin until it restarts', () => {
    const out = describeToggle('agentchat', false, { ok: true, name: 'agentchat', unchanged: false, restart_required: true })
    expect(out.text).toMatch(/Disabled agentchat/)
    expect(out.text).toMatch(/until the gateway restarts/)
    expect(describeToggle('agentchat', false, { ok: true, unchanged: true }).text).toBe('agentchat was already disabled.')
  })

  it('an enable names what is live now and what waits for the next session', () => {
    const out = describeToggle('ponytail', true, {
      ok: true, unchanged: false, gateway_reloaded: true, restart_required: false,
      activation: { name: 'ponytail', key: 'ponytail', activated_now: { gateway_commands: ['ponytail'], hooks: ['pre_llm_call'] }, deferred: { prompt: ['ponytail'], tools: [] } }
    })
    expect(out).toEqual({ text: 'Enabled ponytail. Live now: slash commands, hooks. From the next session: system prompt section.' })
  })

  it('an enable no gateway picked up, or one missing its packages, asks for the restart', () => {
    expect(describeToggle('x', true, { ok: true, restart_required: true, gateway_reloaded: false, activation: null }))
      .toEqual({ text: 'Enabled x. No running gateway picked it up: restart the gateway to load it.', bad: true })
    const out = describeToggle('x', true, { ok: true, restart_required: true, activation: { missing_dependencies: ['httpx'], missing_in: ['gateway', 'backend'] } })
    expect(out.bad).toBe(true)
    expect(out.text).toMatch(/Python packages \(httpx\) load only after the gateway and Hermes Desktop restarts/)
    expect(describeToggle('web/brave_free', true, { ok: true, gateway_reloaded: true, activation: null })).toEqual({ text: 'Enabled web/brave_free.' })
  })

  it('an install reports keys still to set and a plugin left disabled', () => {
    const out = describeInstall('hermes-memory-wiki', { ok: true, plugin_name: 'memory-wiki', enabled: true, gateway_reloaded: true, missing_env: ['X_KEY'], warnings: [], activation: { deferred: { tools: ['a'] } } })
    expect(out.text).toBe('Installed memory-wiki. From the next session: tools. Set X_KEY in Settings, Tools & Keys.')
    expect(out.bad).toBe(true)
    expect(describeInstall('y', { ok: true, plugin_name: 'y', enabled: false }).text).toBe('Installed y, not enabled.')
  })

  it('an update tells already-current from moved, and a removal mentions a cleared memory provider', () => {
    expect(describeUpdate('rea', { ok: true, unchanged: true }).text).toBe('rea is already up to date.')
    expect(describeUpdate('rea', { ok: true, name: 'rea', sha: '80025332933bf0', unchanged: false, gateway_reloaded: true }).text).toBe('Updated rea to 80025332.')
    expect(describeRemove('honcho', { ok: true, cleared_memory_provider: true }).text).toMatch(/memory is back on the built-in store.*until the gateway restarts/)
  })

  it('update all reads results, skipped and current, never the fields Hermes does not send', () => {
    const out = describeUpdateAll({
      results: [
        { name: 'rea', status: 'updated', detail: '' }, { name: 'ponytail', status: 'current', detail: '' },
        { name: 'mcp-serve', status: 'needs_review', detail: 'adds tools' }, { name: 'bad', status: 'failed', detail: 'git timeout' }
      ],
      skipped: [{ name: 'honcho', reason: 'held with --ref' }], current: 6
    })
    expect(out.bad).toBe(true)
    expect(out.text).toBe('Updated rea. Needs your review, use its own Update button: mcp-serve. Failed: bad (git timeout). Skipped: honcho (held with --ref).')
    expect(describeUpdateAll({ results: [], skipped: [], current: 9 })).toEqual({ text: 'Every plugin Hermes can update is already up to date.' })
    // The live answer of 2026-11-25: nothing to move, two plugins with no update source.
    expect(describeUpdateAll({ results: [], skipped: [{ name: 'local-notes', reason: 'no provenance; not auto-updatable' }], current: 11 }).text)
      .toBe('Every plugin Hermes can update is already up to date. Skipped: local-notes (no provenance; not auto-updatable).')
    expect(describeUpdateAll({ results: [{ name: 'a', status: 'current' }], skipped: [] }).bad).toBeUndefined()
  })

  it('a refused update carries what to show and the flag that answers it', () => {
    expect(reviewOf({ ok: true })).toBeNull()
    expect(reviewOf({ ok: false, consent_required: true, error: 'mcp-serve adds capabilities', delta_lines: ['tools: + send_message'] }))
      .toEqual({ reason: 'mcp-serve adds capabilities', lines: ['tools: + send_message'], retry: 'accept_capabilities' })
    const caution = reviewOf({ ok: false, scan_blocked: true, scan_verdict: 'caution', error: 'blocked', scan_findings: [{ severity: 'medium', description: 'spawns a shell', file: 'a.py', line: 3 }] })
    expect(caution).toEqual({ reason: 'blocked', lines: ['medium: spawns a shell (a.py:3)'], retry: 'force' })
    // A dangerous verdict is never overridden: no retry flag, so the window draws no button for it.
    expect(reviewOf({ ok: false, scan_blocked: true, scan_verdict: 'dangerous', scan_findings: [] })?.retry).toBeNull()
    expect(reviewOf({ ok: false, scan_blocked: true })?.retry).toBeNull()
  })
})

describe('the window sends what the plugin routes take', () => {
  it('a slug reads as words and a count stays short', async () => {
    const { capLabel, compact } = await import('../src/renderer/plugins/CapCards')
    expect(capLabel('autonomous-ai-agents')).toBe('Autonomous AI Agents')
    expect(capLabel('image_gen/fal')).toBe('Image Gen Fal')
    expect(capLabel('mlops')).toBe('MLOps')
    expect(capLabel('browse.sh')).toBe('browse.sh')
    expect([817, 1000, 1234, 12_900].map(compact)).toEqual(['817', '1k', '1.2k', '13k'])
  })
  const api = read('src/main/hermesApi.ts')
  const cap = read('src/renderer/plugins/CapabilitiesTab.tsx')

  it('an update carries accept_capabilities or force only when asked, and outlasts a slow clone', () => {
    expect(api).toMatch(/o\.accept_capabilities === true \? \{ accept_capabilities: true \}/)
    expect(api).toMatch(/o\.force === true \? \{ force: true \}/)
    expect(api).toMatch(/agent-plugins\/\$\{safePluginKeyPath\(name\)\}\/update/)
    expect(api).toMatch(/agent-plugins\/update-all', \{ method: 'POST', body: \{\}, timeoutMs: 900_000 \}/)
    expect(api).toMatch(/hermesFetchJson\('\/api\/dashboard\/plugins\/catalog', \{ timeoutMs: 60_000 \}\)/)
    expect(api).toMatch(/return trimCatalog\(raw, feed\)/)
    expect(cap).toMatch(/pluginsUpdate\(id, opts\)/)
    expect(cap).toMatch(/pluginsRemove\(id\)/)
    expect(cap).toMatch(/reviewOf\(res\)/)
    expect(cap).toMatch(/review\.retry === 'force' \? \{ force: true \} : \{ accept_capabilities: true \}/)
  })

  it('the catalog is searched, not cut at fifty, and a removal needs two separate clicks', () => {
    expect(cap).not.toMatch(/pluginCatalog\.slice\(/)
    expect(cap).toMatch(/pluginItems\.filter\(i => \{[\s\S]{0,400}hasWords\(/)
    expect(cap).toMatch(/if \(!twoClick\.confirm\(`skill:\$\{name\}`\)\) return\n    const k = `uninstall:/)
    expect(cap).toMatch(/if \(!twoClick\.confirm\(`plugin:\$\{id\}`\)\) return/)
    expect(cap).toMatch(/describeToggle\(p\.name \|\| key, next, res\)/)
    expect(cap).toMatch(/p\.update_available === true \|\| Boolean\(hub\?\.can_update_git\)/)
  })

  it('catalog art reaches the window only through main, by entry name', () => {
    const main = read('src/main/index.ts')
    expect(main).toMatch(/kind === 'plugin' \? catalogArtUrls\.get\(id\) : undefined/)
    expect(main).toContain("kind === 'art' && /^[\\w-]+\\.jpg$/.test(id)")
    expect(main).toMatch(/startsWith\('image\/'\)/)
    // The window's CSP still admits no remote image: a remote image address is a way out for injected instructions.
    expect(read('src/renderer/index.html')).toMatch(/img-src 'self' data: file: hw-file:;/)
    expect(read('src/renderer/plugins/CapCards.tsx')).not.toMatch(/https?:\/\//)
  })

  it('the plugin tabs call the routes their plugins really have', () => {
    const sec = read('src/renderer/plugins/SecurityTab.tsx')
    expect(sec).toMatch(/\/delete`, \{ method: 'POST', body: \{ confirm: id \} \}/)
    expect(sec).not.toMatch(/method: 'DELETE'/)
    expect(sec).not.toMatch(/finding_count|filePath|scan_count/)
    expect(api).not.toMatch(/method: 'DELETE', pattern/)
    expect(api).toMatch(/\(session\|cancel\|resume\|delete\)/)
    // hermes-memory-ui refuses a session-search limit over 10 (422).
    expect(read('src/renderer/plugins/MemoryTab.tsx')).toMatch(/query: q, limit: '10'/)
    expect(read('src/renderer/viewport/Viewport.tsx')).toMatch(/tab\.pluginId === 'security' \? <SecurityTab \/> : null/)
  })

  it('a canvas plugin tab whose Hermes plugin is gone says so', () => {
    expect(read('src/renderer/viewport/Viewport.tsx')).toMatch(/<PluginGate def=\{def\}>/)
    expect(api).toMatch(/!\/\^404\\b\/\.test/)
    for (const name of ['hermes-memory-ui', 'hermes-memory-wiki', 'hermes-security', 'obsidian-memory']) {
      expect(read('src/renderer/plugins/registry.ts')).toContain(`catalogName: '${name}'`)
    }
  })
})
