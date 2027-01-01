/**
 * Built-in Speech-to-Text (STT) and Text-to-Speech (TTS) provider registry for Settings -> Voice -> STT & TTS.
 * Mirrors Hermes's runtime handlers (`speech/synthesis/providers.py`, `openai_compatible.py`, `speech/transcription/settings.py`).
 */

export interface ProviderEnvSpec {
  /** Primary env var written when saving a new key, plus any accepted fallback/companion env vars. */
  name: string
  label: string
  optional?: boolean
}

export interface VoiceProviderSpec {
  /** The value written to `<stt|tts>.provider` (`nous` = the managed Nous Subscription row). */
  id: string
  name: string
  mode: 'local' | 'free' | 'cloud' | 'managed'
  /** Config section holding this provider's model/voice keys when it is not `id` (the Nous row rides the OpenAI path). */
  section?: string
  tagline: string
  /** Env vars Hermes checks for this provider (empty for local / keyless free providers). */
  envKeys: readonly ProviderEnvSpec[]
  /** Python package required in Hermes's venv for local or free backends. */
  localPackage?: string
  /** Exact CLI install instruction shown when a local package is not yet installed. */
  installHint?: string
  docsUrl?: string
  /** Optional provider-specific setup note shown when this provider is selected. */
  note?: string
}

/** Hermes's own readiness of one picker row (`/api/tools/toolsets/<stt|tts>/config`, the rows `hermes tools` and native Desktop show). */
export interface ProviderRowStatus { status: string; notEntitled?: boolean }

/** Non-secret live-voice readiness (`/api/audio/voice-live/status`): what native Desktop's call button starts. */
export interface VoiceLiveStatus {
  selected: string
  mode: string
  available: boolean
  engines: Record<string, { available: boolean; reason?: string }>
}

export interface VoiceEngineStatus {
  localPackages: Record<string, boolean>
  cudaDevices: number
  checked: boolean
  /** `auto`: what an UNSET stt.provider runs now (`nous`, `local`, `none`, `disabled`). */
  stt?: { auto?: string; rows: Record<string, ProviderRowStatus> }
  tts?: { rows: Record<string, ProviderRowStatus> }
  live?: VoiceLiveStatus
}

const NOUS_NOTE = 'Sign in to Nous Portal under Providers → Accounts; the plan must include managed speech.'

export const STT_PROVIDERS: readonly VoiceProviderSpec[] = [
  {
    id: 'local',
    name: 'Local (on-device)',
    mode: 'local',
    tagline: 'Free on-device faster-whisper transcription (uses CUDA GPU when available)',
    envKeys: [],
    localPackage: 'faster_whisper',
    installHint: 'Run "hermes tools" and select Local (on-device) under Speech-to-Text.'
  },
  {
    id: 'nous',
    name: 'Nous Subscription',
    mode: 'managed',
    section: 'openai',
    tagline: 'Managed OpenAI transcription billed to your Nous subscription (no API key)',
    envKeys: [],
    note: NOUS_NOTE
  },
  {
    id: 'groq',
    name: 'Groq',
    mode: 'cloud',
    tagline: 'Ultra-fast cloud Whisper Large v3 / Turbo',
    envKeys: [{ name: 'GROQ_API_KEY', label: 'Groq API key' }],
    docsUrl: 'https://console.groq.com/keys'
  },
  {
    id: 'openai',
    name: 'OpenAI',
    mode: 'cloud',
    tagline: 'Whisper-1, GPT-4o Transcribe & live streaming deltas',
    envKeys: [
      { name: 'VOICE_TOOLS_OPENAI_KEY', label: 'Voice OpenAI key (preferred)', optional: true },
      { name: 'OPENAI_API_KEY', label: 'Shared OpenAI API key' }
    ],
    docsUrl: 'https://platform.openai.com/api-keys',
    note: 'You can also point stt.openai.base_url at a local keyless OpenAI-compatible Whisper server.'
  },
  {
    id: 'mistral',
    name: 'Mistral',
    mode: 'cloud',
    tagline: 'Voxtral Mini multilingual cloud transcription',
    envKeys: [{ name: 'MISTRAL_API_KEY', label: 'Mistral API key' }],
    docsUrl: 'https://console.mistral.ai/api-keys'
  },
  {
    id: 'xai',
    name: 'xAI (Grok)',
    mode: 'cloud',
    tagline: 'Grok Voice Transcribe 2.0 with ITN & diarization',
    envKeys: [{ name: 'XAI_API_KEY', label: 'xAI API key (or xAI OAuth in Providers)' }],
    docsUrl: 'https://console.x.ai/'
  },
  {
    id: 'elevenlabs',
    name: 'ElevenLabs',
    mode: 'cloud',
    tagline: 'Scribe v2 transcription with audio-event tagging & diarization',
    envKeys: [{ name: 'ELEVENLABS_API_KEY', label: 'ElevenLabs API key' }],
    docsUrl: 'https://elevenlabs.io/app/settings/api-keys'
  },
  {
    id: 'deepinfra',
    name: 'DeepInfra',
    mode: 'cloud',
    tagline: 'Open-weight Whisper models via DeepInfra catalog',
    envKeys: [{ name: 'DEEPINFRA_API_KEY', label: 'DeepInfra API key' }],
    docsUrl: 'https://deepinfra.com/dash/api_keys'
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    mode: 'cloud',
    tagline: 'Gemini Transcribe 1, 93 languages; smart mode drops filler words and applies spoken corrections',
    envKeys: [
      { name: 'GEMINI_API_KEY', label: 'Gemini API key (Google AI Studio)' },
      { name: 'GOOGLE_API_KEY', label: 'Google API key (fallback)', optional: true }
    ],
    docsUrl: 'https://aistudio.google.com/app/apikey'
  }
]

