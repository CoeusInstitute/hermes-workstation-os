import { afterEach, describe, expect, it, vi } from 'vitest'
import { leaveQuietWindow } from './quietWindow'
import { USED_EVENTS, USED_METHODS } from '../src/shared/used-contract'
import { resetWatch } from '../src/renderer/sessions/watch'

// Audit 48, lane B1: the conversation store. Each test drives the store over a fake gateway.
const ev = (type: string, session = 'a', payload: Record<string, unknown> = {}) => ({ type, session_id: session, payload }) as never
const flush = async () => { for (let i = 0; i < 10; i += 1) await new Promise(resolve => setTimeout(resolve, 0)) }
const gate = () => { let go!: (value?: unknown) => void; const done = new Promise(resolve => { go = resolve }); return { done, go } }
const bRows = [{ role: 'user', text: 'bee', row_id: 11 }, { role: 'assistant', text: 'buzz', row_id: 12 }]

async function chat(handlers: Record<string, (params: any) => unknown> = {}) {
  vi.resetModules()
  const calls: Array<{ method: string; params: any }> = []
  let sends = 0
  const base: Record<string, (params: any) => unknown> = {
    'session.transcript': p => ({ rows: p.session_id === 'b' ? bRows : [{ role: 'user', text: 'one', row_id: 3 }, { role: 'assistant', text: 'ok', row_id: 4 }] }),
    'session.resume': p => ({ subscription_id: `sub-${p.session_id}`, execution_generation: 3, revision: 5 }),
    'prompt.submit': () => { sends += 1; return sends === 1 ? { status: 'started', admission_id: 'adm0' } : { status: 'queued', admission_id: `adm${sends - 1}` } },
    'config.get': () => ({ key: 'busy', value: 'queue', scope: 'session' }),
    'session.mutate': () => ({ revision: 6, execution_generation: 3 }),
    ...handlers
  }
  const stored: Record<string, string> = {}
  vi.stubGlobal('window', {
    gw: {
      request: async (method: string, params: any) => { calls.push({ method, params }); const h = base[method]; return h ? h(params) : {} },
      respondClarify: async () => true, respondServerRequest: async () => true
    },
    shell: { sessionCost: async () => null, sessionFigures: async () => null }, addEventListener: () => {}, dispatchEvent: () => true
  })
  vi.stubGlobal('localStorage', { getItem: (k: string) => stored[k] ?? null, setItem: (k: string, v: string) => { stored[k] = v }, removeItem: (k: string) => { delete stored[k] } })
  const mod = await import('../src/renderer/chat/useChat')
  await mod.useChat.getState().open('a')
  return { useChat: mod.useChat, mergeLatest: mod.mergeLatest, calls, of: (method: string) => calls.filter(c => c.method === method).map(c => c.params) }
}
/** A reply runs in `a`. */
async function running(handlers: Record<string, (params: any) => unknown> = {}) {
  const made = await chat(handlers)
  await made.useChat.getState().send('first')
  made.useChat.getState().onEvent(ev('message.start'))
  await flush()
  return made
}

afterEach(() => { vi.unstubAllGlobals(); leaveQuietWindow(); resetWatch() })

