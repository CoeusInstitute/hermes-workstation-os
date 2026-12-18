import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { leaveQuietWindow } from './quietWindow'
import { composeInto } from '../src/renderer/palette/paletteLogic'
import { EMPTY_TURN, heldRequest, noticeText, reduceTurn } from '../src/renderer/chat/reduceTurn'
import { applyToSession } from '../src/renderer/sessions/rowActions'
import { untagged } from '../src/renderer/sessions/exportSession'
import { adoptWatch, resetWatch } from '../src/renderer/sessions/watch'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')
const ev = (type: string, payload: Record<string, unknown> = {}, session_id = 'a') => ({ type, session_id, payload }) as any

// The real chat store against a scripted gateway: `script` answers each method, `calls` records them.
async function chatWith(script: Record<string, (params: any) => unknown>) {
  vi.resetModules()
  const calls: Array<[string, any]> = []
  vi.stubGlobal('window', {
    gw: { request: async (method: string, params: any) => { calls.push([method, params]); const answer = script[method]; return answer ? answer(params) : {} } },
    shell: { sessionCost: async () => 0, sessionFigures: async () => ({}) }
  })
  const { useChat } = await import('../src/renderer/chat/useChat')
  return { useChat, calls }
}
const snapshot = { subscription_id: 'sub1', execution_generation: 1, revision: 1, running: false }

afterEach(() => { vi.unstubAllGlobals(); leaveQuietWindow(); resetWatch() })

