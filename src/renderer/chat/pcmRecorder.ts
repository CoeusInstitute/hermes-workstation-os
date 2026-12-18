/**
 * Raw 16 kHz mono PCM16 WAV microphone recorder for low-latency Push-to-Talk Left Alt voice control.
 *
 * Loads same-origin `/pcm-worklet.js` (permitted under `script-src 'self'` CSP, zero Blob URL),
 * falling back cleanly to ScriptProcessorNode when AudioWorklet is unavailable, wrapping raw PCM in
 * a 44-byte RIFF WAV header in <1 ms on key release. Feeds 4-band speech FFT directly into
 * `registerMicAnalyser` so the Matrix Sphere 3D visualizer animates seamlessly.
 */
import { audioConstraints } from './voicePrefs'
import { registerMicAnalyser, speechFftSize } from './voiceSpectrum'

const TARGET_RATE = 16_000
const MAX_RECORD_MS = 60_000

/** Linear-interpolation downsample to 16 kHz mono signed 16-bit PCM. */
export function downsampleToPcm16(chunks: readonly Float32Array[], inputRate: number, outputRate = TARGET_RATE): Int16Array {
  let total = 0
  for (const c of chunks) total += c.length
  if (total === 0) return new Int16Array(0)
  const merged = new Float32Array(total)
  let offset = 0
  for (const c of chunks) { merged.set(c, offset); offset += c.length }
  const ratio = inputRate / outputRate
  const outLen = Math.max(1, Math.round(total / ratio))
  const out = new Int16Array(outLen)
  for (let i = 0; i < outLen; i++) {
    const srcIdx = i * ratio
    const idx0 = Math.min(total - 1, Math.floor(srcIdx))
    const idx1 = Math.min(total - 1, idx0 + 1)
    const frac = srcIdx - idx0
    const s = Math.max(-1, Math.min(1, merged[idx0] + (merged[idx1] - merged[idx0]) * frac))
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff)
  }
  return out
}

/** Wraps signed 16-bit mono PCM in a standard 44-byte RIFF WAVE header (zero container transcoding). */
export function encodeWavPcm16(pcm: Int16Array, sampleRate = TARGET_RATE): ArrayBuffer {
  const byteLen = pcm.byteLength
  const buf = new ArrayBuffer(44 + byteLen)
  const view = new DataView(buf)
  const writeStr = (off: number, str: string) => { for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i)) }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + byteLen, true)
  writeStr(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeStr(36, 'data')
  view.setUint32(40, byteLen, true)
  new Uint8Array(buf, 44).set(new Uint8Array(pcm.buffer, pcm.byteOffset, byteLen))
  return buf
}

function rmsLevel(samples: Float32Array): number {
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return Math.min(1, (Math.sqrt(sum / (samples.length || 1)) * 128) / 36)
}

export interface PcmCaptureSession {
  micReadyMs: number
  usingWorklet: boolean
  stop(): Promise<{ wav: ArrayBuffer; mime: string; durationMs: number; peakLevel: number } | null>
  cancel(): void
}

let hotStream: MediaStream | null = null
let hotDeviceId: string | undefined

export function releaseHotMic(): void {
  if (hotStream) {
    hotStream.getTracks().forEach(t => t.stop())
    hotStream = null
    hotDeviceId = undefined
  }
}

async function acquireStream(deviceId: string | undefined, keepHot: boolean): Promise<{ stream: MediaStream; owned: boolean }> {
  if (keepHot && hotStream && hotDeviceId === deviceId && hotStream.getAudioTracks().some(t => t.readyState === 'live')) {
    return { stream: hotStream, owned: false }
  }
  releaseHotMic()
  const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints(deviceId || undefined) })
  if (keepHot) {
    hotStream = stream
    hotDeviceId = deviceId
    return { stream, owned: false }
  }
  return { stream, owned: true }
}