describe('audit 48 B1: writes after an await stay in their conversation', () => {
  it('B2: a model or effort pick answered after a switch is not written into the other conversation', async () => {
    const hold = gate()
    const { useChat } = await chat({ 'session.mutate': async () => { await hold.done; return { revision: 6, execution_generation: 3 } } })
    const pickModel = useChat.getState().setModel('m1', 'p1')
    const pickEffort = useChat.getState().setEffort('high')
    await flush()
    await useChat.getState().open('b')
    hold.go()
    await Promise.all([pickModel, pickEffort])
    expect(useChat.getState().sessionId).toBe('b')
    expect(useChat.getState().turn.model ?? null).toBeNull()
    expect(useChat.getState().turn.effort ?? null).toBeNull()
  })

  it('B2: the pick still shows when the conversation did not change', async () => {
    const { useChat } = await chat()
    await useChat.getState().setModel('m1', 'p1')
    await useChat.getState().setEffort('high')
    expect(useChat.getState().turn).toMatchObject({ model: 'm1', provider: 'p1', effort: 'high' })
  })

  it('B3: a file staged in one conversation is not added to the message field of the one now open', async () => {
    const hold = gate()
    const { useChat } = await chat({ 'image.attach_bytes': async () => { await hold.done; return { path: 'C:/a.png', mime: 'image/png' } }, 'file.attach': async () => { await hold.done; return { path: 'C:/f.txt', ref_text: '@file:C:/f.txt' } } })
    const many = useChat.getState().attach([{ name: 'a.png', size: 1, image: true, base64: 'AA' } as never, { name: 'f.txt', size: 1, image: false, path: 'C:/f.txt' } as never])
    const blob = useChat.getState().attachBlob('p.png', 'AA', 1)
    await flush()
    await useChat.getState().open('b')
    hold.go()
    await Promise.all([many, blob])
    expect(useChat.getState().attachments).toEqual([])
  })

  it('B4: a steer answered after a switch leaves the other conversation\'s turn alone', async () => {
    const hold = gate()
    const { useChat } = await running({ 'session.steer': async () => { await hold.done; return { status: 'queued' } } })
    const steered = useChat.getState().steer('go left')
    await flush()
    await useChat.getState().open('b')
    hold.go()
    expect(await steered).toBe('steered')
    expect(useChat.getState().turn.steps).toEqual([])
  })

  it('B4: an answered question leaves the other conversation\'s question on screen', async () => {
    const hold = gate()
    const { useChat } = await chat()
    ;(window.gw as any).respondClarify = async () => { await hold.done; return true }
    const answered = useChat.getState().answerBatch('r1', { outcome: 'cancelled' })
    await useChat.getState().open('b')
    useChat.setState(s => ({ turn: { ...s.turn, prompt: { kind: 'clarify' } as never } }))
    hold.go()
    await answered
    expect(useChat.getState().turn.prompt).not.toBeNull()
  })
})

describe('audit 48 B10: Stop holds a message whose send is still in flight', () => {
  it('waits for the send, takes its admission back, then interrupts; the message is held', async () => {
    const hold = gate()
    let sends = 0
    const { useChat, calls, of } = await running({ 'prompt.submit': async () => { sends += 1; if (sends === 1) return { status: 'started', admission_id: 'adm0' }; await hold.done; return { status: 'queued', admission_id: 'adm1' } } })
    const sending = useChat.getState().send('plum')
    await flush()
    expect(useChat.getState().queue.map(e => e.status)).toEqual(['sending'])
    const stopped = useChat.getState().stop()
    await flush()
    expect(of('session.interrupt')).toEqual([]) // the interrupt would start the message the moment it lands
    hold.go()
    await Promise.all([sending, stopped])
    const order = calls.map(c => c.method).filter(m => m === 'prompt.cancel' || m === 'session.interrupt')
    expect(order).toEqual(['prompt.cancel', 'session.interrupt'])
    expect(of('prompt.cancel')).toEqual([{ session_id: 'a', admission_id: 'adm1' }])
    expect(useChat.getState().queue.map(e => `${e.text}:${e.status}`)).toEqual(['plum:held'])
  })

  it('a send that fails meanwhile does not block Stop and leaves nothing held', async () => {
    const hold = gate()
    let sends = 0
    const { useChat, of } = await running({ 'prompt.submit': async () => { sends += 1; if (sends === 1) return { status: 'started', admission_id: 'adm0' }; await hold.done; throw new Error('refused') } })
    const sending = useChat.getState().send('plum').catch(() => {})
    await flush()
    const stopped = useChat.getState().stop()
    hold.go()
    await Promise.all([sending, stopped])
    expect(of('session.interrupt').length).toBe(1)
    expect(of('prompt.cancel')).toEqual([])
    expect(useChat.getState().queue).toEqual([])
  })
})

