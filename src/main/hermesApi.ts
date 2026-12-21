import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'
import {
  type ArtifactMessageRow, type ArtifactRecord, type ArtifactSessionSummary, collectArtifactsForSession
} from '../shared/artifacts'
import { compileManifestRoutePattern, type DynamicPluginTabManifest, parsePluginTabManifest } from '../shared/pluginManifest'
import { hermesHome } from './attach'
import { assertSafeLocalPath } from './files'
import { hermesFetchJson } from './hermesHttp'
import { opsPulse } from './opsPulse'
import { catalogArt, trimCatalog } from '../shared/pluginOutcome'
import { safeSegment } from '../shared/settings'
import type { SessionHit } from '../shared/types'
import { serialQueue } from '../shared/serial'

/** The same published snapshot native Desktop reads; used here for star counts only. */
const PUBLIC_PLUGIN_FEED = 'https://nousresearch.github.io/hermes-agent/docs/api/plugins.json'
/** Artwork address of each entry in the catalog Hermes last answered, by entry name. The window asks for art by name
 *  (`hw-file://catalog/plugin/<name>`, served in index.ts), so it can never make main fetch an address of its choosing. */
export const catalogArtUrls = new Map<string, string>()

/**
 * Typed local Hermes HTTP handlers for Artifacts, Capabilities (skills, toolsets, MCP) and Canvas Plugins
 * (Memory Wiki, Memory UI, Security, Obsidian). Every route is strictly allowlisted here in main: the renderer never
 * holds a gateway ticket and cannot address arbitrary endpoints or escape a plugin's route table (A7, E2).
 */

