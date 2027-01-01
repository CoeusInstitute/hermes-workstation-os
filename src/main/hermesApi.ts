import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import { copyFile, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import {
  type ArtifactMessageRow, type ArtifactRecord, type ArtifactSessionSummary, collectArtifactsForSession
} from '../shared/artifacts'
import { compileManifestRoutePattern, type DynamicPluginTabManifest, parsePluginTabManifest } from '../shared/pluginManifest'
import { hermesHome } from './attach'
import { assertSafeLocalPath } from './files'
import { hermesFetchJson } from './hermesHttp'
import { makeWay, pickSave } from './picker'
import { opsPulse } from './opsPulse'
import { catalogArt, trimCatalog } from '../shared/pluginOutcome'
import { PROFILE_NAME_RE, safeSegment } from '../shared/settings'
import type { OlderSessionRow, SessionHit } from '../shared/types'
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

/** The real path of a backup Hermes made: a zip directly in its `backups` folder, and nothing else on the disk. */
export async function backupArchive(raw: unknown, root = join(hermesHome(), 'backups')): Promise<string> {
  const file = typeof raw === 'string' && raw.trim() ? await realpath(raw.trim()).catch(() => null) : null
  if (!file) throw new Error('The backup is not there yet. Hermes may still be writing it.')
  if (dirname(file).toLowerCase() !== (await realpath(root)).toLowerCase() || extname(file).toLowerCase() !== '.zip') throw new Error('that is not a Hermes backup')
  return file
}

/** Only `include` / `exclude` tool-name lists reach Hermes; a present key of the wrong shape is refused, never treated as clear-all. */
export function mcpToolsBody(raw: unknown): { include?: string[]; exclude?: string[] } {
  const b = (raw ?? {}) as Record<string, unknown>
  const out: { include?: string[]; exclude?: string[] } = {}
  for (const key of ['include', 'exclude'] as const) {
    if (b[key] === undefined) continue
    if (!Array.isArray(b[key]) || !(b[key] as unknown[]).every(v => typeof v === 'string')) throw new Error(`tools.${key} must be a list of tool names`)
    out[key] = b[key] as string[]
  }
  return out
}

/** The fields of Hermes's WebhookCreate the window's form sends; anything else is dropped. */
export function webhookCreateBody(raw: unknown): Record<string, unknown> {
  const b = (raw ?? {}) as Record<string, unknown>
  const out: Record<string, unknown> = {}
  if (typeof b.name === 'string' && b.name.trim()) out.name = b.name.trim()
  if (typeof b.description === 'string' && b.description.trim()) out.description = b.description.trim()
  if (typeof b.prompt === 'string' && b.prompt.trim()) out.prompt = b.prompt.trim()
  if (typeof b.deliver === 'string' && b.deliver.trim()) out.deliver = b.deliver.trim()
  if (typeof b.script === 'string' && b.script.trim()) out.script = b.script.trim()
  if (typeof b.signature === 'string' && ['generic', 'github', 'gitlab', 'linear'].includes(b.signature)) out.signature = b.signature
  if (typeof b.deliver_only === 'boolean') out.deliver_only = b.deliver_only
  for (const key of ['events', 'skills'] as const) {
    if (Array.isArray(b[key]) && (b[key] as unknown[]).every(v => typeof v === 'string')) {
      out[key] = (b[key] as string[]).map(v => v.trim()).filter(Boolean)
    }
  }
  if (!out.name) throw new Error('webhook name is required')
  return out
}

export function profileName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim() : ''
  if (!PROFILE_NAME_RE.test(name)) throw new Error('Use lowercase letters, digits, hyphens and underscores, up to 64 characters.')
  return name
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
  // Whether this gateway answers GET /api/mcp/servers/{name}/auth; null until the first probe learns it.
  let mcpAuthProbe: boolean | null = null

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
  ipcMain.handle('cap:skills-updates', async event => {
    fromWindow(event)
    // Read-only check of every skill source; the update-one route exists from installed's successor (Hermes 1.1.3+):
    // a GET on it answers 405 there and 404 on an older gateway, so the single-skill button is offered only when it can work.
    const [data, canUpdateOne] = await Promise.all([
      hermesFetchJson<Record<string, unknown>>('/api/skills/hub/updates', { timeoutMs: 45_000 }),
      hermesFetchJson('/api/skills/hub/update-one', { timeoutMs: 5_000 }).then(() => true).catch(err => /^405\b/.test(String((err as Error)?.message ?? err)))
    ])
    return { ...data, canUpdateOne }
  })
  ipcMain.handle('cap:skills-update-one', (event, name: unknown) => {
    fromWindow(event)
    const skill = String(name ?? '').trim()
    if (!skill || skill.length > 128) throw new Error('invalid skill name')
    return hermesFetchJson('/api/skills/hub/update-one', { method: 'POST', body: { name: skill }, timeoutMs: 45_000 })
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
  ipcMain.handle('cap:mcp-list', async event => {
    fromWindow(event)
    const list = await hermesFetchJson<{ servers?: Array<{ name: string; auth?: string | null; signed_in?: boolean }> }>('/api/mcp/servers')
    // Whether a sign-in is stored, for the servers that use one. Hermes 1.1.2 has no GET auth route (405): the state is
    // unknown, so `signed_in` stays absent and no Sign out is offered that could not work.
    if (mcpAuthProbe !== false) {
      await Promise.all((Array.isArray(list?.servers) ? list.servers : []).filter(s => s?.auth === 'oauth').map(async s => {
        try {
          const auth = await hermesFetchJson<{ stored?: boolean }>(`/api/mcp/servers/${safeMcpNamePath(s.name)}/auth`)
          s.signed_in = auth?.stored === true
          mcpAuthProbe = true
        } catch (err) {
          delete s.signed_in
          if (/^(404|405)\b/.test(String((err as Error)?.message ?? err))) mcpAuthProbe = false
        }
      }))
    }
    return list
  })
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
  ipcMain.handle('cap:mcp-sign-out', (event, name: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/mcp/servers/${safeMcpNamePath(name)}/sign-out`, { method: 'POST', body: {}, timeoutMs: 30_000 })
  })
  ipcMain.handle('cap:mcp-tools', (event, name: unknown, body: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/mcp/servers/${safeMcpNamePath(name)}/tools`, { method: 'PUT', body: mcpToolsBody(body), timeoutMs: 30_000 })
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
  ipcMain.handle('ops:profiles-list', async event => {
    fromWindow(event)
    // The list does not say which profile is the default for the next start: that is a read of its own.
    const [list, now] = await Promise.all([hermesFetchJson<Record<string, unknown>>('/api/profiles'), hermesFetchJson<{ active?: unknown }>('/api/profiles/active').catch(() => null)])
    return { ...list, ...(typeof now?.active === 'string' ? { active: now.active } : {}) }
  })
  ipcMain.handle('ops:profile-create', (event, body: unknown) => {
    fromWindow(event)
    const b = (body ?? {}) as Record<string, unknown>
    const name = profileName(b.name)
    const cloneFrom = typeof b.clone_from === 'string' ? profileName(b.clone_from) : null
    // Creating seeds skills and awaits the gateway: Hermes's own create timeout is 300 s.
    return hermesFetchJson('/api/profiles', {
      method: 'POST',
      body: cloneFrom ? { name, clone_from: cloneFrom } : { name },
      timeoutMs: 300_000
    }).finally(() => opsPulse.invalidate())
  })
  ipcMain.handle('ops:profile-rename', (event, name: unknown, newName: unknown) => {
    fromWindow(event)
    const from = profileName(name)
    const to = profileName(newName)
    if (from === to) throw new Error('the new name is the same as the old one')
    return hermesFetchJson(`/api/profiles/${safeSegment(from)}`, { method: 'PATCH', body: { new_name: to }, timeoutMs: 60_000 })
      .finally(() => opsPulse.invalidate())
  })
  ipcMain.handle('ops:profile-delete', (event, name: unknown) => {
    fromWindow(event)
    const target = profileName(name)
    if (target === 'default') throw new Error('The default profile cannot be deleted.')
    return hermesFetchJson(`/api/profiles/${safeSegment(target)}`, { method: 'DELETE', timeoutMs: 60_000 })
      .finally(() => opsPulse.invalidate())
  })
  ipcMain.handle('ops:messaging-platforms', async event => {
    fromWindow(event)
    // Never read a credential back: the window only needs whether a field is set and (for allowlists) Hermes's copy.
    const data = await hermesFetchJson<{ platforms?: Array<{ env_vars?: Array<Record<string, unknown>> }> }>('/api/messaging/platforms')
    for (const p of Array.isArray(data?.platforms) ? data.platforms : []) {
      if (Array.isArray(p.env_vars)) p.env_vars = p.env_vars.map(v => ({ ...v, value: null }))
    }
    return data
  })
  ipcMain.handle('ops:messaging-platform-save', (event, platformId: unknown, body: unknown) => {
    fromWindow(event)
    const id = safeSegment(platformId)
    const b = (body ?? {}) as Record<string, unknown>
    const out: Record<string, unknown> = {}
    if (typeof b.enabled === 'boolean') out.enabled = b.enabled
    if (b.env && typeof b.env === 'object' && !Array.isArray(b.env) && Object.values(b.env as Record<string, unknown>).every(v => typeof v === 'string')) {
      out.env = b.env
    }
    if (Array.isArray(b.clear_env) && b.clear_env.every(v => typeof v === 'string')) out.clear_env = b.clear_env
    return hermesFetchJson(`/api/messaging/platforms/${id}`, { method: 'PUT', body: out, timeoutMs: 30_000 })
  })
  ipcMain.handle('ops:messaging-platform-test', (event, platformId: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/messaging/platforms/${safeSegment(platformId)}/test`, { method: 'POST', body: {}, timeoutMs: 30_000 })
  })
  ipcMain.handle('ops:messaging-install', (event, name: unknown) => {
    fromWindow(event)
    // A catalog install clones a plugin and resolves its dependencies, like a plugin install.
    return hermesFetchJson(`/api/messaging/catalog/${safeSegment(name)}/install`, { method: 'POST', body: {}, timeoutMs: 330_000 })
  })
  ipcMain.handle('ops:pairing-list', event => { fromWindow(event); return hermesFetchJson('/api/pairing') })
  ipcMain.handle('ops:pairing-approve', (event, platform: unknown, requestId: unknown) => {
    fromWindow(event)
    const plat = String(platform ?? '').trim().toLowerCase()
    const rid = String(requestId ?? '').trim()
    if (!/^[a-z0-9_-]{1,64}$/.test(plat)) throw new Error('invalid pairing platform')
    if (!/^[0-9a-f]{16}$/i.test(rid)) throw new Error('invalid pairing request')
    return hermesFetchJson('/api/pairing/approve', { method: 'POST', body: { platform: plat, request_id: rid } })
  })
  ipcMain.handle('ops:pairing-revoke', (event, platform: unknown, userId: unknown) => {
    fromWindow(event)
    const plat = String(platform ?? '').trim().toLowerCase()
    const uid = String(userId ?? '').trim()
    if (!/^[a-z0-9_-]{1,64}$/.test(plat)) throw new Error('invalid pairing platform')
    if (!uid || uid.length > 200) throw new Error('invalid paired user')
    return hermesFetchJson('/api/pairing/revoke', { method: 'POST', body: { platform: plat, user_id: uid } })
  })
  ipcMain.handle('ops:webhooks-list', event => { fromWindow(event); return hermesFetchJson('/api/webhooks') })
  ipcMain.handle('ops:webhooks-enable', event => {
    fromWindow(event)
    return hermesFetchJson('/api/webhooks/enable', { method: 'POST', body: {}, timeoutMs: 30_000 })
  })
  ipcMain.handle('ops:webhooks-create', (event, body: unknown) => {
    fromWindow(event)
    // The answer carries the generated secret exactly once; main passes it straight to the window and never logs it.
    return hermesFetchJson('/api/webhooks', { method: 'POST', body: webhookCreateBody(body), timeoutMs: 30_000 })
  })
  ipcMain.handle('ops:webhooks-toggle', (event, name: unknown, enabled: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/webhooks/${safeSegment(name)}/enabled`, { method: 'PUT', body: { enabled: enabled === true } })
  })
  ipcMain.handle('ops:webhooks-delete', (event, name: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/webhooks/${safeSegment(name)}`, { method: 'DELETE' })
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
  ipcMain.handle('ops:backup-download', async (event, archive: unknown) => {
    fromWindow(event)
    // The archive is a file on this machine and can be far larger than what fits in memory, so it is copied, not downloaded.
    const source = await backupArchive(archive)
    const result = await pickSave(getWindow(), { title: 'Save a copy of the backup', defaultPath: basename(source), filters: [{ name: 'Zip archive', extensions: ['zip'] }] })
    if (result.canceled || !result.filePath) return null
    if (await realpath(result.filePath).then(to => to.toLowerCase() === source.toLowerCase(), () => false)) throw new Error('That is the backup itself. Choose another place for the copy.')
    if (result.replace) await makeWay(result.filePath)
    await copyFile(source, result.filePath)
    return result.filePath
  })

  // OAuth Provider Sign-In (device code / PKCE browser handoff)
  ipcMain.handle('settings:oauth-start', (event, providerId: unknown, account?: unknown) => {
    fromWindow(event)
    const label = typeof account === 'string' ? account.trim() : ''
    if (label && !/^[A-Za-z0-9._-]{1,64}$/.test(label)) throw new Error('invalid account name')
    return hermesFetchJson(`/api/providers/oauth/${safeSegment(providerId)}/start`, { method: 'POST', body: label ? { account: label } : {}, timeoutMs: 30_000 })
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
  ipcMain.handle('settings:oauth-accounts', (event, providerId: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/providers/oauth/${safeSegment(providerId)}/accounts`)
  })
  ipcMain.handle('settings:oauth-account-remove', (event, providerId: unknown, entryId: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/providers/oauth/${safeSegment(providerId)}/accounts/${safeSegment(entryId)}`, { method: 'DELETE', timeoutMs: 15_000 })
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

  // Older sessions past the first 200: Hermes's stored list route, mapped to the row shape the sidebar already holds.
  ipcMain.handle('sessions:older', async (event, offset: unknown): Promise<OlderSessionRow[]> => {
    fromWindow(event)
    const n = Number(offset)
    if (!Number.isInteger(n) || n < 0 || n > 100_000) throw new Error('that is not a session offset')
    const out = await hermesFetchJson<{ sessions?: Array<Record<string, any>> }>(`/api/sessions?limit=50&offset=${n}&order=recent&archived=exclude`, { timeoutMs: 20_000 })
    return (Array.isArray(out?.sessions) ? out.sessions : []).filter(r => typeof r?.id === 'string' && r.id).map(r => ({
      session_id: r.id as string, title: String(r.title ?? ''), source: String(r.source ?? ''),
      model: String(r.model ?? ''), message_count: Number(r.message_count ?? 0) || 0,
      started_at: Number(r.started_at ?? r.last_active ?? 0) || 0,
      ...(typeof r.last_active === 'number' ? { last_active_at: r.last_active } : {}),
      ...(typeof r.preview === 'string' && r.preview ? { preview: r.preview } : {}),
      ...(typeof r.cwd === 'string' && r.cwd ? { cwd: r.cwd } : {}),
      ...(r.pinned ? { pinned: true } : {}),
      ...(typeof r.unread === 'boolean' ? { unread: r.unread } : {}),
      ...(typeof r.last_read_at === 'number' || r.last_read_at === null ? { last_read_at: r.last_read_at } : {})
    }))
  })
}
