import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { leaveQuietWindow } from './quietWindow'
import { commitMessage } from '../src/main/project'
import { queueHeading } from '../src/renderer/chat/busySend'
import { applyPending, heldFor, keepHeld, type QueueEntry, waitsAtHermes } from '../src/renderer/chat/queue'
import { VAD } from '../src/renderer/chat/voiceLoop'
import { resetWatch } from '../src/renderer/sessions/watch'
import { isAllowedMethod, MAIN_METHODS, USED_METHODS } from '../src/shared/used-contract'

const read = (path: string) => readFileSync(path, 'utf8')
const ev = (type: string, payload: Record<string, unknown> = {}) => ({ type, session_id: 'a', payload }) as never
const entry = (id: string, more: Partial<QueueEntry> = {}): QueueEntry => ({ id, text: id, status: 'queued', canSteer: false, canReplace: false, local: true, ...more })

/** The chat store over a fake gateway and a real little localStorage: every request is recorded, answers come from `handlers`. */
async function chat(handlers: Record<string, (params: any) => unknown> = {}, stored: Record<string, string> = {}) {
  vi.resetModules()
  const calls: Array<{ method: string; params: any }> = []
  let sends = 0
  const base: Record<string, (params: any) => unknown> = {
    'session.transcript': () => ({ rows: [{ role: 'user', text: 'one', row_id: 3 }, { role: 'assistant', text: 'ok', row_id: 4 }] }),
    'session.resume': () => ({ subscription_id: 's', execution_generation: 3, revision: 5 }),
    'prompt.submit': () => { sends += 1; return sends === 1 ? { status: 'started', admission_id: 'adm0' } : { status: 'queued', admission_id: `adm${sends - 1}` } },
    'config.get': () => ({ key: 'busy', value: 'queue', scope: 'session' }),
    ...handlers
  }
  vi.stubGlobal('window', {
    gw: { request: async (method: string, params: any) => { calls.push({ method, params }); const h = base[method]; if (!h) return {}; return h(params) } },
    shell: { sessionCost: async () => null, sessionFigures: async () => null }, addEventListener: () => {}, dispatchEvent: () => true
  })
  vi.stubGlobal('localStorage', { getItem: (k: string) => stored[k] ?? null, setItem: (k: string, v: string) => { stored[k] = v }, removeItem: (k: string) => { delete stored[k] } })
  const { useChat } = await import('../src/renderer/chat/useChat')
  await useChat.getState().open('a')
  const of = (method: string) => calls.filter(c => c.method === method).map(c => c.params)
  return { useChat, of, calls, stored }
}
/** A reply runs and two messages of this window wait behind it, as Hermes lists them. */
async function waiting(handlers: Record<string, (params: any) => unknown> = {}, stored: Record<string, string> = {}) {
  const made = await chat(handlers, stored)
  const { useChat } = made
  await useChat.getState().send('first')
  useChat.getState().onEvent(ev('message.start'))
  await new Promise(r => setTimeout(r, 0))
  await useChat.getState().send('plum')
  await useChat.getState().send('fig')
  const [one, two] = useChat.getState().queue
  const list = (...rows: Array<[string, string, string]>) => ev('session.info', { pending: [{ admission_id: 'adm0', input_id: 'turn', status: 'started', text: 'first' }, ...rows.map(([admission_id, input_id, text]) => ({ admission_id, input_id, status: 'queued', text }))] })
  useChat.getState().onEvent(list(['adm1', one.id, 'plum'], ['adm2', two.id, 'fig']))
  return { ...made, one, two, list }
}
const brief = (queue: QueueEntry[]) => queue.map(e => `${e.text}:${e.status}${e.admissionId ? `:${e.admissionId}` : ''}`)

afterEach(() => { vi.unstubAllGlobals(); leaveQuietWindow(); resetWatch() })

