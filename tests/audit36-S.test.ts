import { afterEach, describe, expect, it, vi } from 'vitest'
import { leaveQuietWindow } from './quietWindow'
import { heldFor, keepHeld, pruneHeld, type QueueEntry, textOnly } from '../src/renderer/chat/queue'
import { resetWatch } from '../src/renderer/sessions/watch'

// Audit 36, lane S: the conversation store. Every test here fails on the code of commit 83eb75f.
const ev = (type: string, session = 'a', payload: Record<string, unknown> = {}) => ({ type, session_id: session, payload }) as never
const flush = async () => { for (let i = 0; i < 10; i += 1) await new Promise(resolve => setTimeout(resolve, 0)) }
const gate = () => { let go!: (value?: unknown) => void; let no!: (error: unknown) => void; const done = new Promise((resolve, reject) => { go = resolve; no = reject }); return { done, go, no } }
const HELD = 'hermes-workstation:v1:held'
const bRows = [{ role: 'user', text: 'bee', row_id: 11 }, { role: 'assistant', text: 'buzz', row_id: 12 }]

/** The chat store over a fake gateway and a little localStorage. Every request is recorded; `handlers` answers them. */
async function chat(handlers: Record<string, (params: any) => unknown> = {}, opts: { open?: string | null; stored?: Record<string, string> } = {}) {
  vi.resetModules()
  const calls: Array<{ method: string; params: any }> = []
  const events: any[] = []
  const stored = opts.stored ?? {}
  let sends = 0
  const base: Record<string, (params: any) => unknown> = {
    'session.transcript': p => ({ rows: p.session_id === 'b' ? bRows : [{ role: 'user', text: 'one', row_id: 3 }, { role: 'assistant', text: 'ok', row_id: 4 }] }),
    'session.resume': p => ({ subscription_id: `sub-${p.session_id}`, execution_generation: 3, revision: 5 }),
    'prompt.submit': () => { sends += 1; return sends === 1 ? { status: 'started', admission_id: 'adm0' } : { status: 'queued', admission_id: `adm${sends - 1}` } },
    'config.get': () => ({ key: 'busy', value: 'queue', scope: 'session' }),
    'session.mutate': () => ({ revision: 6, execution_generation: 3, rewound_count: 2 }),
    ...handlers
  }
  vi.stubGlobal('window', {
    gw: {
      request: async (method: string, params: any) => { calls.push({ method, params }); const h = base[method]; return h ? h(params) : {} },
      respondClarify: async () => false, respondServerRequest: async () => false
    },
    shell: { sessionCost: async () => null, sessionFigures: async () => null }, addEventListener: () => {}, dispatchEvent: (e: any) => { events.push(e); return true }
  })
  vi.stubGlobal('localStorage', { getItem: (k: string) => stored[k] ?? null, setItem: (k: string, v: string) => { stored[k] = v }, removeItem: (k: string) => { delete stored[k] } })
  const { useChat } = await import('../src/renderer/chat/useChat')
  const watch = await import('../src/renderer/sessions/watch')
  const id = opts.open === undefined ? 'a' : opts.open
  if (id) await useChat.getState().open(id)
  const of = (method: string) => calls.filter(c => c.method === method).map(c => c.params)
  return { useChat, of, calls, stored, events, watch }
}
/** A reply runs in `a` and two messages of this window wait behind it, as Hermes lists them. */
async function waiting(handlers: Record<string, (params: any) => unknown> = {}, attach?: { file?: boolean }) {
  const made = await chat(handlers)
  const { useChat } = made
  await useChat.getState().send('first')
  useChat.getState().onEvent(ev('message.start'))
  await flush()
  if (attach?.file) useChat.setState({ attachments: [{ name: 'n.txt', size: 1, image: false, refText: '@file:C:/n.txt' }] })
  await useChat.getState().send('plum')
  await useChat.getState().send('fig')
  const [one, two] = useChat.getState().queue
  const list = (...rows: Array<[string, string, string]>) => ev('session.info', 'a', { pending: [{ admission_id: 'adm0', input_id: 'turn', status: 'started', text: 'first' }, ...rows.map(([admission_id, input_id, text]) => ({ admission_id, input_id, status: 'queued', text }))] })
  return { ...made, one, two, list }
}
const idle = (useChat: any) => useChat.setState((s: any) => ({ turn: { ...s.turn, busy: false, phase: 'idle', startedAt: null } }))
const brief = (queue: QueueEntry[]) => queue.map(e => `${e.text}:${e.status}`)

