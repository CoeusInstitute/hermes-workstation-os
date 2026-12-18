import { useSyncExternalStore } from 'react'
import { withoutDeliveries } from '../../shared/canvasFiles'
import type { VoiceStreamEvent } from '../../shared/types'
import { useVoicePrefs } from './voicePrefs'
import { registerSpeechAnalyser, speechFftSize } from './voiceSpectrum'

/** The one voice of the window: reading a reply aloud, by hand (the message's speaker button), by itself (Read replies aloud) or
 *  in the conversation. Only one clip plays at a time: a new `speak` stops the old one. Prefers raw 24 kHz int16 PCM streaming
 *  through main's `/api/audio/speak-stream` socket (sub-second time to first audio, tickets stay in main) and falls back cleanly
 *  to unary `POST /api/audio/speak` clips when streaming is unavailable. */

export type SpeechState = 'idle' | 'loading' | 'playing'
export interface Speech { state: SpeechState; who: string | null }

let seq = 0
let audio: HTMLAudioElement | null = null
let activeAnalyser: AnalyserNode | null = null
let clearActiveTap: (() => void) | null = null
let mediaAudioCtx: AudioContext | null = null
let cancel: (() => void) | null = null
let now: Speech = { state: 'idle', who: null }
let lastError: string | null = null
let clips = 0
const listeners = new Set<() => void>()
const set = (state: SpeechState, who: string | null) => { now = { state, who }; listeners.forEach(fn => fn()) }
const closeMediaAnalyser = () => {
  if (mediaAudioCtx) {
    const closing = mediaAudioCtx
    mediaAudioCtx = null
    activeAnalyser = null
    clearActiveTap?.()
    clearActiveTap = null
    void closing.close().catch(() => {})
  }
}
/** Copies live FFT amplitude bins (0–255) into `out` while speaker audio is actively playing. Returns false when no live analyser is attached. */
export function sampleSpeechSpectrum(out: Uint8Array<ArrayBuffer>): boolean {
  if (!activeAnalyser || now.state !== 'playing') return false
  try { activeAnalyser.getByteFrequencyData(out); return true } catch { return false }
}
const setError = (msg: string | null) => { if (lastError === msg) return; lastError = msg; listeners.forEach(fn => fn()) }
export const clearSpeechError = (): void => setError(null)
export const speechError = (): string | null => lastError
export function useSpeechError(): string | null {
  return useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn) } }, speechError)
}