/** Gemini TTS models Hermes adds audio tags for (`speech/synthesis/providers.py`): `[tags]` on 3.1, `<events>` on 3.8.
 *  An unset model is judged by Hermes's own schema default, never a constant newer than the connected gateway. */
export const geminiTakesTags = (model: string, fallback = ''): boolean => /gemini-3\.1.*tts|gemini-3\.8-flash(-lite)?-tts$/i.test(model || fallback)

export const TTS_PROVIDERS: readonly VoiceProviderSpec[] = [
  {
    id: 'gemini',
    name: 'Google Gemini',
    mode: 'cloud',
    tagline: '30 prebuilt voices, persona direction & expressive audio tags on Gemini 3.8 and 3.1',
    envKeys: [
      { name: 'GEMINI_API_KEY', label: 'Gemini API key (Google AI Studio)' },
      { name: 'GOOGLE_API_KEY', label: 'Google API key (fallback)', optional: true }
    ],
    docsUrl: 'https://aistudio.google.com/app/apikey',
    note: 'With Audio tags on, the Speech tags model adds <laugh> style cues on Gemini 3.8 and [laughs] style cues on 3.1; 2.5 Flash/Pro ignore them.'
  },
  {
    id: 'edge',
    name: 'Edge TTS',
    mode: 'free',
    tagline: 'Free Microsoft neural voices (no API key required)',
    envKeys: [],
    localPackage: 'edge_tts',
    installHint: 'Run "hermes tools" and select Edge TTS.'
  },
  {
    id: 'openai',
    name: 'OpenAI',
    mode: 'cloud',
    tagline: 'GPT Realtime 2.1 Mini, plus OpenAI-compatible servers. GPT-4o Mini TTS and TTS-1 retire 2027-01-06',
    envKeys: [
      { name: 'VOICE_TOOLS_OPENAI_KEY', label: 'Voice OpenAI key (preferred)', optional: true },
      { name: 'OPENAI_API_KEY', label: 'Shared OpenAI API key' }
    ],
    docsUrl: 'https://platform.openai.com/api-keys'
  },
  {
    id: 'nous',
    name: 'Nous Subscription',
    mode: 'managed',
    section: 'openai',
    tagline: 'Managed OpenAI TTS billed to your Nous subscription (no API key)',
    envKeys: [],
    note: NOUS_NOTE
  },
  {
    id: 'elevenlabs',
    name: 'ElevenLabs',
    mode: 'cloud',
    tagline: 'Eleven v3 / Flash v2.5 / Multilingual v2 studio voices',
    envKeys: [{ name: 'ELEVENLABS_API_KEY', label: 'ElevenLabs API key' }],
    docsUrl: 'https://elevenlabs.io/app/settings/api-keys'
  },
  {
    id: 'xai',
    name: 'xAI (Grok)',
    mode: 'cloud',
    tagline: 'Grok TTS with custom cloned voices & expressive speech tags',
    envKeys: [{ name: 'XAI_API_KEY', label: 'xAI API key (preferred over OAuth for /v1/tts)' }],
    docsUrl: 'https://console.x.ai/'
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    mode: 'cloud',
    tagline: 'Speech-02 HD / Turbo with global & CN endpoints',
    envKeys: [
      { name: 'MINIMAX_API_KEY', label: 'MiniMax Global API key' },
      { name: 'MINIMAX_CN_API_KEY', label: 'MiniMax China API key', optional: true },
      { name: 'MINIMAX_GROUP_ID', label: 'MiniMax Group ID', optional: true }
    ],
    docsUrl: 'https://www.minimax.io/'
  },
  {
    id: 'mistral',
    name: 'Mistral',
    mode: 'cloud',
    tagline: 'Voxtral Mini TTS with native Opus output',
    envKeys: [{ name: 'MISTRAL_API_KEY', label: 'Mistral API key' }],
    docsUrl: 'https://console.mistral.ai/api-keys'
  },
  {
    id: 'deepinfra',
    name: 'DeepInfra',
    mode: 'cloud',
    tagline: 'Hosted open-weight TTS models via live DeepInfra catalog',
    envKeys: [{ name: 'DEEPINFRA_API_KEY', label: 'DeepInfra API key' }],
    docsUrl: 'https://deepinfra.com/dash/api_keys'
  },
  {
    id: 'piper',
    name: 'Piper',
    mode: 'local',
    tagline: 'Fast local neural TTS across 44 languages',
    envKeys: [],
    localPackage: 'piper',
    installHint: 'Run "hermes tools" and select Piper under TTS to install piper-tts.'
  },
  {
    id: 'kittentts',
    name: 'KittenTTS',
    mode: 'local',
    tagline: 'Lightweight local ONNX TTS (25–80 MB, 8 voices)',
    envKeys: [],
    localPackage: 'kittentts',
    installHint: 'Run "hermes tools" and select KittenTTS under TTS to install kittentts.'
  },
  {
    id: 'neutts',
    name: 'NeuTTS',
    mode: 'local',
    tagline: 'Local on-device voice cloning TTS (requires espeak-ng)',
    envKeys: [],
    localPackage: 'neutts',
    installHint: 'Run "hermes setup tts" and select NeuTTS to install neutts.'
  }
]

