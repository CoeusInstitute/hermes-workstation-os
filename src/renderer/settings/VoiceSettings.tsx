import { AlertTriangle, ArrowUpRight, CheckCircle2, ChevronRight, ExternalLink, KeyRound, Loader2, Mic, RefreshCw, Square, Volume2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SettingField } from '../../shared/settings'
import { useModelCatalog } from '../chat/ModelMenus'
import { speaking, stop as stopSpeech, testVoice, useSpeech } from '../chat/speech'
import { useWakeWord } from '../chat/useWakeWord'
import { levelOf } from '../chat/voiceLoop'
import { audioConstraints, SILENCE_CHOICES, SPEED_CHOICES, useVoicePrefs } from '../chat/voicePrefs'
import { registerMicAnalyser } from '../chat/voiceSpectrum'
import { useGatewayEpoch } from '../shell/ConnectionBanner'
import { GlassSelect, type GlassSelectOption } from '../ui/GlassSelect'
import { ipcMessage } from '../ui/ipcMessage'
import { useTwoClick } from '../ui/twoClick'
import { AuxTaskRow } from './DesktopModelPages'
import { FastVoiceControlCard } from './FastVoiceControlCard'
import { SettingRow, useElevenlabsVoices } from './SettingRow'
import { useSettings } from './useSettings'
import {
  desktopCallSummary, type EnvInfoLite, geminiTakesTags, LIVE_ENGINE_NAMES, LOCAL_TTS_PROVIDERS, needsAction, providerAvailability,
  STT_PROVIDERS, TTS_PROVIDERS, type VoiceEngineStatus, type VoiceProviderSpec
} from './voiceProviders'

interface AudioDevice { deviceId: string; label: string }

function useAudioDevices() {
  const [inputs, setInputs] = useState<AudioDevice[]>([])
  const [outputs, setOutputs] = useState<AudioDevice[]>([])
  const [loading, setLoading] = useState(false)

  const refresh = useCallback(async () => {
    const media = navigator.mediaDevices
    if (!media?.enumerateDevices) return
    setLoading(true)
    try {
      const list = await media.enumerateDevices()
      const ins: AudioDevice[] = []
      const outs: AudioDevice[] = []
      let inIdx = 1
      let outIdx = 1
      for (const d of list) {
        if (!d.deviceId || d.deviceId === 'default' || d.deviceId === 'communications') continue
        if (d.kind === 'audioinput') ins.push({ deviceId: d.deviceId, label: d.label || `Microphone ${inIdx++}` })
        else if (d.kind === 'audiooutput') outs.push({ deviceId: d.deviceId, label: d.label || `Speaker ${outIdx++}` })
      }
      setInputs(ins)
      setOutputs(outs)
    } catch { /* enumeration unavailable in headless or restricted context */ } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
    const media = navigator.mediaDevices
    const onChange = () => void refresh()
    media?.addEventListener?.('devicechange', onChange)
    return () => media?.removeEventListener?.('devicechange', onChange)
  }, [refresh])

  return { inputs, outputs, loading, refresh }
}

const METER_BARS = 16

function ToggleSwitch({ checked, label, description, onChange }: { checked: boolean; label: string; description: string; onChange(next: boolean): void }) {
  return (
    <div className="set-row flex flex-wrap items-start gap-x-8 gap-y-2">
      <div className="min-w-[240px] flex-1">
        <div className="text-sm font-medium text-tx">{label}</div>
        <p className="mt-1 text-xs leading-5 text-tx2">{description}</p>
      </div>
      <div className="flex w-[360px] max-w-full items-center">
        <button type="button" role="switch" aria-checked={checked} aria-label={label}
          className="flex h-7 w-fit items-center gap-2 text-sm text-tx2"
          onClick={() => onChange(!checked)}>
          <span className={`relative inline-flex h-[18px] w-8 shrink-0 rounded-full transition-colors ${checked ? 'bg-ac' : 'bg-sf4'}`}>
            <span className={`absolute top-[3px] h-3 w-3 rounded-full transition-[left] ${checked ? 'left-[17px] bg-aci' : 'left-[3px] bg-tx3'}`} />
          </span>
          {checked ? 'On' : 'Off'}
        </button>
      </div>
    </div>
  )
}

export function VoiceTestButton({ compact = false, onStatus }: { compact?: boolean; onStatus?: (s: { ok?: boolean; text: string } | null) => void }) {
  const speech = useSpeech()
  const [localStatus, setLocalStatus] = useState<{ ok?: boolean; text: string } | null>(null)
  const testing = speech.who === 'test' && speech.state !== 'idle'
  useEffect(() => () => { if (speaking().who === 'test') stopSpeech() }, [])

  const report = (next: { ok?: boolean; text: string } | null) => {
    if (onStatus) onStatus(next)
    else setLocalStatus(next)
  }

  const run = async () => {
    if (testing) { stopSpeech(); report(null); return }
    report({ text: 'Generating sample…' })
    try {
      const res = await testVoice()
      report({ ok: true, text: res.provider ? `Played via ${res.provider}` : 'Playback succeeded' })
    } catch (error) {
      report({ ok: false, text: ipcMessage(error) })
    }
  }

  return (
    <div className="flex shrink-0 items-center gap-2">
      <button type="button" className={compact ? 'btn !h-7 shrink-0 px-2.5 text-xs' : 'btn !h-8 shrink-0 px-3 text-xs'}
        title={testing ? 'Stop voice preview' : 'Play a short sample using the active TTS provider and audio settings'}
        onClick={() => void run()}>
        {testing && speech.state === 'loading'
          ? <Loader2 size={13} strokeWidth={1.6} className="animate-spin text-ac" />
          : testing
            ? <Square size={11} strokeWidth={2} className="fill-current text-rk" />
            : <Volume2 size={13} strokeWidth={1.6} className="text-tx3" />}
        <span>{testing ? 'Stop test' : 'Test voice'}</span>
      </button>
      {!onStatus && localStatus ? <span className={`text-xs ${localStatus.ok === false ? 'text-rk' : localStatus.ok ? 'text-ps' : 'text-tx3'}`} role="status">{localStatus.text}</span> : null}
    </div>
  )
}