/** What is said of a reply, as Desktop says it: no code blocks, links as their words, no addresses, paths, emoji or markdown marks. */
export function speakable(text: string): string {
  return withoutDeliveries(text)
    .replace(/```[\s\S]*?(```|$)/g, '\n\n') // a break, so the sentence before it still ends
    .replace(/^\s*\|.*$/gm, '') // a table read cell by cell is noise
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\bhttps?:\/\/\S+/gi, '')
    .replace(/\bMEDIA:\S+/g, '') // a delivery withoutDeliveries does not know (a path that is not a Windows one)
    .replace(/(^|\s)(?:[A-Za-z]:[\\/]|~?\/)\S+/g, ' ') // a path spelled out letter by letter is worse than silence
    .replace(/[\p{Extended_Pictographic}\u200d\ufe0f]+/gu, ' ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-+*]\s+/gm, '')
    .replace(/[*_~>#]/g, '')
    .replace(/([.!?])[ \t]*\n{2,}[ \t]*/g, '$1 ')
    .replace(/[ \t]*\n{2,}[ \t]*/g, '. ')
    .replace(/\s+/g, ' ')
    .replace(/^(\. ?)+/, '') // a reply that began with a code block
    .trim()
}

/** Parts of at most `max` characters, cut after a sentence where there is one, so Hermes answers each in a moment. */
export function chunks(text: string, max = 700): string[] {
  const out: string[] = []
  let rest = text.trim()
  while (rest.length > max) {
    const head = rest.slice(0, max)
    const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '))
    const space = head.lastIndexOf(' ')
    const at = end > max / 3 ? end + 1 : space > 0 ? space : max
    out.push(rest.slice(0, at).trim())
    rest = rest.slice(at).trim()
  }
  if (rest) out.push(rest)
  return out
}

/** Silences whatever is playing or being made, and settles the `speak` that was waiting for it. */
export function stop(): void {
  seq++
  audio?.pause()
  audio = null
  closeMediaAnalyser()
  cancel?.()
  cancel = null
  if (now.state !== 'idle') set('idle', null)
}

const play = (url: string, who: string | null) => new Promise<void>((resolve, reject) => {
  closeMediaAnalyser()
  const clip = new Audio(url)
  const { volume, playbackRate, outputDeviceId } = useVoicePrefs.getState().prefs
  clip.volume = volume
  clip.playbackRate = playbackRate
  audio = clip
  clips++
  let ownCtx: AudioContext | null = null
  let ctxSinkReady: Promise<void> | null = null
  const closeOwn = () => {
    if (!ownCtx) return
    const mineCtx = ownCtx
    ownCtx = null
    if (mediaAudioCtx === mineCtx) { closeMediaAnalyser(); return }
    void mineCtx.close().catch(() => {})
  }
  // Attach a best-effort AnalyserNode so unary clips (testVoice, non-1x speed, fallback) drive the live visualizer too.
  if (typeof AudioContext !== 'undefined') {
    try {
      const mCtx = new AudioContext()
      ownCtx = mCtx
      if (typeof mCtx.createMediaElementSource === 'function' && typeof mCtx.createAnalyser === 'function') {
        const setCtxSink = (mCtx as AudioContext & { setSinkId?: (id: string) => Promise<void> }).setSinkId
        if (!outputDeviceId || typeof setCtxSink === 'function') {
          const src = mCtx.createMediaElementSource(clip)
          const an = mCtx.createAnalyser()
          an.fftSize = speechFftSize(mCtx.sampleRate)
          an.smoothingTimeConstant = 0
          src.connect(an)
          an.connect(mCtx.destination)
          mediaAudioCtx = mCtx
          activeAnalyser = an
          clearActiveTap = registerSpeechAnalyser(an)
          if (outputDeviceId && typeof setCtxSink === 'function') {
            ctxSinkReady = Promise.resolve(setCtxSink.call(mCtx, outputDeviceId)).catch(() => {})
          }
          if (mCtx.state === 'suspended') void mCtx.resume().catch(() => {})
        } else {
          closeOwn()
        }
      } else {
        closeOwn()
      }
    } catch { closeOwn() }
  }
  clip.onended = () => { closeOwn(); resolve() }
  clip.onerror = () => { closeOwn(); reject(new Error('The audio could not be played')) }
  set('playing', who)
  const startPlay = () => {
    if (audio !== clip) { closeOwn(); resolve(); return }
    clip.play().catch(err => { closeOwn(); reject(err) })
  }
  const setSink = (clip as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }).setSinkId
  if (ctxSinkReady) {
    void ctxSinkReady.then(startPlay)
  } else if (outputDeviceId && typeof setSink === 'function') {
    void setSink.call(clip, outputDeviceId).catch(() => {}).then(startPlay)
  } else {
    startPlay()
  }
})

/** Plays a pre-rendered TTS data URL through the single speech player so `isSpeaking()` / `stop()` stay authoritative. Returns true if it played to completion (not interrupted). */
export async function playDataUrl(url: string, who: string | null = 'prompt'): Promise<boolean> {
  stop()
  const mine = seq
  let interrupted = false
  const stopped = new Promise<void>(resolve => { cancel = () => { interrupted = true; resolve() } })
  try {
    const played = play(url, who)
    played.catch(() => {})
    await Promise.race([played, stopped])
    return !interrupted && seq === mine
  } catch {
    return false
  } finally {
    if (seq === mine) { audio = null; cancel = null; set('idle', null) }
  }
}

/** Auditions the active Hermes TTS provider through the current Workstation speaker, volume and speed settings. */
export async function testVoice(sample = "Hello, I'm Hermes. Your voice connection is ready."): Promise<{ provider?: string }> {
  stop()
  const mine = seq
  const stopped = new Promise<void>(resolve => { cancel = resolve })
  set('loading', 'test')
  try {
    const answer = await window.voice.speak(sample)
    if (seq !== mine) return { provider: answer?.provider }
    if (!answer?.data_url) throw new Error('Hermes returned no audio')
    const played = play(answer.data_url, 'test')
    played.catch(() => {})
    await Promise.race([played, stopped])
    return { provider: answer.provider }
  } finally {
    if (seq === mine) { audio = null; cancel = null; set('idle', null) }
  }
}

/** What one reading came to: said to its end, or silenced (by `stop`, or by another reading starting). */
export type Ending = 'drained' | 'stopped'
export interface Voice { push(text: string): void; end(): void; stop(): void; done: Promise<Ending> }

/** The one reading at a time, fed text by text: each part becomes audio in order, the next requested while one plays (never more than
 *  `AHEAD` requests made and not yet said, the one sounding included). `end()` says no more text comes; `done` settles when everything was said (`drained`) or silenced
 *  (`stopped`, the queue dropped), and rejects when Hermes cannot make a part: the parts before it were said, none after it is. */
const AHEAD = 2
const canStreamPcm = (): boolean =>
  typeof window !== 'undefined'
  && typeof window.voice?.streamStart === 'function'
  && typeof window.voice?.streamSend === 'function'
  && typeof window.voice?.streamStop === 'function'
  && typeof window.voice?.onStreamEvent === 'function'
  && typeof AudioContext !== 'undefined'
  // Web Audio `playbackRate` resamples and pitch-shifts the voice; use pitch-preserving <audio> when speed !== 1x.
  && useVoicePrefs.getState().prefs.playbackRate === 1

export function voice(who: string | null = null): Voice {
  stop()
  const mine = seq
  const stopped = new Promise<void>(resolve => { cancel = resolve })
  const queue: string[] = []
  const made: Array<Promise<string>> = []
  let held = false // one is sounding
  let ended = false
  let over = false
  let wake = () => {}
  const alive = () => seq === mine && !over
  const request = (text: string) => {
    const url = window.voice.speak(text).then(answer => { if (!answer?.data_url) throw new Error('Hermes made no audio'); return answer.data_url })
    url.catch(() => {}) // a part nobody waits for any more (stopped) must not be reported
    return url
  }
  const fill = () => { while (alive() && queue.length && made.length + (held ? 1 : 0) < AHEAD) made.push(request(queue.shift()!)) }
  setError(null)
  set('loading', who)

  const runUnary = async (): Promise<Ending> => {
    for (;;) {
      fill()
      const next = made.shift()
      if (!next) {
        if (ended) return 'drained'
        set('loading', who) // nothing to say yet: the reply is still being written
        await Promise.race([new Promise<void>(resolve => { wake = resolve }), stopped])
        if (seq !== mine) return 'stopped'
        continue
      }
      held = true
      const url = await Promise.race([next, stopped.then(() => '')])
      if (seq !== mine) return 'stopped'
      fill() // the next part is made while this one plays
      const played = play(url, who)
      played.catch(() => {}) // a clip left behind by a stop must not be reported either
      await Promise.race([played, stopped])
      held = false
      if (seq !== mine) return 'stopped'
    }
  }

  if (!canStreamPcm()) {
    const run = async (): Promise<Ending> => {
      try { return await runUnary() } finally {
        over = true
        queue.length = 0
        if (seq === mine) { audio = null; cancel = null; set('idle', null) }
      }
    }
    return {
      push(text) { if (!alive() || ended || !text.trim()) return; queue.push(text); fill(); wake() },
      end() { ended = true; wake() },
      stop() { if (seq === mine) stop() },
      done: run()
    }
  }

  // Streaming PCM path: one WebSocket + one AudioContext per reading, falling back to unary `runUnary` if the stream fails before audio starts.
  let mode: 'stream' | 'fallback' = 'stream'
  const allPushed: string[] = []
  const unsent: string[] = []
  let streamId: string | null = null
  let opening = false
  let doneSent = false
  let ctx: AudioContext | null = null
  let gain: GainNode | null = null
  let analyser: AnalyserNode | null = null
  let clearStreamTap: (() => void) | null = null
  let streamRate = 24_000
  let nextStartAt = 0
  let carry: Uint8Array | null = null
  let startedAudio = false
  let drainTimer: ReturnType<typeof setTimeout> | null = null
  let offEvent: (() => void) | null = null
  let sinkPending = false
  let endAfterSink = false
  const preSinkChunks: Uint8Array[] = []
  let streamError: Error | null = null
  let resolveStream: (result: 'drained' | 'stopped' | 'fallback' | 'error') => void = () => {}
  const streamDone = new Promise<'drained' | 'stopped' | 'fallback' | 'error'>(resolve => { resolveStream = resolve })
  const bufferedEvents: VoiceStreamEvent[] = []
  let streamSettled = false

  const closeStreamAudio = (stopRemote: boolean) => {
    if (drainTimer) { clearTimeout(drainTimer); drainTimer = null }
    offEvent?.(); offEvent = null
    preSinkChunks.length = 0
    if (stopRemote && streamId) {
      const id = streamId
      streamId = null
      void window.voice.streamStop(id).catch(() => {})
    }
    clearStreamTap?.()
    clearStreamTap = null
    if (analyser && activeAnalyser === analyser) activeAnalyser = null
    analyser = null
    if (ctx) { void ctx.close().catch(() => {}); ctx = null; gain = null }
    carry = null
  }

  const settleStream = (result: 'drained' | 'stopped' | 'fallback' | 'error', stopRemote = false) => {
    if (streamSettled) return
    streamSettled = true
    closeStreamAudio(stopRemote)
    resolveStream(result)
  }

  const scheduleDrain = () => {
    if (!startedAudio || !ctx) { settleStream('drained'); return }
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
    const remainingMs = Math.max(0, (nextStartAt - ctx.currentTime) * 1000) + 80
    if (drainTimer) clearTimeout(drainTimer)
    drainTimer = setTimeout(() => settleStream('drained'), remainingMs)
  }

  const ensureAudioContext = (rate: number) => {
    if (ctx) return
    streamRate = rate > 0 ? rate : 24_000
    ctx = new AudioContext()
    const { volume, outputDeviceId } = useVoicePrefs.getState().prefs
    gain = ctx.createGain()
    gain.gain.value = volume
    if (typeof ctx.createAnalyser === 'function') {
      analyser = ctx.createAnalyser()
      analyser.fftSize = speechFftSize(ctx.sampleRate)
      analyser.smoothingTimeConstant = 0
      gain.connect(analyser)
      analyser.connect(ctx.destination)
      activeAnalyser = analyser
      clearStreamTap = registerSpeechAnalyser(analyser)
    } else {
      gain.connect(ctx.destination)
    }
    const setSink = (ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> }).setSinkId
    if (outputDeviceId && typeof setSink === 'function') {
      sinkPending = true
      void Promise.resolve(setSink.call(ctx, outputDeviceId)).catch(() => {}).finally(() => {
        sinkPending = false
        if (!alive() || streamSettled) { preSinkChunks.length = 0; return }
        for (const chunk of preSinkChunks.splice(0)) schedulePcm(chunk)
        if (endAfterSink) { endAfterSink = false; scheduleDrain() }
      })
    }
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
    nextStartAt = 0
  }

  const schedulePcm = (raw: Uint8Array) => {
    if (!alive() || streamSettled) return
    if (!ctx) ensureAudioContext(streamRate)
    if (!ctx || !gain) return
    if (sinkPending) { preSinkChunks.push(raw); return }
    let bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
    if (carry) {
      const joined = new Uint8Array(carry.length + bytes.length)
      joined.set(carry)
      joined.set(bytes, carry.length)
      bytes = joined
      carry = null
    }
    const usable = bytes.length - (bytes.length % 2)
    if (bytes.length !== usable) carry = bytes.slice(usable)
    if (!usable) return
    const aligned = bytes.byteOffset % 2 === 0 ? bytes : bytes.slice()
    const pcm = new Int16Array(aligned.buffer, aligned.byteOffset, usable / 2)
    const buffer = ctx.createBuffer(1, pcm.length, streamRate)
    const channel = buffer.getChannelData(0)
    for (let i = 0; i < pcm.length; i++) channel[i] = pcm[i] / 32_768
    const { volume } = useVoicePrefs.getState().prefs
    gain.gain.value = volume
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(gain)
    const startAt = Math.max(ctx.currentTime + 0.04, nextStartAt)
    source.start(startAt)
    nextStartAt = startAt + buffer.duration
    if (!startedAudio) {
      startedAudio = true
      clips++
      set('playing', who)
    }
  }

  const handleEvent = (ev: VoiceStreamEvent) => {
    if (streamSettled || !alive()) return
    if (streamId === null) { bufferedEvents.push(ev); return }
    if (ev.streamId !== streamId) return
    if (ev.type === 'start') {
      if (ev.channels !== 1) { settleStream(startedAudio ? 'drained' : 'fallback', true); return }
      ensureAudioContext(ev.sampleRate)
    } else if (ev.type === 'pcm') {
      schedulePcm(ev.chunk)
    } else if (ev.type === 'end') {
      if (sinkPending) { endAfterSink = true; return }
      scheduleDrain()
    } else if (ev.type === 'fallback') {
      settleStream(startedAudio ? 'drained' : 'fallback')
    } else if (ev.type === 'error') {
      if (!startedAudio) { settleStream('fallback'); return }
      streamError = new Error(ev.reason || 'Speech stream interrupted')
      settleStream('error')
    }
  }

  const flushStream = () => {
    if (!streamId || streamSettled || !alive()) return
    while (unsent.length) {
      const part = unsent.shift()!
      // Trailing space keeps consecutive pushed sentences from fusing in the server's SentenceChunker.
      void window.voice.streamSend(streamId, { text: `${part} ` }).catch(() => {})
    }
    if (ended && !doneSent) {
      doneSent = true
      void window.voice.streamSend(streamId, { done: true }).catch(() => {})
    }
  }

  const openStream = () => {
    if (opening || mode !== 'stream' || streamSettled || !alive()) return
    opening = true
    offEvent = window.voice.onStreamEvent(handleEvent)
    void window.voice.streamStart().then(
      res => {
        if (!alive() || streamSettled) {
          if (res?.streamId) void window.voice.streamStop(res.streamId).catch(() => {})
          return
        }
        streamId = res.streamId
        for (const ev of bufferedEvents.splice(0)) handleEvent(ev)
        if (!streamSettled) flushStream()
      },
      () => { settleStream(startedAudio ? 'drained' : 'fallback') }
    )
  }

  void stopped.then(() => settleStream('stopped', true))

  const run = async (): Promise<Ending> => {
    try {
      const outcome = await streamDone
      if (outcome === 'stopped' || seq !== mine) return 'stopped'
      if (outcome === 'drained') return 'drained'
      if (outcome === 'error') throw (streamError ?? new Error('Speech stream interrupted'))
      // Stream failed before any audio played: seamlessly hand every pushed part to unary `window.voice.speak`.
      mode = 'fallback'
      queue.push(...allPushed)
      return await runUnary()
    } finally {
      over = true
      queue.length = 0
      closeStreamAudio(seq !== mine)
      if (seq === mine) { audio = null; cancel = null; set('idle', null) }
    }
  }

  return {
    push(text) {
      if (!alive() || ended || !text.trim()) return
      if (mode === 'fallback') { queue.push(text); fill(); wake(); return }
      allPushed.push(text)
      unsent.push(text)
      if (streamId) flushStream()
      else openStream()
    },
    end() {
      if (ended) return
      ended = true
      if (mode === 'fallback') { wake(); return }
      if (!opening && allPushed.length === 0) { settleStream('drained'); return }
      if (streamId) flushStream()
    },
    stop() { if (seq === mine) stop() },
    done: run()
  }
}

