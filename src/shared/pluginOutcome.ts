/** Reads Hermes's plugin catalog and its answers to plugin changes (install, enable, disable, update, update all, remove),
 *  so the window says what Hermes actually did. Shapes: `PluginsManageResult`, `PluginActivation` and
 *  `PluginUpdateAllRow` in vendor/hermes-shared, returned alike by the `/api/dashboard/agent-plugins/*` routes. */

import curation from '../../vendor/hermes-shared/src/catalog-curation.json'

export interface CatalogEntry {
  name: string; title: string; description: string; tier: string; category: string; version: string; repo: string; docs: string
  maintainer: string
  installed: boolean; update_available: boolean
  /** What the entry declares it adds, shown before the install: tool and hook counts, and the keys it needs. */
  tools: number; hooks: number; env: string[]
  /** The entry has artwork. The window asks main for it by entry name; the address itself stays in main. */
  image: boolean
  /** GitHub stars from the published catalog snapshot; null when that snapshot was out of reach. */
  stars: number | null
  /** 1-based place among Hermes's curated picks (catalog-curation.json), 0 for every other entry. */
  featured: number
}
export interface Notice { text: string; bad?: boolean }
/** What Hermes asks the person to look at before it will apply an install or update, and the flag that answers it. */
export interface Review { reason: string; lines: string[]; retry: 'accept_capabilities' | 'force' | null }

const TIER_RANK: Record<string, number> = { official: 0, verified: 1 }
const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const names = (caps: unknown, key: string): string[] => {
  const list = (caps as Record<string, unknown> | null | undefined)?.[key]
  return Array.isArray(list) ? list.map(String) : []
}
const count = (caps: unknown, key: string): number => names(caps, key).length

const catalogRows = (raw: unknown): Record<string, unknown>[] =>
  (Array.isArray((raw as { entries?: unknown })?.entries) ? (raw as { entries: unknown[] }).entries : [])
    .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object' && !!text((e as Record<string, unknown>).name))

const IMAGE_HOSTS = new Set(['raw.githubusercontent.com', 'github.com'])
/** Hermes's own rule for catalog art (scripts/validate_plugin_catalog.py): https on a GitHub host, else no image. */
export function catalogImageUrl(value: unknown): string | null {
  let url: URL
  try { url = new URL(text(value)) } catch { return null }
  const host = url.hostname.toLowerCase()
  return url.protocol === 'https:' && (IMAGE_HOSTS.has(host) || host.endsWith('.githubusercontent.com')) ? url.href : null
}

/** Where each entry's artwork is, by entry name. Kept in main: the window names an entry and never supplies an address. */
export function catalogArt(raw: unknown): Map<string, string> {
  const art = new Map<string, string>()
  for (const e of catalogRows(raw)) {
    const url = catalogImageUrl(e.image)
    if (url) art.set(text(e.name), url)
  }
  return art
}

/** The catalog answer is about 10 MB for 2,600 entries (capability prose, readme flags); a card needs a dozen short fields.
 *  Nous's own and verified plugins come first, since the rest is unreviewed community code; within a tier the most
 *  starred lead. `feed` is the published snapshot (the only place star counts exist); the catalog works without it. */
export function trimCatalog(raw: unknown, feed?: unknown): { entries: CatalogEntry[] } {
  const stars = new Map<string, number>()
  for (const row of Array.isArray(feed) ? feed : []) {
    if (row && typeof row.name === 'string' && typeof row.stars === 'number' && Number.isFinite(row.stars)) stars.set(row.name, row.stars)
  }
  const picks: string[] = curation.featured.plugins
  const entries = catalogRows(raw).map((e): CatalogEntry => ({
    name: text(e.name), title: text(e.title), description: text(e.description).slice(0, 900), tier: text(e.tier) || 'community',
    category: text(e.category), version: text(e.version), repo: text(e.repo), docs: text(e.docs_url), maintainer: text(e.maintainer),
    installed: e.installed === true, update_available: e.update_available === true,
    tools: count(e.capabilities, 'provides_tools'), hooks: count(e.capabilities, 'provides_hooks'),
    env: names(e.capabilities, 'requires_env'),
    image: catalogImageUrl(e.image) !== null, stars: stars.get(text(e.name)) ?? null, featured: picks.indexOf(text(e.name)) + 1
  }))
  entries.sort((a, b) => (TIER_RANK[a.tier] ?? 2) - (TIER_RANK[b.tier] ?? 2) || (b.stars ?? -1) - (a.stars ?? -1) || a.name.localeCompare(b.name))
  return { entries }
}

