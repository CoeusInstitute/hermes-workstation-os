import { describe, expect, it, vi } from 'vitest'
import type { GNode } from '../src/shared/graph-types'
import type { ModelCatalog } from '../src/shared/types'
import { shapeModel } from '../src/main/openrouter'
import { answerUnsupported } from '../src/main/serverRequests'
import { currentProvider } from '../src/main/stats'
import { clampEffort, effortsFor, type GwProvider, groupRows, modelRows, platforms, priceLabel } from '../src/renderer/chat/models'
import { EMPTY_TURN, reduceTurn } from '../src/renderer/chat/reduceTurn'
import { useGraphActivity } from '../src/renderer/graph/activity'

const raw = {
  id: 'deepseek/deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash', context_length: 1048576, supported_parameters: ['reasoning', 'tools'],
  pricing: { prompt: '0.00000015', completion: '0.0000006', overrides: [{ utc_days: ['monday'], utc_start: 100, utc_end: 400, prompt: '0.0000003', completion: '0.0000012' }, { min_prompt_tokens: 272000, prompt: '0.000001', completion: '0.000002' }] },
  reasoning: { mandatory: false, supported_efforts: ['max', 'high', 'low', 'none'], default_effort: 'high' }
}

describe('shapeModel', () => {
  it('reduces an OpenRouter entry to prices per million and thinking levels', () => {
    expect(shapeModel(raw)).toEqual({ id: raw.id, name: 'DeepSeek V4.1 Flash', context: 1048576, in: 0.15, out: 0.6, inPeak: 0.3, outPeak: 1.2, efforts: ['max', 'high', 'low', 'none'], defaultEffort: 'high' })
  })
  it('marks a model without the reasoning parameter as having no levels, and leaves an unpublished one unknown', () => {
    expect(shapeModel({ id: 'a/b', supported_parameters: ['tools'], pricing: {} })?.efforts).toEqual([])
    expect(shapeModel({ id: 'a/c', supported_parameters: ['reasoning'], pricing: {} })?.efforts).toBeUndefined()
    expect(shapeModel({ name: 'no id' })).toBeNull()
    // Published indexes: numbers only, and no field at all for a model without any.
    expect(shapeModel({ id: 'a/d', benchmarks: { artificial_analysis: { intelligence_index: 59, legal_index: null, engineering_index: 0, coding_index: 12 } } })?.indexes).toEqual({ intelligence: 59, engineering: 0 })
    expect(shapeModel({ id: 'a/e', benchmarks: { artificial_analysis: null } })).not.toHaveProperty('indexes')
  })
})

const nous: GwProvider = { slug: 'nous', name: 'Nous Portal', authenticated: true, models: ['anthropic/claude-fable-5.2', 'z-ai/glm-5.3-flash:US', 'stealth/space-bunny-alpha'],
  pricing: { 'anthropic/claude-fable-5.2': { input: '$8.00', output: '$40.00' } },
  capabilities: { 'stealth/space-bunny-alpha': { reasoning: true, can_disable_reasoning: false }, 'anthropic/claude-fable-5.2': { reasoning: true } } }
const openrouter: GwProvider = { slug: 'openrouter', name: 'OpenRouter', authenticated: true, models: ['anthropic/claude-fable-5.2'] }
const catalog: ModelCatalog = {
  policy: ['deepseek/deepseek-v4.1-flash-1017'],
  models: [shapeModel(raw)!, { id: 'anthropic/claude-fable-5.2', in: 8, out: 40, efforts: ['max', 'xhigh', 'high', 'medium', 'low'] }, { id: 'z-ai/glm-5.3-flash', in: 0.0399, out: 0.0784, efforts: ['max', 'high', 'low'] }, { id: 'openrouter/pareto-code', in: 0, out: 0, efforts: [] }]
}

describe('platform model lists', () => {
  it('offers only signed-in platforms that have models', () => {
    expect(platforms([nous, openrouter, { slug: 'moa', name: 'Mixture', models: [], authenticated: true }, { ...nous, slug: 'x', authenticated: false }]).map(p => p.slug)).toEqual(['nous', 'openrouter'])
  })
  it('lists every OpenRouter model from its catalogue, with live prices and the policy mark', () => {
    const rows = modelRows(openrouter, catalog)
    // Hermes features claude-fable-5.2 for OpenRouter, so it leads; the rest keep the catalogue order.
    expect(rows.map(r => r.id)).toEqual(['anthropic/claude-fable-5.2', 'deepseek/deepseek-v4.1-flash-1017', 'z-ai/glm-5.3-flash', 'openrouter/pareto-code'])
    expect(rows[1]).toMatchObject({ vendor: 'deepseek', price: '$0.15–$0.3 / $0.6–$1.2', policy: true })
    const almost = modelRows(openrouter, { ...catalog, models: [{ ...catalog.models[1], context: 999_900 }] })[0]
    expect(almost.hint).toContain('1M context') // it read "1000k"
    expect(rows[0]).toMatchObject({ price: '$8 / $40', policy: false })
    expect(rows[3].price).toBe('free')
  })
  it('lists another platform from what Hermes reports, never with OpenRouter prices', () => {
    const rows = modelRows(nous, catalog)
    expect(rows.map(r => r.id)).toEqual(nous.models)
    expect(rows[0].price).toBe('$8.00 / $40.00')
    expect(rows[1].price).toBe('')
    expect(rows.some(r => r.policy)).toBe(false)
  })
  it('falls back to the models Hermes knows when the catalogue is unavailable', () => {
    expect(modelRows(openrouter, { models: [], policy: [], error: 'offline' }).map(r => r.id)).toEqual(['anthropic/claude-fable-5.2'])
  })
  it('groups by vendor with favourites first, and searches the id', () => {
    const groups = groupRows(modelRows(openrouter, catalog), '', ['z-ai/glm-5.3-flash'])
    expect(groups.map(g => g.title)).toEqual(['Favourites', 'Routing policy', 'anthropic', 'deepseek', 'z-ai', 'openrouter'])
    expect(groupRows(modelRows(openrouter, catalog), 'FABLE', []).flatMap(g => g.rows.map(r => r.id))).toEqual(['anthropic/claude-fable-5.2'])
  })
  it('formats prices', () => {
    expect(priceLabel({ in: 0.0399, out: 0.0784 })).toBe('$0.0399 / $0.0784')
    expect(priceLabel({ in: 0.003, out: 0.004 })).toBe('$0.003 / $0.004')
    expect(priceLabel(undefined)).toBe('')
  })
})

