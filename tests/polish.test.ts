import { describe, expect, it } from 'vitest'
import type { GNode } from '../src/shared/graph-types'
import { EMPTY_TURN, parseWait, reduceTurn } from '../src/renderer/chat/reduceTurn'
import { orbFor } from '../src/renderer/context/orbMap'
import { changesByDay, recentChanges } from '../src/renderer/graph/pulse'

const ev = (type: string, payload: any = {}) => ({ type, session_id: 's', payload }) as any

describe('parseWait', () => {
  it('splits the face from the verb', () => {
    expect(parseWait('( ͡° ͜ʖ ͡°) mulling...')).toEqual({ face: '( ͡° ͜ʖ ͡°)', verb: 'mulling' })
    expect(parseWait('(o_O) thinking hard…')).toEqual({ face: '(o_O)', verb: 'thinking hard' })
    expect(parseWait('pondering')).toEqual({ face: '', verb: 'pondering' })
  })
  it('gives nothing for a line without a short trailing verb', () => {
    expect(parseWait('')).toEqual({ face: '', verb: '' })
    expect(parseWait('12345')).toEqual({ face: '', verb: '' })
  })
})

describe('status word', () => {
  it('uses the harness verb while thinking and keeps it when the ticker clears', () => {
    let s = reduceTurn(EMPTY_TURN, ev('message.start'))
    s = reduceTurn(s, ev('thinking.delta', { text: '(o_o) mulling...' }))
    expect(orbFor(s).word).toBe('mulling')
    s = reduceTurn(s, ev('thinking.delta', { text: '' }))
    expect(orbFor(s).word).toBe('mulling')
  })
  it('names the tool family while a tool runs, and resets when the turn ends', () => {
    let s = reduceTurn(EMPTY_TURN, ev('message.start'))
    s = reduceTurn(s, ev('thinking.delta', { text: '(o_o) mulling...' }))
    s = reduceTurn(s, ev('tool.start', { tool_id: 't1', name: 'terminal' }))
    expect(orbFor(s).word).toBe('Computing')
    s = reduceTurn(s, ev('message.complete'))
    expect(s.verb).toBe('')
    expect(orbFor(s).word).toBe('Ready')
  })
  it('counts agent steps', () => {
    expect(reduceTurn(EMPTY_TURN, ev('agent.step', { iteration: 3 })).step).toBe(3)
  })
})

describe('knowledge pulse', () => {
  const now = new Date(2026, 10, 11, 15, 0, 0).getTime()
  const at = (daysAgo: number) => now - daysAgo * 24 * 3600 * 1000
  const node = (id: string, source: string, mtimeMs?: number, extra: Partial<GNode> = {}): GNode => ({ id, kind: 'note', source, group: 'g', title: id, degree: 0, mtimeMs, ...extra })
  const nodes = [node('a', 'hermes', at(0)), node('b', 'hermes', at(0)), node('c', 'notes', at(1)), node('old', 'notes', at(30)), node('none', 'notes'), node('q', 'hermes', at(0), { quiet: true })]

  it('buckets changes by local day and source, today last', () => {
    const days = changesByDay(nodes, now)
    expect(days).toHaveLength(14)
    expect(days[13]).toMatchObject({ total: 2, counts: { hermes: 2 } })
    expect(days[12]).toMatchObject({ total: 1, counts: { notes: 1 } })
    expect(days.reduce((sum, d) => sum + d.total, 0)).toBe(3)
  })
  it('lists the newest changes first and skips undated and quiet nodes', () => {
    expect(recentChanges(nodes, 3).map(n => n.id)).toEqual(['a', 'b', 'c'])
    expect(recentChanges(nodes).map(n => n.id)).not.toContain('none')
    expect(recentChanges(nodes).map(n => n.id)).not.toContain('q')
  })
})
