import { useCallback, useEffect, useRef, useState } from 'react'
import { clearSpeechError, createReader, isSpeaking, playingClip, speak, speaking, type SpeechState, stop as stopSpeech, streamOf, watchReplies } from './speech'
import { lastUserQuery, narrateFinalReply, narrateForSession, startDefaultNarrator, summarizeTurnActivity } from './narrator'
import { createLoop, IDLE, type Loop, openMic, parsePrefs, type Phase, type Prefs } from './voiceLoop'
import { openLiveWords } from './liveWords'
import { isStopPhrase, parseVoicePrefs, useVoicePrefs, type VoicePrefs } from './voicePrefs'
import { wireWakeWordLifecycle } from './useWakeWord'
import { useChat } from './useChat'
import { initialWindowFocus, subscribeWindowFocus } from '../ui/windowFocus'
import { dialogOpen } from '../ui/host'

export type VoiceButtonState = 'idle' | 'ready' | 'working' | 'error'

/** Visual border/status state for the Voice split button: active when voice listening, wake word, or dictation is on (or on error). */
export function voiceButtonState(input: {
  conversation: boolean
  muted: boolean
  loopPhase: Phase
  dictationState: 'idle' | 'recording' | 'reading'
  speechState: SpeechState
  error: string | null
  wakeListening?: boolean
}): VoiceButtonState {
  if (input.error) return 'error'
  const workingLoop = input.conversation && !input.muted && (input.loopPhase === 'hearing' || input.loopPhase === 'transcribing' || input.loopPhase === 'waiting' || input.loopPhase === 'speaking')
  if (input.dictationState !== 'idle' || workingLoop || (input.conversation && input.speechState !== 'idle')) return 'working'
  if (input.conversation || input.wakeListening) return 'ready'
  return 'idle'
}

const KEY = 'hermes-workstation:v1:voice'
const toast = (text: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail: text }))
const BAR_WEIGHTS = [0.45, 0.78, 1, 0.78, 0.45]

const pttAllowsCurrent = () => {
  const ptt = useVoicePrefs.getState().pttSpeech
  return Boolean(ptt && !ptt.skipCurrentTurn && ptt.sessionId === useChat.getState().sessionId)
}
const pttHooks = {
  onTurnStart: () => { useVoicePrefs.getState().promotePttSpeech() },
  // Armed with a real session id only after its send succeeded, so any change of conversation is a real switch.
  onSessionChange: () => { useVoicePrefs.getState().clearPttSpeech() },
  // Clear by object identity so a follow-up typed turn never inherits an old arming and a new Hold-Alt arming is never wiped by the previous clip finishing.
  onFinalStart: () => {
    const ptt = useVoicePrefs.getState().pttSpeech
    if (!ptt || ptt.skipCurrentTurn) return undefined
    return () => useVoicePrefs.getState().clearPttSpeech(ptt)
  }
}

/** Draws a microphone level (0 to 1) on the 5-bar meter, outside React (25 fps of levels must not re-render the field). */
export function meter(bars: Array<HTMLSpanElement | null>, l: number): void {
  const scaled = Math.min(1, l * 3)
  bars.forEach((el, i) => {
    if (!el) return
    const h = Math.max(0.22, Math.min(1, 0.22 + scaled * BAR_WEIGHTS[i] * 0.78))
    el.style.transform = `scaleY(${h})`
  })
}

/** Read replies aloud and the hands-free conversation of the Listening menu. `send` is the Composer's own submit, so a spoken
 *  message takes the path a typed one takes. `alert` shows what stopped the conversation, in the field's red line. */
/** `inert`: the message field of a conversation beside the right column. It has dictation only: nothing is read, nothing listens,
 *  no key is taken. The hook is still called there on every render, as the rules of hooks ask. */