/** True when the text holds every word of the query; an empty query matches everything. */
export function hasWords(hay: string, query: string): boolean {
  const lower = hay.toLowerCase()
  return query.toLowerCase().split(/\s+/).filter(Boolean).every(w => lower.includes(w))
}

const NOW_LABEL: Record<string, string> = {
  gateway_commands: 'slash commands', gateway_transforms: 'message transforms', hooks: 'hooks', callbacks: 'platform callbacks',
  locales: 'language packs', provider: 'model provider'
}
const LATER_LABEL: Record<string, string> = { tools: 'tools', prompt: 'system prompt section', mcp_servers: 'MCP servers' }
const kinds = (map: unknown, labels: Record<string, string>): string[] =>
  Object.entries((map && typeof map === 'object' ? map : {}) as Record<string, unknown>)
    .filter(([, names]) => Array.isArray(names) && names.length > 0)
    .map(([kind]) => labels[kind] ?? kind)

/** True when a plugin enable/install/update answer reports that a gateway restart is required before the plugin finishes loading. */
export function needsPluginRestart(res: any): boolean {
  if (!res || typeof res !== 'object') return false
  if (res.restart_required === true) return true
  const missing = res.activation?.missing_dependencies
  return Array.isArray(missing) && missing.length > 0
}

/** What a plugin that was just loaded (enable, install, update) does now, what waits, and what needs a restart. */
function activationText(res: any): Notice {
  const act = res?.activation ?? {}
  const missing: string[] = Array.isArray(act.missing_dependencies) ? act.missing_dependencies : []
  if (missing.length) {
    const where = (Array.isArray(act.missing_in) && act.missing_in.length ? act.missing_in : ['gateway'])
      .map((p: string) => (p === 'backend' ? 'Hermes Desktop' : 'the gateway')).join(' and ')
    return { text: `Its Python packages (${missing.join(', ')}) load only after ${where} restarts.`, bad: true }
  }
  if (act.load_error) return { text: `It failed to load (${act.load_error}); the previous version keeps serving.`, bad: true }
  if (res?.restart_required) return { text: 'No running gateway picked it up: restart the gateway to load it.', bad: true }
  const live = kinds(act.activated_now, NOW_LABEL)
  const servers: any[] = Array.isArray(act.live_now?.mcp_servers) ? act.live_now.mcp_servers : []
  const connected = servers.filter(s => s?.connected).length
  if (connected) live.push(`${connected} MCP server${connected === 1 ? '' : 's'}`)
  const skills = Array.isArray(act.live_now?.skills) ? act.live_now.skills.length : 0
  if (skills) live.push(`${skills} skill${skills === 1 ? '' : 's'}`)
  const later = kinds(act.deferred, LATER_LABEL)
  const failed = servers.filter(s => s && !s.connected).map(s => `${s.name}: ${s.error || 'not connected'}`)
  const parts = [
    live.length ? `Live now: ${live.join(', ')}.` : '',
    later.length ? `From the next session: ${later.join(', ')}.` : '',
    failed.length ? `MCP server not connected (${failed.join('; ')}).` : ''
  ].filter(Boolean)
  return { text: parts.join(' '), bad: failed.length > 0 }
}

const join = (head: string, tail: Notice, extra: string[] = []): Notice =>
  ({ text: [head, tail.text, ...extra].filter(Boolean).join(' '), ...(tail.bad ? { bad: true } : {}) })

