/** Live words and the microphone's level while the window records (Hermes Desktop's live dictation, revision 81).
 *  Main opens the host's `/api/audio/transcribe-stream` when the host offers live STT (tickets and keys stay in main): a real
 *  wire's final transcript is the text, a `preview` (re-transcription for a provider with no wire, such as local Whisper) only
 *  shows words, and in every other case the recording goes to `/api/audio/transcribe` exactly as before. Partials are display
 *  only: nothing here is ever sent as a message by itself. */
import { registerMicAnalyser, speechFftSize } from './voiceSpectrum'

/** How long the end of a recording waits for the wire's final transcript before the recording is read instead (Desktop's values). */
export const LIVE_FINAL_MS = { dictation: 25_000, conversation: 1_500 } as const
/** ~1 s of 4096-sample chunks at 48 kHz: a voice-chat stream opened at speech onset keeps the first syllable. */
export const LIVE_PRE_ROLL = 12
const MAX_BUFFERED = 64

export interface LiveWords {
  push(chunk: ArrayBuffer): void
  /** The wire's final transcript; null for a preview, no wire, a failure or a timeout. Ends the words either way. */
  finish(timeoutMs: number): Promise<string | null>
  cancel(): void
}

/** One chunk of the microphone as s16le PCM, and its level on `levelOf`'s scale (0 to 1). */
export function pcmOf(input: Float32Array): { pcm: ArrayBuffer; level: number } {
  const pcm = new Int16Array(input.length)
  let sum = 0
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]))
    sum += s * s
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return { pcm: pcm.buffer, level: Math.min(1, (Math.sqrt(sum / (input.length || 1)) * 128) / 42) }
}

/** Taps `source` for PCM chunks; returns its close, or null where the platform has no ScriptProcessor (then nothing is live). */
export function tapPcm(context: AudioContext, source: AudioNode, onChunk: (pcm: ArrayBuffer, level: number) => void): (() => void) | null {
  try {
    const node = context.createScriptProcessor(4096, 1, 1)
    node.onaudioprocess = e => { const r = pcmOf(e.inputBuffer.getChannelData(0)); onChunk(r.pcm, r.level) }
    source.connect(node)
    node.connect(context.destination) // a tap runs only when connected through; it writes nothing, so nothing is heard
    return () => { node.onaudioprocess = null; try { source.disconnect(node); node.disconnect() } catch { /* already gone */ } }
  } catch { return null }
}

/** The live words of one recording. `preRoll`: audio heard just before it was opened. */
export function openLiveWords(purpose: 'dictation' | 'conversation', sampleRate: number, onPartial: (text: string) => void, preRoll: ArrayBuffer[] = []): LiveWords {
  const voice = window.voice
  let id: string | null = null
  let preview = false
  let ended = false // no more audio
  let gone = false // no more words either
  let off = () => {}
  let buffered = [...preRoll]
  const send = (chunk: ArrayBuffer) => { void voice.listenAudio(id as string, chunk).catch(() => {}) }
  const opening: Promise<string | null> = (voice?.listenStart ? voice.listenStart(purpose, sampleRate) : Promise.resolve(null))
    .catch(() => null)
    .then(r => {
      if (!r) { ended = true; buffered = []; return null } // no live words on this host: nothing is held for them
      if (gone) { void voice.listenCancel(r.listenId).catch(() => {}); return null }
      id = r.listenId
      preview = r.preview
      off = voice.onListenEvent(ev => { if (!gone && ev.listenId === id) onPartial(ev.text) })
      buffered.forEach(send)
      buffered = []
      return id
    })
  const cancel = () => {
    ended = gone = true
    off()
    buffered = []
    const mine = id
    id = null
    if (mine) void voice.listenCancel(mine).catch(() => {})
  }
  return {
    push: chunk => {
      if (ended) return
      if (id) send(chunk)
      else if (buffered.length < MAX_BUFFERED) buffered.push(chunk)
      else cancel() // Never accept a partial recording as a complete transcript.
    },
    async finish(timeoutMs) {
      ended = true
      let timer: ReturnType<typeof setTimeout> | undefined
      let stoppedCleanly = false
      const late = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), timeoutMs) })
      const final = opening.then(mine => (mine && !preview && !gone
        ? voice.listenStop(mine).then(r => { stoppedCleanly = true; return r.text }, () => null)
        : null))
      const text = await Promise.race([final, late])
      clearTimeout(timer)
      if (stoppedCleanly) {
        gone = true
        off()
        buffered = []
        id = null
      } else {
        cancel()
      }
      return text?.trim() || null // an empty final over a kept recording: the recording is read instead, as Desktop does
    },
    cancel
  }
}

/** A recording's own tap, beside its MediaRecorder: the level for the bars and the live words. Never throws: without Web Audio
 *  there are no bars and no words, and the recording is read as before. */
export function listenTo(stream: MediaStream, purpose: 'dictation' | 'conversation', onLevel: (level: number) => void, onPartial: (text: string) => void): { words: LiveWords | null; close(): void } {
  let context: AudioContext | null = null
  let source: MediaStreamAudioSourceNode
  try {
    context = new AudioContext()
    source = context.createMediaStreamSource(stream)
  } catch {
    void context?.close().catch(() => {})
    return { words: null, close: () => {} }
  }
  void context.resume().catch(() => {})
  let analyser: AnalyserNode | null = null
  let unregMic: (() => void) | null = null
  if (typeof context.createAnalyser === 'function') {
    try {
      analyser = context.createAnalyser()
      analyser.fftSize = speechFftSize(context.sampleRate)
      analyser.smoothingTimeConstant = 0
      source.connect(analyser)
      unregMic = registerMicAnalyser(analyser)
    } catch { analyser = null; unregMic = null }
  }
  let words: LiveWords | null = openLiveWords(purpose, context.sampleRate, onPartial)
  const untap = tapPcm(context, source, (pcm, level) => { onLevel(level); words?.push(pcm) })
  if (!untap) { words.cancel(); words = null }
  return {
    words,
    close: () => {
      unregMic?.()
      if (analyser) { try { source.disconnect(analyser) } catch { /* already gone */ } }
      untap?.()
      onLevel(0)
      void context.close().catch(() => {})
    }
  }
}