/** Workstation-native Audio Hardware, Live Mic Meter, TTS Audition, Behavior & Route cards for Settings -> Voice -> Conversation. */
export function VoiceSetupCards({ fields }: { fields: SettingField[] }) {
  const prefs = useVoicePrefs(s => s.prefs)
  const setPrefs = useVoicePrefs(s => s.set)
  const setPage = useSettings(s => s.setPage)
  const { inputs, outputs, loading, refresh } = useAudioDevices()

  const [micTesting, setMicTesting] = useState(false)
  const [micPending, setMicPending] = useState(false)
  const [micError, setMicError] = useState<string | null>(null)
  const aliveRef = useRef(true)
  const micReqRef = useRef(0)
  const testerRef = useRef<{ stop(): void } | null>(null)
  const meterBarsRef = useRef<Array<HTMLSpanElement | null>>([])
  const meterBoxRef = useRef<HTMLDivElement | null>(null)

  const paintMeter = useCallback((lvl: number) => {
    const clamped = Math.max(0, Math.min(1, lvl))
    if (meterBoxRef.current) meterBoxRef.current.setAttribute('aria-valuenow', String(Math.round(clamped * 100)))
    for (let idx = 0; idx < METER_BARS; idx++) {
      const el = meterBarsRef.current[idx]
      if (!el) continue
      const lit = clamped >= ((idx + 1) / METER_BARS) * 0.85
      el.dataset.lit = lit ? '1' : '0'
      el.className = `h-2.5 flex-1 rounded-sm transition-colors ${lit ? (idx >= 13 ? 'bg-rk' : idx >= 10 ? 'bg-ng' : 'bg-ps') : 'bg-n2'}`
    }
  }, [])

  const stopMicTest = useCallback(() => {
    micReqRef.current += 1
    testerRef.current?.stop()
    testerRef.current = null
    if (aliveRef.current) {
      setMicPending(false)
      setMicTesting(false)
      paintMeter(0)
    }
  }, [paintMeter])

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      micReqRef.current += 1
      testerRef.current?.stop()
      testerRef.current = null
    }
  }, [])

  const toggleMicTest = async () => {
    if (micPending) return
    if (micTesting) { stopMicTest(); return }
    setMicError(null)
    setMicPending(true)
    const req = ++micReqRef.current
    let stream: MediaStream | null = null
    let ctx: AudioContext | null = null
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints(prefs.inputDeviceId || undefined) })
      if (!aliveRef.current || micReqRef.current !== req) {
        stream.getTracks().forEach(t => t.stop())
        return
      }
      // Once permission is granted, device labels become populated; refresh the dropdown cleanly.
      void refresh()
      ctx = new AudioContext()
      void ctx.resume()
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 2048
      analyser.smoothingTimeConstant = 0
      ctx.createMediaStreamSource(stream).connect(analyser)
      const unregMic = registerMicAnalyser(analyser)
      const bytes = new Uint8Array(analyser.fftSize)
      const track = stream.getAudioTracks()[0]
      const onEnded = () => { if (micReqRef.current === req) stopMicTest() }
      track?.addEventListener('ended', onEnded)
      const timer = window.setInterval(() => {
        analyser.getByteTimeDomainData(bytes)
        paintMeter(Math.min(1, levelOf(bytes) * 3))
      }, 60)
      const liveStream = stream
      const liveCtx = ctx
      testerRef.current = {
        stop() {
          unregMic()
          window.clearInterval(timer)
          track?.removeEventListener('ended', onEnded)
          liveStream.getTracks().forEach(t => t.stop())
          void liveCtx.close().catch(() => {})
        }
      }
      setMicPending(false)
      setMicTesting(true)
    } catch (error) {
      stream?.getTracks().forEach(t => t.stop())
      void ctx?.close().catch(() => {})
      if (aliveRef.current && micReqRef.current === req) {
        setMicPending(false)
        setMicError(`Could not open microphone: ${ipcMessage(error)}`)
      }
    }
  }

  const sinkSupported = typeof HTMLAudioElement !== 'undefined' && typeof (HTMLAudioElement.prototype as any).setSinkId === 'function'
  const voiceModel = String(fields.find(f => f.key === 'auxiliary.voice_chat.model')?.value ?? '')
  const voiceProvider = String(fields.find(f => f.key === 'auxiliary.voice_chat.provider')?.value ?? '')
  const ttsProvider = String(fields.find(f => f.key === 'tts.provider')?.value ?? 'edge')
  // An unset stt.provider is Hermes's automatic pick, not "local": it runs the Nous Subscription when signed in.
  const sttProvider = String(fields.find(f => f.key === 'stt.provider')?.value ?? '')
  const sttModel = sttProvider ? String(fields.find(f => f.key === `stt.${sttProvider === 'nous' ? 'openai' : sttProvider}.model`)?.value ?? '') : ''
  const selectedInputMissing = Boolean(prefs.inputDeviceId) && !inputs.some(d => d.deviceId === prefs.inputDeviceId)
  const selectedOutputMissing = Boolean(prefs.outputDeviceId) && !outputs.some(d => d.deviceId === prefs.outputDeviceId)

  return (
    <div className="space-y-5" data-voice-setup>
      <section className="set-card" aria-label="Audio devices and test">
        <div className="set-card-head items-center">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-medium text-tx">Audio Devices & Live Test</h3>
            <p className="mt-0.5 text-xs text-tx2">Choose your microphone and playback settings for dictation, read aloud, and hands-free voice chat.</p>
          </div>
          <button type="button" className="icon-btn !h-7 !w-7 shrink-0" aria-label="Refresh audio devices" title="Refresh the list of connected microphones and speakers" onClick={() => void refresh()}>
            <RefreshCw size={13} strokeWidth={1.5} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>

        <div className="set-row flex flex-wrap items-start gap-x-8 gap-y-2">
          <div className="min-w-[240px] flex-1">
            <div className="text-sm font-medium text-tx">Microphone</div>
            <p className="mt-1 text-xs leading-5 text-tx2">Used for dictation and hands-free voice chat. Falls back to the Windows default if unplugged.</p>
          </div>
          <div className="flex w-[360px] max-w-full flex-col gap-2">
            <GlassSelect
              label="Microphone"
              value={prefs.inputDeviceId}
              options={[
                { value: '', label: 'System default' },
                ...(selectedInputMissing ? [{ value: prefs.inputDeviceId, label: `${prefs.inputDeviceLabel || 'Saved microphone'} (unplugged)`, tone: 'warn' as const }] : []),
                ...inputs.map(d => ({ value: d.deviceId, label: d.label }))
              ]}
              onChange={id => {
                const match = inputs.find(d => d.deviceId === id)
                setPrefs({ inputDeviceId: id, inputDeviceLabel: match?.label ?? '' })
                stopMicTest()
              }}
            />
            <div className="flex items-center gap-2.5">
              <button type="button" className="btn !h-7 shrink-0 px-2.5 text-xs" disabled={micPending} onClick={() => void toggleMicTest()}>
                {micPending ? <Loader2 size={12} strokeWidth={1.6} className="animate-spin text-tx3" />
                  : micTesting ? <Square size={10} strokeWidth={2} className="fill-current text-rk" />
                    : <Mic size={12} strokeWidth={1.6} className="text-tx3" />}
                <span>{micPending ? 'Opening…' : micTesting ? 'Stop mic test' : 'Test mic'}</span>
              </button>
              <div ref={meterBoxRef} className="flex h-4 flex-1 items-center gap-1" aria-label="Microphone signal level" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={0}>
                {Array.from({ length: METER_BARS }).map((_, idx) => (
                  <span key={idx} ref={el => { meterBarsRef.current[idx] = el }} className="h-2.5 flex-1 rounded-sm bg-n2 transition-colors" />
                ))}
              </div>
            </div>
            {micError ? <p className="text-xs text-rk" role="alert">{micError}</p> : null}
          </div>
        </div>

        {sinkSupported && outputs.length > 0 ? (
          <div className="set-row flex flex-wrap items-start gap-x-8 gap-y-2">
            <div className="min-w-[240px] flex-1">
              <div className="text-sm font-medium text-tx">Speaker output</div>
              <p className="mt-1 text-xs leading-5 text-tx2">Output device for Hermes speech playback.</p>
            </div>
            <div className="w-[360px] max-w-full">
              <GlassSelect
                label="Speaker output"
                value={prefs.outputDeviceId}
                options={[
                  { value: '', label: 'System default' },
                  ...(selectedOutputMissing ? [{ value: prefs.outputDeviceId, label: 'Saved speaker (unplugged)', tone: 'warn' as const }] : []),
                  ...outputs.map(d => ({ value: d.deviceId, label: d.label }))
                ]}
                onChange={v => setPrefs({ outputDeviceId: v })}
              />
            </div>
          </div>
        ) : null}

        <div className="set-row flex flex-wrap items-start gap-x-8 gap-y-2">
          <div className="min-w-[240px] flex-1">
            <div className="text-sm font-medium text-tx">Playback volume & speed</div>
            <p className="mt-1 text-xs leading-5 text-tx2">Applies to read aloud, voice chat replies, and voice previews.</p>
          </div>
          <div className="flex w-[360px] max-w-full flex-col gap-2.5">
            <div className="flex items-center gap-3">
              <input type="range" min={10} max={100} step={5} value={Math.round(prefs.volume * 100)}
                aria-label="Playback volume" className="h-1.5 flex-1 accent-[var(--ac)]"
                onChange={e => setPrefs({ volume: Number(e.target.value) / 100 })} />
              <span className="num w-10 text-right text-xs text-tx2">{Math.round(prefs.volume * 100)}%</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="segmented" role="group" aria-label="Playback speed">
                {SPEED_CHOICES.map(rate => (
                  <button key={rate} type="button" aria-pressed={prefs.playbackRate === rate} onClick={() => setPrefs({ playbackRate: rate })}>
                    {rate === 1 ? '1×' : `${rate}×`}
                  </button>
                ))}
              </div>
            </div>
            <VoiceTestButton />
          </div>
        </div>
      </section>

      <section className="set-card" aria-label="Workstation voice chat behavior">
        <div className="set-card-head">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-medium text-tx">Workstation Voice Chat</h3>
            <p className="mt-0.5 text-xs text-tx2">Press <kbd className="kbd">Alt+Shift+V</kbd> or click the voice button beside an empty message box to start talking. <kbd className="kbd">Space</kbd> skips speech; <kbd className="kbd">Esc</kbd> silences or ends.</p>
          </div>
        </div>
        <ToggleSwitch checked={prefs.pushToTalk} label="Hold Left Alt to speak" description="While the message box is focused, hold Left Alt to activate your microphone. Letting go stops the mic, sends your message to Hermes, and keeps spoken updates and replies playing."
          onChange={pushToTalk => setPrefs({ pushToTalk })} />
        <ToggleSwitch checked={prefs.readAloud} label="Read replies aloud" description="Automatically speak finished assistant replies even for typed messages."
          onChange={readAloud => setPrefs({ readAloud })} />
        <ToggleSwitch checked={prefs.streamSpeech} label="Read while it is written" description="Start speaking replies sentence by sentence as Hermes generates them, cutting latency."
          onChange={streamSpeech => setPrefs({ streamSpeech })} />
        <ToggleSwitch checked={prefs.bargeIn} label="Interrupt by speaking" description="Stop Hermes mid-reply when you start speaking during voice chat and send your interruption next."
          onChange={bargeIn => setPrefs({ bargeIn })} />
        <ToggleSwitch checked={prefs.narrateProgress} label="Conversational voice updates" description="Parallel Hermes voice narrator: speaks articulate first-person briefings (without punting to the chat box) and 80-second insight updates while long processes run. Never alters Hermes's model, prompt, or transcript."
          onChange={narrateProgress => setPrefs({ narrateProgress })} />
        <ToggleSwitch checked={prefs.stopPhrases} label='Say "stop" to end voice chat' description='Saying "stop", "stop listening", or "end conversation" ends hands-free voice chat cleanly instead of sending it.'
          onChange={stopPhrases => setPrefs({ stopPhrases })} />
        <div className="set-row flex flex-wrap items-start gap-x-8 gap-y-2">
          <div className="min-w-[240px] flex-1">
            <div className="text-sm font-medium text-tx">Pause before sending</div>
            <p className="mt-1 text-xs leading-5 text-tx2">How long Workstation waits in silence after you finish a sentence before transcribing and sending.</p>
          </div>
          <div className="w-[360px] max-w-full">
            <GlassSelect
              label="Pause before sending"
              value={String(prefs.silenceMs)}
              onChange={v => setPrefs({ silenceMs: Number(v) })}
              options={[
                ...(SILENCE_CHOICES.some(c => c.ms === prefs.silenceMs) ? [] : [{ value: String(prefs.silenceMs), label: `${(prefs.silenceMs / 1000).toFixed(1)} s` }]),
                ...SILENCE_CHOICES.map(c => ({ value: String(c.ms), label: c.label }))
              ]}
            />
          </div>
        </div>
      </section>

      <section className="set-card" aria-label="Active voice pipeline">
        <div className="set-card-head items-center">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-medium text-tx">Active Voice Pipeline</h3>
            <p className="mt-0.5 text-xs text-tx2">Quick overview of your speech-to-text, fast voice model, and text-to-speech providers.</p>
          </div>
        </div>
        <div className="set-row flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm font-medium text-tx">Voice chat model route</div>
            <p className="num mt-0.5 text-xs text-tx2">{voiceModel ? `${voiceModel}${voiceProvider ? ` · ${voiceProvider}` : ''}` : 'Inherits main chat model'}</p>
          </div>
          <span className="set-chip bg-sf3 text-tx2">Configured below</span>
        </div>
        <div className="set-row flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm font-medium text-tx">Transcription (STT)</div>
            <p className="num mt-0.5 text-xs text-tx2">{sttProvider || 'Automatic (Nous Subscription when signed in, else on-device)'}{sttModel ? ` · ${sttModel}` : ''}</p>
          </div>
          <button type="button" className="btn btn-quiet !h-7 px-2.5 text-xs" onClick={() => setPage('voice', 'stt')}>
            <span>Configure STT</span><ArrowUpRight size={13} strokeWidth={1.5} />
          </button>
        </div>
        <div className="set-row flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm font-medium text-tx">Speech playback (TTS)</div>
            <p className="num mt-0.5 text-xs text-tx2">{ttsProvider}</p>
          </div>
          <button type="button" className="btn btn-quiet !h-7 px-2.5 text-xs" onClick={() => setPage('voice', 'tts')}>
            <span>Configure TTS</span><ArrowUpRight size={13} strokeWidth={1.5} />
          </button>
        </div>
      </section>
    </div>
  )
}