export function describeToggle(name: string, enabled: boolean, res: any): Notice {
  if (res?.unchanged) return { text: `${name} was already ${enabled ? 'enabled' : 'disabled'}.` }
  // Hermes has no way to unload a plugin from a running gateway: a disable is a config change until the restart.
  if (!enabled) return { text: `Disabled ${name}. New sessions no longer load it; what it already wired into the running gateway stays until the gateway restarts.` }
  return join(`Enabled ${name}.`, activationText(res))
}

export function describeInstall(label: string, res: any): Notice {
  const name = text(res?.plugin_name) || label
  const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(String).filter(Boolean) : [])
  const env = list(res?.missing_env)
  const extra = [
    env.length ? `Set ${env.join(', ')} in Settings, Tools & Keys.` : '',
    ...list(res?.known_issues).map(issue => `Known issue: ${issue}`),
    ...list(res?.warnings)
  ].filter(Boolean)
  if (res?.enabled === false) return { text: [`Installed ${name}, not enabled.`, ...extra].join(' ') }
  const out = join(`Installed ${name}.`, activationText(res), extra)
  return env.length ? { ...out, bad: true } : out
}

export function describeUpdate(name: string, res: any): Notice {
  if (res?.unchanged) return { text: `${name} is already up to date.` }
  const sha = text(res?.sha).slice(0, 8)
  const warnings = Array.isArray(res?.warnings) ? res.warnings.map(String) : []
  return join(`Updated ${text(res?.name) || name}${sha ? ` to ${sha}` : ''}.`, activationText(res), warnings)
}

export function describeRemove(name: string, res: any): Notice {
  return {
    text: `Removed ${name}.${res?.cleared_memory_provider ? ' It was the memory provider: memory is back on the built-in store.' : ''}`
      + ' What it had loaded stays in the running gateway until the gateway restarts.'
  }
}

/** `update-all` answers `{results: [{name, status, detail}], skipped: [{name, reason}], current}`. */
export function describeUpdateAll(res: any): Notice {
  const rows: Array<{ name: string; status: string; detail?: string }> = Array.isArray(res?.results) ? res.results : []
  const named = (status: string, withDetail = false) => rows.filter(r => r.status === status)
    .map(r => (withDetail && r.detail ? `${r.name} (${r.detail})` : r.name))
  const updated = named('updated'), review = named('needs_review'), failed = named('failed', true)
  const skipped: Array<{ name: string; reason: string }> = Array.isArray(res?.skipped) ? res.skipped : []
  const skippedText = skipped.length ? `Skipped: ${skipped.map(s => `${s.name} (${s.reason})`).join('; ')}.` : ''
  const parts = [
    updated.length ? `Updated ${updated.join(', ')}.` : '',
    review.length ? `Needs your review, use its own Update button: ${review.join(', ')}.` : '',
    failed.length ? `Failed: ${failed.join('; ')}.` : ''
  ].filter(Boolean)
  // Nothing moved: say so first, so a line of skipped plugins does not read as the whole result.
  if (!parts.length) return { text: ['Every plugin Hermes can update is already up to date.', skippedText].filter(Boolean).join(' ') }
  return { text: [...parts, skippedText].filter(Boolean).join(' '), ...(review.length || failed.length ? { bad: true } : {}) }
}