/** Says `text` and settles when it has been said, or was stopped. Rejects when Hermes cannot make the audio. `who` names the
 *  reader (the message, `auto`) so its own button can show that it is the one speaking. */
export async function speak(text: string, who: string | null = null): Promise<void> {
  stop()
  const parts = chunks(speakable(text))
  if (!parts.length) return
  const v = voice(who)
  parts.forEach(part => v.push(part))
  v.end()
  await v.done
}

export const isSpeaking = (): boolean => now.state !== 'idle'
/** The clip sounding now: a number that is new for each clip (each part of a long reply is one), 0 while nothing sounds. */
export const playingClip = (): number => now.state === 'playing' ? clips : 0
export const speaking = (): Speech => now
export function useSpeech(): Speech {
  return useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn) } }, speaking)
}

const failure = (error: unknown) => String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') || 'speech is not available'
let complained = false
const complain = (error: unknown) => {
  const msg = failure(error)
  setError(msg)
  if (complained) return
  complained = true
  window.dispatchEvent(new CustomEvent('hw:toast', { detail: `Read aloud failed: ${msg}` }))
}
/** `speak` for a reading nobody asked for by hand: a failure is said once, and again only after a reading that worked. */
export async function readAloud(text: string, who: string): Promise<void> {
  try { await speak(text, who); complained = false; clearSpeechError() } catch (error) { complain(error) }
}

