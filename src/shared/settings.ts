/** Hermes settings as the Workstation shows them: one flat list of fields built from Hermes's own schema, its defaults and
 *  what is stored in config.yaml. Pure: main supplies the three documents, the window only renders the result. */
import { explain, labelOf } from './help'

export { labelOf }

export type SettingType = 'string' | 'number' | 'boolean' | 'select' | 'list' | 'json'

export interface SchemaField { type?: string; description?: string; category?: string; options?: unknown[]; default?: unknown }

export interface SettingField {
  key: string
  type: SettingType
  description: string
  /** Hermes's own category for the field ("agent", "terminal"); "other" for a value Hermes has no schema entry for. */
  category: string
  options?: string[]
  /** The stored value, or Hermes's default when nothing is stored. Always empty for a secret: only `hasValue` says whether one is stored. */
  value: unknown
  fallback: unknown
  /** A value is stored in config.yaml and differs from Hermes's default. */
  changed: boolean
  /** A credential-like field: shown as set or not set, never editable here and never sent to the window. */
  secret: boolean
  hasValue: boolean
  /** Hermes publishes a schema entry for this key. */
  known: boolean
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A nested value by dotted path. */
export function getPath(doc: unknown, key: string): unknown {
  let at: unknown = doc
  for (const part of key.split('.')) {
    if (!isRecord(at)) return undefined
    at = at[part]
  }
  return at
}

/** Every leaf of a document as a dotted key. A list is one leaf; an empty mapping is not a setting. */
export function flatten(doc: unknown, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  if (!isRecord(doc)) return out
  for (const [name, value] of Object.entries(doc)) {
    const key = prefix ? `${prefix}.${name}` : name
    if (isRecord(value)) flatten(value, key, out)
    else out[key] = value
  }
  return out
}

// A credential by name: the leaf ENDS with the word. `max_tokens`, `redact_secrets` and `access_token_env` (the name of an
// environment variable) are settings, not credentials, and stay editable.
const SECRET_NAME = /(^|_)(api_?key|apikey|token|secret|password|passwd|password_hash|private_key|client_secret|bearer|authorization|credentials?)$/i
// Whole subtrees that carry credentials whatever the leaf is called: a server's environment, request headers.
const SECRET_SEGMENT = new Set(['env', 'headers'])
// A credential by shape, wherever it was pasted: a known key prefix, or a long mixed-case token with digits.
// The name of a model can look like such a token (Qwen3-Coder-480B-A35B-Instruct): there only a prefix counts.
const looksLikeCredential = (v: unknown, name = ''): boolean => typeof v === 'string' && (
  /^(sk-|sbp_|ghp_|gho_|github_pat_|xox[bap]-|AIza|eyJ[A-Za-z0-9_-]{10,}|Bearer\s)/.test(v) ||
  (!/^(model|name)$/i.test(name) && /^[A-Za-z0-9_\-.]{28,}$/.test(v) && /\d/.test(v) && /[a-z]/.test(v) && /[A-Z]/.test(v)))

/** True for a setting whose value must never reach the window. Only text can be a credential: a switch, a number or a
 *  choice never is, however it is named. Judged by name and by the value's own shape, so a key pasted into an unexpected
 *  setting is still withheld. */
export function isSecret(key: string, value: unknown): boolean {
  const texts = Array.isArray(value) ? value : [value]
  if (value !== undefined && value !== null && !texts.every(v => typeof v === 'string')) return false
  const parts = key.split('.')
  return SECRET_NAME.test(parts[parts.length - 1] ?? '') || parts.slice(0, -1).some(p => SECRET_SEGMENT.has(p.toLowerCase())) || texts.some(v => looksLikeCredential(v, parts[parts.length - 1]))
}

const KEPT = /^«stored key: (.+)»$/
/** A list of routes can hold keys. The window gets the place of each key instead of the key; `restoreKeys` puts it back when the list is saved,
 *  in the same field only (of any row): put anywhere else, it would come back to the window as plain text. */
export function maskKeys(value: unknown, key: string, at: string[] = []): unknown {
  if (Array.isArray(value)) return value.map((v, i) => maskKeys(v, key, [...at, String(i)]))
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskKeys(v, `${key}.${k}`, [...at, k])]))
  return at.length && typeof value === 'string' && value && isSecret(key, value) ? `«stored key: ${at.join('/')}»` : value
}
const fieldOf = (at: string[]): string => at.filter(part => !/^\d+$/.test(part)).join('/')
export function restoreKeys(value: unknown, stored: unknown, at: string[] = []): unknown {
  if (Array.isArray(value)) return value.map((v, i) => restoreKeys(v, stored, [...at, String(i)]))
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, restoreKeys(v, stored, [...at, k])]))
  const place = typeof value === 'string' ? KEPT.exec(value)?.[1] : undefined
  if (!place) return value
  if (fieldOf(place.split('/')) !== fieldOf(at)) throw new Error('a stored key can only stay in its own field. Type the key again where it should go')
  const found = place.split('/').reduce<unknown>((doc, part) => (doc && typeof doc === 'object' ? (doc as Record<string, unknown>)[part] : undefined), stored)
  if (typeof found !== 'string') throw new Error('a key in this list changed since it was loaded. Refresh the settings and try again')
  return found
}

const TYPES = new Set<SettingType>(['string', 'number', 'boolean', 'select', 'list'])

