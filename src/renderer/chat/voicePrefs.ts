import { create } from 'zustand'
import { parsePrefs, type Prefs } from './voiceLoop'

export const VOICE_PREFS_KEY = 'hermes-workstation:v1:voice'

export type SpherePalette = 'adaptive' | 'brass' | 'ember' | 'sage' | 'cobalt' | 'frost' | 'aurora' | 'ink'
export type SphereQuality = 'eco' | 'balanced' | 'fine'
export type SphereFps = 15 | 24 | 30 | 45

export interface VisualizerPrefs {
  enabled: boolean
  palette: SpherePalette
  quality: SphereQuality
  fps: SphereFps
  /** Sphere visual scale percentage inside its slot (75 to 115). */
  size: number
  sensitivity: number
  depth: number
  rotation: number
  dotSize: number
  gate: number
  release: number
  reducedMotion: boolean
}

export const SPHERE_PALETTES: ReadonlyArray<{ id: SpherePalette; label: string; short: string; group: 'theme' | 'warm' | 'cool' | 'expressive'; note: string }> = [
  { id: 'adaptive', label: 'Match Theme', short: 'Theme', group: 'theme', note: 'Follows active Warm/Cool and Dark/Light appearance automatically' },
  { id: 'brass', label: 'Warm Brass', short: 'Brass', group: 'warm', note: 'Warm burnished brass, amber, and champagne tuned for dark and light modes' },
  { id: 'ember', label: 'Warm Ember', short: 'Ember', group: 'warm', note: 'Terracotta, warm coral, and sunlit gold tuned for dark and light modes' },
  { id: 'sage', label: 'Jade & Sage', short: 'Sage', group: 'warm', note: 'Calm forest emerald, jade, and warm mist tuned for dark and light modes' },
  { id: 'cobalt', label: 'Steel Cobalt', short: 'Cobalt', group: 'cool', note: 'Cool steel cobalt, cerulean, and glacier tones for dark and light modes' },
  { id: 'frost', label: 'Arctic Frost', short: 'Frost', group: 'cool', note: 'Crisp ocean azure, cyan, and arctic mint tuned for dark and light modes' },
  { id: 'aurora', label: 'Aurora', short: 'Aurora', group: 'expressive', note: 'Signature four-band rose, violet, cyan, and seafoam gradient' },
  { id: 'ink', label: 'Graphite Ink', short: 'Graphite', group: 'theme', note: 'Minimal monochrome tone-matched to active Warm or Cool appearance' }
]

export const SPHERE_QUALITY: ReadonlyArray<{ id: SphereQuality; label: string; points: string }> = [
  { id: 'eco', label: 'Eco', points: '4.6k pts' },
  { id: 'balanced', label: 'Balanced', points: '11.6k pts' },
  { id: 'fine', label: 'Fine', points: '21.6k pts' }
]

export const SPHERE_FPS: readonly SphereFps[] = [15, 24, 30, 45]

export const VISUALIZER_LIMITS = {
  size: [75, 115, 5],
  sensitivity: [25, 400, 5],
  depth: [0, 200, 5],
  rotation: [0, 100, 5],
  dotSize: [70, 140, 5],
  gate: [-80, -40, 1],
  release: [70, 400, 5]
} as const

export const DEFAULT_VISUALIZER_PREFS: VisualizerPrefs = {
  enabled: true,
  palette: 'adaptive',
  quality: 'balanced',
  fps: 24,
  size: 100,
  sensitivity: 100,
  depth: 85,
  rotation: 30,
  dotSize: 100,
  gate: -62,
  release: 165,
  reducedMotion: false
}

const PALETTE_SET = new Set<string>(SPHERE_PALETTES.map(p => p.id))
const QUALITY_SET = new Set<string>(SPHERE_QUALITY.map(q => q.id))
const FPS_SET = new Set<number>(SPHERE_FPS)

function snapLimit(raw: unknown, bounds: readonly [number, number, number], fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  const [low, high, step] = bounds
  return Math.max(low, Math.min(high, low + step * Math.round((raw - low) / step)))
}

