import { LIVE_FINAL_MS, LIVE_PRE_ROLL, type LiveWords, tapPcm } from './liveWords'
import { fresh, type Reader, type ReaderOptions, speakable } from './speech'
import { registerMicAnalyser } from './voiceSpectrum'

/** Hands-free conversation: listen, hear the end of the sentence, transcribe, send, wait for the reply, speak it (the user may speak over it), listen again.
 *  `reduce` is the whole state machine (pure); `vadStep` decides from the microphone level when speech starts and ends (pure);
 *  `createLoop` drives them with a microphone, Hermes's transcription, the Composer's own send and the shared voice. */

export type Phase = 'idle' | 'listening' | 'hearing' | 'transcribing' | 'waiting' | 'asking' | 'speaking'
/** `raised`: two interruptions in a row were not speech, so a louder voice is needed for the rest of the conversation. */
export interface Loop { phase: Phase; failures: number; stopped: string | null; raised?: boolean }
export const IDLE: Loop = { phase: 'idle', failures: 0, stopped: null }
export const WORDS: Record<Phase, string> = {
  idle: 'Starting', listening: 'Listening', hearing: 'Hearing you', transcribing: 'Transcribing', waiting: 'Waiting for the reply', asking: 'Waiting for your answer', speaking: 'Speaking'
}
/** The status words of the button: the phase, and once the bar was raised, what interrupting a reply now takes. */
export const wordsOf = (loop: Loop): string => loop.raised && loop.phase === 'speaking' ? `${WORDS.speaking}, a louder voice interrupts` : WORDS[loop.phase]

export type Event =
  | { t: 'start' } | { t: 'stop'; why?: string }
  | { t: 'heard' } | { t: 'taken'; long: boolean }
  | { t: 'text'; text: string } | { t: 'failed'; why: string }
  | { t: 'busy' } | { t: 'unsent' } | { t: 'asked' } | { t: 'answered' }
  | { t: 'replied'; speak: boolean } | { t: 'spoken' }
  | { t: 'barge' } | { t: 'raised' } | { t: 'voice' }

/** An event that does not belong to the phase changes nothing: nothing is heard or sent while a reply runs or is spoken. */
export function reduce(s: Loop, e: Event): Loop {
  const at = s.phase
  switch (e.t) {
    case 'start': return at === 'idle' ? { phase: 'listening', failures: 0, stopped: null } : s
    case 'stop': return at === 'idle' ? s : { phase: 'idle', failures: 0, stopped: e.why ?? null }
    case 'heard': return at === 'listening' ? { ...s, phase: 'hearing' } : s
    case 'taken': return at === 'hearing' ? { ...s, phase: e.long ? 'transcribing' : 'listening' } : s
    case 'text': return at === 'transcribing' ? { ...s, phase: e.text.trim() ? 'waiting' : 'listening', failures: 0, stopped: null } : s
    // Two transcriptions in a row that fail: it says why and stops instead of looping on the error.
    case 'failed': return at !== 'transcribing' ? s : s.failures >= 1 ? { phase: 'idle', failures: 0, stopped: e.why } : { ...s, phase: 'listening', failures: s.failures + 1 }
    case 'busy': return at === 'listening' || at === 'hearing' ? { ...s, phase: 'waiting' } : s // a reply started by something else: wait for it too
    case 'unsent': return at === 'waiting' ? { ...s, phase: 'listening' } : s
    case 'asked': return at === 'waiting' || at === 'speaking' ? { ...s, phase: 'asking' } : s // a card can come up while the reply is already being read
    case 'answered': return at === 'asking' ? { ...s, phase: 'waiting' } : s
    case 'replied': return at === 'waiting' ? { ...s, phase: e.speak ? 'speaking' : 'listening' } : s
    case 'spoken': return at === 'speaking' ? { ...s, phase: 'listening' } : s
    case 'voice': return at === 'waiting' ? { ...s, phase: 'speaking' } : s // the reply is being read while it is still written
    case 'barge': return at === 'speaking' ? { ...s, phase: 'hearing' } : s // the user spoke over the reply: what the user says is the next message
    case 'raised': return at === 'idle' || s.raised ? s : { ...s, raised: true }
  }
}