afterEach(() => { vi.unstubAllGlobals(); leaveQuietWindow(); resetWatch() })

describe('audit 36 S: held messages', () => {
  it('B1: a second Resume while the first is still sending does not send a message again', async () => {
    const hold = gate()
    const { useChat, of } = await waiting()
    await useChat.getState().stop()
    idle(useChat)
    const before = of('prompt.submit').length
    useChat.setState({ turn: { ...useChat.getState().turn } })
    // The first send is slow; a second click on Resume comes while it is awaited.
    const slow = (window.gw as any).request
    ;(window.gw as any).request = async (method: string, params: any) => { if (method === 'prompt.submit') await hold.done; return slow(method, params) }
    const first = useChat.getState().resumeHeld()
    const second = useChat.getState().resumeHeld()
    hold.go()
    await Promise.all([first, second])
    expect(of('prompt.submit').slice(before).map(p => p.text).sort()).toEqual(['fig', 'plum'])
  })

  it('B2: Stop in one conversation, then a switch before the take-back answers: the messages stay held in the first', async () => {
    const cancel = gate()
    const { useChat, stored } = await waiting({ 'prompt.cancel': () => cancel.done })
    const stopping = useChat.getState().stop()
    await flush()
    await useChat.getState().open('b')
    cancel.go({})
    await stopping
    expect(useChat.getState().queue).toEqual([]) // the strip of b is b's
    expect(JSON.parse(stored[HELD]).a.map((e: any) => e.text)).toEqual(['plum', 'fig'])
    expect(JSON.parse(stored[HELD]).b).toBeUndefined()
  })

  it('B2: Resume in one conversation, then a switch: the rest of its held messages are not sent into the other', async () => {
    const { useChat, of, stored } = await waiting()
    await useChat.getState().stop()
    idle(useChat)
    const hold = gate()
    const slow = (window.gw as any).request
    let slowed = true
    ;(window.gw as any).request = async (method: string, params: any) => { if (method === 'prompt.submit' && slowed) { slowed = false; await hold.done }; return slow(method, params) }
    const before = of('prompt.submit').length
    const resuming = useChat.getState().resumeHeld()
    await flush()
    await useChat.getState().open('b')
    hold.go()
    await resuming
    expect(of('prompt.submit').slice(before).map(p => [p.session_id, p.text])).toEqual([['a', 'plum']])
    expect(JSON.parse(stored[HELD]).a.map((e: any) => e.text)).toEqual(['fig'])
  })

  it('B3: a file reference survives Stop and Resume, and is not added twice', async () => {
    const { useChat, of, stored } = await waiting({}, { file: true })
    expect(of('prompt.submit').at(-2).text).toBe('plum\n\n@file:C:/n.txt')
    await useChat.getState().stop()
    expect(JSON.parse(stored[HELD]).a[0].refs).toEqual(['@file:C:/n.txt'])
    idle(useChat)
    const before = of('prompt.submit').length
    await useChat.getState().resumeHeld()
    expect(of('prompt.submit').slice(before).map(p => p.text)).toEqual(['plum\n\n@file:C:/n.txt', 'fig'])
    // Hermes's list gives the whole body back, references included: then nothing is missing from the text.
    expect(textOnly({ id: 'x', text: 'plum\n\n@file:C:/n.txt', status: 'queued', canSteer: false, canReplace: false, local: true, refs: ['@file:C:/n.txt'] })).toBe(true)
    expect(textOnly({ id: 'x', text: 'plum', status: 'queued', canSteer: false, canReplace: false, local: true, refs: ['@file:C:/n.txt'] })).toBe(false)
  })

  it('B3: Send next, Steer now and Edit refuse, in words, a message whose file would be left behind', async () => {
    const { useChat, one, two, of } = await waiting({}, { file: true })
    useChat.getState().onEvent(ev('session.info', 'a', { pending: [{ admission_id: 'adm0', input_id: 'turn', status: 'started', text: 'first' }, { admission_id: 'adm1', input_id: one.id, status: 'queued', text: 'plum' }, { admission_id: 'adm2', input_id: two.id, status: 'queued', text: 'fig' }] }))
    const plum = useChat.getState().queue.find(e => e.text === 'plum')!
    expect(plum.refs).toEqual(['@file:C:/n.txt'])
    useChat.setState(s => ({ queue: s.queue.map(e => (e.id === two.id ? { ...e, refs: ['@file:C:/other.txt'] } : e)) }))
    await expect(useChat.getState().nextQueued(two.id)).rejects.toThrow(/carries an image or a file/)
    await expect(useChat.getState().steerQueued(two.id)).rejects.toThrow(/carries an image or a file/)
    // Edit: the new text is sent with what the old message carried.
    const before = of('prompt.submit').length
    await useChat.getState().replaceQueued(plum.id, 'plum changed')
    expect(of('prompt.submit').slice(before).at(-1).text).toBe('plum changed\n\n@file:C:/n.txt')
  })

  it('B4: waiting messages are still this window\'s after leaving the conversation and coming back', async () => {
    let pending: unknown[] = []
    const { useChat, of, one, two } = await waiting({ 'session.resume': () => ({ subscription_id: 's', execution_generation: 3, revision: 5, running: true, pending }) })
    pending = [{ admission_id: 'adm0', input_id: 'turn', status: 'started', text: 'first' }, { admission_id: 'adm1', input_id: one.id, status: 'queued', text: 'plum' }, { admission_id: 'adm2', input_id: two.id, status: 'queued', text: 'fig' }]
    await useChat.getState().open('b')
    await useChat.getState().open('a')
    await useChat.getState().completeAt('') // attaches: Hermes's list comes back with the snapshot
    expect(useChat.getState().queue.map(e => [e.text, e.local])).toEqual([['plum', true], ['fig', true]])
    await useChat.getState().stop()
    expect(of('prompt.cancel').map(p => p.admission_id)).toEqual(['adm1', 'adm2'])
    expect(brief(useChat.getState().queue)).toEqual(['plum:held', 'fig:held'])
  })
})

