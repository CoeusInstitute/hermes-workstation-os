import { app, type BrowserWindow, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import { execFile } from 'node:child_process'
import { access, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { load as parseYaml } from 'js-yaml'
import upstream from '../../vendor/hermes-shared/UPSTREAM.json'
import { serialQueue } from '../shared/serial'
import { buildFields, cannotReset, decideAuxPinSync, filterWritableImport, getPath, isEnvName, isSecret, keyHint, keyValueProblem, mergeListEdit, pendingMemoryIds, pendingMemoryTarget, PROFILE_NAME_RE, resetPatch, resolveAuxPinOnly, restoreKeys, safeSegment, type SchemaField, serialize, type SettingField, storedKey, unsetArgv, writableKey } from '../shared/settings'
import { endpoint, hermesCheckout, hermesHome, installRoot } from './attach'
import { hermesFetchJson } from './hermesHttp'
import { clearModelLabKeyCache } from './modelLab'
import { opsPulse } from './opsPulse'
import { profileName } from './streamdeck'
import { clearSpokenClipCache } from './voice'

/**
 * Hermes settings for the window — backed by the exact same local Hermes HTTP API native Hermes Desktop uses
 * (`/api/config`, `/api/env`, `/api/model/*`, `/api/delegation/*`, `/api/providers/*`, `/api/memory*`, `/api/curator*`,
 * `/api/sessions?archived=only`, and read-only `/api/tools/toolsets/{stt,tts}/config` + `/api/audio/voice-live/status`), authenticated through main's single-use gateway ticket service (`hermesHttp.ts`).
 *
 * Credentials stay masked: `/api/env/reveal` is never exposed. Unsetting a single key uses `cli.exec` (`config unset --`)
 * through the same serial queue so explicit keys can be cleanly removed back to Hermes's default.
 */

interface Gateway { request(method: string, params?: Record<string, unknown>): Promise<unknown> }

const home = hermesHome
let fields: SettingField[] = []
const oneAtATime = serialQueue()
let described: { from: string; schema: Record<string, SchemaField>; defaults: unknown } | null = null
const execFileAsync = promisify(execFile)
let voiceEnginesCache: { at: number; data: { localPackages: Record<string, boolean>; cudaDevices: number; checked: boolean } } | null = null
let elevenlabsVoicesCache: { at: number; data: { available: boolean; voices: Array<{ voice_id: string; name: string; label: string }>; error?: string } } | null = null

/** Clears cached gateway schema/defaults and voice probes so a restarted gateway is read fresh. */
export function invalidateSettingsCaches(): void {
  described = null
  voiceEnginesCache = null
  elevenlabsVoicesCache = null
  clearSpokenClipCache()
}

const VOICE_PROBE_PY = [
  'import ctypes, importlib.util, json, os, sys',
  'repo = sys.argv[1] if len(sys.argv) > 1 else ""',
  'if repo and repo not in sys.path: sys.path.insert(0, repo)',
  'try:\n import hermes_bootstrap\nexcept Exception:\n pass',
  'pkgs = ["faster_whisper", "edge_tts", "piper", "kittentts", "neutts"]',
  'out = {"localPackages": {p: importlib.util.find_spec(p) is not None for p in pkgs}, "cudaDevices": 0, "checked": True}',
  'try:',
  ' import ctranslate2',
  ' count = int(ctranslate2.get_cuda_device_count())',
  ' if count > 0 and os.name == "nt": ctypes.WinDLL("cublas64_12.dll")',
  ' out["cudaDevices"] = count',
  'except Exception:',
  ' out["cudaDevices"] = 0',
  'print(json.dumps(out))'
].join('\n')

/** Picks Hermes's live PM-managed Python (e.g. `tools/python-3.14.../python.exe`) before legacy `hermes-agent/venv`. */
async function resolveHermesPython(hermesRoot: string): Promise<string> {
  const isWin = process.platform === 'win32'
  const toolsDir = join(hermesRoot, 'tools')
  try {
    const entries = (await readdir(toolsDir)).filter(n => n.startsWith('python-')).sort().reverse()
    for (const dir of entries) {
      const candidate = join(toolsDir, dir, isWin ? 'python.exe' : join('bin', 'python3'))
      try { await access(candidate); return candidate } catch { /* try next */ }
    }
  } catch { /* no tools dir */ }
  return join(hermesCheckout(hermesRoot), 'venv', isWin ? 'Scripts' : 'bin', isWin ? 'python.exe' : 'python')
}

/** Probes Hermes's active Python dependency environment once (cached 60 s) so local STT/TTS options report real install status. */
async function probeLocalEngines(force = false): Promise<{ localPackages: Record<string, boolean>; cudaDevices: number; checked: boolean }> {
  if (!force && voiceEnginesCache && Date.now() - voiceEnginesCache.at < 60_000) return voiceEnginesCache.data
  const hermesRoot = installRoot(home())
  const py = await resolveHermesPython(hermesRoot)
  const repo = hermesCheckout(hermesRoot)
  const cleanEnv: NodeJS.ProcessEnv = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }
  delete cleanEnv.PYTHONPATH
  try {
    const { stdout } = await execFileAsync(py, ['-c', VOICE_PROBE_PY, repo], { timeout: 8_000, windowsHide: true, env: cleanEnv })
    const line = stdout.trim().split('\n').reverse().find(l => l.trim().startsWith('{')) ?? '{}'
    const parsed = JSON.parse(line)
    const data = {
      localPackages: typeof parsed?.localPackages === 'object' && parsed.localPackages ? parsed.localPackages : {},
      cudaDevices: Number(parsed?.cudaDevices) || 0,
      checked: Boolean(parsed?.checked)
    }
    voiceEnginesCache = { at: Date.now(), data }
    return data
  } catch {
    return { localPackages: {}, cudaDevices: 0, checked: false }
  }
}

type RowStatus = { status: string; notEntitled?: boolean }

/** Hermes's own readiness of each STT/TTS picker row (the rows `hermes tools` and native Desktop show), keyed by the value
 *  written to `<kind>.provider` (`nous` for the managed row), plus what an unset stt.provider runs now. Statuses only. */
async function providerRows(kind: 'stt' | 'tts'): Promise<{ auto?: string; rows: Record<string, RowStatus> }> {
  const raw = await hermesFetchJson<{ providers?: Array<Record<string, unknown>>; stt_auto_provider?: unknown }>(`/api/tools/toolsets/${kind}/config`, { timeoutMs: 15_000 })
  const rows: Record<string, RowStatus> = {}
  for (const row of Array.isArray(raw?.providers) ? raw.providers : []) {
    const value = row?.managed_nous_feature ? 'nous' : row?.[`${kind}_provider`]
    if (typeof value !== 'string' || !value || value in rows) continue
    rows[value] = { status: String(row.status ?? 'ready'), ...(row.auth_detail === 'not_entitled' ? { notEntitled: true } : {}) }
  }
  return { rows, ...(typeof raw?.stt_auto_provider === 'string' ? { auto: raw.stt_auto_provider } : {}) }
}

/** What native Desktop's call button starts and each live engine's readiness (`/api/audio/voice-live/status`, non-secret). */
async function liveVoiceStatus(): Promise<{ selected: string; mode: string; available: boolean; engines: Record<string, { available: boolean; reason?: string }> }> {
  const raw = await hermesFetchJson<{ selected?: unknown; mode?: unknown; available?: unknown; engines?: Record<string, { available?: unknown; reason?: unknown }> }>('/api/audio/voice-live/status', { timeoutMs: 15_000 })
  const engines: Record<string, { available: boolean; reason?: string }> = {}
  for (const [mode, e] of Object.entries(raw?.engines && typeof raw.engines === 'object' ? raw.engines : {})) {
    engines[mode] = { available: e?.available === true, ...(typeof e?.reason === 'string' ? { reason: e.reason } : {}) }
  }
  return { selected: String(raw?.selected ?? ''), mode: String(raw?.mode ?? ''), available: raw?.available === true, engines }
}

/** Local engine probe (cached) plus Hermes's live readiness (fresh each call, so a saved key or a sign-in shows at once).
 *  A part that does not answer is left out; the window then falls back to the `.env` and package checks. */
async function probeVoiceEngines(force = false) {
  const optional = <T>(p: Promise<T>) => p.catch(() => undefined)
  const [local, stt, tts, live] = await Promise.all([probeLocalEngines(force), optional(providerRows('stt')), optional(providerRows('tts')), optional(liveVoiceStatus())])
  return { ...local, ...(stt ? { stt } : {}), ...(tts ? { tts: { rows: tts.rows } } : {}), ...(live ? { live } : {}) }
}

/** Fetches the user's live ElevenLabs voices through Hermes's server-side `/api/audio/elevenlabs/voices` route (keys stay in Hermes). */
async function fetchElevenlabsVoices(force = false): Promise<{ available: boolean; voices: Array<{ voice_id: string; name: string; label: string }>; error?: string }> {
  if (!force && elevenlabsVoicesCache && Date.now() - elevenlabsVoicesCache.at < 60_000) return elevenlabsVoicesCache.data
  try {
    const raw = await hermesFetchJson<{ available?: boolean; voices?: Array<{ voice_id?: string; name?: string; label?: string }>; error?: string }>('/api/audio/elevenlabs/voices', { timeoutMs: 15_000 })
    const voices = Array.isArray(raw?.voices)
      ? raw.voices
        .filter((v): v is { voice_id: string; name?: string; label?: string } => Boolean(v && typeof v.voice_id === 'string' && v.voice_id.trim()))
        .map(v => ({ voice_id: v.voice_id.trim(), name: String(v.name || v.voice_id).trim(), label: String(v.label || v.name || v.voice_id).trim() }))
      : []
    const data = { available: raw?.available === true, voices, ...(typeof raw?.error === 'string' ? { error: raw.error } : {}) }
    elevenlabsVoicesCache = { at: Date.now(), data }
    return data
  } catch {
    return { available: false, voices: [] }
  }
}

async function publicJson(path: string): Promise<any> {
  if (!endpoint.apiOrigin) throw new Error('the gateway has not answered yet')
  const reply = await fetch(`${endpoint.apiOrigin}${path}`, { signal: AbortSignal.timeout(15_000) })
  if (!reply.ok) throw new Error(`Hermes answered ${reply.status} for ${path}`)
  return reply.json()
}

const plain = (output: string) => output.replace(/\x1b\[[0-9;]*m/g, '').split('\n').map(line => line.trimEnd()).filter(line => line.trim()).join('\n')
const lastLine = (output: string) => plain(output).split('\n').pop() ?? ''

async function hermes(gw: Gateway, argv: string[], timeout = 120): Promise<string> {
  const out = await gw.request('cli.exec', { argv, timeout }) as { blocked?: boolean; code?: number; output?: string; hint?: string }
  if (out.blocked) throw new Error(out.hint || 'Hermes does not run that command here')
  const output = String(out.output ?? '')
  if (out.code !== 0) throw new Error(lastLine(output) || `Hermes exited with code ${out.code}`)
  return output
}

function buildPartialPatch(key: string, value: unknown): Record<string, unknown> {
  const parts = key.split('.')
  const root: Record<string, unknown> = {}
  let at: Record<string, unknown> = root
  for (let i = 0; i < parts.length - 1; i += 1) {
    const next: Record<string, unknown> = {}
    at[parts[i]] = next
    at = next
  }
  at[parts[parts.length - 1]] = value
  return root
}

export async function readStoredConfig(): Promise<Record<string, unknown>> {
  const file = join(home(), 'config.yaml')
  // A new Hermes has no config.yaml until something is saved: everything stands at its default.
  const text = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return ''; throw error })
  const raw = parseYaml(text) ?? {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${file} is not a settings document`)
  return raw as Record<string, unknown>
}

async function load(force = false): Promise<{ fields: SettingField[]; note?: string }> {
  if (!endpoint.apiOrigin) throw new Error('the Hermes gateway is not connected yet')
  let stored: Record<string, unknown>
  try { stored = await readStoredConfig() } catch (error) {
    throw new Error(`config.yaml could not be read: ${String((error as Error)?.message ?? error).split('\n')[0]}`)
  }
  const from = `${endpoint.apiOrigin}|${endpoint.codeSha}|${endpoint.instanceId}`
  let note: string | undefined
  if (force || described?.from !== from) {
    const [schema, defaults] = await Promise.allSettled([publicJson('/api/config/schema'), publicJson('/api/config/defaults')])
    const fresh = {
      from,
      schema: (schema.status === 'fulfilled' ? schema.value?.fields ?? {} : {}) as Record<string, SchemaField>,
      defaults: defaults.status === 'fulfilled' ? defaults.value : {}
    }
    note = schema.status !== 'fulfilled'
      ? `Hermes's settings schema did not load (${String((schema.reason as Error)?.message ?? schema.reason)}). Showing stored values only.`
      : defaults.status !== 'fulfilled'
        ? "Hermes's defaults did not load, so nothing is marked as changed."
        : undefined
    described = note ? null : fresh
    fields = buildFields(fresh.schema, fresh.defaults, stored)
  } else {
    fields = buildFields(described.schema, described.defaults, stored)
  }
  opsPulse.setSttModel(String(fields.find(f => f.key === 'stt.local.model')?.value ?? ''))
  return { fields, ...(note ? { note } : {}) }
}