function typeOf(schema: SchemaField | undefined, value: unknown): SettingType {
  // The schema calls a few settings text that are stored as something else (delegation.fallback_providers is a list of
  // routes, updates.pre_update_backup a switch). Shown as text they read "[object Object]"; the stored shape wins.
  const shaped = schema?.type === 'string' && value !== null && value !== undefined && typeof value !== 'string'
  if (schema?.type && TYPES.has(schema.type as SettingType) && !shaped) return schema.type as SettingType
  if (typeof value === 'boolean') return 'boolean'
  if (typeof value === 'number') return 'number'
  if (Array.isArray(value)) return 'list'
  if (isRecord(value)) return 'json'
  return 'string'
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** `model` is a mapping on disk (`model.default`, `model.provider`) but one string in Hermes's schema and on its command
 *  line, which redirects a bare `model` to `model.default`. Read it the same way. */
const read = (doc: unknown, key: string): unknown => {
  const value = getPath(doc, key)
  if (key === 'model') return isRecord(value) ? value.default : value
  // `model_context_length` is Hermes's virtual row for `model.context_length`.
  return key === 'model_context_length' ? value ?? getPath(doc, 'model.context_length') : value
}

/** Where a row's value is really stored: the key `config unset` must be given. */
export const storedKey = (key: string): string => (key === 'model_context_length' ? 'model.context_length' : key)

/** A row that must not be reset by one click: `model` (Hermes deletes the whole `model:` block, provider and endpoint
 *  included) and any key that holds sub-keys (an unset would remove them all). */
export const cannotReset = (key: string, fields: Array<Pick<SettingField, 'key'>>): boolean =>
  key === 'model' || fields.some(f => f.key.startsWith(`${key}.`))

/** Settings Hermes documents, and its own Desktop shows, that its schema has no row for. Listed one by one, on evidence.
 *  Only described settings are editable here, so that a text box can never change an arbitrary stored value; this table
 *  is the single way past that rule, and a real schema row always wins over an entry here.
 *  - agent.reasoning_effort: on native Desktop's Model page beside the model and its context length; the choices are
 *    Hermes's ladder (agent/reasoning_effort.py) as the composer's thinking menu offers it, weakest first. */
export const PERSONALITY_CHOICES = [
  '', 'helpful', 'concise', 'technical', 'creative', 'teacher', 'kawaii', 'catgirl',
  'pirate', 'shakespeare', 'surfer', 'noir', 'uwu', 'philosopher', 'hype'
] as const

export const EXTRA_FIELDS: Record<string, SchemaField> = {
  'agent.reasoning_effort': {
    type: 'select', category: 'agent', options: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    description: 'How hard the main agent thinks by default. A session can still be given its own level in the message field.'
  },
  // Hermes seeds no stt.provider (unset = automatic), so its schema row exists only once one is stored. `nous` is the
  // managed Nous Subscription row (`hermes tools`, native Desktop's picker); the rest mirror BUILTIN_STT_LABELS.
  'stt.provider': {
    type: 'select', category: 'stt', options: ['local', 'groq', 'openai', 'nous', 'mistral', 'xai', 'elevenlabs', 'deepinfra', 'gemini'],
    description: 'Speech-to-text backend used when transcribing recorded voice input. Unset is automatic: the Nous Subscription when this profile is signed in to an entitled Nous account, else the local on-device engine. An API key alone never selects a paid service.'
  },
  // Documented runtime voice provider keys read by Hermes (`speech/synthesis/providers.py`, `openai_compatible.py`, `speech/transcription/cloud.py` incl. `_transcribe_gemini`'s base_url, `docs/user-guide/features/tts.md`) that `/api/config/schema` omits.
  'tts.speed': { type: 'number', category: 'tts', description: 'Global speech playback speed multiplier (default 1.0). Provider-specific speed overrides this.' },
  'tts.edge.speed': { type: 'number', category: 'tts', description: 'Edge TTS speed multiplier (1.0 = normal; converted to +/-% rate).' },
  'tts.gemini.base_url': { type: 'string', category: 'tts', description: 'Optional Gemini API base URL override (default https://generativelanguage.googleapis.com/v1beta).' },
  'tts.openai.base_url': { type: 'string', category: 'tts', description: 'Optional OpenAI-compatible TTS endpoint URL override (e.g. local Kokoro/Speaches server).' },
  'tts.openai.speed': { type: 'number', category: 'tts', description: 'OpenAI TTS speed multiplier (0.25 to 4.0, default 1.0).' },
  'tts.openai.language': { type: 'string', category: 'tts', description: 'Optional lang_code forwarded to OpenAI-compatible TTS servers (leave empty for official OpenAI API).' },
  'tts.elevenlabs.base_url': { type: 'string', category: 'tts', description: 'Optional ElevenLabs API base URL override.' },
  'tts.elevenlabs.stability': { type: 'number', category: 'tts', default: 0.5, description: 'Voice consistency vs expressiveness (0% = more expressive, 100% = more consistent; default 50%).' },
  'tts.elevenlabs.similarity_boost': { type: 'number', category: 'tts', default: 0.75, description: 'How closely synthesis tracks the target speaker voice (0% to 100%; default 75%).' },
  'tts.elevenlabs.style': { type: 'number', category: 'tts', default: 0, description: 'Style exaggeration on v2/v2.5 models (0% = none and fastest, 100% = maximum; default 0%).' },
  'tts.elevenlabs.speed': { type: 'number', category: 'tts', default: 1, description: 'ElevenLabs speaking rate (0.70× to 1.20×; default 1.00×; overrides global speed on v2/v2.5).' },
  'tts.elevenlabs.use_speaker_boost': { type: 'boolean', category: 'tts', default: true, description: 'Boost speaker clarity and similarity on v2/v2.5 models (adds slight latency).' },
  'tts.minimax.region': { type: 'select', category: 'tts', options: ['', 'global', 'cn'], description: 'MiniMax endpoint region: global (api.minimax.io) or cn (api.minimaxi.com).' },
  'tts.minimax.group_id': { type: 'string', category: 'tts', description: 'Optional MiniMax GroupId appended to t2a_v2 requests (overrides MINIMAX_GROUP_ID env).' },
  'tts.minimax.speed': { type: 'number', category: 'tts', description: 'MiniMax speech speed (0.5 to 2.0, default 1.0).' },
  'tts.minimax.base_url': { type: 'string', category: 'tts', description: 'Optional MiniMax TTS endpoint URL override for the selected region.' },
  'tts.mistral.base_url': { type: 'string', category: 'tts', description: 'Optional Mistral API server URL override.' },
  'tts.xai.text_normalization': { type: 'boolean', category: 'tts', description: 'Normalize numbers, abbreviations, and symbols into spoken words before xAI synthesis.' },
  'tts.xai.base_url': { type: 'string', category: 'tts', description: 'Optional xAI API base URL override (default https://api.x.ai/v1).' },
  'tts.deepinfra.base_url': { type: 'string', category: 'tts', description: 'Optional DeepInfra TTS endpoint override.' },
  'tts.deepinfra.speed': { type: 'number', category: 'tts', description: 'DeepInfra speech speed multiplier (default 1.0).' },
  'tts.kittentts.speed': { type: 'number', category: 'tts', description: 'KittenTTS local playback speed (0.5 to 2.0, default 1.0).' },
  'tts.kittentts.clean_text': { type: 'boolean', category: 'tts', description: 'Expand numbers, currencies, and units into spoken text before KittenTTS synthesis.' },
  'stt.openai.base_url': { type: 'string', category: 'stt', description: 'Optional OpenAI-compatible STT endpoint URL override (supports keyless local Whisper servers).' },
  'stt.local.initial_prompt': { type: 'string', category: 'stt', description: 'Curated vocabulary hints passed to the local speech engine to improve accuracy on proper nouns, company names, and technical terms.' },
  'stt.local.unload_after_idle_seconds': { type: 'number', category: 'stt', default: 0, description: 'Seconds of inactivity before the local speech engine releases its model (0 keeps it resident).' },
  'stt.xai.format': { type: 'boolean', category: 'stt', description: 'Apply xAI inverse text normalization (requires a non-empty language hint).' },
  'stt.xai.diarize': { type: 'boolean', category: 'stt', description: 'Enable speaker diarization on xAI Grok STT.' },
  'stt.xai.base_url': { type: 'string', category: 'stt', description: 'Optional xAI STT endpoint URL override.' },
  'stt.elevenlabs.base_url': { type: 'string', category: 'stt', description: 'Optional ElevenLabs STT endpoint URL override.' },
  'stt.deepinfra.base_url': { type: 'string', category: 'stt', description: 'Optional DeepInfra STT endpoint URL override.' },
  'stt.gemini.base_url': { type: 'string', category: 'stt', description: 'Optional Gemini API base URL override for transcription (default https://generativelanguage.googleapis.com/v1beta).' }
}

/** The settings list: every schema field, plus every value present in the configuration that the schema does not name. */
export function buildFields(described: Record<string, SchemaField>, defaults: unknown, config: unknown): SettingField[] {
  const schema = { ...EXTRA_FIELDS, ...described }
  const present = flatten(config)
  const keys = new Set([...Object.keys(schema), ...Object.keys(present)])
  // `model` already shows `model.default`; the rest of the mapping (provider, endpoint) stays listed.
  if (schema.model) keys.delete('model.default')
  if (schema.model_context_length) keys.delete('model.context_length')
  const out: SettingField[] = []
  for (const key of keys) {
    const entry = schema[key]
    let raw = read(config, key)
    let fallback = read(defaults, key) ?? entry?.default
    const type = typeOf(entry, raw ?? fallback)
    const options = type === 'select' ? (entry?.options ?? []).map(String) : undefined
    // Normalize boolean values for select fields whose options are 'on'/'off' (e.g. voice.streaming_stt from YAML) so serialization never fails.
    if (options && options.includes('on') && options.includes('off')) {
      if (typeof raw === 'boolean') raw = raw ? 'on' : 'off'
      if (typeof fallback === 'boolean') fallback = fallback ? 'on' : 'off'
    }
    // A choice from a fixed list is never a credential; anything else is judged by its name and by what is stored.
    const secret = type !== 'select' && type !== 'boolean' && type !== 'number' && (isSecret(key, raw) || isSecret(key, fallback))
    const hasValue = raw !== undefined && raw !== null && raw !== '' && !(Array.isArray(raw) && raw.length === 0)
    out.push({
      key, type,
      description: entry?.description ?? '',
      category: entry?.category ?? 'other',
      ...(options ? { options } : {}),
      value: secret ? '' : maskKeys(raw ?? fallback ?? null, key),
      fallback: secret ? '' : fallback ?? null,
      changed: raw !== undefined && !same(raw, fallback),
      secret, hasValue, known: Boolean(entry)
    })
  }
  return out.sort((a, b) => a.key.localeCompare(b.key))
}

/** A settings key the Workstation may write: one it loaded, that Hermes's own schema describes, lowercase-dotted, never a
 *  credential and never an environment name. Stored values Hermes does not describe (an MCP server's command, internal
 *  bookkeeping) are shown but not editable here: a text box must not be able to change what command a server runs.
 *  UPPER_SNAKE names are routed by Hermes into the .env file; those go through the API keys page, not this one. */
export function writableKey(key: string, fields: Array<Pick<SettingField, 'key' | 'secret' | 'known'>>): boolean {
  if (!/^[A-Za-z_][\w-]*(\.[\w-]+)*$/.test(key) || /^[A-Z0-9_]+$/.test(key)) return false
  const field = fields.find(f => f.key === key)
  return Boolean(field) && field!.known && !field!.secret
}

/** The one text argument Hermes's `config set` takes for a value of this type. Throws on a value that does not fit. */
export function serialize(type: SettingType, value: unknown): string {
  if (type === 'boolean') {
    if (typeof value !== 'boolean') throw new Error('expected on or off')
    return value ? 'true' : 'false'
  }
  if (type === 'number') {
    const n = typeof value === 'number' ? value : Number(String(value).trim())
    if (String(value).trim() === '' || !Number.isFinite(n)) throw new Error('expected a number')
    return String(n)
  }
  if (type === 'list') {
    if (!Array.isArray(value)) throw new Error('expected a list')
    return JSON.stringify(value)
  }
  if (type === 'json') {
    if (!isRecord(value)) throw new Error('expected a mapping')
    return JSON.stringify(value)
  }
  if (typeof value !== 'string') throw new Error('expected text')
  // shortcut: a text field whose Hermes default is not text is coerced by Hermes ("007" becomes 7, "yes" becomes true); quote-wrapping per field would fix it if that ever bites.
  return value
}

/** Top-level sections and keys a reset-all leaves alone: the model and its routing, providers and servers, and what
 *  the user curated by hand (approvals and the command allowlist, toolsets, skill folders). */
export const PROTECTED_RESET_SECTIONS = new Set(['model', 'providers', 'custom_providers', 'mcp_servers', 'provider_routing', 'fallback_providers', 'auxiliary', 'delegation', 'approvals', 'command_allowlist', 'toolsets', 'skills'])

/** The part of a config tree that may be written: only keys `writableKey` admits, with a value of the type `settings:set`
 *  accepts (`serialize`). `skipped` counts the values refused for their type or for a key the export left out. */
export function filterWritableImport(raw: Record<string, unknown>, knownFields: Array<Pick<SettingField, 'key' | 'secret' | 'known' | 'type'>>): { safe: Record<string, unknown>; skipped: number } {
  const safe: Record<string, unknown> = {}
  let skipped = 0
  for (const [key, value] of Object.entries(flatten(raw))) {
    if (!writableKey(key, knownFields)) continue
    if (JSON.stringify(value)?.includes('"[REDACTED]"')) { skipped += 1; continue } // an exported key is not a key
    try { serialize(knownFields.find(f => f.key === key)!.type, value) } catch { skipped += 1; continue }
    const parts = key.split('.')
    let cursor = safe
    for (let i = 0; i < parts.length - 1; i += 1) {
      const part = parts[i]
      if (!cursor[part] || typeof cursor[part] !== 'object' || Array.isArray(cursor[part])) cursor[part] = {}
      cursor = cursor[part] as Record<string, unknown>
    }
    cursor[parts[parts.length - 1]] = value
  }
  return { safe, skipped }
}

/** What a reset-all writes: Hermes's defaults through the import filter, minus the protected sections. */
export function resetPatch(defaults: unknown, knownFields: Array<Pick<SettingField, 'key' | 'secret' | 'known' | 'type'>>): Record<string, unknown> {
  const { safe } = filterWritableImport(isRecord(defaults) ? defaults : {}, knownFields)
  for (const name of PROTECTED_RESET_SECTIONS) delete safe[name]
  return safe
}

/** Hermes shows a key as `«redacted:sk-p...7890»` (or `***` when short). The window gets only `…7890`, or nothing; a
 *  `${NAME}` reference to an environment variable is a name, not a secret, and stays. */
export function keyHint(preview: unknown): string | null {
  if (typeof preview !== 'string') return null
  if (/^\$\{[A-Za-z0-9_]+\}$/.test(preview)) return preview
  const tail = /\.\.\.(.{4})»?$/.exec(preview)
  return tail ? `…${tail[1]}` : null
}

/** One id for a URL path: encoded, and never `.` or `..` or one holding a slash, which `encodeURIComponent` leaves or a
 *  server may decode into another route. */
export function safeSegment(value: unknown): string {
  const id = String(value ?? '')
  if (!id || id === '.' || id === '..' || /[\\/]/.test(id)) throw new Error('that name is not valid')
  return encodeURIComponent(id)
}

/** The page of the Settings tab that lists an environment variable, or null when none does (so a search never offers
 *  an Edit that leads nowhere). Mirrors what Providers > API Keys and Tools & Keys filter. */
export function envPage(info: { category?: string; channel_managed?: boolean }): { page: string; subpage: string } | null {
  if (info.category === 'provider') return { page: 'providers', subpage: 'keys' }
  if (info.channel_managed) return null
  if (info.category === 'tool') return { page: 'keys', subpage: 'tools' }
  if (info.category === 'custom') return { page: 'keys', subpage: 'custom' }
  return info.category === 'setting' || info.category === 'messaging' ? { page: 'keys', subpage: 'settings' } : null
}

/** Hermes's profile id rule (`PROFILE_ID_ARG_RE` in apps/shared/src/profile-id.ts). */
export const PROFILE_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/

/** A pending memory write id: 8 hex digits, or `all` (the whole visible queue). */
export function pendingMemoryTarget(raw: unknown): string {
  const id = typeof raw === 'string' ? raw.trim() : ''
  if (id.toLowerCase() === 'all') return 'all'
  if (!/^[0-9a-f]{8}$/i.test(id)) throw new Error('invalid pending memory write id')
  return id
}

/** The ids an `all` action is limited to, so a record staged after the list was read stays pending. */
export function pendingMemoryIds(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length > 500 || !raw.every(id => typeof id === 'string' && /^[0-9a-f]{8}$/i.test(id))) {
    throw new Error('invalid pending memory write id')
  }
  return raw
}

