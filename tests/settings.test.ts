import { describe, expect, it } from 'vitest'
import { EFFORT_LADDER } from '../src/renderer/chat/models'
import { brief, buildFields, rowNotice, shouldLoadSettings, EXTRA_FIELDS, splitChanged, envEntries, fromDraft, toDraft, sectionFields, subgroups, usefulDescription, flatten, getPath, isEnvName, isPlainList, isSecret, isSkillRef, labelOf, parseList, placeOf, searchFields, serialize, setArgv, skillArgv, unsetArgv, writableKey } from '../src/shared/settings'

const schema = {
  model: { type: 'string', description: 'Default model', category: 'general' },
  'agent.max_turns': { type: 'number', description: 'Agent → Max Turns', category: 'agent' },
  'approvals.mode': { type: 'select', description: 'Approval mode', category: 'security', options: ['off', 'on'] },
  'display.show_reasoning': { type: 'boolean', description: 'Show reasoning', category: 'display' },
  toolsets: { type: 'list', description: 'Toolsets', category: 'general' },
  'tts.openai.api_key': { type: 'string', description: 'Key', category: 'tts' }
}
const defaults = { model: '', agent: { max_turns: 90 }, approvals: { mode: 'on' }, display: { show_reasoning: false }, toolsets: ['hermes-cli'] }
const config = {
  model: { default: 'anthropic/claude-fable-5.2', provider: 'openrouter' },
  agent: { max_turns: 90 }, approvals: { mode: 'off' }, display: { show_reasoning: false }, toolsets: ['hermes-cli'],
  tts: { openai: { api_key: 'sk-live-do-not-leak' } },
  mcp_servers: { supabase: { url: 'https://x', env: { SUPABASE_TOKEN: 'sbp_do-not-leak' }, headers: { Authorization: 'Bearer do-not-leak' } } },
  custom: { note: 'hello' }
}

describe('settings: documents become fields', () => {
  const fields = buildFields(schema, defaults, config)
  const by = (key: string) => fields.find(f => f.key === key)!

  it('reads a dotted path and flattens leaves, keeping a list whole', () => {
    expect(getPath(config, 'agent.max_turns')).toBe(90)
    expect(getPath(config, 'agent.nope.deeper')).toBeUndefined()
    expect(flatten({ a: { b: 1, c: [1, 2] }, d: {} })).toEqual({ 'a.b': 1, 'a.c': [1, 2] })
  })

  it('reads the model mapping as its one model id, and lists it once', () => {
    expect(by('model').value).toBe('anthropic/claude-fable-5.2')
    expect(fields.some(f => f.key === 'model.default')).toBe(false)
    expect(by('model.provider').value).toBe('openrouter')
  })

  it('marks what differs from the default', () => {
    expect(by('approvals.mode').changed).toBe(true)
    expect(by('agent.max_turns').changed).toBe(false)
    expect(by('approvals.mode').options).toEqual(['off', 'on'])
  })

  it('lists a value Hermes has no schema for, typed from the value', () => {
    expect(by('custom.note')).toMatchObject({ known: false, type: 'string', category: 'other', value: 'hello' })
  })

  it('never carries a credential to the window, whatever the leaf is called', () => {
    for (const key of ['tts.openai.api_key', 'mcp_servers.supabase.env.SUPABASE_TOKEN', 'mcp_servers.supabase.headers.Authorization']) {
      expect(by(key)).toMatchObject({ secret: true, hasValue: true, value: '', fallback: '' })
    }
    expect(JSON.stringify(fields)).not.toContain('do-not-leak')
    expect(by('mcp_servers.supabase.url').secret).toBe(false)
  })

  it('treats a credential name as one only when the leaf ends with the word', () => {
    for (const key of ['a.api_key', 'a.apikey', 'x.bot_token', 'x.client_secret', 'x.password', 'd.basic_auth.password_hash', 'srv.env.ANY', 'srv.headers.X']) expect(isSecret(key, 'text')).toBe(true)
    // Settings that only mention the word: a token limit, a switch about secrets, the NAME of an environment variable, a store choice.
    for (const key of ['compression.threshold_tokens', 'agent.max_tokens', 'security.redact_secrets', 'secrets.bitwarden.access_token_env', 'desktop.password_store', 'secrets.bitwarden.server_url', 'display.skin', 'tts.openai.voice']) expect(isSecret(key, 'text')).toBe(false)
  })

  it('never calls a switch, a number or a choice a credential, whatever its name', () => {
    expect(isSecret('x.api_key', true)).toBe(false)
    expect(isSecret('x.token', 4096)).toBe(false)
    const typed = buildFields({ 'security.redact_secrets': { type: 'boolean', category: 'security' }, 'proxy.credential': { type: 'select', options: ['a', 'b'], category: 'proxy' }, 'tools.listing_max_tokens': { type: 'number', category: 'tools' } },
      { security: { redact_secrets: true } }, { security: { redact_secrets: false }, proxy: { credential: 'a' }, tools: { listing_max_tokens: 4000 } })
    // Looked up by name: the list also carries the documented settings that have no schema row.
    const named = ['proxy.credential', 'security.redact_secrets', 'tools.listing_max_tokens'].map(key => typed.find(f => f.key === key)!)
    expect(named.map(f => [f.key, f.secret, f.value])).toEqual([['proxy.credential', false, 'a'], ['security.redact_secrets', false, false], ['tools.listing_max_tokens', false, 4000]])
    expect(typed.find(f => f.key === 'security.redact_secrets')!.changed).toBe(true)
    expect(typed.some(f => f.secret)).toBe(false)
  })

  it('withholds a credential pasted into a setting with an innocent name', () => {
    const syntheticOr = ['sk', 'or', 'v1', '0123456789abcdef'].join('-')
    const syntheticGh = 'ghp' + '_Abcdefghij0123456789'
    const syntheticSbp = 'sbp' + '_0123456789abcdef0123'
    for (const value of [syntheticOr, syntheticSbp, syntheticGh, 'eyJhbGciOiJIUzI1NiIsInR5cCI6', 'Bearer abc', 'aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0dF']) expect(isSecret('display.skin', value)).toBe(true)
    expect(isSecret('mcp.args', ['--flag', syntheticOr])).toBe(true)
    for (const value of ['default', 'anthropic/claude-fable-5.2', 'https://openrouter.ai/api/v1', 'C:\\Users\\user\\AppData\\Local\\hermes', '${OPENROUTER_API_KEY}', '']) expect(isSecret('display.skin', value)).toBe(false)
    const pasted = buildFields({}, {}, { display: { note: syntheticOr } })
    expect(pasted.find(f => f.key === 'display.note')).toMatchObject({ key: 'display.note', secret: true, value: '', hasValue: true })
    expect(JSON.stringify(pasted)).not.toContain('sk-' + 'or')
  })
})

