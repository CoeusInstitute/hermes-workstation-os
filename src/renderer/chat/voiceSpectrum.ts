/** Four-band speech FFT analysis and live TTS/STT AnalyserNode registry.
 *  Pure visual bands (Body 80-300 Hz, Vowels 300-1000 Hz, Clarity 1000-3500 Hz, Air 3500-8000 Hz).
 *  This module never creates an AudioContext or opens a microphone; host speech/mic paths register their existing nodes. */

export const SPEECH_BAND_EDGES = [80, 300, 1000, 3500, 8000] as const
const BAND_PEAKS = [-15, -17, -22, -29] as const // high-frequency consonants need extra gain

/** Choose an FFT window size with enough low-frequency resolution for the 80-300 Hz Body band. */
export function speechFftSize(sampleRate?: number): number {
  const rate = typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48_000
  return rate <= 24_000 ? 512 : rate <= 48_000 ? 1024 : rate <= 96_000 ? 2048 : 4096
}

/** Map Hz band boundaries onto FFT bin indices, clamped at Nyquist. */
export function binEdges(sampleRate: number, fftSize: number): number[] {
  const nyquistBin = fftSize / 2
  const rate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48_000
  return SPEECH_BAND_EDGES.map(hz => Math.min(nyquistBin, Math.ceil((hz * fftSize) / rate)))
}

/** Sum dB bins in power space per band, apply noise gate and gain, and clamp each band to 0..1. Reuses `out`. */
export function readBands(
  db: Float32Array,
  edges: readonly number[],
  out: Float32Array,
  gain: number,
  gate: number
): Float32Array {
  for (let b = 0; b < 4; b++) {
    let power = 0
    for (let i = edges[b]; i < edges[b + 1]; i++) {
      if (db[i] > -110) power += 10 ** (db[i] / 10)
    }
    const level = 10 * Math.log10(power + 1e-15)
    const span = BAND_PEAKS[b] - gate
    const fraction = span > 0 ? (level - gate) / span : 0
    const raw = fraction * gain
    // Soft-knee compression above 0.65 preserves frequency contrast even at high Sensitivity (up to 400%).
    out[b] = raw <= 0 ? 0 : raw <= 0.65 ? raw : 0.65 + 0.35 * (1 - Math.exp(-(raw - 0.65) / 0.9))
  }
  return out
}

/** Fast attack (34 ms) to catch consonants, configurable release to smooth decay; settles cleanly to exact zero. */
export function smoothBands(
  current: Float32Array,
  next: ArrayLike<number>,
  elapsedMs: number,
  releaseMs: number
): number {
  const dt = Math.max(0, elapsedMs)
  const rise = 1 - Math.exp(-dt / 34)
  const fall = 1 - Math.exp(-dt / Math.max(1, releaseMs))
  let peak = 0
  for (let i = 0; i < 4; i++) {
    const delta = next[i] - current[i]
    current[i] += delta * (delta > 0 ? rise : fall)
    if (current[i] < 0.003) current[i] = 0
    if (current[i] > peak) peak = current[i]
  }
  return peak
}

interface TapSlot {
  analyser: AnalyserNode
  isMuted?: () => boolean
  bins: Float32Array<ArrayBuffer>
  edges: number[]
  fftSize: number
  sampleRate: number
}

let ttsSlot: TapSlot | null = null
let sttSlot: TapSlot | null = null
const sttListeners = new Set<() => void>()

function makeSlot(analyser: AnalyserNode, isMuted?: () => boolean): TapSlot {
  const fftSize = Number.isFinite(analyser.fftSize) && analyser.fftSize > 0 ? analyser.fftSize : 1024
  const sampleRate = analyser.context?.sampleRate || 48_000
  const binCount = analyser.frequencyBinCount || fftSize / 2
  return {
    analyser,
    isMuted,
    bins: new Float32Array(binCount),
    edges: binEdges(sampleRate, fftSize),
    fftSize,
    sampleRate
  }
}

function readSlot(slot: TapSlot | null, out: Float32Array, gain: number, gate: number): boolean {
  if (!slot) return false
  const { analyser, isMuted } = slot
  if (typeof analyser.getFloatFrequencyData !== 'function') return false
  if (analyser.context && analyser.context.state !== 'running') {
    out.fill(0)
    return true
  }
  if (isMuted?.()) {
    out.fill(0)
    return true
  }
  const fftSize = Number.isFinite(analyser.fftSize) && analyser.fftSize > 0 ? analyser.fftSize : slot.fftSize
  const sampleRate = analyser.context?.sampleRate || slot.sampleRate
  const binCount = analyser.frequencyBinCount || fftSize / 2
  if (slot.bins.length !== binCount) slot.bins = new Float32Array(binCount)
  if (slot.fftSize !== fftSize || slot.sampleRate !== sampleRate) {
    slot.fftSize = fftSize
    slot.sampleRate = sampleRate
    slot.edges = binEdges(sampleRate, fftSize)
  }
  try {
    analyser.getFloatFrequencyData(slot.bins)
    readBands(slot.bins, slot.edges, out, gain, gate)
    return true
  } catch {
    return false
  }
}

/** Register the active TTS speaker AnalyserNode; returns an identity-guarded disposer. */
export function registerSpeechAnalyser(analyser: AnalyserNode): () => void {
  const slot = makeSlot(analyser)
  ttsSlot = slot
  return () => { if (ttsSlot === slot) ttsSlot = null }
}

/** Register the active STT microphone AnalyserNode (dictation, PTT, hands-free, or Settings mic test). */
export function registerMicAnalyser(analyser: AnalyserNode, isMuted?: () => boolean): () => void {
  const slot = makeSlot(analyser, isMuted)
  sttSlot = slot
  sttListeners.forEach(fn => fn())
  return () => {
    if (sttSlot === slot) {
      sttSlot = null
      sttListeners.forEach(fn => fn())
    }
  }
}

/** True while a live microphone analyser (dictation, voice chat, or mic test) is registered. */
export function hasLiveMicAnalyser(): boolean {
  return sttSlot !== null
}

/** Subscribe to microphone analyser attach/detach transitions (used by Settings live preview). */
export function subscribeMicAnalyser(fn: () => void): () => void {
  sttListeners.add(fn)
  return () => { sttListeners.delete(fn) }
}

/** Sample live 4-band FFT speech energy for either TTS output or STT microphone input. */
export function sampleVoiceBands(
  source: 'tts' | 'stt',
  out: Float32Array,
  gain: number,
  gate: number
): boolean {
  return readSlot(source === 'tts' ? ttsSlot : sttSlot, out, gain, gate)
}