describe('thinking levels', () => {
  it('are the model\'s own, weakest first', () => {
    expect(effortsFor('deepseek/deepseek-v4.1-flash-1017', openrouter, catalog)).toEqual(['none', 'low', 'high', 'max'])
    expect(effortsFor('openrouter/pareto-code', openrouter, catalog)).toEqual([])
  })
  it('reuse the published levels for the same model on another platform, ignoring a routing suffix', () => {
    expect(effortsFor('z-ai/glm-5.3-flash:US', nous, catalog)).toEqual(['low', 'high', 'max'])
  })
  it('fall back to the usual ladder from what the platform says about the model', () => {
    expect(effortsFor('stealth/space-bunny-alpha', nous, catalog)).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(effortsFor(null, nous, catalog)).toEqual([])
  })
  it('clamp to the nearest weaker level, as Hermes does', () => {
    expect(clampEffort('medium', ['none', 'low', 'high', 'max'])).toBe('low')
    expect(clampEffort('max', ['low', 'high'])).toBe('high')
    expect(clampEffort('none', ['low', 'high'])).toBe('low')
    expect(clampEffort('high', ['low', 'high'])).toBe('high')
    expect(clampEffort('high', [])).toBeNull()
  })
})

describe('requests this window has no card for', () => {
  it('declines a prompt for a person and tells the window', () => {
    const decline = vi.fn(), fail = vi.fn(), notify = vi.fn()
    answerUnsupported({ method: 'secret', params: { session_id: 's1' }, decline, fail }, notify)
    expect(decline).toHaveBeenCalledTimes(1)
    expect(fail).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith({ type: 'shell.unsupported_request', session_id: 's1', payload: { method: 'secret' } })
  })
  it('fails on a gateway without decline, and stays quiet for a desktop bridge', () => {
    const fail = vi.fn(), notify = vi.fn()
    answerUnsupported({ method: 'preview.read', fail }, notify)
    expect(fail).toHaveBeenCalledWith(-32601, expect.stringContaining('preview.read'))
    expect(notify).not.toHaveBeenCalled()
  })
  it('clears a pending notice when the tool that asked finishes', () => {
    const ev = (type: string, payload: any = {}) => ({ type, session_id: 's', payload }) as any
    let s = reduceTurn(EMPTY_TURN, ev('connection.request'))
    expect(s.notice).toBe('connection.request')
    s = reduceTurn(s, ev('tool.complete', { tool_id: 't' }))
    expect(s.notice).toBeNull()
  })
  it('keeps the platform of the session through a turn', () => {
    const ev = (type: string, payload: any = {}) => ({ type, session_id: 's', payload }) as any
    let s = reduceTurn(EMPTY_TURN, ev('session.info', { model: 'a/b', provider: 'nous' }))
    s = reduceTurn(s, ev('message.start'))
    expect(s.provider).toBe('nous')
  })
})

describe('graph refresh after a write', () => {
  const node = (id: string, path: string): GNode => ({ id, kind: 'note', source: 'hermes', group: 'g', title: id, degree: 0, path })
  const nodes = [node('n1', 'C:\\Vault\\04 Tools\\Existing.md')]
  it('counts a write to a known note, and lights a new note once the graph has it', () => {
    const store = useGraphActivity
    store.getState().setLookup(nodes)
    const start = store.getState().stale
    store.getState().touch('write', { path: 'C:/Vault/04 Tools/Existing.md' })
    expect(store.getState().stale).toBe(start + 1)
    store.getState().touch('write', { path: 'C:/Vault/04 Tools/Brand New.md' })
    expect(store.getState().stale).toBe(start + 2)
    expect(store.getState().items[0].nodeId).toBe('n1')
    store.getState().setLookup([...nodes, node('n2', 'C:\\Vault\\04 Tools\\Brand New.md')])
    expect(store.getState().items[0].nodeId).toBe('n2')
    expect(store.getState().stale).toBe(start + 2) // lighting it does not ask for another reread
  })
  it('ignores reads and writes outside the graph', () => {
    const store = useGraphActivity
    store.getState().setLookup(nodes)
    const start = store.getState().stale
    store.getState().touch('write', { path: 'C:/Projects/some-repo/src/index.ts' })
    store.getState().touch('read', { path: 'C:/Vault/04 Tools/Existing.md' })
    expect(store.getState().stale).toBe(start)
  })
})

describe('currentProvider', () => {
  it('prefers the runtime platform over the one the session started on', () => {
    expect(currentProvider({ model_config: JSON.stringify({ gateway_runtime: { provider: 'openrouter' } }), billing_provider: 'nous' })).toBe('openrouter')
    expect(currentProvider({ model_config: '{not json', billing_provider: 'nous' })).toBe('nous')
    expect(currentProvider({ model_config: null, billing_provider: null })).toBeUndefined()
    expect(currentProvider(undefined)).toBeUndefined()
  })
})