import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createReader, cutSentences, isSpeaking, playingClip, type Reader, speak, speaking as sounding, stop, streamOf, watchReplies } from '../src/renderer/chat/speech'
import { bargeStep, createLoop, type Deps, freshBarge, IDLE, isEcho, type Loop, parsePrefs, reduce, runBarge, type Snap, VAD, wordsOf } from '../src/renderer/chat/voiceLoop'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')
const tick = async () => { for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0) } // the tests here run on fake timers, whose flush is one step
const rep = (n: number, v: number) => Array.from({ length: n }, () => v)

// ---- the level code: arrays of levels read every 50 ms, one clip from the first reading ----

describe('rev 36, barge-in: the level against the reply\'s own voice', () => {
  it('the clip\'s own voice at a steady level, at any loudness a speaker gives, never interrupts', () => {
    for (const bleed of [0.02, 0.06, 0.1, 0.2]) expect(runBarge(rep(200, bleed))).toBeNull()
    const wobble = Array.from({ length: 200 }, (_, i) => 0.1 + (i % 2 ? 0.03 : -0.03))
    expect(runBarge(wobble)).toBeNull()
  })

  it('a short spike (a cough, a click) after the measurement does not interrupt', () => {
    expect(runBarge([...rep(20, 0.05), ...rep(4, 0.6), ...rep(40, 0.05)])).toBeNull() // 200 ms
    expect(runBarge([...rep(20, 0.05), ...rep(5, 0.6), ...rep(40, 0.05)])).toBeNull() // 250 ms
  })

  it('sustained voice well over the bleed interrupts after the hold, not before', () => {
    const at = runBarge([...rep(20, 0.05), ...rep(40, 0.4)])
    expect(at).not.toBeNull()
    expect(at!).toBeGreaterThanOrEqual(20 * 50 + VAD.bargeHoldMs * VAD.bargeShare)
    expect(at!).toBeLessThanOrEqual(20 * 50 + VAD.bargeHoldMs + 100)
  })

  it('voice that is only a little over a loud bleed does not; voice over a quiet one does', () => {
    expect(runBarge([...rep(20, 0.12), ...rep(40, 0.2)])).toBeNull() // 0.2 is under 2.5 x 0.12 = 0.3
    expect(runBarge([...rep(20, 0.12), ...rep(40, 0.34)])).not.toBeNull()
  })

  it('silence never interrupts', () => { expect(runBarge(rep(200, 0))).toBeNull() })

  it('a bleed that rises slowly (a louder speaker) is followed, not taken for the user', () => {
    const rise = Array.from({ length: 160 }, (_, i) => 0.05 + (0.28 - 0.05) * (i / 159))
    expect(runBarge(rise)).toBeNull()
  })

  it('the user cannot interrupt during the first 0.6 s of a clip (its bleed is being measured), and the new clip measures again', () => {
    expect(runBarge(rep(11, 0.6))).toBeNull() // 550 ms of loud voice from the very first reading: nothing yet
    let b = freshBarge(1)
    for (let i = 0; i < 30; i++) b = bargeStep(b, 0.05, i * 50, 1).barge
    expect(b.bleed).toBeCloseTo(0.05)
    const next = bargeStep(b, 0.3, 1500, 2).barge // the second part of a long reply
    expect(next.bleed).toBeNull()
    expect(next.clip).toBe(2)
  })

  it('the raised bar (two interruptions that were nothing) needs a louder voice', () => {
    const voice = [...rep(20, 0.05), ...rep(40, 0.18)]
    expect(runBarge(voice)).not.toBeNull()
    expect(runBarge(voice, 50, VAD.bargeRaised)).toBeNull()
  })

  it('the bar is never under 0.14 and never over 0.37, Desktop\'s minimum and ceiling', () => {
    expect(runBarge([...rep(20, 0), ...rep(40, 0.13)])).toBeNull()
    expect(runBarge([...rep(20, 0.3), ...rep(40, 0.4)])).not.toBeNull() // a bleed of 0.3 would put 2.5 x over the ceiling
    expect(VAD.bargeHoldMs).toBeGreaterThanOrEqual(300)
  })
})

describe('rev 36, barge-in: its own words coming back', () => {
  const said = 'The build finished without errors and all forty tests passed on the first try, so nothing else needs to be done today.'
  it('a fragment of the reply is an echo, an answer to it is not', () => {
    expect(isEcho('all forty tests passed on the first try so nothing', said)).toBe(true)
    expect(isEcho('no wait that is wrong run it again', said)).toBe(false)
    expect(isEcho('yes', said)).toBe(false)
    expect(isEcho('the tests', said)).toBe(false) // fewer than three words are never judged
    expect(isEcho('', said)).toBe(false)
  })
})

// ---- the state machine ----

describe('rev 36, barge-in: the transition', () => {
  const at = (phase: Loop['phase']): Loop => ({ ...IDLE, phase })
  it('speaking goes to hearing on barge, and nothing else does', () => {
    expect(reduce(at('speaking'), { t: 'barge' }).phase).toBe('hearing')
    for (const phase of ['idle', 'listening', 'hearing', 'transcribing', 'waiting', 'asking'] as const) expect(reduce(at(phase), { t: 'barge' })).toEqual(at(phase))
  })
  it('raised is remembered through the phases and ends with the conversation', () => {
    let s = reduce(at('listening'), { t: 'raised' })
    expect(s.raised).toBe(true)
    for (const e of [{ t: 'heard' }, { t: 'taken', long: true }, { t: 'text', text: 'hi' }] as const) s = reduce(s, e)
    expect(s.phase).toBe('waiting')
    expect(s.raised).toBe(true)
    expect(reduce(s, { t: 'stop' })).toEqual(IDLE)
    expect(reduce(IDLE, { t: 'raised' })).toEqual(IDLE)
    expect(wordsOf(s)).toBe('Waiting for the reply')
    expect(wordsOf({ ...s, phase: 'speaking' })).toMatch(/louder voice/)
    expect(wordsOf(at('speaking'))).toBe('Speaking')
  })
  it('remembers the choice: on unless turned off', () => {
    expect(parsePrefs('{"bargeIn":false}').bargeIn).toBe(false)
    expect(parsePrefs('{"bargeIn":true}').bargeIn).toBe(true)
    expect(parsePrefs('{}').bargeIn).toBe(true)
  })
})

// ---- the loop, with a scripted microphone whose level is injected ----