describe('revision 36: Stop holds what waits (Hermes starts the next waiting message the moment a reply is stopped: seen live)', () => {
  it('takes the waiting messages of this window back first, then stops, and holds them in order', async () => {
    const { useChat, calls, stored } = await waiting()
    const before = calls.length
    await useChat.getState().stop()
    expect(calls.slice(before).map(c => c.method)).toEqual(['prompt.cancel', 'prompt.cancel', 'session.interrupt'])
    expect(calls.slice(before, before + 2).map(c => c.params.admission_id)).toEqual(['adm1', 'adm2'])
    expect(brief(useChat.getState().queue)).toEqual(['plum:held', 'fig:held'])
    // They exist nowhere else now, so they are written down for this conversation.
    expect(JSON.parse(stored['hermes-workstation:v1:held']).a.map((e: any) => e.text)).toEqual(['plum', 'fig'])
  })

  it("survives Hermes's lists arriving between the take-backs: the second message is not dropped", async () => {
    let made: Awaited<ReturnType<typeof waiting>>
    made = await waiting({ 'prompt.cancel': p => {
      // After the first take-back Hermes still names the second; after the second it names neither.
      const { useChat, two, list } = made
      useChat.getState().onEvent(p.admission_id === 'adm1' ? list(['adm2', two.id, 'fig']) : list())
      return {}
    } })
    await made.useChat.getState().stop()
    expect(brief(made.useChat.getState().queue)).toEqual(['plum:held', 'fig:held'])
  })

  it('a message that could not be taken back stays with Hermes, and the reply is still stopped', async () => {
    const { useChat, of } = await waiting({ 'prompt.cancel': p => { if (p.admission_id === 'adm2') throw new Error('admission_started'); return {} } })
    await useChat.getState().stop()
    expect(brief(useChat.getState().queue)).toEqual(['plum:held', 'fig:queued:adm2'])
    expect(of('session.interrupt')).toHaveLength(1)
  })

  it('a message queued from another window is left in Hermes\'s queue: what it carries is not known here', async () => {
    const { useChat, of, one } = await waiting()
    useChat.setState(s => ({ queue: s.queue.map(e => (e.id === one.id ? { ...e, local: false } : e)) }))
    await useChat.getState().stop()
    expect(of('prompt.cancel').map(p => p.admission_id)).toEqual(['adm2'])
    expect(brief(useChat.getState().queue)).toEqual(['fig:held', 'plum:queued:adm1'])
  })

  it('with nothing waiting Stop is the one call it was', async () => {
    const { useChat, calls } = await chat()
    await useChat.getState().send('first')
    useChat.getState().onEvent(ev('message.start'))
    const before = calls.length
    await useChat.getState().stop()
    expect(calls.slice(before).map(c => c.method)).toEqual(['session.interrupt'])
  })

  it("Hermes's list keeps a held message, and takes one back that it names again", () => {
    const queue = [entry('h', { status: 'held' }), entry('q', { admissionId: 'adm1' })]
    expect(applyPending(queue, [{ admission_id: 'adm1', input_id: 'q', status: 'queued', text: 'q' }]).queue.map(e => `${e.id}:${e.status}`)).toEqual(['h:held', 'q:queued'])
    expect(applyPending(queue, []).queue.map(e => `${e.id}:${e.status}`)).toEqual(['h:held'])
    expect(applyPending(queue, [{ admission_id: 'adm9', input_id: 'h', status: 'queued', text: 'h' }]).queue.map(e => `${e.id}:${e.status}`)).toEqual(['h:queued'])
    // The images a message of this window carried stay with its entry: Hermes's list does not say.
    const img = [{ path: 'C:/x.png', mime: 'image/png' }]
    expect(applyPending([entry('q', { images: img })], [{ admission_id: 'adm1', input_id: 'q', status: 'queued', text: 'q' }]).queue[0].images).toEqual(img)
  })

  it('a held message does not count as one that waits at Hermes', () => {
    expect(waitsAtHermes([entry('h', { status: 'held' })])).toBe(false)
    expect(waitsAtHermes([entry('h', { status: 'held' }), entry('q')])).toBe(true)
    expect(waitsAtHermes([])).toBe(false)
    for (const file of ['src/renderer/chat/Transcript.tsx', 'src/renderer/context/ContextBreakdown.tsx']) expect(read(file)).not.toContain('s.queue.length > 0')
    expect(queueHeading(2)).toBe('2 messages waiting, sent in order when the reply ends')
    expect(queueHeading(2, 2)).toBe('2 messages held by Stop')
    expect(queueHeading(3, 1)).toBe('1 message held by Stop, 2 waiting')
  })
})

