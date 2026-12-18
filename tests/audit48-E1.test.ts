// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fetched = vi.fn(async (_path: string, _opts?: unknown): Promise<unknown> => ({ ok: true }))
const attached = vi.fn(async (_start: boolean, _recover: boolean): Promise<unknown> => ({}))
vi.mock('../src/main/hermesHttp', () => ({ hermesFetchJson: (path: string, opts?: unknown) => fetched(path, opts) }))
vi.mock('../src/main/attach', async importOriginal => ({ ...(await importOriginal<object>()), attach: (start: boolean, recover: boolean) => attached(start, recover) }))
vi.mock('electron', () => ({ app: {} }))

import { registerHermesApiIpc, safePluginSuffix } from '../src/main/hermesApi'
import { cronJobPath, readUpdateCheck, registerOpsIpc } from '../src/main/ops'
import { Maintenance, useMaintenance } from '../src/renderer/backend/Maintenance'
import { useOps } from '../src/renderer/backend/ops'
import { CronPanel, useCronPanel } from '../src/renderer/cron/CronPanel'
import { cronProblem, statusTone, statusWord, type CronJob } from '../src/renderer/cron/cronLogic'
import { useSessions } from '../src/renderer/sessions/useSessions'

const w = window as unknown as Record<string, unknown>
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
const deferred = <T,>() => { let resolve!: (v: T) => void; let reject!: (e: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const job = (over: Partial<CronJob> = {}): CronJob => ({ job_id: 'aaaaaaaa0001', name: 'Mail triage', schedule: '0 9 * * *', enabled: true, state: 'scheduled', ...over })

afterEach(() => { cleanup(); useMaintenance.setState({ open: false }); useCronPanel.setState({ open: false }); useOps.setState({ run: null, updateInfo: null }); useSessions.setState({ jobs: [], rows: [] }) })
beforeEach(() => { fetched.mockReset(); fetched.mockImplementation(async () => ({ ok: true })); attached.mockClear() })

describe('audit 48 lane E1: main handlers', () => {
  const handlers = new Map<string, (...args: unknown[]) => any>()
  const webContents = { send: vi.fn() }
  const event = { sender: webContents }
  const win = () => ({ isDestroyed: () => false, webContents }) as never
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn) } as never
  const gateway = { request: vi.fn(async () => ({ jobs: [{ job_id: 'aaaaaaaa0001' }] })) }
  registerOpsIpc(ipc, win, gateway)
  registerHermesApiIpc(ipc, win)
  beforeEach(() => webContents.send.mockClear())

  it('E7: the profile of the path is the gateway home\'s, and only a job id gets a path', () => {
    expect(cronJobPath('aaaaaaaa0001', 'cancel', 'C:\\Users\\user\\AppData\\Local\\hermes\\profiles\\work')).toBe('/api/cron/jobs/aaaaaaaa0001/cancel?profile=work')
    expect(cronJobPath('aaaaaaaa0001', 'trigger', 'C:\\Users\\user\\AppData\\Local\\hermes')).toBe('/api/cron/jobs/aaaaaaaa0001/trigger?profile=default')
    expect(() => cronJobPath('../x', 'trigger', 'h')).toThrow('not a job id')
  })

  it('E7: Run now posts the trigger route with a long timeout, answers at once, and reports the end when the call returns', async () => {
    const trigger = deferred<unknown>()
    fetched.mockImplementation(() => trigger.promise)
    expect(await handlers.get('cron:run')!(event, 'aaaaaaaa0001')).toBe(true) // returned while the job is still running
    expect(fetched).toHaveBeenCalledTimes(1)
    const [path, opts] = fetched.mock.calls[0] as [string, { method: string; timeoutMs: number }]
    expect(path).toMatch(/^\/api\/cron\/jobs\/aaaaaaaa0001\/trigger\?profile=[A-Za-z0-9._-]+$/)
    expect(opts.method).toBe('POST')
    expect(opts.timeoutMs).toBeGreaterThanOrEqual(60 * 60 * 1000)
    expect(handlers.get('cron:running')!(event)).toEqual(['aaaaaaaa0001'])
    await expect(handlers.get('cron:run')!(event, 'aaaaaaaa0001')).rejects.toThrow('already running')
    trigger.resolve({ job_id: 'aaaaaaaa0001' })
    await flush()
    expect(webContents.send).toHaveBeenCalledWith('cron:done', { jobId: 'aaaaaaaa0001', code: 0 })
    expect(handlers.get('cron:running')!(event)).toEqual([])
  })

  it('E7: a refused trigger is reported with Hermes\'s own words, not as a bare exit code', async () => {
    fetched.mockRejectedValue(new Error('409: Job is already running or was claimed by another scheduler'))
    await handlers.get('cron:run')!(event, 'aaaaaaaa0001')
    await flush()
    expect(webContents.send).toHaveBeenCalledWith('cron:done', { jobId: 'aaaaaaaa0001', code: 1, error: '409: Job is already running or was claimed by another scheduler' })
  })

  it('E7: a job the gateway does not list, or a text that is not an id, never reaches Hermes', async () => {
    gateway.request.mockResolvedValueOnce({ jobs: [{ job_id: 'aaaaaa' }] })
    await expect(handlers.get('cron:run')!(event, 'aaaaaaaa0001')).rejects.toThrow('does not list')
    await expect(handlers.get('cron:run')!(event, 'x; calc')).rejects.toThrow('not a job id')
    await expect(handlers.get('cron:cancel')!(event, 'x; calc')).rejects.toThrow('not a job id')
    expect(fetched).not.toHaveBeenCalled()
  })

  it('E7: Stop posts the cancel route and says whether a run was there to stop', async () => {
    fetched.mockResolvedValueOnce({ cancelled: true, job_id: 'aaaaaaaa0001' })
    expect(await handlers.get('cron:cancel')!(event, 'aaaaaaaa0001')).toBe(true)
    expect(fetched.mock.calls[0][0]).toMatch(/^\/api\/cron\/jobs\/aaaaaaaa0001\/cancel\?profile=/)
    expect((fetched.mock.calls[0][1] as { method: string }).method).toBe('POST')
    fetched.mockResolvedValueOnce({ cancelled: false })
    expect(await handlers.get('cron:cancel')!(event, 'aaaaaaaa0001')).toBe(false)
  })

  it('E2: Stop interrupts the sessions that work, as its confirm says', async () => {
    await handlers.get('ops:gateway-stop')!(event)
    expect(fetched.mock.calls[0][0]).toBe('/api/gateway/stop?interrupt=true')
  })

  it('E3: Start goes through main\'s attach-with-start, not the HTTP API of a gateway that is stopped; a double click starts once', async () => {
    const gate = deferred<unknown>()
    attached.mockImplementation(() => gate.promise)
    const first = handlers.get('ops:gateway-start')!(event)
    const second = handlers.get('ops:gateway-start')!(event)
    expect(attached).toHaveBeenCalledTimes(1)
    expect(attached).toHaveBeenCalledWith(true, false)
    gate.resolve({})
    expect(await first).toEqual({ ok: true })
    expect(await second).toEqual({ ok: true })
    expect(fetched).not.toHaveBeenCalled()
    attached.mockRejectedValueOnce(new Error('no gateway'))
    await expect(handlers.get('ops:gateway-start')!(event)).rejects.toThrow('no gateway') // and a failed start can be tried again
  })

  it('E5: the security plugin\'s routes drop the two it does not serve and add the scan owner', () => {
    expect(safePluginSuffix('/owner', 'hermes-security')).toBe('/owner')
    expect(safePluginSuffix('/scans/scan_1', 'hermes-security')).toBe('/scans/scan_1')
    for (const gone of ['/scans/scan_1/export', '/scans/scan_1/findings']) expect(() => safePluginSuffix(gone, 'hermes-security')).toThrow('disallowed plugin route')
    expect(() => safePluginSuffix('/owner', 'hermes-security', 'POST')).toThrow('disallowed plugin route')
  })
})