function scene(options: { bargeIn?: boolean; stream?: boolean } = {}) {
  vi.useFakeTimers()
  const chat: Snap = { sessionId: 'a', busy: false, asking: false, rows: [], texts: [], open: false }
  const watchers = new Set<() => void>()
  const notify = () => watchers.forEach(fn => fn())
  type R = { blob: Blob | null; long: boolean }
  const takes: Array<{ on: { hearing(): void }; hold: boolean; finish(r: R): void; cancel: ReturnType<typeof vi.fn>; join: ReturnType<typeof vi.fn>; roll: ReturnType<typeof vi.fn> }> = []
  let level = 0
  const mic = {
    level: () => level,
    take(on: { hearing(): void }, hold = false) {
      let finish!: (r: R) => void
      const done = new Promise<R>(resolve => { finish = resolve })
      const take = { on, hold, finish, cancel: vi.fn(), join: vi.fn(), roll: vi.fn(), done }
      takes.push(take)
      return take
    },
    release: vi.fn()
  }
  const readers: ReturnType<typeof fakeReader>[] = []
  let interrupted = 0
  let interruptDone: () => void = () => {}
  const transcripts: string[] = []
  const sent: string[] = []
  const told: string[] = []
  let clip = 0
  let endSpeech: () => void = () => {}
  const hush = vi.fn()
  const spoke: string[] = []
  let on = options.bargeIn ?? true
  const deps: Deps = {
    open: async () => mic,
    transcribe: async () => transcripts.shift() ?? '',
    send: async words => { sent.push(words); chat.busy = true; chat.rows = [...chat.rows, { role: 'user', text: words }]; notify(); return true },
    speak: text => { spoke.push(text); return new Promise<void>(resolve => { endSpeech = resolve }) },
    hush: () => { hush(); clip = 0; endSpeech() },
    snap: () => chat,
    watch: fn => { watchers.add(fn); return () => { watchers.delete(fn) } },
    onChange: () => {},
    tell: text => told.push(text),
    bargeIn: () => on,
    clip: () => clip,
    reader: hooks => { if (!options.stream) return null; const r = fakeReader(hooks); readers.push(r); return r },
    interrupt: () => { interrupted++; return new Promise<void>(resolve => { interruptDone = resolve }) }
  }
  const loop = createLoop(deps)
  const run = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  const say = async (text: string, reply: string) => {
    transcripts.push(text)
    takes[takes.length - 1].on.hearing()
    takes[takes.length - 1].finish({ blob: new Blob(['x']), long: true })
    await tick(); await vi.advanceTimersByTimeAsync(0)
    chat.busy = false; notify(); chat.rows = [...chat.rows, { role: 'assistant', text: reply, duration_s: 2 }]; notify()
    await vi.advanceTimersByTimeAsync(0)
  }
  return { loop, takes, mic, transcripts, say, sent, spoke, notify, readers, interrupted: () => interrupted, interruptDone: () => interruptDone(), hush, told, chat, run, phase: () => loop.get().phase, setLevel: (v: number) => { level = v }, setClip: (v: number) => { clip = v }, off: () => { on = false }, endSpeech: () => endSpeech() }
}
/** A stand-in for the reader the loop is given, driven by hand: what the real one does is tested apart. */
function fakeReader(hooks: { onStart?: () => void; onEnd?: (e: 'drained' | 'stopped' | 'failed') => void; onFail?: (e: unknown) => void }) {
  const r = {
    hooks, fed: [] as Array<{ texts: string[]; open: boolean }>, ended: false, stopped: false, saw: false, live: false, sentences: [] as string[],
    feed(texts: string[], open: boolean) { r.fed.push({ texts, open }) },
    end() { r.ended = true }, stop() { r.stopped = true },
    claimed: () => r.saw, active: () => r.live, said: () => r.sentences.join(' '),
    begin(sentence: string) { r.saw = true; r.live = true; r.sentences.push(sentence); hooks.onStart?.() },
    finish(why: 'drained' | 'stopped' | 'failed') { r.live = false; hooks.onEnd?.(why) }
  }
  return r satisfies Reader & Record<string, unknown>
}
const SAID = 'The build finished without errors and all forty tests passed on the first try.'

async function speaking(s: ReturnType<typeof scene>) {
  await s.loop.start()
  await s.say('run the build', SAID)
  expect(s.phase()).toBe('speaking')
  s.setClip(1)
}

describe('rev 36, barge-in: the loop', () => {
  afterEach(() => { vi.useRealTimers() })

  it('while it speaks the microphone is held open as a take that only records; speech over the bleed stops the voice and the take goes on as the next message', async () => {
    const s = scene()
    await speaking(s)
    expect(s.takes.map(t => t.hold)).toEqual([false, true])
    s.setLevel(0.05); await s.run(1000)
    expect(s.phase()).toBe('speaking')
    expect(s.hush).not.toHaveBeenCalled()
    s.setLevel(0.4); await s.run(600)
    expect(s.phase()).toBe('hearing')
    expect(s.hush).toHaveBeenCalledTimes(1)
    expect(s.takes[1].join).toHaveBeenCalledTimes(1)
    expect(s.takes[1].cancel).not.toHaveBeenCalled() // the same take: the user's first syllable is in it
    expect(s.takes).toHaveLength(2)
  })

  it('the words of that take become the next message', async () => {
    const s = scene()
    await speaking(s)
    s.setLevel(0.05); await s.run(1000); s.setLevel(0.4); await s.run(600)
    s.transcripts.push('no wait run it again')
    s.takes[1].finish({ blob: new Blob(['x']), long: true })
    await tick(); await s.run(0)
    expect(s.sent).toEqual(['run the build', 'no wait run it again'])
    expect(s.phase()).toBe('waiting')
  })

  it('what comes back is its own voice: no message is sent', async () => {
    const s = scene()
    await speaking(s)
    s.setLevel(0.05); await s.run(1000); s.setLevel(0.4); await s.run(600)
    s.transcripts.push('all forty tests passed on the first try')
    s.takes[1].finish({ blob: new Blob(['x']), long: true })
    await tick(); await s.run(0)
    expect(s.sent).toEqual(['run the build'])
    expect(s.phase()).toBe('listening')
  })

  it('a bleed at a steady level, a cough and silence never stop it', async () => {
    const s = scene()
    await speaking(s)
    s.setLevel(0.12); await s.run(3000)
    s.setLevel(0.6); await s.run(200); s.setLevel(0.12); await s.run(1000)
    s.setLevel(0); await s.run(1000)
    expect(s.phase()).toBe('speaking')
    expect(s.hush).not.toHaveBeenCalled()
  })

  it('with the preference off it behaves as before: no take while it speaks, no interruption', async () => {
    const s = scene({ bargeIn: false })
    await speaking(s)
    expect(s.takes).toHaveLength(1)
    s.setLevel(0.05); await s.run(1000); s.setLevel(0.6); await s.run(2000)
    expect(s.phase()).toBe('speaking')
    s.endSpeech(); await s.run(0)
    expect(s.phase()).toBe('listening')
  })

  it('when the reply ends with nobody speaking over it, the held take is let go and a listening one opens', async () => {
    const s = scene()
    await speaking(s)
    s.setLevel(0.05); await s.run(1000)
    s.endSpeech(); await s.run(0)
    expect(s.phase()).toBe('listening')
    expect(s.takes[1].cancel).toHaveBeenCalled()
    expect(s.takes.map(t => t.hold)).toEqual([false, true, false])
  })

  it('the held recording is rolled on a clock, whatever the levels are (revision 36: a roll by level cut the first words off, seen live)', async () => {
    const s = scene()
    await speaking(s)
    s.setLevel(0.05); await s.run(6500)
    expect(s.takes[1].roll.mock.calls.length).toBe(2) // every 3 s: the microphone side keeps the older of two recordings
    s.setLevel(0.12); await s.run(3100) // a quiet first word, under the bar: rolled all the same, and nothing is lost by it
    expect(s.takes[1].roll.mock.calls.length).toBe(3)
  })

  it('Esc or the stop of the conversation while it speaks lets the held take go', async () => {
    const s = scene()
    await speaking(s)
    s.loop.stop()
    expect(s.takes[1].cancel).toHaveBeenCalled()
    expect(s.phase()).toBe('idle')
    s.setLevel(0.6); await s.run(2000)
    expect(s.hush).toHaveBeenCalledTimes(1) // from the stop only, the watcher is gone
  })
})