async function envCatalog(): Promise<Record<string, Record<string, unknown>>> {
  const raw = await hermesFetchJson<Record<string, Record<string, unknown>>>('/api/env')
  if (!raw || typeof raw !== 'object') return {}
  // Hermes sends head4...tail4 of a key; the window gets its last four characters at most.
  for (const info of Object.values(raw)) if (info && typeof info === 'object') info.redacted_value = keyHint(info.redacted_value)
  return raw
}

/** Strips any secret values from an exported config tree before returning it to the window (A15). */
function redactConfigTree(value: unknown, prefix = ''): unknown {
  if (Array.isArray(value)) return value.map(item => redactConfigTree(item, prefix))
  if (!value || typeof value !== 'object') return isSecret(prefix, value) ? '[REDACTED]' : value
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    out[k] = redactConfigTree(v, key)
  }
  return out
}

/** Reads whether `auxiliary.<task>.extra_body.provider.only` is currently pinned in config.yaml. */
function hasAuxPin(stored: Record<string, unknown>, task: string): boolean {
  const aux = (stored.auxiliary as Record<string, any> | undefined)?.[task]
  return Array.isArray(aux?.extra_body?.provider?.only) && aux.extra_body.provider.only.length > 0
}

/** Keeps `auxiliary.<task>.extra_body.provider.only` aligned when an aux model or provider changes, preventing 404 pin mismatches and stripping OpenRouter pins on non-OpenRouter providers. */
async function syncAuxPinAfterModelChange(gw: Gateway, task: string, model?: string): Promise<void> {
  const stored = await readStoredConfig().catch(() => ({} as Record<string, unknown>))
  const decision = decideAuxPinSync(stored, task, model)
  if (decision.action === 'set') {
    await hermesFetchJson('/api/config', { method: 'PUT', body: { config: { auxiliary: { [task]: { extra_body: { provider: { only: decision.only } } } } } } })
  } else if (decision.action === 'unset') {
    await hermes(gw, unsetArgv(`auxiliary.${task}.extra_body`)).catch(() => {})
  }
}

