// @vitest-environment jsdom
// Revision 135: the session list marks a conversation whose background process runs while no turn does, and asks Hermes
// about processes on changes and on a clock only while one runs.
import { act, cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { matchesFilters, type SessionRow, statusOf } from '../src/renderer/sessions/groupSessions'

const row = (session_id: string, over: Partial<SessionRow> = {}): SessionRow => ({ session_id, title: session_id, source: 'local', model: 'm', message_count: 2, running: false, started_at: Date.now() / 1000, ...over })
const proc = (status = 'running') => ({ session_id: 'proc_1', command: 'cd /x && python studio.py bring', status, exit_code: status === 'running' ? null : 0, started_epoch: 1, exited_at: status === 'running' ? null : 2 })
const flush = () => vi.advanceTimersByTimeAsync(0)

/** `live` are the conversations Hermes holds; `jobs` what `process.list` answers for each. */
function gateway() {
  const state = { live: [row('job'), row('idle')], stored: [row('old')], jobs: { job: [proc()] } as Record<string, unknown[]>, asked: [] as string[], emit: (_: unknown) => {} }
  Object.assign(window, {
    gw: {
      request: async (method: string, params: any) => {
        if (method === 'session.list') return { sessions: params.scope === 'stored' ? state.stored : state.live }
        if (method === 'process.list') { state.asked.push(params.session_id); return { processes: state.jobs[params.session_id] ?? [] } }
        return method === 'delegation.status' ? { active: [] } : {}
      },
      onEvent: (fn: (ev: unknown) => void) => { state.emit = fn; return () => {} },
      onStatus: () => () => {}
    },
    shell: { sessionCosts: async () => ({}) },
    viewportKeys: { onShortcut: () => () => {} },
    project: { status: async () => ({ repo: false, error: '', none: true }) }
  })
  return state
}

afterEach(() => { cleanup(); vi.useRealTimers() })

describe('rev 135: background processes in the session list', () => {
  it('counts as Running, never as Idle, and still as Unread', () => {
    const busy = row('a', { background: ['x'] })
    expect(statusOf(busy, {})).toBe('running')
    expect(matchesFilters(busy, { statuses: ['idle'] })).toBe(false)
    const unread = { unread: new Set(['a']) }
    expect(matchesFilters(busy, { ...unread, statuses: ['unread'] })).toBe(true)
    expect(matchesFilters(busy, { ...unread, statuses: ['running'] })).toBe(true)
  })

  it('reads live rows once, then only what changed, and polls only the rows with a process running', async () => {
    vi.useFakeTimers()
    vi.resetModules()
    const gw = gateway()
    const { useSessions } = await import('../src/renderer/sessions/useSessions')
    const background = () => useSessions.getState().rows.find(r => r.session_id === 'job')!.background
    await useSessions.getState().load(); await flush()
    expect(gw.asked.sort()).toEqual(['idle', 'job']) // never the stored one, which Hermes would refuse
    expect(background()).toEqual(['python studio.py bring'])
    gw.asked.length = 0
    await useSessions.getState().load(); await flush()
    expect(gw.asked).toEqual([]) // nothing moved
    await vi.advanceTimersByTimeAsync(5000)
    expect(gw.asked).toEqual(['job'])
    gw.jobs.job = [proc('exited')]
    await vi.advanceTimersByTimeAsync(5000)
    expect(background()).toBeUndefined()
    gw.asked.length = 0
    await vi.advanceTimersByTimeAsync(600_000)
    expect(gw.asked).toEqual([]) // no idle polling
    gw.live = [row('job'), row('idle', { message_count: 4 })] // a turn ran there
    await useSessions.getState().load(); await flush()
    expect(gw.asked).toEqual(['idle'])
  })

  it('draws the marching square for a quiet row only, and names the process', async () => {
    vi.useFakeTimers()
    vi.resetModules()
    const gw = gateway()
    const { useSessions } = await import('../src/renderer/sessions/useSessions')
    const { Sidebar } = await import('../src/renderer/sessions/Sidebar')
    const { container } = render(createElement(Sidebar))
    const settle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(400); await useSessions.getState().load(); await flush() }) }
    await settle()
    const at = (id: string) => container.querySelector(`[data-session="${id}"]`)!
    expect(at('job').querySelector('[data-job-mark]')).toBeTruthy()
    expect(at('job').querySelector('[title="Running in the background: python studio.py bring"]')).toBeTruthy()
    expect(at('job').textContent).toContain('1 background job · m · 2 messages')
    expect(at('idle').querySelector('[data-job-mark]')).toBeNull()
    expect(at('idle').textContent).not.toContain('background')
    // the dot pulses blue for a background process as it does for a turn
    expect(at('job').querySelector('[data-dot="working"].session-dot-working.session-dot-pulse[title="A background process is running in this session"]')).toBeTruthy()
    expect(at('idle').querySelector('[data-dot="working"]')).toBeNull()
    gw.live = [row('job', { running: true }), row('idle')]
    await settle()
    expect(at('job').querySelector('[data-job-mark]')).toBeNull() // the turn's own signs take over
    expect(at('job').textContent).toContain('1 background job')
  })
})