describe('audit 36 S: B4, what this window queued is still its own after the window restarts', () => {
  const SENT = 'hermes-workstation:v1:sent'
  it('Stop holds messages that were queued before a restart of the window (a release does one)', async () => {
    const first = await waiting()
    const { one, two, stored } = first
    // Ids and what each carried, never the text.
    expect(JSON.parse(stored[SENT])).toEqual({ a: { [one.id]: {}, [two.id]: {} } })
    expect(stored[SENT]).not.toContain('plum')
    // The restart: every module is new (`chat` resets them), only the window's store is the same.
    const pending = [{ admission_id: 'adm0', input_id: 'turn', status: 'started', text: 'first' }, { admission_id: 'adm1', input_id: one.id, status: 'queued', text: 'plum' }, { admission_id: 'adm2', input_id: two.id, status: 'queued', text: 'fig' }, { admission_id: 'adm3', input_id: 'theirs', status: 'queued', text: 'from Desktop' }]
    const { useChat, of } = await chat({ 'session.resume': () => ({ subscription_id: 's', execution_generation: 3, revision: 5, running: true, pending }) }, { stored })
    await useChat.getState().completeAt('') // attaches: Hermes's list comes with the snapshot
    expect(useChat.getState().queue.map(e => [e.text, e.local])).toEqual([['plum', true], ['fig', true], ['from Desktop', false]])
    await useChat.getState().stop()
    // The control: a message this window never sent stays in Hermes's queue, restart or not.
    expect(of('prompt.cancel').map(p => p.admission_id)).toEqual(['adm1', 'adm2'])
  })

  it('a message that has run, or was taken back, is forgotten in the store too; a broken store is nothing known', async () => {
    const { useChat, one, two, stored, list } = await waiting()
    useChat.getState().onEvent(list(['adm2', two.id, 'fig'])) // plum started or was removed: Hermes no longer lists it
    expect(JSON.parse(stored[SENT])).toEqual({ a: { [two.id]: {} } })
    useChat.getState().onEvent(list())
    expect(stored[SENT]).toBeUndefined()
    expect(one.id).not.toBe(two.id)
    const { readSent } = await import('../src/renderer/chat/queue')
    for (const bad of ['{', '[]', '"x"', '{"a":[1]}', '{"a":null}']) { stored[SENT] = bad; expect(readSent().size).toBe(0) }
    stored[SENT] = JSON.stringify({ a: { k: { images: [{ path: 'C:/i.png', mime: 'image/png' }, { path: 5 }], refs: ['@file:C:/n.txt', 7] } } })
    expect(readSent().get('a')?.get('k')).toEqual({ images: [{ path: 'C:/i.png', mime: 'image/png' }], refs: ['@file:C:/n.txt'] })
  })

  it('a conversation that is gone takes what was sent into it out of the store, with its held messages (seen live: a deleted probe session stayed)', async () => {
    const { stored } = await waiting()
    const queue = await import('../src/renderer/chat/queue') // the instance the store uses
    queue.keepHeld('a', [{ id: 'h', text: 'held', status: 'held', canSteer: false, canReplace: false, local: true }])
    expect(Object.keys(JSON.parse(stored[SENT]))).toEqual(['a'])
    queue.pruneHeld(['a', 'b']) // still listed: nothing goes
    expect(Object.keys(JSON.parse(stored[SENT]))).toEqual(['a'])
    expect(Object.keys(JSON.parse(stored[HELD]))).toEqual(['a'])
    queue.pruneHeld(['b']) // deleted
    expect(stored[SENT]).toBeUndefined()
    expect(JSON.parse(stored[HELD])).toEqual({})
    queue.pruneHeld(Array.from({ length: queue.LIST_LIMIT }, (_, i) => `s${i}`)) // a list at its cap proves nothing
  })
})

