import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chunks, fresh, isSpeaking, readAloud, speak, speakable, speaking, stop, watchReplies } from '../src/renderer/chat/speech'
import { createLoop, type Deps, freshVad, IDLE, levelOf, type Loop, parsePrefs, reduce, runVad, type Snap, vadStep } from '../src/renderer/chat/voiceLoop'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0))

// ---- the player ----

class FakeAudio {
  static all: FakeAudio[] = []
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  paused = false
  constructor(public url: string) { FakeAudio.all.push(this) }
  play() { return Promise.resolve() }
  pause() { this.paused = true }
  end() { this.onended?.() }
}
function room(answer: (text: string) => Promise<unknown> = async () => ({ ok: true, data_url: 'data:audio/mpeg;base64,AAA' })) {
  const said: string[] = []
  const events: Array<{ detail: unknown }> = []
  FakeAudio.all = []
  vi.stubGlobal('Audio', FakeAudio)
  vi.stubGlobal('window', { voice: { speak: (text: string) => { said.push(text); return answer(text) } }, dispatchEvent: (event: { detail: unknown }) => events.push(event) })
  return { said, events }
}
afterEach(() => { stop(); vi.unstubAllGlobals(); vi.useRealTimers() })

describe('rev 35, voice: the shared player', () => {
  it('says only what is read: no code, no addresses, no marks; links keep their words; delivered files are silent', () => {
    const text = 'Done.\n\n```js\nconst a = 1\n```\n\nSee [the docs](https://x.y/z) and `npm test` at https://example.com now. **Bold** 🎉\n\nMEDIA:/tmp/report.png\n\n- first\n- second'
    expect(speakable(text)).toBe('Done. See the docs and npm test at now. Bold first second')
    expect(speakable('```\nunfinished code')).toBe('')
  })

  it('cuts a long reply into parts at sentence ends, none longer than the limit, nothing lost', () => {
    const sentence = 'This is one sentence of some length. '
    const text = sentence.repeat(60).trim()
    const parts = chunks(text, 700)
    expect(parts.length).toBeGreaterThan(2)
    expect(Math.max(...parts.map(p => p.length))).toBeLessThanOrEqual(700)
    expect(parts.every(p => p.endsWith('.'))).toBe(true)
    expect(parts.join(' ')).toBe(text)
    expect(chunks('short', 700)).toEqual(['short'])
    expect(chunks('x'.repeat(1500), 700).join('')).toBe('x'.repeat(1500)) // no space to cut at: cut anyway
  })

  it('a new reading stops the old one: one voice at a time, and the old promise settles', async () => {
    room()
    const first = speak('First reply.', 'a')
    await tick()
    expect(speaking()).toEqual({ state: 'playing', who: 'a' })
    let firstDone = false
    void first.then(() => { firstDone = true })
    const second = speak('Second reply.', 'b')
    await tick()
    expect(firstDone).toBe(true)
    expect(FakeAudio.all.map(a => a.paused)).toEqual([true, false])
    expect(speaking().who).toBe('b')
    FakeAudio.all[1].end()
    await second
    expect(isSpeaking()).toBe(false)
  })

  it('stop() ends the reading, also while Hermes is still making the audio', async () => {
    let release: (v: unknown) => void = () => {}
    room(() => new Promise(resolve => { release = resolve }))
    const reading = speak('Slow reply.')
    await tick()
    expect(speaking().state).toBe('loading')
    stop()
    await reading
    release({ ok: true, data_url: 'data:audio/mpeg;base64,AAA' })
    await tick()
    expect(FakeAudio.all).toHaveLength(0) // the audio that arrived late is never played
    expect(isSpeaking()).toBe(false)
  })

  it('a long reply is made part by part, the next part while the one before it plays', async () => {
    const { said } = room()
    const reading = speak('A sentence that is long enough to count. '.repeat(40))
    await tick()
    expect(said).toHaveLength(2) // the first part plays, the second is already being made
    FakeAudio.all[0].end()
    await tick()
    expect(said).toHaveLength(3)
    stop()
    await reading
  })

  it('a failure rejects, and the automatic reading says it once until a reading works again', async () => {
    let fail = true
    const { events } = room(async () => { if (fail) throw new Error("Error invoking remote method 'voice:speak': Error: no TTS provider"); return { ok: true, data_url: 'data:audio/mpeg;base64,AAA' } })
    await expect(speak('Hello there.')).rejects.toThrow(/no TTS provider/)
    expect(isSpeaking()).toBe(false)
    await readAloud('One.', 'auto')
    await readAloud('Two.', 'auto')
    expect(events.map(e => e.detail)).toEqual(['Read aloud failed: no TTS provider'])
    fail = false
    const ok = readAloud('Three.', 'auto')
    await tick(); FakeAudio.all[0].end(); await ok
    fail = true
    await readAloud('Four.', 'auto')
    expect(events).toHaveLength(2)
  })
})

