/**
 * Safe manifest contract for dynamically discovered Canvas plugin tabs (`workstation-tab.json` or `plugin.json -> workstation_tab`).
 * A manifest declares read-only (or explicitly allowlisted POST) API routes under `/api/plugins/<backendId>/...` and
 * declarative UI sections (metrics, table, list, markdown) rendered by `DynamicPluginTab` inside `<PluginGate>`.
 * No raw HTML, no arbitrary script execution, and no path traversal can cross this boundary.
 */

export type ManifestRouteMethod = 'GET' | 'POST'

export interface PluginTabRouteSpec {
  method: ManifestRouteMethod
  /** Fixed route pattern under `/api/plugins/<backendId>`, e.g. `/status` or `/items/:id`. */
  path: string
}

export type ManifestSectionKind = 'metrics' | 'table' | 'list' | 'keyvalue' | 'markdown'

export interface PluginTabSectionSpec {
  id: string
  title: string
  kind: ManifestSectionKind
  /** GET endpoint path (must match one of the manifest's declared GET routes). */
  endpoint: string
  /** Optional dotted key inside the JSON response where the data lives (e.g. `items` or `summary.metrics`). */
  dataPath?: string
  /** Optional column names for `table` sections. */
  columns?: string[]
  /** Optional refresh hint in the section header. */
  description?: string
}

export interface PluginTabActionSpec {
  id: string
  label: string
  method: ManifestRouteMethod
  endpoint: string
  confirm?: boolean
  body?: Record<string, unknown>
}

export interface DynamicPluginTabManifest {
  /** Tab id (matches `/^[a-z0-9][a-z0-9_-]{0,47}$/`). */
  id: string
  /** Hermes backend plugin id under `/api/plugins/<backendId>/...`. */
  backendId: string
  catalogName: string
  title: string
  description: string
  /** Icon key from the Workstation safe icon map (`puzzle`, `activity`, `database`, `shield`, `cpu`, `globe`, `terminal`, `sparkles`, `layers`, `book`). */
  icon: string
  /** Probe route used to check whether the backend plugin is mounted (defaults to first GET route). */
  probe: string
  routes: PluginTabRouteSpec[]
  sections: PluginTabSectionSpec[]
  actions?: PluginTabActionSpec[]
}

const SAFE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/
const SAFE_ROUTE_RE = /^\/(?:[a-z0-9._-]+|:[a-z][a-z0-9_]*)(?:\/(?:[a-z0-9._-]+|:[a-z][a-z0-9_]*))*$/i
const ALLOWED_ICONS = new Set(['puzzle', 'activity', 'database', 'shield', 'cpu', 'globe', 'terminal', 'sparkles', 'layers', 'book'])
const ALLOWED_KINDS = new Set<ManifestSectionKind>(['metrics', 'table', 'list', 'keyvalue', 'markdown'])
const BUILTIN_TAB_IDS = new Set(['memory', 'memory-wiki', 'security', 'obsidian'])

const str = (v: unknown, max = 160): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')

function hasSafeSegments(routePath: string): boolean {
  if (!SAFE_ROUTE_RE.test(routePath) || routePath.includes('..')) return false
  return !routePath.split('/').some(seg => seg === '.' || seg === '..')
}

/** Compiles a manifest route like `/items/:id` into a strict RegExp matching single path segments and optional query string on GET. */
export function compileManifestRoutePattern(path: string, method: ManifestRouteMethod): RegExp {
  const segs = path.split('/').filter(Boolean).map(seg => {
    if (seg.startsWith(':')) return '[^/?#\\\\]+'
    return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  })
  const base = `^/${segs.join('/')}`
  return new RegExp(method === 'GET' ? `${base}(?:\\?.*)?$` : `${base}$`)
}