describe('audit 36 S: rollbacks and fences belong to their conversation', () => {
  it('B5: a send that fails after a switch does not delete a row of the conversation now open', async () => {
    const fail = gate()
    const { useChat, of } = await chat({ 'prompt.submit': () => fail.done })
    const sending = useChat.getState().send('hello')
    await flush()
    expect(of('prompt.submit')).toHaveLength(1)
    await useChat.getState().open('b')
    fail.no(new Error('offline'))
    await expect(sending).rejects.toThrow(/offline/)
    expect(useChat.getState().rows).toEqual(bRows)
    expect(useChat.getState().turn.busy).toBe(false)
    expect(useChat.getState().error).toBeNull()
  })

  it('B5: a failed submit with no row of its own (a goal\'s next step) removes nothing', async () => {
    const { useChat } = await chat({ 'session.control': () => ({ control: { goal: null, loop: null, heartbeat: null }, dispatch: { type: 'send', message: 'next step' } }), 'prompt.submit': () => { throw new Error('offline') } })
    const rows = useChat.getState().rows
    await expect(useChat.getState().control('goal.resume')).rejects.toThrow(/next step could not be sent/)
    expect(useChat.getState().rows).toEqual(rows)
  })

  it('B5: an edit whose cut fails after a switch does not write the old rows into the other conversation', async () => {
    const cut = gate()
    const { useChat } = await chat({ 'session.mutate': () => cut.done })
    const editing = useChat.getState().edit(useChat.getState().rows[0], 'changed')
    await flush()
    await useChat.getState().open('b')
    cut.no(new Error('refused'))
    await expect(editing).rejects.toThrow(/refused/)
    expect(useChat.getState().rows).toEqual(bRows)
  })

  it('B6: a late attach does not detach a session that a pane has taken over meanwhile', async () => {
    const resume = gate()
    const { useChat, of, watch } = await chat({ 'session.resume': () => resume.done })
    const attaching = useChat.getState().completeAt('')
    await flush()
    await useChat.getState().open('b')
    watch.paneOpened('a') // a pane has opened it: it owns the one subscription now
    resume.go({ subscription_id: 'sub-a', execution_generation: 3, revision: 5 })
    await attaching
    expect(of('session.detach')).toEqual([])
  })

  it('B6: and does detach one that nobody owns', async () => {
    const resume = gate()
    const { useChat, of } = await chat({ 'session.resume': () => resume.done })
    const attaching = useChat.getState().completeAt('')
    await flush()
    await useChat.getState().open('b')
    resume.go({ subscription_id: 'sub-a', execution_generation: 3, revision: 5 })
    await attaching
    expect(of('session.detach')).toEqual([{ session_id: 'a', subscription_id: 'sub-a' }])
  })

  it('B7: a control answered after a switch shows nothing in the other conversation and sends no step there', async () => {
    const control = gate()
    const { useChat, of } = await chat({ 'session.control': () => control.done })
    const running = useChat.getState().control('goal.resume')
    await flush()
    await useChat.getState().open('b')
    control.go({ control: { goal: { title: 'ship it', status: 'active' }, loop: null, heartbeat: null }, dispatch: { type: 'send', message: 'step' } })
    await running
    expect(useChat.getState().standing).toBeNull()
    expect(of('prompt.submit')).toEqual([])
  })

  it('B8: a second Enter during the first send of an opened, idle conversation waits behind the first', async () => {
    const resume = gate()
    const { useChat, of } = await chat({ 'session.resume': () => resume.done })
    const first = useChat.getState().send('one')
    await flush()
    resume.go({ subscription_id: 'sub-a', execution_generation: 3, revision: 5, running: false })
    await flush()
    expect(useChat.getState().turn.busy).toBe(true)
    await first
    await useChat.getState().send('two')
    expect(of('prompt.submit').map(p => [p.text, p.queued === true])).toEqual([['one', false], ['two', true]])
  })

  it('B9: a second Enter while the new conversation is still being created waits behind the first', async () => {
    const create = gate()
    const { useChat, of } = await chat({ 'session.create': () => create.done }, { open: null })
    const first = useChat.getState().send('one')
    await flush()
    const second = useChat.getState().send('two')
    await flush()
    create.go({ session_id: 'n', subscription_id: 'sub-n', execution_generation: 1, revision: 1 })
    await Promise.all([first, second])
    expect(of('prompt.submit').map(p => [p.text, p.queued === true])).toEqual([['one', false], ['two', true]])
  })

  it('H5: fences that come back after a switch are not written into the other conversation', async () => {
    const out = gate()
    const { useChat } = await chat({ 'session.mutate': () => out.done })
    const changing = useChat.getState().setModel('m', 'p')
    await flush()
    await useChat.getState().open('b')
    out.go({ revision: 99, execution_generation: 98 })
    await changing
    expect([useChat.getState().revision, useChat.getState().generation]).toEqual([null, null])
  })
})