describe('revision 36: Resume, and what is kept', () => {
  const idle = (useChat: any) => useChat.setState((s: any) => ({ turn: { ...s.turn, busy: false, phase: 'idle', startedAt: null } }))

  it('sends the held messages in order: the first starts a turn, the rest wait behind it, each with the images it carried and nothing from the message field', async () => {
    const { useChat, of, one } = await waiting()
    const img = [{ path: 'C:/shot.png', mime: 'image/png' }]
    useChat.setState(s => ({ queue: s.queue.map(e => (e.id === one.id ? { ...e, images: img } : e)) }))
    await useChat.getState().stop()
    idle(useChat)
    const typed = [{ name: 'now.png', image: true, path: 'C:/now.png', mime: 'image/png' }]
    useChat.setState({ attachments: typed as never })
    const before = of('prompt.submit').length
    await useChat.getState().resumeHeld()
    const sent = of('prompt.submit').slice(before)
    expect(sent.map(p => [p.text, p.queued === true, p.attachments ?? null])).toEqual([['plum', false, img], ['fig', true, null]])
    expect(useChat.getState().attachments).toBe(typed) // what the user has in the field now is still there
    expect(useChat.getState().queue.some(e => e.status === 'held')).toBe(false)
    expect(useChat.getState().rows.at(-1)).toMatchObject({ role: 'user', text: 'plum' })
  })

  it('the second waits behind the first even before Hermes says the first has started (seen live: it went out as a turn of its own)', async () => {
    const { useChat, of } = await waiting()
    await useChat.getState().stop()
    idle(useChat)
    let made = useChat
    // The instant after the first is admitted, a list from Hermes can still say nothing runs.
    const unsub = useChat.subscribe(s => { if (s.rows.at(-1)?.text === 'plum' && s.turn.busy) { unsub(); made.setState(t => ({ turn: { ...t.turn, busy: false } })) } })
    const before = of('prompt.submit').length
    await useChat.getState().resumeHeld()
    expect(of('prompt.submit').slice(before).map(p => [p.text, p.queued === true])).toEqual([['plum', false], ['fig', true]])
    expect(useChat.getState().rows.filter(r => r.text === 'fig')).toEqual([]) // no bubble before its turn
  })

  it('a held message that cannot be sent is held again, at the front', async () => {
    let fail = false
    const { useChat } = await waiting({ 'prompt.submit': () => { if (fail) throw new Error('offline'); return { status: 'queued', admission_id: `adm${Math.random()}` } } })
    await useChat.getState().stop()
    idle(useChat)
    fail = true
    await expect(useChat.getState().resumeHeld()).rejects.toThrow(/offline/)
    expect(brief(useChat.getState().queue)).toEqual(['plum:held', 'fig:held'])
  })

  it('one held message can be sent, changed or removed by itself, without a word to Hermes', async () => {
    const { useChat, calls, two } = await waiting()
    await useChat.getState().stop()
    const before = calls.length
    await useChat.getState().replaceQueued(two.id, 'fig tree')
    await useChat.getState().removeQueued(useChat.getState().queue[0].id)
    expect(calls.slice(before)).toEqual([])
    expect(brief(useChat.getState().queue)).toEqual(['fig tree:held'])
    await expect(useChat.getState().replaceQueued(two.id, '   ')).rejects.toThrow(/cannot be empty/)
  })

  it('held messages come back when the conversation is opened again, and only for it', async () => {
    const { useChat, stored } = await waiting()
    await useChat.getState().stop()
    await useChat.getState().open('b')
    expect(useChat.getState().queue).toEqual([])
    await useChat.getState().open('a')
    expect(brief(useChat.getState().queue)).toEqual(['plum:held', 'fig:held'])
    // What is stored is read with care: a broken or foreign shape gives nothing, never a crash.
    stored['hermes-workstation:v1:held'] = '{"a":[{"id":1},{"id":"x","text":"ok","images":[{"path":3}]}],"b":"no"}'
    expect(heldFor('a')).toEqual([{ id: 'x', text: 'ok', status: 'held', canSteer: false, canReplace: false, local: true }])
    expect(heldFor('b')).toEqual([])
    stored['hermes-workstation:v1:held'] = 'not json'
    expect(heldFor('a')).toEqual([])
    keepHeld('a', [])
    expect(JSON.parse(stored['hermes-workstation:v1:held'])).toEqual({})
  })
})