// ---- Reading while the reply is still being written ----

const MIN_SENTENCE = 24 // as Desktop's cutter: "1." or "e.g." never becomes a clip of its own, it joins the sentence after it
const MAX_RUN = 280 // characters (of the written text) without a full stop before it is cut at a clause
const ABBREVIATIONS = new Set(['e.g', 'i.e', 'vs', 'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'no', 'fig', 'approx', 'cf', 'inc', 'ltd'])
const clean = (raw: string) => speakable(raw).replace(/`/g, '')
const ends = (whole: boolean) => whole ? /[.!?…]+["'”’)\]]*(?=\s|$)|[。！？]+/gu : /[.!?…]+["'”’)\]]*(?=\s)|[。！？]+/gu // the end of a line that is not finished is not yet an end

/** Where a link or a code span still open at the end of a line begins (the text from there on cannot be said yet), or Infinity. */
function openAt(line: string): number {
  const ticks = [...line].filter(c => c === '`').length
  const tick = ticks % 2 ? line.lastIndexOf('`') : Infinity
  const bracket = line.lastIndexOf('[')
  const open = bracket >= 0 && /^\[(?:[^\]]*|[^\]]*\]|[^\]]*\]\([^)]*)$/.test(line.slice(bracket))
  return Math.min(tick, open ? bracket : Infinity)
}

