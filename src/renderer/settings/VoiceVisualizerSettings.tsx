import { Check, ChevronRight, Loader2, Mic, Pause, Play, RotateCcw, Square } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSpeech } from '../chat/speech'
import {
  audioConstraints,
  DEFAULT_VISUALIZER_PREFS,
  SPHERE_FPS,
  SPHERE_PALETTES,
  SPHERE_QUALITY,
  useVoicePrefs,
  VISUALIZER_LIMITS,
  type VisualizerPrefs
} from '../chat/voicePrefs'
import { hasLiveMicAnalyser, registerMicAnalyser, subscribeMicAnalyser } from '../chat/voiceSpectrum'
import { MatrixSphereCanvas, type SphereDisplayMode } from '../context/VoiceVisualizer'
import { useAppearance } from '../ui/appearance'
import { ipcMessage } from '../ui/ipcMessage'
import { useTwoClick } from '../ui/twoClick'
import { VoiceTestButton } from './VoiceSettings'

const BANDS: ReadonlyArray<{ label: string; range: string; startStop: number; endStop: number }> = [
  { label: 'Body', range: '80 to 300 Hz', startStop: 1, endStop: 2 },
  { label: 'Vowels', range: '300 Hz to 1 kHz', startStop: 2, endStop: 3 },
  { label: 'Clarity', range: '1 to 3.5 kHz', startStop: 4, endStop: 5 },
  { label: 'Air', range: '3.5 to 8 kHz', startStop: 5, endStop: 6 }
]

const isDefaultVisualizer = (v: VisualizerPrefs): boolean =>
  (Object.keys(DEFAULT_VISUALIZER_PREFS) as Array<keyof VisualizerPrefs>).every(k => v[k] === DEFAULT_VISUALIZER_PREFS[k])

function SliderRow({
  label,
  description,
  value,
  bounds,
  unit,
  onChange
}: {
  label: string
  description: string
  value: number
  bounds: readonly [number, number, number]
  unit: string
  onChange(next: number): void
}) {
  const [min, max, step] = bounds
  const display = `${value}${unit}`
  return (
    <div className="set-row flex flex-wrap items-start gap-x-8 gap-y-2">
      <div className="min-w-[240px] flex-1">
        <div className="text-sm font-medium text-tx">{label}</div>
        <p className="mt-1 text-xs leading-5 text-tx2">{description}</p>
      </div>
      <div className="flex w-[360px] max-w-full items-center gap-3">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          aria-label={label}
          aria-valuetext={display}
          className="h-4 flex-1 accent-[var(--ac)]"
          onChange={e => onChange(Number(e.target.value))}
        />
        <span className="num w-14 shrink-0 text-right text-xs text-tx2">{display}</span>
      </div>
    </div>
  )
}