describe('settings: what may be written, and how', () => {
  const fields = buildFields(schema, defaults, config)

  it('writes only a key it loaded, never a credential, never an environment name', () => {
    expect(writableKey('agent.max_turns', fields)).toBe(true)
    expect(writableKey('agent.not_loaded', fields)).toBe(false)
    expect(writableKey('tts.openai.api_key', fields)).toBe(false)
    expect(writableKey('OPENROUTER_API_KEY', [{ key: 'OPENROUTER_API_KEY', secret: false, known: true }])).toBe(false)
    for (const bad of ['', 'a..b', '.a', 'a.', '--force', 'a b', 'a;b', 'a\nb']) expect(writableKey(bad, [{ key: bad, secret: false, known: true }])).toBe(false)
  })

  it('never writes a stored value Hermes has no schema for, such as the command an MCP server runs', () => {
    const stored = buildFields(schema, defaults, { ...config, mcp_servers: { rea: { command: 'node', args: ['server.js'] } }, _config_version: 12 })
    for (const key of ['mcp_servers.rea.command', 'mcp_servers.rea.args', '_config_version', 'custom.note']) {
      expect(stored.find(f => f.key === key)!.known).toBe(false)
      expect(writableKey(key, stored)).toBe(false)
    }
    expect(writableKey('agent.max_turns', stored)).toBe(true)
  })

  it('turns a value into the one text argument Hermes takes', () => {
    expect(serialize('boolean', true)).toBe('true')
    expect(serialize('number', '42')).toBe('42')
    expect(serialize('number', -5)).toBe('-5')
    expect(serialize('list', ['a', 'b'])).toBe('["a","b"]')
    expect(serialize('select', 'off')).toBe('off')
    expect(() => serialize('number', 'abc')).toThrow()
    expect(() => serialize('number', '')).toThrow()
    expect(() => serialize('boolean', 'true')).toThrow()
    expect(() => serialize('list', 'a,b')).toThrow()
  })

  it('ends the options before the key, so a dashed value is a value and --force is never a flag', () => {
    expect(setArgv('agent.max_turns', '-5')).toEqual(['config', 'set', '--', 'agent.max_turns', '-5'])
    expect(setArgv('display.skin', '--force')).toEqual(['config', 'set', '--', 'display.skin', '--force'])
    expect(setArgv('a.b', 'x').indexOf('--')).toBeLessThan(setArgv('a.b', 'x').indexOf('a.b'))
    expect(unsetArgv('a.b')).toEqual(['config', 'unset', '--', 'a.b'])
  })

  it('files keys by purpose, explicit keys before prefixes', () => {
    expect(placeOf('display.personality')).toEqual({ group: 'conversation', section: 'behaviour' })
    expect(placeOf('display.skin')).toEqual({ group: 'conversation', section: 'display' })
    expect(placeOf('agent.max_turns')).toEqual({ group: 'conversation', section: 'behaviour' })
    expect(placeOf('agent.reasoning_effort')).toEqual({ group: 'models', section: 'main' })
    expect(placeOf('discord.something')).toBeNull()
  })

  it('names, lists and searches', () => {
    expect(labelOf('delegation.max_concurrent_children')).toBe('Max concurrent children')
    expect(parseList(' a \n\n b\n')).toEqual(['a', 'b'])
    expect(searchFields(fields, 'max turns').map(f => f.key)).toEqual(['agent.max_turns'])
    expect(searchFields(fields, '').length).toBe(fields.length)
  })
})

