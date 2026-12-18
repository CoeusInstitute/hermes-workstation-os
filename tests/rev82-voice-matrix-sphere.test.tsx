// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listenTo } from '../src/renderer/chat/liveWords'
import { EMPTY_TURN } from '../src/renderer/chat/reduceTurn'
import { speak, stop as stopSpeech } from '../src/renderer/chat/speech'
import { useChat } from '../src/renderer/chat/useChat'
import { useWakeWord } from '../src/renderer/chat/useWakeWord'
import {
  DEFAULT_VISUALIZER_PREFS,
  normalizeVisualizerPrefs,
  parseVoicePrefs,
  SPHERE_PALETTES,
  useVoicePrefs,
  VOICE_PREFS_KEY
} from '../src/renderer/chat/voicePrefs'
import {
  binEdges,
  hasLiveMicAnalyser,
  readBands,
  registerMicAnalyser,
  registerSpeechAnalyser,
  sampleVoiceBands,
  smoothBands,
  speechFftSize
} from '../src/renderer/chat/voiceSpectrum'
import { createMatrixSphereRenderer, MATRIX_QUALITY } from '../src/renderer/context/matrixSphere'
import { StatusBlock } from '../src/renderer/context/StatusBlock'
import { useStatusPanel } from '../src/renderer/context/statusPanel'
import { VoiceVisualizerSettings } from '../src/renderer/settings/VoiceVisualizerSettings'
import { setAppearance } from '../src/renderer/ui/appearance'

function makeFakeCanvas() {
  let lastImage: ImageData | null = null
  const canvas = document.createElement('canvas')
  vi.spyOn(canvas, 'getContext').mockReturnValue({
    createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(4 * w * h) }) as ImageData,
    putImageData: (img: ImageData) => { lastImage = img }
  } as unknown as CanvasRenderingContext2D)
  return { canvas, pixels: () => lastImage?.data ?? null }
}

function makeFakeAnalyser(opts: { sampleRate?: number; fftSize?: number; state?: AudioContextState; activeBin?: number; activeDb?: number } = {}) {
  const fftSize = opts.fftSize ?? 1024
  const sampleRate = opts.sampleRate ?? 48_000
  const context = { state: opts.state ?? 'running', sampleRate } as AudioContext
  const analyserObj = {
    fftSize,
    smoothingTimeConstant: 0,
    context,
    get frequencyBinCount() { return analyserObj.fftSize / 2 },
    getFloatFrequencyData(arr: Float32Array) {
      arr.fill(-Infinity)
      if (opts.activeBin !== undefined) arr[opts.activeBin] = opts.activeDb ?? -20
    },
    getByteFrequencyData(arr: Uint8Array) { arr.fill(0) },
    connect: vi.fn(),
    disconnect: vi.fn()
  }
  const analyser = analyserObj as unknown as AnalyserNode
  return { analyser, context }
}

const w = window as unknown as Record<string, unknown>

beforeEach(() => {
  localStorage.clear()
  stopSpeech()
  setAppearance({ mode: 'dark', tone: 'warm' })
  useStatusPanel.setState({ collapsed: false })
  useVoicePrefs.setState({
    prefs: parseVoicePrefs(null),
    muted: false,
    dictating: false,
    hasMic: true,
    pttSpeech: null
  })
  useWakeWord.setState({
    enabled: false, listening: false, paused: false, available: true,
    ownedByUs: false, phrase: 'hey hermes', provider: '', hint: '', pending: false, audioSilent: false
  })
  useChat.setState({
    sessionId: 's1',
    subscriptionId: 'sub1',
    rows: [],
    cost: 0.42,
    turn: {
      ...EMPTY_TURN,
      busy: false,
      model: 'google/gemini-4-neon',
      usage: { context_used: 120_000, context_max: 1_000_000, context_percent: 12, cache_hit_pct: 90, calls: 4, avg_tps: 65 }
    }
  })
  w.gw = {
    request: vi.fn().mockResolvedValue({}),
    status: vi.fn().mockResolvedValue({ state: 'ready' }),
    onStatus: vi.fn(() => () => {}),
    onEvent: vi.fn(() => () => {})
  }
  w.shell = {
    onWindowFocus: vi.fn(() => () => {}),
    isFocused: vi.fn().mockResolvedValue(true)
  }
})