describe('rev 35, voice: reading replies aloud by itself', () => {
  const makeChat = (sessionId: string | null, rows: Array<Record<string, unknown>>) => {
    const state = { sessionId, rows: rows as never[] }
    const subs = new Set<() => void>()
    return { state, chat: { getState: () => state, subscribe: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn) } } }, push: (row: Record<string, unknown>) => { state.rows = [...state.rows, row] as never[]; subs.forEach(fn => fn()) }, open: (id: string, rows: Array<Record<string, unknown>>) => { state.sessionId = id; state.rows = rows as never[]; subs.forEach(fn => fn()) } }
  }
  const reply = (text: string) => ({ role: 'assistant', text, duration_s: 4 })

  it('reads the reply that ended a turn, and only once', async () => {
    const { said } = room()
    const c = makeChat('a', [reply('Old reply.')])
    watchReplies(c.chat, () => true)
    c.push({ role: 'user', text: 'hi' })
    c.push(reply('New reply.'))
    c.push({ role: 'notice', text: 'later' })
    await tick()
    expect(said).toEqual(['New reply.'])
  })

  it('never reads a conversation that was only opened, a stored row, or a turn when the window is not the one in use', async () => {
    const { said } = room()
    const c = makeChat('a', [])
    let here = false
    watchReplies(c.chat, () => here)
    c.open('b', [reply('Seen in another conversation.')])
    c.push({ role: 'assistant', text: 'A stored reply has no duration.' })
    c.push(reply('Ended while he was elsewhere.'))
    await tick()
    expect(said).toEqual([])
    here = true
    c.push(reply('Now it is read.'))
    await tick()
    expect(said).toEqual(['Now it is read.'])
  })

  it('fresh() marks what it has seen, so a row is a reply once', () => {
    const seen = new WeakSet<object>()
    const rows = [reply('One.')]
    expect(fresh(rows, seen)).toBe('One.')
    expect(fresh(rows, seen)).toBeNull()
  })
})

// ---- where speech starts and ends ----

const quiet = (n: number, level = 0.02) => Array.from({ length: n }, (_, i) => level + (i % 3) * 0.004)
const voice = (n: number) => Array.from({ length: n }, (_, i) => (i % 4 === 3 ? 0.18 : 0.3))
const names = (levels: number[]) => runVad(levels).map(e => e.event)