export function normalizeVisualizerPrefs(input: unknown): VisualizerPrefs {
  const next: VisualizerPrefs = { ...DEFAULT_VISUALIZER_PREFS }
  if (!input || typeof input !== 'object') return next
  const raw = input as Record<string, unknown>
  if (typeof raw.enabled === 'boolean') next.enabled = raw.enabled
  if (typeof raw.reducedMotion === 'boolean') next.reducedMotion = raw.reducedMotion
  if (typeof raw.palette === 'string' && PALETTE_SET.has(raw.palette)) next.palette = raw.palette as SpherePalette
  if (typeof raw.quality === 'string' && QUALITY_SET.has(raw.quality)) next.quality = raw.quality as SphereQuality
  if (typeof raw.fps === 'number' && FPS_SET.has(raw.fps)) next.fps = raw.fps as SphereFps
  next.size = snapLimit(raw.size, VISUALIZER_LIMITS.size, next.size)
  next.sensitivity = snapLimit(raw.sensitivity, VISUALIZER_LIMITS.sensitivity, next.sensitivity)
  next.depth = snapLimit(raw.depth, VISUALIZER_LIMITS.depth, next.depth)
  next.rotation = snapLimit(raw.rotation, VISUALIZER_LIMITS.rotation, next.rotation)
  next.dotSize = snapLimit(raw.dotSize, VISUALIZER_LIMITS.dotSize, next.dotSize)
  next.gate = snapLimit(raw.gate, VISUALIZER_LIMITS.gate, next.gate)
  next.release = snapLimit(raw.release, VISUALIZER_LIMITS.release, next.release)
  return next
}

export interface VoiceHardwarePrefs {
  /** Preferred microphone `deviceId`, or `''` for Windows system default. */
  inputDeviceId: string
  /** Friendly remembered name of the preferred microphone (for status display before mic permission opens). */
  inputDeviceLabel: string
  /** Preferred speaker `deviceId` for `setSinkId`, or `''` for Windows system default. */
  outputDeviceId: string
  /** Playback volume (0.1 to 1.0). */
  volume: number
  /** Playback speed (0.75 to 1.5). */
  playbackRate: number
  /** Pause length (ms) that ends a spoken sentence in hands-free voice chat (600 to 4000). */
  silenceMs: number
  /** Saying "stop", "stop listening", or "end conversation" ends hands-free voice chat instead of sending it. */
  stopPhrases: boolean
  /** Parallel conversational narrator: speaks articulate 80 s insight updates while Hermes works and summarizes replies instead of reading verbatim. */
  narrateProgress: boolean
  /** Hold Left Alt while the message box is focused to record and send voice input; releasing stops the mic while keeping TTS active. */
  pushToTalk: boolean
  /** Matrix Sphere 3D voice visualizer settings for TTS and STT. */
  visualizer: VisualizerPrefs
}

export type VoicePrefs = Prefs & VoiceHardwarePrefs

export const DEFAULT_HARDWARE_PREFS: VoiceHardwarePrefs = {
  inputDeviceId: '',
  inputDeviceLabel: '',
  outputDeviceId: '',
  volume: 1,
  playbackRate: 1,
  silenceMs: 1200,
  stopPhrases: true,
  narrateProgress: true,
  pushToTalk: true,
  visualizer: DEFAULT_VISUALIZER_PREFS
}

const clamp = (n: unknown, min: number, max: number, fallback: number): number =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback

export function parseVoicePrefs(raw: string | null): VoicePrefs {
  const base = parsePrefs(raw)
  try {
    const p = JSON.parse(raw ?? '{}')
    return {
      ...base,
      conversation: false, // never open the microphone automatically at launch
      inputDeviceId: typeof p?.inputDeviceId === 'string' ? p.inputDeviceId : '',
      inputDeviceLabel: typeof p?.inputDeviceLabel === 'string' ? p.inputDeviceLabel : '',
      outputDeviceId: typeof p?.outputDeviceId === 'string' ? p.outputDeviceId : '',
      volume: clamp(p?.volume, 0.1, 1, DEFAULT_HARDWARE_PREFS.volume),
      playbackRate: clamp(p?.playbackRate, 0.75, 1.5, DEFAULT_HARDWARE_PREFS.playbackRate),
      silenceMs: Math.round(clamp(p?.silenceMs, 600, 4000, DEFAULT_HARDWARE_PREFS.silenceMs)),
      stopPhrases: p?.stopPhrases !== false,
      narrateProgress: p?.narrateProgress !== false,
      pushToTalk: p?.pushToTalk !== false,
      visualizer: normalizeVisualizerPrefs(p?.visualizer)
    }
  } catch {
    return { ...base, conversation: false, ...DEFAULT_HARDWARE_PREFS, visualizer: { ...DEFAULT_VISUALIZER_PREFS } }
  }
}

function readStored(): VoicePrefs {
  try { return parseVoicePrefs(localStorage.getItem(VOICE_PREFS_KEY)) } catch { return parseVoicePrefs(null) }
}