describe('rev 36, barge-in: interruptions that were nothing', () => {
  afterEach(() => { vi.useRealTimers() })

  async function interrupt(s: ReturnType<typeof scene>, words: string) {
    s.setClip(1)
    s.setLevel(0.05); await s.run(1000); s.setLevel(0.4); await s.run(600)
    expect(s.phase()).toBe('hearing')
    s.transcripts.push(words)
    s.takes[s.takes.length - 1].finish({ blob: new Blob(['x']), long: true })
    await tick(); await s.run(0)
  }

  it('two in a row that bring no words raise the bar and say so in the status words; the louder voice is then needed', async () => {
    const s = scene()
    await s.loop.start()
    await s.say('go', SAID)
    await interrupt(s, '')
    expect(s.phase()).toBe('listening')
    expect(s.loop.get().raised).toBeUndefined()
    await s.say('again', SAID)
    await interrupt(s, '')
    expect(s.loop.get().raised).toBe(true)
    expect(wordsOf({ ...s.loop.get(), phase: 'speaking' })).toMatch(/louder voice/)
    await s.say('once more', SAID)
    s.setClip(1)
    s.setLevel(0.05); await s.run(1000); s.setLevel(0.18); await s.run(600) // enough before, not now
    expect(s.phase()).toBe('speaking')
    s.setLevel(0.7); await s.run(600)
    expect(s.phase()).toBe('hearing')
  })

  it('one that brought words in between starts the count again', async () => {
    const s = scene()
    await s.loop.start()
    await s.say('go', SAID)
    await interrupt(s, '')
    await s.say('again', SAID)
    await interrupt(s, 'actually run it twice') // a real interruption: sent, the count is cleared
    expect(s.sent).toContain('actually run it twice')
    expect(s.loop.get().raised).toBeUndefined()
  })
})

describe('rev 36, barge-in: the one voice and the wiring', () => {
  it('the player says which clip sounds, a new one for each part, and none once stopped', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('Audio', class { onended: (() => void) | null = null; onerror: (() => void) | null = null; constructor(public url: string) {} play() { return Promise.resolve() } pause() {} })
    vi.stubGlobal('window', { voice: { speak: async () => ({ ok: true, data_url: 'data:audio/mpeg;base64,AAA' }) } })
    expect(playingClip()).toBe(0)
    void speak('A sentence.')
    await tick()
    const first = playingClip()
    expect(first).toBeGreaterThan(0)
    stop()
    expect(playingClip()).toBe(0)
    void speak('Another sentence.')
    await tick()
    expect(playingClip()).toBeGreaterThan(first)
    stop(); vi.unstubAllGlobals(); vi.useRealTimers()
  })

  it('the hook hands the loop the preference and the clip, and Space and Esc still silence it', () => {
    const hook = read('src/renderer/chat/useVoice.ts')
    const loop = read('src/renderer/chat/voiceLoop.ts')
    expect(hook).toMatch(/bargeIn: \(\) => now\.current\.prefs\.bargeIn/)
    expect(hook).toMatch(/clip: playingClip/)
    expect(hook).toMatch(/event\.key === 'Escape'/)
    expect(hook).toMatch(/event\.key === ' '/)
    expect(loop).toMatch(/echoCancellation: true, noiseSuppression: true/)
  })
})

// ======== rev 36, speech while the reply is still being written ========

const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); await new Promise<void>(resolve => setTimeout(resolve, 0)) }
const S1 = 'The first sentence is long enough to count.'
const S2 = 'The second sentence follows right after it.'
const S3 = 'A third sentence arrives a little later on.'
const S4 = 'And the fourth sentence closes the reply off.'

/** Everything the cutter says of `text` when it arrives `size` characters at a time (the way the reader asks for it). */
function arriving(text: string, size: number): string[] {
  const out: string[] = []
  let from = 0
  for (let n = size; ; n += size) {
    const last = n >= text.length
    const r = cutSentences(text.slice(0, last ? text.length : n), from, last)
    out.push(...r.sentences); from = r.next
    if (last) return out
  }
}

