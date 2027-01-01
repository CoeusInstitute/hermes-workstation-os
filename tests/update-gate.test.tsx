// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attach, dial } from '../src/main/attach'
import { registerOpsIpc } from '../src/main/ops'
import { createUpdateGate, readActiveWork, updateFailureReason } from '../src/main/updateGate'
import { Maintenance, useMaintenance } from '../src/renderer/backend/Maintenance'
import { useOps, watchOps, workLine } from '../src/renderer/backend/ops'
import type { UpdateGateState, UpdateWork } from '../src/shared/types'

const http = vi.hoisted(() => vi.fn())
vi.mock('../src/main/hermesHttp', () => ({ hermesFetchJson: http, stopTickets: vi.fn() }))
vi.mock('electron', () => ({ app: {} }))
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); http.mockReset(); dial.held = false
  useMaintenance.setState({ open: false }); useOps.setState(useOps.getInitialState(), true)
})

const render_: UpdateWork = { kind: 'process', title: 'bash rest.sh', sessionId: null, tool: null, elapsedS: 44_700, waitingForUser: false }
const setup = (answers: Array<UpdateWork[] | Error>, launch = vi.fn(async () => {})) => {
  const seen: Array<UpdateGateState | null> = []
  const work = vi.fn(async () => { const next = answers.length > 1 ? answers.shift()! : answers[0]; if (next instanceof Error) throw next; return next })
  return { gate: createUpdateGate({ work, launch, changed: s => seen.push(s) }), seen, work, launch }
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

describe('an update waits for Hermes to be idle, in sight', () => {
  it('starts at once when Hermes is idle', async () => {
    const { gate, launch } = setup([[]])
    expect(await gate.begin()).toBe(false)
    expect(launch).toHaveBeenCalledTimes(1)
    expect(gate.state()?.phase).toBe('handed-over')
  })

  // 2026-12-29: a background render from the evening before held the update, its end began a turn of half an hour, and Hermes gave up.
  it('outlasts a background command and the turn its end starts, then counts down and starts once', async () => {
    const turn: UpdateWork = { ...render_, kind: 'chat', title: 'Meander' }
    const { gate, launch, seen } = setup([[render_], [render_], [], [turn], [turn], [], []])
    expect(await gate.begin()).toBe(true)
    await pass(5_000); expect(gate.state()).toMatchObject({ phase: 'waiting', work: [render_] })
    await pass(5_000); expect(gate.state()?.phase).toBe('countdown')
    await pass(10_000); expect(gate.state()).toMatchObject({ phase: 'waiting', work: [turn] }) // work began during the countdown
    expect(launch).not.toHaveBeenCalled()
    await pass(10_000); expect(gate.state()?.phase).toBe('countdown')
    await pass(10_000)
    expect(launch).toHaveBeenCalledTimes(1)
    expect(seen.map(s => s?.phase)).not.toContain('failed')
  })

  it('never takes silence for idle, and keeps the last list while Hermes does not answer', async () => {
    const { gate, launch } = setup([[render_], new Error('500: busy')])
    await gate.begin()
    await pass(60_000)
    expect(launch).not.toHaveBeenCalled()
    expect(gate.state()).toMatchObject({ phase: 'waiting', work: [render_], detail: '500: busy' })
  })

  it('is taken back while it waits or counts down, and not after the updater has started', async () => {
    const { gate, launch, work } = setup([[render_], []])
    await gate.begin(); await pass(5_000)
    expect(gate.state()?.phase).toBe('countdown')
    expect(gate.cancel()).toBe(true)
    const asked = work.mock.calls.length
    await pass(120_000)
    expect(launch).not.toHaveBeenCalled()
    expect(work.mock.calls.length).toBe(asked) // nothing polls when nothing waits
    const other = setup([[]]); await other.gate.begin()
    expect(other.gate.cancel()).toBe(false)
  })

  it('taken back during the first question, it starts nothing, and that question\'s failure disturbs no later update', async () => {
    let fail!: (e: Error) => void
    const work = vi.fn<() => Promise<UpdateWork[]>>().mockImplementationOnce(() => new Promise((_, reject) => { fail = reject })).mockResolvedValue([render_])
    const launch = vi.fn(async () => {})
    const gate = createUpdateGate({ work, launch, changed: () => {} })
    const first = gate.begin()
    gate.cancel()
    expect(await gate.begin()).toBe(true)
    fail(new Error('500'))
    expect(await first).toBe(true)
    expect(gate.state()?.phase).toBe('waiting')
    expect(launch).not.toHaveBeenCalled()
  })

  it('a second start is refused, and one that cannot start leaves nothing behind', async () => {
    const { gate } = setup([[render_]])
    await gate.begin()
    await expect(gate.begin()).rejects.toThrow(/already/)
    await expect(gate.force()).rejects.toThrow(/already/)
    const bad = setup([[]], vi.fn(async () => { throw new Error('Another Hermes update is already running') }))
    await expect(bad.gate.begin()).rejects.toThrow('Another Hermes update')
    expect(bad.gate.state()).toBeNull()
    const late = setup([[render_], []], vi.fn(async () => { throw new Error('Desktop did not close') }))
    await late.gate.begin(); await pass(15_000)
    expect(late.seen.at(-1)).toMatchObject({ phase: 'failed', detail: 'Desktop did not close' })
    expect(late.gate.state()).toBeNull()
  })
})

it('reads Hermes\'s list, and refuses an answer that is not one', () => {
  expect(readActiveWork({ active_work: [{ kind: 'process', title: ' bash\n rest.sh ', session_id: 's', elapsed_s: 12.4, waiting_for_user: false }, null], count: 2 })).toEqual([
    { kind: 'process', title: 'bash rest.sh', sessionId: 's', tool: null, elapsedS: 12, waitingForUser: false },
    { kind: 'work', title: '', sessionId: null, tool: null, elapsedS: null, waitingForUser: false }
  ])
  expect(readActiveWork({ active_work: [{ kind: 'delegation', title: 'x'.repeat(80) }] })[0].title).toBe(`${'x'.repeat(80)}…`)
  for (const bad of [null, {}, { active_work: 'none' }]) expect(() => readActiveWork(bad)).toThrow()
  expect(workLine(render_)).toEqual({ title: 'bash rest.sh', detail: 'Background command · 12 h 25 min' })
  expect(workLine({ ...render_, kind: 'new_kind', title: '', elapsedS: 5, waitingForUser: true })).toEqual({ title: 'Work in Hermes', detail: 'waits for your answer · 5 s' })
})

it('says why an update stopped, from the last run in Hermes\'s log only', () => {
  const at = Date.parse('2026-12-29T09:07:45')
  const log = ['=== hermes update started 2026-12-28T10:00:00 ===', '✗ An old fault', '=== hermes update started 2026-12-29T09:07:49 ===', '☤ Updating Hermes Agent...', '  ⏳ still waiting for idle — 6s left (gateway PID(s): 23776)', '✗ Gateway work is still active; nothing was stopped. Retry later or use --force.', ''].join('\r\n')
  expect(updateFailureReason(log, at)).toMatch(/still working when its updater stopped waiting\. Nothing was changed/)
  expect(updateFailureReason(log.replace(/✗ Gateway.*/, '✗ No space left on device'), at)).toBe('Hermes was not updated: No space left on device')
  expect(updateFailureReason(log.replace(/✗ Gateway.*/, ''), at)).toBeNull()
  expect(updateFailureReason(log, at + 24 * 3_600_000)).toBeNull()
  expect(updateFailureReason('', at)).toBeNull()
})

describe('main', () => {
  const sender = {}
  const register = () => {
    const handlers: Record<string, (...args: any[]) => any> = {}
    registerOpsIpc({ handle: (k: string, fn: any) => { handlers[k] = fn } } as never, () => ({ webContents: Object.assign(sender, { send: vi.fn() }), isDestroyed: () => false }) as never, new EventEmitter())
    return handlers
  }
  it('answers the window only, waits while Hermes works, blocks other operations meanwhile, and lets go on Cancel', async () => {
    vi.useRealTimers()
    http.mockImplementation(async (path: string) => path.includes('active-work') ? { active_work: [{ kind: 'chat', title: 'Meander' }] } : { update_available: true, can_apply: true, branch: 'main' })
    const h = register()
    for (const channel of ['update:work', 'update:gate', 'update:cancel']) expect(() => h[channel]({ sender: {} })).toThrow(/workstation window/)
    expect(await h['update:start']({ sender }, { closeDesktop: true, target: 'main', rollback: false })).toMatchObject({ waiting: true })
    expect(() => h['ops:run']({ sender }, 'doctor')).toThrow(/still running/)
    await expect(h['update:start']({ sender }, { target: 'main', rollback: false })).rejects.toThrow(/already waiting/)
    expect(h['ops:post-update']({ sender })).toBeNull()
    expect(h['update:cancel']({ sender })).toBe(true)
    expect(h['update:gate']({ sender })).toBeNull()
    expect(await h['update:start']({ sender }, { closeDesktop: true, target: 'main', rollback: false })).toMatchObject({ waiting: true }) // and it can be started again
    h['update:cancel']({ sender })
  })
  it('a gateway that is down or too old to be asked has no work to wait for; one that fails is not idle', async () => {
    vi.useRealTimers()
    const h = register()
    http.mockRejectedValue(new Error('404: Not Found'))
    expect(await h['update:work']({ sender })).toEqual([])
    vi.stubGlobal('fetch', async () => { throw new TypeError('fetch failed') })
    http.mockRejectedValue(new Error('connect ECONNREFUSED'))
    expect(await h['update:work']({ sender })).toEqual([])
    vi.stubGlobal('fetch', async () => ({ ok: true }))
    http.mockRejectedValue(new Error('500: broken'))
    await expect(h['update:work']({ sender })).rejects.toThrow('500')
    vi.stubGlobal('fetch', async () => { throw new DOMException('slow', 'TimeoutError') })
    await expect(h['update:work']({ sender })).rejects.toThrow('500')
  })
  it('does not dial a gateway it has stopped for the update', async () => {
    dial.held = true
    await expect(attach(false, true)).rejects.toThrow('update_paused')
  })
})

describe('Maintenance', () => {
  const open = async (work: UpdateWork[]) => {
    const update = vi.fn(async () => ({ reopens: true, waiting: work.length > 0 }))
    const updateCancel = vi.fn(async () => true)
    vi.stubGlobal('ops', { status: async () => ({ desktopRunning: false }), updateWork: async () => work, update, updateCancel })
    useOps.setState({ updateInfo: { update_available: true, can_apply: true, channel_selectable: true, branch: 'main', behind: 5 } })
    useMaintenance.setState({ open: true })
    await act(async () => { render(<Maintenance />) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Update now' })) })
    return { update, updateCancel }
  }
  it('names what is running and offers to wait or, on a second click, to stop it', async () => {
    const { update } = await open([render_])
    expect(screen.getByText('bash rest.sh')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop it and update' }))
    expect(update).not.toHaveBeenCalled()
    await act(async () => { await pass(700) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Click again to stop it' })) })
    expect(update).toHaveBeenCalledWith({ closeDesktop: true, target: 'main', rollback: false, stopWork: true })
  })
  it('waits with the list in sight and a way back', async () => {
    const { update, updateCancel } = await open([render_])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Update when idle' })) })
    expect(update).toHaveBeenCalledWith({ closeDesktop: true, target: 'main', rollback: false })
    await act(async () => { useOps.setState({ gate: { phase: 'waiting', since: 1, work: [render_] } }) })
    expect(screen.getByText('bash rest.sh')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel update' }))
    expect(updateCancel).toHaveBeenCalled()
  })
  it('offers neither when Hermes is idle', async () => {
    await open([])
    expect(screen.queryByText(/Stop it/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Update Hermes' })).toBeTruthy()
  })
})

it('says when the countdown begins, once, with a way back, and why an update did not start', () => {
  let on!: (s: UpdateGateState | null) => void
  const updateCancel = vi.fn(async () => true)
  vi.stubGlobal('ops', { state: async () => null, onLine: () => () => {}, onDone: () => () => {}, updateGate: async () => null, updateCancel, onUpdateGate: (fn: typeof on) => { on = fn; return () => {} }, onUpdateEnded: () => () => {} })
  vi.stubGlobal('gw', { status: async () => ({ state: 'connecting' }), onStatus: () => () => {} })
  const toasts: any[] = []
  const hear = (e: Event) => { toasts.push((e as CustomEvent).detail) }
  window.addEventListener('hw:toast', hear)
  const off = watchOps()
  on({ phase: 'countdown', since: 1, work: [] }); on({ phase: 'countdown', since: 1, work: [] })
  expect(toasts).toHaveLength(1)
  toasts[0].onAction(); expect(updateCancel).toHaveBeenCalled()
  on({ phase: 'failed', since: 1, work: [], detail: 'Hermes Desktop did not close' })
  expect(useOps.getState()).toMatchObject({ gate: null, updateMessage: { ok: false, text: expect.stringContaining('did not close') } })
  off(); window.removeEventListener('hw:toast', hear)
})
