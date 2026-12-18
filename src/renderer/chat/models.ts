import type { CatalogModel, ModelCatalog } from '../../shared/types'

/** One inference platform as `model.options` reports it. */
export interface GwProvider {
  slug: string; name: string; models: string[]; authenticated?: boolean | null
  aliases?: string[] | null
  is_user_defined?: boolean | null
  api_url?: string | null
  pricing?: Record<string, { input?: string; output?: string; free?: boolean }> | null
  capabilities?: Record<string, { reasoning?: boolean; can_disable_reasoning?: boolean | null; context_window?: number | null; reasoning_efforts?: string[] | null; persistent_reasoning?: boolean | null }> | null
}
export interface ModelRow { id: string; vendor: string; price: string; hint: string; policy: boolean }

// Hermes's own ladder, weakest first (agent/reasoning_effort.py). `ultra` is internal to Hermes and never offered here.
// `persistent` is gated strictly on backend `capabilities.persistent_reasoning` (GPT-6.3 Astra routes) and sits above `max`.
export const EFFORT_LADDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const EFFORT_ORDER = [...EFFORT_LADDER, 'persistent']
const rank = (effort: string) => { const i = EFFORT_ORDER.indexOf(effort); return i < 0 ? EFFORT_ORDER.length : i }

/** True when a saved provider id names this `model.options` row: slug, display name, or custom-provider alias (`custom:<key>` vs bare key). */
export function providerMatches(provider: Pick<GwProvider, 'slug' | 'name' | 'aliases'>, id: string | null | undefined): boolean {
  const wanted = (id ?? '').trim().toLowerCase()
  if (!wanted) return false
  if (provider.slug.toLowerCase() === wanted || provider.name.toLowerCase() === wanted) return true
  return (provider.aliases ?? []).some(a => a.toLowerCase() === wanted)
}

/** Find a `model.options` row by slug, display name, or alias (`custom:unsloth-studio` matches `unsloth-studio`). */
export const findProvider = <T extends Pick<GwProvider, 'slug' | 'name' | 'aliases'>>(providers: readonly T[], id: string | null | undefined): T | undefined =>
  providers.find(p => providerMatches(p, id))

/** Platforms the picker offers: signed in, with models of their own (or a user-defined custom endpoint). */
export const platforms = (providers: GwProvider[]): GwProvider[] =>
  providers.filter(p => p.authenticated !== false && ((p.models?.length ?? 0) > 0 || p.is_user_defined === true))

/** Model id to keep when switching from `prev` to `next` provider: auto-fills a sole local/custom model, clears a local
 *  model when leaving a user-defined endpoint (including back to `auto`), and preserves non-curated OpenRouter catalogue ids. */
export function alignModelForProvider(current: string, prev: GwProvider | undefined, next: GwProvider | undefined): string {
  if (next?.is_user_defined) {
    const list = next.models ?? []
    if (list.length > 0 && (!current || !list.includes(current))) return list.length === 1 ? list[0] : ''
    return current
  }
  if (prev?.is_user_defined && current && (prev.models ?? []).includes(current)) return ''
  if (next && next.slug !== 'openrouter' && next.models.length > 0 && current && !next.models.includes(current)) {
    return next.models.length === 1 ? next.models[0] : ''
  }
  return current
}