describe('rev 35, voice: the end of speech', () => {
  it('reads the level of the microphone on Desktop\'s scale', () => {
    expect(levelOf(new Uint8Array(1024).fill(128))).toBe(0)
    expect(levelOf(Uint8Array.from({ length: 1024 }, (_, i) => (i % 2 ? 170 : 86)))).toBe(1)
  })

  it('hears nothing in a room with only noise, however long', () => {
    expect(names(quiet(400))).toEqual([])
    expect(names(quiet(12).concat(quiet(400, 0.05)))).toEqual([]) // a loud room is its own floor
  })

  it('a blip of 100 ms is not even speech; a blip of 300 ms is speech that is too short to send', () => {
    expect(names([...quiet(12), 0.3, 0.3, ...quiet(40)])).toEqual([])
    expect(names([...quiet(12), ...Array(6).fill(0.3), ...quiet(40)])).toEqual(['start', 'short'])
  })

  it('a sentence then quiet ends 1.2 s after the last word, and is long enough to send', () => {
    const events = runVad([...quiet(12), ...voice(40), ...quiet(40)])
    expect(events.map(e => e.event)).toEqual(['start', 'end'])
    const lastWord = (12 + 40) * 50
    expect(events[1].at - lastWord).toBeGreaterThanOrEqual(1150)
    expect(events[1].at - lastWord).toBeLessThanOrEqual(1300)
  })

  it('a short pause inside a sentence does not end it; a long one does', () => {
    expect(names([...quiet(12), ...voice(20), ...quiet(12), ...voice(20), ...quiet(40)])).toEqual(['start', 'end']) // 0.6 s
    expect(names([...quiet(12), ...voice(20), ...quiet(30), ...voice(20), ...quiet(40)])).toEqual(['start', 'end', 'start', 'end']) // 1.5 s
  })

  it('a sentence that begins at once is not taken for the room\'s noise', () => {
    expect(names([...voice(12), ...voice(30), ...quiet(40)])).toEqual(['start', 'end'])
  })

  it('does not start before the first half second has been measured, and keeps the floor it measured', () => {
    expect(vadStep(freshVad(), 0.5, 0).event).toBeNull()
    expect(vadStep(freshVad(), 0.5, 200).event).toBeNull()
    const floor = runVad(quiet(12)) // nothing to hear
    expect(floor).toEqual([])
    let v = freshVad(0.01) // a later take of the same conversation: no calibration
    const out: Array<string | null> = []
    for (let i = 0; i < 4; i++) { const r = vadStep(v, 0.3, i * 50); v = r.vad; out.push(r.event) }
    expect(out).toEqual([null, null, null, 'start']) // the first reading has no time behind it; 120 ms of voice starts
  })
})

// ---- the state machine ----

const run = (events: Parameters<typeof reduce>[1][], from: Loop = IDLE) => events.reduce(reduce, from)

describe('rev 35, voice: the conversation states', () => {
  it('goes round: listening, hearing, transcribing, waiting, speaking, listening', () => {
    let s = IDLE
    const seen: string[] = []
    for (const e of [{ t: 'start' }, { t: 'heard' }, { t: 'taken', long: true }, { t: 'text', text: 'hello' }, { t: 'replied', speak: true }, { t: 'spoken' }] as const) { s = reduce(s, e); seen.push(s.phase) }
    expect(seen).toEqual(['listening', 'hearing', 'transcribing', 'waiting', 'speaking', 'listening'])
  })

  it('hears nothing while a reply runs, while it is spoken or while a question waits', () => {
    for (const phase of ['waiting', 'asking', 'speaking', 'transcribing'] as const) {
      const s: Loop = { phase, failures: 0, stopped: null }
      expect(reduce(s, { t: 'heard' }), phase).toBe(s)
    }
    expect(reduce({ ...IDLE, phase: 'waiting' }, { t: 'taken', long: true }).phase).toBe('waiting')
  })

  it('a take that was too short is dropped, and an empty transcription is never a message', () => {
    expect(run([{ t: 'start' }, { t: 'heard' }, { t: 'taken', long: false }]).phase).toBe('listening')
    expect(run([{ t: 'start' }, { t: 'heard' }, { t: 'taken', long: true }, { t: 'text', text: '  ' }]).phase).toBe('listening')
  })

  it('stops after two failed transcriptions in a row, and says why; one failure and a success do not', () => {
    const lost = run([{ t: 'start' }, { t: 'heard' }, { t: 'taken', long: true }, { t: 'failed', why: 'first' }])
    expect(lost).toMatchObject({ phase: 'listening', failures: 1 })
    const stopped = run([{ t: 'heard' }, { t: 'taken', long: true }, { t: 'failed', why: 'second' }], lost)
    expect(stopped).toEqual({ phase: 'idle', failures: 0, stopped: 'second' })
    const mended = run([{ t: 'heard' }, { t: 'taken', long: true }, { t: 'text', text: 'ok' }], lost)
    expect(mended.failures).toBe(0)
  })

  it('a question pauses it; the answer goes back to waiting; a reply from there is spoken', () => {
    const waiting = run([{ t: 'start' }, { t: 'heard' }, { t: 'taken', long: true }, { t: 'text', text: 'go' }])
    const asking = reduce(waiting, { t: 'asked' })
    expect(asking.phase).toBe('asking')
    expect(reduce(asking, { t: 'answered' }).phase).toBe('waiting')
    expect(reduce(waiting, { t: 'replied', speak: false }).phase).toBe('listening') // a turn with nothing to say
    expect(reduce(waiting, { t: 'unsent' }).phase).toBe('listening')
  })

  it('a reply that something else started is waited for, not talked over; stop ends it from anywhere', () => {
    expect(run([{ t: 'start' }, { t: 'busy' }]).phase).toBe('waiting')
    for (const phase of ['listening', 'hearing', 'transcribing', 'waiting', 'asking', 'speaking'] as const) expect(reduce({ phase, failures: 1, stopped: null }, { t: 'stop' })).toEqual(IDLE)
  })

  it('remembers its choices, and falls back to both off (interrupting by voice is on unless turned off, rev 36)', () => {
    expect(parsePrefs('{"readAloud":true,"conversation":false}')).toEqual({ readAloud: true, conversation: false, bargeIn: true, streamSpeech: true })
    expect(parsePrefs('nonsense')).toEqual({ readAloud: false, conversation: false, bargeIn: true, streamSpeech: true })
    expect(parsePrefs(null)).toEqual({ readAloud: false, conversation: false, bargeIn: true, streamSpeech: true })
  })
})