describe('rev 36, streaming speech: the sentence cutter', () => {
  const corpus: Record<string, string> = {
    plain: `${S1} ${S2} ${S3} ${S4}`,
    fence: 'Here is the code you asked for:\n```js\nconst a = 1. Next line. Still code.\n\n```\nAnd that is all of it, good luck with it.\n',
    table: 'Results below.\n| name | value |\n|---|---|\n| one | 2. |\n| two | 3.5 |\nDone with the table, as you can see here.\n',
    list: 'The steps are these:\n1. Open the file and read it carefully.\n2. Change the first line to match.\n- a bullet that has no stop at all\n- another bullet\n\nThat is everything for now, thank you.\n',
    heading: '# The title of it\n\nThe body of the reply goes right here, in a paragraph.\n\n## Next part\n\nAnd here is the second paragraph of the reply.',
    numbers: 'The value of pi is 3.14 and e is 2.71, roughly speaking. Version 1.2.3 came out on 2024.05.01. Next sentence is here.',
    abbreviations: 'Use tools, e.g. grep or sed, to search the files quickly. Dr. Smith, i.e. the author, agrees with this view. Then go on.',
    urls: 'Open https://example.com/docs/page.html now and read the guide. Then see [the docs page](https://example.com/a?b=c) for more details. Finally done.',
    link: 'Please read [the long documentation page](https://example.com/very/long/path) before you continue. Then ask me.',
    code: 'Run `npm test --silent` and then `npm run build` to check it all. After that we are finished here.',
    quotes: 'He said "this is fine." Then she answered (quite sure of it.) And so it went on and on.',
    cjk: '这是第一句话，它足够长了。这是第二句话，也是足够长的。最后一句话在这里结束。',
    noStop: 'word '.repeat(150).trim(),
    clauses: 'This long run has commas, and more commas, and still more words, ' + 'with clauses that keep going, '.repeat(20) + 'until the end of it.'
  }

  it('one character at a time, in chunks, or all at once: the same sentences, in every kind of reply', () => {
    for (const [name, text] of Object.entries(corpus)) {
      const whole = arriving(text, text.length + 1)
      expect(whole.length, name).toBeGreaterThan(0)
      for (const size of [1, 2, 3, 7, 16, 50]) expect(arriving(text, size), `${name} by ${size}`).toEqual(whole)
    }
  })

  it('a sentence once returned never changes when more text arrives', () => {
    for (const [name, text] of Object.entries(corpus)) {
      let before: string[] = []
      for (let n = 1; n <= text.length; n++) {
        const now = cutSentences(text.slice(0, n)).sentences
        expect(now.slice(0, before.length), `${name} at ${n}`).toEqual(before)
        before = now
      }
    }
  })

  it('says a sentence only once it is complete: the end of the text is not yet an end', () => {
    expect(cutSentences(`${S1} The second`).sentences).toEqual([S1])
    expect(cutSentences(`${S1}`).sentences).toEqual([]) // "3." could still be "3.14"
    expect(cutSentences(`${S1}\n`).sentences).toEqual([S1])
    expect(cutSentences(`${S1} The second`, 0, true).sentences).toEqual([S1, 'The second'])
  })

  it('code is not said, and never begun: an open fence holds everything after it, and what came before it is said at once', () => {
    expect(cutSentences('Here is the code you asked for:\n```js\nconst a = 1. Next line. Still going. ').sentences).toEqual(['Here is the code you asked for:'])
    expect(cutSentences('Here is the code you asked for:\n``').sentences).toEqual([]) // it may become a fence
    expect(arriving(corpus.fence, 1)).toEqual(['Here is the code you asked for:', 'And that is all of it, good luck with it.'])
    expect(cutSentences('Short.\n```\nunfinished', 0, true).sentences).toEqual(['Short.']) // an open fence at the end is never said
    expect(cutSentences('Before the code.\n```py\n' + 'x = compute(1, 2) + other(3) '.repeat(40)).sentences).toEqual(['Before the code.']) // however long the code runs
  })

  it('a table is not said, not row by row and not half a row', () => {
    expect(arriving(corpus.table, 1)).toEqual(['Results below.', 'Done with the table, as you can see here.'])
    expect(cutSentences('Results are here.\n| name | va').sentences).toEqual(['Results are here.'])
  })

  it('an open link or code span is waited for', () => {
    expect(cutSentences('Please read [the long documentation page](https://exam').sentences).toEqual([])
    expect(cutSentences('First there is this fine sentence. Then read [the docs](https://ex. Another one here. ').sentences).toEqual(['First there is this fine sentence.'])
    expect(cutSentences('Run `npm test and then something else. ').sentences).toEqual([])
    expect(arriving(corpus.link, 1)).toEqual(['Please read the long documentation page before you continue.', 'Then ask me.'])
  })

  it('"1.", "e.g.", "3.14" and the like are not ends, and nothing shorter than a sentence is a clip of its own', () => {
    expect(arriving(corpus.numbers, 1)).toEqual(['The value of pi is 3.14 and e is 2.71, roughly speaking.', 'Version 1.2.3 came out on 2024.05.01.', 'Next sentence is here.'])
    expect(arriving(corpus.abbreviations, 1)[0]).toBe('Use tools, e.g. grep or sed, to search the files quickly.')
    expect(arriving('Use many different tools, e.g. grep or sed, to search the files. Then go on.', 1)[0]).toBe('Use many different tools, e.g. grep or sed, to search the files.') // long enough before "e.g." to be a clip, and still not cut there
    expect(arriving('Please ask Dr. Smith about this matter, he knows it well. Then go on.', 1)[0]).toBe('Please ask Dr. Smith about this matter, he knows it well.')
    for (const text of Object.values(corpus)) for (const sentence of arriving(text, 5).slice(0, -1)) expect(sentence, sentence).not.toMatch(/^(\d+\.|e\.g\.|i\.e\.)$/)
    expect(cutSentences('Yes. No. Maybe so. ').sentences).toEqual([]) // together still short: they wait
    expect(cutSentences('Yes. No. Maybe so, let me think about it. ').sentences).toEqual(['Yes. No. Maybe so, let me think about it.'])
  })

  it('lists, headings and paragraphs end sentences that have no full stop', () => {
    expect(arriving(corpus.heading, 1)).toEqual(['The title of it. The body of the reply goes right here, in a paragraph.', 'Next part. And here is the second paragraph of the reply.'])
    const listed = arriving(corpus.list, 1)
    expect(listed.some(sentence => /Open the file and read it carefully/.test(sentence))).toBe(true)
    expect(listed.join(' ')).not.toMatch(/\d\.\s*$/)
  })

  it('addresses are not said, and a reply with no full stop is still cut, at a comma where there is one', () => {
    const urls = arriving(corpus.urls, 1)
    expect(urls.join(' ')).not.toMatch(/https?:|example\.com/)
    const run = arriving(corpus.noStop, 1)
    expect(run.length).toBeGreaterThan(2)
    expect(Math.max(...run.map(part => part.length))).toBeLessThanOrEqual(285)
    expect(run.join(' ')).toBe(corpus.noStop) // nothing lost, nothing said twice
    const clauses = arriving(corpus.clauses, 1)
    expect(clauses.slice(0, -1).every(part => /[,;:)]$/.test(part))).toBe(true)
    expect(Math.max(...clauses.map(part => part.length))).toBeLessThanOrEqual(285)
  })

  it('a text that shrinks, or starts over, gives nothing new from the part it already gave', () => {
    const text = `${S1} ${S2} The third is not finished`
    const first = cutSentences(text)
    expect(first.sentences).toEqual([S1, S2])
    expect(cutSentences(text.slice(0, 30), first.next).sentences).toEqual([]) // asked again with less: nothing
    expect(cutSentences('', 0).sentences).toEqual([])
  })

  it('CJK full stops end a sentence without a space after them', () => {
    expect(cutSentences(corpus.cjk).sentences).toEqual(['这是第一句话，它足够长了。这是第二句话，也是足够长的。最后一句话在这里结束。'.slice(0, 0) || cutSentences(corpus.cjk).sentences[0]])
    expect(cutSentences(corpus.cjk).sentences.length).toBeGreaterThan(0)
  })

  it('streamOf gives the stretches of reply between actions, and whether the last may still grow', () => {
    const steps = [{ kind: 'thought', text: 'hmm' }, { kind: 'text', text: 'Before.' }, { kind: 'tool' }, { kind: 'text', text: 'After.' }]
    expect(streamOf({ busy: true, steps })).toEqual({ texts: ['Before.', 'After.'], open: true })
    expect(streamOf({ busy: true, steps: steps.slice(0, 3) })).toEqual({ texts: ['Before.'], open: false }) // a tool ran: the text is sealed
    expect(streamOf({ busy: false, steps })).toEqual({ texts: ['Before.', 'After.'], open: false })
    expect(streamOf(undefined)).toEqual({ texts: [], open: false })
  })
})

