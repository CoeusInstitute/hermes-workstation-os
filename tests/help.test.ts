import { describe, expect, it } from 'vitest'
import { explain, HELP, keyCatalog, keyNames, nativeKey, searchKeys, taskOf, unitOf } from '../src/shared/help'
import { buildFields, keyValueProblem } from '../src/shared/settings'

describe('help: every setting says what it is', () => {
  it('looks native Desktop\'s words up by its camelCase path', () => {
    expect(nativeKey('display.show_reasoning')).toBe('display.showReasoning')
    expect(nativeKey('model_context_length')).toBe('modelContextLength')
    expect(nativeKey('voice.gpt_live.voice')).toBe('voice.gptLive.voice')
  })

  it('prefers native Desktop, then Hermes\'s source comment, then the schema, and says which it used', () => {
    expect(explain('model_context_length')).toMatchObject({ label: HELP.labels.modelContextLength, source: 'desktop' })
    const commented = Object.keys(HELP.comments).find(k => !HELP.descriptions[nativeKey(k)])!
    expect(explain(commented).source).toBe('source')
    expect(explain('made_up.thing', 'Does a documented thing.')).toEqual({ label: 'Thing', text: 'Does a documented thing.', source: 'schema' })
    // A schema line that only restates the path is no explanation.
    expect(explain('made_up.thing', 'Made up → Thing').source).toBe('none')
  })

  it('explains every part of a background task, which Hermes documents once for all of them', () => {
    for (const leaf of ['provider', 'model', 'base_url', 'api_key', 'timeout', 'reasoning_effort']) {
      const help = explain(`auxiliary.some_new_task.${leaf}`)
      expect(help.text.length, leaf).toBeGreaterThan(20)
      expect(help.source).toBe('source')
    }
    expect(explain('auxiliary.vision.api_key').text).toMatch(/API keys page/)
    expect(taskOf('vision').label).toBe('Vision')
    expect(taskOf('goal_judge').hint).not.toBe('')
    expect(taskOf('brand_new')).toEqual({ label: 'Brand new', hint: '' })
  })

  it('provides purpose groups and descriptions for every built-in auxiliary route', async () => {
    const { AUX_ROUTE_GROUPS, auxTaskDetail } = await import('../src/shared/help')
    for (const grp of AUX_ROUTE_GROUPS) {
      for (const task of grp.tasks) {
        const info = auxTaskDetail(task)
        expect(info.group, task).toBe(grp.id)
        expect(info.description.length, task).toBeGreaterThan(25)
      }
    }
    expect(auxTaskDetail('plugin_custom_task').group).toBe('other')
  })

  it('says only what a name makes plain when Hermes is silent, and marks it so', () => {
    expect(explain('zz.cache.enabled')).toEqual({ label: 'Enabled', text: 'Turns cache on or off.', source: 'name' })
    expect(explain('zz.retention_days').text).toBe('Retention for zz, in days.')
    expect(explain('zz.wibble')).toEqual({ label: 'Wibble', text: '', source: 'none' })
  })

  it('reads the unit from the key', () => {
    expect(unitOf('terminal.timeout')).toBe('s')
    expect(unitOf('human_delay.min_ms')).toBe('ms')
    expect(unitOf('memory.memory_char_limit')).toBe('chars')
    expect(unitOf('checkpoints.retention_days')).toBe('days')
    expect(unitOf('delegation.max_iterations')).toBe('')
  })

  it('drops issue numbers from Hermes\'s comments', () => {
    for (const key of Object.keys(HELP.comments).slice(0, 400)) expect(explain(key).text, key).not.toMatch(/#\d{3,}/)
  })
})

describe('help: the API keys page', () => {
  const catalog = keyCatalog()
  const providers = catalog.find(s => s.id === 'providers')!.groups

  it('leads with the platforms used here, OpenAI included', () => {
    expect(providers.slice(0, 5).map(g => g.title)).toEqual(['OpenRouter', 'OpenAI', 'Anthropic', 'Gemini', 'xAI'])
    expect(providers.find(g => g.title === 'OpenAI')!.keys.map(k => k.name)).toContain('OPENAI_API_KEY')
    expect(providers.find(g => g.title === 'Gemini')!.keys.map(k => k.name)).toEqual(expect.arrayContaining(['GEMINI_API_KEY', 'GOOGLE_API_KEY']))
  })

  it('files tool keys by what they are for, and an API key is never folded away as advanced', () => {
    const tools = catalog.find(s => s.id === 'tools')!.groups
    expect(tools.find(g => g.id === 'web')!.keys.map(k => k.name)).toEqual(expect.arrayContaining(['FIRECRAWL_API_KEY', 'TAVILY_API_KEY', 'EXA_API_KEY']))
    for (const g of catalog.flatMap(s => s.groups)) for (const k of g.keys) if (/_API_KEY$/.test(k.name)) expect(k.advanced, k.name).toBe(false)
    // Within a card the key comes before its address.
    const xai = providers.find(g => g.title === 'xAI')!.keys.map(k => k.name)
    expect(xai.indexOf('XAI_API_KEY')).toBeLessThan(xai.indexOf('XAI_BASE_URL'))
  })

  it('lists each name once, never a messaging platform, and only names Hermes knows can be written', () => {
    const names = catalog.flatMap(s => s.groups.flatMap(g => g.keys.map(k => k.name)))
    expect(new Set(names).size).toBe(names.length)
    expect(names.some(n => /^(TELEGRAM|DISCORD|SLACK)_/.test(n))).toBe(false)
    const writable = keyNames(catalog)
    expect(writable.has('OPENROUTER_API_KEY')).toBe(true)
    expect(writable.has('PATH')).toBe(false)
    expect(writable.has('HERMES_PEER_VMUBUNTU_KEY')).toBe(false)
  })

  it('never shows two keys of one card under the same label', () => {
    for (const g of catalog.flatMap(s => s.groups)) {
      const labels = g.keys.map(k => k.label.toLowerCase())
      expect(new Set(labels).size, g.title).toBe(labels.length)
    }
    expect(providers.find(g => g.title === 'Anthropic')!.keys.map(k => k.label)).toEqual(['Anthropic API key', 'Anthropic token', 'Claude code oauth token'])
  })

  it('finds keys by plain words', () => {
    expect(searchKeys('firecrawl').map(r => r.key.name)).toContain('FIRECRAWL_API_KEY')
    expect(searchKeys('claude').map(r => r.group.title)).toContain('Anthropic')
    expect(searchKeys('   ')).toEqual([])
  })

  it('refuses a pasted value that is not one line of text', () => {
    expect(keyValueProblem('sk-abc')).toBeNull()
    expect(keyValueProblem('  ')).toMatch(/empty/)
    expect(keyValueProblem('a\nb')).toMatch(/one line/)
    expect(keyValueProblem(42)).toMatch(/text/)
    expect(keyValueProblem('x'.repeat(5000))).toMatch(/too long/)
  })
})

describe('settings: a stored shape beats a schema that calls it text', () => {
  it('shows a list of routes as a list, and a switch as a switch, instead of "[object Object]"', () => {
    const schema = { 'delegation.fallback_providers': { type: 'string' }, 'updates.pre_update_backup': { type: 'string' }, 'display.skin': { type: 'string' } }
    const fields = buildFields(schema, {}, { delegation: { fallback_providers: [{ provider: 'openrouter', model: 'x' }] }, updates: { pre_update_backup: true }, display: { skin: 'dark' } })
    const at = (key: string) => fields.find(f => f.key === key)!
    expect(at('delegation.fallback_providers').type).toBe('list')
    expect(at('updates.pre_update_backup').type).toBe('boolean')
    expect(at('display.skin').type).toBe('string')
  })
})