// ---- Where speech starts and ends, from the level of the microphone (0 to 1, the scale of Desktop's meter) ----

// The `barge` keys are for speaking over the reply. Desktop's minimums: 0.14 while a reply plays and 0.37 at most (its own voice bleeding
// in must not trip it, but speech must stay reachable), 300 ms of voice (here 400: a cough is shorter), 80% of the window above the bar.
// The bar is `bargeTimes` over the level of the reply's own voice measured in the first `bargeMeasureMs` of each clip, which follows
// a slowly changing bleed at `bargeFollow` per second (a louder speaker or a moved head is not the user); `bargeRaised` times the bar after
// two interruptions that were nothing. The pre-roll is two recordings that overlap: every `bargeLeadMs` a new one starts and the older of
// two is let go, so the one kept at an interruption began 3 to 6 s before it, whatever the levels were. A pre-roll started over by level
// cut the first words off (seen live, twice: echo cancellation holds the user's voice down while the reply sounds, so it trips seconds late).
export const VAD = { calibrateMs: 500, startMs: 120, minSpeechMs: 400, endMs: 1200, minTrigger: 0.075, floorTimes: 3.5, floorCap: 0.04, leadMs: 5000, maxMs: 300_000,
  bargeMeasureMs: 600, bargeTimes: 2.5, bargeMin: 0.14, bargeCeil: 0.37, bargeHoldMs: 400, bargeShare: 0.8, bargeFollow: 1.5, bargeLeadMs: 3000, bargeRaised: 1.5, tickMs: 40 }
export interface Vad { t0: number | null; last: number; seed: number[]; floor: number | null; run: number; speaking: boolean; voiced: number; quiet: number }
export const freshVad = (floor: number | null = null): Vad => ({ t0: null, last: 0, seed: [], floor, run: 0, speaking: false, voiced: 0, quiet: 0 })

/** The level of one reading of the analyser's time-domain bytes (128 is silence). */
export function levelOf(bytes: Uint8Array): number {
  let sum = 0
  for (const b of bytes) sum += (b - 128) * (b - 128)
  return Math.min(1, Math.sqrt(sum / (bytes.length || 1)) / 42)
}

/** One reading. The room's own noise floor is measured over the first half second (its quiet fifth, so a sentence that begins at
 *  once does not become the floor); speech starts when the level stays over 3.5 times the floor (never under 0.075) for 120 ms,
 *  and ends after 1.2 s without it. Less than 0.4 s of voice is `short`: nothing to send. */
export function vadStep(s: Vad, level: number, at: number, endMs = VAD.endMs): { vad: Vad; event: 'start' | 'end' | 'short' | null } {
  const t0 = s.t0 ?? at
  const dt = Math.max(0, at - (s.t0 === null ? at : s.last))
  let v: Vad = { ...s, t0, last: at }
  if (v.floor === null) {
    v.seed = [...v.seed, level]
    if (at - t0 < VAD.calibrateMs) return { vad: v, event: null }
    const sorted = [...v.seed].sort((a, b) => a - b)
    v.floor = Math.min(VAD.floorCap, sorted[Math.floor((sorted.length - 1) * 0.2)])
    v.seed = []
    return { vad: v, event: null }
  }
  const trigger = Math.max(VAD.minTrigger, v.floor * VAD.floorTimes)
  if (!v.speaking) {
    const loud = level >= trigger
    v.run = loud ? v.run + dt : 0
    if (!loud) v.floor = v.floor + (Math.min(level, VAD.floorCap) - v.floor) * 0.05 // the room's noise changes slowly
    if (v.run < VAD.startMs) return { vad: v, event: null }
    return { vad: { ...v, speaking: true, voiced: v.run, quiet: 0 }, event: 'start' }
  }
  // A dip inside a word is not an end: once speaking, half the trigger still counts as voice.
  if (level >= trigger * 0.6) v = { ...v, voiced: v.voiced + dt, quiet: 0 }
  else v = { ...v, quiet: v.quiet + dt }
  if (v.quiet < endMs) return { vad: v, event: null }
  return { vad: v, event: v.voiced >= VAD.minSpeechMs ? 'end' : 'short' }
}