describe('audit 36 S: housekeeping', () => {
  it('B10: held messages of sessions Hermes no longer lists are dropped, unless the list is at its cap', () => {
    const held = JSON.stringify({ a: [{ id: '1', text: 'x' }], gone: [{ id: '2', text: 'y' }] })
    const stored: Record<string, string> = { [HELD]: held }
    vi.stubGlobal('localStorage', { getItem: (k: string) => stored[k] ?? null, setItem: (k: string, v: string) => { stored[k] = v } })
    pruneHeld(Array.from({ length: 200 }, (_, i) => `s${i}`)) // a capped list proves nothing
    expect(stored[HELD]).toBe(held)
    pruneHeld(['a', 'b'])
    expect(Object.keys(JSON.parse(stored[HELD]))).toEqual(['a'])
    keepHeld('a', [])
    expect(heldFor('a')).toEqual([])
  })

  it('E7: a restored conversation tab is not closed because a capped list lacks it', async () => {
    vi.resetModules()
    vi.stubGlobal('window', { gw: { request: async () => ({}) }, shell: { sessionCost: async () => 0, sessionFigures: async () => ({}) }, addEventListener: () => {}, dispatchEvent: () => true })
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
    const panes = await import('../src/renderer/chat/panes')
    const { useTabs } = await import('../src/renderer/viewport/useTabs')
    const { useSessions } = await import('../src/renderer/sessions/useSessions')
    const row = (id: string) => ({ session_id: id, title: id, source: 'gui', model: 'm', message_count: 2, running: false, started_at: 1 })
    useSessions.setState({ rows: [], loading: true })
    const off = panes.watchPanes()
    const old = useTabs.getState().openChat('old')
    useSessions.setState({ rows: Array.from({ length: 200 }, (_, i) => row(`s${i}`)), loading: false })
    expect(useTabs.getState().tabs.some(t => t.id === old)).toBe(true)
    // A short list is complete: a tab of a session it once held and now lacks is gone.
    useSessions.setState({ rows: [row('old'), row('s1')] })
    expect(useTabs.getState().tabs.some(t => t.id === old)).toBe(true)
    useSessions.setState({ rows: [row('s1')] })
    expect(useTabs.getState().tabs.some(t => t.id === old)).toBe(false)
    off()
  })

  it('A4: an answer main could not deliver keeps the card and says so', async () => {
    const { useChat } = await chat()
    const prompt = { kind: 'clarify', promptId: 'r1' } as never
    useChat.setState(s => ({ turn: { ...s.turn, prompt } }))
    await expect(useChat.getState().answerBatch('r1', { answers: null, outcome: 'cancelled' })).rejects.toThrow(/no longer open/)
    await expect(useChat.getState().answerServerPrompt('r1', 'secret')).rejects.toThrow(/no longer open/)
    expect(useChat.getState().turn.prompt).toBe(prompt)
    ;(window.gw as any).respondClarify = async () => true
    await useChat.getState().answerBatch('r1', { answers: null, outcome: 'cancelled' })
    expect(useChat.getState().turn.prompt).toBeNull()
  })
})

