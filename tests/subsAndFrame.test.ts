import { describe, expect, it } from 'vitest'
import { subCounts } from '../src/renderer/sessions/groupSessions'
import { clampFrame, MIN_H, MIN_W, placeFrame, rim } from '../src/renderer/ui/frame'

describe('sessions whose sub-agents are still working', () => {
  it('counts the live sub-agents by the session they work for', () => {
    expect(subCounts([{ owner_agent_session_id: 'local-a' }, { owner_agent_session_id: 'local-b' }, { owner_agent_session_id: 'local-a' }])).toEqual({ 'local-a': 2, 'local-b': 1 })
  })

  it('leaves out a sub-agent that names no session, and is empty when there is none', () => {
    expect(subCounts([{ owner_agent_session_id: null }, {}])).toEqual({})
    expect(subCounts(undefined)).toEqual({})
  })
})

describe('where a floating window stands', () => {
  const view = { width: 1700, height: 950 }

  it('opens centred, a little above the middle, when it was never placed', () => {
    expect(placeFrame(null, view)).toEqual({ x: 490, y: 76, w: 720, h: 684 })
  })

  it('opens where and as large as it was left', () => {
    expect(placeFrame({ x: 900, y: 40, w: 600, h: 500 }, view)).toEqual({ x: 900, y: 40, w: 600, h: 500 })
  })

  it('comes back inside an app window that has been made smaller since', () => {
    const frame = placeFrame({ x: 1500, y: 800, w: 1400, h: 800 }, { width: 1000, height: 600 })
    expect(frame.w).toBe(976) // never wider than the app window allows
    expect(frame.h).toBe(576)
    expect(frame.x).toBeLessThanOrEqual(1000 - 120) // enough of the title bar to take hold of
    expect(frame.y).toBeLessThanOrEqual(600 - 44)
  })

  it('never lets the title bar leave the app window while it is dragged', () => {
    const frame = { x: 0, y: 0, w: 720, h: 500 }
    expect(clampFrame({ ...frame, x: -5000, y: -300 }, view)).toMatchObject({ x: 120 - 720, y: 2 })
    expect(clampFrame({ ...frame, x: 5000, y: 5000 }, view)).toMatchObject({ x: 1700 - 120, y: 950 - 44 })
  })

  it('never opens smaller than it can be used, whatever was saved', () => {
    expect(placeFrame({ w: 10, h: 10 }, view)).toMatchObject({ w: MIN_W, h: MIN_H })
    expect(placeFrame({ x: Number.NaN, w: 'wide' as unknown as number }, view)).toMatchObject({ x: 490, w: 720 })
  })
})

describe('the sub-agents shown for the open conversation', () => {
  const row = (id: string, status = 'running') => ({ id, index: 0, goal: 'heard of', status, log: [] })

  it('adds the ones the gateway lists that this window has not heard from, as working, numbered by their id, with last_tool', async () => {
    const { withLiveSubs } = await import('../src/renderer/context/subs')
    const out = withLiveSubs([row('sa-0-aaaa')], [{ subagent_id: 'sa-0-aaaa', goal: 'listed', last_tool: 'web_search' }, { subagent_id: 'sa-2-bbbb', goal: 'Build it', model: 'm', last_tool: 'terminal' }, { subagent_id: 'odd-id' }])
    expect(out.map(s => [s.id, s.index, s.status, s.goal, s.tool])).toEqual([['sa-0-aaaa', 0, 'running', 'heard of', 'web_search'], ['sa-2-bbbb', 2, 'running', 'Build it', 'terminal'], ['odd-id', 2, 'running', '', undefined]])
  })

  it('changes nothing when every listed one is known, and never brings a finished one back', async () => {
    const { withLiveSubs } = await import('../src/renderer/context/subs')
    const rows = [row('sa-0-aaaa', 'completed')]
    expect(withLiveSubs(rows, [{ subagent_id: 'sa-0-aaaa' }])).toBe(rows)
    expect(withLiveSubs(rows, [])).toBe(rows)
  })
})

describe('the edge of a popup in a window of its own', () => {
  it('stands clear of Windows\' border by whole screen pixels at every scale', () => {
    expect(rim(1)).toEqual({ top: 1, far: 0 })
    for (const scale of [1.25, 1.5, 1.75]) for (const v of Object.values(rim(scale))) expect(v * scale).toBeCloseTo(Math.round(v * scale))
    expect(rim(1.5).top * 1.5).toBeCloseTo(2)
  })
})