/** The events a series of levels read every `frameMs` produces, with their time. For tests and tuning. */
export function runVad(levels: number[], frameMs = 50): Array<{ at: number; event: 'start' | 'end' | 'short' }> {
  const out: Array<{ at: number; event: 'start' | 'end' | 'short' }> = []
  let v = freshVad()
  levels.forEach((level, i) => {
    const r = vadStep(v, level, i * frameMs)
    v = r.vad
    if (r.event) out.push({ at: i * frameMs, event: r.event })
    if (r.event === 'end' || r.event === 'short') v = freshVad(v.floor) // the next take keeps the room's floor
  })
  return out
}

// ---- Speaking over the reply: the level against the reply's own voice coming back through the microphone ----

export interface Barge { clip: number; t0: number | null; last: number; seed: number[]; bleed: number | null; win: Array<{ above: boolean; at: number }> }
export const freshBarge = (clip = 0): Barge => ({ clip, t0: null, last: 0, seed: [], bleed: null, win: [] })

/** One reading while a reply is spoken. `clip` names the clip now playing (0 when none: the reply is still being made), and a new
 *  clip starts the measurement again: the median level of its first 0.6 s is the bleed (the room's noise when nothing plays), and
 *  nothing can trip meanwhile. After that the bar is 2.5 times the bleed (at least 0.14, at most 0.37, times `raise`), and it trips when
 *  at least 80% of the last 0.4 s were over it and the latest still is. Readings under the bar move the bleed slowly. */
export function bargeStep(s: Barge, level: number, at: number, clip: number, raise = 1): { barge: Barge; trip: boolean } {
  const base = clip === s.clip ? s : freshBarge(clip)
  const t0 = base.t0 ?? at
  const dt = Math.max(0, at - (base.t0 === null ? at : base.last))
  const b: Barge = { ...base, t0, last: at }
  if (b.bleed === null) {
    b.seed = [...b.seed, level]
    if (at - t0 >= VAD.bargeMeasureMs) { b.bleed = [...b.seed].sort((x, y) => x - y)[b.seed.length >> 1]; b.seed = [] }
    return { barge: b, trip: false }
  }
  const bar = Math.min(VAD.bargeCeil, Math.max(VAD.bargeMin, b.bleed * VAD.bargeTimes)) * raise
  const above = level >= bar
  if (!above) b.bleed += (level - b.bleed) * Math.min(1, dt / 1000 * VAD.bargeFollow)
  b.win = [...b.win, { above, at }].filter(w => at - w.at <= VAD.bargeHoldMs)
  const over = b.win.filter(w => w.above).length
  return { barge: b, trip: above && at - b.win[0].at >= VAD.bargeHoldMs * VAD.bargeShare && over >= b.win.length * VAD.bargeShare }
}

/** The time a series of levels, read every `frameMs` while one clip plays from the first reading, interrupts the reply (null: never). */
export function runBarge(levels: number[], frameMs = 50, raise = 1): number | null {
  let b = freshBarge(1)
  for (let i = 0; i < levels.length; i++) {
    const r = bargeStep(b, levels[i], i * frameMs, 1, raise)
    b = r.barge
    if (r.trip) return i * frameMs
  }
  return null
}

/** Whether `heard` is the reply's own words coming back through the speakers: most of its word pairs are word pairs of `said`.
 *  Desktop compares characters (difflib, 0.6); shortcut: pairs of words, only for three words or more, which is enough for the
 *  fragment of a long reply that the microphone picked up. Fewer words are never taken for an echo. */
export function isEcho(heard: string, said: string): boolean {
  const words = (t: string) => t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  const pairs = (w: string[]) => w.slice(1).map((x, i) => `${w[i]} ${x}`)
  const h = words(heard)
  if (h.length < 3) return false
  const known = new Set(pairs(words(said)))
  const mine = pairs(h)
  return mine.filter(p => known.has(p)).length >= mine.length * 0.6
}