describe('audit 33, lane B: conversation column, sessions, shell', () => {
  it('B1: a clarify batch that arrives before session.resume replies survives the attach', async () => {
    let chat: any
    const made = await chatWith({
      'session.transcript': () => ({ rows: [] }),
      'session.resume': () => {
        chat.getState().onEvent(ev('clarify_batch.request', { request_id: 'r1', questions: [{ qid: 'q', question: 'Which?' }] }))
        return snapshot
      },
      'prompt.submit': () => ({ status: 'started' })
    })
    chat = made.useChat
    await chat.getState().open('a')
    await chat.getState().send('hi')
    expect(chat.getState().turn.prompt?.kind).toBe('clarify_batch')
    expect(heldRequest({ kind: 'clarify', promptId: 'p', generation: 0 })).toBeNull()
  })

  it('only voice submissions set the per-turn voice route, including when queued', async () => {
    const { useChat, calls } = await chatWith({ 'session.transcript': () => ({ rows: [] }), 'session.resume': () => snapshot,
      'prompt.submit': () => ({ status: 'started' }) })
    await useChat.getState().open('a')
    await useChat.getState().send('spoken', undefined, true)
    await useChat.getState().send('typed')
    await useChat.getState().send('next spoken', undefined, true)
    const submitted = calls.filter(([m]) => m === 'prompt.submit').map(([, params]) => params)
    expect(submitted.map(p => p.voice_turn)).toEqual([true, undefined, true])
    expect(submitted[2].queued).toBe(true)
  })

  it('B7: a cancel names the request by `id`; another request leaves the card up', () => {
    const asked = reduceTurn(EMPTY_TURN, ev('clarify_batch.request', { request_id: 'r1', questions: [] }))
    expect(reduceTurn(asked, ev('request.cancel', { id: 'other', method: 'preview.act', reason: 'x' })).prompt).not.toBeNull()
    expect(reduceTurn(asked, ev('request.cancel', { id: 'r1', method: 'clarify', reason: 'timeout' })).prompt).toBeNull()
    expect(reduceTurn(asked, ev('request.cancel', {})).prompt).toBeNull()
    expect(read('src/main/gateway.ts')).toMatch(/request\.cancel' && typeof event\.payload\?\.id === 'string'\)\s*\{?\s*openRequests\.delete\(event\.payload\.id\)/)
  })

  it('B2: a reply that was not streamed shows after tool rows', async () => {
    const { useChat } = await chatWith({ 'session.transcript': () => ({ rows: [] }) })
    await useChat.getState().open('a')
    for (const e of [ev('message.start'), ev('tool.start', { tool_id: 't1', name: 'read_file' }), ev('tool.complete', { tool_id: 't1' }), ev('message.complete', { text: 'The reply' })]) useChat.getState().onEvent(e)
    expect(useChat.getState().rows.filter(r => r.role === 'assistant').map(r => r.text)).toEqual(['The reply'])
    // streamed text is not added twice
    for (const e of [ev('message.start'), ev('message.delta', { text: 'Streamed' }), ev('message.complete', { text: 'Streamed' })]) useChat.getState().onEvent(e)
    expect(useChat.getState().rows.filter(r => r.text === 'Streamed')).toHaveLength(1)
  })

  it('B3: session.reclaimed drops the subscription so the next send resumes', async () => {
    const { useChat, calls } = await chatWith({ 'session.transcript': () => ({ rows: [] }), 'session.resume': () => snapshot, 'prompt.submit': () => ({ status: 'started' }) })
    await useChat.getState().open('a')
    await useChat.getState().send('one')
    expect(useChat.getState().subscriptionId).toBe('sub1')
    useChat.getState().onEvent(ev('session.reclaimed', { session_id: 'other', stored_session_id: 'other', reason: 'idle_timeout' }, ''))
    expect(useChat.getState().subscriptionId).toBe('sub1') // another session
    useChat.getState().onEvent(ev('session.reclaimed', { session_id: 'a', stored_session_id: 'a', reason: 'idle_timeout' }, ''))
    expect(useChat.getState().subscriptionId).toBeNull()
    await useChat.getState().send('two')
    expect(calls.filter(([m]) => m === 'session.resume')).toHaveLength(2)
    expect(read('src/shared/used-contract.ts')).toMatch(/'session\.reclaimed'/)
  })

  it('B4: a watched session is not detached by a row action', async () => {
    adoptWatch('id1', 's1', EMPTY_TURN)
    const calls: string[] = []
    const request = (async (method: string) => { calls.push(method); return method === 'session.resume' ? { revision: 7, subscription_id: 's1' } : {} }) as any
    await applyToSession(request, 'id1', 'pin')
    expect(calls).toEqual(['session.resume', 'session.mutate'])
  })

  it('B5: the JSON export strips the prompt tag from user rows', () => {
    const rows = [{ role: 'user', text: 'hello\n[workstation-ui: tabs=1]' }, { role: 'assistant', text: 'x [workstation-ui: no]' }] as any
    expect(untagged(rows).map(r => r.text)).toEqual(['hello', 'x [workstation-ui: no]'])
    expect(read('src/renderer/sessions/exportSession.ts')).toMatch(/messages: untagged\(rows\)/)
  })

  it('B6: a create that ends while the screen shows a new conversation is adopted', async () => {
    let finish!: (value: unknown) => void
    const { useChat } = await chatWith({
      'session.create': () => new Promise(resolve => { finish = resolve }),
      'session.transcript': () => ({ rows: [] }),
      'prompt.submit': () => ({ status: 'started' })
    })
    const chat = useChat.getState()
    chat.prepare() // first keystroke in a new conversation
    await chat.open('other')
    await chat.open(null) // New session, typed and sent before the create ended
    const sent = chat.send('hello')
    await new Promise(resolve => setTimeout(resolve, 0))
    finish({ session_id: 'new1', subscription_id: 'sn', execution_generation: 1, revision: 1 })
    await sent
    expect(useChat.getState().sessionId).toBe('new1')
    expect(useChat.getState().subscriptionId).toBe('sn')
  })

  it('B6: a message sent while another session is on screen still goes to the new one without taking the screen', async () => {
    let finish!: (value: unknown) => void
    const { useChat, calls } = await chatWith({
      'session.create': () => new Promise(resolve => { finish = resolve }),
      'session.transcript': () => ({ rows: [] }),
      'prompt.submit': () => ({ status: 'started' })
    })
    const chat = useChat.getState()
    chat.prepare()
    const sent = chat.send('hello')
    await new Promise(resolve => setTimeout(resolve, 0))
    await chat.open('other')
    finish({ session_id: 'new1', subscription_id: 'sn', execution_generation: 1, revision: 1 })
    await sent
    expect(useChat.getState().sessionId).toBe('other')
    expect(calls.find(([m]) => m === 'prompt.submit')?.[1].session_id).toBe('new1')
  })

  it('B8: a prompt expands the collapsed conversation column', () => {
    expect(read('src/renderer/shell/AppShell.tsx')).toMatch(/state\.turn\.prompt && !before\.turn\.prompt\) rightRef\.current\?\.expand\(\)/)
  })

  it('B9: a failed session creation says the attachment was not attached', async () => {
    const { useChat } = await chatWith({ 'session.create': () => { throw new Error('gateway down') } })
    await useChat.getState().attach([{ name: 'a.txt', size: 1, image: false, path: 'C:/a.txt' } as any])
    expect(useChat.getState().error).toMatch(/a\.txt was not attached: gateway down/)
    await useChat.getState().attachBlob('p.png', 'AAAA', 4)
    expect(useChat.getState().error).toMatch(/p\.png was not attached: gateway down/)
  })

  it('B10: Stop before the session exists says so instead of doing nothing', async () => {
    const { useChat } = await chatWith({})
    await expect(useChat.getState().stop()).rejects.toThrow(/still starting/)
  })

  it('B11: a palette command goes before an unsent draft; annotations still follow it', () => {
    expect(composeInto('', '/plan ', false)).toBe('/plan ')
    expect(composeInto('my draft', '/plan ', false)).toBe('/plan my draft')
    expect(composeInto('my draft', 'notes', true)).toBe('my draft\n\nnotes')
    expect(read('src/renderer/chat/Composer.tsx')).toMatch(/setText\(current => composeInto\(current, next, append\)\)/)
  })

  it('B12: goal and loop status lines and warnings become notice text; chatter does not', () => {
    expect(noticeText(ev('status.update', { kind: 'goal', text: ' Goal met ' }))).toBe('Goal met')
    expect(noticeText(ev('status.update', { kind: 'heartbeat', text: '♥ firing' }))).toBe('')
    expect(noticeText(ev('notification.show', { level: 'warn', text: 'Stayed on a model' }))).toBe('Stayed on a model')
    expect(noticeText(ev('notification.show', { level: 'info', text: 'Still starting' }))).toBe('')
    expect(read('src/shared/used-contract.ts')).toMatch(/'notification\.show'/)
  })

  it('G6: Escape in an empty field stops a running turn and the button says so', () => {
    const src = read('src/renderer/chat/Composer.tsx')
    expect(src).toMatch(/event\.key === 'Escape' && turn\.busy && !text\) \{ event\.preventDefault\(\); if \(!pane && isSpeaking\(\)\) stopSpeech\(\); else stopTurn\(\)/)
    expect(src).toMatch(/title="Stop the running reply\.[^"]*Esc does it too/)
  })

  it('G4: full-text search is a window-only main handler, capped, and the sidebar debounces it', () => {
    const api = read('src/main/hermesApi.ts')
    expect(api).toMatch(/ipcMain\.handle\('sessions:search', async \(event, q: unknown\) => \{\s*fromWindow\(event\)/)
    expect(api).toMatch(/\.slice\(0, 200\)/)
    expect(api).toMatch(/\/api\/sessions\/search\?q=\$\{encodeURIComponent\(text\)\}&limit=30/)
    expect(read('src/preload/index.ts')).toMatch(/exposeInMainWorld\('sessionSearch'/)
    const sidebar = read('src/renderer/sessions/Sidebar.tsx')
    expect(sidebar).toMatch(/needle\.length < 3/)
    expect(sidebar).toMatch(/, 300\)/)
    expect(sidebar).toMatch(/In all sessions/)
  })

  it('G1 (changed in audit 36 H2): /undo, /retry, /steer and /queue run in this window, so no failure sends the user to Desktop', async () => {
    const { slashFailure } = await import('../src/renderer/chat/useChat')
    expect(slashFailure('/undo 2', 'refused')).toBe('/undo failed: refused')
    expect(slashFailure('/model x', 'boom')).toBe('/model failed: boom')
  })
})