export function useVoice(send: (words: string) => Promise<boolean>, alert: (text: string) => void, inert = false) {
  // Reading aloud is remembered. The conversation never is: the window does not open the microphone by itself at launch.
  const [inertPrefs] = useState<Prefs>(() => { try { return inert ? parsePrefs(null) : { ...parsePrefs(localStorage.getItem(KEY)), conversation: false } } catch { return parsePrefs(null) } })
  const storePrefs = useVoicePrefs(s => s.prefs)
  const muted = useVoicePrefs(s => s.muted)
  const pttArmed = useVoicePrefs(s => Boolean(s.pttSpeech))
  const prefs: VoicePrefs = inert ? { ...storePrefs, ...inertPrefs, conversation: false } : storePrefs
  const [loop, setLoop] = useState<Loop>(IDLE)
  const [error, setError] = useState<string | null>(null)
  const [partial, setPartial] = useState('') // the live words of the sentence being spoken, display only
  const bars = useRef<Array<HTMLSpanElement | null>>([null, null, null, null, null]) // 5-bar live meter, mutated at 25 fps with zero re-renders
  const live = useRef<ReturnType<typeof createLoop> | null>(null)
  const now = useRef({ send, alert, prefs })
  now.current = { send, alert, prefs }
  const clearError = useCallback(() => { setError(null); clearSpeechError() }, [])
  const set = useCallback((change: Partial<VoicePrefs>) => {
    if (inert) return
    clearError()
    useVoicePrefs.getState().set(change)
  }, [inert, clearError])

  // Sync external localStorage changes on mount (e.g. fresh test/session state) without updating the store during render.
  useEffect(() => {
    if (inert) return
    try {
      const raw = localStorage.getItem(KEY)
      if (raw !== null) {
        const parsed = parseVoicePrefs(raw)
        useVoicePrefs.setState(s => ({ prefs: { ...parsed, conversation: s.prefs.conversation } }))
      }
    } catch { /* ignore blocked storage */ }
    return () => {
      if (useVoicePrefs.getState().prefs.conversation) useVoicePrefs.getState().set({ conversation: false })
    }
  }, [inert])

  // Subscribe once to gateway wake-word events (`wake.detected` / `gateway.ready`) and mic handoff.
  useEffect(() => {
    if (inert) return
    return wireWakeWordLifecycle()
  }, [inert])

  // Computed booleans prevent toggling `pttArmed` from tearing down/restarting an already-running narrator or reader.
  const wantClassic = !inert && !prefs.narrateProgress && (prefs.readAloud || pttArmed)
  const wantNarrator = !inert && prefs.narrateProgress && (prefs.conversation || prefs.readAloud || pttArmed)

  // Classic verbatim auto-read replies (only when conversational narrator is turned Off).
  useEffect(() => {
    if (!wantClassic) return
    // The reply is read only while this window is the one in use (unless triggered via Push-to-Talk), and never over the conversation's own voice.
    // Not document.hasFocus(): a click into a canvas page (a webview) blurs the page but not the window.
    let here = initialWindowFocus()
    const offFocus = subscribeWindowFocus(f => { here = f })
    const off = watchReplies(useChat, () => ((now.current.prefs.readAloud && here) || pttAllowsCurrent()) && !live.current, prefs.streamSpeech, pttHooks)
    return () => { offFocus(); off(); if (speaking().who === 'auto') stopSpeech() }
  }, [wantClassic, prefs.streamSpeech])

  // Parallel conversational voice narrator: speaks articulate 80 s insight updates, immediate pause alerts, and substantive final briefings.
  // Intentionally continues speaking even if the user alt-tabs into another app while a long task processes.
  useEffect(() => {
    if (!wantNarrator) return
    const off = startDefaultNarrator(
      useChat,
      () => now.current.prefs.narrateProgress && (now.current.prefs.conversation || now.current.prefs.readAloud || pttAllowsCurrent()),
      () => !live.current,
      pttHooks
    )
    return () => { off() }
  }, [wantNarrator])

  useEffect(() => {
    if (inert || !prefs.conversation) return
    let mine = true
    let lastTools: string[] = []
    let lastSessionId = useChat.getState().sessionId
    const offTools = useChat.subscribe(s => {
      if (s.sessionId !== lastSessionId) { lastSessionId = s.sessionId; lastTools = [] }
      if (s.turn.busy) {
        const activity = summarizeTurnActivity(s.turn)
        if (activity.length) lastTools = activity
      }
    })
    const level = (l: number) => meter(bars.current, l)
    const chat = () => { const s = useChat.getState(); return { sessionId: s.sessionId, busy: s.turn.busy, asking: Boolean(s.turn.prompt || s.turn.notice), rows: s.rows, ...streamOf(s.turn) } }
    const run = createLoop({
      open: () => {
        void window.voice.warm().catch(() => {})
        return openMic(level, why => run.lost(why), {
          deviceId: now.current.prefs.inputDeviceId || undefined,
          endMs: () => now.current.prefs.silenceMs,
          live: (rate, preRoll) => openLiveWords('conversation', rate, text => { if (mine) setPartial(text) }, preRoll)
        })
      },
      transcribe: async blob => (await window.voice.transcribe(await blob.arrayBuffer(), blob.type)).text,
      send: words => now.current.send(words),
      speak: text => speak(text, 'conversation'),
      hush: stopSpeech,
      bargeIn: () => now.current.prefs.bargeIn,
      clip: playingClip,
      reader: hooks => (now.current.prefs.streamSpeech && !now.current.prefs.narrateProgress) ? createReader({ who: 'conversation', ...hooks }) : null,
      narrateFinal: reply => {
        if (!now.current.prefs.narrateProgress || !window.voice?.narrate) return Promise.resolve('')
        const s = useChat.getState()
        const tools = summarizeTurnActivity(s.turn)
        const used = tools.length ? tools : lastTools
        lastTools = []
        return narrateFinalReply(reply, lastUserQuery(s.rows), used, req => narrateForSession(s, req))
      },
      interrupt: () => useChat.getState().stop(),
      shouldStop: words => now.current.prefs.stopPhrases && isStopPhrase(words),
      snap: chat,
      watch: fn => useChat.subscribe(fn),
      tell: toast,
      onChange: next => {
        if (!mine) return
        setLoop(next)
        if (next.phase !== 'hearing' && next.phase !== 'transcribing') setPartial('') // the sentence was sent, dropped or ended
        if (next.phase !== 'idle') return
        useVoicePrefs.getState().set({ conversation: false })
        if (next.stopped) { setError(next.stopped); now.current.alert(next.stopped) }
      }
    })
    live.current = run
    void run.start().then(() => { if (mine && useVoicePrefs.getState().muted) run.setMuted(true) })
    return () => { mine = false; offTools(); live.current = null; run.stop(); setPartial('') }
  }, [inert, prefs.conversation, prefs.inputDeviceId])

  useEffect(() => {
    if (inert) return
    live.current?.setMuted(muted)
  }, [inert, muted])

  useEffect(() => {
    if (inert) return
    // Esc silences a reading; with nothing speaking it ends the conversation. Space silences the conversation's voice (not while typing).
    // Alt+Shift+V starts or ends hands-free voice chat without conflicting with Ctrl+Shift+V plain-text paste.
    const on = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return
      const inEditable = Boolean((event.target as HTMLElement | null)?.closest?.('input, textarea, [contenteditable="true"]'))
      if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'v') {
        if (inEditable || dialogOpen('.scrim')) return
        const st = useVoicePrefs.getState()
        if (!st.prefs.conversation && (st.dictating || st.hasMic === false)) return
        event.preventDefault()
        set({ conversation: !now.current.prefs.conversation })
        return
      }
      if (event.key === 'Escape') { if (isSpeaking()) stopSpeech(); else if (live.current) set({ conversation: false }) }
      else if (event.key === ' ' && live.current && isSpeaking() && !inEditable) { event.preventDefault(); stopSpeech() }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [inert, set])

  const toggleMute = () => { if (!inert && prefs.conversation) useVoicePrefs.getState().setMuted(!useVoicePrefs.getState().muted) }
  const sendNow = () => { if (!inert) live.current?.sendNow() }

  return { prefs, loop: prefs.conversation ? loop : IDLE, muted: prefs.conversation ? muted : false, partial: prefs.conversation ? partial : '', error, clearError, bars, set, toggleMute, sendNow }
}