/** Starts a raw 16 kHz PCM capture session, returning handles to stop (and get WAV) or cancel cleanly. */
export async function startPcmCapture(opts: {
  deviceId?: string
  keepMicHot?: boolean
  onLevel?: (level: number) => void
  onMaxDuration?: () => void
}): Promise<PcmCaptureSession> {
  const t0 = performance.now()
  const { stream, owned } = await acquireStream(opts.deviceId, Boolean(opts.keepMicHot))
  const micReadyMs = Math.round(performance.now() - t0)

  let ctx: AudioContext | null = null
  let source: MediaStreamAudioSourceNode | null = null
  let analyser: AnalyserNode | null = null
  let unregMic: (() => void) | null = null
  let disconnectCapture = () => {}
  let usingWorklet = false
  let maxTimer: ReturnType<typeof setTimeout> | null = null
  let closed = false

  const cleanup = () => {
    if (closed) return
    closed = true
    if (maxTimer) { clearTimeout(maxTimer); maxTimer = null }
    unregMic?.()
    disconnectCapture()
    if (analyser && source) { try { source.disconnect(analyser) } catch { /* gone */ } }
    if (owned) stream.getTracks().forEach(t => t.stop())
    opts.onLevel?.(0)
    if (ctx) void ctx.close().catch(() => {})
  }

  try {
    ctx = new AudioContext()
    await ctx.resume().catch(() => {})
    source = ctx.createMediaStreamSource(stream)

    if (typeof ctx.createAnalyser === 'function') {
      try {
        analyser = ctx.createAnalyser()
        analyser.fftSize = speechFftSize(ctx.sampleRate)
        analyser.smoothingTimeConstant = 0
        source.connect(analyser)
        unregMic = registerMicAnalyser(analyser)
      } catch { analyser = null; unregMic = null }
    }

    const chunks: Float32Array[] = []
    let totalSamples = 0
    const maxSamples = Math.round((ctx.sampleRate * MAX_RECORD_MS) / 1000)
    let peakLevel = 0
    const startedAt = performance.now()

    const pushSamples = (f32: Float32Array) => {
      if (closed || totalSamples >= maxSamples) return
      chunks.push(f32)
      totalSamples += f32.length
      const lvl = rmsLevel(f32)
      if (lvl > peakLevel) peakLevel = lvl
      opts.onLevel?.(lvl)
    }

    // Load same-origin static AudioWorklet (works under `script-src 'self'` CSP in both dev and packaged file:// builds).
    if (ctx.audioWorklet && typeof AudioWorkletNode === 'function') {
      try {
        const workletUrl = new URL('./pcm-worklet.js', window.location.href).href
        await ctx.audioWorklet.addModule(workletUrl)
        const node = new AudioWorkletNode(ctx, 'hw-pcm-capture')
        node.port.onmessage = ev => {
          if (ev.data instanceof ArrayBuffer) pushSamples(new Float32Array(ev.data))
        }
        source.connect(node)
        node.connect(ctx.destination)
        usingWorklet = true
        const s = source
        disconnectCapture = () => {
          node.port.onmessage = null
          try { s.disconnect(node); node.disconnect() } catch { /* gone */ }
        }
      } catch {
        usingWorklet = false
      }
    }

    if (!usingWorklet && typeof ctx.createScriptProcessor === 'function') {
      const node = ctx.createScriptProcessor(2048, 1, 1)
      node.onaudioprocess = ev => {
        pushSamples(new Float32Array(ev.inputBuffer.getChannelData(0)))
      }
      source.connect(node)
      node.connect(ctx.destination)
      const s = source
      disconnectCapture = () => {
        node.onaudioprocess = null
        try { s.disconnect(node); node.disconnect() } catch { /* gone */ }
      }
    }

    maxTimer = setTimeout(() => {
      if (!closed) opts.onMaxDuration?.()
    }, MAX_RECORD_MS)

    const sampleRate = ctx.sampleRate
    return {
      micReadyMs,
      usingWorklet,
      async stop() {
        const durationMs = Math.round(performance.now() - startedAt)
        cleanup()
        if (chunks.length === 0 || durationMs < 120) return null
        const pcm = downsampleToPcm16(chunks, sampleRate, TARGET_RATE)
        if (pcm.length === 0) return null
        return { wav: encodeWavPcm16(pcm, TARGET_RATE), mime: 'audio/wav', durationMs, peakLevel }
      },
      cancel() {
        cleanup()
      }
    }
  } catch (error) {
    cleanup()
    throw error
  }
}