describe('settings: keys and skills', () => {
  it('lists the names in a .env file and never a value', () => {
    const entries = envEntries('# note\nOPENROUTER_API_KEY=or-test-key-abcdefghijklmnop\nEMPTY=\nexport QUOTED="short"\nMEDIUM=abcdefghijklmnop\n  #HIDDEN=1\nnot a line\nOPENROUTER_API_KEY=or-test-key-zzzzzzzzzzzz9876\n')
    expect(entries).toEqual([
      { name: 'EMPTY', set: false, hint: '' },
      { name: 'MEDIUM', set: true, hint: '' },
      { name: 'OPENROUTER_API_KEY', set: true, hint: '9876' },
      { name: 'QUOTED', set: true, hint: '' }
    ])
    expect(JSON.stringify(entries)).not.toContain('sk-or')
  })

  it('accepts only an environment name for a key', () => {
    for (const ok of ['OPENROUTER_API_KEY', 'HONCHO_API_KEY', 'X1']) expect(isEnvName(ok)).toBe(true)
    for (const bad of ['', 'A', 'lower_case', '1ABC', 'A-B', 'A B', '--force', 'A=B', 'agent.max_turns']) expect(isEnvName(bad)).toBe(false)
  })

  it('builds only fixed hub commands and never a flag from a name', () => {
    expect(skillArgv('check')).toEqual(['skills', 'check'])
    expect(skillArgv('update')).toEqual(['skills', 'update'])
    expect(skillArgv('update', 'honcho')).toEqual(['skills', 'update', '--', 'honcho'])
    expect(skillArgv('uninstall', 'honcho')).toEqual(['skills', 'uninstall', '--yes', '--', 'honcho'])
    expect(() => skillArgv('uninstall')).toThrow()
    for (const ok of ['honcho', 'openai/skills/skill-creator', '@scope/name', 'a.b-c_d']) expect(isSkillRef(ok)).toBe(true)
    for (const bad of ['', '--force', '-y', 'a b', 'a;b', 'a\nb', '.hidden']) expect(isSkillRef(bad)).toBe(false)
    expect(JSON.stringify([skillArgv('update', 'x'), skillArgv('uninstall', 'x'), skillArgv('check')])).not.toContain('--force')
  })

  it('edits a list of text one per line, anything else as JSON', () => {
    expect(isPlainList(['a', 'b'])).toBe(true)
    expect(isPlainList([{ provider: 'nous' }])).toBe(false)
    expect(isPlainList('a')).toBe(false)
  })
})