afterEach(() => {
  stopSpeech()
  cleanup()
  vi.restoreAllMocks()
})

describe('rev 82: 4-band speech FFT math and TTS/STT analyser registry', () => {
  it('maps Body, Vowels, Clarity, and Air cleanly across typical playback and mic sample rates', () => {
    for (const [rate, size] of [[16_000, 512], [24_000, 512], [44_100, 1024], [48_000, 1024], [96_000, 2048]] as const) {
      expect(speechFftSize(rate)).toBe(size)
      const edges = binEdges(rate, size)
      expect(edges[4]).toBeLessThanOrEqual(size / 2)
      const bins = new Float32Array(size / 2)
      const out = new Float32Array(4)
      for (const [band, hz] of [160, 690, 2240, 6100].entries()) {
        bins.fill(-Infinity)
        bins[Math.round((hz * size) / rate)] = -22
        readBands(bins, edges, out, 1, -62)
        expect(out[band]).toBeGreaterThan(0.7)
        expect([...out].filter(v => v !== 0)).toHaveLength(1)
      }
    }
  })

  it('enforces noise gate, fast attack / slower release smoothing, and exact zero settling', () => {
    const bins = new Float32Array(512).fill(-Infinity)
    const edges = binEdges(48_000, 1024)
    const out = new Float32Array(4)
    bins[0] = 0 // DC rejected
    bins[12] = -70 // below -62 dB gate
    readBands(bins, edges, out, 1, -62)
    expect([...out]).toEqual([0, 0, 0, 0])

    // Soft-knee compression at high sensitivity (400%) boosts quiet voice while preserving frequency contrast instead of flat clipping
    bins[Math.round((160 * 1024) / 48_000)] = -34
    bins[Math.round((2240 * 1024) / 48_000)] = -46
    readBands(bins, edges, out, 4, -62)
    expect(out[0]).toBeGreaterThan(0.9)
    expect(out[2]).toBeGreaterThan(0.7)
    expect(out[0]).toBeGreaterThan(out[2] + 0.05)

    const levels = new Float32Array(4)
    smoothBands(levels, [1, 1, 1, 1], 40, 165)
    expect(levels[0]).toBeGreaterThan(0.6)
    smoothBands(levels, [0, 0, 0, 0], 40, 165)
    expect(levels[0]).toBeGreaterThan(0.5)
    for (let i = 0; i < 35; i++) smoothBands(levels, [0, 0, 0, 0], 40, 165)
    expect(levels[0]).toBe(0)
  })

  it('samples registered TTS and STT analysers independently, respects mute & suspension, and isolates stale disposers', () => {
    const out = new Float32Array(4)
    expect(sampleVoiceBands('tts', out, 1, -62)).toBe(false)
    expect(sampleVoiceBands('stt', out, 1, -62)).toBe(false)

    const tts1 = makeFakeAnalyser({ activeBin: 12, activeDb: -20 })
    const tts2 = makeFakeAnalyser({ activeBin: 40, activeDb: -20 })
    const offTts1 = registerSpeechAnalyser(tts1.analyser)
    expect(sampleVoiceBands('tts', out, 1, -62)).toBe(true)
    expect(out[1]).toBeGreaterThan(0.7) // Vowels band

    const offTts2 = registerSpeechAnalyser(tts2.analyser)
    // Stale disposer from clip 1 must NOT clear clip 2
    offTts1()
    expect(sampleVoiceBands('tts', out, 1, -62)).toBe(true)
    expect(out[2]).toBeGreaterThan(0.7) // Clarity band
    offTts2()
    expect(sampleVoiceBands('tts', out, 1, -62)).toBe(false)

    // STT analyser respects mute and AudioContext suspension
    let muted = false
    const stt = makeFakeAnalyser({ activeBin: 4, activeDb: -18 })
    const offStt = registerMicAnalyser(stt.analyser, () => muted)
    expect(hasLiveMicAnalyser()).toBe(true)
    expect(sampleVoiceBands('stt', out, 1, -62)).toBe(true)
    expect(out[0]).toBeGreaterThan(0.7) // Body band

    muted = true
    expect(sampleVoiceBands('stt', out, 1, -62)).toBe(true)
    expect([...out]).toEqual([0, 0, 0, 0])

    muted = false
    ;(stt.context as { state: AudioContextState }).state = 'suspended'
    expect(sampleVoiceBands('stt', out, 1, -62)).toBe(true)
    expect([...out]).toEqual([0, 0, 0, 0])

    offStt()
    expect(hasLiveMicAnalyser()).toBe(false)
  })

  it('listenTo attaches and cleans up a silent STT AnalyserNode for dictation / push-to-talk', () => {
    const created: AnalyserNode[] = []
    const disconnected: AudioNode[] = []
    class FakeMicCtx {
      state: AudioContextState = 'running'
      sampleRate = 48_000
      destination = {}
      resume = vi.fn().mockResolvedValue(undefined)
      close = vi.fn().mockResolvedValue(undefined)
      createMediaStreamSource = vi.fn(() => ({
        connect: vi.fn(),
        disconnect: vi.fn((node: AudioNode) => disconnected.push(node))
      }))
      createAnalyser = vi.fn(() => {
        const a = makeFakeAnalyser({ sampleRate: 48_000, fftSize: 1024, activeBin: 12, activeDb: -20 }).analyser
        created.push(a)
        return a
      })
      createScriptProcessor = vi.fn(() => ({ onaudioprocess: null, connect: vi.fn(), disconnect: vi.fn() }))
    }
    ;(globalThis as unknown as Record<string, unknown>).AudioContext = FakeMicCtx
    w.voice = { listenStart: vi.fn().mockResolvedValue(null) }

    const ear = listenTo({} as MediaStream, 'dictation', () => {}, () => {})
    expect(created).toHaveLength(1)
    expect(hasLiveMicAnalyser()).toBe(true)
    const out = new Float32Array(4)
    expect(sampleVoiceBands('stt', out, 1, -62)).toBe(true)
    expect(out[1]).toBeGreaterThan(0.7)

    ear.close()
    expect(hasLiveMicAnalyser()).toBe(false)
    expect(disconnected).toContain(created[0])
    delete (globalThis as unknown as Record<string, unknown>).AudioContext
  })
})