// ---- the loop, with a scripted microphone, transcriber and chat ----

function scene(options: { transcripts?: Array<string | Error>; open?: () => Promise<never>; refuse?: boolean } = {}) {
  const chat: Snap = { sessionId: 'a', busy: false, asking: false, rows: [] }
  const watchers = new Set<() => void>()
  const notify = () => watchers.forEach(fn => fn())
  const takes: Array<{ on: { hearing(): void }; finish(r: { blob: Blob | null; long: boolean }): void; cancel: ReturnType<typeof vi.fn> }> = []
  const release = vi.fn()
  const mic = {
    take(on: { hearing(): void }) {
      let finish!: (r: { blob: Blob | null; long: boolean }) => void
      const done = new Promise<{ blob: Blob | null; long: boolean }>(resolve => { finish = resolve })
      const take = { on, finish, cancel: vi.fn(), join: vi.fn(), roll: vi.fn(), done }
      takes.push(take)
      return take
    },
    level: () => 0,
    release
  }
  const transcripts = [...(options.transcripts ?? [])]
  const sent: string[] = []
  const spoken: string[] = []
  const told: string[] = []
  const changes: Loop[] = []
  let endSpeech: () => void = () => {}
  const hush = vi.fn()
  const deps: Deps = {
    open: options.open ?? (async () => mic),
    transcribe: async () => { const next = transcripts.shift() ?? ''; if (next instanceof Error) throw next; return next },
    // as the store does: the turn starts at once, with the message on screen
    send: async words => { if (options.refuse) return false; sent.push(words); chat.busy = true; chat.rows = [...chat.rows, { role: 'user', text: words }]; notify(); return true },
    speak: text => { spoken.push(text); return new Promise<void>(resolve => { endSpeech = resolve }) },
    hush,
    snap: () => chat,
    watch: fn => { watchers.add(fn); return () => { watchers.delete(fn) } },
    onChange: loop => changes.push(loop),
    tell: text => told.push(text)
  }
  const loop = createLoop(deps)
  const sentence = async (words: string | Error = 'hello') => {
    transcripts.push(words)
    const take = takes[takes.length - 1]
    take.on.hearing()
    take.finish({ blob: new Blob(['x']), long: true })
    await tick()
  }
  // The store ends the turn first and puts the reply in the rows in the next call.
  const endTurn = async (text: string | null) => {
    chat.busy = false; notify()
    if (text) { chat.rows = [...chat.rows, { role: 'assistant', text, duration_s: 3 }]; notify() }
    await tick()
  }
  return { loop, chat, notify, takes, release, sent, spoken, told, changes, hush, sentence, endTurn, endSpeech: () => endSpeech(), phase: () => loop.get().phase }
}

