import { AudioLines, Ear, Gauge, Mic, MicOff, Volume2, VolumeX } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Speech } from '../chat/speech'
import { useVoicePrefs } from '../chat/voicePrefs'
import { sampleVoiceBands, smoothBands } from '../chat/voiceSpectrum'
import { useWakeWord } from '../chat/useWakeWord'
import { useAppearance } from '../ui/appearance'
import { initialWindowFocus, subscribeWindowFocus } from '../ui/windowFocus'
import { createMatrixSphereRenderer, type MatrixSphereRenderer, resolvePaletteTable } from './matrixSphere'
import { hostOf, useHost } from '../ui/host'

const CANVAS_PX = 96

export type SphereDisplayMode = 'projecting' | 'listening' | 'ambient' | 'demo'

/** Synthetic natural speech cadence for the Settings preview when no live TTS or STT audio is active. */
function demoBands(phase: number, gain: number, out: Float32Array) {
  const phrase = 0.5 + 0.5 * Math.sin(phase * 0.68)
  if (phrase <= 0.16) {
    out.fill(0)
    return
  }
  const env = Math.min(1, (phrase - 0.16) / 0.14)
  const tilt = 0.5 + 0.5 * Math.sin(phase * 1.45)
  const syl = 0.5 + 0.5 * Math.sin(phase * 4.4 + Math.sin(phase * 1.7))
  const compress = (raw: number) => (raw <= 0 ? 0 : raw <= 0.65 ? raw : 0.65 + 0.35 * (1 - Math.exp(-(raw - 0.65) / 0.9)))
  out[0] = compress(env * (0.06 + 0.78 * syl * (1 - 0.78 * tilt)) * gain)
  out[1] = compress(env * (0.08 + 0.72 * (0.5 + 0.5 * Math.sin(phase * 5.8 + 0.9)) * (0.35 + 0.65 * (1 - Math.abs(tilt - 0.5)))) * gain)
  out[2] = compress(env * (0.04 + 0.74 * Math.pow(0.5 + 0.5 * Math.sin(phase * 8.3 + 2.1), 1.3) * (0.18 + 0.85 * tilt)) * gain)
  out[3] = compress(env * (0.02 + 0.66 * Math.pow(0.5 + 0.5 * Math.cos(phase * 11.2 + 0.4), 1.6) * (0.12 + 0.92 * tilt)) * gain)
}

export interface MatrixSphereCanvasProps {
  cssSize?: number
  mode: SphereDisplayMode
  active: boolean
  label: string
  className?: string
  onBands?: (bands: Float32Array) => void
}