/** The model/provider change is already stored when this runs: a failure to align the pin is a note, never "not saved". */
async function syncAuxPinNote(gw: Gateway, key: string, value: string): Promise<string | undefined> {
  const auxMatch = /^auxiliary\.([^.]+)\.(model|provider)$/.exec(key)
  if (!auxMatch) return undefined
  try { await syncAuxPinAfterModelChange(gw, auxMatch[1], auxMatch[2] === 'model' ? value : undefined) } catch (error) {
    return `The setting was saved, but its provider pin could not be updated: ${String((error as Error)?.message ?? error).split('\n')[0]}`
  }
  return undefined
}

export function registerSettingsIpc(ipcMain: IpcMain, gw: Gateway, getWindow?: () => BrowserWindow | null): void {
  const fromWindow = (event: IpcMainInvokeEvent) => {
    if (!getWindow) return
    const win = getWindow()
    if (!win || win.isDestroyed() || event.sender !== win.webContents) throw new Error('settings actions are for the workstation window only')
  }
  ipcMain.handle('settings:load', (event, force: unknown) => { fromWindow(event); return load(force === true) })

  // Instant write via Hermes's own `PUT /api/config` (runs under CONFIG_MUTATION_LOCK and deep-merges).
  ipcMain.handle('settings:set', (event, key: unknown, sent: unknown) => {
    fromWindow(event)
    return oneAtATime(async () => {
      if (typeof key !== 'string' || !writableKey(key, fields)) throw new Error('that setting cannot be changed from this window')
      const field = fields.find(f => f.key === key)!
      const storedBefore = await readStoredConfig()
      let value = sent && typeof sent === 'object' ? restoreKeys(sent, getPath(storedBefore, storedKey(key))) : sent
      if (field.type === 'list') value = mergeListEdit(field.value, value, getPath(storedBefore, storedKey(key)))
      // Validate the typed value through serialize before sending to the backend.
      serialize(field.type, value)
      // Hermes checks that the provider is ready before it stores a memory provider; the config route does not.
      if (key === 'memory.provider') await hermesFetchJson('/api/memory/provider', { method: 'PUT', body: { provider: value } })
      else await hermesFetchJson('/api/config', { method: 'PUT', body: { config: buildPartialPatch(key, value) } })
      if (key.startsWith('tts.')) clearSpokenClipCache()
      const note = await syncAuxPinNote(gw, key, typeof value === 'string' ? value : '')
      const out = await load()
      return note ? { ...out, note } : out
    })
  })

  ipcMain.handle('settings:reset', (event, key: unknown) => {
    fromWindow(event)
    return oneAtATime(async () => {
      if (typeof key !== 'string' || !writableKey(key, fields)) throw new Error('that setting cannot be changed from this window')
      // `config unset` of a section deletes everything under it (`model` takes the provider and endpoint with it).
      if (cannotReset(key, fields)) throw new Error('that setting holds other settings and cannot be reset in one step')
      await hermes(gw, unsetArgv(storedKey(key)))
      if (key.startsWith('tts.')) clearSpokenClipCache()
      const note = await syncAuxPinNote(gw, key, '')
      const out = await load()
      return note ? { ...out, note } : out
    })
  })

  ipcMain.handle('settings:export', async event => {
    fromWindow(event)
    const raw = await hermesFetchJson('/api/config')
    return redactConfigTree(raw)
  })
  ipcMain.handle('settings:import', (event, config: unknown) => {
    fromWindow(event)
    return oneAtATime(async () => {
      if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('config import must be a JSON object')
      if (!fields.length) await load()
      const { safe, skipped } = filterWritableImport(config as Record<string, unknown>, fields)
      if (!Object.keys(safe).length) throw new Error(skipped ? `no usable settings found in the imported file (${skipped} had the wrong type or a key the file does not contain)` : 'no writable settings found in the imported file')
      await hermesFetchJson('/api/config', { method: 'PUT', body: { config: safe } })
      clearSpokenClipCache()
      const out = await load(true)
      return skipped ? { ...out, note: `${skipped} imported value${skipped === 1 ? ' was' : 's were'} skipped: the wrong type for the setting, or a key the exported file does not contain.` } : out
    })
  })
  ipcMain.handle('settings:reset-all', event => {
    fromWindow(event)
    return oneAtATime(async () => {
      if (!fields.length) await load()
      const safe = resetPatch(await publicJson('/api/config/defaults'), fields)
      if (!Object.keys(safe).length) throw new Error('no settings to reset')
      await hermesFetchJson('/api/config', { method: 'PUT', body: { config: safe } })
      clearSpokenClipCache()
      return load(true)
    })
  })

  // Full Desktop-parity env var catalog & mutations (masked only; /api/env/reveal is never exposed).
  ipcMain.handle('settings:env-list', event => { fromWindow(event); return envCatalog() })
  ipcMain.handle('settings:voice-engines', (event, force: unknown) => { fromWindow(event); return probeVoiceEngines(force === true) })
  // Hermes's own list of the browsers and profiles real-profile browsing can use: read-only, no credential in it.
  ipcMain.handle('settings:real-profile', event => { fromWindow(event); return hermesFetchJson('/api/tools/browser/real-profile', { timeoutMs: 15_000 }) })
  ipcMain.handle('settings:elevenlabs-voices', (event, force: unknown) => { fromWindow(event); return fetchElevenlabsVoices(force === true) })
  ipcMain.handle('settings:env-set', (event, name: unknown, value: unknown, providerSetup?: unknown) => {
    fromWindow(event)
    return oneAtATime(async () => {
      if (typeof name !== 'string' || !isEnvName(name)) throw new Error('invalid environment variable name')
      const problem = keyValueProblem(value)
      if (problem) throw new Error(problem)
      const text = (value as string).trim()
      try {
        await hermesFetchJson('/api/env', { method: 'PUT', body: { key: name, value: text, ...(providerSetup === true ? { provider_setup: true } : {}) } })
      } catch (error) {
        const msg = String((error as Error)?.message ?? error)
        throw new Error(text ? msg.split(text).join('•••') : msg)
      }
      if (name === 'ELEVENLABS_API_KEY') elevenlabsVoicesCache = null
      if (name === 'OPENROUTER_API_KEY') clearModelLabKeyCache()
      return envCatalog()
    })
  })
  ipcMain.handle('settings:env-delete', (event, name: unknown) => {
    fromWindow(event)
    return oneAtATime(async () => {
      if (typeof name !== 'string' || !isEnvName(name)) throw new Error('invalid environment variable name')
      await hermesFetchJson('/api/env', { method: 'DELETE', body: { key: name } })
      if (name === 'ELEVENLABS_API_KEY') elevenlabsVoicesCache = null
      if (name === 'OPENROUTER_API_KEY') clearModelLabKeyCache()
      return envCatalog()
    })
  })
  ipcMain.handle('settings:provider-validate', async (event, key: unknown, value: unknown, apiKey?: unknown) => {
    fromWindow(event)
    if (typeof key !== 'string' || !isEnvName(key)) throw new Error('invalid credential key')
    const valStr = String(value ?? '')
    const keyStr = String(apiKey ?? '')
    try {
      return await hermesFetchJson('/api/providers/validate', { method: 'POST', body: { key, value: valStr, api_key: keyStr }, timeoutMs: 30_000 })
    } catch (error) {
      let msg = String((error as Error)?.message ?? error)
      for (const secret of [valStr.trim(), keyStr.trim()]) if (secret.length >= 6) msg = msg.split(secret).join('•••')
      throw new Error(msg)
    }
  })

  // Model routing: model assignment, MoA, delegation backends & editable routes
  ipcMain.handle('settings:model-set', (event, body: unknown) => { fromWindow(event); return oneAtATime(async () => {
    const res = await hermesFetchJson('/api/model/set', { method: 'POST', body: body ?? {} })
    await load()
    return res
  }) })
  ipcMain.handle('settings:moa-get', event => { fromWindow(event); return hermesFetchJson('/api/model/moa') })
  ipcMain.handle('settings:moa-save', (event, body: unknown) => { fromWindow(event); return oneAtATime(async () => {
    const res = await hermesFetchJson('/api/model/moa', { method: 'PUT', body: body ?? {} })
    const b = (body ?? {}) as { reference_models?: unknown; aggregator?: unknown }
    const stored = await readStoredConfig().catch(() => ({} as Record<string, unknown>))
    const routingModels = (stored.provider_routing as Record<string, unknown> | undefined)?.models
    const patchAux: Record<string, unknown> = {}
    if (Array.isArray(b.reference_models) && hasAuxPin(stored, 'moa_reference')) {
      const union = [...new Set(b.reference_models.flatMap(m => (typeof m === 'string' ? (resolveAuxPinOnly(m, routingModels) ?? []) : [])))].sort()
      if (union.length) patchAux.moa_reference = { extra_body: { provider: { only: union } } }
    }
    if (typeof b.aggregator === 'string' && hasAuxPin(stored, 'moa_aggregator')) {
      const only = resolveAuxPinOnly(b.aggregator, routingModels)
      if (only) patchAux.moa_aggregator = { extra_body: { provider: { only } } }
    }
    if (Object.keys(patchAux).length) {
      await hermesFetchJson('/api/config', { method: 'PUT', body: { config: { auxiliary: patchAux } } }).catch(() => {})
    }
    await load()
    return res
  }) })
  // Hermes shows the first and last four characters of a route's key; the window needs neither. Its `«redacted` mark is what keeps the stored key on a save.
  const withoutKeys = (out: any): any => {
    for (const route of Array.isArray(out?.model_map?.options) ? out.model_map.options : []) if (route?.api_key) route.api_key = '«redacted»'
    return out
  }
  ipcMain.handle('settings:delegation-get', async event => { fromWindow(event); return withoutKeys(await hermesFetchJson('/api/delegation/routing')) })
  ipcMain.handle('settings:delegation-backend', (event, backend: unknown) => { fromWindow(event); return oneAtATime(async () => {
    const res = await hermesFetchJson('/api/delegation/backend', { method: 'PUT', body: { backend: String(backend ?? 'default') } })
    await load()
    return res
  }) })
  ipcMain.handle('settings:delegation-model-map', (event, routes: unknown) => { fromWindow(event); return oneAtATime(async () => {
    const res = await hermesFetchJson('/api/delegation/backends/model_map', { method: 'PUT', body: routes ?? {} })
    await load()
    return withoutKeys(res)
  }) })

  // Providers: OAuth accounts & Custom Endpoints
  ipcMain.handle('settings:oauth-list', async event => {
    fromWindow(event)
    const list = await hermesFetchJson<{ providers?: Array<{ status?: { token_preview?: unknown } }> }>('/api/providers/oauth')
    // Hermes previews a token by its last six characters; the window gets four at most (a `<placeholder>` is not a token).
    for (const p of Array.isArray(list?.providers) ? list.providers : []) {
      const s = p?.status
      if (s && typeof s.token_preview === 'string' && !/^<.*>$/.test(s.token_preview)) s.token_preview = s.token_preview ? `…${s.token_preview.slice(-4)}` : ''
    }
    return list
  })
  ipcMain.handle('settings:oauth-disconnect', (event, providerId: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/providers/oauth/${safeSegment(providerId)}`, { method: 'DELETE' })
  })
  ipcMain.handle('settings:custom-endpoints-list', async event => {
    fromWindow(event)
    const list = await hermesFetchJson<{ endpoints?: Array<Record<string, unknown>> }>('/api/providers/custom-endpoints')
    // Hermes previews a stored key as head4...tail4; the window gets its last four characters at most.
    for (const ep of Array.isArray(list?.endpoints) ? list.endpoints : []) if (ep && 'api_key_preview' in ep) ep.api_key_preview = keyHint(ep.api_key_preview)
    return list
  })
  ipcMain.handle('settings:custom-endpoints-save', (event, ep: unknown) => {
    fromWindow(event)
    return hermesFetchJson('/api/providers/custom-endpoints', { method: 'POST', body: ep ?? {} })
  })
  ipcMain.handle('settings:custom-endpoints-validate', (event, ep: unknown) => {
    fromWindow(event)
    return hermesFetchJson('/api/providers/custom-endpoints/validate', { method: 'POST', body: ep ?? {}, timeoutMs: 30_000 })
  })
  ipcMain.handle('settings:custom-endpoints-activate', (event, id: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/providers/custom-endpoints/${safeSegment(id)}/activate`, { method: 'POST' })
  })
  ipcMain.handle('settings:custom-endpoints-delete', (event, id: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/providers/custom-endpoints/${safeSegment(id)}`, { method: 'DELETE' })
  })

  // Memory providers & Skill Curator
  ipcMain.handle('settings:memory-status', event => { fromWindow(event); return hermesFetchJson('/api/memory') })
  ipcMain.handle('settings:memory-provider-get', (event, provider: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/memory/providers/${safeSegment(provider)}/config?surface=declared`)
  })
  ipcMain.handle('settings:memory-provider-save', (event, provider: unknown, values: unknown) => {
    fromWindow(event)
    return hermesFetchJson(`/api/memory/providers/${safeSegment(provider)}/config?surface=declared`, { method: 'PUT', body: { values: values ?? {} } })
  })
  ipcMain.handle('settings:curator-get', event => { fromWindow(event); return hermesFetchJson('/api/curator') })
  ipcMain.handle('settings:curator-pause', (event, paused: unknown) => {
    fromWindow(event)
    return hermesFetchJson('/api/curator/paused', { method: 'PUT', body: { paused: paused === true } })
  })
  ipcMain.handle('settings:curator-run', event => { fromWindow(event); return hermesFetchJson('/api/curator/run', { method: 'POST', body: {} }) })

  // Pending memory writes waiting for approval
  ipcMain.handle('settings:memory-pending', event => { fromWindow(event); return hermesFetchJson('/api/memory/pending') })
  ipcMain.handle('settings:memory-pending-approve', (event, id: unknown, ids?: unknown) => {
    fromWindow(event)
    const target = pendingMemoryTarget(id)
    const body = ids === undefined ? undefined : { ids: pendingMemoryIds(ids) }
    return hermesFetchJson(`/api/memory/pending/${target}/approve`, { method: 'POST', ...(body ? { body } : {}), timeoutMs: 30_000 })
  })
  ipcMain.handle('settings:memory-pending-discard', (event, id: unknown, ids?: unknown) => {
    fromWindow(event)
    const target = pendingMemoryTarget(id)
    const body = ids === undefined ? undefined : { ids: pendingMemoryIds(ids) }
    return hermesFetchJson(`/api/memory/pending/${target}/discard`, { method: 'POST', ...(body ? { body } : {}), timeoutMs: 30_000 })
  })

  // Hermes's route for this takes no desktop ticket in any version, so it is the command that route mirrors.
  ipcMain.handle('ops:profile-activate', async (event, name: unknown) => {
    fromWindow(event)
    const target = typeof name === 'string' ? name.trim() : ''
    if (!PROFILE_NAME_RE.test(target)) throw new Error('that is not a profile name')
    await hermes(gw, ['profile', 'use', target])
    opsPulse.invalidate()
    return { ok: true, active: target }
  })

  // Archived sessions
  ipcMain.handle('settings:sessions-archived', event => { fromWindow(event); return hermesFetchJson('/api/sessions?limit=100&offset=0&archived=only') })
  // Empty-session clean-up: the window names no path and passes no argument.
  ipcMain.handle('settings:sessions-empty-count', event => {
    fromWindow(event)
    return hermesFetchJson(`/api/sessions/empty/count?profile=${encodeURIComponent(profileName(hermesHome()))}`)
  })
  ipcMain.handle('settings:sessions-empty-delete', event => {
    fromWindow(event)
    return hermesFetchJson('/api/sessions/empty', { method: 'DELETE', timeoutMs: 60_000 })
  })

  ipcMain.handle('about:info', event => {
    fromWindow(event)
    return {
      version: app.getVersion(), packaged: app.isPackaged, electron: process.versions.electron, chrome: process.versions.chrome,
      gatewaySha: endpoint.codeSha, clientSha: upstream.sha, clientSyncedAt: upstream.syncedAt, home: home(), profile: app.getPath('userData')
    }
  })
}