describe('rev 35, voice: the conversation loop', () => {
  it('listens, sends what it heard once, waits without opening the microphone, speaks the reply, then listens again', async () => {
    const s = scene()
    await s.loop.start()
    expect(s.phase()).toBe('listening')
    expect(s.takes).toHaveLength(1)
    await s.sentence('hello there')
    expect(s.sent).toEqual(['hello there'])
    expect(s.phase()).toBe('waiting')
    expect(s.takes).toHaveLength(1) // not listening while the reply runs
    s.notify(); s.notify()
    expect(s.sent).toHaveLength(1)
    await s.endTurn('The **answer** is `4`.')
    expect(s.phase()).toBe('speaking')
    expect(s.spoken).toEqual(['The answer is 4.'])
    expect(s.takes).toHaveLength(1) // not listening while it speaks
    s.endSpeech(); await tick()
    expect(s.phase()).toBe('listening')
    expect(s.takes).toHaveLength(2)
  })

  it('with a looping input the same sentence is sent again after the reply, never while one runs', async () => {
    const s = scene()
    await s.loop.start()
    await s.sentence('same words'); await s.endTurn('One.'); s.endSpeech(); await tick()
    await s.sentence('same words')
    expect(s.sent).toEqual(['same words', 'same words'])
    expect(s.phase()).toBe('waiting')
  })

  it('a turn with nothing to say goes straight back to listening', async () => {
    const s = scene()
    await s.loop.start()
    await s.sentence(); await s.endTurn(null)
    expect(s.phase()).toBe('listening')
    expect(s.spoken).toEqual([])
    expect(s.takes).toHaveLength(2)
  })

  it('an empty transcription sends nothing; a blip that was too short opens a new take', async () => {
    const s = scene()
    await s.loop.start()
    await s.sentence('')
    expect(s.sent).toEqual([])
    expect(s.phase()).toBe('listening')
    s.takes[1].on.hearing(); s.takes[1].finish({ blob: null, long: false }); await tick()
    expect(s.phase()).toBe('listening')
    expect(s.takes).toHaveLength(3)
  })

  it('two failed transcriptions in a row stop it, say why and let the microphone go', async () => {
    const s = scene()
    await s.loop.start()
    await s.sentence(new Error('no model'))
    expect(s.phase()).toBe('listening')
    await s.sentence(new Error('no model'))
    expect(s.phase()).toBe('idle')
    expect(s.loop.get().stopped).toMatch(/no model/)
    expect(s.release).toHaveBeenCalled()
  })

  it('stopping while it listens cancels the open take and lets the microphone go', async () => {
    const s = scene()
    await s.loop.start()
    s.takes[0].on.hearing()
    s.loop.stop()
    expect(s.takes[0].cancel).toHaveBeenCalled()
    expect(s.release).toHaveBeenCalled()
    expect(s.phase()).toBe('idle')
  })

  it('a question card pauses it and says so; the reply after the answer is spoken', async () => {
    const s = scene()
    await s.loop.start()
    await s.sentence()
    s.chat.asking = true; s.notify()
    expect(s.phase()).toBe('asking')
    expect(s.takes).toHaveLength(1)
    s.chat.asking = false; s.notify()
    expect(s.phase()).toBe('waiting')
    await s.endTurn('Answered.')
    expect(s.spoken).toEqual(['Answered.'])
  })

  it('a reply started by a typed message is waited for and spoken, and the microphone is let go of meanwhile', async () => {
    const s = scene()
    await s.loop.start()
    s.chat.busy = true; s.notify()
    expect(s.phase()).toBe('waiting')
    expect(s.takes[0].cancel).toHaveBeenCalled()
    await s.endTurn('To your typed message.')
    expect(s.spoken).toEqual(['To your typed message.'])
  })

  it('stops when another conversation is opened, and silences what it was speaking', async () => {
    const s = scene()
    await s.loop.start()
    await s.sentence(); await s.endTurn('Speaking now.')
    expect(s.phase()).toBe('speaking')
    s.chat.sessionId = 'b'; s.notify()
    expect(s.phase()).toBe('idle')
    expect(s.hush).toHaveBeenCalled()
    expect(s.told[0]).toMatch(/another conversation/)
    s.endSpeech(); await tick()
    expect(s.phase()).toBe('idle') // the old reading ending later changes nothing
  })

  it('a first message in a new conversation (the session is made by it) is not a switch', async () => {
    const s = scene()
    s.chat.sessionId = null
    await s.loop.start()
    await s.sentence()
    s.chat.sessionId = 'new'; s.notify()
    expect(s.phase()).toBe('waiting')
  })

  it('a microphone that cannot be opened or is lost stops it with the reason', async () => {
    const refused = scene({ open: () => Promise.reject(new Error('Permission denied')) })
    await refused.loop.start()
    expect(refused.phase()).toBe('idle')
    expect(refused.loop.get().stopped).toMatch(/did not start: Permission denied/)
    const s = scene()
    await s.loop.start()
    s.loop.lost('The microphone was lost.')
    expect(s.loop.get().stopped).toBe('The microphone was lost.')
    expect(s.release).toHaveBeenCalled()
  })

  it('a message that was not sent goes back to listening', async () => {
    const s = scene({ refuse: true })
    await s.loop.start()
    await s.sentence()
    expect(s.phase()).toBe('listening')
    expect(s.takes).toHaveLength(2)
  })
})