// ---- The microphone ----


/** `words`: the take's live words, when the host streamed it (`liveWords.ts`). */
export interface Taken { blob: Blob | null; long: boolean; words?: LiveWords | null }
/** A take opened with `hold` only records (the pre-roll of an interruption) until `join()` says speech began, then it ends as any take
 *  does; `roll()` starts a second held recording and lets the older of two go; `finishNow()` stops and transcribes immediately. */
export interface Take { done: Promise<Taken>; cancel(): void; join(): void; roll(): void; finishNow?(): void }
export interface Mic { take(on: { hearing(): void }, hold?: boolean): Take; /** The level now, for `bargeStep`. */ level(): number; setMuted?(muted: boolean): void; release(): void }

/** Opens the microphone (preferred `deviceId` via `ideal`, falling back to the Windows default, with echo cancellation). A take records
 *  from its first moment, so the start of a sentence is never cut, and ends by itself at the end of speech; while nothing is heard
 *  the recording starts over every five seconds, so the quiet before a sentence is not sent. Between takes nothing records. */
export async function openMic(
  onLevel: (level: number) => void,
  onLost: (why: string) => void,
  opts?: { deviceId?: string; endMs?: () => number; live?: (sampleRate: number, preRoll: ArrayBuffer[]) => LiveWords | null }
): Promise<Mic> {
  const audio: MediaTrackConstraints = opts?.deviceId
    ? { echoCancellation: true, noiseSuppression: true, deviceId: { ideal: opts.deviceId } }
    : { echoCancellation: true, noiseSuppression: true }
  const stream = await navigator.mediaDevices.getUserMedia({ audio })
  let context: AudioContext | null = null
  let untap: (() => void) | null = null
  let unregMic: (() => void) | null = null
  let analyser!: AnalyserNode
  let feed: LiveWords | null = null
  const ring: ArrayBuffer[] = []
  try {
    context = new AudioContext()
    void context.resume()
    analyser = context.createAnalyser()
    analyser.fftSize = 2048
    analyser.smoothingTimeConstant = 0
    const source = context.createMediaStreamSource(stream)
    source.connect(analyser)
    // The live words of the take that heard speech are fed from this tap, starting with the second before speech began.
    // shortcut: an interruption's take (held, then `join`) shows no live words and is read from its recording, which keeps the echo check as it was.
    untap = opts?.live ? tapPcm(context, source, pcm => { if (feed) feed.push(pcm); else { ring.push(pcm); if (ring.length > LIVE_PRE_ROLL) ring.shift() } }) : null
    unregMic = registerMicAnalyser(analyser, () => muted)
  } catch (err) {
    unregMic?.()
    untap?.()
    void context?.close().catch(() => {})
    stream.getTracks().forEach(t => t.stop())
    throw err
  }
  const bytes = new Uint8Array(analyser.fftSize)
  stream.getAudioTracks()[0]?.addEventListener('ended', () => onLost('The microphone was lost.'))
  const type = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : ''
  let floor: number | null = null
  let muted = false
  const level = () => { if (muted) return 0; analyser.getByteTimeDomainData(bytes); return levelOf(bytes) }
  return {
    level,
    setMuted(next) {
      muted = next
      stream.getAudioTracks().forEach(track => { track.enabled = !next })
      if (next) onLevel(0)
    },
    take(on, hold = false) {
      let recorder!: MediaRecorder
      let chunks: Blob[] = []
      const begin = () => {
        const mine: Blob[] = []
        chunks = mine
        recorder = new MediaRecorder(stream, type ? { mimeType: type } : {})
        recorder.ondataavailable = e => { if (e.data.size) mine.push(e.data) }
        recorder.start(1000)
      }
      // While held, an older recording runs beside the current one (`roll`), and `join` keeps the older: it began before the user did.
      let older: { recorder: MediaRecorder; chunks: Blob[] } | null = null
      const letGo = (r: MediaRecorder) => { r.ondataavailable = null; r.onstop = null; if (r.state !== 'inactive') r.stop() }
      const drop = () => { letGo(recorder); if (older) { letGo(older.recorder); older = null } }
      let vad = freshVad(floor)
      let holding = hold
      let started = performance.now()
      let lead = started
      let over = false
      let finish!: (taken: Taken) => void
      const done = new Promise<Taken>(resolve => { finish = resolve })
      let words: LiveWords | null = null
      const unfeed = () => { if (feed === words) feed = null }
      ring.length = 0 // the pre-roll is this take's own audio: never the end of the reply heard before it
      begin()
      const end = (long: boolean) => {
        if (over) return
        over = true
        clearInterval(timer)
        onLevel(0)
        unfeed()
        if (!long) { words?.cancel(); words = null } // a blip: nothing is read, so nothing is shown
        if (recorder.state === 'inactive') {
          finish({ blob: long && chunks.length ? new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }) : null, long, words })
          return
        }
        recorder.onstop = () => finish({ blob: long ? new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }) : null, long, words })
        recorder.stop()
      }
      const timer = setInterval(() => {
        if (holding) return
        const at = performance.now()
        if (muted) {
          onLevel(0)
          if (!vad.speaking && at - lead >= VAD.leadMs) { drop(); begin(); lead = at }
          return
        }
        const now = level()
        onLevel(now)
        const r = vadStep(vad, now, at, opts?.endMs?.() ?? VAD.endMs)
        vad = r.vad
        floor = vad.floor
        if (r.event === 'start') {
          on.hearing()
          if (opts?.live && !words) { words = opts.live(context.sampleRate, ring.splice(0)); feed = words }
        } else if (r.event) end(r.event === 'end')
        else if (vad.speaking && at - started >= VAD.maxMs) end(true) // the five-minute cap
        else if (!vad.speaking && at - lead >= VAD.leadMs) { drop(); begin(); lead = at }
      }, 40)
      return {
        done,
        cancel() { over = true; clearInterval(timer); onLevel(0); drop(); unfeed(); words?.cancel(); words = null },
        finishNow() { if (!over && !holding && vad.speaking) end(true) },
        // The user is speaking since a moment before: the take goes on as one that heard speech start, with the voice it already had counted.
        join() {
          if (older) { letGo(recorder); recorder = older.recorder; chunks = older.chunks; older = null }
          holding = false; started = lead = performance.now(); const f = floor ?? VAD.floorCap / 2; vad = { ...freshVad(f), speaking: true, voiced: VAD.bargeHoldMs }
        },
        roll() { if (holding && !over) { if (older) letGo(older.recorder); older = { recorder, chunks }; begin() } }
      }
    },
    release() { unregMic(); untap?.(); feed?.cancel(); feed = null; stream.getTracks().forEach(track => track.stop()); void context.close().catch(() => {}) }
  }
}

