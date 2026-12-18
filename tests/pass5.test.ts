import { describe, expect, it } from 'vitest'
import { cleanEnv } from '../src/main/attach'
import { pickBounds } from '../src/main/bounds'
import { cachePercent } from '../src/main/stats'
import { shouldAttach } from '../src/renderer/chat/attachPolicy'
import { EMPTY_TURN, reduceTurn } from '../src/renderer/chat/reduceTurn'
import { mergeLatest } from '../src/renderer/chat/useChat'

describe('shouldAttach', () => {
  it('does not attach when an idle session is merely selected', () => expect(shouldAttach({ running: false }, 'select')).toBe(false))
  it('attaches to watch a running session', () => expect(shouldAttach({ running: true }, 'select')).toBe(true))
  it('attaches when the list reports the open session started running', () => expect(shouldAttach({ running: true }, 'list-update')).toBe(true))
  it('always attaches before a send', () => expect(shouldAttach({ running: false }, 'send')).toBe(true))
  it('treats an unknown row as idle', () => expect(shouldAttach(undefined, 'select')).toBe(false))
})

describe('cachePercent', () => {
  it('is the cached share of all prompt tokens', () => {
    expect(cachePercent(112, 10251778, 714612)).toBe(93)
    expect(cachePercent(0, 0, 0)).toBeUndefined()
  })
})

describe('mergeLatest', () => {
  const row = (id: number) => ({ role: 'user' as const, row_id: id })
  it('keeps rows loaded from further back', () => {
    const out = mergeLatest({ rows: [row(1), row(2), row(3), row(4)], olderCursor: null }, { rows: [row(3), row(4), row(5)], next_cursor: 'c' })
    expect(out.rows.map(r => r.row_id)).toEqual([1, 2, 3, 4, 5])
    expect(out.olderCursor).toBeNull()
  })
  it('takes the page and its cursor when nothing older is on screen', () => {
    const out = mergeLatest({ rows: [row(3), row(4)], olderCursor: 'old' }, { rows: [row(3), row(4), row(5)], next_cursor: 'c' })
    expect(out.rows.map(r => r.row_id)).toEqual([3, 4, 5])
    expect(out.olderCursor).toBe('c')
  })
})

describe('prompts', () => {
  const ev = (type: string, payload: any = {}) => ({ type, session_id: 's', payload }) as any
  it('carries multi-select on a question', () => {
    const s = reduceTurn(EMPTY_TURN, ev('clarify.request', { prompt_id: 'p', question: 'Pick any', choices: ['X', 'Y'], multi_select: true }))
    expect(s.prompt).toMatchObject({ kind: 'clarify', multiSelect: true, choices: ['X', 'Y'] })
  })
  it('flags a request it has no card for, and clears it when the turn ends', () => {
    let s = reduceTurn(EMPTY_TURN, ev('connection.request', {}))
    expect(s.notice).toBe('connection.request')
    s = reduceTurn(s, ev('message.start'))
    expect(s.notice).toBeNull()
  })
})

describe('cleanEnv', () => {
  it('drops Electron, npm and Vite variables and keeps the rest', () => {
    expect(cleanEnv({ PATH: 'p', ELECTRON_RUN_AS_NODE: '1', npm_config_x: 'y', VITE_A: 'b', NODE_OPTIONS: '--x', NODE_ENV: 'production', INIT_CWD: 'c', HERMES_HOME: 'h' }))
      .toEqual({ PATH: 'p', HERMES_HOME: 'h' })
  })
})

describe('pickBounds', () => {
  const primary = { x: 0, y: 0, width: 3840, height: 1600 }
  it('restores a window that is still on a display', () => {
    expect(pickBounds({ bounds: { x: 100, y: 50, width: 1680, height: 1000 }, maximized: true }, [primary])).toEqual({ bounds: { x: 100, y: 50, width: 1680, height: 1000 }, maximized: true })
  })
  it('refuses a window left on a display that is gone', () => {
    expect(pickBounds({ bounds: { x: -2160, y: 0, width: 1680, height: 1000 }, maximized: false }, [primary])).toBeNull()
  })
  it('refuses junk', () => {
    expect(pickBounds(null, [primary])).toBeNull()
    expect(pickBounds({ bounds: { x: 0, y: 0, width: 10, height: 10 } }, [primary])).toBeNull()
  })
})