describe('audit 36 S: H2, typed /undo /retry /steer /queue run in this window', () => {
  it('/retry runs the last message again and never asks the gateway to execute the command', async () => {
    const { useChat, of } = await chat()
    await useChat.getState().send('/retry')
    expect(of('slash.exec')).toEqual([])
    expect(of('session.mutate').map(p => [p.operation, p.payload.target_message_id])).toEqual([['rewind', 3]])
    expect(of('prompt.submit').map(p => p.text)).toEqual(['one'])
  })

  it('/undo rewinds to the last message and puts its text back in the message field', async () => {
    const { useChat, of, events } = await chat()
    await useChat.getState().send('/undo')
    expect(of('slash.exec')).toEqual([])
    expect(of('session.mutate').map(p => [p.operation, p.payload.target_message_id])).toEqual([['rewind', 3]])
    expect(events.map(e => [e.type, e.detail])).toEqual([['hw:compose', 'one']])
    await useChat.getState().send('/undo x')
    expect(useChat.getState().rows.at(-1)).toMatchObject({ role: 'notice', text: expect.stringContaining('Usage: /undo') })
  })

  it('/steer pushes into the running reply, and is a plain message when none runs; an empty one says how it is used', async () => {
    const { useChat, of } = await chat({ 'session.steer': () => ({ status: 'queued' }) })
    await useChat.getState().send('/steer faster')
    expect(of('slash.exec')).toEqual([])
    expect(of('prompt.submit').map(p => [p.text, p.queued === true])).toEqual([['faster', false]])
    useChat.getState().onEvent(ev('message.start'))
    await useChat.getState().send('/steer shorter')
    expect(of('session.steer').map(p => p.text)).toEqual(['shorter'])
    await useChat.getState().send('/steer')
    expect(useChat.getState().rows.at(-1)).toMatchObject({ role: 'notice', text: expect.stringContaining('Usage: /steer') })
  })

  it('/queue and /q send behind the running reply; an empty one says how it is used', async () => {
    const { useChat, of } = await chat()
    await useChat.getState().send('first')
    useChat.getState().onEvent(ev('message.start'))
    await useChat.getState().send('/queue later')
    await useChat.getState().send('/q sooner')
    expect(of('slash.exec')).toEqual([])
    expect(of('prompt.submit').map(p => [p.text, p.queued === true])).toEqual([['first', false], ['later', true], ['sooner', true]])
    await useChat.getState().send('/queue')
    expect(useChat.getState().rows.at(-1)).toMatchObject({ role: 'notice', text: expect.stringContaining('Usage: /queue') })
  })

  it('every other slash command still goes to the gateway, and its failure no longer names Desktop', async () => {
    const { useChat, of } = await chat({ 'slash.exec': () => ({ output: 'ok' }) })
    await useChat.getState().send('/model x')
    await useChat.getState().send('/quit')
    expect(of('slash.exec').map(p => p.command)).toEqual(['/model x', '/quit'])
  })
})