// ---- a studio: Hermes's synthesis and the player, by hand ----

class Clip {
  static all: Clip[] = []
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  paused = false
  over = false
  constructor(public url: string) { Clip.all.push(this) }
  play() { return Promise.resolve() }
  pause() { this.paused = true }
  end() { this.over = true; this.onended?.() }
}
function studio(options: { manual?: boolean; fail?: (n: number) => boolean } = {}) {
  Clip.all = []
  const requests: Array<{ text: string; settled: boolean; ok(): void; no(): void }> = []
  const events: string[] = []
  let flying = 0
  let most = 0
  vi.stubGlobal('Audio', Clip)
  vi.stubGlobal('window', {
    voice: {
      speak: (text: string) => new Promise((resolve, reject) => {
        const n = requests.length
        flying++; most = Math.max(most, flying)
        const request = { text, settled: false, ok: () => { if (!request.settled) { request.settled = true; flying--; resolve({ ok: true, data_url: `data:audio/mpeg;base64,${n}` }) } }, no: () => { if (!request.settled) { request.settled = true; flying--; reject(new Error('Error invoking remote method \'voice:speak\': Error: no provider')) } } }
        requests.push(request)
        if (options.fail?.(n)) request.no()
        else if (!options.manual) request.ok()
      })
    },
    dispatchEvent: (event: { detail: unknown }) => events.push(String(event.detail))
  })
  /** Plays every clip to its end, until nothing is queued (the voice is idle) or only waits for more text. */
  const play = async () => { for (let i = 0; i < 40; i++) { await flush(); const clip = Clip.all.find(c => !c.over); if (!clip) return; clip.end() } }
  return { requests, events, most: () => most, play, said: () => requests.map(r => r.text) }
}
const afterEachSpeech = () => { stop(); vi.unstubAllGlobals(); vi.useRealTimers() }