function writeStored(prefs: VoicePrefs): void {
  try {
    // Persist every preference except `conversation` (always starts off at launch).
    localStorage.setItem(VOICE_PREFS_KEY, JSON.stringify({ ...prefs, conversation: false }))
  } catch { /* a blocked store only loses persistence */ }
}

export interface PttSpeechState {
  /** The conversation the Hold Left Alt message was sent in. Leaving it ends the one-shot voice. */
  sessionId: string
  /** True when voice message was queued behind an already-running typed turn; flips false as soon as the queued voice turn starts. */
  skipCurrentTurn: boolean
}

interface VoiceStoreState {
  prefs: VoicePrefs
  muted: boolean
  dictating: boolean
  hasMic: boolean | null
  /** Transient TTS state armed only when a Hold Left Alt message is successfully submitted, so spoken updates & reply continue after the mic closes. */
  pttSpeech: PttSpeechState | null
  set(change: Partial<VoicePrefs>): void
  setVisualizer(change: Partial<VisualizerPrefs>): void
  resetVisualizer(): void
  setMuted(muted: boolean): void
  setDictationMeta(meta: { dictating?: boolean; hasMic?: boolean | null }): void
  armPttSpeech(sessionId: string, skipCurrentTurn?: boolean): void
  promotePttSpeech(): void
  /** Clears `pttSpeech`; when `only` is given, clears only if that exact arming is still active (identity guard). */
  clearPttSpeech(only?: PttSpeechState): void
}

export const useVoicePrefs = create<VoiceStoreState>((set, get) => ({
  prefs: readStored(),
  muted: false,
  dictating: false,
  hasMic: null,
  pttSpeech: null,
  set: change => {
    const prev = get().prefs
    const next: VoicePrefs = {
      ...prev,
      ...change,
      volume: clamp(change.volume ?? prev.volume, 0.1, 1, 1),
      playbackRate: clamp(change.playbackRate ?? prev.playbackRate, 0.75, 1.5, 1),
      silenceMs: Math.round(clamp(change.silenceMs ?? prev.silenceMs, 600, 4000, 1200)),
      visualizer: change.visualizer ? normalizeVisualizerPrefs({ ...prev.visualizer, ...change.visualizer }) : prev.visualizer
    }
    writeStored(next)
    set(s => ({ prefs: next, muted: next.conversation ? s.muted : false, ...(next.conversation ? { pttSpeech: null } : {}) }))
  },
  setVisualizer: change => {
    const prev = get().prefs
    const next: VoicePrefs = { ...prev, visualizer: normalizeVisualizerPrefs({ ...prev.visualizer, ...change }) }
    writeStored(next)
    set({ prefs: next })
  },
  resetVisualizer: () => {
    const prev = get().prefs
    const next: VoicePrefs = { ...prev, visualizer: { ...DEFAULT_VISUALIZER_PREFS } }
    writeStored(next)
    set({ prefs: next })
  },
  setMuted: muted => set({ muted }),
  setDictationMeta: meta => set(s => ({
    dictating: meta.dictating !== undefined ? meta.dictating : s.dictating,
    hasMic: meta.hasMic !== undefined ? meta.hasMic : s.hasMic
  })),
  armPttSpeech: (sessionId, skipCurrentTurn = false) => set({ pttSpeech: { sessionId, skipCurrentTurn } }),
  promotePttSpeech: () => set(s => (s.pttSpeech?.skipCurrentTurn ? { pttSpeech: { ...s.pttSpeech, skipCurrentTurn: false } } : s)),
  clearPttSpeech: only => set(s => (s.pttSpeech && (!only || s.pttSpeech === only) ? { pttSpeech: null } : s))
}))

if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.key !== VOICE_PREFS_KEY && event.key !== null) return
    const parsed = readStored()
    useVoicePrefs.setState(s => ({ prefs: { ...parsed, conversation: s.prefs.conversation } }))
  })
}

/** Builds WebRTC audio constraints honoring the selected microphone via `ideal` (gracefully falls back to OS default if unplugged). */
export function audioConstraints(inputDeviceId?: string): MediaTrackConstraints {
  const base: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true }
  return inputDeviceId ? { ...base, deviceId: { ideal: inputDeviceId } } : base
}

export const DEFAULT_STOP_PHRASES = ['stop', 'stop listening', 'end conversation', 'end voice chat', 'cancel voice'] as const

/** True when a spoken transcript is strictly a bare stop command (case- and punctuation-insensitive). */
export function isStopPhrase(text: string, phrases: readonly string[] = DEFAULT_STOP_PHRASES): boolean {
  const clean = text.toLowerCase().replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!clean) return false
  return phrases.some(p => p.toLowerCase().trim() === clean)
}