// ---- The loop ----

/** `texts`, `open`: the running turn's text (see `streamOf`), for the reader. */
export interface Snap { sessionId: string | null; busy: boolean; asking: boolean; rows: Array<{ role: string; text?: string; duration_s?: number }>; texts?: string[]; open?: boolean }
export interface Deps {
  open(): Promise<Mic>
  transcribe(blob: Blob): Promise<string>
  /** The Composer's own submit: the prompt tag, the queue and the busy policy apply. Resolves false when it was not sent. */
  send(words: string): Promise<boolean>
  speak(text: string): Promise<void>
  hush(): void
  snap(): Snap
  watch(fn: () => void): () => void
  onChange(loop: Loop): void
  /** A short message that is not a reason to stop (a toast). */
  tell(text: string): void
  /** Whether speaking over the reply stops it, asked again at each moment (the Listening menu). Absent: never. */
  bargeIn?(): boolean
  /** The clip playing now (a number that is new for each clip), 0 while none plays. */
  clip?(): number
  /** A reader for the turn about to start, or null/absent to read the reply when it is whole (the preference `streamSpeech`). */
  reader?(hooks: Pick<ReaderOptions, 'onStart' | 'onEnd' | 'onFail'>): Reader | null
  /** Stops the running turn (speaking over a reply that is still being written stops it too, as in Desktop). */
  interrupt?(): Promise<void>
  /** True when the transcript is a bare spoken stop command ("stop", "end conversation") that should end voice chat. */
  shouldStop?(words: string): boolean
  /** Optional parallel conversational summarizer for the completed reply (when absent, falls back to `speakable(reply)`). */
  narrateFinal?(reply: string): Promise<string>
}