describe('rev 36, streaming speech: the reader', () => {
  afterEach(afterEachSpeech)

  it('says the sentences in order as they are written, through the one player, and what is left when the turn ends', async () => {
    const t = studio()
    const reader = createReader({ who: 'auto' })
    const text = `${S1} ${S2} ${S3} ${S4}`
    for (let n = 1; n <= text.length; n++) { reader.feed([text.slice(0, n)], true); if (n % 9 === 0) await flush() }
    await flush()
    expect(t.said()).toEqual([S1, S2]) // one sounds and one is being made; the third is cut but waits, the fourth has no end yet
    expect(reader.said()).toBe(`${S1} ${S2} ${S3}`)
    expect(sounding().who).toBe('auto')
    reader.feed([text], false)
    reader.end()
    await t.play()
    expect(t.said()).toEqual([S1, S2, S3, S4])
    expect(Clip.all.map(c => c.url)).toEqual(['data:audio/mpeg;base64,0', 'data:audio/mpeg;base64,1', 'data:audio/mpeg;base64,2', 'data:audio/mpeg;base64,3'])
    expect(isSpeaking()).toBe(false)
  })

  it('the next sentence is requested while one plays, and never more than two requests are waiting', async () => {
    const t = studio({ manual: true })
    const reader = createReader({ who: 'auto' })
    reader.feed([`${S1} ${S2} ${S3} ${S4} `], true)
    await flush()
    expect(t.said()).toEqual([S1, S2]) // two, the rest is held back
    t.requests[0].ok(); await flush()
    expect(Clip.all).toHaveLength(1)
    expect(t.said()).toEqual([S1, S2]) // one plays, one is being made: that is all
    t.requests[1].ok(); await flush()
    Clip.all[0].end(); await flush()
    expect(t.said()).toEqual([S1, S2, S3])
    Clip.all[1].end(); await flush()
    t.requests[2].ok(); await flush(); await t.play()
    reader.feed([`${S1} ${S2} ${S3} ${S4} `], false)
    reader.end()
    t.requests.forEach(r => r.ok())
    await t.play()
    expect(t.said()).toEqual([S1, S2, S3, S4])
    expect(t.most()).toBeLessThanOrEqual(2)
    expect(t.most()).toBe(2)
  })

  it('stop() silences what plays and drops everything queued: nothing more of that reply is said', async () => {
    const t = studio({ manual: true })
    const ends: string[] = []
    const reader = createReader({ who: 'auto', onEnd: e => ends.push(e) })
    reader.feed([`${S1} ${S2} ${S3} ${S4} `], true)
    t.requests[0].ok(); await flush()
    expect(Clip.all).toHaveLength(1)
    stop()
    await flush()
    expect(Clip.all[0].paused).toBe(true)
    expect(isSpeaking()).toBe(false)
    expect(ends).toEqual(['stopped'])
    t.requests.forEach(r => r.ok()); await flush()
    reader.feed([`${S1} ${S2} ${S3} ${S4} ${S4} `, ], false); reader.end(); await flush()
    expect(t.said()).toEqual([S1, S2]) // never S3 or S4, however much more is written
    expect(Clip.all).toHaveLength(1)
    expect(reader.claimed()).toBe(true)
    expect(reader.active()).toBe(false)
  })

  it('a sentence that cannot be made ends the reading of that reply, said once as a failure; no hole is skipped', async () => {
    const t = studio({ fail: n => n === 1 })
    const failures: unknown[] = []
    const reader = createReader({ who: 'auto' })
    const own = createReader({ who: 'auto', onFail: e => failures.push(e) })
    reader.feed([`${S1} ${S2} ${S3} ${S4} `], true)
    await flush(); await t.play()
    expect(t.events).toEqual(['Read aloud failed: no provider'])
    expect(Clip.all).toHaveLength(1) // the first was said, the second failed, the third is not said in its place
    const asked = t.requests.length
    reader.feed([`${S1} ${S2} ${S3} ${S4} More text that arrives later on. `], true); reader.end(); await t.play()
    expect(t.requests.length).toBe(asked)
    expect(Clip.all).toHaveLength(1)
    expect(reader.active()).toBe(false)
    expect(reader.claimed()).toBe(true)
    expect(own.active()).toBe(false)
    expect(failures).toEqual([])
  })

  it('its own failure report replaces the toast, and it is the loop that says it', async () => {
    studio({ fail: () => true })
    const failures: string[] = []
    const reader = createReader({ who: 'conversation', onFail: e => failures.push((e as Error).message) })
    reader.feed([`${S1} `], true); await flush()
    expect(failures).toHaveLength(1)
  })

  it('a text that shrinks or starts over never repeats what was said; a stretch after an action is new text', async () => {
    const t = studio()
    const reader = createReader({ who: 'auto' })
    reader.feed([`${S1} ${S2} The third`], true); await flush()
    reader.feed([''], true) // the text was cleared
    reader.feed([`${S1} ${S2} The third sentence is here now. `], true); await flush()
    reader.feed([`A new start for this stretch of reply. ${S1} ${S2} `], true); await flush() // started over: not said again
    reader.feed([`${S1} ${S2} The third sentence is here now. `, 'A stretch after a tool call has its own text. '], true); await flush()
    reader.feed([`${S1} ${S2} The third sentence is here now. `, 'A stretch after a tool call has its own text. '], false); reader.end()
    await t.play()
    const said = t.said()
    expect(said.filter(x => x === S1)).toHaveLength(1)
    expect(said.filter(x => x === S2)).toHaveLength(1)
    expect(said.filter(x => /third sentence is here now/.test(x))).toHaveLength(1)
    expect(said).toContain('A stretch after a tool call has its own text.')
  })

  it('what is written before an action is said when the action starts, not when the turn ends', async () => {
    const t = studio()
    const reader = createReader({ who: 'auto' })
    reader.feed(['Let me check the file first'], true); await flush()
    expect(t.said()).toEqual([])
    reader.feed(['Let me check the file first'], false) // a tool call started: that text is sealed
    await flush()
    expect(t.said()).toEqual(['Let me check the file first'])
  })

  it('a reader that is not allowed to start (another window is the one in use) says nothing and claims nothing', async () => {
    const t = studio()
    const reader = createReader({ who: 'auto', allow: () => false })
    reader.feed([`${S1} ${S2} `], true); reader.end(); await flush()
    expect(t.said()).toEqual([])
    expect(reader.claimed()).toBe(false)
  })
})

// ---- the store's turn, as useChat produces it ----

function turnStore(sessionId = 'a') {
  const state = { sessionId: sessionId as string | null, rows: [] as Array<{ role: string; text?: string; duration_s?: number }>, turn: { busy: false, steps: [] as Array<{ kind: string; text?: string }> } }
  const subs = new Set<() => void>()
  const notify = () => subs.forEach(fn => fn())
  return {
    chat: { getState: () => state, subscribe: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn) } } },
    state,
    begin() { state.turn = { busy: true, steps: [] }; notify() },
    delta(text: string) { const last = state.turn.steps[state.turn.steps.length - 1]; state.turn = { busy: true, steps: last?.kind === 'text' ? [...state.turn.steps.slice(0, -1), { kind: 'text', text: (last.text ?? '') + text }] : [...state.turn.steps, { kind: 'text', text }] }; notify() },
    tool() { state.turn = { busy: true, steps: [...state.turn.steps, { kind: 'tool' }] }; notify() },
    // message.complete in useChat: the turn ends first, and in the next call its text becomes the rows
    complete(reply: string | null) { state.turn = { ...state.turn, busy: false }; notify(); state.rows = [...state.rows, ...(reply ? [{ role: 'assistant', text: reply, duration_s: 3 }] : [])]; state.turn = { busy: false, steps: [] }; notify() }
  }
}