export const SILENCE_CHOICES: ReadonlyArray<{ ms: number; label: string }> = [
  { ms: 800, label: '0.8 s (fast)' },
  { ms: 1200, label: '1.2 s (default)' },
  { ms: 1800, label: '1.8 s (relaxed)' },
  { ms: 2500, label: '2.5 s (long pauses)' }
]

export const SPEED_CHOICES = [0.85, 1, 1.15, 1.25, 1.4] as const

export const GEMINI_VOICES: readonly string[] = [
  'Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Leda', 'Orus', 'Aoede', 'Callirrhoe', 'Autonoe',
  'Enceladus', 'Iapetus', 'Umbriel', 'Algieba', 'Despina', 'Erinome', 'Algenib', 'Rasalgethi',
  'Laomedeia', 'Achernar', 'Alnilam', 'Schedar', 'Gacrux', 'Pulcherrima', 'Achird',
  'Zubenelgenubi', 'Vindemiatrix', 'Sadachbia', 'Sadaltager', 'Sulafat'
]

/** Curated suggestions matching Hermes's runtime catalogs (`speech/synthesis/providers.py`, `speech/transcription/settings.py`, Desktop `constants.ts`). */
export const VOICE_FIELD_PRESETS: Record<string, readonly string[]> = {
  'voice.voice_chat_mode': ['auto', 'chained', 'gpt-live', 'grok-live', 'gemini-live', 'elevenlabs-live'],
  'voice.streaming_stt': ['auto', 'on', 'off'],
  'voice.gpt_live.model': ['gpt-live-1.2', 'gpt-live-1.1', 'gpt-live-1'],
  'voice.gpt_live.voice': [
    'marin', 'cedar', 'quartz', 'ripple', 'vesper', 'willow', 'stone',
    'gleam', 'meridian', 'bossa', 'tempo', 'beacon', 'delta', 'cinder'
  ],
  'voice.grok_live.voice': ['eve', 'ara', 'rex', 'sal', 'leo'],
  'voice.gemini_live.model': ['gemini-3.8-live', 'gemini-4-live', 'gemini-3.1-flash-live-preview', 'gemini-2.5-flash-native-audio-latest'],
  'voice.gemini_live.voice': GEMINI_VOICES,
  'voice.elevenlabs_live.model': ['eleven_realtime_v1_mini', 'eleven_realtime_v1_max'],
  'stt.provider': ['local', 'groq', 'openai', 'nous', 'mistral', 'xai', 'elevenlabs', 'deepinfra', 'gemini'],
  'stt.local.model': ['base', 'tiny', 'small', 'medium', 'large-v3', 'turbo'],
  'stt.openai.model': ['gpt-transcribe', 'gpt-4o-mini-transcribe', 'gpt-4o-transcribe', 'whisper-1'],
  'stt.openai.streaming_model': ['gpt-live-transcribe', 'gpt-transcribe', 'gpt-4o-transcribe', 'gpt-4o-mini-transcribe'],
  'stt.groq.model': ['whisper-large-v3-turbo', 'whisper-large-v3'],
  'stt.mistral.model': ['voxtral-mini-latest', 'voxtral-mini-2602'],
  'stt.xai.model': ['grok-voice-transcribe-2.0', 'grok-voice-transcribe-1.0'],
  'stt.elevenlabs.model_id': ['scribe_v2', 'scribe_v1'],
  'tts.gemini.model': [
    'gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts', 'gemini-3.1-flash-tts-preview',
    'gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts'
  ],
  'tts.gemini.voice': GEMINI_VOICES,
  'tts.edge.voice': [
    'en-US-AriaNeural', 'en-US-JennyNeural', 'en-US-AndrewNeural', 'en-US-BrianNeural',
    'en-US-GuyNeural', 'en-GB-SoniaNeural', 'en-US-EmmaMultilingualNeural', 'en-US-AvaMultilingualNeural'
  ],
  // gpt-realtime-2.1-mini is offered only on Hermes builds that can synthesize with it (not 1.1.2); a saved id stays visible in the box.
  'tts.openai.model': ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd'],
  'tts.openai.voice': ['alloy', 'ash', 'ballad', 'cedar', 'coral', 'echo', 'fable', 'marin', 'nova', 'onyx', 'sage', 'shimmer', 'verse'],
  'tts.elevenlabs.model_id': [
    'eleven_v3', 'eleven_ttv_v3', 'eleven_multilingual_v2',
    'eleven_turbo_v2_5', 'eleven_turbo_v2', 'eleven_flash_v2_5', 'eleven_flash_v2'
  ],
  'tts.xai.voice_id': [
    'eve', 'altair', 'ara', 'atlas', 'aurora', 'carina', 'castor', 'celeste', 'cosmo',
    'helios', 'helix', 'iris', 'kepler', 'leo', 'liora', 'lumen', 'luna', 'lux',
    'naksh', 'orion', 'perseus', 'rex', 'rigel', 'sal', 'sirius', 'ursa', 'zagan', 'zenith'
  ],
  'tts.minimax.model': ['speech-02-hd', 'speech-02-turbo'],
  'tts.minimax.voice_id': ['English_expressive_narrator'],
  'tts.mistral.model': ['voxtral-mini-tts-2603'],
  'tts.neutts.model': ['neuphonic/neutts-air-q4-gguf', 'neuphonic/neutts-air-q8-gguf', 'neuphonic/neutts-air'],
  'tts.neutts.device': ['cpu', 'cuda', 'mps'],
  'tts.kittentts.model': [
    'KittenML/kitten-tts-nano-0.8-int8',
    'KittenML/kitten-tts-micro-0.8-int8',
    'KittenML/kitten-tts-mini-0.8-int8'
  ],
  'tts.kittentts.voice': ['Jasper', 'Bella', 'Luna', 'Bruno', 'Rosie', 'Hugo', 'Kiki', 'Leo'],
  'tts.piper.voice': ['en_US-lessac-medium', 'en_US-amy-medium', 'en_US-ryan-high', 'en_GB-alan-medium']
}