/** What the box holds, in its order, plus plain entries that came into the stored list while it was open (an "Always allow" in a chat).
 *  Only for lists of plain text: a route's entry is an object whose keys the box never saw, so a changed or removed one would look new and come back. */
export function mergeListEdit(baseline: unknown, edited: unknown, fresh: unknown): unknown {
  if (!isPlainList(edited) || !isPlainList(fresh)) return edited
  const known = new Set<unknown>([...(Array.isArray(baseline) ? baseline : []), ...(edited as unknown[])])
  return [...(edited as unknown[]), ...(fresh as unknown[]).filter(entry => !known.has(entry))]
}

/** The exact command Hermes runs for a write. `--` ends the options, so a value that starts with a dash (a negative
 *  number, or the text "--force") is always a value. `--force` itself is never passed. */
export const setArgv = (key: string, text: string): string[] => ['config', 'set', '--', key, text]
export const unsetArgv = (key: string): string[] => ['config', 'unset', '--', key]

/** One line of a list field per entry, blank lines dropped. */
export const parseList = (text: string): string[] => text.split('\n').map(line => line.trim()).filter(Boolean)
/** A list of plain text entries can be edited one per line; a list of mappings (fallback routes) is edited as JSON. */
export const isPlainList = (value: unknown): boolean => Array.isArray(value) && value.every(v => typeof v === 'string')