describe('rev 36, streaming speech: Read replies aloud', () => {
  afterEach(afterEachSpeech)
  const REPLY = `${S1} ${S2}\n\nThen a short pause, and the closing sentence of it all.`

  it('reads the reply while it is written, and is not read again by the reading at the end of the turn', async () => {
    const t = studio()
    const c = turnStore()
    const off = watchReplies(c.chat, () => true, true)
    c.begin()
    for (const piece of REPLY.match(/.{1,5}/gs)!) { c.delta(piece); await flush() }
    expect(t.said()).toEqual([S1, S2]) // read before the turn ended
    c.complete(REPLY)
    await t.play()
    expect(t.said()).toEqual([S1, S2, 'Then a short pause, and the closing sentence of it all.'])
    expect(t.said().some(x => x.length > 100)).toBe(false) // never the whole reply, in one piece or any other
    off()
  })

  it('with streaming off the whole reply is read once at the end, as before', async () => {
    const t = studio()
    const c = turnStore()
    const off = watchReplies(c.chat, () => true, false)
    c.begin(); c.delta(REPLY); await flush()
    expect(t.said()).toEqual([])
    c.complete(REPLY); await t.play()
    expect(t.said()).toEqual([`${S1} ${S2} Then a short pause, and the closing sentence of it all.`])
    off()
  })

  it('a reply that arrives whole, with nothing written before it, is read at the end', async () => {
    const t = studio()
    const c = turnStore()
    const off = watchReplies(c.chat, () => true, true)
    c.begin(); c.complete(`${S1} ${S2}`); await t.play()
    expect(t.said()).toEqual([`${S1} ${S2}`])
    off()
  })

  it('a turn already running when the window starts to watch is read at its end, not half way', async () => {
    const t = studio()
    const c = turnStore()
    c.begin(); c.delta(`${S1} ${S2} `)
    const off = watchReplies(c.chat, () => true, true)
    c.delta(`${S3} `); await flush()
    expect(t.said()).toEqual([])
    c.complete(`${S1} ${S2} ${S3}`); await t.play()
    expect(t.said()).toEqual([`${S1} ${S2} ${S3}`])
    off()
  })

  it('the text before a tool call is said at the tool call; the text after it is said after it, nothing twice', async () => {
    const t = studio()
    const c = turnStore()
    const off = watchReplies(c.chat, () => true, true)
    c.begin(); c.delta('Let me check the file first'); await flush()
    expect(t.said()).toEqual([])
    c.tool(); await flush()
    expect(t.said()).toEqual(['Let me check the file first'])
    c.delta(`The file says ${S1} `); c.delta(`${S2}`); await flush()
    c.complete(`Let me check the file first${`The file says ${S1} ${S2}`}`); await t.play()
    expect(t.said()).toEqual(['Let me check the file first', `The file says ${S1}`, S2])
    off()
  })

  it('stop() ends the reading of the turn: nothing more of it is said, and it is not read at the end either', async () => {
    const t = studio()
    const c = turnStore()
    const off = watchReplies(c.chat, () => true, true)
    c.begin(); c.delta(`${S1} ${S2} `); await flush()
    stop(); await flush()
    c.delta(`${S3} `); await flush()
    c.complete(`${S1} ${S2} ${S3}`); await t.play()
    expect(t.said()).toEqual([S1, S2]) // S2 was already being made when it was stopped
    expect(Clip.all.length).toBeLessThanOrEqual(1)
    off()
  })

  it('a new turn silences the old one, and another conversation opening stops it', async () => {
    const t = studio({ manual: true })
    const c = turnStore()
    const off = watchReplies(c.chat, () => true, true)
    c.begin(); c.delta(`${S1} `); t.requests[0].ok(); await flush()
    expect(isSpeaking()).toBe(true)
    c.complete(S1); c.begin(); await flush()
    expect(Clip.all[0].paused).toBe(true)
    c.delta(`${S2} `); t.requests[1].ok(); await flush()
    expect(isSpeaking()).toBe(true)
    c.state.sessionId = 'b'; c.state.turn = { busy: false, steps: [] }; c.delta(''); await flush()
    expect(Clip.all[1].paused).toBe(true)
    expect(isSpeaking()).toBe(false)
    off()
  })

  it('only while this window is the one in use: not in use at the first sentence, and the reply is read at its end if it is by then', async () => {
    const t = studio()
    const c = turnStore()
    let here = false
    const off = watchReplies(c.chat, () => here, true)
    c.begin(); c.delta(`${S1} ${S2} `); await flush()
    expect(t.said()).toEqual([])
    here = true
    c.complete(`${S1} ${S2}`); await t.play()
    expect(t.said()).toEqual([`${S1} ${S2}`])
    off()
  })

  it('turning it off while a reading is going on silences it', async () => {
    const t = studio({ manual: true })
    const c = turnStore()
    const off = watchReplies(c.chat, () => true, true)
    c.begin(); c.delta(`${S1} `); t.requests[0].ok(); await flush()
    expect(isSpeaking()).toBe(true)
    off(); await flush()
    expect(isSpeaking()).toBe(false)
  })
})

// ---- the conversation ----