/** Reusable 3D point-cloud Matrix Sphere canvas wired to live 4-band TTS/STT FFT audio and Workstation theme tokens. */
export function MatrixSphereCanvas({
  cssSize = CANVAS_PX,
  mode,
  active,
  label,
  className = '',
  onBands
}: MatrixSphereCanvasProps) {
  const appearance = useAppearance()
  const vis = useVoicePrefs(s => s.prefs.visualizer)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const rendererRef = useRef<MatrixSphereRenderer | null>(null)
  const [visible, setVisible] = useState(true)
  const [docHidden, setDocHidden] = useState(() => (typeof document !== 'undefined' ? document.hidden : false))
  const [focused, setFocused] = useState(() => initialWindowFocus())
  const [osReduced, setOsReduced] = useState(
    () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  )

  const colors = useMemo(
    () => resolvePaletteTable(vis.palette),
    [vis.palette, appearance.mode, appearance.tone]
  )

  useEffect(() => {
    const onVis = () => setDocHidden(document.hidden)
    document.addEventListener('visibilitychange', onVis)
    const offFocus = subscribeWindowFocus(setFocused)
    return () => { document.removeEventListener('visibilitychange', onVis); offFocus() }
  }, [])

  useEffect(() => {
    const mq = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : null
    if (!mq || typeof mq.addEventListener !== 'function') return
    const onChange = () => setOsReduced(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const host = useHost()
  useEffect(() => {
    const el = canvasRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new (hostOf(el).IntersectionObserver)(
      entries => setVisible(entries[entries.length - 1].intersectionRatio > 0),
      { threshold: [0, 0.01] }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [host])

  // Keep live parameters in refs so changing sliders/palettes or switching modes never resets motion mid-syllable.
  const stateRef = useRef({
    vis,
    colors,
    lightMode: appearance.mode === 'light',
    mode,
    osReduced,
    cssSize,
    onBands
  })
  stateRef.current = {
    vis,
    colors,
    lightMode: appearance.mode === 'light',
    mode,
    osReduced,
    cssSize,
    onBands
  }

  const levelsRef = useRef(new Float32Array(4))
  const targetRef = useRef(new Float32Array(4))
  const motionRef = useRef({ time: 0, angle: 0, demoPhase: 0 })
  const paintNowRef = useRef<(() => void) | null>(null)

  // Pause demo animation when the window is unfocused (live voice playback/listening keeps animating while focused or audible).
  const canAnimate = active && vis.enabled && visible && !docHidden && (mode !== 'demo' || focused)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    if (!rendererRef.current) rendererRef.current = createMatrixSphereRenderer(canvas)
    const renderer = rendererRef.current
    if (!renderer) return

    let measuredCss = canvas.clientWidth || stateRef.current.cssSize
    const syncSize = (remeasure = false) => {
      const s = stateRef.current
      if (remeasure) measuredCss = canvas.clientWidth || s.cssSize
      // Supersample at least 2x (capped by renderer quality.maxSide) so dots stay razor-sharp on 100% & 150% displays.
      const dpr = Math.max(2, window.devicePixelRatio || 1)
      renderer.resize(measuredCss || s.cssSize, dpr, s.vis, s.colors)
    }

    const paintStatic = (remeasure = true) => {
      const s = stateRef.current
      if (!canAnimate && s.mode === 'ambient') levelsRef.current.fill(0)
      syncSize(remeasure)
      const gentle = s.osReduced || s.vis.reducedMotion
      renderer.draw(levelsRef.current, motionRef.current.time, motionRef.current.angle, s.vis, s.lightMode, gentle)
      s.onBands?.(levelsRef.current)
    }

    paintNowRef.current = () => paintStatic(true)
    syncSize(true)
    paintStatic(false)

    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(entries => {
        const w = entries[entries.length - 1]?.contentRect?.width
        if (w && w > 0) measuredCss = w
        paintStatic(false)
      })
      ro.observe(canvas)
    }

    if (!canAnimate) {
      return () => {
        ro?.disconnect()
        paintNowRef.current = null
      }
    }

    let raf = 0
    let previous = 0
    let due = 0

    const frame = (now: number) => {
      raf = 0
      const s = stateRef.current
      if (!s.vis.enabled) return
      if (now + 0.5 < due) {
        raf = requestAnimationFrame(frame)
        return
      }
      const gentle = s.osReduced || s.vis.reducedMotion
      const target = targetRef.current
      const levels = levelsRef.current
      const gain = s.vis.sensitivity / 100
      let liveSampled = false

      if (s.mode === 'projecting') {
        liveSampled = sampleVoiceBands('tts', target, gain, s.vis.gate)
        if (!liveSampled) {
          // Graceful fallback envelope only when unary audio cannot attach a MediaElementSource (e.g. custom sink without AudioContext.setSinkId).
          demoBands(motionRef.current.demoPhase, gain * 0.78, target)
        }
      } else if (s.mode === 'listening') {
        liveSampled = sampleVoiceBands('stt', target, gain, s.vis.gate)
        if (!liveSampled) target.fill(0)
      } else if (s.mode === 'demo') {
        demoBands(motionRef.current.demoPhase, gain, target)
      } else {
        target.fill(0)
      }

      const maxFps = gentle ? Math.min(15, s.vis.fps) : s.vis.fps
      const baseInterval = 1000 / maxFps
      const elapsed = previous ? Math.min(120, now - previous) : baseInterval
      previous = now

      const peak = smoothBands(levels, target, elapsed, s.vis.release)
      const resting = peak === 0 && (s.mode === 'ambient' || s.mode === 'listening')
      const frameFps = resting ? Math.min(15, maxFps) : maxFps
      const interval = 1000 / frameFps
      due = due && now - due < interval ? due + interval : now + interval

      motionRef.current.demoPhase += elapsed * 0.0016
      if (!gentle) {
        motionRef.current.time += elapsed * (resting ? 0.00028 : 0.00045 + 0.0011 * peak)
        motionRef.current.angle += elapsed * s.vis.rotation * (resting ? 0.0000045 : 0.000009)
      }

      syncSize(false)
      renderer.draw(levels, motionRef.current.time, motionRef.current.angle, s.vis, s.lightMode, gentle)
      s.onBands?.(levels)
      raf = requestAnimationFrame(frame)
    }

    raf = requestAnimationFrame(frame)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      ro?.disconnect()
      paintNowRef.current = null
    }
  }, [canAnimate])

  // Repaint immediately when palette, theme, or settings change while static/paused.
  useEffect(() => {
    paintNowRef.current?.()
  }, [colors, appearance.mode, appearance.tone, vis, mode, cssSize])

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={label}
      hidden={!vis.enabled}
      style={{ width: cssSize, height: cssSize }}
      className={`block shrink-0 ${className}`.trim()}
    />
  )
}