const money = (n: number) => `$${+n.toPrecision(8)}`
const span = (base: number, peak?: number) => (peak ? `${money(base)}–${money(peak)}` : money(base))
const compact = (n: number) => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}k`)

/** Input and output price per million tokens, as a range when the model costs more at certain hours. */
export function priceLabel(m: Pick<CatalogModel, 'in' | 'out' | 'inPeak' | 'outPeak'> | undefined): string {
  if (!m || m.in === undefined || m.out === undefined) return ''
  if (m.in === 0 && m.out === 0 && !m.inPeak && !m.outPeak) return 'free'
  return `${span(m.in, m.inPeak)} / ${span(m.out, m.outPeak)}`
}

// A platform may tag an id with a routing suffix (":US", ":free"); the model behind it is the same.
const catalogEntry = (id: string, catalog: ModelCatalog | null) => {
  const byId = (wanted: string) => catalog?.models.find(m => m.id === wanted)
  return byId(id) ?? byId(id.split(':')[0])
}

/** The models of one platform. OpenRouter's come from its own catalogue (every model, live prices); any other platform's
 *  from what Hermes lists for it, with the prices Hermes reports. */
export function modelRows(platform: GwProvider | undefined, catalog: ModelCatalog | null): ModelRow[] {
  if (!platform) return []
  const vendor = (id: string) => (id.includes('/') ? id.split('/')[0].replace(/^~/, '') : platform.slug)
  const governed = new Set(platform.slug === 'openrouter' ? catalog?.policy ?? [] : [])
  if (platform.slug === 'openrouter' && catalog?.models.length) {
    // The models Hermes itself features come first, in its order; the rest of the catalogue follows, newest first as OpenRouter lists it.
    const featured = new Map(platform.models.map((id, i) => [id, i]))
    const order = (id: string) => featured.get(id) ?? Number.MAX_SAFE_INTEGER
    return [...catalog.models].sort((a, b) => order(a.id) - order(b.id)).map(m => {
      const market = m.marketIn !== m.in || m.marketOut !== m.out ? priceLabel({ in: m.marketIn, out: m.marketOut }) : ''
      const pin = m.pinnedProvider ? `Pinned to ${m.pinnedProvider}${market ? ` (OpenRouter catalog ${market})` : ''}` : ''
      const hint = [m.name, m.context ? `${compact(m.context)} context` : '', pin || (governed.has(m.id) && !m.pinUnavailable ? 'OpenRouter catalog rate, no endpoint listing' : ''),
        m.pinUnavailable ? 'Pinned rate unavailable' : 'USD per million tokens: input / output',
        !m.pinUnavailable && m.cacheRead !== undefined ? `Cached input ${span(m.cacheRead, m.cacheReadPeak)}` : '',
        m.inPeak || m.outPeak ? 'rates vary by time or endpoint' : ''].filter(Boolean).join(' · ')
      return { id: m.id, vendor: vendor(m.id), price: m.pinUnavailable ? 'n/a' : priceLabel(m), policy: governed.has(m.id), hint }
    })
  }
  return platform.models.map(id => {
    const p = platform.slug === 'openrouter' && governed.has(id) ? undefined : platform.pricing?.[id]
    const cw = platform.capabilities?.[id]?.context_window
    return { id, vendor: vendor(id), price: p?.free ? 'free' : p?.input && p?.output ? `${p.input} / ${p.output}` : '', policy: governed.has(id), hint: typeof cw === 'number' && cw > 0 ? `${compact(cw)} context` : '' }
  })
}

/** Favourites first, then the models in the routing policy, then one group per vendor in list order. The search matches anywhere in the id. */
export function groupRows(rows: ModelRow[], query: string, favourites: string[]): Array<{ title: string; rows: ModelRow[] }> {
  const q = query.trim().toLowerCase()
  const shown = q ? rows.filter(r => r.id.toLowerCase().includes(q)) : rows
  const groups = new Map<string, ModelRow[]>()
  for (const row of shown) groups.set(row.vendor, [...(groups.get(row.vendor) ?? []), row])
  const starred = shown.filter(r => favourites.includes(r.id))
  const governed = shown.filter(r => r.policy)
  return [
    ...(starred.length ? [{ title: 'Favourites', rows: starred }] : []),
    ...(governed.length ? [{ title: 'Routing policy', rows: governed }] : []),
    ...[...groups.entries()].map(([title, list]) => ({ title, rows: list }))
  ]
}

/** The thinking levels a model accepts, weakest first. Empty means it has no thinking control. */
export function effortsFor(id: string | null, platform: GwProvider | undefined, catalog: ModelCatalog | null): string[] {
  if (!id) return []
  const caps = platform?.capabilities?.[id] ?? platform?.capabilities?.[id.replace(/-900k$/i, '')]
  const persistent = caps?.persistent_reasoning === true
  const allowed = persistent ? EFFORT_ORDER : EFFORT_LADDER
  const sort = (list: string[]) => [...new Set([...list, ...(persistent ? ['persistent'] : [])])].filter(e => allowed.includes(e)).sort((a, b) => rank(a) - rank(b))
  if (caps?.reasoning === false) return []
  if (caps?.reasoning_efforts?.length) return sort(caps.reasoning_efforts)
  const known = catalogEntry(id, catalog)?.efforts
  if (known) return sort(known)
  // Nothing published for this model: the usual levels, with "none" only where the platform says thinking can be turned off.
  return sort(['low', 'medium', 'high', 'xhigh', 'max', ...(caps?.can_disable_reasoning === false ? [] : ['none'])])
}

/** What Hermes sends when a level is not offered: the nearest weaker one, else the weakest offered (agent/reasoning_effort.py). */
export function clampEffort(effort: string, offered: string[]): string | null {
  if (!offered.length) return null
  if (offered.includes(effort)) return effort
  const weaker = offered.filter(e => rank(e) < rank(effort))
  return weaker.length ? weaker[weaker.length - 1] : offered[0]
}