const ALLOWED_PLUGINS = new Set(['memory-wiki', 'hermes-memory-ui', 'hermes-security', 'obsidian-memory'])
const PLUGIN_ROUTES: Record<string, Array<{ method: string; pattern: RegExp }>> = {
  'memory-wiki': [
    { method: 'GET', pattern: /^\/(overview|subjects|days)(\?.*)?$/ },
    { method: 'GET', pattern: /^\/(subjects|days)\/[^/?#]+$/ }
  ],
  'hermes-memory-ui': [
    { method: 'GET', pattern: /^\/(status|snapshot|session-search|honcho|holographic|mem0)(\?.*)?$/ }
  ],
  'hermes-security': [
    { method: 'GET', pattern: /^\/(health|summary|scans|findings|repositories)(\?.*)?$/ },
    { method: 'GET', pattern: /^\/scans\/[^/?#]+$/ },
    { method: 'GET', pattern: /^\/owner$/ },
    { method: 'GET', pattern: /^\/exports\/[^/?#]+\/(md|sarif|json)$/ },
    { method: 'POST', pattern: /^\/scans$/ },
    { method: 'POST', pattern: /^\/scans\/[^/?#]+\/(session|cancel|resume|delete)$/ },
    { method: 'POST', pattern: /^\/findings\/[^/?#]+\/triage$/ }
  ],
  'obsidian-memory': [
    { method: 'GET', pattern: /^\/(vaults|notes|folders|tags|graph)(\?.*)?$/ },
    { method: 'GET', pattern: /^\/notes\/[^?#]+(\?.*)?$/ },
    { method: 'POST', pattern: /^\/refresh(\?.*)?$/ }
  ]
}

/** Dynamic route table discovered from installed plugins' `workstation-tab.json` (or `plugin.json -> workstation_tab`). */
const dynamicManifests = new Map<string, DynamicPluginTabManifest>()
const dynamicRoutes = new Map<string, Array<{ method: string; pattern: RegExp }>>()

/** Scans `<hermesHome>/plugins/*` for optional declarative Canvas tab manifests (strictly validated; built-ins take precedence). */
export async function discoverPluginManifests(pluginsRoot = join(hermesHome(), 'plugins'), force = false): Promise<DynamicPluginTabManifest[]> {
  return opsPulse.read(`plugins:manifests:${pluginsRoot}`, 15_000, async () => {
    const nextManifests = new Map<string, DynamicPluginTabManifest>()
    const nextRoutes = new Map<string, Array<{ method: string; pattern: RegExp }>>()
    const found: DynamicPluginTabManifest[] = []
    let entries: string[]
    try {
      entries = await readdir(pluginsRoot)
    } catch {
      dynamicManifests.clear()
      dynamicRoutes.clear()
      return []
    }
    for (const dirName of entries) {
      if (dirName.startsWith('.') || ALLOWED_PLUGINS.has(dirName)) continue
      const pluginDir = join(pluginsRoot, dirName)
      let raw: unknown = null
      try {
        raw = JSON.parse(await readFile(join(pluginDir, 'workstation-tab.json'), 'utf8'))
      } catch {
        try {
          const pkg = JSON.parse(await readFile(join(pluginDir, 'plugin.json'), 'utf8'))
          if (pkg?.workstation_tab) raw = pkg.workstation_tab
        } catch { /* no manifest */ }
      }
      if (!raw) continue
      const parsed = parsePluginTabManifest(raw, dirName)
      if (!parsed || ALLOWED_PLUGINS.has(parsed.backendId) || nextManifests.has(parsed.backendId)) continue
      nextManifests.set(parsed.backendId, parsed)
      nextRoutes.set(parsed.backendId, parsed.routes.map(r => ({ method: r.method, pattern: compileManifestRoutePattern(r.path, r.method) })))
      found.push(parsed)
    }
    found.sort((a, b) => a.title.localeCompare(b.title))
    // Swap atomically after scanning completes so concurrent `plugins:rest` calls never see empty intermediate maps.
    dynamicManifests.clear()
    dynamicRoutes.clear()
    for (const [k, v] of nextManifests) dynamicManifests.set(k, v)
    for (const [k, v] of nextRoutes) dynamicRoutes.set(k, v)
    return found
  }, force)
}
const IMAGE_MIMES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.avif': 'image/avif'
}
const MAX_THUMB_BYTES = 5 * 1024 * 1024
const ARTIFACT_SESSIONS = 30
const ARTIFACT_PAGE_SIZE = 100
const ARTIFACT_MAX_PAGES_PER_SESSION = 8

export function safePluginSuffix(raw: unknown, pluginId?: string, method = 'GET'): string {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('plugin path is required')
  const suffix = raw.startsWith('/') ? raw : `/${raw}`
  const qIdx = suffix.search(/[?#]/)
  const pathname = qIdx >= 0 ? suffix.slice(0, qIdx) : suffix
  const query = qIdx >= 0 ? suffix.slice(qIdx) : ''
  if (pathname.includes('\\') || pathname.includes('\0')) {
    throw new Error('illegal path traversal')
  }
  let decoded = pathname
  try { decoded = decodeURIComponent(pathname) } catch { throw new Error('malformed plugin path') }
  // An Obsidian note id is a Windows relative path (`folder\note.md`): only that route may carry an encoded backslash.
  const note = pluginId === 'obsidian-memory' && pathname.startsWith('/notes/')
  if ((!note && decoded.includes('\\')) || decoded.split(/[\\/]/).includes('..') || decoded.includes('\0')) {
    throw new Error('illegal path traversal')
  }
  if (pluginId) {
    const verb = method.toUpperCase()
    const allowed = PLUGIN_ROUTES[pluginId] ?? dynamicRoutes.get(pluginId)
    // Test allowlist against decoded pathname (+ query) so `%2F` can never smuggle extra path segments past `:param`.
    const candidate = `${decoded}${query}`
    if (!allowed || !allowed.some(r => r.method === verb && r.pattern.test(candidate))) {
      throw new Error(`disallowed plugin route: ${verb} ${pluginId}${pathname}`)
    }
  }
  return suffix
}

/** Validates a canonical agent-plugin key (`ponytail`, `platforms/sms`, `video_gen/fal`) for URL path interpolation. */
export function safePluginKeyPath(raw: unknown): string {
  const key = String(raw ?? '').trim().replace(/^\/+|\/+$/g, '')
  if (!key || key.includes('\\') || key.includes('\0')) throw new Error('invalid plugin key')
  const parts = key.split('/')
  if (parts.some(p => !p || p === '.' || p === '..' || !/^[a-z0-9._-]+$/i.test(p))) {
    throw new Error(`invalid plugin key: ${key}`)
  }
  return parts.map(encodeURIComponent).join('/')
}

/** Validates an MCP server name (including slash-names like `org/reports` for `{name:path}/auth`) without allowing traversal. */
export function safeMcpNamePath(raw: unknown): string {
  const name = String(raw ?? '').trim().replace(/^\/+|\/+$/g, '')
  if (!name || name.includes('\\') || name.includes('\0')) throw new Error('invalid MCP server name')
  const parts = name.split('/')
  if (parts.some(p => !p || p === '.' || p === '..')) throw new Error(`invalid MCP server name: ${name}`)
  return parts.map(encodeURIComponent).join('/')
}

/** Only the fields of Hermes's MCPServerCreate that the window's form sends; the window never adds `env` or `profile`. */
export function mcpAddBody(raw: unknown): Record<string, unknown> {
  const b = (raw ?? {}) as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of ['name', 'url', 'auth', 'bearer_token', 'command']) if (typeof b[key] === 'string') out[key] = b[key]
  if (Array.isArray(b.args) && b.args.every(a => typeof a === 'string')) out.args = b.args
  return out
}

async function scanArtifacts(): Promise<{ artifacts: ArtifactRecord[]; scannedSessions: number; skippedSessions: number }> {
  const listed = await hermesFetchJson<{ sessions?: ArtifactSessionSummary[] }>(`/api/sessions?limit=${ARTIFACT_SESSIONS}&offset=0&order=recent&min_messages=1`, { timeoutMs: 25_000 })
  const sessions = Array.isArray(listed.sessions) ? listed.sessions : []
  const collected: ArtifactRecord[] = []
  let skippedSessions = 0
  let cursor = 0
  const worker = async () => {
    while (cursor < sessions.length) {
      const session = sessions[cursor++]
      try {
        const seen = new Map<string, ArtifactRecord>()
        let offset = 0
        for (let pageIndex = 0; pageIndex < ARTIFACT_MAX_PAGES_PER_SESSION; pageIndex += 1) {
          const page = await hermesFetchJson<{ messages?: ArtifactMessageRow[]; pagination?: { limit?: number } }>(
            `/api/sessions/${encodeURIComponent(session.id)}/messages?limit=${ARTIFACT_PAGE_SIZE}&offset=${offset}&include_compacted=true&order=oldest`,
            { timeoutMs: 20_000 }
          )
          const rows = Array.isArray(page.messages) ? page.messages : []
          for (const rec of collectArtifactsForSession(session, rows)) {
            if (!seen.has(rec.id)) seen.set(rec.id, rec)
          }
          if (!page.pagination || rows.length === 0 || rows.length < (page.pagination.limit ?? ARTIFACT_PAGE_SIZE)) break
          offset += rows.length
        }
        collected.push(...seen.values())
      } catch {
        skippedSessions += 1
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, Math.max(1, sessions.length)) }, () => worker()))
  collected.sort((a, b) => b.timestamp - a.timestamp)
  // `~/report.pdf` is a path in Hermes's home folder notation; the window cannot resolve it, main can.
  const home = homedir()
  const artifacts = collected.map(rec => (/^~[\\/]/.test(rec.value) ? { ...rec, value: join(home, rec.value.slice(2)) } : rec))
  return { artifacts, scannedSessions: sessions.length, skippedSessions }
}

async function readImageThumb(rawPath: unknown): Promise<string | null> {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return null
  if (/^data:image\//i.test(rawPath)) return rawPath
  let cleaned = rawPath
  if (rawPath.startsWith('file:///')) {
    try { cleaned = decodeURIComponent(rawPath.slice(8)) } catch { return null }
  }
  let safe: string
  try { safe = assertSafeLocalPath(cleaned) } catch { return null }
  try {
    const real = await realpath(safe)
    if (/^[\\/]{2}/.test(real)) return null
    const mime = IMAGE_MIMES[extname(real).toLowerCase()]
    if (!mime) return null
    const info = await stat(real)
    if (!info.isFile() || info.size === 0 || info.size > MAX_THUMB_BYTES) return null
    const buf = await readFile(real)
    return `data:${mime};base64,${buf.toString('base64')}`
  } catch {
    return null
  }
}

/** The command line a new local MCP server would run, as one string to show, or '' when the body names none. */
export const mcpCommandLine = (body: Record<string, unknown>): string =>
  typeof body.command === 'string' && body.command.trim() ? [body.command, ...(Array.isArray(body.args) ? body.args : [])].join(' ') : ''

/** `confirmCommand` shows a command line in a dialog of main's own and answers whether the user accepted it. */
export function registerHermesApiIpc(
  ipcMain: IpcMain,
  getWindow: () => BrowserWindow | null,
  confirmCommand: (line: string) => Promise<boolean> = async () => false,
  getRemoteSearch?: () => ((query: string) => Promise<SessionHit[]>) | null
): void {
  const fromWindow = (event: IpcMainInvokeEvent) => {
    const win = getWindow()
    if (!win || win.isDestroyed() || event.sender !== win.webContents) throw new Error('this channel is for the workstation window only')
  }

  // Artifacts
  ipcMain.handle('artifacts:list', event => { fromWindow(event); return scanArtifacts() })
  ipcMain.handle('artifacts:thumb', (event, path: unknown) => { fromWindow(event); return readImageThumb(path) })

  // Full-text search over every stored session (the sidebar only holds the newest rows); FTS wraps matches in >>> <<<.
  ipcMain.handle('sessions:search', async (event, q: unknown) => {
    fromWindow(event)
    const text = String(q ?? '').trim().slice(0, 200)
    if (!text) return []
    const remoteSearch = getRemoteSearch?.()
    if (remoteSearch) return remoteSearch(text)
    const out = await hermesFetchJson<{ results?: Array<Record<string, any>> }>(`/api/sessions/search?q=${encodeURIComponent(text)}&limit=30`)
    // A match inside a tool call comes back as a slice of its JSON: that is noise in a list, so the row shows its title alone.
    const snippet = (raw: unknown) => { const s = String(raw ?? '').replaceAll('>>>', '').replaceAll('<<<', '').replace(/\\[nrt]/g, ' ').replace(/\s+/g, ' ').trim(); return /^[[{]|"(call_id|tool_call_id|arguments)"/.test(s) ? '' : s.slice(0, 200) }
    return (out.results ?? []).filter(r => typeof r?.session_id === 'string').map(r => ({
      session_id: r.session_id as string, title: typeof r.title === 'string' ? r.title : null, model: typeof r.model === 'string' ? r.model : null,
      snippet: snippet(r.snippet),
      last_active: Number(r.last_active ?? r.session_started) || null
    }))
  })

  // Capabilities: Skills, Toolsets, MCP Connectors
  ipcMain.handle('cap:skills', event => { fromWindow(event); return hermesFetchJson('/api/skills') })
  ipcMain.handle('cap:skill-content', (event, name: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/skills/content?name=${encodeURIComponent(String(name ?? ''))}`)
  })
  ipcMain.handle('cap:skill-toggle', (event, name: unknown, enabled: unknown) => {
    fromWindow(event)
    return hermesFetchJson('/api/skills/toggle', { method: 'PUT', body: { name: String(name ?? ''), enabled: enabled === true } })
  })
  ipcMain.handle('cap:skill-lock', (event, name: unknown, locked: unknown) => {
    fromWindow(event)
    return hermesFetchJson('/api/skills/lock', { method: 'PUT', body: { name: String(name ?? ''), locked: locked === true } })
  })
  ipcMain.handle('cap:skills-official', event => { fromWindow(event); return hermesFetchJson('/api/skills/hub/official', { timeoutMs: 45_000 }) })
  ipcMain.handle('cap:skills-search', (event, query: unknown, source?: unknown) => {
    fromWindow(event)
    const params = new URLSearchParams({ q: String(query ?? ''), source: String(source ?? 'all'), limit: '30' })
    return hermesFetchJson(`/api/skills/hub/search?${params.toString()}`, { timeoutMs: 45_000 })
  })
  ipcMain.handle('cap:skills-install', (event, identifier: unknown) => {
    fromWindow(event)
    return hermesFetchJson('/api/skills/hub/install', { method: 'POST', body: { identifier: String(identifier ?? '') }, timeoutMs: 45_000 })
  })
  ipcMain.handle('cap:skills-uninstall', (event, name: unknown) => {
    fromWindow(event)
    return hermesFetchJson('/api/skills/hub/uninstall', { method: 'POST', body: { name: String(name ?? '') }, timeoutMs: 45_000 })
  })
  ipcMain.handle('cap:skills-update', event => {
    fromWindow(event)
    return hermesFetchJson('/api/skills/hub/update', { method: 'POST', body: {}, timeoutMs: 45_000 })
  })
  ipcMain.handle('cap:action-status', (event, name: unknown) => {
    fromWindow(event)
    const key = String(name ?? '').trim()
    // Hermes's longest: skills-uninstall-<slug 48>-<8 hex> (_hub_action_name) = 74.
    if (!key || !/^[a-z0-9_-]{1,74}$/i.test(key)) throw new Error('invalid action name')
    return hermesFetchJson(`/api/actions/${encodeURIComponent(key)}/status`)
  })
  ipcMain.handle('cap:toolsets', event => { fromWindow(event); return hermesFetchJson('/api/tools/toolsets') })
  ipcMain.handle('cap:toolset-toggle', (event, name: unknown, enabled: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/tools/toolsets/${encodeURIComponent(String(name ?? ''))}`, { method: 'PUT', body: { enabled: enabled === true } })
  })
  ipcMain.handle('cap:mcp-list', event => { fromWindow(event); return hermesFetchJson('/api/mcp/servers') })
  ipcMain.handle('cap:mcp-toggle', (event, name: unknown, enabled: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/mcp/servers/${encodeURIComponent(String(name ?? ''))}/enabled`, { method: 'PUT', body: { enabled: enabled === true } })
  })
  ipcMain.handle('cap:mcp-test', (event, name: unknown, refresh?: unknown) => {
    fromWindow(event)
    const query = refresh === true ? '?refresh=true' : ''
    return hermesFetchJson(`/api/mcp/servers/${encodeURIComponent(String(name ?? ''))}/test${query}`, { method: 'POST', timeoutMs: 60_000 })
  })
  ipcMain.handle('cap:mcp-add', async (event, body: unknown) => {
    fromWindow(event)
    const safe = mcpAddBody(body)
    // A local server is a command Hermes runs with the user's rights each time it connects. The window only proposes it:
    // the question is asked by main, in a dialog no page script can answer.
    const line = mcpCommandLine(safe)
    if (line && !(await confirmCommand(line))) return { ok: false, error: 'Not added: the command was not confirmed.' }
    return hermesFetchJson('/api/mcp/servers', { method: 'POST', body: safe, timeoutMs: 30_000 })
  })
  ipcMain.handle('cap:mcp-remove', (event, name: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/mcp/servers/${encodeURIComponent(String(name ?? ''))}`, { method: 'DELETE', timeoutMs: 30_000 })
  })
  ipcMain.handle('cap:mcp-auth', (event, name: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/mcp/servers/${safeMcpNamePath(name)}/auth`, { method: 'POST', body: {}, timeoutMs: 30_000 })
  })

  // Plugin Hub & Lifecycle (install, update, update-all, remove, auto-update, rescan)
  // Serialize enable/disable mutations through one queue so rapid toggles never contend or time out behind each other,
  // and use Hermes's direct HTTP endpoints (skipping the ~12s _plugin_rows() rebuild on plugins.manage toggle).
  const pluginToggleQueue = serialQueue()
  ipcMain.handle('cap:plugins-hub', event => { fromWindow(event); return hermesFetchJson('/api/dashboard/plugins/hub', { timeoutMs: 30_000 }) })
  ipcMain.handle('cap:plugin-toggle', (event, key: unknown, enabled: unknown) => {
    fromWindow(event)
    const safeKey = safePluginKeyPath(key)
    const action = enabled === true ? 'enable' : 'disable'
    return pluginToggleQueue(() =>
      hermesFetchJson(`/api/dashboard/agent-plugins/${safeKey}/${action}`, { method: 'POST', body: {}, timeoutMs: 90_000 })
        .finally(() => opsPulse.invalidate('plugins:'))
    )
  })
  ipcMain.handle('cap:plugins-catalog', async event => {
    fromWindow(event)
    // The raw answer is about 10 MB (2,600 entries): keep it in main and hand the window the few fields a card shows.
    // Star counts exist only in the published snapshot (Hermes's own catalog route has none); the catalog works without it.
    const [raw, feed] = await Promise.all([
      hermesFetchJson('/api/dashboard/plugins/catalog', { timeoutMs: 60_000 }),
      fetch(PUBLIC_PLUGIN_FEED, { credentials: 'omit', signal: AbortSignal.timeout(20_000) }).then(r => (r.ok ? r.json() : null)).catch(() => null)
    ])
    catalogArtUrls.clear()
    for (const [name, url] of catalogArt(raw)) catalogArtUrls.set(name, url)
    return trimCatalog(raw, feed)
  })
  ipcMain.handle('cap:plugins-install', (event, body: unknown) => {
    fromWindow(event)
    const b = (body ?? {}) as Record<string, unknown>
    // Only the fields of Hermes's install body. A clone may run for plugins.clone_timeout_seconds (300 s).
    return hermesFetchJson('/api/dashboard/agent-plugins/install', {
      method: 'POST',
      body: {
        identifier: String(b.identifier ?? ''),
        ...(typeof b.catalog_name === 'string' && b.catalog_name ? { catalog_name: b.catalog_name } : {}),
        force: b.force === true,
        enable: b.enable !== false
      },
      timeoutMs: 330_000
    }).finally(() => opsPulse.invalidate('plugins:'))
  })
  ipcMain.handle('cap:plugins-update', (event, name: unknown, opts?: unknown) => {
    fromWindow(event)
    // Hermes applies a re-pin that adds capabilities only with accept_capabilities, and an update whose scan returned
    // caution only with force: each is sent only when the person confirmed that review in the window.
    const o = (opts ?? {}) as { accept_capabilities?: unknown; force?: unknown }
    return hermesFetchJson(`/api/dashboard/agent-plugins/${safePluginKeyPath(name)}/update`, {
      method: 'POST',
      body: { ...(o.accept_capabilities === true ? { accept_capabilities: true } : {}), ...(o.force === true ? { force: true } : {}) },
      timeoutMs: 330_000
    }).finally(() => opsPulse.invalidate('plugins:'))
  })
  ipcMain.handle('cap:plugins-update-all', event => {
    fromWindow(event)
    // One plugin after another, each a clone or pull plus a scan: eight took 4 min 40 s on 2026-11-25.
    return hermesFetchJson('/api/dashboard/agent-plugins/update-all', { method: 'POST', body: {}, timeoutMs: 900_000 })
      .finally(() => opsPulse.invalidate('plugins:'))
  })
  ipcMain.handle('cap:plugins-remove', (event, name: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/dashboard/agent-plugins/${safePluginKeyPath(name)}`, { method: 'DELETE', timeoutMs: 60_000 })
      .finally(() => opsPulse.invalidate('plugins:'))
  })
  ipcMain.handle('cap:plugins-auto-update-get', event => { fromWindow(event); return hermesFetchJson('/api/dashboard/plugins/auto-update') })
  ipcMain.handle('cap:plugins-auto-update-set', (event, body: unknown) => {
    fromWindow(event)
    return hermesFetchJson('/api/dashboard/plugins/auto-update', { method: 'PUT', body: { enabled: ((body ?? {}) as { enabled?: unknown }).enabled === true } })
  })
  ipcMain.handle('cap:plugins-rescan', event => {
    fromWindow(event)
    return hermesFetchJson('/api/dashboard/plugins/rescan', { method: 'GET' })
      .finally(() => opsPulse.invalidate('plugins:'))
  })

  // Updates, Gateway Control, Analytics, Profiles, Checkpoints & Snapshot Backups
  ipcMain.handle('ops:update-check', (event, force?: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/hermes/update/check?force=${force === true ? 'true' : 'false'}`, { timeoutMs: 30_000 })
  })
  ipcMain.handle('ops:gateway-restart', event => {
    fromWindow(event)
    return hermesFetchJson('/api/gateway/restart', { method: 'POST', body: {}, timeoutMs: 30_000 })
      .finally(() => opsPulse.invalidate())
  })
  ipcMain.handle('ops:gateway-stop', event => {
    fromWindow(event)
    return hermesFetchJson('/api/gateway/stop?interrupt=true', { method: 'POST', body: {}, timeoutMs: 30_000 })
      .finally(() => opsPulse.invalidate()) // the window's confirm already promises to interrupt; Hermes refuses with 409 while a session works otherwise
  })
  ipcMain.handle('ops:analytics-usage', (event, days?: unknown) => {
    fromWindow(event)
    const n = Math.min(365, Math.max(1, Number(days) || 30))
    return hermesFetchJson(`/api/analytics/usage?days=${n}`)
  })
  ipcMain.handle('ops:analytics-models', (event, days?: unknown) => {
    fromWindow(event)
    const n = Math.min(365, Math.max(1, Number(days) || 30))
    return hermesFetchJson(`/api/analytics/models?days=${n}`)
  })
  ipcMain.handle('ops:profiles-list', event => { fromWindow(event); return hermesFetchJson('/api/profiles') })
  ipcMain.handle('ops:profile-activate', (event, name: unknown) => {
    fromWindow(event)
    return hermesFetchJson('/api/profiles/active', { method: 'POST', body: { name: String(name ?? '') } })
      .finally(() => opsPulse.invalidate())
  })
  ipcMain.handle('ops:checkpoints-list', event => { fromWindow(event); return hermesFetchJson('/api/ops/checkpoints') })
  ipcMain.handle('ops:checkpoints-prune', event => {
    fromWindow(event)
    return hermesFetchJson('/api/ops/checkpoints/prune', { method: 'POST', body: {}, timeoutMs: 60_000 })
  })
  ipcMain.handle('ops:snapshot-backup', event => {
    fromWindow(event)
    return hermesFetchJson('/api/ops/backup', { method: 'POST', body: {}, timeoutMs: 120_000 })
  })

  // OAuth Provider Sign-In (device code / PKCE browser handoff)
  ipcMain.handle('settings:oauth-start', (event, providerId: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/providers/oauth/${safeSegment(providerId)}/start`, { method: 'POST', body: {}, timeoutMs: 30_000 })
  })
  ipcMain.handle('settings:oauth-poll', (event, providerId: unknown, sessionId: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/providers/oauth/${safeSegment(providerId)}/poll/${safeSegment(sessionId)}`, { timeoutMs: 30_000 })
  })
  ipcMain.handle('settings:oauth-submit', (event, providerId: unknown, sessionId: unknown, code: unknown) => {
    fromWindow(event)
    const trimmed = typeof code === 'string' ? code.trim() : ''
    if (!trimmed) throw new Error('authorization code or callback URL is required')
    return hermesFetchJson(`/api/providers/oauth/${safeSegment(providerId)}/submit`, {
      method: 'POST',
      body: { session_id: String(sessionId ?? ''), code: trimmed },
      timeoutMs: 30_000
    })
  })
  ipcMain.handle('settings:oauth-cancel', (event, _providerId: unknown, sessionId: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/providers/oauth/sessions/${safeSegment(sessionId)}`, { method: 'DELETE', timeoutMs: 15_000 })
  })

  // Plugins (strictly namespace-scoped to built-in + manifest-declared backend plugins, coalesced through opsPulse)
  ipcMain.handle('plugins:manifests', (event, force?: unknown) => {
    fromWindow(event)
    return discoverPluginManifests(undefined, force === true)
  })
  ipcMain.handle('plugins:status', async (event, force?: unknown) => {
    fromWindow(event)
    if (force === true) opsPulse.invalidate('plugins:')
    return opsPulse.read('plugins:status', 15_000, async () => {
      const manifests = await discoverPluginManifests(undefined, force === true).catch(() => [] as DynamicPluginTabManifest[])
      const probes: Array<[string, string]> = [
        ['memory-wiki', '/api/plugins/memory-wiki/overview?subject_limit=1&day_limit=1'],
        ['hermes-memory-ui', '/api/plugins/hermes-memory-ui/status'],
        ['hermes-security', '/api/plugins/hermes-security/health'],
        ['obsidian-memory', '/api/plugins/obsidian-memory/vaults'],
        ...manifests.map(m => [m.backendId, `/api/plugins/${m.backendId}${m.probe}`] as [string, string])
      ]
      // False means Hermes serves no such plugin (404 "Plugin not found": removed, switched off, or not loaded since it was
      // installed). A slow or failing route is still a mounted backend, and its tab shows that error itself.
      const settled = await Promise.all(probes.map(async ([id, path]) => {
        try { await hermesFetchJson(path, { timeoutMs: 8_000 }); return [id, true] as const } catch (err) {
          return [id, !/^404\b/.test(String((err as Error)?.message ?? err))] as const
        }
      }))
      return Object.fromEntries(settled)
    }, force === true)
  })
  ipcMain.handle('plugins:rest', async (event, pluginId: unknown, path: unknown, opts?: { method?: string; body?: unknown; timeoutMs?: number }) => {
    fromWindow(event)
    const id = String(pluginId ?? '')
    if (!ALLOWED_PLUGINS.has(id) && !dynamicManifests.has(id)) {
      await discoverPluginManifests().catch(() => [])
    }
    if (!ALLOWED_PLUGINS.has(id) && !dynamicManifests.has(id)) throw new Error(`plugin not allowed: ${id}`)
    const method = (opts?.method ?? 'GET').toUpperCase()
    const suffix = safePluginSuffix(path, id, method)
    return hermesFetchJson(`/api/plugins/${id}${suffix}`, {
      method: method as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
      ...(opts?.body !== undefined ? { body: opts.body } : {}),
      timeoutMs: typeof opts?.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) ? Math.min(60_000, Math.max(2_000, opts.timeoutMs)) : 20_000
    })
  })
}
