// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { coalesceDeltas } from '../src/renderer/chat/coalesce'
import { EMPTY_TURN } from '../src/renderer/chat/reduceTurn'
import { useChat } from '../src/renderer/chat/useChat'

const ev = (type: string, payload: Record<string, unknown> = {}, session = 'a') => ({ type, session_id: session, payload }) as never
let frames: FrameRequestCallback[] = []
let hidden = false
let writes = 0
let off = () => {}
let feed: ReturnType<typeof coalesceDeltas>
const frame = () => frames.splice(0).forEach(run => run(0))

beforeEach(() => {
  frames = []; hidden = false
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run))
  vi.stubGlobal('cancelAnimationFrame', () => { frames = [] })
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  useChat.setState({ sessionId: 'a', turn: { ...EMPTY_TURN, busy: true }, rows: [] })
  feed = coalesceDeltas(e => useChat.getState().onEvent(e))
  writes = 0
  off = useChat.subscribe(() => { writes += 1 })
})
afterEach(() => { off(); feed.dispose(); vi.unstubAllGlobals() })

describe('9. streamed text reaches the store once a frame', () => {
  it('writes 50 deltas of one frame once', () => {
    for (let i = 0; i < 50; i += 1) feed.push(ev('message.delta', { text: 'x' }))
    expect(writes).toBe(0)
    frame()
    expect(writes).toBe(1)
    expect(useChat.getState().turn.text).toBe('x'.repeat(50))
  })
  it('sends what is held before any other event of the session, so order stays', () => {
    feed.push(ev('reasoning.delta', { text: 'think' }))
    feed.push(ev('message.delta', { text: 'before ' }))
    feed.push(ev('message.delta', { text: 'it' }))
    feed.push(ev('tool.start', { tool_id: 't1', name: 'terminal' }))
    feed.push(ev('message.delta', { text: 'after' }))
    frame()
    expect(useChat.getState().turn.steps).toEqual([{ kind: 'thought', text: 'think' }, { kind: 'text', text: 'before it' }, { kind: 'tool', id: 't1' }, { kind: 'text', text: 'after' }])
  })
  it('holds nothing once the window is hidden, where no frame comes', () => {
    feed.push(ev('message.delta', { text: 'held ' }))
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    expect(useChat.getState().turn.text).toBe('held ')
    feed.push(ev('message.delta', { text: 'now' }))
    expect(useChat.getState().turn.text).toBe('held now')
  })
  it('is what the window\'s event feed goes through', () => {
    expect(readFileSync('src/renderer/App.tsx', 'utf8')).toContain('coalesceDeltas(')
  })
})