/** Validates and normalizes an untrusted plugin manifest JSON object. Returns `null` if invalid or unsafe. */
export function parsePluginTabManifest(raw: unknown, fallbackId: string): DynamicPluginTabManifest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const pinnedBackend = fallbackId.trim().toLowerCase()
  if (!SAFE_ID_RE.test(pinnedBackend)) return null
  const declaredBackend = str(o.backendId ?? o.backend_id, 48).toLowerCase()
  // Never allow one plugin folder to hijack routes belonging to another backend plugin namespace.
  if (declaredBackend && declaredBackend !== pinnedBackend) return null
  const backendId = pinnedBackend
  const id = (str(o.id, 48) || backendId).toLowerCase()
  if (!SAFE_ID_RE.test(id) || BUILTIN_TAB_IDS.has(id)) return null
  const title = str(o.title, 48)
  if (!title) return null
  const description = str(o.description, 160)
  const catalogName = str(o.catalogName ?? o.catalog_name, 64) || backendId
  const iconRaw = str(o.icon, 24).toLowerCase()
  const icon = ALLOWED_ICONS.has(iconRaw) ? iconRaw : 'puzzle'

  const rawRoutes = Array.isArray(o.routes) ? o.routes : []
  const routes: PluginTabRouteSpec[] = []
  const seenRoutes = new Set<string>()
  for (const r of rawRoutes.slice(0, 24)) {
    if (!r || typeof r !== 'object') continue
    const rr = r as Record<string, unknown>
    const rawMethod = String(rr.method ?? 'GET').toUpperCase()
    if (rawMethod !== 'GET' && rawMethod !== 'POST') continue
    const method: ManifestRouteMethod = rawMethod
    const path = str(rr.path, 120)
    if (!hasSafeSegments(path)) continue
    const key = `${method} ${path}`
    if (seenRoutes.has(key)) continue
    seenRoutes.add(key)
    routes.push({ method, path })
  }

  const probe = str(o.probe, 120) || routes.find(r => r.method === 'GET' && !r.path.includes(':'))?.path || ''
  if (!hasSafeSegments(probe) || probe.includes(':')) return null
  if (!seenRoutes.has(`GET ${probe}`)) {
    seenRoutes.add(`GET ${probe}`)
    routes.unshift({ method: 'GET', path: probe })
  }

  const compiledGet = routes.filter(r => r.method === 'GET').map(r => compileManifestRoutePattern(r.path, 'GET'))
  const compiledAll = routes.map(r => ({ method: r.method, re: compileManifestRoutePattern(r.path, r.method) }))

  const rawSections = Array.isArray(o.sections) ? o.sections : []
  const sections: PluginTabSectionSpec[] = []
  const seenSecIds = new Set<string>()
  for (const s of rawSections.slice(0, 12)) {
    if (!s || typeof s !== 'object') continue
    const ss = s as Record<string, unknown>
    const secId = str(ss.id, 40) || `sec-${sections.length + 1}`
    if (seenSecIds.has(secId)) continue
    const secTitle = str(ss.title, 64)
    const kind = str(ss.kind, 20).toLowerCase() as ManifestSectionKind
    const endpoint = str(ss.endpoint, 160)
    if (!secTitle || !ALLOWED_KINDS.has(kind) || !endpoint.startsWith('/') || endpoint.includes('..') || endpoint.split('/').some(seg => seg === '.' || seg === '..')) continue
    if (!compiledGet.some(re => re.test(endpoint))) continue
    seenSecIds.add(secId)
    const dataPath = str(ss.dataPath ?? ss.data_path, 80) || undefined
    const desc = str(ss.description, 160) || undefined
    const columns = Array.isArray(ss.columns)
      ? ss.columns.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).map(c => c.trim().slice(0, 40)).slice(0, 12)
      : undefined
    sections.push({
      id: secId,
      title: secTitle,
      kind,
      endpoint,
      ...(dataPath ? { dataPath } : {}),
      ...(columns?.length ? { columns } : {}),
      ...(desc ? { description: desc } : {})
    })
  }
  if (sections.length === 0) return null

  const rawActions = Array.isArray(o.actions) ? o.actions : []
  const actions: PluginTabActionSpec[] = []
  const seenActIds = new Set<string>()
  for (const a of rawActions.slice(0, 8)) {
    if (!a || typeof a !== 'object') continue
    const aa = a as Record<string, unknown>
    const actId = str(aa.id, 40) || `act-${actions.length + 1}`
    if (seenActIds.has(actId)) continue
    const label = str(aa.label, 40)
    const rawMethod = String(aa.method ?? 'POST').toUpperCase()
    if (rawMethod !== 'GET' && rawMethod !== 'POST') continue
    const method: ManifestRouteMethod = rawMethod
    const endpoint = str(aa.endpoint, 160)
    if (!label || !endpoint.startsWith('/') || endpoint.includes('..') || endpoint.split('/').some(seg => seg === '.' || seg === '..')) continue
    if (!compiledAll.some(r => r.method === method && r.re.test(endpoint))) continue
    seenActIds.add(actId)
    const body = method === 'POST' && aa.body && typeof aa.body === 'object' && !Array.isArray(aa.body)
      ? aa.body as Record<string, unknown>
      : undefined
    actions.push({ id: actId, label, method, endpoint, ...(aa.confirm === true ? { confirm: true } : {}), ...(body ? { body } : {}) })
  }

  return {
    id,
    backendId,
    catalogName,
    title,
    description,
    icon,
    probe,
    routes,
    sections,
    ...(actions.length ? { actions } : {})
  }
}

/** Reads a dotted path (`summary.metrics`) from a JSON payload safely without prototype traversal. */
export function resolveDataPath(payload: unknown, dataPath?: string): unknown {
  if (!dataPath) return payload
  let cur: unknown = payload
  for (const seg of dataPath.split('.')) {
    if (!cur || typeof cur !== 'object' || seg === '__proto__' || seg === 'constructor' || seg === 'prototype') return undefined
    if (!Object.prototype.hasOwnProperty.call(cur, seg)) return undefined
    cur = (cur as Record<string, unknown>)[seg]
  }
  return cur
}