describe("revision 36: Send next (native Desktop's Next)", () => {
  it('the first in line: the reply is stopped and nothing else, so Hermes starts it with everything it carries', async () => {
    const { useChat, calls, one } = await waiting()
    const before = calls.length
    await useChat.getState().nextQueued(one.id)
    expect(calls.slice(before).map(c => [c.method, c.params.execution_generation])).toEqual([['session.interrupt', 3]])
    expect(brief(useChat.getState().queue)).toEqual(['plum:queued:adm1', 'fig:queued:adm2']) // not held: it is meant to run
  })

  it('a later one: the reply is stopped with its text, then its waiting copy is taken out; the one before it keeps its place', async () => {
    const { useChat, calls, two } = await waiting({ 'session.redirect': () => ({ status: 'redirected' }) })
    const before = calls.length
    await useChat.getState().nextQueued(two.id)
    expect(calls.slice(before).map(c => c.method)).toEqual(['session.redirect', 'prompt.cancel'])
    expect(calls[before].params).toMatchObject({ text: 'fig', execution_generation: 3 })
    expect(calls[before + 1].params.admission_id).toBe('adm2')
    expect(brief(useChat.getState().queue)).toEqual(['plum:queued:adm1'])
  })

  it('a later one that Hermes did not take stays where it was; one that carries an image, or came from another window, is not sent as text', async () => {
    const { useChat, of, two } = await waiting({ 'session.redirect': () => ({ status: 'rejected' }) })
    await expect(useChat.getState().nextQueued(two.id)).rejects.toThrow(/refused.*still waiting/)
    expect(of('prompt.cancel')).toHaveLength(0)
    useChat.setState(s => ({ queue: s.queue.map(e => (e.id === two.id ? { ...e, images: [{ path: 'C:/x.png', mime: 'image/png' }] } : e)) }))
    await expect(useChat.getState().nextQueued(two.id)).rejects.toThrow(/carries an image/)
    useChat.setState(s => ({ queue: s.queue.map(e => (e.id === two.id ? { ...e, images: undefined, local: false } : e)) }))
    await expect(useChat.getState().nextQueued(two.id)).rejects.toThrow(/another window/)
    expect(of('session.redirect')).toHaveLength(1)
  })

  it('needs a running reply', async () => {
    const { useChat, one } = await waiting()
    useChat.setState(s => ({ turn: { ...s.turn, busy: false } }))
    await expect(useChat.getState().nextQueued(one.id)).rejects.toThrow(/No reply is running/)
  })
})

describe('revision 36: the strip, the dropped reference, and what main alone may ask', () => {
  const composer = read('src/renderer/chat/Composer.tsx')
  it('the strip offers Resume for held messages and Send next for waiting ones while a reply runs', () => {
    expect(composer).toContain("onClick={() => resume('held')}")
    expect(composer).toContain('aria-label="Send next"')
    expect(composer).toContain('onClick={() => run(entry.id, useChat.getState().nextQueued(entry.id))}')
    expect(composer).toContain("{queueHeading(queue.length, held)}")
  })
  it('a reference dragged from the Project tab lands in the message field; any other dropped text is left alone', () => {
    expect(composer).toContain("if (dropped.trim()) { setText(current => composeInto(current, dropped, true)); box.current?.focus(); return }")
  })
  it('a commit message is asked of the model by main alone, and never for a repository in Hermes\'s own folder', async () => {
    expect(MAIN_METHODS).toContain('llm.oneshot')
    expect(isAllowedMethod('llm.oneshot')).toBe(false)
    expect(USED_METHODS).toContain('prompt.resolve_unknown')
    expect(read('src/main/index.ts')).toContain('registerProjectIpc(ipcMain, () => win, gateway)')
    const home = mkdtempSync(join(tmpdir(), 'hw-home-'))
    const before = process.env.HERMES_HOME
    try {
      const repo = join(home, 'repo')
      mkdirSync(repo)
      execFileSync('git', ['init', '-q'], { cwd: repo })
      execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: repo })  // the machine's own setting made git warn about this file's line endings
      writeFileSync(join(repo, '.env'), 'KEY=secret\n')
      execFileSync('git', ['add', '.env'], { cwd: repo })
      process.env.HERMES_HOME = home
      const asked: unknown[] = []
      const gw = { request: async (...args: unknown[]) => { asked.push(args); return { text: 'x' } } }
      await expect(commitMessage(repo, '', null, gw)).rejects.toThrow(/Hermes/)
      expect(asked).toEqual([]) // the staged diff of Hermes's own folder is not sent to a model
      // Positive control: the same repository outside Hermes's folder is asked about.
      process.env.HERMES_HOME = join(home, 'elsewhere')
      await expect(commitMessage(repo, '', null, gw)).resolves.toBe('x')
      expect(asked).toHaveLength(1)
    } finally {
      if (before === undefined) delete process.env.HERMES_HOME; else process.env.HERMES_HOME = before
      rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('revision 36: the words that interrupt a reply are kept from the first one (seen live, twice: "Reply with" and more were cut off)', () => {
  it('two recordings overlap while the reply is spoken, and the older one is the take: no level decides what is kept', () => {
    const loop = read('src/renderer/chat/voiceLoop.ts')
    expect(loop).toContain('roll() { if (holding && !over) { if (older) letGo(older.recorder); older = { recorder, chunks }; begin() } }')
    expect(loop).toContain('if (older) { letGo(recorder); recorder = older.recorder; chunks = older.chunks; older = null }')
    expect(loop).toContain('else if (at - rolled >= VAD.bargeLeadMs) { take?.roll(); rolled = at }')
    expect(loop).toContain('const drop = () => { letGo(recorder); if (older) { letGo(older.recorder); older = null } }') // a cancel lets both go
    expect(VAD.bargeLeadMs).toBeGreaterThanOrEqual(3000) // the interruption was seen to trip 2.4 s after the user began
  })
})