/** A name the API keys page may write into Hermes's .env file. Hermes's own writer refuses the dangerous ones (PATH and the like). */
export const isEnvName = (name: string): boolean => /^[A-Z][A-Z0-9_]{1,63}$/.test(name)

/** Why a pasted key cannot be stored, or null. A key is one command-line word: text, not empty, one line. Hermes strips line
 *  breaks itself; refusing them here keeps a pasted block from being stored as something else. */
export function keyValueProblem(value: unknown): string | null {
  if (typeof value !== 'string') return 'expected text'
  if (!value.trim()) return 'the key is empty'
  if (/[\r\n\0]/.test(value)) return 'a key is one line'
  if (value.length > 4096) return 'that is too long for a key'
  return null
}

export interface EnvEntry { name: string; set: boolean; /** The last four characters of a value of twenty or more, to tell two keys apart: never more than a fifth of it. */ hint: string }

/** The names in a .env file, with whether each holds a value. Values never leave this function. */
export function envEntries(text: string): EnvEntry[] {
  const out = new Map<string, EnvEntry>()
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!m || line.trimStart().startsWith('#')) continue
    const value = m[2].trim().replace(/^(['"])(.*)\1$/, '$2')
    out.set(m[1], { name: m[1], set: value.length > 0, hint: value.length >= 20 ? value.slice(-4) : '' })
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** A skill name or hub identifier that is safe as one command-line word: never a flag. */
export const isSkillRef = (ref: string): boolean => /^[\w@][\w.@:/-]{0,199}$/.test(ref)

/** The fixed command lines for the hub actions the socket does not serve. `--force` (install despite a blocked scan,
 *  overwrite local edits) is never passed. */
export function skillArgv(action: 'check' | 'update' | 'uninstall', name?: string): string[] {
  if (action === 'check') return ['skills', 'check']
  if (action === 'update') return name ? ['skills', 'update', '--', name] : ['skills', 'update']
  if (!name) throw new Error('a skill name is required')
  return ['skills', 'uninstall', '--yes', '--', name]
}

export interface SettingSection { id: string; title: string; blurb: string; prefixes?: string[]; keys?: string[] }
export interface SettingGroup { id: string; title: string; blurb: string; sections: SettingSection[] }

/** How the Workstation files Hermes's settings: by what you are trying to change, not by Hermes's internal category.
 *  First match wins, explicit keys before prefixes; anything unmatched is reachable under All parameters. */
export const GROUPS: SettingGroup[] = [
  { id: 'models', title: 'Models and routing', blurb: 'Every model route Hermes uses: main chat, automatic failover, specialized background tasks, sub-agents, Mixture of Agents, scheduled jobs, and platform routing.', sections: [
    { id: 'main', title: 'Main chat model', blurb: 'The primary model new conversations start with, plus default context override, reasoning effort, and speed tier. Any background task set to "auto" inherits this model.', keys: ['model', 'model_context_length', 'agent.reasoning_effort', 'agent.service_tier'] },
    { id: 'fallbacks', title: 'Failover & fallbacks', blurb: 'Backup models tried in order when the main model hits rate limits (429), overload (529), server errors (503), or connection drops. Hermes restores the primary automatically once recovered.', keys: ['fallback_providers'], prefixes: ['fallback.'] },
    { id: 'auxiliary', title: 'Auxiliary task routes', blurb: 'Specialized side jobs Hermes delegates off the main chat model, such as vision, context compression, titles, and reviews. Pick a fast, cheap, or specialist model per task, or leave on auto to inherit the main model.', prefixes: ['auxiliary.'] },
    { id: 'delegation', title: 'Sub-agent routing', blurb: 'How delegate_task assigns models to parallel sub-agents: the routing backend, default model, failover chain, and execution limits.', prefixes: ['delegation.'] },
    { id: 'moa', title: 'Mixture of Agents (MoA)', blurb: 'Consults several reference models in parallel on the same prompt and synthesizes their answers with an aggregator model.', prefixes: ['moa.'] },
    { id: 'cron', title: 'Scheduled jobs (Cron)', blurb: 'Default platform and model used by scheduled background jobs unless a job pins its own model.', keys: ['cron.model_provider', 'cron.model'] },
    { id: 'providers', title: 'Platform & provider options', blurb: 'Provider-level controls: OpenRouter response caching, native-provider pinning, Anthropic prompt caching, catalog refresh, and cloud or local runtimes.', prefixes: ['openrouter.', 'provider_routing.', 'prompt_caching.', 'model_catalog.', 'bedrock.', 'vertex.', 'local_runtime.'] }
  ] },
  { id: 'conversation', title: 'Conversation', blurb: 'How Hermes talks, and what it shows while it works.', sections: [
    { id: 'behaviour', title: 'Behaviour', blurb: 'Personality, time zone and the everyday conversation choices.', keys: ['display.personality', 'timezone', 'display.show_reasoning', 'display.busy_input_mode', 'agent.max_turns', 'agent.image_input_mode', 'agent.tool_use_enforcement', 'agent.api_max_retries'] },
    { id: 'display', title: 'Display and streaming', blurb: 'What appears while a turn runs, and how text arrives.', prefixes: ['display.', 'streaming.'] },
    { id: 'agent', title: 'Agent runtime', blurb: 'Limits, retries and timing of the agent\'s turn loop.', prefixes: ['agent.', 'loops.'] }
  ] },
  { id: 'memory', title: 'Memory and context', blurb: 'What Hermes remembers between sessions, and how a long conversation is kept inside the model\'s context.', sections: [
    { id: 'memory', title: 'Memory', blurb: 'Saved memory, the user profile and the memory service.', prefixes: ['memory.'] },
    { id: 'context', title: 'Context and compression', blurb: 'When and how a long conversation is compressed to fit the context window.', prefixes: ['context.', 'compression.'] },
    { id: 'curator', title: 'Skill curator', blurb: 'The curator that reviews skills and archives the ones that go unused.', prefixes: ['curator.'] }
  ] },
  { id: 'tools', title: 'Tools and execution', blurb: 'What Hermes may run on this computer and on the web, and the limits on it.', sections: [
    { id: 'terminal', title: 'Terminal', blurb: 'Where commands run (this computer, Docker, SSH and others) and how long they may take.', prefixes: ['terminal.'] },
    { id: 'code', title: 'Code and files', blurb: 'Code execution, how much of a file is read, and the size of tool output.', keys: ['file_read_max_chars'], prefixes: ['code_execution.', 'tool_output.', 'worktrees.', 'lsp.', 'attachments.'] },
    { id: 'browser', title: 'Browser and web', blurb: 'The browser and web tools, and reading images.', prefixes: ['browser.', 'web.', 'x_search.', 'vision.'] },
    { id: 'guardrails', title: 'Loop guardrails', blurb: 'Warnings and a hard stop for a tool that keeps failing or makes no progress.', prefixes: ['tool_loop_guardrails.', 'tools.'] }
  ] },
  { id: 'safety', title: 'Safety', blurb: 'What needs your approval, what is kept out of view, and what can be undone.', sections: [
    { id: 'approvals', title: 'Approvals', blurb: 'Which commands ask you first, and how long a request waits for an answer.', keys: ['command_allowlist'], prefixes: ['approvals.'] },
    { id: 'privacy', title: 'Privacy and secrets', blurb: 'Hiding secrets in output, access to private network addresses, and the credential vault.', prefixes: ['security.', 'secrets.', 'vault.'] },
    { id: 'checkpoints', title: 'Checkpoints', blurb: 'Snapshots taken before Hermes edits files, so a change can be rolled back.', prefixes: ['checkpoints.'] }
  ] },
  { id: 'voice', title: 'Voice', blurb: 'Speaking to Hermes and hearing it answer.', sections: [
    { id: 'conversation', title: 'Voice conversation', blurb: 'Voice mode, the wake word and recording limits.', prefixes: ['voice.', 'wake_word.'] },
    { id: 'stt', title: 'Speech to text', blurb: 'Which service turns your speech into text, and with which model.', prefixes: ['stt.'] },
    { id: 'tts', title: 'Text to speech', blurb: 'Which service reads answers aloud, and with which voice.', prefixes: ['tts.'] }
  ] },
  { id: 'system', title: 'System', blurb: 'The gateway that serves every Hermes window, sessions, updates and logs.', sections: [
    { id: 'gateway', title: 'Gateway', blurb: 'The gateway process and its web app.', prefixes: ['gateway.', 'webapp.', 'proxy.', 'hosted_rooms.'] },
    { id: 'sessions', title: 'Sessions', blurb: 'How sessions are kept, reset and expired.', prefixes: ['sessions.', 'session_reset.', 'session.'] },
    { id: 'updates', title: 'Updates', blurb: 'How Hermes updates itself.', prefixes: ['updates.', 'update.'] },
    { id: 'logs', title: 'Logging and monitoring', blurb: 'Logs, monitoring and the database.', prefixes: ['logging.', 'monitoring.', 'telemetry.', 'database.'] }
  ] }
]

/** Where a key is filed, or null when only All parameters shows it. */
export function placeOf(key: string): { group: string; section: string } | null {
  for (const pass of ['keys', 'prefixes'] as const) {
    for (const group of GROUPS) {
      for (const section of group.sections) {
        const hit = pass === 'keys' ? section.keys?.includes(key) : section.prefixes?.some(p => key.startsWith(p))
        if (hit) return { group: group.id, section: section.id }
      }
    }
  }
  return null
}

/** Fields matching a search, by key, label or explanation. Every word must match somewhere. */
export function searchFields<T extends Pick<SettingField, 'key' | 'description'>>(fields: T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return fields
  return fields.filter(f => {
    const help = explain(f.key, f.description)
    const hay = `${f.key} ${f.key.replace(/[._]/g, ' ')} ${help.label} ${help.text}`.toLowerCase()
    return words.every(w => hay.includes(w))
  })
}

/** The fields of one section of one group: the keys placed there by name come first, in the order they were listed, and
 *  are shown even when Hermes does not describe them (read-only then), so a setting put in a section on purpose can never
 *  silently vanish. The keys that belong by their start follow, described ones only, in key order. */
export function sectionFields<T extends Pick<SettingField, 'key' | 'known'>>(fields: T[], group: string, section: string): T[] {
  const spec = GROUPS.find(g => g.id === group)?.sections.find(x => x.id === section)
  if (!spec) return []
  const named = spec.keys ?? []
  const placed = named.map(key => fields.find(f => f.key === key)).filter((f): f is T => Boolean(f))
  const rest = fields.filter(f => { if (!f.known || named.includes(f.key)) return false; const at = placeOf(f.key); return at?.group === group && at.section === section })
  return [...placed, ...rest]
}

/** A long list shows what was changed and folds the rest away: the settings still at Hermes's defaults are one click
 *  off instead of forty rows to scroll past. A short list is shown whole. */
export function splitChanged<T extends Pick<SettingField, 'changed'>>(fields: T[], limit = 14): { shown: T[]; folded: T[] } {
  if (fields.length <= limit) return { shown: fields, folded: [] }
  return { shown: fields.filter(f => f.changed), folded: fields.filter(f => !f.changed) }
}

/** A long section split by the next part of the key: `auxiliary.vision.model` files under "vision". A key with nothing
 *  after the shared start (`fallback_providers`) goes in the unnamed first group. Groups keep first-seen order. */
export function subgroups<T extends Pick<SettingField, 'key'>>(fields: T[]): Array<{ name: string; fields: T[] }> {
  const out = new Map<string, T[]>()
  for (const field of fields) {
    const parts = field.key.split('.')
    const name = parts.length > 2 ? parts[1] : ''
    out.set(name, [...(out.get(name) ?? []), field])
  }
  return [...out.entries()].map(([name, list]) => ({ name, fields: list }))
}

/** A schema description that only restates the key ("Agent → Max Turns") adds nothing beside the label. */
export const usefulDescription = (description: string, key: string): string =>
  !description || description.includes('→') || description.toLowerCase() === labelOf(key).toLowerCase() ? '' : description

/** A value as short text, for the default hint and for read-only rows. */
export const brief = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return 'empty'
  if (typeof value === 'boolean') return value ? 'on' : 'off'
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  return JSON.stringify(value)
}

type Draftable = Pick<SettingField, 'type' | 'value'> & { key?: string }
const linesList = (field: Draftable) => field.type === 'list' && !isRouteListField(field.key ?? '') && (isPlainList(field.value) || field.value === null || field.value === undefined)

/** The text a field is edited as: a list of plain text one entry per line, any other list or a mapping as JSON. */
export function toDraft(field: Draftable): string {
  if (linesList(field)) return ((field.value as string[] | null | undefined) ?? []).join('\n')
  if (field.type === 'list' || field.type === 'json') return JSON.stringify(field.value, null, 2)
  return field.value === null || field.value === undefined ? '' : String(field.value)
}

/** The edited text as the value to store, or the reason it cannot be stored. Main validates again before writing. */
export function fromDraft(field: Draftable, draft: string): { value: unknown } | { problem: string } {
  if (field.type === 'number') {
    const n = Number(draft.trim())
    return draft.trim() !== '' && Number.isFinite(n) ? { value: n } : { problem: 'Enter a number' }
  }
  if (linesList(field)) return { value: parseList(draft) }
  if (field.type === 'list' || field.type === 'json') {
    let parsed: unknown
    try { parsed = JSON.parse(draft) } catch (error) { return { problem: `Not valid JSON: ${(error as Error).message}` } }
    const isList = Array.isArray(parsed)
    if (field.type === 'list' && !isList) return { problem: 'This must be a JSON list' }
    if (field.type === 'json' && (isList || typeof parsed !== 'object' || parsed === null)) return { problem: 'This must be a JSON mapping' }
    return { value: parsed }
  }
  return { value: draft }
}

/** Whether the settings page should read the settings now. It waits for the gateway (Hermes's schema comes from it, so
 *  asking earlier returns a fraction of the settings), reads once, and reads again when the connection comes back if what
 *  it holds is missing or partial. A tab left open across a restart is shown before the gateway connects. */
export function shouldLoadSettings(at: { gateway: string; loaded: boolean; loading: boolean; partial: boolean }): boolean {
  return at.gateway === 'ready' && !at.loading && (!at.loaded || at.partial)
}

export type RowNotice = { kind: 'saving' } | { kind: 'error'; text: string } | { kind: 'problem'; text: string } | { kind: 'unsaved' } | { kind: 'saved' } | null

/** What a row says under its control. A write in progress and a failed write are always shown, even while the field still
 *  holds what was typed: otherwise the five seconds after Enter, and a write Hermes refused, both read as "nothing happened". */
export function rowNotice(at: { saving: boolean; dirty: boolean; problem: string | null; write?: { state: 'saving' | 'saved' | 'error'; text?: string } }): RowNotice {
  if (at.saving) return { kind: 'saving' }
  if (at.dirty && at.problem) return { kind: 'problem', text: at.problem }
  if (at.write?.state === 'error') return { kind: 'error', text: at.write.text ?? '' }
  if (at.dirty) return { kind: 'unsaved' }
  if (at.write?.state === 'saved') return { kind: 'saved' }
  return null
}

/** Reasoning effort choices for auxiliary and delegation routes (empty = provider/main default). */
export const AUX_EFFORT_OPTIONS = ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const

/** Model settings that pick an LLM id from OpenRouter or another configured platform. */
export const isModelField = (key: string): boolean =>
  key === 'model' || key === 'delegation.model' || key === 'cron.model' || key === 'auxiliary.openrouter_model' ||
  /^auxiliary\.[^.]+\.model$/.test(key) || /^moa\..+\.model$/.test(key)

/** Platform/provider settings paired with a model picker. */
export const isProviderField = (key: string): boolean =>
  key === 'model.provider' || key === 'delegation.provider' || key === 'cron.model_provider' ||
  /^auxiliary\.[^.]+\.provider$/.test(key) || /^moa\..+\.provider$/.test(key)

/** Reasoning-effort fields whose schema may say `string` even though Hermes accepts a fixed ladder. */
export const isEffortField = (key: string): boolean =>
  key === 'agent.reasoning_effort' || key === 'delegation.reasoning_effort' || /^auxiliary\.[^.]+\.reasoning_effort$/.test(key)

/** Ordered failover lists of `{ provider, model, ... }` entries. */
export const isRouteListField = (key: string): boolean =>
  key === 'fallback_providers' || key === 'delegation.fallback_providers'

/** The platform slug to list models from for a given model setting. Falls back to the main platform (or openrouter) when `auto`/empty. */
export function routeProviderFor(key: string, fields: Array<Pick<SettingField, 'key' | 'value'>>): string {
  if (key === 'auxiliary.openrouter_model') return 'openrouter'
  const readStr = (k: string) => { const v = fields.find(f => f.key === k)?.value; return typeof v === 'string' ? v.trim() : '' }
  const main = readStr('model.provider') || 'openrouter'
  const pairedKey = key === 'model' ? 'model.provider'
    : key === 'cron.model' ? 'cron.model_provider'
      : key.endsWith('.model') ? `${key.slice(0, -6)}.provider` : ''
  const paired = pairedKey ? readStr(pairedKey) : ''
  return !paired || paired === 'auto' || paired === 'main' ? (main === 'auto' ? 'openrouter' : main) : paired
}

export interface RouteEntry { provider: string; model: string; [extra: string]: unknown }

/** Normalizes a stored fallback route list (`fallback_providers`) for the structured editor; returns null when not a route list. */
export function parseRouteList(value: unknown): RouteEntry[] | null {
  if (value === null || value === undefined || value === '') return []
  if (!Array.isArray(value)) return null
  if (!value.every(item => isRecord(item))) return null
  return value.map(item => ({
    ...item,
    provider: typeof item.provider === 'string' ? item.provider.trim() : '',
    model: typeof item.model === 'string' ? item.model.trim() : ''
  }))
}

/** A fallback route with no model (or spaces only) cannot run, so the list is not saved until it has one. */
export const routeListIncomplete = (entries: RouteEntry[] | null): boolean => Boolean(entries?.some(entry => !entry.model))

export interface DelegationMapRoute { name: string; description: string; provider: string; model: string; reasoning_effort?: string; isDefault: boolean }

/** Read-only specialist routes configured under `delegation.backends.model_map` (managed by the advanced-delegation plugin). */
export function modelMapRoutes(fields: Array<Pick<SettingField, 'key' | 'value'>>): DelegationMapRoute[] {
  const raw = fields.find(f => f.key === 'delegation.backends.model_map.options')?.value
  if (!Array.isArray(raw)) return []
  const def = String(fields.find(f => f.key === 'delegation.backends.model_map.default')?.value ?? '')
  return raw.filter(isRecord).map(r => ({
    name: String(r.name ?? ''),
    description: String(r.description ?? ''),
    provider: String(r.provider ?? ''),
    model: String(r.model ?? ''),
    ...(typeof r.reasoning_effort === 'string' && r.reasoning_effort ? { reasoning_effort: r.reasoning_effort } : {}),
    isDefault: Boolean(def && String(r.name ?? '') === def)
  })).filter(r => r.name)
}

/** Read-only OpenRouter per-model provider pins stored under `provider_routing.models.<id>.only`. */
export function pinnedProviderRoutes(fields: Array<Pick<SettingField, 'key' | 'value'>>): Array<{ model: string; only: string[] }> {
  const out: Array<{ model: string; only: string[] }> = []
  const prefix = 'provider_routing.models.'
  for (const f of fields) {
    if (!f.key.startsWith(prefix) || !f.key.endsWith('.only') || !Array.isArray(f.value)) continue
    const model = f.key.slice(prefix.length, -5)
    const only = f.value.filter((x): x is string => typeof x === 'string')
    if (model && only.length) out.push({ model, only })
  }
  return out.sort((a, b) => a.model.localeCompare(b.model))
}

const NATIVE_PROVIDER_BY_PREFIX: Record<string, string> = {
  openai: 'openai', '~openai': 'openai', anthropic: 'anthropic', google: 'google-vertex',
  deepseek: 'deepseek', 'x-ai': 'xai', meta: 'meta', 'meta-llama': 'meta',
  'z-ai': 'z-ai', qwen: 'alibaba', moonshotai: 'moonshotai', cohere: 'cohere',
  perplexity: 'perplexity', tencent: 'tencent', krea: 'krea'
}

/** First-party OpenRouter provider slug for a `creator/model` id, or null when not an OpenRouter slug. */
export function nativeProviderForModel(model: string): string | null {
  const trimmed = model.trim()
  if (!trimmed.includes('/')) return null
  const prefix = trimmed.split('/', 1)[0].toLowerCase()
  return NATIVE_PROVIDER_BY_PREFIX[prefix] ?? null
}

/** Resolves the `provider.only` list for an auxiliary model: prefers `provider_routing.models.<id>.only` in config.yaml, falling back to first-party prefix. */
export function resolveAuxPinOnly(model: string, routingModels?: unknown): string[] | null {
  const trimmed = model.trim()
  if (!trimmed) return null
  if (isRecord(routingModels)) {
    const entry = routingModels[trimmed]
    if (isRecord(entry) && Array.isArray(entry.only)) {
      const list = entry.only.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      if (list.length) return list
    }
  }
  const native = nativeProviderForModel(trimmed)
  return native ? [native] : null
}

/** Pure decision for aligning `auxiliary.<task>.extra_body.provider.only` after a `.model` or `.provider` write/reset. */
export function decideAuxPinSync(
  stored: Record<string, unknown>,
  task: string,
  modelOverride?: string
): { action: 'set'; only: string[] } | { action: 'unset' } | { action: 'noop' } {
  const auxRoot = isRecord(stored.auxiliary) ? stored.auxiliary : undefined
  const aux = auxRoot && isRecord(auxRoot[task]) ? auxRoot[task] : undefined
  const eb = aux && isRecord(aux.extra_body) ? aux.extra_body : undefined
  const ebProv = eb && isRecord(eb.provider) ? eb.provider : undefined
  const hadPin = Array.isArray(ebProv?.only) && ebProv.only.length > 0
  const rawProv = String(aux?.provider ?? 'auto').trim().toLowerCase()
  const modelRoot = isRecord(stored.model) ? stored.model : undefined
  const rawMain = String(modelRoot?.provider ?? 'openrouter').trim().toLowerCase()
  const mainProv = !rawMain || rawMain === 'auto' ? 'openrouter' : rawMain
  const effectiveProv = !rawProv || rawProv === 'auto' || rawProv === 'main' ? mainProv : rawProv
  if (effectiveProv !== 'openrouter') return hadPin ? { action: 'unset' } : { action: 'noop' }
  const effectiveModel = (modelOverride !== undefined ? modelOverride : String(aux?.model ?? '')).trim()
  if (!effectiveModel) return hadPin ? { action: 'unset' } : { action: 'noop' }
  const routingRoot = isRecord(stored.provider_routing) ? stored.provider_routing : undefined
  const routingModels = routingRoot?.models
  const hasPolicy = isRecord(routingModels) && Object.keys(routingModels).length > 0
  const only = resolveAuxPinOnly(effectiveModel, routingModels)
  if (only && (hadPin || hasPolicy)) return { action: 'set', only }
  if (hadPin && !only) return { action: 'unset' }
  return { action: 'noop' }
}