export interface VoiceVisualizerProps {
  speech: Speech
  active: boolean
}

/** 3D point-cloud Matrix Sphere voice visualizer that crossfades over Session metrics while voice is active,
 *  driven by real 4-band Web Audio FFT during both TTS playback and STT microphone listening, plus compact
 *  voice-configuration status icons underneath. */
export function VoiceVisualizer({ speech, active }: VoiceVisualizerProps) {
  const prefs = useVoicePrefs(s => s.prefs)
  const muted = useVoicePrefs(s => s.muted)
  const dictating = useVoicePrefs(s => s.dictating)
  const pttArmed = useVoicePrefs(s => Boolean(s.pttSpeech))
  const wake = useWakeWord()

  const projecting = speech.state === 'playing'
  const listening = dictating || (prefs.conversation && !muted)
  const mode: 'projecting' | 'listening' | 'ambient' = projecting ? 'projecting' : listening ? 'listening' : 'ambient'

  const micActive = dictating || (prefs.conversation && !muted)
  const micMuted = prefs.conversation && muted
  const micTip = dictating
    ? 'Microphone recording (Hold Left Alt)'
    : micMuted
      ? 'Hands-free voice chat muted'
      : prefs.conversation
        ? 'Hands-free voice chat active'
        : prefs.pushToTalk
          ? 'Hold Left Alt push-to-talk ready'
          : 'Push-to-talk off'

  const speakTip = projecting
    ? `Speaking now · Volume ${Math.round(prefs.volume * 100)}%${prefs.playbackRate !== 1 ? ` · ${prefs.playbackRate}x` : ''}`
    : speech.state === 'loading'
      ? 'Preparing voice audio'
      : prefs.readAloud
        ? `Auto-speak replies on · Volume ${Math.round(prefs.volume * 100)}%`
        : pttArmed
          ? 'Voice reply armed for this turn'
          : 'Auto-speak off (Hold Left Alt still speaks replies)'

  const narratorTip = prefs.narrateProgress
    ? 'Hermes narrator on (80 s insight updates & spoken briefings)'
    : 'Hermes narrator off (reads replies verbatim)'

  const wakeTip = wake.listening
    ? `Wake word "${wake.phrase}" listening`
    : `Wake word "${wake.phrase}" paused`

  const stateLabel = projecting ? 'Voice speaking' : speech.state === 'loading' ? 'Voice preparing' : listening ? 'Voice listening' : 'Voice ready'

  return (
    <div data-voice-visualizer={mode} data-sphere-palette={prefs.visualizer.palette} className="voice-vis">
      <MatrixSphereCanvas cssSize={CANVAS_PX} mode={mode} active={active} label={stateLabel} />
      <div data-voice-config-icons className="flex items-center justify-center gap-3">
        <span role="img" aria-label={micTip} title={micTip} className={`inline-flex items-center ${micMuted ? 'text-rk' : micActive ? 'text-ps' : prefs.pushToTalk ? 'text-tx2' : 'text-tx3'}`}>
          {micMuted ? <MicOff size={13} strokeWidth={1.6} /> : <Mic size={13} strokeWidth={1.6} />}
        </span>
        <span role="img" aria-label={speakTip} title={speakTip} className={`inline-flex items-center ${projecting ? 'text-tx' : (prefs.readAloud || pttArmed || speech.state === 'loading') ? 'text-tx2' : 'text-tx3'}`}>
          {prefs.readAloud || pttArmed || speech.state !== 'idle' ? <Volume2 size={13} strokeWidth={1.6} /> : <VolumeX size={13} strokeWidth={1.6} />}
        </span>
        <span role="img" aria-label={narratorTip} title={narratorTip} className={`inline-flex items-center ${prefs.narrateProgress ? (speech.who === 'narrator' && projecting ? 'text-tx' : 'text-tx2') : 'text-tx3'}`}>
          <AudioLines size={13} strokeWidth={1.6} />
        </span>
        {wake.enabled ? (
          <span role="img" aria-label={wakeTip} title={wakeTip} className={`inline-flex items-center ${wake.listening ? 'text-ps' : 'text-tx3'}`}>
            <Ear size={13} strokeWidth={1.6} />
          </span>
        ) : null}
        {prefs.playbackRate !== 1 ? (
          <span role="img" aria-label={`Playback speed ${prefs.playbackRate}x`} title={`Playback speed ${prefs.playbackRate}x`} className="inline-flex items-center text-tx2">
            <Gauge size={13} strokeWidth={1.6} />
          </span>
        ) : null}
      </div>
    </div>
  )
}