describe('rev 82: Matrix Sphere software 3D point renderer (dark emission + light ink absorption)', () => {
  it('renders transparent RGBA, responds to speech bands, reuses ImageData, respects quality caps, and adapts to light mode', () => {
    const colors = new Float32Array(256 * 3)
    for (let i = 0; i < 256; i++) {
      // Rich burnished bronze/cobalt test gradient
      colors[3 * i] = 175
      colors[3 * i + 1] = 110
      colors[3 * i + 2] = 45
    }

    for (const [quality, spec] of Object.entries(MATRIX_QUALITY)) {
      const { canvas, pixels } = makeFakeCanvas()
      const renderer = createMatrixSphereRenderer(canvas)!
      expect(renderer).toBeTruthy()
      const cfg = { ...DEFAULT_VISUALIZER_PREFS, quality: quality as keyof typeof MATRIX_QUALITY }
      renderer.resize(152, 1, cfg, colors)
      renderer.draw([0, 0, 0, 0], 0, 0, cfg, false)

      const buf = pixels()!
      expect(buf[3]).toBe(0) // corner pixel outside sphere stays 100% transparent
      const restSnap = buf.slice()

      renderer.draw([0.5, 0.85, 0.4, 0.25], 0.4, 0.2, cfg, false)
      expect(pixels()).toBe(buf) // reuses buffer with zero reallocation
      expect(buf.some((v, idx) => v !== restSnap[idx])).toBe(true)
      expect(renderer.stats().points).toBe((spec.columns * spec.columns) / 2)

      // Light mode ink-absorption pass produces crisp opaque-tinted dark pigment pixels + transparent corners
      renderer.draw([0.5, 0.85, 0.4, 0.25], 0.4, 0.2, cfg, true)
      expect(buf[3]).toBe(0)
      let litPixels = 0
      let sumBlue = 0
      for (let p = 0; p < buf.length; p += 4) {
        if (buf[p + 3] > 80) { litPixels++; sumBlue += buf[p + 2] }
      }
      expect(litPixels).toBeGreaterThan(200)
      expect(sumBlue / litPixels).toBeLessThan(120) // warm bronze absorbs blue deeply on light paper

      renderer.resize(2000, 4, cfg, colors)
      expect(renderer.stats().pixels).toBe(spec.maxSide)
    }
  })

  it('stays cleanly spherical at silence, shifts color/brightness strongly by frequency & amplitude, and sharpens deformation up to 200% without clipping', () => {
    // Realistic multi-stop palette: deep warm crimson/amber (low stops) -> gold -> bright cool cyan (high stops).
    const grad = new Float32Array(256 * 3)
    for (let i = 0; i < 256; i++) {
      const t = i / 255
      grad[3 * i] = 220 * (1 - t) + 75 * t
      grad[3 * i + 1] = 85 * (1 - t) + 215 * t
      grad[3 * i + 2] = 55 * (1 - t) + 245 * t
    }

    const measure = (buf: Uint8ClampedArray, side: number) => {
      const half = side / 2
      const sectorMaxR = new Float32Array(12)
      let minX = side, maxX = 0, minY = side, maxY = 0
      let sumR = 0, sumG = 0, sumB = 0, sumA = 0, count = 0
      for (let y = 0; y < side; y++) {
        for (let x = 0; x < side; x++) {
          const p = (y * side + x) * 4
          const a = buf[p + 3]
          if (a > 24) {
            if (x < minX) minX = x
            if (x > maxX) maxX = x
            if (y < minY) minY = y
            if (y > maxY) maxY = y
            const dx = x - half
            const dy = y - half
            const r = Math.hypot(dx, dy)
            const sec = Math.floor(((Math.atan2(dy, dx) + Math.PI) / (2 * Math.PI)) * 12) % 12
            if (r > sectorMaxR[sec]) sectorMaxR[sec] = r
            sumR += buf[p] * a
            sumG += buf[p + 1] * a
            sumB += buf[p + 2] * a
            sumA += a
            count++
          }
        }
      }
      const minR = Math.min(...sectorMaxR)
      const maxR = Math.max(...sectorMaxR)
      return {
        aspect: (maxX - minX) / Math.max(1, maxY - minY),
        roundnessRatio: maxR / Math.max(1, minR),
        radialSpan: maxR - minR,
        meanR: sumR / Math.max(1, sumA),
        meanB: sumB / Math.max(1, sumA),
        totalLuma: sumA / (side * side),
        count
      }
    }

    const { canvas, pixels } = makeFakeCanvas()
    const renderer = createMatrixSphereRenderer(canvas)!
    const cfg = { ...DEFAULT_VISUALIZER_PREFS, quality: 'balanced' as const }
    renderer.resize(200, 1, cfg, grad)

    // 1. Static / silent state must be cleanly spherical (not oblong) across time and angles
    for (const [t, ang] of [[0, 0], [1.7, 0.9], [4.3, 2.2]] as const) {
      renderer.draw([0, 0, 0, 0], t, ang, cfg, false)
      const rest = measure(pixels()!, 200)
      expect(rest.aspect).toBeGreaterThan(0.96)
      expect(rest.aspect).toBeLessThan(1.04)
      expect(rest.roundnessRatio).toBeLessThan(1.06)
    }

    renderer.draw([0, 0, 0, 0], 0.8, 0.4, cfg, false)
    const rest = measure(pixels()!, 200)

    // 2. Frequency & amplitude strongly change color balance (R-B) and luminous intensity
    renderer.draw([0.95, 0.05, 0, 0], 0.8, 0.4, cfg, false)
    const bass = measure(pixels()!, 200)
    renderer.draw([0, 0.05, 0.9, 0.85], 0.8, 0.4, cfg, false)
    const treble = measure(pixels()!, 200)
    renderer.draw([0.8, 0.9, 0.75, 0.6], 0.8, 0.4, cfg, false)
    const loud = measure(pixels()!, 200)

    expect(bass.meanR - bass.meanB).toBeGreaterThan((treble.meanR - treble.meanB) + 45)
    expect(loud.totalLuma).toBeGreaterThan(rest.totalLuma * 1.35)

    // 3. Sharp deformation scales cleanly up to the raised 200% ceiling without edge clipping
    const cfgMax = { ...cfg, depth: 200, size: 115 }
    renderer.draw([0.75, 0.9, 0.8, 0.5], 0.8, 0.4, cfg, false)
    const midDef = measure(pixels()!, 200)
    renderer.draw([0.75, 0.9, 0.8, 0.5], 0.8, 0.4, cfgMax, false)
    const maxDef = measure(pixels()!, 200)
    const buf = pixels()!
    expect(midDef.radialSpan).toBeGreaterThan(rest.radialSpan + 4)
    expect(maxDef.radialSpan).toBeGreaterThan(midDef.radialSpan)
    expect(buf[3]).toBe(0) // corners stay 100% transparent even at max scale + max deformation
  })
})

