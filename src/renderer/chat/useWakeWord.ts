import { create } from 'zustand'
import { useSessions } from '../sessions/useSessions'
import { useChat } from './useChat'
import { useVoiceControl } from './voiceControlEngine'
import { useVoicePrefs } from './voicePrefs'

/**
 * Hands-free `"Hey Hermes"` wake-word controller for Hermes Workstation.
 * Connects to the Hermes gateway's `wake.*` RPCs (`wake.status`, `wake.start`, `wake.stop`, `wake.pause`, `wake.resume`)
 * and listens for `wake.detected` events. Automatically pauses the gateway's PortAudio listener whenever Chromium holds
 * the microphone (active voice conversation or dictation) and resumes cleanly when the mic is released.
 */

export interface WakeStatusPayload {
  enabled?: boolean
  listening?: boolean
  paused?: boolean
  available?: boolean
  owned_by_caller?: boolean
  surface?: string
  phrase?: string
  provider?: string
  hint?: string
  audio_silent?: boolean
}

export interface WakeState {
  enabled: boolean
  listening: boolean
  paused: boolean
  available: boolean
  ownedByUs: boolean
  phrase: string
  provider: string
  hint: string
  pending: boolean
  audioSilent: boolean
  sync(): Promise<void>
  setEnabled(on: boolean): Promise<boolean>
  pauseForMic(): Promise<void>
  resumeAfterMic(): Promise<void>
}

const toast = (text: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail: text }))

/** Soft two-tone ascending chime played on wake-word detection (zero external assets, respects volume pref). */
export function playWakeChime(): void {
  let ctx: AudioContext | null = null
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    ctx = new AudioCtx()
    const vol = Math.max(0.05, Math.min(0.35, useVoicePrefs.getState().prefs.volume * 0.22))
    const tone = (freq: number, startOffset: number, dur: number) => {
      const osc = ctx!.createOscillator()
      const gain = ctx!.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      const t0 = ctx!.currentTime + startOffset
      gain.gain.setValueAtTime(0.0001, t0)
      gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.015)
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
      osc.connect(gain)
      gain.connect(ctx!.destination)
      osc.start(t0)
      osc.stop(t0 + dur + 0.02)
    }
    tone(1046.5, 0, 0.09) // C6
    tone(1318.5, 0.08, 0.14) // E6
    const closing = ctx
    setTimeout(() => { void closing.close().catch(() => {}) }, 350)
  } catch {
    void ctx?.close().catch(() => {})
  }
}

const isChromiumMicBusy = (): boolean => {
  const vp = useVoicePrefs.getState()
  const vc = useVoiceControl.getState()
  return Boolean(
    vp.prefs.conversation
    || vp.dictating
    || vc.phase === 'arming'
    || vc.phase === 'listening'
    || (vc.prefs.mode !== 'off' && vc.prefs.keepMicHot)
  )
}

const gwRequest = (method: string, params?: Record<string, unknown>) =>
  typeof window.gw?.request === 'function' ? window.gw.request(method, params) as Promise<WakeStatusPayload> : Promise.reject(new Error('gateway unavailable'))

function applyPayload(set: (p: Partial<WakeState>) => void, res: WakeStatusPayload | undefined): void {
  if (!res || typeof res !== 'object') return
  set({
    enabled: Boolean(res.enabled),
    listening: Boolean(res.listening),
    paused: Boolean(res.paused),
    available: res.available !== false,
    ownedByUs: Boolean(res.owned_by_caller),
    phrase: typeof res.phrase === 'string' && res.phrase.trim() ? res.phrase.trim() : 'hey hermes',
    provider: typeof res.provider === 'string' ? res.provider : '',
    hint: typeof res.hint === 'string' ? res.hint : '',
    audioSilent: Boolean(res.audio_silent)
  })
}

