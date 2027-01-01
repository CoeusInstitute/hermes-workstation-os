/** Hermes's own explanations for its settings and its API keys, copied from its checkout by `npm run sync`
 *  (scripts/sync-help.mjs into vendor/hermes-help/help.json). Pure: the window and main both read it. */
import raw from '../../vendor/hermes-help/help.json'

export interface EnvInfo { description?: string; prompt?: string; url?: string; password?: boolean; category?: string; advanced?: boolean }
interface HelpDoc {
  from: string
  labels: Record<string, string>
  descriptions: Record<string, string>
  comments: Record<string, string>
  tasks: Record<string, { label: string; hint: string }>
  env: Record<string, EnvInfo>
  providers: Array<{ slug: string; name: string; auth: string; env: string[] }>
  providerGroups: Array<{ prefix: string; name: string; description?: string; docsUrl?: string; priority: number }>
}
export const HELP = raw as unknown as HelpDoc

/** Native Desktop keys its words by a camelCase path: `display.show_reasoning` is `display.showReasoning`. */
export const nativeKey = (key: string): string => key.split('.').map(part => part.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase())).join('.')

const leafOf = (key: string) => key.split('.').pop() ?? key
const words = (name: string) => name.replace(/[_-]+/g, ' ').trim()
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** A readable name for a key's last part: `max_concurrent_children` reads "Max concurrent children". */
export const labelOf = (key: string): string => sentence(words(leafOf(key)))