describe('settings: how a page is laid out', () => {
  const list = [
    { key: 'auxiliary.vision.model', known: true }, { key: 'auxiliary.vision.timeout', known: true }, { key: 'auxiliary.review.model', known: true },
    { key: 'fallback_providers', known: true }, { key: 'fallback.min_switch_reset_seconds', known: true }, { key: 'auxiliary.unknown.thing', known: false }
  ]

  it('gives a section its described fields only', () => {
    expect(sectionFields(list, 'models', 'auxiliary').map(f => f.key)).toEqual(['auxiliary.vision.model', 'auxiliary.vision.timeout', 'auxiliary.review.model'])
    expect(sectionFields(list, 'models', 'fallbacks').map(f => f.key)).toEqual(['fallback_providers', 'fallback.min_switch_reset_seconds'])
  })

  it('puts the keys placed by name first, in the order they were listed, not in key order', () => {
    const main = [{ key: 'agent.service_tier', known: true }, { key: 'agent.reasoning_effort', known: true }, { key: 'model_context_length', known: true }, { key: 'model', known: true }]
    expect(sectionFields(main, 'models', 'main').map(f => f.key)).toEqual(['model', 'model_context_length', 'agent.reasoning_effort', 'agent.service_tier'])
  })

  it('never drops a key placed by name, even one Hermes does not describe', () => {
    const main = [{ key: 'model', known: true }, { key: 'agent.reasoning_effort', known: false }]
    expect(sectionFields(main, 'models', 'main').map(f => [f.key, f.known])).toEqual([['model', true], ['agent.reasoning_effort', false]])
    // A value that merely starts like the section and is not described stays out: only a deliberate placement shows it.
    expect(sectionFields([{ key: 'auxiliary.private.thing', known: false }], 'models', 'auxiliary')).toEqual([])
  })

  it('shows a short list whole, and a long one as what changed plus the rest folded', () => {
    const short = Array.from({ length: 14 }, (_, i) => ({ key: `a.k${i}`, changed: i === 0 }))
    expect(splitChanged(short)).toEqual({ shown: short, folded: [] })
    const long = Array.from({ length: 40 }, (_, i) => ({ key: `a.k${i}`, changed: i % 10 === 0 }))
    const split = splitChanged(long)
    expect(split.shown.map(f => f.key)).toEqual(['a.k0', 'a.k10', 'a.k20', 'a.k30'])
    expect(split.folded).toHaveLength(36)
    expect(split.shown.length + split.folded.length).toBe(long.length)
  })

  it('splits a long section by the next part of the key, in first-seen order', () => {
    expect(subgroups(sectionFields(list, 'models', 'auxiliary')).map(g => [g.name, g.fields.length])).toEqual([['vision', 2], ['review', 1]])
    expect(subgroups([{ key: 'fallback_providers' }, { key: 'fallback.min_switch_reset_seconds' }]).map(g => g.name)).toEqual([''])
  })

  it('drops a description that only restates the key', () => {
    expect(usefulDescription('Agent → Max Turns', 'agent.max_turns')).toBe('')
    expect(usefulDescription('Max turns', 'agent.max_turns')).toBe('')
    expect(usefulDescription('Context window override (0 = auto-detect from model metadata)', 'model_context_length')).toBe('Context window override (0 = auto-detect from model metadata)')
  })
})

describe('settings: what a typed value becomes', () => {
  it('stores a number only when the text is one', () => {
    const field = { type: 'number' as const, value: 90 }
    expect(toDraft(field)).toBe('90')
    expect(fromDraft(field, ' 42 ')).toEqual({ value: 42 })
    expect(fromDraft(field, '-5')).toEqual({ value: -5 })
    expect(fromDraft(field, '0.25')).toEqual({ value: 0.25 })
    for (const bad of ['', '   ', 'abc', '9 0', 'Infinity', 'NaN']) expect(fromDraft(field, bad)).toHaveProperty('problem')
  })

  it('edits a list of text one entry per line, and can empty it', () => {
    const field = { type: 'list' as const, value: ['web', 'memory'] }
    expect(toDraft(field)).toBe('web\nmemory')
    expect(fromDraft(field, ' web \n\n terminal \n')).toEqual({ value: ['web', 'terminal'] })
    expect(fromDraft(field, '')).toEqual({ value: [] })
    expect(toDraft({ type: 'list', value: null })).toBe('')
    expect(fromDraft({ type: 'list', value: null }, 'a')).toEqual({ value: ['a'] })
  })

  it('edits a list of mappings as JSON and refuses anything that is not a list', () => {
    const field = { type: 'list' as const, value: [{ provider: 'nous', model: 'x' }] }
    expect(JSON.parse(toDraft(field))).toEqual(field.value)
    expect(fromDraft(field, '[{"provider":"openrouter","model":"y"}]')).toEqual({ value: [{ provider: 'openrouter', model: 'y' }] })
    expect(fromDraft(field, '[]')).toEqual({ value: [] })
    // One entry per line would turn each line into text and destroy the routes: it must not be accepted.
    expect(fromDraft(field, 'openrouter')).toHaveProperty('problem')
    expect(fromDraft(field, '{"provider":"nous"}')).toEqual({ problem: 'This must be a JSON list' })
    expect(fromDraft(field, '[{"provider":')).toHaveProperty('problem')
  })

  it('keeps text exactly as typed, including an empty one', () => {
    expect(fromDraft({ type: 'string', value: 'a' }, '  spaced  ')).toEqual({ value: '  spaced  ' })
    expect(fromDraft({ type: 'string', value: 'a' }, '')).toEqual({ value: '' })
    expect(toDraft({ type: 'string', value: null })).toBe('')
  })

  it('shows a value briefly', () => {
    expect([brief(true), brief(false), brief(''), brief(null), brief(90), brief(['a'])]).toEqual(['on', 'off', 'empty', 'empty', '90', '["a"]'])
  })
})