describe('audit 48 B1/I1: plugin.card', () => {
  const card = (text: string, plugin_id = 'p', card_id = 'c1') => ev('plugin.card', 'a', { plugin_id, card_id, text })
  it('is added once per plugin and card, in the shape Hermes stores it', async () => {
    const { useChat } = await chat()
    useChat.getState().onEvent(card(' hello '))
    useChat.getState().onEvent(card('hello'))
    useChat.getState().onEvent(card('other', 'p', 'c2'))
    useChat.getState().onEvent(card('x', 'q', 'c1'))
    const cards = useChat.getState().rows.filter(r => r.display_kind === 'plugin_card')
    expect(cards.map(r => r.text)).toEqual(['hello', 'other', 'x'])
    expect(cards[0]).toMatchObject({ role: 'system', display_kind: 'plugin_card', text: 'hello', display_metadata: { display_text: 'hello', plugin_card: { plugin_id: 'p', card_id: 'c1' } } })
    expect(typeof cards[0].timestamp).toBe('number')
  })
  it('ignores an empty card, one without ids, and one for another conversation', async () => {
    const { useChat } = await chat()
    const before = useChat.getState().rows.length
    useChat.getState().onEvent(card('  '))
    useChat.getState().onEvent(ev('plugin.card', 'a', { text: 'x', plugin_id: 'p' }))
    useChat.getState().onEvent(ev('plugin.card', 'b', { text: 'x', plugin_id: 'p', card_id: 'c' }))
    expect(useChat.getState().rows.length).toBe(before)
  })
  it('a stored page holding the card replaces the live copy; one it does not hold keeps it', async () => {
    const { useChat, mergeLatest } = await chat()
    useChat.getState().onEvent(card('hello'))
    useChat.getState().onEvent(card('later', 'p', 'c2'))
    const stored = { role: 'system', display_kind: 'plugin_card', text: 'hello', row_id: 9, display_metadata: { display_text: 'hello', plugin_card: { plugin_id: 'p', card_id: 'c1' } } }
    const out = mergeLatest({ rows: useChat.getState().rows, olderCursor: null }, { rows: [{ role: 'user', text: 'one', row_id: 3 }, stored] as never })
    expect(out.rows.filter(r => r.display_kind === 'plugin_card').map(r => `${r.display_metadata?.plugin_card?.card_id}:${r.row_id ?? 'live'}`)).toEqual(['c1:9', 'c2:live'])
  })
  it('is a used event', () => { expect(USED_EVENTS).toContain('plugin.card') })
})

describe('audit 48 I2: session.info fences', () => {
  const info = (payload: Record<string, unknown>) => ev('session.info', 'a', payload)
  it('adopts revision and generation, and a model from a current event', async () => {
    const { useChat } = await running()
    useChat.getState().onEvent(info({ revision: 7, execution_generation: 4, model: 'new', provider: 'pp', reasoning_effort: 'low' }))
    expect(useChat.getState()).toMatchObject({ revision: 7, generation: 4 })
    expect(useChat.getState().turn).toMatchObject({ model: 'new', provider: 'pp', effort: 'low' })
  })
  it('ignores model, provider and effort from an older revision, and does not take its fences', async () => {
    const { useChat } = await running()
    useChat.getState().onEvent(info({ revision: 7, execution_generation: 4, model: 'new', provider: 'pp', reasoning_effort: 'low' }))
    useChat.getState().onEvent(info({ revision: 6, execution_generation: 3, model: 'old', provider: 'oo', reasoning_effort: 'high' }))
    expect(useChat.getState()).toMatchObject({ revision: 7, generation: 4 })
    expect(useChat.getState().turn).toMatchObject({ model: 'new', provider: 'pp', effort: 'low' })
  })
})

describe('audit 48 B5: removing a staged image tells Hermes', () => {
  it('detach sends image.detach for an image chip only', async () => {
    const { useChat, of } = await chat()
    useChat.setState({ attachments: [{ name: 'a.png', size: 1, image: true, path: 'C:/a.png' }, { name: 'f.txt', size: 1, image: false, path: 'C:/f.txt', refText: '@file:C:/f.txt' }] })
    useChat.getState().detach(1)
    useChat.getState().detach(0)
    await flush()
    expect(of('image.detach')).toEqual([{ session_id: 'a', path: 'C:/a.png' }])
    expect(useChat.getState().attachments).toEqual([])
  })
  it('a refused detach is ignored', async () => {
    const { useChat } = await chat({ 'image.detach': () => { throw new Error('no') } })
    useChat.setState({ attachments: [{ name: 'a.png', size: 1, image: true, path: 'C:/a.png' }] })
    useChat.getState().detach(0)
    await flush()
    expect(useChat.getState().attachments).toEqual([])
    expect(USED_METHODS).toContain('image.detach')
  })
})