describe('audit 48 lane E1: update check', () => {
  it('E1: a release channel\'s own wordings are up to date; an available release is not', () => {
    for (const said of ['✓ Up to date with the latest release (v1.2).', '✓ No newer release: v1.2.', '→ Holding at this build: v1.2 predates the gateway runtime your sessions use.']) {
      expect(readUpdateCheck(['→ Update channel: stable', said], 0), said).toEqual({ upToDate: true, channel: 'stable' })
    }
    expect(readUpdateCheck(['→ Update channel: stable', '→ Selected release available: v1.3'], 0)).toEqual({ upToDate: false, channel: 'stable' })
    expect(readUpdateCheck(['→ Update channel: main', '✓ Already up to date.'], 0).upToDate).toBe(true)
  })

  it('E1: a check that failed is never up to date, whatever it printed', () => {
    expect(readUpdateCheck(['→ Update channel: main', '✓ Already up to date.', '✗ then it died'], 1)).toEqual({ upToDate: false, channel: 'main', failed: true })
    expect(readUpdateCheck(['✗ Could not resolve the stable source channel'], 1).upToDate).toBe(false)
    expect(readUpdateCheck([], null).failed).toBe(true) // killed, no exit code
  })

  const unfinished = (update: unknown) => useOps.setState({ run: { id: 'update-check', target: 'main', lines: ['x'], running: false, code: 1, startedAt: 0, archive: null, update } as never })
  const open = async () => { w.ops = { status: async () => ({ version: '1', sha: null, desktopRunning: false }) }; useMaintenance.setState({ open: true }); render(createElement(Maintenance)); await flush() }

  it('E1: Maintenance says the check failed and offers no Update now', async () => {
    unfinished({ upToDate: false, channel: 'main', failed: true })
    useOps.setState({ updateInfo: { update_available: true, can_apply: true, channel: null, branch: 'main' } })
    await open()
    expect(screen.getByText('The update check failed: see the output below.')).toBeTruthy()
    expect(screen.queryByText(/Up to date/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Update now' })).toBeNull()
  })

  it('never guesses a target when the host reports an unknown channel', async () => {
    useOps.setState({ updateInfo: { update_available: true, can_apply: true, channel: 'unrecognized' } })
    await open()
    expect(screen.queryByText('Update now')).toBeNull()
    expect(screen.getByText('Check the configured target to see its channel.')).toBeTruthy()
  })

  it('E10: an update the Backend popover found enables Update now before any check; a check that found none takes it back', async () => {
    useOps.setState({ updateInfo: { update_available: true, can_apply: true, channel: null, branch: 'main' } })
    await open()
    expect(screen.getByText('An update is available (main).')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Update now' }) as HTMLButtonElement).disabled).toBe(false)
    act(() => unfinished({ upToDate: true, channel: 'main' }))
    expect(screen.getByText('Up to date on the main channel.')).toBeTruthy()
    expect(screen.queryByText('Update now')).toBeNull()
  })
})

describe('audit 48 lane E1: the job list', () => {
  it('E9: a delivery or fire that failed is a failed run with its error, not "ok"', () => {
    const delivered = job({ last_status: 'ok', last_delivery_error: 'telegram: chat not found' })
    expect(statusTone(delivered)).toBe('failed')
    expect(statusWord(delivered)).toBe('delivery failed')
    expect(cronProblem(delivered)).toBe('delivery: telegram: chat not found')
    expect(statusTone(job({ last_status: 'ok', last_fire_error: 'claim lost' }))).toBe('failed')
    expect(cronProblem(job({ last_status: 'error', last_error: 'boom', last_delivery_error: 'x' }))).toBe('boom · delivery: x')
    expect(statusTone(job({ last_status: 'ok' }))).toBe('ok')
    expect(statusWord(job({ last_status: 'ok' }))).toBe('ok')
    expect(cronProblem(job())).toBe('')
    expect(statusTone(job({ state: 'running', last_status: 'ok', last_delivery_error: 'old' }))).toBe('running')
  })

  const panel = async (jobs: CronJob[], ops: Record<string, unknown> = {}) => {
    w.gw = { onEvent: () => () => {}, request: async () => ({ jobs }) }
    w.ops = { cronRunning: async () => [], cronLive: async () => [], onCronDone: () => () => {}, cronRun: vi.fn(), cronCancel: vi.fn(async () => true), ...ops }
    useSessions.setState({ jobs: jobs as never })
    useCronPanel.setState({ open: true })
    render(createElement(CronPanel))
    await flush()
  }

  it('E9: the panel shows the delivery error in red beside a status that is not "ok"', async () => {
    await panel([job({ last_status: 'ok', last_run_at: new Date().toISOString(), last_delivery_error: 'telegram: chat not found' })])
    expect(screen.getByText('delivery: telegram: chat not found').className).toContain('text-rk')
    expect(screen.getByText('delivery failed')).toBeTruthy()
    expect(screen.queryByText('ok')).toBeNull()
  })

  it('E7: a job Hermes reports as running shows as running with a Stop, whoever started it; Stop asks Hermes to cancel it', async () => {
    const cronCancel = vi.fn(async () => true)
    await panel([job({ state: 'running' })], { cronCancel })
    expect(screen.getByText('running now')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Mail triage is running' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Stop Mail triage' }))
    await flush()
    expect(cronCancel).toHaveBeenCalledWith('aaaaaaaa0001')
  })

  it('E7: a job that is not running has no Stop, and Stop that finds no run says so', async () => {
    await panel([job()])
    expect(screen.queryByRole('button', { name: 'Stop Mail triage' })).toBeNull()
    cleanup()
    await panel([job({ state: 'running' })], { cronCancel: vi.fn(async () => false) })
    fireEvent.click(screen.getByRole('button', { name: 'Stop Mail triage' }))
    await flush()
    expect(screen.getByRole('alert').textContent).toContain('no run of it to stop')
  })
})