describe('settings: documented settings that have no schema row', () => {
  it('makes thinking effort an editable choice, with the levels the composer offers', () => {
    const fields = buildFields({}, {}, { agent: { reasoning_effort: 'high' } })
    const effort = fields.find(f => f.key === 'agent.reasoning_effort')!
    expect(effort).toMatchObject({ known: true, type: 'select', value: 'high', secret: false })
    expect(effort.options).toEqual(EFFORT_LADDER)          // one list, not two that can drift apart
    expect(writableKey('agent.reasoning_effort', fields)).toBe(true)
    expect(sectionFields(fields, 'models', 'main').map(f => f.key)).toEqual(['agent.reasoning_effort'])
  })

  it('lets a real schema row win over the table', () => {
    const fields = buildFields({ 'agent.reasoning_effort': { type: 'string', category: 'agent', description: 'from Hermes' } }, {}, {})
    expect(fields.find(f => f.key === 'agent.reasoning_effort')).toMatchObject({ type: 'string', description: 'from Hermes' })
  })

  it('opens the rule for exactly the keys in the table and nothing else', () => {
    const allowed = Object.keys(EXTRA_FIELDS)
    expect(allowed).toContain('agent.reasoning_effort')
    expect(allowed).toContain('stt.provider')
    expect(allowed).toContain('tts.gemini.base_url')
    // Never admit credential keys into EXTRA_FIELDS; secrets go through /api/env only.
    expect(allowed.some(k => /api_?key|token|secret/i.test(k))).toBe(false)
    const fields = buildFields({}, {}, { agent: { reasoning_effort: 'high', made_up: 1 }, mcp_servers: { rea: { command: 'node' } } })
    expect(fields.filter(f => f.known).map(f => f.key)).toEqual([...allowed].sort())
    expect(writableKey('agent.made_up', fields)).toBe(false)
    expect(writableKey('mcp_servers.rea.command', fields)).toBe(false)
  })
})

describe('settings: when the page reads them', () => {
  const at = (over: Partial<{ gateway: string; loaded: boolean; loading: boolean; partial: boolean }>) => shouldLoadSettings({ gateway: 'ready', loaded: false, loading: false, partial: false, ...over })

  it('waits for the gateway: a tab restored at start is shown before the connection exists', () => {
    for (const gateway of ['connecting', 'reconnecting', 'down', 'incompatible']) expect(at({ gateway })).toBe(false)
    expect(at({})).toBe(true)
  })

  it('reads once, and not again while a read is running or when it already holds everything', () => {
    expect(at({ loading: true })).toBe(false)
    expect(at({ loaded: true })).toBe(false)
  })

  it('reads again when the connection is back and what it holds is partial', () => {
    expect(at({ loaded: true, partial: true })).toBe(true)
    expect(at({ loaded: true, partial: true, gateway: 'reconnecting' })).toBe(false)
  })
})

describe('settings: what a row says under its control', () => {
  const at = (over: Partial<Parameters<typeof rowNotice>[0]>) => rowNotice({ saving: false, dirty: false, problem: null, ...over })

  it('says it is saving for the whole write, even though the field still differs from what is stored', () => {
    expect(at({ saving: true, dirty: true, write: { state: 'saving' } })).toEqual({ kind: 'saving' })
    expect(at({ saving: true, write: { state: 'saving' } })).toEqual({ kind: 'saving' })
  })

  it('shows a refused write even while the typed value is still in the field', () => {
    expect(at({ dirty: true, write: { state: 'error', text: 'Hermes said no' } })).toEqual({ kind: 'error', text: 'Hermes said no' })
    expect(at({ write: { state: 'error', text: 'Hermes said no' } })).toEqual({ kind: 'error', text: 'Hermes said no' })
  })

  it('puts a value that cannot be stored ahead of an older failure', () => {
    expect(at({ dirty: true, problem: 'Enter a number', write: { state: 'error', text: 'old' } })).toEqual({ kind: 'problem', text: 'Enter a number' })
  })

  it('otherwise says unsaved, saved, or nothing', () => {
    expect(at({ dirty: true })).toEqual({ kind: 'unsaved' })
    expect(at({ write: { state: 'saved' } })).toEqual({ kind: 'saved' })
    expect(at({})).toBeNull()
  })
})