/** Issue numbers and file pointers in Hermes's comments are for its developers, not for someone choosing a value. */
const tidy = (text: string) => text.replace(/\s*\(?(see )?#\d{3,}\)?\.?/gi, '').replace(/\s{2,}/g, ' ').trim()

// Every background task has the same block (`_aux` in hermes_cli/config_defaults.py). What each part does, from the comment
// Hermes keeps above that block and the one above `auxiliary`.
const AUX_LEAF: Record<string, string> = {
  provider: 'Which platform runs this task. "auto" uses the main model\'s platform; or name one, such as openrouter, nous or anthropic. When the platform is unavailable, the task falls back to OpenRouter.',
  model: 'The model id for this task, for example google/gemini-3-flash-preview. Empty uses the platform\'s default model for side tasks.',
  base_url: 'An OpenAI-compatible address for this task only. When set it is used instead of the platform.',
  api_key: 'A key for this task only. Normally left empty: the task uses the key saved for its platform on the API keys page (for OpenAI addresses it falls back to OPENAI_API_KEY).',
  timeout: 'Seconds the task may run before it is abandoned. Raise it for slow local models.',
  reasoning_effort: 'How hard this task\'s model thinks: none, minimal, low, medium, high, xhigh, max. Empty uses the platform\'s default.',
  download_timeout: 'Seconds allowed to download an image before it is analysed.',
  no_progress_timeout: 'Seconds a streamed answer may go without progress before it is retried or handed to the fallback. Empty means 60.',
  extra_body: 'Extra request fields sent as they are, for example OpenRouter routing preferences.',
  enabled: 'Runs this task. Off skips it.'
}

/** Names for the background tasks native Desktop does not name. The rest come from native Desktop. */
const MORE_TASKS: Record<string, { label: string; hint: string }> = {
  memory_query_rewrite: { label: 'Memory query rewrite', hint: 'Rewrites a question before memory is searched' },
  tts_audio_tags: { label: 'Speech tags', hint: 'Adds expression tags before text is spoken' },
  goal_judge: { label: 'Goal judge', hint: 'Judges /goal progress' },
  group_router: { label: 'Group router', hint: 'Decides who answers in a group chat' },
  monitor: { label: 'Monitor', hint: 'Scores incoming mail for importance' },
  background_review: { label: 'Background review', hint: 'Saves memory and improves skills after a turn' },
  moa_reference: { label: 'MoA references', hint: 'The models a mixture of agents consults' },
  moa_aggregator: { label: 'MoA aggregator', hint: 'Combines the references into one answer' }
}
export const taskOf = (name: string): { label: string; hint: string } => HELP.tasks[name] ?? MORE_TASKS[name] ?? { label: labelOf(name), hint: '' }

export type AuxRouteGroupId = 'conversation' | 'review' | 'voice' | 'automation' | 'moa' | 'other'
export interface AuxRouteGroup { id: AuxRouteGroupId; title: string; blurb: string; tasks: string[] }

/** Auxiliary routes grouped by what part of Hermes calls them, so the Models and routing page reads by purpose rather
 *  than alphabetically. Descriptions summarize only what Hermes's own config comments and docs state. */
export const AUX_ROUTE_GROUPS: AuxRouteGroup[] = [
  { id: 'conversation', title: 'In-turn & conversation helpers', blurb: 'Side calls that run during or right around an active chat turn.', tasks: ['vision', 'compression', 'approval', 'title_generation', 'memory_query_rewrite', 'mcp'] },
  { id: 'review', title: 'Post-turn review & skill maintenance', blurb: 'Longer reflective tasks that review work, save durable memory, or curate skills.', tasks: ['background_review', 'review', 'curator'] },
  { id: 'voice', title: 'Voice & speech', blurb: 'Dedicated low-latency routing for voice conversations and expressive TTS tags.', tasks: ['voice_chat', 'tts_audio_tags'] },
  { id: 'automation', title: 'Automation, Kanban & routing', blurb: 'Background classifiers, scorers, and task planners used by goals, mail, Kanban, and group chats.', tasks: ['goal_judge', 'group_router', 'monitor', 'triage_specifier', 'kanban_decomposer', 'profile_describer'] },
  { id: 'moa', title: 'Mixture of Agents transport overrides', blurb: 'Shared provider overrides for MoA calls (individual reference and aggregator models are configured in Mixture of Agents below).', tasks: ['moa_reference', 'moa_aggregator'] }
]

const AUX_ROUTE_DETAILS: Record<string, string> = {
  vision: 'Analyzes images, screenshots, and video frames via vision_analyze (and pre-analyzes attachments when the main model cannot read images natively). Pick a multimodal vision-capable model.',
  compression: 'Summarizes older messages when a conversation nears the context limit so the session can continue. A fast model with a large context window works best.',
  approval: 'Fast classifier that evaluates whether a tool call or command is safe to auto-approve. Low-latency, inexpensive models are recommended.',
  title_generation: 'Generates short titles for new sessions after the first exchange. Single short call; a fast, lightweight model is ideal.',
  memory_query_rewrite: 'Rewrites the latest message into a focused retrieval query before searching external memory (such as Honcho). Short single-shot call; fast models fit best.',
  mcp: 'Handles LLM sampling requests initiated by connected MCP servers on behalf of their tools.',
  background_review: 'Post-turn self-improvement fork that saves memories and patches skills. Left on "auto" it reuses the main model with a warm prompt cache; a separate model runs on a compact digest.',
  review: 'Independent reviewer subagent spawned by /review to inspect diffs and code. Benefits from a strong coding and reasoning model.',
  curator: 'Reviews installed skills against usage history and archives unused ones. Scans many skills at once, so a balanced mid-tier model avoids slow reasoning runs.',
  voice_chat: 'Optional text LLM that replaces your main Hermes model during spoken voice turns for lower latency. Leave on auto (Use main) so Hermes runs spoken prompts identically to typed prompts.',
  tts_audio_tags: 'Optional text LLM (not a TTS audio model) that adds expressive cues, such as a laugh or a sigh, before Gemini 3.8, Gemini 3.1 or xAI synthesizes speech. Use a fast model with low/none effort.',
  goal_judge: 'Evaluates /goal completion criteria and drafts goal contracts using structured JSON output.',
  group_router: 'Decides which agent responds in a multi-agent group chat when routing is set to auto. A fast, cheap classifier model is sufficient.',
  monitor: 'Scores incoming mail from 0 to 10 for importance. High-volume scoring; a small, fast model is recommended.',
  triage_specifier: 'Expands a one-line Kanban triage item into a structured specification.',
  kanban_decomposer: 'Breaks a Kanban task into a structured JSON dependency graph of subtasks.',
  profile_describer: 'Writes a concise 1–2 sentence description for an agent profile.',
  moa_reference: 'Shared extra request fields and transport overrides for Mixture of Agents reference models (per-slot models and effort live in the MoA section).',
  moa_aggregator: 'Shared extra request fields and transport overrides for the Mixture of Agents aggregator (the aggregator model itself lives in the MoA section).'
}

export function auxTaskDetail(name: string): { label: string; hint: string; description: string; group: AuxRouteGroupId } {
  const base = taskOf(name)
  const found = AUX_ROUTE_GROUPS.find(g => g.tasks.includes(name))
  const comment = HELP.comments[`auxiliary.${name}`] ? sentence(tidy(HELP.comments[`auxiliary.${name}`])) : ''
  return { ...base, description: AUX_ROUTE_DETAILS[name] ?? comment, group: found?.id ?? 'other' }
}

/** What a value is measured in, from the key's own name. */
export function unitOf(key: string): string {
  const leaf = leafOf(key)
  if (/(^|_)ms$/.test(leaf)) return 'ms'
  if (/(^|_)(timeout|seconds|secs|s)$/.test(leaf) || /_timeout_s$/.test(leaf)) return 's'
  if (/_minutes$/.test(leaf)) return 'min'
  if (/_hours$/.test(leaf)) return 'h'
  if (/_days$/.test(leaf)) return 'days'
  if (/_(chars|char_limit)$/.test(leaf)) return 'chars'
  if (/_tokens$/.test(leaf)) return 'tokens'
  if (/_lines$/.test(leaf)) return 'lines'
  if (/_bytes$/.test(leaf)) return 'bytes'
  return ''
}

const UNIT_WORDS: Record<string, string> = { ms: 'milliseconds', s: 'seconds', min: 'minutes', h: 'hours', days: 'days', chars: 'characters', tokens: 'tokens', lines: 'lines', bytes: 'bytes' }

/** A plain statement of what a setting is, from its name alone, for the settings Hermes gives no words for. Says only what the
 *  name makes certain; anything more would be a guess. */
function fromName(key: string): string {
  const parts = key.split('.')
  const leaf = parts[parts.length - 1] ?? key
  const owner = parts.length > 1 ? words(parts[parts.length - 2]) : ''
  if (leaf === 'enabled') return owner ? `Turns ${owner} on or off.` : ''
  if (/_enabled$/.test(leaf)) return `Turns ${words(leaf.replace(/_enabled$/, ''))} on or off.`
  const unit = unitOf(key)
  if (unit) return `${sentence(words(leaf.replace(/_(ms|s|secs|seconds|minutes|hours|days|chars|tokens|lines|bytes)$/, '')))}${owner ? ` for ${owner}` : ''}, in ${UNIT_WORDS[unit]}.`
  if (/^(max|min)_/.test(leaf)) return `The ${leaf.startsWith('max') ? 'largest' : 'smallest'} ${words(leaf.slice(4))} allowed${owner ? ` for ${owner}` : ''}.`
  if (leaf === 'model' || leaf.endsWith('_model')) return `The model${owner ? ` ${owner} uses` : ''}.`
  if (leaf === 'voice' || leaf === 'voice_id') return `The voice${owner ? ` ${owner} speaks with` : ''}.`
  if (/(^|_)(host|port)$/.test(leaf)) return `The network ${leaf.endsWith('port') ? 'port' : 'host'}${owner ? ` for ${owner}` : ''}.`
  if (/(^|_)url$/.test(leaf)) return `An address${owner ? ` for ${owner}` : ''}.`
  return ''
}

export type HelpSource = 'desktop' | 'source' | 'schema' | 'name' | 'none'
export const SOURCE_NOTE: Record<HelpSource, string> = {
  desktop: 'Explanation from Hermes Desktop.',
  source: 'Explanation from the comments in Hermes\'s own code.',
  schema: 'Explanation from Hermes\'s settings schema.',
  name: 'Hermes gives no description; this says only what the name makes plain.',
  none: 'Hermes gives no description for this setting.'
}

/** Explicit clean labels where leaf-name title-casing can read awkwardly. */
const CLEAN_LABELS: Record<string, string> = {
  'tts.elevenlabs.stability': 'Stability',
  'tts.elevenlabs.similarity_boost': 'Similarity Boost',
  'tts.elevenlabs.style': 'Style Exaggeration',
  'tts.elevenlabs.speed': 'ElevenLabs Speed',
  'tts.elevenlabs.use_speaker_boost': 'Speaker Boost',
  // Native Desktop calls it "Call Type"; in this window it must say whose calls it sets.
  'voice.streaming_stt': 'Live words',
  'stt.streaming': 'Stream dictation and push-to-talk',
  'voice.voice_chat_mode': 'Native Desktop call engine'
}

/** Explicit clean descriptions where upstream YAML comment scraping leaks an adjacent field's header or omits text. */
const CLEAN_DESCRIPTIONS: Record<string, string> = {
  'stt.language': 'Global language hint (e.g. "en", "es", or leave blank for auto-detect). Overridden by a per-provider language when set.',
  'tts.elevenlabs.voice_id': 'Voice used for ElevenLabs synthesis. Pick from your live ElevenLabs voices or paste any voice ID.',
  'voice.streaming_stt': 'Auto streams voice chat when supported and allows local previews. On also requests live words for dictation. Off disables voice chat streaming and local previews. Cloud previews may transcribe the same audio repeatedly and cost extra.',
  'stt.streaming': 'Request live words for dictation and push-to-talk independently of voice chat. Cloud providers without streaming may charge for repeated previews. Leave this off and set Live words to off to disable both.',
  'voice.client_direct': 'Native Desktop only: when it is connected to a remote Hermes backend, it calls the speech-to-text and text-to-speech providers itself with that backend\'s settings and key. Workstation always sends audio through the local Hermes gateway.',
  'voice.voice_chat_mode': 'What native Hermes Desktop\'s call button starts. Auto picks the first live voice that can start (GPT-Live, then Grok Voice, then Gemini Live), else Chained. Workstation\'s own voice chat is always chained (your Speech-to-Text, then Hermes, then your Text-to-Speech) and does not change with this.',
  'voice.greeting': 'Native Desktop live voice says a short hello as soon as a call connects. Workstation voice chat does not use it.'
}

/** The best explanation Hermes offers for a setting, and where it came from: native Desktop's words, then the comment in
 *  Hermes's source, then its schema, then the shared meaning of a background task's part, then what the name says. */
export function explain(key: string, schemaDescription = ''): { label: string; text: string; source: HelpSource } {
  const native = nativeKey(key)
  const label = CLEAN_LABELS[key] ?? HELP.labels[native] ?? labelOf(key)
  if (CLEAN_DESCRIPTIONS[key]) return { label, text: CLEAN_DESCRIPTIONS[key], source: 'desktop' }
  const schema = schemaDescription && !schemaDescription.includes('→') && schemaDescription.toLowerCase() !== labelOf(key).toLowerCase() ? schemaDescription : ''
  const parts = key.split('.')
  const aux = parts[0] === 'auxiliary' && parts.length === 3 ? AUX_LEAF[parts[2]] : undefined
  if (HELP.descriptions[native]) return { label, text: HELP.descriptions[native], source: 'desktop' }
  if (HELP.comments[key]) return { label, text: sentence(tidy(HELP.comments[key])), source: 'source' }
  if (schema) return { label, text: schema, source: 'schema' }
  if (aux) return { label, text: aux, source: 'source' }
  const named = fromName(key)
  return named ? { label, text: named, source: 'name' } : { label, text: '', source: 'none' }
}

// ---------------------------------------------------------------------------------------------------------------- API keys

export interface KeyEntry { name: string; label: string; description: string; url?: string; secret: boolean; advanced: boolean }
export interface KeyGroup { id: string; title: string; description?: string; url?: string; keys: KeyEntry[] }
export interface KeySection { id: 'providers' | 'tools' | 'skills' | 'other'; title: string; blurb: string; groups: KeyGroup[] }

// The platforms most used here come first; the rest follow native Desktop's own order.
const FIRST = ['OpenRouter', 'OpenAI', 'Anthropic', 'Gemini', 'xAI']
// Native Desktop's list has no OpenAI card (its key arrives through the provider registry), so it is added here.
const OPENAI = { prefix: 'OPENAI_', name: 'OpenAI', description: 'GPT models, and the voice and image tools that use OpenAI', docsUrl: 'https://platform.openai.com/api-keys', priority: 1 }

const TOOL_GROUPS: Array<{ id: string; title: string; prefixes: string[] }> = [
  { id: 'web', title: 'Web search and scraping', prefixes: ['FIRECRAWL_', 'EXA_', 'TAVILY_', 'PARALLEL_', 'PERPLEXITY_', 'BRAVE_', 'KEENABLE_', 'SEARXNG_'] },
  { id: 'browser', title: 'Browser automation', prefixes: ['BROWSERBASE_', 'BROWSER_USE_'] },
  { id: 'media', title: 'Images and video', prefixes: ['FAL_', 'KREA_'] },
  { id: 'voice', title: 'Voice', prefixes: ['VOICE_TOOLS_', 'ELEVENLABS_', 'MISTRAL_', 'PORCUPINE_'] },
  { id: 'memory', title: 'Memory services', prefixes: ['HONCHO_', 'HINDSIGHT_', 'SUPERMEMORY_', 'MEM0_', 'RETAINDB_', 'BRV_', 'OPENVIKING_'] },
  { id: 'code', title: 'Code hosting', prefixes: ['GITHUB_'] },
  { id: 'gateway', title: 'Tool gateway', prefixes: ['TOOL_GATEWAY_', 'CONNECTOR_GATEWAY_'] }
]

const isSecretName = (name: string) => /(KEY|TOKEN|SECRET|PASSWORD)$/.test(name)
const promptLabel = (name: string, info: EnvInfo) => sentence((info.prompt ?? info.description ?? words(name).toLowerCase()).replace(/\s*\((leave empty[^)]*|optional)\)\s*$/i, '').trim())

/** Every name Hermes knows as an API key or a setting kept in its .env file, filed for the API keys page. Built from
 *  Hermes's catalogue of variables and its provider registry; messaging platforms are left out (they have their own
 *  pages in native Desktop). */
export function keyCatalog(help: HelpDoc = HELP): KeySection[] {
  const entries = new Map<string, KeyEntry & { category: string }>()
  for (const [name, info] of Object.entries(help.env)) {
    entries.set(name, { name, label: promptLabel(name, info), description: info.description ?? '', url: info.url, secret: info.password ?? isSecretName(name), advanced: Boolean(info.advanced) && !/_API_KEY$/.test(name), category: info.category ?? 'other' })
  }
  const providerOf = new Map<string, string>()
  for (const p of help.providers) for (const name of p.env) {
    providerOf.set(name, p.name)
    const brand = p.name.replace(/\s+API$/, '') // the registry calls it "OpenAI API"; "OpenAI API API key" reads badly
    if (!entries.has(name)) entries.set(name, { name, label: `${brand} API key`, description: `The key Hermes uses to reach ${brand}.`, secret: true, advanced: false, category: 'provider' })
  }

  // Providers: one card per platform, keys matched by the longest prefix.
  const cards = new Map<string, KeyGroup & { priority: number; prefixes: string[] }>()
  for (const g of [OPENAI, ...help.providerGroups]) {
    const card = cards.get(g.name) ?? { id: g.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), title: g.name, description: g.description, url: g.docsUrl, keys: [], priority: g.priority, prefixes: [] }
    card.prefixes.push(g.prefix)
    cards.set(g.name, card)
  }
  const prefixes = [...cards.values()].flatMap(c => c.prefixes.map(prefix => ({ prefix, card: c }))).sort((a, b) => b.prefix.length - a.prefix.length)
  const tools = TOOL_GROUPS.map(g => ({ id: g.id, title: g.title, keys: [] as KeyEntry[], prefixes: g.prefixes }))
  const skills: KeyEntry[] = [], other: KeyEntry[] = []
  for (const entry of [...entries.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    const { category, ...key } = entry
    if (category === 'provider') {
      const hit = prefixes.find(p => key.name.startsWith(p.prefix))
      const card = hit?.card ?? (() => {
        const title = providerOf.get(key.name) ?? 'Other platforms'
        const made = cards.get(title) ?? { id: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), title, keys: [], priority: 100, prefixes: [] }
        cards.set(title, made)
        return made
      })()
      card.keys.push(key)
    } else if (category === 'tool') (tools.find(g => g.prefixes.some(p => key.name.startsWith(p))) ?? tools[tools.length - 1]).keys.push(key)
    else if (category === 'skill') skills.push(key)
    else other.push(key)
  }
  // The key itself before its address and region, so a card leads with what most people came to enter.
  const keyFirst = (a: KeyEntry, b: KeyEntry) => Number(a.advanced) - Number(b.advanced) || Number(b.secret) - Number(a.secret) || a.name.localeCompare(b.name)
  const rank = (title: string) => { const i = FIRST.indexOf(title); return i < 0 ? FIRST.length : i }
  // Hermes's catalogue gives some names the same words (ANTHROPIC_TOKEN and CLAUDE_CODE_OAUTH_TOKEN both read "anthropic
  // API key"). Three rows with one label cannot be told apart, so after the first, a repeated label becomes the name.
  const distinct = (keys: KeyEntry[]) => {
    const seen = new Set<string>()
    return keys.map(k => {
      const label = k.label.toLowerCase()
      if (!seen.has(label)) { seen.add(label); return k }
      let alt = sentence(words(k.name).toLowerCase())
      if (seen.has(alt.toLowerCase())) alt = `${k.label} (${k.name})`
      seen.add(alt.toLowerCase())
      return { ...k, label: alt, description: k.description.toLowerCase() === label ? '' : k.description }
    })
  }
  const providerCards = [...cards.values()].filter(c => c.keys.length)
    .sort((a, b) => rank(a.title) - rank(b.title) || a.priority - b.priority || a.title.localeCompare(b.title))
    .map(({ priority: _p, prefixes: _x, ...card }) => ({ ...card, keys: distinct(card.keys.sort(keyFirst)) }))
  return [
    { id: 'providers', title: 'Model platforms', blurb: 'Keys for the services that run the models. A model from a platform without a key cannot be picked.', groups: providerCards },
    { id: 'tools', title: 'Tools', blurb: 'Keys for the services Hermes\'s tools call: web search, browsers, images, voice, memory.', groups: tools.filter(g => g.keys.length).map(({ prefixes: _x, ...g }) => ({ ...g, keys: distinct(g.keys.sort(keyFirst)) })) },
    { id: 'skills', title: 'Skills', blurb: 'Keys that individual skills read.', groups: skills.length ? [{ id: 'skills', title: 'Skills', keys: distinct(skills) }] : [] },
    { id: 'other', title: 'Other settings in .env', blurb: 'Values Hermes reads from its .env file that are not keys for a service.', groups: other.length ? [{ id: 'other', title: 'Other', keys: distinct(other) }] : [] }
  ]
}

/** Keys matching a search, by name, label or what they are for. Every word must match somewhere. */
export function searchKeys(query: string, sections: KeySection[] = keyCatalog()): Array<{ group: KeyGroup; key: KeyEntry }> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  return sections.flatMap(s => s.groups).flatMap(group => group.keys.filter(key => {
    const hay = `${key.name} ${key.name.replace(/_/g, ' ')} ${key.label} ${key.description} ${group.title} ${group.description ?? ''}`.toLowerCase()
    return words.every(w => hay.includes(w))
  }).map(key => ({ group, key })))
}

/** The names the API keys page may write: exactly the ones in the catalogue. */
export const keyNames = (sections: KeySection[] = keyCatalog()): Set<string> => new Set(sections.flatMap(s => s.groups.flatMap(g => g.keys.map(k => k.name))))