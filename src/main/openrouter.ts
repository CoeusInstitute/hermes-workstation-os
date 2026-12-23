import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CatalogModel, IndexKey, ModelCatalog } from '../shared/types'
import { hermesHome } from './attach'

const CATALOG_URL = 'https://openrouter.ai/api/v1/models' // public: no key is sent
const ENDPOINTS_URL = (id: string) => `https://openrouter.ai/api/v1/models/${id}/endpoints`
const TTL_MS = 15 * 60_000
const ENDPOINT_TIMEOUT_MS = 6_000
const DEFAULT_TIER_SUFFIXES = ['flex', 'priority', 'fast', 'spot', 'batch']

let requestId = 0
let cache: { at: number; value: ModelCatalog } | null = null
let failure: { at: number; error: string } | null = null // offline, every call would otherwise wait out the 15 s timeout
const RETRY_MS = 60_000

const perMillion = (v: unknown) => {
  if (typeof v !== 'number' && (typeof v !== 'string' || !v.trim())) return undefined
  const n = Number(v)
  // Negative rates (e.g. "-1" on openrouter/auto) are OpenRouter's "pricing varies" sentinel, never a real price.
  return Number.isFinite(n) && n >= 0 && Number.isFinite(n * 1e6) ? n * 1e6 : undefined
}

function pricingFields(p: any): Pick<CatalogModel, 'in' | 'out' | 'inPeak' | 'outPeak' | 'cacheRead' | 'cacheReadPeak'> {
  if (!p || typeof p !== 'object') return {}
  // Some models cost more at certain hours (time-windowed overrides). The window units are not documented, so the list
  // shows the range rather than guessing which price applies right now.
  const timed: any[] = (Array.isArray(p.overrides) ? p.overrides : []).filter((o: any) => Array.isArray(o?.utc_days))
  const peak = (base: number | undefined, key: 'prompt' | 'completion' | 'input_cache_read') => {
    const top = Math.max(...timed.map(o => perMillion(o[key]) ?? 0), 0)
    return base !== undefined && top > base ? top : undefined
  }
  const cacheRead = perMillion(p.input_cache_read)
  const inPrice = perMillion(p.prompt)
  const outPrice = perMillion(p.completion)
  return {
    ...(cacheRead !== undefined ? { cacheRead, cacheReadPeak: peak(cacheRead, 'input_cache_read') } : {}),
    ...(inPrice !== undefined ? { in: inPrice } : {}),
    ...(outPrice !== undefined ? { out: outPrice } : {}),
    ...(peak(inPrice, 'prompt') !== undefined ? { inPeak: peak(inPrice, 'prompt') } : {}),
    ...(peak(outPrice, 'completion') !== undefined ? { outPeak: peak(outPrice, 'completion') } : {})
  }
}

const INDEX_FIELDS: Record<IndexKey, string> = {
  intelligence: 'intelligence_index', codingAgent: 'coding_agent_index', engineering: 'engineering_index', strategy: 'strategy_and_ops_index',
  finance: 'finance_and_accounting_index', legal: 'legal_index', economics: 'economics_index', healthcare: 'healthcare_and_medical_index'
}

/** One entry of OpenRouter's model list, reduced to what the pickers show: price per million tokens and thinking levels. */
export function shapeModel(m: any): CatalogModel | null {
  if (typeof m?.id !== 'string') return null
  const r = m.reasoning
  const listed = m.benchmarks?.artificial_analysis
  const indexes = Object.entries(INDEX_FIELDS).filter(([, field]) => Number.isFinite(listed?.[field])).map(([key, field]) => [key, listed[field]])
  const supports = Array.isArray(m.supported_parameters) && m.supported_parameters.includes('reasoning')
  return {
    id: m.id,
    ...(typeof m.name === 'string' ? { name: m.name } : {}),
    ...(typeof m.context_length === 'number' ? { context: m.context_length } : {}),
    ...pricingFields(m.pricing),
    // Levels as OpenRouter publishes them; an empty list means the model has no thinking control; absent means unknown.
    ...(Array.isArray(r?.supported_efforts) ? { efforts: r.supported_efforts.filter((e: unknown) => typeof e === 'string') } : supports ? {} : { efforts: [] }),
    ...(typeof r?.default_effort === 'string' ? { defaultEffort: r.default_effort } : {}),
    ...(indexes.length ? { indexes: Object.fromEntries(indexes) } : {})
  }
}

interface PolicyInfo {
  ids: string[]
  onlyByModel: Record<string, string[]>
  tierSuffixes: string[]
}

// OpenRouter models governed by an optional local routing policy. Read-only.
async function readPolicy(): Promise<PolicyInfo> {
  try {
    const policy = JSON.parse(await readFile(join(hermesHome(), 'scripts', 'openrouter_policy', 'policy.json'), 'utf8'))
    const models = policy?.models && typeof policy.models === 'object' ? policy.models : {}
    const ids = Object.keys(models)
    const onlyByModel: Record<string, string[]> = Object.create(null)
    for (const [id, entry] of Object.entries<any>(models)) {
      if (entry?.no_endpoint_listing) continue
      const only = Array.isArray(entry?.only) ? entry.only.filter((x: unknown): x is string => typeof x === 'string' && x.trim().length > 0).map((x: string) => x.trim().toLowerCase()) : []
      if (only.length) onlyByModel[id] = only
    }
    const tierSuffixes = Array.isArray(policy?.tier_suffixes)
      ? policy.tier_suffixes.filter((x: unknown): x is string => typeof x === 'string' && x.trim().length > 0).map((x: string) => x.trim().toLowerCase())
      : DEFAULT_TIER_SUFFIXES
    return { ids, onlyByModel, tierSuffixes }
  } catch {
    return { ids: [], onlyByModel: {}, tierSuffixes: DEFAULT_TIER_SUFFIXES }
  }
}