describe('rev 82: visualizer preferences normalization, persistence, StatusBlock toggle & Settings studio', () => {
  it('bounds untrusted inputs safely, rejects prototype keys, persists inside VOICE_PREFS_KEY, and resets cleanly', () => {
    const clean = normalizeVisualizerPrefs({
      palette: '__proto__',
      quality: 'constructor',
      fps: 999,
      size: 500,
      sensitivity: -10,
      depth: 103,
      rotation: NaN,
      dotSize: 50,
      gate: -10,
      release: 5000,
      enabled: 'yes',
      reducedMotion: 1,
      extra: 'drop'
    })
    expect(clean.palette).toBe(DEFAULT_VISUALIZER_PREFS.palette)
    expect(clean.quality).toBe(DEFAULT_VISUALIZER_PREFS.quality)
    expect(clean.fps).toBe(DEFAULT_VISUALIZER_PREFS.fps)
    expect(clean.size).toBe(115)
    expect(clean.sensitivity).toBe(25)
    expect(clean.depth).toBe(105) // snapped to 5% step
    expect(clean.rotation).toBe(DEFAULT_VISUALIZER_PREFS.rotation)
    expect(clean.dotSize).toBe(70)
    expect(clean.gate).toBe(-40)
    expect(clean.release).toBe(400)
    expect(clean.enabled).toBe(true)
    expect(clean.reducedMotion).toBe(false)
    expect('extra' in clean).toBe(false)

    // Raised upper bounds for Sensitivity (400%) and Deformation (200%)
    const ceilings = normalizeVisualizerPrefs({ sensitivity: 999, depth: 999 })
    expect(ceilings.sensitivity).toBe(400)
    expect(ceilings.depth).toBe(200)
    const highValid = normalizeVisualizerPrefs({ sensitivity: 350, depth: 185 })
    expect(highValid.sensitivity).toBe(350)
    expect(highValid.depth).toBe(185)

    useVoicePrefs.getState().setVisualizer({ palette: 'cobalt', quality: 'eco', fps: 30, sensitivity: 140 })
    const stored = JSON.parse(localStorage.getItem(VOICE_PREFS_KEY)!)
    expect(stored.visualizer.palette).toBe('cobalt')
    expect(stored.visualizer.quality).toBe('eco')
    expect(stored.visualizer.fps).toBe(30)
    expect(stored.visualizer.sensitivity).toBe(140)

    const reparsed = parseVoicePrefs(localStorage.getItem(VOICE_PREFS_KEY))
    expect(reparsed.visualizer.palette).toBe('cobalt')

    useVoicePrefs.getState().resetVisualizer()
    expect(useVoicePrefs.getState().prefs.visualizer).toEqual(DEFAULT_VISUALIZER_PREFS)
  })

  it('keeps Session metrics visible while voice is active when visualizer is disabled, without blocking speech', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      setTransform: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([200, 150, 80, 255]) })),
      createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(4 * width * height) }),
      putImageData: vi.fn()
    } as unknown as CanvasRenderingContext2D)

    useVoicePrefs.getState().setVisualizer({ enabled: false })
    useVoicePrefs.setState({ dictating: true })

    const { container } = render(createElement(StatusBlock))
    const metricsLayer = container.querySelector('[data-metrics-layer]') as HTMLElement
    const voiceLayer = container.querySelector('[data-voice-layer]') as HTMLElement
    expect(metricsLayer.dataset.visible).toBe('true')
    expect(voiceLayer.dataset.visible).toBe('false')

    // Re-enabling immediately crossfades to the Matrix Sphere visualizer in listening mode
    act(() => { useVoicePrefs.getState().setVisualizer({ enabled: true, palette: 'brass' }) })
    expect(voiceLayer.dataset.visible).toBe('true')
    const visEl = container.querySelector('[data-voice-visualizer]') as HTMLElement
    expect(visEl.dataset.voiceVisualizer).toBe('listening')
    expect(visEl.dataset.spherePalette).toBe('brass')
  })

  it('renders Settings -> Voice -> Visualizer with all 8 theme-aware palettes, controls, advanced fold, and Reset', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      setTransform: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([200, 150, 80, 255]) })),
      createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(4 * width * height) }),
      putImageData: vi.fn()
    } as unknown as CanvasRenderingContext2D)

    const { container } = render(createElement(VoiceVisualizerSettings))
    expect(screen.getByText('Matrix Sphere Visualizer')).toBeTruthy()
    expect(screen.getByText('Dark · Warm')).toBeTruthy()
    for (const band of ['Body', 'Vowels', 'Clarity', 'Air']) expect(screen.getByText(band)).toBeTruthy()

    // All 8 curated palettes are selectable
    const swatches = container.querySelectorAll('[data-sphere-palette]')
    expect(swatches).toHaveLength(SPHERE_PALETTES.length)
    fireEvent.click(container.querySelector('[data-sphere-palette="aurora"]')!)
    expect(useVoicePrefs.getState().prefs.visualizer.palette).toBe('aurora')

    // Switching appearance updates theme readout live
    act(() => { setAppearance({ mode: 'light', tone: 'cool' }) })
    expect(screen.getByText('Light · Cool')).toBeTruthy()

    // Point density & Frame limit segmented buttons update store
    fireEvent.click(screen.getByRole('button', { name: 'Fine' }))
    fireEvent.click(screen.getByRole('button', { name: '30 FPS' }))
    expect(useVoicePrefs.getState().prefs.visualizer.quality).toBe('fine')
    expect(useVoicePrefs.getState().prefs.visualizer.fps).toBe(30)

    // Advanced disclosure exposes scale, dot size, noise gate, release, and reduce motion
    fireEvent.click(screen.getByRole('button', { name: /Advanced tuning/i }))
    fireEvent.change(screen.getByRole('slider', { name: 'Noise gate' }), { target: { value: '-50' } })
    fireEvent.click(screen.getByRole('switch', { name: 'Reduce visualizer motion' }))
    expect(useVoicePrefs.getState().prefs.visualizer.gate).toBe(-50)
    expect(useVoicePrefs.getState().prefs.visualizer.reducedMotion).toBe(true)

    // Disable switch hides live preview without affecting playback
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Matrix Sphere visualizer' }))
    expect(useVoicePrefs.getState().prefs.visualizer.enabled).toBe(false)
    expect(screen.getByText(/Visualizer is off/i)).toBeTruthy()

    // Reset restores defaults (two-click confirm with dwell guard)
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
      expect(useVoicePrefs.getState().prefs.visualizer.enabled).toBe(false)
      nowSpy.mockReturnValue(1_800)
      fireEvent.click(screen.getByRole('button', { name: 'Reset now?' }))
      expect(useVoicePrefs.getState().prefs.visualizer).toEqual(DEFAULT_VISUALIZER_PREFS)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('registers TTS analyser cleanly through speech.ts speak() and clears on stop()', async () => {
    let finishClip!: () => void
    class FakeCtx {
      state: AudioContextState = 'running'
      sampleRate = 48_000
      destination = {}
      close = vi.fn().mockResolvedValue(undefined)
      resume = vi.fn().mockResolvedValue(undefined)
      createMediaElementSource = vi.fn(() => ({ connect: vi.fn() }))
      createAnalyser = vi.fn(() => makeFakeAnalyser({ sampleRate: 48_000, fftSize: 1024, activeBin: 12, activeDb: -18 }).analyser)
    }
    ;(globalThis as unknown as Record<string, unknown>).AudioContext = FakeCtx
    ;(globalThis as unknown as Record<string, unknown>).Audio = vi.fn(function (this: any) {
      this.volume = 1
      this.playbackRate = 1
      this.pause = vi.fn()
      this.play = vi.fn(() => new Promise<void>(resolve => { finishClip = () => { this.onended?.(); resolve() } }))
    })
    w.voice = { speak: vi.fn().mockResolvedValue({ ok: true, data_url: 'data:audio/mpeg;base64,AA==' }) }

    const p = speak('Hello Hermes Matrix Sphere.', 'test')
    const out = new Float32Array(4)
    await waitFor(() => expect(sampleVoiceBands('tts', out, 1, -62)).toBe(true))
    expect(out[1]).toBeGreaterThan(0.7)

    finishClip()
    await p
    expect(sampleVoiceBands('tts', out, 1, -62)).toBe(false)
    delete (globalThis as unknown as Record<string, unknown>).AudioContext
  })
})