/** `plugins.manage { action: 'check' }` answers `{ check_results: PluginCheckRow[], plugins?: AgentPluginRow[] }`. */
export function describeCheckUpdates(res: any): Notice {
  const checks: Array<{ name?: string; class?: string; update_available?: boolean | null; needs_fixing?: string | null; reason?: string }> =
    Array.isArray(res?.check_results) ? res.check_results : []
  const plugins: Array<{ name?: string; update_available?: boolean | null }> =
    Array.isArray(res?.plugins) ? res.plugins : []
  const fromChecks = checks.filter(r => r?.update_available === true && typeof r.name === 'string').map(r => r.name as string)
  const fromPlugins = plugins.filter(p => p?.update_available === true && typeof p.name === 'string').map(p => p.name as string)
  const available = [...new Set(fromChecks.length ? fromChecks : fromPlugins)]
  const needsFixing = checks
    .filter(r => r && typeof r.needs_fixing === 'string' && r.needs_fixing.trim())
    .map(r => `${r.name ?? 'plugin'} (${r.needs_fixing!.trim()})`)
  const issues = checks
    .filter(r => r && r.class !== 'manual' && r.update_available == null && !r.needs_fixing && typeof r.reason === 'string' && r.reason.trim())
    .map(r => `${r.name ?? 'plugin'} (${r.reason!.trim()})`)
  const parts: string[] = []
  if (available.length) {
    parts.push(`${available.length} plugin ${available.length === 1 ? 'update' : 'updates'} available: ${available.join(', ')}.`)
  } else if (!needsFixing.length) {
    parts.push('All checked plugins are up to date.')
  }
  if (needsFixing.length) parts.push(`Needs attention: ${needsFixing.join('; ')}.`)
  if (issues.length) parts.push(`Could not check: ${issues.join('; ')}.`)
  return { text: parts.join(' '), ...(needsFixing.length || (issues.length && !available.length) ? { bad: true } : {}) }
}

export interface BatchUpdatePlan {
  movable: string[]
  manualSkipped: string[]
  otherSkipped: Array<{ name: string; reason: string }>
}

/** Splits `plugins.manage { action: 'check' }` into the plugins `Update all` moves one by one,
 *  local/manual plugins skipped quietly, and rows with real issues (`needs_fixing`, check errors). */
export function planBatchUpdate(res: any): BatchUpdatePlan {
  const checks: Array<{ name?: string; class?: string; update_available?: boolean | null; needs_fixing?: string | null; reason?: string }> =
    Array.isArray(res?.check_results) ? res.check_results : []
  const movable: string[] = []
  const manualSkipped: string[] = []
  const otherSkipped: Array<{ name: string; reason: string }> = []
  const seen = new Set<string>()
  for (const r of checks) {
    const name = typeof r?.name === 'string' ? r.name.trim() : ''
    if (!name || seen.has(name)) continue
    seen.add(name)
    if (r.needs_fixing && String(r.needs_fixing).trim()) {
      otherSkipped.push({ name, reason: String(r.needs_fixing).trim() })
    } else if (r.class === 'manual') {
      manualSkipped.push(name)
    } else if (r.update_available === true && (r.class === 'catalog' || r.class === 'git')) {
      movable.push(name)
    } else if (r.update_available === true) {
      otherSkipped.push({ name, reason: `${r.class || 'external'} distribution; Hermes does not upgrade it` })
    } else if (r.update_available == null && r.reason && String(r.reason).trim()) {
      otherSkipped.push({ name, reason: String(r.reason).trim() })
    }
  }
  return { movable, manualSkipped, otherSkipped }
}

/** Compact elapsed timer label for long-running plugin operations (`4s`, `1m 12s`). */
export function formatElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  return `${min}m ${sec % 60}s`
}

/** An answer that changed nothing because the person must decide first: a re-pin that adds capabilities
 *  (`consent_required` + `delta_lines`) or a blocked security scan (`scan_blocked` + findings; only a `caution`
 *  verdict may be overridden, a `dangerous` one never). */
export function reviewOf(res: any): Review | null {
  if (res?.consent_required) {
    const lines = Array.isArray(res.delta_lines) ? res.delta_lines.map(String) : []
    return { reason: text(res.error) || 'This update adds capabilities to the plugin.', lines, retry: 'accept_capabilities' }
  }
  if (res?.scan_blocked) {
    const verdict = text(res.scan_verdict) || 'dangerous'
    const findings: any[] = Array.isArray(res.scan_findings) ? res.scan_findings : []
    return {
      reason: text(res.error) || `The security scan returned ${verdict}.`,
      lines: findings.slice(0, 12).map(f => `${f.severity}: ${f.description} (${f.file}:${f.line})`),
      retry: verdict === 'caution' ? 'force' : null
    }
  }
  return null
}