/** Short contextual hints shown beside key voice model presets in the glass combobox. */
export const VOICE_PRESET_NOTES: Record<string, string> = {
  'turbo': 'Fast + best accuracy',
  'large-v3': 'Max accuracy',
  'medium': 'Balanced',
  'small': 'Fast',
  'base': 'Light default',
  'tiny': 'Fastest, rough',
  'gpt-live-1.2': 'Nous credits',
  'gemini-3.8-flash-tts': 'Default · audio tags',
  'gemini-3.8-flash-lite-tts': 'Lite · audio tags',
  'gemini-3.1-flash-tts-preview': 'Retires 2027-01-30',
  'gemini-2.5-flash-preview-tts': 'Retires 2027-01-30',
  'gemini-2.5-pro-preview-tts': 'Retires 2027-01-30',
  'eleven_v3': 'Most expressive',
  'eleven_ttv_v3': 'Text-to-voice v3',
  'eleven_flash_v2_5': 'Ultra-low latency',
  'eleven_flash_v2': 'Low latency',
  'eleven_turbo_v2_5': 'Fast + quality',
  'eleven_turbo_v2': 'Fast legacy',
  'eleven_multilingual_v2': 'Default · 29 langs',
  'gpt-4o-mini-tts': 'Retires 2027-01-06',
  'tts-1': 'Retires 2027-01-06',
  'tts-1-hd': 'Retires 2027-01-06',
  'whisper-1': 'Retires 2027-02-26',
  'gpt-4o-transcribe': 'Retires 2027-02-26',
  'gpt-4o-mini-transcribe': 'Retires 2027-02-26',
  'whisper-large-v3-turbo': 'Fastest',
  'whisper-large-v3': 'Max accuracy',
  'grok-voice-transcribe-2.0': 'Default',
  'grok-voice-transcribe-1.0': 'Legacy',
  'eve': 'Female · default',
  'ara': 'Female', 'aurora': 'Female', 'carina': 'Female', 'celeste': 'Female', 'iris': 'Female',
  'liora': 'Female', 'luna': 'Female', 'ursa': 'Female',
  'altair': 'Male', 'atlas': 'Male', 'castor': 'Male', 'cosmo': 'Male', 'helios': 'Male',
  'helix': 'Male', 'kepler': 'Male', 'leo': 'Male', 'lumen': 'Male', 'lux': 'Male',
  'naksh': 'Male', 'orion': 'Male', 'perseus': 'Male', 'rex': 'Male', 'rigel': 'Male',
  'sal': 'Male', 'sirius': 'Male', 'zagan': 'Male', 'zenith': 'Male'
}

/** Voices supported by OpenAI's legacy `tts-1` / `tts-1-hd` models (narrowed automatically from the 13 `gpt-4o-mini-tts` voices). */
export const OPENAI_TTS1_VOICES = new Set(['alloy', 'ash', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer'])
/** Voices the Realtime API (`gpt-realtime*`) refuses. */
export const OPENAI_SPEECH_ONLY_VOICES = new Set(['fable', 'nova', 'onyx'])