/** The sentences of a reply written so far that are complete and safe to say, from offset `from` of `text`; `next` is where the cut
 *  stopped (give it back as `from` with the longer text). Prefix-stable: more text never changes a sentence once returned, and
 *  cutting one character at a time or all at once gives the same sentences. A sentence ends at . ! ? … (or 。！？) followed by a space
 *  or a line break, at a blank line, after a heading or list item, and around code fences and table rows, which are not said. It never
 *  ends inside an open code fence, table row, link or code span, nor after "e.g." or a number ("1.", "3.14"); one shorter than 24
 *  characters waits for the next; a run of 280 characters without a stop is cut at a comma, else a space. Each is cleaned as `speakable`
 *  cleans a reply. `final`: the turn is over, what is left is said too.
 *  shortcut: a piece that starts in the middle of a line is cleaned as a line start would be ("- " or "| " there is dropped), and the
 *  cut after a comma may fall inside an open code span; rare in speech, upgrade when heard. */
export function cutSentences(text: string, from = 0, final = false): { sentences: string[]; next: number } {
  // `force`: what came before is said now, short or not (a code block or a table row is not said, and nothing waits across it).
  const cuts: Array<{ at: number; force?: boolean; skip?: number }> = []
  let pos = from
  let safe = text.length
  let fenced = -1
  let first = true
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos)
    const whole = nl >= 0
    const end = whole ? nl + 1 : text.length
    const line = text.slice(pos, whole ? nl : text.length)
    const starts = !first || from === 0 || text[from - 1] === '\n'
    first = false
    if (fenced >= 0) {
      if (/^\s*```/.test(line) && whole) { cuts.push({ at: fenced, force: true, skip: end }); fenced = -1 }
      pos = end
      continue
    }
    if (starts && /^\s*```/.test(line)) {
      if ((line.match(/```/g) ?? []).length % 2 === 1 || !whole) fenced = pos
      else cuts.push({ at: pos, force: true, skip: end })
      pos = end
      continue
    }
    if (starts && /^\s*\|/.test(line)) {
      cuts.push({ at: pos, force: true, skip: whole ? end : undefined })
      if (!whole) { safe = pos; break }
      pos = end
      continue
    }
    if (starts && !whole && (line.trim() === '' || /^\s*`{1,2}$/.test(line))) { safe = pos; break } // may still become a table row or a fence
    if (starts && whole && line.trim() === '') { cuts.push({ at: end }); pos = end; continue }
    const hold = whole ? Infinity : openAt(line)
    for (const m of line.matchAll(ends(whole))) {
      let at = m.index! + m[0].length
      if (m[0] === '.') {
        const word = line.slice(0, m.index!).match(/[^\s"'(\[]*$/)![0].toLowerCase()
        if (ABBREVIATIONS.has(word) || /^(\d+|[a-z])$/.test(word)) continue
      }
      if (at > hold) break
      while (at < line.length && /\s/.test(line[at])) at++
      cuts.push({ at: pos + at + (whole && at >= line.length ? 1 : 0) })
    }
    if (whole && (/^\s{0,3}#{1,6}\s/.test(line) || /^\s*([-+*]|\d+[.)])\s/.test(line))) cuts.push({ at: end })
    if (!whole) safe = Math.min(text.length, pos + hold)
    pos = end
  }
  if (fenced >= 0) { cuts.push({ at: fenced, force: true }); safe = fenced }
  const sentences: string[] = []
  let start = from
  const capped = (limit: number) => {
    while (limit - start > MAX_RUN) {
      const window = text.slice(start, start + MAX_RUN)
      let at = 0
      for (const m of window.matchAll(/[,;:)]\s+/g)) at = m.index! + m[0].length
      if (at < MIN_SENTENCE) at = window.lastIndexOf(' ') + 1
      if (at < 1) at = MAX_RUN
      const said = clean(text.slice(start, start + at))
      if (said) sentences.push(said)
      start += at
    }
  }
  for (const cut of cuts) {
    if (cut.at > safe) continue
    if (cut.at > start) {
      capped(cut.at)
      const said = clean(text.slice(start, cut.at))
      if (!said) start = cut.at
      else if (cut.force || said.length >= MIN_SENTENCE) { sentences.push(said); start = cut.at }
    }
    if (cut.skip !== undefined && cut.skip > start) start = cut.skip
  }
  capped(safe)
  if (final) {
    const tail = clean(text.slice(start))
    if (/[\p{L}\p{N}]/u.test(tail)) sentences.push(tail)
    start = text.length
  }
  return { sentences, next: start }
}

export interface Reader {
  /** The text of the turn so far, one string for each stretch of reply between actions; `open`: the last may still grow. */
  feed(texts: string[], open: boolean): void
  /** The turn is over: what is left is said, and the reading ends when it has been. */
  end(): void
  stop(): void
  /** It has taken this reply (saw its text): nobody else reads it, also after a stop or a failure. */
  claimed(): boolean
  /** Sentences are queued or sounding. */
  active(): boolean
  /** The sentences handed to the voice so far. */
  said(): string
}
export interface ReaderOptions {
  who: string
  /** Asked when the first sentence is ready: false leaves the reply unread by this reader (this window is not the one in use). */
  allow?: () => boolean
  onStart?: () => void
  onEnd?: (ending: Ending | 'failed') => void
  onFail?: (error: unknown) => void
}

/** Reads a reply while it is written, sentence by sentence, through the one voice. A text that shrinks or starts over never says
 *  again what it said; a silence (`stop`) or a failure ends the reading of this reply for good, so no hole is skipped. */
export function createReader(options: ReaderOptions): Reader {
  const seen: string[] = []
  const cursor: number[] = []
  const spoken: Array<Set<string>> = []
  const redone: boolean[] = []
  const all: string[] = []
  let v: Voice | null = null
  let dead = false
  let saw = false
  let finished = false
  let ended = false
  const start = (): boolean => {
    if (v) return true
    if (options.allow && !options.allow()) { dead = true; saw = false; return false }
    const mine = voice(options.who)
    v = mine
    mine.done.then(ending => { complained = false; clearSpeechError(); finish(ending) }, error => { setError(failure(error)); (options.onFail ?? complain)(error); finish('failed') })
    options.onStart?.()
    return true
  }
  const finish = (ending: Ending | 'failed') => { if (finished) return; finished = true; dead = true; options.onEnd?.(ending) }
  return {
    feed(texts, open) {
      if (ended) return
      texts.forEach((text, i) => {
        if (text.trim()) saw = true
        if (dead) return
        const before = seen[i] ?? ''
        if (!text.startsWith(before)) {
          if (before.startsWith(text)) return // shrank: nothing new
          cursor[i] = 0; redone[i] = true // started over: the sentences said from it before are not said again
        }
        seen[i] = text
        const sealed = !open || i < texts.length - 1
        const { sentences, next } = cutSentences(text, cursor[i] ?? 0, sealed)
        cursor[i] = next
        spoken[i] ??= new Set()
        for (const sentence of sentences) {
          if (redone[i] && spoken[i].has(sentence)) continue
          if (dead || !start()) return
          spoken[i].add(sentence)
          all.push(sentence)
          v!.push(sentence)
        }
      })
    },
    end() { if (ended) return; ended = true; v?.end() },
    stop() { dead = true; ended = true; v?.stop() },
    claimed: () => saw && !(dead && !v && !finished),
    active: () => Boolean(v) && !finished,
    said: () => all.join(' ')
  }
}

/** The text of a running turn as the reader wants it: its stretches of reply, and whether the last one may still grow. */
export function streamOf(turn: { busy: boolean; steps: Array<{ kind: string; text?: string }> } | undefined): { texts: string[]; open: boolean } {
  const steps = turn?.steps ?? []
  return { texts: steps.filter(step => step.kind === 'text').map(step => step.text ?? ''), open: Boolean(turn?.busy) && steps[steps.length - 1]?.kind === 'text' }
}

interface Reply { role: string; text?: string; duration_s?: number }
/** The reply that ended a turn seen live (an assistant row with `duration_s`) among rows not yet in `seen`; every row is marked seen.
 *  A stored row never has `duration_s`, so a conversation merely opened or read again yields nothing. */
export function fresh(rows: Reply[], seen: WeakSet<object>): string | null {
  let reply: string | null = null
  for (const row of rows) {
    if (seen.has(row)) continue
    seen.add(row)
    if (row.role === 'assistant' && row.duration_s && row.text) reply = row.text
  }
  return reply
}

export interface Chat { getState(): { sessionId: string | null; warm?: string | null; rows: Reply[]; turn?: { busy: boolean; steps: Array<{ kind: string; text?: string }> } }; subscribe(fn: () => void): () => void }
/** Reads each reply that ends a turn in the open conversation aloud, while `here()` says this is the window in use. Rows that
 *  were there when it starts or when another conversation opens are never read. With `stream`, a turn that begins while it watches
 *  is read as it is written (see `createReader`); the reply it read is not read again when the turn ends, and a turn that was already
 *  running when it started, or that arrived whole, is read at its end as before. */
export interface WatchRepliesHooks {
  onTurnStart?(): void
  onSessionChange?(): void
  /** Called when a reply starts reading (whole or streamed); returned disposer clears that specific one-shot arming when reading ends. */
  onFinalStart?(): (() => void) | void
  onDone?(): void
}

export function watchReplies(chat: Chat, here: () => boolean, stream = false, hooks?: WatchRepliesHooks): () => void {
  const seen = new WeakSet<object>()
  let at = chat.getState().sessionId
  let busy = Boolean(chat.getState().turn?.busy)
  let reader: Reader | null = null
  fresh(chat.getState().rows, seen)
  const off = chat.subscribe(() => {
    const { sessionId, warm, rows, turn } = chat.getState()
    const reply = fresh(rows, seen)
    if (sessionId !== at) {
      // A brand-new conversation receiving its warm session id mid-turn is the same conversation: keep streaming its first reply.
      if (at === null && sessionId !== null && warm === sessionId) {
        at = sessionId
      } else {
        at = sessionId; reader?.stop(); reader = null; busy = Boolean(turn?.busy)
        if (now.who === 'auto') stop() // a reply read whole is silenced too, as one read while written already was
        hooks?.onSessionChange?.()
        return
      }
    }
    const nowBusy = Boolean(turn?.busy)
    if (nowBusy && !busy) hooks?.onTurnStart?.()
    if (stream && turn) {
      if (turn.busy && !busy) {
        reader?.stop()
        let release: (() => void) | void
        reader = createReader({
          who: 'auto',
          allow: here,
          onStart: () => { release = hooks?.onFinalStart?.() },
          onEnd: () => { release?.(); release = undefined; hooks?.onDone?.() }
        }) // a new turn silences the last one
      }
      busy = turn.busy
      if (reader) {
        const { texts, open } = streamOf(turn)
        reader.feed(texts, open)
        if (!turn.busy) reader.end()
      }
    } else {
      busy = nowBusy
    }
    if (reply && here() && !reader?.claimed()) {
      const release = hooks?.onFinalStart?.()
      void readAloud(reply, 'auto').finally(() => { release?.(); hooks?.onDone?.() })
    }
  })
  return () => { off(); reader?.stop() }
}