/** Settings -> Voice -> Visualizer studio: live interactive Matrix Sphere preview, 4-band meter, theme-aware palettes, and tuning controls. */
export function VoiceVisualizerSettings() {
  const appearance = useAppearance()
  const speech = useSpeech()
  const vis = useVoicePrefs(s => s.prefs.visualizer)
  const inputDeviceId = useVoicePrefs(s => s.prefs.inputDeviceId)
  const dictating = useVoicePrefs(s => s.dictating)
  const conversation = useVoicePrefs(s => s.prefs.conversation)
  const muted = useVoicePrefs(s => s.muted)
  const setVisualizer = useVoicePrefs(s => s.setVisualizer)
  const resetVisualizer = useVoicePrefs(s => s.resetVisualizer)

  const [showAdvanced, setShowAdvanced] = useState(false)
  const [demoOn, setDemoOn] = useState(true)
  const [micTesting, setMicTesting] = useState(false)
  const [micPending, setMicPending] = useState(false)
  const [micError, setMicError] = useState<string | null>(null)
  const [liveMicAttached, setLiveMicAttached] = useState(() => hasLiveMicAnalyser())
  const [voiceTestStatus, setVoiceTestStatus] = useState<{ ok?: boolean; text: string } | null>(null)

  const meterRefs = useRef<Array<HTMLElement | null>>([null, null, null, null])
  const aliveRef = useRef(true)
  const micReqRef = useRef(0)
  const micStopRef = useRef<(() => void) | null>(null)

  useEffect(() => subscribeMicAnalyser(() => setLiveMicAttached(hasLiveMicAnalyser())), [])

  const stopMicPreview = useCallback(() => {
    micReqRef.current += 1
    micStopRef.current?.()
    micStopRef.current = null
    if (aliveRef.current) {
      setMicPending(false)
      setMicTesting(false)
    }
  }, [])

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      micReqRef.current += 1
      micStopRef.current?.()
      micStopRef.current = null
    }
  }, [])

  const toggleMicPreview = async () => {
    if (micPending) return
    if (micTesting) { stopMicPreview(); return }
    setMicError(null)
    setMicPending(true)
    const req = ++micReqRef.current
    let stream: MediaStream | null = null
    let ctx: AudioContext | null = null
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints(inputDeviceId || undefined) })
      if (!aliveRef.current || micReqRef.current !== req) {
        stream.getTracks().forEach(t => t.stop())
        return
      }
      ctx = new AudioContext()
      void ctx.resume()
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 2048
      analyser.smoothingTimeConstant = 0
      ctx.createMediaStreamSource(stream).connect(analyser)
      const unregMic = registerMicAnalyser(analyser)
      const track = stream.getAudioTracks()[0]
      const onEnded = () => { if (micReqRef.current === req) stopMicPreview() }
      track?.addEventListener('ended', onEnded)
      const liveStream = stream
      const liveCtx = ctx
      micStopRef.current = () => {
        unregMic()
        track?.removeEventListener('ended', onEnded)
        liveStream.getTracks().forEach(t => t.stop())
        void liveCtx.close().catch(() => {})
      }
      setMicPending(false)
      setMicTesting(true)
    } catch (err) {
      stream?.getTracks().forEach(t => t.stop())
      void ctx?.close().catch(() => {})
      if (aliveRef.current && micReqRef.current === req) {
        setMicPending(false)
        setMicError(`Could not open microphone: ${ipcMessage(err)}`)
      }
    }
  }

  const updateMeters = useCallback((bands: Float32Array) => {
    for (let i = 0; i < 4; i++) {
      const el = meterRefs.current[i]
      if (el) el.style.transform = `scaleX(${Math.max(0.03, Math.min(1, bands[i] ?? 0))})`
    }
  }, [])

  const twoClick = useTwoClick()

  useEffect(() => {
    if (!vis.enabled) {
      stopMicPreview()
      updateMeters(new Float32Array(4))
    }
  }, [vis.enabled, stopMicPreview, updateMeters])

  const liveTts = speech.state === 'playing'
  const liveStt = micTesting || dictating || (conversation && !muted) || liveMicAttached
  const previewMode: SphereDisplayMode = liveTts ? 'projecting' : liveStt ? 'listening' : demoOn ? 'demo' : 'ambient'
  const previewLabel = !vis.enabled
    ? 'Disabled'
    : liveTts
      ? 'Live TTS output'
      : liveStt
        ? 'Live STT microphone'
        : demoOn
          ? 'Simulated speech'
          : 'Idle sphere'
  const themeTag = `${appearance.mode === 'light' ? 'Light' : 'Dark'} · ${appearance.tone === 'cool' ? 'Cool' : 'Warm'}`
  const activePalette = SPHERE_PALETTES.find(p => p.id === vis.palette) ?? SPHERE_PALETTES[0]
  const activeQuality = SPHERE_QUALITY.find(q => q.id === vis.quality) ?? SPHERE_QUALITY[1]
  const atDefault = isDefaultVisualizer(vis)

  return (
    <div className="space-y-5" data-voice-visualizer-settings>
      <section className="set-card" aria-label="Matrix Sphere visualizer settings">
        <div className="set-card-head flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-medium text-tx">Matrix Sphere Visualizer</h3>
              <span className={`set-chip ${vis.enabled ? 'bg-ps/15 text-ps' : 'bg-sf3 text-tx3'}`}>
                {vis.enabled ? 'Active' : 'Off'}
              </span>
              <span className="set-chip num bg-sf3 text-tx2" title="Active Workstation appearance that palettes adapt to">{themeTag}</span>
            </div>
            <p className="mt-0.5 text-xs text-tx2">
              Software 3D point-cloud visualizer for both Hermes speech playback (TTS) and your microphone input (STT).
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <button
              type="button"
              className={`btn btn-quiet !h-7 px-2 text-xs disabled:opacity-40 ${twoClick.armed === 'reset-vis' ? '!text-rk' : ''}`}
              disabled={atDefault}
              title={twoClick.armed === 'reset-vis' ? 'Click again to reset Matrix Sphere settings to defaults.' : 'Reset Matrix Sphere settings to defaults. Takes a second click.'}
              onClick={() => { if (twoClick.confirm('reset-vis')) resetVisualizer() }}
            >
              <RotateCcw size={12} strokeWidth={1.6} />
              <span>{twoClick.armed === 'reset-vis' ? 'Reset now?' : 'Reset'}</span>
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={vis.enabled}
              aria-label="Enable Matrix Sphere visualizer"
              className="flex h-7 items-center gap-2 text-sm text-tx2"
              onClick={() => setVisualizer({ enabled: !vis.enabled })}
            >
              <span className={`relative inline-flex h-[18px] w-8 shrink-0 rounded-full transition-colors ${vis.enabled ? 'bg-ac' : 'bg-ln2'}`}>
                <span className={`absolute top-[3px] h-3 w-3 rounded-full transition-[left] ${vis.enabled ? 'left-[17px] bg-aci' : 'left-[3px] bg-sf'}`} />
              </span>
              <span>{vis.enabled ? 'On' : 'Off'}</span>
            </button>
          </div>
        </div>

        {/* Live preview stage on the exact --sb surface used by Session metrics */}
        <div className="set-row">
          <div className="rounded-lg bg-sb px-5 py-4 shadow-[inset_0_0_0_1px_var(--ln-soft)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className={`h-2 w-2 rounded-full ${!vis.enabled ? 'bg-sf4' : liveTts ? 'bg-ac' : liveStt ? 'bg-ps' : demoOn ? 'bg-nu' : 'bg-tx3'}`} />
                <span className="num text-xs uppercase tracking-[0.06em] text-tx2" data-visualizer-preview-state={previewMode}>{previewLabel}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="btn !h-7 px-2.5 text-xs"
                  disabled={!vis.enabled || liveTts || liveStt}
                  title={demoOn ? 'Pause simulated speech preview' : 'Animate with simulated speech bands'}
                  onClick={() => setDemoOn(d => !d)}
                >
                  {demoOn ? <Pause size={12} strokeWidth={1.7} className="text-tx3" /> : <Play size={12} strokeWidth={1.7} className="text-tx3" />}
                  <span>{demoOn ? 'Pause preview' : 'Preview motion'}</span>
                </button>
                <VoiceTestButton compact onStatus={setVoiceTestStatus} />
                <button
                  type="button"
                  className="btn !h-7 px-2.5 text-xs"
                  disabled={micPending}
                  title={micTesting ? 'Stop live microphone preview' : 'Feed your live microphone into the Matrix Sphere'}
                  onClick={() => void toggleMicPreview()}
                >
                  {micPending ? <Loader2 size={12} strokeWidth={1.6} className="animate-spin text-tx3" />
                    : micTesting ? <Square size={10} strokeWidth={2} className="fill-current text-rk" />
                      : <Mic size={12} strokeWidth={1.6} className="text-tx3" />}
                  <span>{micPending ? 'Opening…' : micTesting ? 'Stop mic' : 'Test mic'}</span>
                </button>
              </div>
            </div>

            {voiceTestStatus ? (
              <p className={`mt-2 text-xs ${voiceTestStatus.ok === false ? 'text-rk' : voiceTestStatus.ok ? 'text-ps' : 'text-tx3'}`} role="status">
                {voiceTestStatus.text}
              </p>
            ) : null}
            {micError ? <p className="mt-2 text-xs text-rk" role="alert">{micError}</p> : null}

            <div className="my-3 flex min-h-[164px] items-center justify-center">
              {vis.enabled ? (
                <MatrixSphereCanvas
                  cssSize={164}
                  mode={previewMode}
                  active={vis.enabled && (liveTts || liveStt || demoOn)}
                  label="Matrix Sphere live preview"
                  onBands={updateMeters}
                />
              ) : (
                <p className="text-xs text-tx3">Visualizer is off. Session metrics stay visible during speech and dictation; audio playback is unchanged.</p>
              )}
            </div>

            <div className="grid grid-cols-4 gap-3 pt-1" aria-label="Speech frequency bands">
              {BANDS.map((band, idx) => (
                <div key={band.label} title={`${band.label}: ${band.range}`}>
                  <div className="mb-1 flex items-baseline justify-between gap-1">
                    <span className="text-xs font-medium text-tx2">{band.label}</span>
                  </div>
                  <span className="sphere-band-bar">
                    <b
                      ref={el => { meterRefs.current[idx] = el }}
                      style={{
                        background: `linear-gradient(90deg, var(--ms-${vis.palette}-${band.startStop}), var(--ms-${vis.palette}-${band.endStop}))`
                      }}
                    />
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Theme-calibrated palette picker */}
        <div className="set-row flex flex-wrap items-start gap-x-8 gap-y-2">
          <div className="min-w-[240px] flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-tx">Color palette</span>
              <span className="set-chip bg-sf3 text-tx2">{activePalette.label}</span>
            </div>
            <p className="mt-1 text-xs leading-5 text-tx2">
              Every palette adapts automatically to Dark and Light modes. <strong>Match Theme</strong> follows Warm and Cool appearance switches as well.
            </p>
          </div>
          <div className="grid w-[360px] max-w-full grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-label="Matrix Sphere color palette">
            {SPHERE_PALETTES.map(p => {
              const selected = vis.palette === p.id
              return (
                <button
                  key={p.id}
                  type="button"
                  data-sphere-palette={p.id}
                  aria-pressed={selected}
                  title={p.note}
                  className="sphere-swatch"
                  onClick={() => setVisualizer({ palette: p.id })}
                >
                  <span
                    className="sphere-swatch-bar"
                    style={{
                      background: `linear-gradient(112deg, var(--ms-${p.id}-1), var(--ms-${p.id}-3) 52%, var(--ms-${p.id}-5))`
                    }}
                  >
                    {selected ? (
                      <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-sb/85 text-tx">
                        <Check size={10} strokeWidth={2.2} />
                      </span>
                    ) : null}
                  </span>
                  <span className={`truncate text-xs ${selected ? 'font-medium text-tx' : 'text-tx2'}`}>{p.short}</span>
                </button>
              )
            })}
          </div>
        </div>

        {/* Voice response sliders */}
        <SliderRow
          label="Sensitivity"
          description="Increase first for a quiet voice or microphone. Lower if soft and loud sounds produce the same motion."
          value={vis.sensitivity}
          bounds={VISUALIZER_LIMITS.sensitivity}
          unit="%"
          onChange={sensitivity => setVisualizer({ sensitivity })}
        />
        <SliderRow
          label="Deformation"
          description="Controls how strongly and sharply speech bands sculpt the sphere into crests, folds, and ripples while resting spherical."
          value={vis.depth}
          bounds={VISUALIZER_LIMITS.depth}
          unit="%"
          onChange={depth => setVisualizer({ depth })}
        />
        <SliderRow
          label="Rotation"
          description="Spin speed around the vertical axis. Setting 0% keeps the lattice steady while speech waves still travel."
          value={vis.rotation}
          bounds={VISUALIZER_LIMITS.rotation}
          unit="%"
          onChange={rotation => setVisualizer({ rotation })}
        />

        {/* Performance controls */}
        <div className="set-row flex flex-wrap items-start gap-x-8 gap-y-2">
          <div className="min-w-[240px] flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-tx">Point density</span>
              <span className="set-chip num bg-sf3 text-tx2">{activeQuality.points}</span>
            </div>
            <p className="mt-1 text-xs leading-5 text-tx2">
              Number of lattice dots projected per frame. Balanced gives smooth detail with low CPU cost; Eco is lightest during local inference.
            </p>
          </div>
          <div className="flex w-[360px] max-w-full items-center">
            <div className="segmented" role="group" aria-label="Point density">
              {SPHERE_QUALITY.map(q => (
                <button
                  key={q.id}
                  type="button"
                  aria-pressed={vis.quality === q.id}
                  title={`${q.label} (${q.points})`}
                  onClick={() => setVisualizer({ quality: q.id })}
                >
                  {q.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="set-row flex flex-wrap items-start gap-x-8 gap-y-2">
          <div className="min-w-[240px] flex-1">
            <div className="text-sm font-medium text-tx">Frame limit</div>
            <p className="mt-1 text-xs leading-5 text-tx2">
              Maximum active refresh rate during speech. Resting states automatically throttle to 15 FPS or less.
            </p>
          </div>
          <div className="flex w-[360px] max-w-full items-center">
            <div className="segmented" role="group" aria-label="Frame limit">
              {SPHERE_FPS.map(fps => (
                <button
                  key={fps}
                  type="button"
                  aria-pressed={vis.fps === fps}
                  onClick={() => setVisualizer({ fps })}
                >
                  {fps} FPS
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Folded Advanced tuning */}
        <button
          type="button"
          className="set-row flex w-full items-center justify-between gap-2 bg-bg3/35 py-2.5 text-left text-xs font-medium text-tx2 hover:bg-bg3/60 hover:text-tx"
          aria-expanded={showAdvanced}
          onClick={() => setShowAdvanced(o => !o)}
        >
          <span className="flex items-center gap-1.5">
            <ChevronRight size={13} strokeWidth={1.7} className={showAdvanced ? 'rotate-90 transition-transform' : 'transition-transform'} />
            <span>Advanced tuning (scale, dot size, noise gate, release &amp; reduced motion)</span>
          </span>
        </button>

        {showAdvanced ? (
          <>
            <SliderRow
              label="Sphere scale"
              description="Visual size of the sphere inside its Session metrics slot without shifting layout alignment."
              value={vis.size}
              bounds={VISUALIZER_LIMITS.size}
              unit="%"
              onChange={size => setVisualizer({ size })}
            />
            <SliderRow
              label="Dot size"
              description="Radius of each antialiased lattice point. Larger dots emphasize glow; smaller dots reveal fine rows."
              value={vis.dotSize}
              bounds={VISUALIZER_LIMITS.dotSize}
              unit="%"
              onChange={dotSize => setVisualizer({ dotSize })}
            />
            <SliderRow
              label="Noise gate"
              description="Signal floor below which quiet background noise is ignored. Raise toward -40 dB for noisy rooms."
              value={vis.gate}
              bounds={VISUALIZER_LIMITS.gate}
              unit=" dB"
              onChange={gate => setVisualizer({ gate })}
            />
            <SliderRow
              label="Release"
              description="How quickly speech waves settle back down after each syllable. Longer release softens motion."
              value={vis.release}
              bounds={VISUALIZER_LIMITS.release}
              unit=" ms"
              onChange={release => setVisualizer({ release })}
            />
            <div className="set-row flex flex-wrap items-start gap-x-8 gap-y-2">
              <div className="min-w-[240px] flex-1">
                <div className="text-sm font-medium text-tx">Reduce motion</div>
                <p className="mt-1 text-xs leading-5 text-tx2">
                  Stops rotation and traveling waves, limits surface displacement, and caps updates at 15 FPS. Your OS reduced-motion setting also enables this automatically.
                </p>
              </div>
              <div className="flex w-[360px] max-w-full items-center">
                <button
                  type="button"
                  role="switch"
                  aria-checked={vis.reducedMotion}
                  aria-label="Reduce visualizer motion"
                  className="flex h-7 w-fit items-center gap-2 text-sm text-tx2"
                  onClick={() => setVisualizer({ reducedMotion: !vis.reducedMotion })}
                >
                  <span className={`relative inline-flex h-[18px] w-8 shrink-0 rounded-full transition-colors ${vis.reducedMotion ? 'bg-ac' : 'bg-ln2'}`}>
                    <span className={`absolute top-[3px] h-3 w-3 rounded-full transition-[left] ${vis.reducedMotion ? 'left-[17px] bg-aci' : 'left-[3px] bg-sf'}`} />
                  </span>
                  <span>{vis.reducedMotion ? 'On' : 'Off'}</span>
                </button>
              </div>
            </div>
          </>
        ) : null}
      </section>
    </div>
  )
}