// ---- the wiring ----

describe('rev 35, voice: wiring', () => {
  const composer = read('src/renderer/chat/Composer.tsx')
  const hook = read('src/renderer/chat/useVoice.ts')
  const mic = read('src/renderer/chat/voiceLoop.ts')

  it('the Listening menu has the voice toggle and playback choices and a conversation uses the Composer\'s own submit', () => {
    expect(composer).toMatch(/Auto-read replies/)
    expect(composer).toMatch(/Voice listening/)
    expect(composer).toContain('useVoice(words => submit(words), setFailed, Boolean(pane))')
    expect(composer).toMatch(/const submit = \(said\?: unknown, voiceTurn = true\)/)
    expect(composer).toMatch(/typeof said === 'string' \? said : undefined/) // a click's event is never taken for spoken words
    expect(composer).toMatch(/if \(spoken === undefined\) setText\(''\)/) // what is typed stays while a spoken message goes
    expect(composer).toMatch(/aria-label="Stop reading aloud"/)
    expect(composer).toMatch(/talk\.prefs\.conversation \? \(\s*<ConversationButton talk=\{talk\} \/>/)
    expect(composer).toMatch(/<DictateButton dictation=\{dictation\}/)
    expect(composer).toMatch(/<PromptLibraryButton/)
  })

  it('dictation is as it was: its own recorder, the five-minute cap, words into the field unsent', () => {
    expect(composer).toMatch(/window\.setTimeout\((?:\(\) => )?stop(?:\(\))?, 300_000\)/)
    expect(composer).toMatch(/window\.voice\.transcribe\(audio, blob\.type\)/)
    expect(composer).not.toMatch(/voice\.record/)
  })

  it('remembers the choices under the one key; Esc and Space silence the voice; a conversation stops when it must', () => {
    expect(hook).toMatch(/hermes-workstation:v1:voice/)
    expect(hook).toMatch(/event\.key === 'Escape'/)
    expect(hook).toMatch(/event\.key === ' '/)
    expect(hook).toMatch(/here.*&& !live\.current/)
    expect(hook).toMatch(/set\(\{ conversation: false \}\)/)
  })

  it('the microphone is the system default with echo cancellation, records in the window and caps at five minutes', () => {
    expect(mic).toMatch(/echoCancellation: true, noiseSuppression: true/)
    expect(mic).toMatch(/maxMs: 300_000/)
    expect(mic).not.toMatch(/voice\.record/)
  })

  it('only the allowed channels are used', () => {
    for (const file of [hook, mic]) expect(file).not.toMatch(/window\.gw\.request/)
  })
})