const SETTLE_MS = 5000 // as Desktop: how long a turn that was interrupted may take to end before the words go in anyway

const reason = (error: unknown) => String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export function createLoop(deps: Deps) {
  let loop = IDLE
  let mic: Mic | null = null
  let take: Take | null = null
  let unwatch: (() => void) | null = null
  let epoch = 0 // a stop ends everything still in flight
  let seen = new WeakSet<object>()
  let busySeen = false
  let session: string | null = null
  let said = ''
  let complained = false
  let held = false // the open take is the pre-roll of an interruption, not yet one that heard speech
  let barged = false // the take now running began as an interruption
  let misses = 0 // interruptions in a row that were not words
  let watcher: ReturnType<typeof setInterval> | null = null
  let reader: Reader | null = null // reads this turn while it is written
  let interrupting = false // the user spoke over a reply that was still being written: its turn is being stopped, not a reply to wait for
  let settling = false // waiting for that turn to end before the user's words go in
  let readerOver = false // the turn the reader reads has ended

  const go = (e: Event) => {
    const before = loop
    loop = reduce(loop, e)
    if (loop === before) return
    deps.onChange(loop)
    if (loop.phase === 'idle') { // however it ended, everything is let go
      epoch++
      take?.cancel(); take = null
      unwatch?.(); unwatch = null
      if (watcher) { clearInterval(watcher); watcher = null } // the 40 ms interval of an ending that came while it spoke
      mic?.release(); mic = null
      held = barged = interrupting = settling = false
      reader?.stop(); reader = null
      if (before.phase === 'speaking') deps.hush()
      return
    }
    if (loop.phase === 'listening') interrupting = false
    if (e.t === 'asked' && before.phase === 'speaking') { deps.hush(); reader?.stop() } // a card came up mid-reply: no voice, and `sync` lets the held take go, so a spoken answer is not a message
    if (e.t === 'barge') {
      held = false; deps.hush(); take?.join()
      if (reader?.claimed()) said = reader.said() // what was being read, for the echo of it
      const s = deps.snap()
      if (s.busy && !s.asking && deps.interrupt) { interrupting = true; deps.interrupt().catch(() => {}) } // a question waiting for its answer is not cut
    }
    if (e.t === 'busy') { take?.cancel(); take = null; wait(); if (readerOver) reader = null } // a reader that was silenced stays with its turn: that reply is not read after it
    if (e.t === 'text' && loop.phase === 'waiting') send(e.text.trim())
    if (e.t === 'replied' && loop.phase === 'speaking') talk()
    sync()
  }

  // Listening means a take is open: one for each sentence, opened again after each short blip or empty reading.
  const open = (hold: boolean) => {
    const mine = epoch
    const t = mic!.take({ hearing: () => { if (mine === epoch) go({ t: 'heard' }) } }, hold)
    take = t
    held = hold
    void t.done.then(taken => {
      if (take !== t || mine !== epoch) { taken.words?.cancel(); return }
      take = null
      const interruption = barged
      barged = false
      go({ t: 'taken', long: taken.long && Boolean(taken.blob) })
      if (loop.phase === 'transcribing' && taken.blob) read(taken.blob, interruption, taken.words)
      else { taken.words?.cancel(); if (interruption) learn(false); sync() }
    })
  }
  // Speaking: the microphone is open for an interruption, its level watched against the reply's own voice.
  const watch = () => {
    const mine = epoch
    if (watcher) clearInterval(watcher)
    let b = freshBarge()
    let at = 0
    let rolled = 0
    watcher = setInterval(() => {
      if (mine !== epoch || loop.phase !== 'speaking' || !mic || !deps.bargeIn?.()) return
      at += VAD.tickMs
      const r = bargeStep(b, mic.level(), at, deps.clip?.() ?? 0, loop.raised ? VAD.bargeRaised : 1)
      b = r.barge
      if (r.trip) { barged = true; go({ t: 'barge' }) }
      else if (at - rolled >= VAD.bargeLeadMs) { take?.roll(); rolled = at } // the older recording goes on: nothing the user says is cut
    }, VAD.tickMs)
  }
  const sync = () => {
    if (loop.phase === 'speaking') {
      if (mic && !take && deps.bargeIn?.()) { open(true); watch() }
      return
    }
    if (watcher) { clearInterval(watcher); watcher = null }
    if (held) { take?.cancel(); take = null; held = false } // the reply ended with nobody speaking over it
    if (!mic || take || (loop.phase !== 'listening' && loop.phase !== 'hearing')) return
    open(false)
  }
  // Two interruptions in a row that were not words: the bar goes up for the rest of the conversation.
  const learn = (words: boolean) => {
    misses = words ? 0 : misses + 1
    if (misses === 2) go({ t: 'raised' })
  }

  const read = (blob: Blob, interruption = false, live?: LiveWords | null) => {
    const mine = epoch
    // The wire's final transcript when the host streamed this take; otherwise (a preview, no wire, late) the recording is read as before.
    ;(live ? live.finish(LIVE_FINAL_MS.conversation).then(heard => heard ?? deps.transcribe(blob)) : deps.transcribe(blob)).then(
      text => {
        if (mine !== epoch) return
        const words = interruption && isEcho(text, said) ? '' : text // its own voice, heard through the speakers
        if (interruption) learn(Boolean(words.trim()))
        if (words.trim() && deps.shouldStop?.(words)) {
          deps.tell('Voice chat ended.')
          go({ t: 'stop' })
          return
        }
        go({ t: 'text', text: words })
      },
      error => { if (mine === epoch) go({ t: 'failed', why: `The words were not read: ${reason(error)}. The conversation stopped.` }) }
    )
  }

  // What was on screen before this message: the reply is the first turn-ending reply after it.
  const wait = () => { seen = new WeakSet(); deps.snap().rows.forEach(row => seen.add(row)); busySeen = deps.snap().busy }
  // A turn the user interrupted ends in a moment: its words go in after it, or the cut reply would be taken for the answer.
  const settle = () => new Promise<void>(resolve => {
    const mine = epoch
    let off: () => void = () => {}
    let timer: ReturnType<typeof setTimeout>
    const done = () => { clearTimeout(timer); off(); resolve() }
    timer = setTimeout(done, SETTLE_MS)
    const idle = () => { if (!deps.snap().busy) setTimeout(done, 0) } // the store puts the cut reply in the rows in the call after
    off = deps.watch(() => { if (mine !== epoch) done(); else idle() })
    idle()
  })
  const send = async (words: string) => {
    const mine = epoch
    if (interrupting) { settling = true; await settle(); settling = false; interrupting = false; if (mine !== epoch) return }
    wait()
    const r: Reader | null = deps.reader?.({
      onStart: () => { if (mine === epoch && reader === r) go({ t: 'voice' }) },
      onEnd: () => { if (mine === epoch && reader === r) go({ t: 'spoken' }) },
      onFail: error => { if (!complained) { complained = true; deps.tell(`Read aloud failed: ${reason(error)}`) } }
    }) ?? null
    reader = r
    readerOver = false
    const failed = () => { if (mine === epoch) { r?.stop(); reader = null; go({ t: 'unsent' }) } }
    deps.send(words).then(ok => {
      if (mine !== epoch) return
      if (!ok) return failed()
      if (!deps.snap().busy && !busySeen) finish() // nothing ran (a command): do not wait for a reply that is not coming
      else check()
    }, failed)
  }
  // The store ends the turn (`busy` false) a moment before it puts the reply in the rows, in the same call: look after it.
  const finishSoon = () => {
    const mine = epoch
    setTimeout(() => { if (mine === epoch && loop.phase === 'waiting' && !deps.snap().busy) finish() }, 0)
  }
  const finish = () => {
    if (reader?.active()) { go({ t: 'voice' }); return } // still reading it, however it came about
    if (reader?.claimed()) { said = ''; go({ t: 'replied', speak: false }); return } // it was read as it was written, or silenced: never again
    const reply = fresh(deps.snap().rows, seen)
    if (!reply) { said = ''; go({ t: 'replied', speak: false }); return }
    if (!deps.narrateFinal) {
      said = speakable(reply)
      go({ t: 'replied', speak: said.length > 0 })
      return
    }
    const mine = epoch
    void deps.narrateFinal(reply)
      .then(text => {
        if (mine !== epoch || loop.phase !== 'waiting') return
        said = text.trim() || speakable(reply)
        go({ t: 'replied', speak: said.length > 0 })
      })
      .catch(() => {
        if (mine !== epoch || loop.phase !== 'waiting') return
        said = speakable(reply)
        go({ t: 'replied', speak: said.length > 0 })
      })
  }
  const talk = () => {
    const mine = epoch
    deps.speak(said).catch(error => {
      if (complained) return
      complained = true
      deps.tell(`Read aloud failed: ${reason(error)}`)
    }).then(() => { if (mine === epoch) go({ t: 'spoken' }) })
  }

  const check = () => {
    const s = deps.snap()
    if (loop.phase === 'idle' || settling) return
    if (session === null) session = s.sessionId // a new conversation is made by the first message
    else if (s.sessionId !== session) { deps.tell('The conversation was stopped: another conversation was opened.'); go({ t: 'stop' }); return }
    if (s.busy) busySeen = true
    else if (interrupting && !settling) interrupting = false
    if (reader) { reader.feed(s.texts ?? [], s.busy && Boolean(s.open)); if (!s.busy && busySeen) { reader.end(); readerOver = true } }
    if ((loop.phase === 'listening' || loop.phase === 'hearing') && s.busy && !interrupting) go({ t: 'busy' })
    else if (loop.phase === 'waiting') { if (s.asking) go({ t: 'asked' }); else if (busySeen && !s.busy) finishSoon() }
    else if (loop.phase === 'speaking' && s.asking) go({ t: 'asked' })
    else if (loop.phase === 'asking' && !s.asking) { go({ t: 'answered' }); if (!s.busy) finishSoon() }
  }

  return {
    get: () => loop,
    stop: (why?: string) => go({ t: 'stop', why }),
    setMuted: (muted: boolean) => { mic?.setMuted?.(muted) },
    sendNow: () => { if (loop.phase === 'hearing') take?.finishNow?.() },
    async start() {
      go({ t: 'start' })
      misses = 0
      const mine = epoch
      let opened: Mic
      try { opened = await deps.open() } catch (error) { if (mine === epoch) go({ t: 'stop', why: `The microphone did not start: ${reason(error)}` }); return }
      if (mine !== epoch) { opened.release(); return }
      mic = opened
      session = deps.snap().sessionId
      unwatch = deps.watch(check)
      check()
      sync()
    },
    /** The microphone ended by itself. */
    lost: (why: string) => go({ t: 'stop', why })
  }
}

// ---- What the Listening menu remembers ----

/** `bargeIn` is on unless it was turned off, as Desktop's `voice.barge_in` is; so is `streamSpeech` (reading a reply while it is written:
 *  Desktop's conversation always does, its Read aloud reads each finished message). */
export interface Prefs { readAloud: boolean; conversation: boolean; bargeIn: boolean; streamSpeech: boolean }
export function parsePrefs(raw: string | null): Prefs {
  try { const p = JSON.parse(raw ?? '{}'); return { readAloud: p?.readAloud === true, conversation: p?.conversation === true, bargeIn: p?.bargeIn !== false, streamSpeech: p?.streamSpeech !== false } } catch { return { readAloud: false, conversation: false, bargeIn: true, streamSpeech: true } }
}