export const LOCAL_TTS_PROVIDERS = new Set(['piper', 'kittentts', 'neutts'])

export interface EnvInfoLite {
  is_set?: boolean
  redacted_value?: string | null
  description?: string
}

export type ProviderAvailabilityKind = 'ready' | 'needs-key' | 'needs-auth' | 'not-installed' | 'unknown'

/** A state that still needs the person: a key, a sign-in or an install. */
export const needsAction = (kind?: ProviderAvailabilityKind): boolean => kind === 'needs-key' || kind === 'needs-auth' || kind === 'not-installed'

const readyLabel = (spec: VoiceProviderSpec, engines?: VoiceEngineStatus): string =>
  spec.id === 'local' && (engines?.cudaDevices ?? 0) > 0 ? 'Ready · CUDA GPU detected'
    : spec.mode === 'free' ? 'Free · Ready' : spec.mode === 'local' ? 'Local · Ready' : spec.mode === 'managed' ? 'Ready · Nous' : 'Ready'

/** Live availability of a voice provider: a saved key the runtime accepts, else Hermes's own row readiness (sign-ins,
 *  Nous entitlement, installs; pass `kind`), else `.env` and Hermes's installed local packages. */
export function providerAvailability(
  spec: VoiceProviderSpec,
  env: Record<string, EnvInfoLite>,
  engines?: VoiceEngineStatus,
  kind?: 'stt' | 'tts'
): { kind: ProviderAvailabilityKind; label: string } {
  // Hermes's row lists one key (VOICE_TOOLS_OPENAI_KEY, GEMINI_API_KEY); the runtime also takes the fallbacks listed here.
  if (spec.envKeys.some(k => Boolean(env[k.name]?.is_set))) return { kind: 'ready', label: 'Ready' }
  const row = kind ? engines?.[kind]?.rows[spec.id] : undefined
  if (row?.status === 'ready') return { kind: 'ready', label: readyLabel(spec, engines) }
  if (row?.status === 'needs_keys') return { kind: 'needs-key', label: 'Needs API key' }
  if (row?.status === 'needs_auth') return { kind: 'needs-auth', label: row.notEntitled ? 'Not in your plan' : spec.envKeys.length ? 'Needs sign-in or key' : 'Needs sign-in' }
  if (row?.status === 'needs_setup') return { kind: 'not-installed', label: spec.localPackage || spec.mode === 'local' ? 'Not installed' : 'Needs setup' }
  if (spec.mode === 'managed') return { kind: 'unknown', label: 'Nous sign-in' }
  if (spec.mode === 'cloud' && spec.envKeys.length > 0) return { kind: 'needs-key', label: 'Needs API key' }
  if (spec.localPackage && engines?.checked) {
    if (engines.localPackages[spec.localPackage] === false) {
      return { kind: 'not-installed', label: 'Not installed' }
    }
    return { kind: 'ready', label: readyLabel(spec, engines) }
  }
  return spec.mode === 'free'
    ? { kind: 'ready', label: 'Free' }
    : { kind: 'unknown', label: 'Local' }
}

/** Whether a provider has its required credentials/packages ready. */
export function providerReady(spec: VoiceProviderSpec, env: Record<string, EnvInfoLite>, engines?: VoiceEngineStatus, kind?: 'stt' | 'tts'): boolean {
  return providerAvailability(spec, env, engines, kind).kind === 'ready'
}

/** What native Desktop names each live engine (`voice.voice_chat_mode`). */
export const LIVE_ENGINE_NAMES: Record<string, string> = {
  'gpt-live': 'GPT-Live', 'grok-live': 'Grok Voice', 'gemini-live': 'Gemini Live', 'elevenlabs-live': 'ElevenLabs Realtime'
}

/** What native Desktop's call button starts now, from Hermes's resolved mode (Auto already picked). */
export function desktopCallSummary(live: VoiceLiveStatus): string {
  const name = LIVE_ENGINE_NAMES[live.mode]
  if (!name) return 'Native Desktop calls use Voice Chat (chained, not live).'
  return live.available ? `Native Desktop calls use ${name} live voice.` : `Native Desktop is set to ${name}, which is not ready, so its calls use Voice Chat.`
}