describe('settings: model routing pickers and read-only route tables', () => {
  it('classifies model, provider, effort and fallback-route fields accurately', async () => {
    const mod = await import('../src/shared/settings')
    for (const k of ['model', 'delegation.model', 'cron.model', 'auxiliary.vision.model', 'auxiliary.openrouter_model', 'moa.presets.default.aggregator.model']) {
      expect(mod.isModelField(k), k).toBe(true)
    }
    expect(mod.isModelField('agent.max_turns')).toBe(false)
    expect(mod.isModelField('stt.openai.model')).toBe(false)
    for (const k of ['auxiliary.vision.provider', 'delegation.provider', 'cron.model_provider']) expect(mod.isProviderField(k), k).toBe(true)
    for (const k of ['agent.reasoning_effort', 'delegation.reasoning_effort', 'auxiliary.compression.reasoning_effort']) expect(mod.isEffortField(k), k).toBe(true)
    expect(mod.isRouteListField('fallback_providers')).toBe(true)
    expect(mod.isRouteListField('delegation.fallback_providers')).toBe(true)
    expect(mod.placeOf('cron.model')).toEqual({ group: 'models', section: 'cron' })
  })

  it('resolves the paired platform for a model field, falling back to main or openrouter for auto', async () => {
    const { routeProviderFor } = await import('../src/shared/settings')
    const list = [
      { key: 'model.provider', value: 'openrouter' },
      { key: 'auxiliary.vision.provider', value: 'auto' },
      { key: 'auxiliary.review.provider', value: 'nous' },
      { key: 'cron.model_provider', value: '' }
    ]
    expect(routeProviderFor('model', list)).toBe('openrouter')
    expect(routeProviderFor('auxiliary.vision.model', list)).toBe('openrouter')
    expect(routeProviderFor('auxiliary.review.model', list)).toBe('nous')
    expect(routeProviderFor('cron.model', list)).toBe('openrouter')
    expect(routeProviderFor('auxiliary.openrouter_model', [{ key: 'model.provider', value: 'nous' }])).toBe('openrouter')
  })

  it('parses fallback route lists and extracts read-only model_map and native-provider pins', async () => {
    const { parseRouteList, modelMapRoutes, pinnedProviderRoutes } = await import('../src/shared/settings')
    expect(parseRouteList([{ provider: 'openrouter', model: 'anthropic/claude-opus-5.5' }])).toEqual([{ provider: 'openrouter', model: 'anthropic/claude-opus-5.5' }])
    expect(parseRouteList(null)).toEqual([])
    expect(parseRouteList('not-a-list')).toBeNull()
    const routes = modelMapRoutes([
      { key: 'delegation.backends.model_map.default', value: 'GeneralWorker' },
      { key: 'delegation.backends.model_map.options', value: [
        { name: 'GeneralWorker', description: 'Routine work', provider: 'openrouter', model: 'deepseek/v4', reasoning_effort: 'high' },
        { name: 'Engineering', description: 'Code work', provider: 'openrouter', model: 'anthropic/claude-sonnet-5.5' }
      ] }
    ])
    expect(routes).toEqual([
      { name: 'GeneralWorker', description: 'Routine work', provider: 'openrouter', model: 'deepseek/v4', reasoning_effort: 'high', isDefault: true },
      { name: 'Engineering', description: 'Code work', provider: 'openrouter', model: 'anthropic/claude-sonnet-5.5', isDefault: false }
    ])
    expect(pinnedProviderRoutes([
      { key: 'provider_routing.models.anthropic/claude-fable-5.2.only', value: ['anthropic'] },
      { key: 'provider_routing.models.google/gemini-4-neon.only', value: ['google-vertex'] }
    ])).toEqual([
      { model: 'anthropic/claude-fable-5.2', only: ['anthropic'] },
      { model: 'google/gemini-4-neon', only: ['google-vertex'] }
    ])
  })
})