/** Inline readiness & credential bar for the ONE active STT or TTS provider (secrets stay masked via `/api/env`). */
function ProviderKeyBar({ spec, kind, env, engines, onEnvUpdate }: {
  spec: VoiceProviderSpec
  kind: 'stt' | 'tts'
  env: Record<string, EnvInfoLite>
  engines?: VoiceEngineStatus
  onEnvUpdate?: (next: Record<string, EnvInfoLite>) => void
}) {
  const avail = providerAvailability(spec, env, engines, kind)
  const setPage = useSettings(s => s.setPage)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const [expanded, setExpanded] = useState(false)
  const twoClick = useTwoClick()

  useEffect(() => {
    setStatus(null)
    setExpanded(false)
  }, [spec.id])

  const saveKey = async (name: string) => {
    const val = (drafts[name] ?? '').trim()
    if (!val || busyKey || !onEnvUpdate) return
    setBusyKey(name); setStatus(null)
    try {
      const updated = await window.settings.envSet(name, val)
      onEnvUpdate(updated)
      useModelCatalog.getState().refresh()
      if (name === 'ELEVENLABS_API_KEY') void useElevenlabsVoices.getState().load(true)
      setDrafts(d => ({ ...d, [name]: '' }))
      setStatus({ ok: true, text: `Saved ${name}` })
    } catch (err) {
      setStatus({ ok: false, text: ipcMessage(err) })
    } finally {
      setBusyKey(null)
    }
  }

  const removeKey = async (name: string) => {
    if (busyKey || !onEnvUpdate || !twoClick.confirm(name)) return
    setBusyKey(name); setStatus(null)
    try {
      const updated = await window.settings.envDelete(name)
      onEnvUpdate(updated)
      useModelCatalog.getState().refresh()
      if (name === 'ELEVENLABS_API_KEY') void useElevenlabsVoices.getState().load(true)
      setStatus({ ok: true, text: `Removed ${name}` })
    } catch (err) {
      setStatus({ ok: false, text: ipcMessage(err) })
    } finally {
      setBusyKey(null)
    }
  }

  // Local, keyless or Nous-managed provider: report Hermes's ACTUAL install / sign-in status instead of assuming ready.
  if (spec.envKeys.length === 0) {
    if (avail.kind === 'needs-auth') {
      return (
        <div className="set-row flex flex-wrap items-center gap-2 bg-ng/10 py-2.5 text-xs text-ng" data-provider-auth={spec.id} role="status">
          <AlertTriangle size={14} strokeWidth={1.6} className="shrink-0" />
          <span className="min-w-0 flex-1">
            <strong className="font-medium text-tx">{spec.name}</strong> {avail.label === 'Not in your plan' ? 'is not included in your Nous plan.' : 'needs a Nous Portal sign-in (Providers → Accounts).'}
          </span>
          <button type="button" className="btn !h-6 px-2 text-xs" onClick={() => setPage('providers', 'accounts')}>Open Accounts</button>
        </div>
      )
    }
    if (avail.kind === 'not-installed') {
      return (
        <div className="set-row flex flex-wrap items-center gap-2 bg-ng/10 py-2.5 text-xs text-ng" data-provider-auth={spec.id} role="status">
          <AlertTriangle size={14} strokeWidth={1.6} className="shrink-0" />
          <span className="min-w-0 flex-1">
            <strong className="font-medium text-tx">{spec.name}</strong> is not installed in Hermes yet. {spec.installHint}
          </span>
        </div>
      )
    }
    return (
      <div className="set-row flex flex-wrap items-center gap-2 bg-bg3/50 py-2.5 text-xs text-tx2" data-provider-auth={spec.id}>
        <CheckCircle2 size={14} strokeWidth={1.6} className="shrink-0 text-ps" />
        <span>
          <strong className="font-medium text-tx">{spec.name}</strong> requires no API key (
          {spec.id === 'local' && engines?.cudaDevices ? 'installed · CUDA GPU detected' : spec.mode === 'local' ? 'runs locally on this workstation' : spec.mode === 'managed' ? 'billed to your Nous subscription' : 'free cloud service'}
          ).
        </span>
      </div>
    )
  }

  if (!onEnvUpdate) return null
  const ready = avail.kind === 'ready'
  const firstSet = spec.envKeys.find(k => env[k.name]?.is_set)
  const hint = firstSet ? env[firstSet.name]?.redacted_value : null

  return (
    <div className="set-row space-y-2.5 bg-bg3/50" data-provider-auth={spec.id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <KeyRound size={14} strokeWidth={1.6} className={ready ? 'text-ps' : 'text-ng'} />
          <span className="text-xs font-medium text-tx">{spec.name} API Credentials</span>
          <span className={`set-chip ${ready ? 'bg-ps/15 text-ps' : 'bg-ng/15 text-ng'}`}>{ready ? (hint ? `Key saved ${hint}` : firstSet ? 'Key configured' : avail.label) : avail.kind === 'needs-auth' ? 'Sign-in or API key needed' : 'API key needed'}</span>
        </div>
        <div className="flex items-center gap-2">
          {spec.docsUrl ? (
            <button type="button" className="btn btn-quiet !h-6 !px-1 text-xs" onClick={() => void window.shell.openUrl(spec.docsUrl!)}>
              <span>Get API key</span><ExternalLink size={11} strokeWidth={1.5} />
            </button>
          ) : null}
          {ready ? (
            <button type="button" className="btn btn-quiet !h-6 !px-1.5 text-xs" onClick={() => setExpanded(e => !e)}>
              {expanded ? 'Hide keys' : 'Manage keys'}
            </button>
          ) : null}
        </div>
      </div>

      {(expanded || !ready) ? (
        <div className="space-y-2.5 pb-0.5">
          {spec.envKeys.map(k => {
            const info = env[k.name]
            const isSet = Boolean(info?.is_set)
            const draft = drafts[k.name] ?? ''
            const busy = busyKey === k.name
            const confirming = twoClick.armed === k.name
            return (
              <div key={k.name} className="flex flex-wrap items-center gap-2">
                <div className="min-w-[200px] flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="num text-xs font-medium text-tx">{k.name}</span>
                    {isSet
                      ? <span className="set-chip num bg-ps/15 text-ps">{info?.redacted_value || 'Saved'}</span>
                      : <span className="set-chip bg-sf3 text-tx3">{k.optional ? 'Optional' : 'Not set'}</span>}
                  </div>
                  <p className="text-xs text-tx3">{k.label}</p>
                </div>
                <div className="flex w-[360px] max-w-full items-center gap-1.5">
                  <input
                    type="password"
                    className="input !h-7 min-w-0 flex-1 !py-1 text-xs"
                    placeholder={isSet ? 'Paste new key to replace…' : `Paste ${k.name}…`}
                    aria-label={k.name}
                    value={draft}
                    disabled={busy}
                    autoComplete="off"
                    onChange={e => setDrafts(d => ({ ...d, [k.name]: e.target.value }))}
                    onKeyDown={e => { if (e.key === 'Enter' && draft.trim()) void saveKey(k.name) }}
                  />
                  <button type="button" className="btn btn-primary !h-7 shrink-0 px-2.5 text-xs disabled:opacity-35" disabled={busy || !draft.trim()} onClick={() => void saveKey(k.name)}>
                    {busy ? 'Saving…' : 'Save'}
                  </button>
                  {isSet ? (
                    <button type="button" className={`btn btn-quiet !h-7 shrink-0 !px-2 text-xs ${confirming ? '!text-rk' : 'text-tx2 hover:!text-rk'}`} disabled={busy}
                      title={confirming ? `Click again to remove ${k.name} from Hermes .env` : `Remove ${k.name} (takes two clicks)`}
                      onClick={() => void removeKey(k.name)}>
                      {confirming ? 'Confirm' : 'Remove'}
                    </button>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      ) : null}
      {status ? <p className={`text-xs ${status.ok ? 'text-ps' : 'text-rk'}`} role="status">{status.text}</p> : null}
    </div>
  )
}

/** Active-only STT or TTS configuration card: one provider dropdown, real availability check, primary controls first, advanced tuning folded. */
export function VoiceProviderSection({ kind, fields, changedOnly, env = {}, engines, onEnvUpdate }: {
  kind: 'stt' | 'tts'
  fields: SettingField[]
  changedOnly: boolean
  env?: Record<string, EnvInfoLite>
  engines?: VoiceEngineStatus
  onEnvUpdate?: (next: Record<string, EnvInfoLite>) => void
}) {
  const store = useSettings(s => s.set)
  const reset = useSettings(s => s.reset)
  const writes = useSettings(s => s.writes)
  const twoClick = useTwoClick()
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [testStatus, setTestStatus] = useState<{ ok?: boolean; text: string } | null>(null)

  const providerKey = kind === 'stt' ? 'stt.provider' : 'tts.provider'
  const providerField = fields.find(f => f.key === providerKey)
  const providers = kind === 'stt' ? STT_PROVIDERS : TTS_PROVIDERS
  // Hermes seeds no stt.provider: unset is automatic (Nous Subscription when signed in and entitled, else Local Whisper),
  // Never claim the microphone is local until Hermes identifies the automatic route.
  const automatic = kind === 'stt' && providerField !== undefined && !providerField.hasValue
  const autoPick = automatic ? engines?.stt?.auto : undefined
  const autoName = autoPick === 'disabled' ? 'speech-to-text off' : autoPick === 'none' ? 'nothing ready'
    : autoPick ? providers.find(p => p.id === autoPick)?.name ?? autoPick : ''
  const activeProvider = automatic
    ? (autoPick === 'none' ? 'local' : autoPick ?? '')
    : String(providerField?.value ?? (kind === 'stt' ? 'local' : 'edge')).toLowerCase() || (kind === 'stt' ? 'local' : 'edge')
  const checking = !engines && !!onEnvUpdate && !!window.settings?.voiceEngines
  const activeSpec = providers.find(p => p.id === activeProvider)
  const savingProvider = writes[providerKey]?.state === 'saving'
  const activeAvail = !checking && activeSpec && (!automatic || (autoPick && autoPick !== 'disabled' && autoPick !== 'none')) ? providerAvailability(activeSpec, env, engines, kind) : null

  useEffect(() => { setTestStatus(null) }, [activeProvider])

  // Split active-provider fields into essential controls (always shown) vs tuning knobs (collapsed under Advanced).
  const providerPrefix = `${kind}.${activeSpec?.section ?? activeProvider}.`
  const managed = activeSpec?.mode === 'managed'
  const { primary, advanced } = useMemo(() => {
    const pick = (k: string) => fields.find(f => f.key === k)
    const prim: SettingField[] = []
    const adv: SettingField[] = []
    const seen = new Set<string>([providerKey])

    const addPrimary = (f?: SettingField) => {
      if (f && f.known && !seen.has(f.key)) { seen.add(f.key); prim.push(f) }
    }
    const addAdv = (f?: SettingField) => {
      if (f && f.known && !seen.has(f.key)) { seen.add(f.key); adv.push(f) }
    }

    // Active provider's own essential knobs first (model, voice, audio tags, and ElevenLabs voice tuning sliders)
    const providerFields = fields.filter(f => f.known && f.key.startsWith(providerPrefix))
    const essentialLeafs = new Set([
      'model', 'model_id', 'voice', 'voice_id', 'audio_tags', 'auto_speech_tags', 'initial_prompt',
      ...(activeProvider === 'elevenlabs' ? ['stability', 'similarity_boost', 'style', 'speed', 'use_speaker_boost'] : [])
    ])
    const rank = (k: string) => {
      const leaf = k.split('.').pop() ?? ''
      if (leaf === 'model' || leaf === 'model_id') return 0
      if (leaf === 'voice' || leaf === 'voice_id') return 1
      if (leaf === 'audio_tags' || leaf === 'auto_speech_tags') return 2
      if (leaf === 'stability') return 3
      if (leaf === 'similarity_boost') return 4
      if (leaf === 'style') return 5
      if (leaf === 'speed') return 6
      if (leaf === 'use_speaker_boost') return 7
      if (leaf === 'base_url') return 90
      return 10
    }
    const sortedSpecific = [...providerFields].sort((a, b) => rank(a.key) - rank(b.key) || a.key.localeCompare(b.key))
    for (const f of sortedSpecific) {
      const leaf = f.key.split('.').pop() ?? ''
      if (managed && leaf === 'base_url') continue // the managed Nous route fixes its own endpoint
      if (essentialLeafs.has(leaf)) addPrimary(f)
      else addAdv(f)
    }

    if (kind === 'stt') {
      const enabledField = pick('stt.enabled')
      if (enabledField && enabledField.value === false) addPrimary(enabledField)
      else addAdv(enabledField)
      addPrimary(pick('stt.language'))
      const live = pick('voice.streaming_stt')
      if (live) addPrimary({ ...live, type: 'select', options: ['auto', 'on', 'off'], value: live.value === true ? 'on' : live.value === false ? 'off' : live.value })
      addPrimary(pick('stt.streaming'))
      addAdv(pick('stt.echo_transcripts'))
      if (activeProvider !== 'local' && activeProvider !== 'local_command') {
        addAdv(pick('stt.cloud_trim_silence'))
        addAdv(pick('stt.cloud_trim_threshold_db'))
        addAdv(pick('stt.cloud_trim_keep_ms'))
      }
    } else {
      addAdv(pick('tts.speed'))
      addAdv(pick('tts.streaming.min_len'))
      if (LOCAL_TTS_PROVIDERS.has(activeProvider)) addAdv(pick('tts.keep_warm_seconds'))
      addAdv(pick('voice.auto_tts'))
    }

    return { primary: prim, advanced: adv }
  }, [fields, kind, activeProvider, providerPrefix, providerKey, managed])

  const filterChanged = (list: SettingField[]) => (changedOnly ? list.filter(f => f.changed) : list)
  const visiblePrimary = filterChanged(primary)
  const visibleAdvanced = filterChanged(advanced)
  const advancedOpen = showAdvanced || (changedOnly && visibleAdvanced.length > 0)

  const geminiField = fields.find(f => f.key === 'tts.gemini.model')
  const geminiModel = String(geminiField?.value ?? '')
  const geminiDefault = String(geminiField?.fallback ?? '')
  const geminiOffers38 = /gemini-3\.8/i.test(geminiDefault)
  const geminiAudioTags = fields.find(f => f.key === 'tts.gemini.audio_tags')?.value === true
  const geminiTagsMismatch = kind === 'tts' && activeProvider === 'gemini' && geminiAudioTags && !geminiTakesTags(geminiModel, geminiDefault)
  const elevenlabsModel = String(fields.find(f => f.key === 'tts.elevenlabs.model_id')?.value ?? '')
  const elevenlabsV3Note = kind === 'tts' && activeProvider === 'elevenlabs' && /^eleven_(ttv_)?v3$/i.test(elevenlabsModel)

  const statusTone = activeAvail?.kind === 'ready'
    ? 'bg-ps/15 text-ps'
    : needsAction(activeAvail?.kind)
      ? 'bg-ng/15 text-ng'
      : 'bg-sf3 text-tx2'

  return (
    <section className="set-card" data-voice-provider-section={kind}>
      <div className="set-card-head items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-medium text-tx">{kind === 'stt' ? 'Speech-to-Text (Your Voice → Text)' : 'Text-to-Speech (Hermes → Audio)'}</h3>
            {activeAvail ? <span className={`set-chip ${statusTone}`}>{activeAvail.label}</span> : null}
          </div>
          <p className="mt-0.5 text-xs text-tx2">
            Only the selected provider's settings are shown. Inactive providers stay hidden.
          </p>
        </div>
        {kind === 'tts' ? <VoiceTestButton compact onStatus={setTestStatus} /> : null}
      </div>

      {/* Dedicated full-width test result banner so long errors never squish the card header. */}
      {testStatus ? (
        <div className={`set-row flex items-start gap-2 py-2.5 text-xs ${testStatus.ok === false ? 'bg-rk/10 text-rk' : testStatus.ok ? 'bg-ps/10 text-ps' : 'bg-bg3/50 text-tx2'}`} role="status">
          {testStatus.ok === false ? <AlertTriangle size={14} strokeWidth={1.6} className="mt-0.5 shrink-0" /> : null}
          <span className="min-w-0 flex-1 break-words">{testStatus.text}</span>
          <button type="button" className="btn btn-quiet !h-5 shrink-0 !px-1.5 text-xs" onClick={() => setTestStatus(null)}>Dismiss</button>
        </div>
      ) : null}

      {/* Single authoritative provider dropdown (matches SettingRow's exact 240px / 360px column rails). */}
      <div className="set-row flex flex-wrap items-start gap-x-8 gap-y-2" data-setting={providerKey} data-changed={providerField?.changed ? 'true' : undefined}>
        <div className="min-w-[240px] flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-tx">Active {kind.toUpperCase()} Provider</span>
            {providerField?.changed ? <span className="set-chip bg-ac/10 text-ac">Changed</span> : null}
          </div>
          <p className="mt-1 text-xs leading-5 text-tx2">
            {automatic
              ? 'Not set, so Hermes picks: the Nous Subscription when this profile is signed in to an entitled Nous account, else Local (on-device). An API key alone never selects a paid service.'
              : activeSpec ? `${activeSpec.tagline}${activeSpec.note ? ` · ${activeSpec.note}` : ''}` : `Using ${activeProvider}.`}
          </p>
        </div>
        <div className="flex w-[360px] max-w-full flex-col gap-1.5">
          <GlassSelect
            label={kind === 'stt' ? 'Speech-to-text provider' : 'Text-to-speech provider'}
            value={automatic ? '' : activeProvider}
            disabled={savingProvider}
            options={[
              ...(automatic ? [{ value: '', label: autoName ? `Automatic · ${autoName}` : 'Automatic', tone: 'muted' as const }] : []),
              ...(automatic || providers.some(p => p.id === activeProvider) ? [] : [{ value: activeProvider, label: `${activeProvider} (stored)`, tone: 'muted' as const }]),
              ...[...providers]
                .sort((a, b) => {
                  const rank = (m: VoiceProviderSpec['mode']) => (m === 'local' ? 0 : m === 'free' ? 1 : m === 'managed' ? 2 : 3)
                  return rank(a.mode) - rank(b.mode)
                })
                .map((p): GlassSelectOption => {
                  const st = providerAvailability(p, env, engines, kind)
                  return {
                    value: p.id,
                    label: p.name,
                    badge: checking ? 'Checking…' : st.label,
                    tone: checking ? 'muted' : st.kind === 'ready' ? 'ready' : needsAction(st.kind) ? 'warn' : 'muted',
                    group: p.mode === 'local' ? 'Local (On-Device)' : p.mode === 'free' ? 'Free Cloud' : p.mode === 'managed' ? 'Nous Subscription' : 'Cloud API'
                  }
                })
            ]}
            onChange={v => { if (v) void store(providerKey, v) /* Automatic is offered only while it is the state; the two-click reset below returns to it */ }}
          />
          {providerField?.changed ? (
            <div className="flex items-center justify-between text-xs text-tx3">
              <span className="num">Default: {String(providerField.fallback ?? '') || 'Automatic'}</span>
              <button type="button" className={`btn btn-quiet !h-5 !px-0 text-xs ${twoClick.armed === providerKey ? '!text-rk' : ''}`}
                onClick={() => { if (twoClick.confirm(providerKey)) void reset(providerKey) }}>
                {twoClick.armed === providerKey ? 'Confirm reset' : 'Reset to default'}
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {/* Active provider's readiness / API key bar */}
      {checking || (automatic && !autoPick) ? (
        <div className="set-row text-xs text-tx2" role="status">{checking ? 'Checking speech providers…' : 'Hermes did not report the automatic provider. Select one to choose where audio goes.'}</div>
      ) : activeSpec ? <ProviderKeyBar spec={activeSpec} kind={kind} env={env} engines={engines} onEnvUpdate={onEnvUpdate} /> : null}

      {geminiTagsMismatch ? (
        <div className="set-row flex flex-wrap items-center gap-2 bg-ng/10 py-2.5 text-xs text-ng" role="status">
          <AlertTriangle size={14} strokeWidth={1.6} className="shrink-0" />
          <span className="min-w-0 flex-1">
            Gemini audio tags only work with a Gemini 3.8 or 3.1 TTS model. Switch Gemini TTS Model below or turn Audio tags off.
            {!geminiOffers38 ? ' This Hermes does not offer a Gemini 3.8 model.' : ''}
          </span>
          {geminiOffers38 ? (
            <button type="button" className="btn !h-6 px-2 text-xs" onClick={() => void store('tts.gemini.model', geminiDefault)}>Switch to Gemini 3.8 TTS</button>
          ) : null}
        </div>
      ) : null}

      {activeProvider === 'elevenlabs' && visiblePrimary.some(f => f.key === 'tts.elevenlabs.stability') ? (
        <p className="set-row text-xs text-tx2" role="note">These tuning values require a Hermes backend that forwards voice settings. Saving a slider does not confirm playback support. See the installation guide.</p>
      ) : null}
      {elevenlabsV3Note ? (
        <div className="set-row flex flex-wrap items-center gap-2 bg-bg3/50 py-2 text-xs text-tx2" role="status">
          <span className="min-w-0 flex-1">On Eleven v3, <strong className="font-medium text-tx">Stability</strong> drives expressiveness; style exaggeration, speed, and speaker boost primarily apply to ElevenLabs v2 and v2.5 models.</span>
        </div>
      ) : null}

      {/* Essential active-provider controls */}
      {visiblePrimary.map(f => <SettingRow key={f.key} field={f} />)}

      {/* Folded advanced tuning controls for the active provider */}
      {visibleAdvanced.length > 0 ? (
        <>
          <button
            type="button"
            className="set-row flex w-full items-center justify-between gap-2 bg-bg3/35 py-2.5 text-left text-xs font-medium text-tx2 hover:bg-bg3/60 hover:text-tx"
            aria-expanded={advancedOpen}
            onClick={() => setShowAdvanced(o => !o)}
          >
            <span className="flex items-center gap-1.5">
              <ChevronRight size={13} strokeWidth={1.7} className={advancedOpen ? 'rotate-90 transition-transform' : 'transition-transform'} />
              <span>Advanced {activeSpec?.name ?? activeProvider} &amp; {kind.toUpperCase()} options ({visibleAdvanced.length})</span>
            </span>
          </button>
          {advancedOpen ? visibleAdvanced.map(f => <SettingRow key={f.key} field={f} />) : null}
        </>
      ) : null}
    </section>
  )
}

/** Shared hook loading live `.env` catalog and Hermes Python local engine status for Voice subpages (refreshes on gateway restart). */
function useVoiceEnv(
  fields: SettingField[],
  envProp?: Record<string, EnvInfoLite>,
  onEnvUpdate?: (next: Record<string, EnvInfoLite>) => void
) {
  const [localEnv, setLocalEnv] = useState<Record<string, EnvInfoLite>>({})
  const [engines, setEngines] = useState<VoiceEngineStatus | undefined>(undefined)
  const [envTick, setEnvTick] = useState(0)
  const env = envProp && Object.keys(envProp).length > 0 ? envProp : localEnv
  const onEnvUpdateRef = useRef(onEnvUpdate)
  onEnvUpdateRef.current = onEnvUpdate
  // A saved or removed key changes Hermes's row readiness (and what automatic STT runs): read it again.
  const takeEnv = useCallback((next: Record<string, EnvInfoLite>) => { setLocalEnv(next); onEnvUpdateRef.current?.(next) }, [])
  const updateEnv = useCallback((next: Record<string, EnvInfoLite>) => { takeEnv(next); setEnvTick(t => t + 1) }, [takeEnv])
  const readinessSig = ['stt.provider', 'stt.enabled', 'tts.provider', 'voice.voice_chat_mode']
    .map(k => String(fields.find(f => f.key === k)?.value ?? '')).join('|')
  const generation = useRef(0)
  const probedEpoch = useRef(0)

  const gatewayEpoch = useGatewayEpoch()
  const hasFields = fields.length > 0
  const hasEnvProp = Boolean(envProp && Object.keys(envProp).length > 0)
  useEffect(() => {
    if (!hasFields || hasEnvProp) return
    const listFn = window.settings?.envList
    if (typeof listFn !== 'function') return
    let cancelled = false
    void listFn().then(list => { if (!cancelled) takeEnv(list as Record<string, EnvInfoLite>) }).catch(() => {})
    return () => { cancelled = true }
  }, [hasFields, hasEnvProp, gatewayEpoch, takeEnv])
  useEffect(() => {
    if (!hasFields) return
    const engFn = window.settings?.voiceEngines
    if (typeof engFn !== 'function') return
    // Re-probe the local packages only once per gateway restart; only the newest answer may land.
    const force = gatewayEpoch > 1 && probedEpoch.current !== gatewayEpoch
    probedEpoch.current = gatewayEpoch
    const mine = ++generation.current
    void engFn(force).then(next => { if (mine === generation.current) setEngines(next) }).catch(() => {
      if (mine === generation.current) setEngines({ localPackages: {}, cudaDevices: 0, checked: false })
    })
  }, [hasFields, gatewayEpoch, readinessSig, envTick])

  return { env, engines, updateEnv }
}

/** Dedicated Text-to-Speech (TTS) subpage: active TTS audio engine + optional Speech Tags text-LLM rewriter for Gemini/xAI. */
export function TtsSubpage({ fields, changedOnly, env: envProp, onEnvUpdate }: {
  fields: SettingField[]
  changedOnly: boolean
  env?: Record<string, EnvInfoLite>
  onEnvUpdate?: (next: Record<string, EnvInfoLite>) => void
}) {
  const { env, engines, updateEnv } = useVoiceEnv(fields, envProp, onEnvUpdate)
  const ttsProvider = String(fields.find(f => f.key === 'tts.provider')?.value ?? 'edge').toLowerCase()
  const ttsModel = String(fields.find(f => f.key === `tts.${ttsProvider}.model`)?.value ?? '')
  const geminiDefault = String(fields.find(f => f.key === 'tts.gemini.model')?.fallback ?? '')
  const supportsTags = ttsProvider === 'gemini' || ttsProvider === 'xai'
  // Gemini 3.8 only inserts momentary <events>; it never rewrites words or delivery.
  const vocalEvents = ttsProvider === 'gemini' && /gemini-3\.8/i.test(ttsModel || geminiDefault)
  const tagsEnabled = (ttsProvider === 'gemini' && fields.find(f => f.key === 'tts.gemini.audio_tags')?.value === true && geminiTakesTags(ttsModel, geminiDefault))
    || (ttsProvider === 'xai' && fields.find(f => f.key === 'tts.xai.auto_speech_tags')?.value === true)
  const tagTaskFields = useMemo(() => fields.filter(f => f.known && f.key.startsWith('auxiliary.tts_audio_tags.')), [fields])
  const showTagCard = supportsTags && tagTaskFields.length > 0 && (!changedOnly || tagTaskFields.some(f => f.changed))

  return (
    <div className="space-y-5" data-tts-subpage>
      <VoiceProviderSection kind="tts" fields={fields} changedOnly={changedOnly} env={env} engines={engines} onEnvUpdate={updateEnv} />
      {showTagCard ? (
        <section className="set-card" aria-label="Speech tags rewriter">
          <div className="set-card-head items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-medium text-tx">Expressive Speech Tags Rewriter</h3>
                <span className={`set-chip ${tagsEnabled ? 'bg-ps/15 text-ps' : 'bg-sf3 text-tx3'}`}>{tagsEnabled ? 'Active' : 'Off · turn Audio tags on above'}</span>
              </div>
              <p className="mt-0.5 text-xs leading-5 text-tx2">
                Optional <strong>text LLM</strong> (not the TTS audio model above) that{' '}
                {vocalEvents
                  ? <>adds vocal sounds and pauses like <code className="num text-tx">&lt;laugh&gt;</code> or <code className="num text-tx">&lt;short pause&gt;</code> to reply scripts before speech synthesis. The words stay as they are; tone and pace come from Style, under Advanced.</>
                  : <>rewrites reply scripts with cues like <code className="num text-tx">[laughs]</code> or <code className="num text-tx">[sighs]</code> before speech synthesis.</>}
                {' '}Use a fast model with low or none effort.
              </p>
            </div>
          </div>
          <AuxTaskRow name="tts_audio_tags" taskFields={tagTaskFields} allFields={fields} compact />
        </section>
      ) : null}
    </div>
  )
}

/** Dedicated Speech-to-Text (STT) subpage: active STT provider, real CUDA/key readiness, and transcription model controls. */
export function SttSubpage({ fields, changedOnly, env: envProp, onEnvUpdate }: {
  fields: SettingField[]
  changedOnly: boolean
  env?: Record<string, EnvInfoLite>
  onEnvUpdate?: (next: Record<string, EnvInfoLite>) => void
}) {
  const { env, engines, updateEnv } = useVoiceEnv(fields, envProp, onEnvUpdate)
  return (
    <div className="space-y-5" data-stt-subpage>
      <VoiceProviderSection kind="stt" fields={fields} changedOnly={changedOnly} env={env} engines={engines} onEnvUpdate={updateEnv} />
    </div>
  )
}

/** Active-only Voice Chat Model Override, Gateway Voice Mode & Wake Word section for Settings -> Voice -> Devices & Chat. */
export function GatewayVoiceSection({ fields, changedOnly }: { fields: SettingField[]; changedOnly: boolean }) {
  const wake = useWakeWord()
  const reloadSettings = useSettings(s => s.load)
  const { engines } = useVoiceEnv(fields)
  const live = engines?.live
  const filterChanged = (list: SettingField[]) => (changedOnly ? list.filter(f => f.changed) : list)
  const pick = (k: string) => fields.find(f => f.key === k)

  const voiceMode = String(pick('voice.voice_chat_mode')?.value ?? 'auto').toLowerCase()
  // Active-only: the chosen live engine's settings, or under Auto the engine Hermes resolved; none for chained.
  const liveEngine = voiceMode === 'auto' ? live?.mode ?? '' : voiceMode
  const liveName = LIVE_ENGINE_NAMES[liveEngine]
  const wakeEnabled = pick('wake_word.enabled')?.value === true
  const wakeProvider = String(pick('wake_word.provider')?.value ?? 'auto').toLowerCase()
  const voiceChatFields = useMemo(() => fields.filter(f => f.known && f.key.startsWith('auxiliary.voice_chat.')), [fields])
  const spokenFields = filterChanged(fields.filter(f => f.known && ['voice.instructions', 'voice.concise_responses'].includes(f.key)))
  const showVoiceChatCard = spokenFields.length > 0 || (voiceChatFields.length > 0 && (!changedOnly || voiceChatFields.some(f => f.changed)))

  const modeFields = useMemo(() => {
    const base = ['voice.voice_chat_mode', 'voice.max_recording_seconds', 'voice.client_direct', ...(liveName ? ['voice.greeting'] : [])]
      .map(pick).filter((f): f is SettingField => Boolean(f?.known))
    if (liveName) {
      const prefix = `voice.${liveEngine.replace(/-/g, '_')}.`
      base.push(...fields.filter(f => f.known && f.key.startsWith(prefix)))
    }
    return base
  }, [fields, liveEngine, liveName])

  const wakeFields = useMemo(() => {
    const toggle = pick('wake_word.enabled')
    if (!toggle) return []
    if (!wakeEnabled) return [toggle]
    const list: SettingField[] = [toggle]
    const providerPrefixes = ['wake_word.openwakeword.', 'wake_word.sherpa.', 'wake_word.porcupine.']
    for (const f of fields) {
      if (!f.known || !f.key.startsWith('wake_word.') || f.key === 'wake_word.enabled') continue
      const matchPrefix = providerPrefixes.find(p => f.key.startsWith(p))
      if (!matchPrefix) { list.push(f); continue }
      if (wakeProvider === 'auto' || f.key.startsWith(`wake_word.${wakeProvider}.`)) list.push(f)
    }
    return list
  }, [fields, wakeEnabled, wakeProvider])

  const visibleMode = filterChanged(modeFields)
  const visibleWake = filterChanged(wakeFields)

  return (
    <div className="space-y-5" data-gateway-voice-section>
      <FastVoiceControlCard />
      {showVoiceChatCard ? (
        <section className="set-card" aria-label="Voice chat model override">
          <div className="set-card-head">
            <div className="min-w-0 flex-1">
              <h3 className="text-base font-medium text-tx">Voice Chat Model Override</h3>
              <p className="mt-0.5 text-xs leading-5 text-tx2">
                Optional fast <strong>text LLM</strong> that replaces your main Hermes model during spoken turns. Leave on <strong>Inherit main model</strong> if you want spoken prompts to run through Hermes identically to typed prompts.
              </p>
            </div>
          </div>
          {voiceChatFields.length > 0 ? <AuxTaskRow name="voice_chat" taskFields={voiceChatFields} allFields={fields} compact /> : null}
          {spokenFields.map(f => <SettingRow key={f.key} field={f} />)}
        </section>
      ) : null}

      {visibleMode.length > 0 ? (
        <section className="set-card">
          <div className="set-card-head" data-live-voice-card>
            <div className="min-w-0 flex-1">
              <h3 className="text-base font-medium text-tx">Native Desktop Call Engine</h3>
              <p className="mt-0.5 text-xs leading-5 text-tx2">
                Workstation voice chat always runs chained: your Speech-to-Text, then Hermes, then your Text-to-Speech. The engine below
                picks what native Hermes Desktop&apos;s call button starts; a live engine&apos;s settings show only while it is the one in use.
                {live ? ` ${desktopCallSummary(live)}` : ''}
              </p>
              {live ? (
                <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Live voice engine readiness">
                  {Object.entries(LIVE_ENGINE_NAMES).filter(([mode]) => live.engines[mode]).map(([mode, name]) => (
                    <span key={mode} className={`set-chip ${live.engines[mode].available ? 'bg-ps/15 text-ps' : 'bg-sf3 text-tx3'}`} title={live.engines[mode].reason}>
                      {name} · {live.engines[mode].available ? 'Ready' : 'Not set up'}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
          {visibleMode.map(f => <SettingRow key={f.key} field={f} />)}
        </section>
      ) : null}

      {visibleWake.length > 0 ? (
        <section className="set-card" aria-label="Wake word">
          <div className="set-card-head flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-medium text-tx">Wake Word</h3>
                <span className={`set-chip ${wake.listening ? 'bg-ps/15 text-ps' : wake.paused ? 'bg-sf3 text-tx2' : 'bg-sf3 text-tx3'}`}>
                  {wake.listening ? `Listening for "${wake.phrase}"` : wake.paused ? 'Paused while mic active' : wake.enabled ? 'Enabled' : 'Off'}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-tx2">
                {wake.hint
                  ? wake.hint
                  : wakeEnabled
                    ? `Say "${wake.phrase}" to chime and open hands-free voice chat (${wakeProvider === 'auto' ? 'openwakeword' : wakeProvider}).`
                    : `Turn on to listen hands-free for "${wake.phrase}" on your microphone.`}
              </p>
            </div>
            <button
              type="button"
              className="btn btn-quiet !h-8 px-3 text-xs"
              disabled={wake.pending}
              onClick={() => { void wake.setEnabled(!(wake.listening || wake.enabled)).then(() => reloadSettings(true)) }}
            >
              {wake.pending ? <Loader2 size={13} strokeWidth={1.7} className="animate-spin" /> : <Mic size={13} strokeWidth={1.6} />}
              <span>{wake.listening || wake.enabled ? 'Stop listening' : `Listen for "${wake.phrase}"`}</span>
            </button>
          </div>
          {visibleWake.map(f => <SettingRow key={f.key} field={f} />)}
        </section>
      ) : null}
    </div>
  )
}

/** Combined overview (kept for tests/callers importing UnifiedSpeechPage). */
export function UnifiedSpeechPage({ fields, changedOnly, env: envProp, onEnvUpdate }: {
  fields: SettingField[]
  changedOnly: boolean
  env?: Record<string, EnvInfoLite>
  onEnvUpdate?: (next: Record<string, EnvInfoLite>) => void
}) {
  const setPage = useSettings(s => s.setPage)
  const { env, engines, updateEnv } = useVoiceEnv(fields, envProp, onEnvUpdate)

  const readVal = (key: string, fallback = '') => {
    const v = fields.find(f => f.key === key)?.value
    return v === null || v === undefined || v === '' ? fallback : String(v)
  }

  const localModelField = fields.find(f => f.key === 'stt.local.model')
  const localModel = String(localModelField?.value || localModelField?.fallback || '')
  const sttProvider = readVal('stt.provider', engines?.stt?.auto || 'automatic').toLowerCase()
  const sttModel = readVal(sttProvider === 'elevenlabs' ? 'stt.elevenlabs.model_id' : `stt.${sttProvider === 'nous' ? 'openai' : sttProvider}.model`, sttProvider === 'local' ? localModel : 'auto')
  const voiceChatModel = readVal('auxiliary.voice_chat.model', 'Inherits main model')
  const voiceChatEffort = readVal('auxiliary.voice_chat.reasoning_effort', '')
  const speechTagsModel = readVal('auxiliary.tts_audio_tags.model', 'Inherits main model')
  const speechTagsEffort = readVal('auxiliary.tts_audio_tags.reasoning_effort', '')
  const ttsProvider = readVal('tts.provider', 'edge').toLowerCase()
  const section = ttsProvider === 'nous' ? 'openai' : ttsProvider
  const ttsModel = readVal(ttsProvider === 'elevenlabs' ? 'tts.elevenlabs.model_id' : `tts.${section}.model`, '')
  const ttsVoice = readVal(`tts.${section}.voice`, readVal(`tts.${section}.voice_id`, ''))
  const geminiDefault = String(fields.find(f => f.key === 'tts.gemini.model')?.fallback ?? '')
  const tagsActive = (ttsProvider === 'gemini' && fields.find(f => f.key === 'tts.gemini.audio_tags')?.value === true && geminiTakesTags(ttsModel, geminiDefault))
    || (ttsProvider === 'xai' && fields.find(f => f.key === 'tts.xai.auto_speech_tags')?.value === true)
  const sttSpec = STT_PROVIDERS.find(p => p.id === sttProvider)
  const sttAvail = sttSpec ? providerAvailability(sttSpec, env, engines, 'stt') : null
  const ttsSpec = TTS_PROVIDERS.find(p => p.id === ttsProvider)
  const ttsAvail = ttsSpec ? providerAvailability(ttsSpec, env, engines, 'tts') : null

  return (
    <div className="space-y-5" data-unified-speech-page>
      <section className="set-card" aria-label="Voice pipeline overview">
        <div className="set-card-head flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-medium text-tx">Active Voice Pipeline</h3>
            <p className="mt-0.5 text-xs text-tx2">Only one STT engine and one TTS engine run at a time, with two optional LLM routes between them.</p>
          </div>
          <button type="button" className="btn btn-quiet !h-7 px-2.5 text-xs" onClick={() => setPage('model', 'auxiliary')}>
            <span>Edit LLM routes</span><ArrowUpRight size={13} strokeWidth={1.5} />
          </button>
        </div>
        <div className="set-row grid grid-cols-1 gap-2.5 md:grid-cols-2">
          <div className="rounded-md bg-bg3/70 px-3 py-2 shadow-[inset_0_0_0_1px_var(--ln-soft)]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-tx">1. Speech-to-Text (Your mic → text)</span>
              <span className={`set-chip ${sttAvail?.kind === 'ready' ? 'bg-ps/15 text-ps' : needsAction(sttAvail?.kind) ? 'bg-ng/15 text-ng' : 'bg-sf3 text-tx2'}`}>{sttAvail?.label ?? 'Configured below'}</span>
            </div>
            <p className="num mt-1 truncate text-xs text-ac">{sttProvider} · {sttModel}</p>
            <p className="mt-0.5 text-xs text-tx3">Transcribes what you say into a prompt.</p>
          </div>
          <div className="rounded-md bg-bg3/70 px-3 py-2 shadow-[inset_0_0_0_1px_var(--ln-soft)]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-tx">2. Voice Chat LLM (Thinking)</span>
              <span className="set-chip bg-sf3 text-tx2">Model → Auxiliary</span>
            </div>
            <p className="num mt-1 truncate text-xs text-tx">{voiceChatModel}{voiceChatEffort ? ` · effort ${voiceChatEffort}` : ''}</p>
            <p className="mt-0.5 text-xs text-tx3">Fast model that answers spoken turns instead of waiting for your main model.</p>
          </div>
          <div className={`rounded-md bg-bg3/70 px-3 py-2 shadow-[inset_0_0_0_1px_var(--ln-soft)] ${tagsActive ? '' : 'opacity-70'}`}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-tx">3. Speech Tags LLM (Optional)</span>
              <span className={`set-chip ${tagsActive ? 'bg-ps/15 text-ps' : 'bg-sf3 text-tx3'}`}>{tagsActive ? 'Active' : 'Inactive'}</span>
            </div>
            <p className="num mt-1 truncate text-xs text-tx">{speechTagsModel}{speechTagsEffort ? ` · effort ${speechTagsEffort}` : ''}</p>
            <p className="mt-0.5 text-xs text-tx3">Runs only when audio tags are On for Gemini 3.8, Gemini 3.1 or xAI (set low/none effort for speed).</p>
          </div>
          <div className="rounded-md bg-bg3/70 px-3 py-2 shadow-[inset_0_0_0_1px_var(--ln-soft)]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-tx">4. Text-to-Speech (Reply → audio)</span>
              <span className={`set-chip ${ttsAvail?.kind === 'ready' ? 'bg-ps/15 text-ps' : needsAction(ttsAvail?.kind) ? 'bg-ng/15 text-ng' : 'bg-sf3 text-tx2'}`}>{ttsAvail?.label ?? 'Configured below'}</span>
            </div>
            <p className="num mt-1 truncate text-xs text-ac">{ttsProvider}{ttsModel ? ` · ${ttsModel}` : ''}{ttsVoice ? ` · ${ttsVoice}` : ''}</p>
            <p className="mt-0.5 text-xs text-tx3">Synthesizes Hermes's text reply into spoken audio.</p>
          </div>
        </div>
      </section>

      <VoiceProviderSection kind="stt" fields={fields} changedOnly={changedOnly} env={env} engines={engines} onEnvUpdate={updateEnv} />
      <VoiceProviderSection kind="tts" fields={fields} changedOnly={changedOnly} env={env} engines={engines} onEnvUpdate={updateEnv} />
    </div>
  )
}