export const useWakeWord = create<WakeState>((set, get) => ({
  enabled: false,
  listening: false,
  paused: false,
  available: true,
  ownedByUs: false,
  phrase: 'hey hermes',
  provider: '',
  hint: '',
  pending: false,
  audioSilent: false,

  async sync() {
    try {
      const res = await gwRequest('wake.status', { surface: 'gui' })
      applyPayload(set, res)
      const micBusy = isChromiumMicBusy()
      if (res?.enabled && !res.listening && !micBusy && res.available !== false) {
        const started = await gwRequest('wake.start', {
          surface: 'gui',
          persist: false,
          session_id: useChat.getState().sessionId ?? undefined
        })
        applyPayload(set, started)
      }
    } catch { /* gateway not ready yet; will re-sync on gateway.ready */ }
  },

  async setEnabled(on: boolean) {
    if (get().pending) return false
    set({ pending: true, hint: '' })
    try {
      const res = on
        ? await gwRequest('wake.start', { surface: 'gui', persist: true, session_id: useChat.getState().sessionId ?? undefined })
        : await gwRequest('wake.stop', { persist: true })
      applyPayload(set, res)
      if (on && !res?.listening && res?.hint) toast(res.hint)
      else toast(on ? `Wake word listening for "${get().phrase}"` : 'Wake word turned off')
      return Boolean(on ? res?.listening || res?.enabled : !res?.enabled)
    } catch (error) {
      const msg = String((error as Error)?.message ?? error)
      set({ hint: msg })
      toast(`Wake word error: ${msg}`)
      return false
    } finally {
      set({ pending: false })
    }
  },

  async pauseForMic() {
    if (!get().listening) return
    try {
      const res = await gwRequest('wake.pause')
      applyPayload(set, res)
      set({ paused: true, listening: false })
    } catch { /* best-effort release before opening Chromium mic */ }
  },

  async resumeAfterMic() {
    const st = get()
    if (!st.enabled) return
    try {
      const res = st.paused
        ? await gwRequest('wake.resume')
        : await gwRequest('wake.start', { surface: 'gui', persist: false, session_id: useChat.getState().sessionId ?? undefined })
      applyPayload(set, res)
      set({ paused: false })
    } catch { /* gateway will re-sync on next status check */ }
  }
}))

let wired = false

/** Subscribe once to gateway `wake.detected` / `gateway.ready` events and coordinate mic handoff with `useVoicePrefs`. */
export function wireWakeWordLifecycle(): () => void {
  if (wired) return () => {}
  wired = true

  const offEvent = typeof window.gw?.onEvent === 'function'
    ? window.gw.onEvent(ev => {
        if (ev.type === 'gateway.ready') {
          void useWakeWord.getState().sync()
          return
        }
        if (ev.type !== 'wake.detected') return
        const data = (ev.payload && typeof ev.payload === 'object' ? ev.payload : {}) as {
          phrase?: string
          start_new_session?: boolean
          session_id?: string | null
        }
        if (useVoicePrefs.getState().prefs.conversation || useVoicePrefs.getState().dictating || useVoiceControl.getState().phase !== 'idle') return
        playWakeChime()
        toast(`Heard "${data.phrase || useWakeWord.getState().phrase}" — listening…`)
        const chat = useChat.getState()
        if (data.start_new_session && chat.rows.length > 0 && !chat.turn.busy) {
          useSessions.getState().select(null)
        }
        void useWakeWord.getState().pauseForMic().finally(() => {
          useVoicePrefs.getState().set({ conversation: true })
        })
      })
    : () => {}

  // Automatically pause PortAudio wake listener when Chromium grabs the mic (including Left Alt PTT arming / keepMicHot), and resume cleanly when released.
  let wasMicBusy = isChromiumMicBusy()
  const syncMicBusy = () => {
    const micBusy = isChromiumMicBusy()
    if (micBusy === wasMicBusy) return
    wasMicBusy = micBusy
    if (micBusy) void useWakeWord.getState().pauseForMic()
    else void useWakeWord.getState().resumeAfterMic()
  }
  const offVoice = useVoicePrefs.subscribe(syncMicBusy)
  const offControl = useVoiceControl.subscribe(syncMicBusy)

  const onUnload = () => {
    if (useWakeWord.getState().ownedByUs) {
      void gwRequest('wake.stop', { persist: false }).catch(() => {})
    }
  }
  window.addEventListener('beforeunload', onUnload)
  void useWakeWord.getState().sync()

  return () => {
    wired = false
    offEvent()
    offVoice()
    offControl()
    window.removeEventListener('beforeunload', onUnload)
  }
}