/** Overrides a pinned model's headline price with its pinned native endpoint's pricing from OpenRouter's endpoints API. */
export function applyPinnedEndpointPricing(
  model: CatalogModel,
  endpoints: readonly any[],
  only: readonly string[],
  tierSuffixes: readonly string[] = DEFAULT_TIER_SUFFIXES
): CatalogModel {
  if (!only.length || !endpoints.length) return model
  const wanted = new Set(only.map(s => s.toLowerCase()))
  const tiers = new Set(tierSuffixes.map(s => s.toLowerCase()))
  const matched = endpoints.filter(ep => {
    const tag = typeof ep?.tag === 'string' ? ep.tag.trim().toLowerCase() : ''
    if (!tag) return false
    if (wanted.has(tag)) return true
    const parts = tag.split('/')
    if (!wanted.has(parts[0])) return false
    return !parts.slice(1).some((seg: string) => tiers.has(seg))
  })
  const quotes = matched.map(ep => pricingFields(ep.pricing)).filter(q => q.in !== undefined && q.out !== undefined)
  if (!quotes.length) return model
  const lowIn = Math.min(...quotes.map(q => q.in!))
  const lowOut = Math.min(...quotes.map(q => q.out!))
  const highIn = Math.max(...quotes.map(q => q.inPeak ?? q.in!))
  const highOut = Math.max(...quotes.map(q => q.outPeak ?? q.out!))
  const cacheRead = quotes.every(q => q.cacheRead !== undefined) ? Math.min(...quotes.map(q => q.cacheRead!)) : undefined
  const highRead = Math.max(...quotes.map(q => q.cacheReadPeak ?? q.cacheRead ?? 0))
  return {
    ...model, in: lowIn, out: lowOut,
    inPeak: highIn > lowIn ? highIn : undefined, outPeak: highOut > lowOut ? highOut : undefined,
    cacheRead, cacheReadPeak: cacheRead !== undefined && highRead > cacheRead ? highRead : undefined,
    pinnedProvider: matched.length === 1 && typeof matched[0].provider_name === 'string' ? matched[0].provider_name : only.join(', '),
    marketIn: model.in, marketOut: model.out
  }
}

async function resolvePinnedPricing(models: CatalogModel[], policy: PolicyInfo): Promise<void> {
  const byId = new Map(models.map((m, i) => [m.id, i]))
  await Promise.all(Object.entries(policy.onlyByModel).map(async ([id, only]) => {
    const i = byId.get(id)
    if (i === undefined) return
    const model = models[i]
    try {
      const reply = await fetch(ENDPOINTS_URL(id), { signal: AbortSignal.timeout(ENDPOINT_TIMEOUT_MS) })
      const eps = reply.ok ? (await reply.json())?.data?.endpoints : null
      if (Array.isArray(eps)) models[i] = applyPinnedEndpointPricing(model, eps, only, policy.tierSuffixes)
    } catch { /* A failed endpoint lookup must not substitute the price of a different route. */ }
    if (!models[i].pinnedProvider) models[i] = { ...model, pinUnavailable: true }
  }))
}

/** Marks the cached OpenRouter catalogue stale so the next read fetches live while keeping the last good list as offline fallback. */
export function invalidateModelCatalog(): void {
  requestId++
  if (cache) cache = { ...cache, at: 0 }
  failure = null
}

/** OpenRouter's full model list with prices and thinking levels. Cached for 15 minutes; on failure the last good list is kept. */
export async function modelCatalog(force = false): Promise<ModelCatalog> {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return cache.value
  const current = ++requestId
  const policy = await readPolicy()
  if (!force && failure && Date.now() - failure.at < RETRY_MS) return { models: cache?.value.models ?? [], policy: cache?.value.policy ?? policy.ids, error: failure.error }
  try {
    const reply = await fetch(CATALOG_URL, { signal: AbortSignal.timeout(15_000) })
    if (!reply.ok) throw new Error(`OpenRouter answered ${reply.status}`)
    const data: unknown[] = (await reply.json())?.data ?? []
    const shaped = data.map(shapeModel).filter((m): m is CatalogModel => m !== null)
    if (!shaped.length) throw new Error('OpenRouter returned no models')
    await resolvePinnedPricing(shaped, policy)
    const at = Date.now()
    const value = { models: shaped, policy: policy.ids, fetchedAt: at }
    if (current === requestId) {
      failure = null
      cache = { at, value }
    }
    return value
  } catch (error) {
    const message = String((error as Error).message ?? error)
    if (current === requestId) failure = { at: Date.now(), error: message }
    return { models: cache?.value.models ?? [], policy: cache?.value.policy ?? policy.ids, error: message }
  }
}