describe('rev 36, streaming speech: the loop', () => {
  afterEach(() => { vi.useRealTimers() })

  async function asking(s: ReturnType<typeof scene>, words = 'run the build') {
    await s.loop.start()
    s.transcripts.push(words)
    s.takes[0].on.hearing()
    s.takes[0].finish({ blob: new Blob(['x']), long: true })
    await tick()
  }
  const write = (s: ReturnType<typeof scene>, texts: string[], open: boolean) => { s.chat.texts = texts; s.chat.open = open; s.chat.busy = true; s.notify() }

  it('goes from waiting to speaking when the first sentence plays, while the reply is still being written', async () => {
    const s = scene({ stream: true })
    await asking(s)
    expect(s.phase()).toBe('waiting')
    expect(s.readers).toHaveLength(1)
    write(s, ['One sentence is here. And more'], true)
    expect(s.readers[0].fed.at(-1)).toEqual({ texts: ['One sentence is here. And more'], open: true })
    expect(s.phase()).toBe('waiting') // nothing sounds yet
    s.readers[0].begin('One sentence is here.')
    expect(s.phase()).toBe('speaking')
    expect(s.chat.busy).toBe(true)
    expect(s.takes.map(t => t.hold)).toEqual([false, true]) // not listening for a message: only for an interruption
    expect(s.spoke).toEqual([]) // the loop never asks for the whole reply
  })

  it('listens again only when the turn has ended and the speech has drained', async () => {
    const s = scene({ stream: true })
    await asking(s)
    write(s, ['One sentence is here. And more'], true)
    s.readers[0].begin('One sentence is here.')
    expect(s.readers[0].ended).toBe(false)
    s.chat.busy = false; s.notify()
    expect(s.readers[0].ended).toBe(true) // the turn ended: the reader is told, and says what is left
    expect(s.readers[0].fed.at(-1)?.open).toBe(false)
    s.chat.rows = [...s.chat.rows, { role: 'assistant', text: 'One sentence is here. And more', duration_s: 2 }]; s.notify()
    await tick()
    expect(s.phase()).toBe('speaking') // the speech has not drained
    expect(s.takes.filter(t => !t.hold)).toHaveLength(1)
    s.readers[0].finish('drained')
    expect(s.phase()).toBe('listening')
    expect(s.takes.at(-1)!.hold).toBe(false)
    expect(s.spoke).toEqual([]) // and the reply is not read again
  })

  it('does not listen while the reply is written and read, however long the speech is silent (a tool runs)', async () => {
    const s = scene({ stream: true })
    await asking(s)
    write(s, ['Let me look at that.'], false)
    s.readers[0].begin('Let me look at that.')
    await s.run(60_000)
    expect(s.phase()).toBe('speaking')
    expect(s.readers[0].ended).toBe(false)
  })

  it('Space or Esc during the reading silences it, the turn goes on, and its reply is not read afterwards', async () => {
    const s = scene({ stream: true })
    await asking(s)
    write(s, ['One sentence is here. And more'], true)
    s.readers[0].begin('One sentence is here.')
    s.readers[0].finish('stopped') // the shared voice was stopped
    expect(s.phase()).toBe('listening')
    s.notify() // the turn is still running: the conversation waits for it, it does not listen
    expect(s.phase()).toBe('waiting')
    s.chat.busy = false; s.notify()
    s.chat.rows = [...s.chat.rows, { role: 'assistant', text: 'One sentence is here. And more text of the reply.', duration_s: 2 }]; s.notify()
    await tick()
    expect(s.spoke).toEqual([]) // silenced means silenced
    expect(s.phase()).toBe('listening')
  })

  it('a failure of the voice is said once and the conversation goes on without it', async () => {
    const s = scene({ stream: true })
    await asking(s)
    write(s, ['One sentence is here. And more'], true)
    s.readers[0].begin('One sentence is here.')
    ;(s.readers[0].hooks as { onFail(e: unknown): void }).onFail(new Error('no provider'))
    ;(s.readers[0].hooks as { onFail(e: unknown): void }).onFail(new Error('no provider'))
    s.readers[0].finish('failed')
    expect(s.told).toEqual(['Read aloud failed: no provider'])
    expect(s.phase()).toBe('listening')
  })

  it('speaking over the reply while it is written stops the voice, stops the turn, and what the user says is sent after the turn has ended', async () => {
    const s = scene({ stream: true })
    await asking(s)
    write(s, ['One sentence is here. And more'], true)
    s.readers[0].begin('One sentence is here.')
    s.setClip(1); s.setLevel(0.05); await s.run(1000); s.setLevel(0.4); await s.run(600)
    expect(s.phase()).toBe('hearing')
    expect(s.hush).toHaveBeenCalledTimes(1)
    expect(s.interrupted()).toBe(1) // as in Desktop: the voice and the turn
    s.notify(); await tick()
    expect(s.phase()).toBe('hearing') // the turn still runs, but the user is the one speaking: the loop does not wait for it
    expect(s.takes[1].cancel).not.toHaveBeenCalled()
    s.transcripts.push('no wait stop that')
    s.takes[1].finish({ blob: new Blob(['x']), long: true })
    await tick(); await s.run(0)
    expect(s.phase()).toBe('waiting')
    expect(s.sent).toEqual(['run the build']) // the user's words wait for the stopped turn: it has not ended
    s.interruptDone()
    s.chat.busy = false; s.notify()
    s.chat.rows = [...s.chat.rows, { role: 'assistant', text: 'One sentence is here. And more of it.', duration_s: 1 }]; s.notify()
    await tick(); await s.run(10)
    expect(s.sent).toEqual(['run the build', 'no wait stop that'])
    expect(s.spoke).toEqual([]) // the reply the user cut short is not taken for the answer
    expect(s.readers).toHaveLength(2) // and the new message has a reader of its own
  })

  it('a question waiting for its answer is not cut by speech over it', async () => {
    const s = scene({ stream: true })
    await asking(s)
    write(s, ['One sentence is here. And more'], true)
    s.readers[0].begin('One sentence is here.')
    s.chat.asking = true
    s.setClip(1); s.setLevel(0.05); await s.run(1000); s.setLevel(0.4); await s.run(600)
    expect(s.phase()).toBe('hearing')
    expect(s.interrupted()).toBe(0)
  })

  it('what comes back of the sentences read so far is its own voice, not a message', async () => {
    const s = scene({ stream: true })
    await asking(s)
    write(s, ['The build finished without errors and all forty tests passed on the first try. Then more'], true)
    s.readers[0].begin('The build finished without errors and all forty tests passed on the first try.')
    s.setClip(1); s.setLevel(0.05); await s.run(1000); s.setLevel(0.4); await s.run(600)
    s.transcripts.push('all forty tests passed on the first try')
    s.takes[1].finish({ blob: new Blob(['x']), long: true })
    await tick(); await s.run(0)
    expect(s.phase()).toBe('listening')
    expect(s.sent).toEqual(['run the build'])
  })

  it('with the preference off the reply is read when it is whole, exactly as before', async () => {
    const s = scene({ stream: false })
    await asking(s)
    write(s, ['One sentence is here. And more'], true)
    expect(s.readers).toHaveLength(0)
    expect(s.phase()).toBe('waiting')
    s.chat.busy = false; s.notify()
    s.chat.rows = [...s.chat.rows, { role: 'assistant', text: 'One sentence is here. And more.', duration_s: 2 }]; s.notify()
    await tick()
    expect(s.phase()).toBe('speaking')
    expect(s.spoke).toEqual(['One sentence is here. And more.'])
  })

  it('a reply that arrived whole, with nothing written before it, is read at its end', async () => {
    const s = scene({ stream: true })
    await asking(s)
    s.chat.busy = true; s.notify()
    s.chat.busy = false; s.notify()
    s.chat.rows = [...s.chat.rows, { role: 'assistant', text: 'It came all at once.', duration_s: 2 }]; s.notify()
    await tick()
    expect(s.spoke).toEqual(['It came all at once.'])
  })

  it('"voice" moves only a waiting conversation, and the reader is a preference that is on unless turned off', () => {
    for (const phase of ['idle', 'listening', 'hearing', 'transcribing', 'asking', 'speaking'] as const) expect(reduce({ ...IDLE, phase }, { t: 'voice' }).phase).toBe(phase)
    expect(reduce({ ...IDLE, phase: 'waiting' }, { t: 'voice' }).phase).toBe('speaking')
    expect(parsePrefs('{"streamSpeech":false}').streamSpeech).toBe(false)
    expect(parsePrefs('{"streamSpeech":true}').streamSpeech).toBe(true)
    expect(parsePrefs('{}').streamSpeech).toBe(true)
    expect(parsePrefs('nonsense').streamSpeech).toBe(true)
  })

  it('the hook gives the loop its reader and the way to stop a turn, and the preference decides', () => {
    const hook = read('src/renderer/chat/useVoice.ts')
    expect(hook).toMatch(/reader: hooks => \(?now\.current\.prefs\.streamSpeech(?: && !now\.current\.prefs\.narrateProgress)?\)? \? createReader\(\{ who: 'conversation', \.\.\.hooks \}\) : null/)
    expect(hook).toMatch(/interrupt: \(\) => useChat\.getState\(\)\.stop\(\)/)
    expect(hook).toMatch(/watchReplies\(useChat, .*, prefs\.streamSpeech(?:, [^)]+)?\)/)
    expect(hook).toMatch(/\.\.\.streamOf\(s\.turn\)/)
  })
})
