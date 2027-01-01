// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fetched = vi.fn(async (_path: string, _opts?: unknown): Promise<unknown> => ({}))
vi.mock('../src/main/hermesHttp', () => ({ hermesFetchJson: (path: string, opts?: unknown) => fetched(path, opts) }))
vi.mock('electron', () => ({ app: {} }))

import { cronEditable, cronFields, cronJobPath, cronRunRow, registerOpsIpc } from '../src/main/ops'
import { CronPanel, useCronPanel } from '../src/renderer/cron/CronPanel'
import { formNewJob, formOf, formUpdates, isFailedStatus, NEW_JOB, runLabel, statusTone, statusWord, type CronJob } from '../src/renderer/cron/cronLogic'
import { useSessions } from '../src/renderer/sessions/useSessions'
import { watchNotifications } from '../src/renderer/shell/notifications'

const w = window as unknown as Record<string, any>
const flush = () => act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve() })
const ID = 'aaaaaaaa0001'
const job = (over: Partial<CronJob> = {}): CronJob => ({ job_id: ID, name: 'Mail triage', schedule: '0 9 * * *', enabled: true, state: 'scheduled', ...over })
// A job as GET /api/cron/jobs/<id> returns it: much more than the form shows.
const stored = { id: ID, name: 'Mail triage', prompt: 'Triage the inbox.\n', schedule: { kind: 'cron', expr: '0 9 * * *', display: '0 9 * * *' }, deliver: 'local', skills: ['email-inbox-triage', 'obsidian'], script: 'mail/inventory.py', workdir: 'C:\\w', timezone: null, catch_up: null, no_agent: false, model: 'anthropic/claude-sonnet-5.5', enabled_toolsets: ['web'], monitor_script: 'm.py', enabled: true }

afterEach(() => { cleanup(); useCronPanel.setState({ open: false }); useSessions.setState({ jobs: [], rows: [] }) })
beforeEach(() => { fetched.mockReset(); fetched.mockImplementation(async () => ({})) })

describe('cancelled is neutral, not a failure', () => {
  it('statusTone, statusWord and isFailedStatus', () => {
    expect(statusTone(job({ last_status: 'cancelled', last_error: null }))).toBe('stopped')
    expect(statusWord(job({ last_status: 'cancelled' }))).toBe('cancelled')
    expect(isFailedStatus('cancelled')).toBe(false)
    expect(isFailedStatus('Cancelled')).toBe(false)
    expect(isFailedStatus('error')).toBe(true)
    expect(isFailedStatus('ok')).toBe(false)
    expect(isFailedStatus(null)).toBe(false)
    expect(statusTone(job({ last_status: 'error' }))).toBe('failed')
    // a stop that also left a delivery error is still a problem worth the red
    expect(statusTone(job({ last_status: 'cancelled', last_delivery_error: 'x' }))).toBe('failed')
  })

  it('the sidebar row counts only real failures', () => {
    expect(readFileSync('src/renderer/sessions/Sidebar.tsx', 'utf8')).toContain('isFailedStatus(job.last_status)')
  })

  async function notice(jobId: string, status: string) {
    const notify = vi.fn(async () => {})
    let handler: (ev: any) => void = () => {}
    const mk = (s: string) => ({ job_id: jobId, name: 'Nightly', schedule: '0 3 * * *', enabled: true, last_status: s, last_run_at: s })
    let jobs = [mk('t0')]
    w.gw = { onEvent: (fn: typeof handler) => { handler = fn; return () => {} }, onStatus: () => () => {}, request: async () => ({ jobs }) }
    w.shell = { notify }
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    const off = watchNotifications()
    await new Promise(r => setTimeout(r, 0))
    jobs = [mk(status)]
    handler({ type: 'cron.changed' })
    await new Promise(r => setTimeout(r, 0))
    off()
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    return notify
  }
  it('a stopped job says "Job stopped", a failed one "Job failed"', async () => {
    expect(await notice('aaaaaa01', 'cancelled')).toHaveBeenCalledWith(expect.objectContaining({ title: 'Job stopped: Nightly' }))
    expect(await notice('aaaaaa02', 'error')).toHaveBeenCalledWith(expect.objectContaining({ title: 'Job failed: Nightly' }))
    expect(await notice('aaaaaa03', 'ok')).toHaveBeenCalledWith(expect.objectContaining({ title: 'Job finished: Nightly' }))
  })
})

describe('the edit form sends only what changed', () => {
  const orig = formOf(cronEditable(stored))
  it('reads the job into the form, the schedule as its expression and the skills as a list', () => {
    expect(orig).toMatchObject({ schedule: '0 9 * * *', skills: 'email-inbox-triage, obsidian', script: 'mail/inventory.py', timezone: '', catchUp: 'default', deliver: 'local' })
  })
  it('no change sends nothing; one change sends that one field', () => {
    expect(formUpdates(orig, { ...orig })).toEqual({})
    expect(formUpdates(orig, { ...orig, skills: 'email-inbox-triage,obsidian' })).toEqual({}) // same list, other spacing
    expect(formUpdates(orig, { ...orig, schedule: ' 15 8 * * * ' })).toEqual({ schedule: '15 8 * * *' })
    expect(formUpdates(orig, { ...orig, catchUp: 'skip' })).toEqual({ catch_up: false })
    expect(formUpdates(orig, { ...orig, catchUp: 'run' })).toEqual({ catch_up: true })
  })
  it('an emptied field is cleared, and a prompt that was not touched keeps its own line breaks', () => {
    expect(formUpdates(orig, { ...orig, script: '', workdir: ' ' })).toEqual({ script: null, workdir: null })
    expect(formUpdates(orig, { ...orig, skills: '' })).toEqual({ skills: [] })
    expect(formUpdates({ ...orig, catchUp: 'skip' }, { ...orig, catchUp: 'default' })).toEqual({ catch_up: null })
    expect('prompt' in formUpdates(orig, { ...orig, name: 'x' })).toBe(false)
  })
  it('the fields the form does not have (model, toolsets, monitor, enabled) can never be sent', () => {
    for (const key of ['enabled_toolsets', 'monitor_script', 'enabled', 'no_agent', 'base_url', 'last_status']) expect(() => cronFields({ [key]: 'x' }), key).toThrow('cannot be set from here')
    expect(Object.keys(formUpdates(orig, {
      ...orig, name: 'a', schedule: 'b', prompt: 'c', deliver: 'd', skills: 'e', script: 'f', workdir: 'g', timezone: 'h', catchUp: 'run'
    })).sort()).toEqual(['catch_up', 'deliver', 'name', 'prompt', 'schedule', 'script', 'skills', 'timezone', 'workdir'])
  })
  it('a new job delivers local unless a target is chosen, and sends only what was filled in', () => {
    expect(formNewJob({ ...NEW_JOB, name: ' A ', prompt: ' p ' })).toEqual({ name: 'A', schedule: '0 9 * * 1-5', prompt: 'p', deliver: 'local' })
    expect(formNewJob({ ...NEW_JOB, name: 'A', prompt: 'p', deliver: '', skills: 'a, b', timezone: 'America/New_York', catchUp: 'skip' }))
      .toEqual({ name: 'A', schedule: '0 9 * * 1-5', prompt: 'p', deliver: 'local', skills: ['a', 'b'], timezone: 'America/New_York', catch_up: false })
  })
})

describe('run labels', () => {
  it('an output-only run reads as its status, plus the gate note when the agent was kept from running', () => {
    const doc = (rest: string) => ({ id: 'cron_output:x', source: 'cron_output', title: `COMPLETED · # Cron Job: Sample Digest **Job ID:** bbbbbbbb0002 **Run Time:** 2024-01-02 12:00:00 ${rest}` })
    expect(runLabel(doc('Script gate returned `wakeAgent=false` — agent skipped.'))).toBe('COMPLETED · Script gate returned `wakeAgent=false` — agent skipped.')
    expect(runLabel(doc('**Schedule:** 0 12 * * 4,5 **Prompt Characters:** 1250 ## Prompt [IMPORTANT'))).toBe('COMPLETED')
    expect(runLabel({ id: 'local-1', source: 'cron', title: 'Mail triage · Dec 01 08:15' })).toBe('Mail triage · Dec 01 08:15')
  })
  // Synthetic /runs rows: a failed script-only run, a silent one, a monitor-suppressed one.
  const examples = {
    failed: { id: 'cron_output:b:1', source: 'cron_output', title: 'FAILED · Script exited with code 1 stdout: Sample export interrupted. The previous document is unchanged.', preview: '# Cron Job: Example Export **Job ID:** cccccccc0003 **Run Time:** 2024-01-03 12:00:00 **Mode:** no_agent (script) **Status:** script failed Script exited with code 1 st…' },
    silent: { id: 'cron_output:b:2', source: 'cron_output', title: 'COMPLETED · # Cron Job: Example Export **Job ID:** cccccccc0003 **Run Time:** 2024-01-04 12:00:00 **Mode:** no_agent (script) **Status:** silent (empty output)', preview: '# Cron Job: Example Export **Job ID:** cccccccc0003 **Run Time:** 2024-01-04 12:00:00 **Mode:** no_agent (script) **Status:** silent (empty output)' },
    monitor: { id: 'cron_output:m:1', source: 'cron_output', title: 'COMPLETED · # Cron Job: Example Monitor **Job ID:** aaaaaaaa0001 **Run Time:** 2024-01-02 12:00:00 **Mode:** monitor **Status:** no_change (agent run suppressed)', preview: '# Cron Job: Example Monitor **Job ID:** aaaaaaaa0001 **Run Time:** 2024-01-02 12:00:00 **Mode:** monitor **Status:** no_change (agent run suppressed)' }
  }
  it('a failed script-only run shows its reason, not just FAILED', () => {
    expect(runLabel(examples.failed)).toBe(examples.failed.title)
    expect(runLabel(examples.failed)).toContain('Script exited with code 1')
    expect(runLabel({ ...examples.failed, title: `CANCELLED · ${'x'.repeat(900)}` }).length).toBe(300) // bounded on screen
    expect(runLabel({ id: 'x', source: 'cron_output', title: 'MISSED · the gateway was down', preview: '' })).toBe('MISSED · the gateway was down')
    expect(runLabel({ id: 'x', source: 'cron_output', title: 'FAILED', preview: '' })).toBe('FAILED')
  })
  it('a run that finished reads as the status Hermes wrote in the output header', () => {
    expect(runLabel(examples.silent)).toBe('COMPLETED · silent (empty output)')
    expect(runLabel(examples.monitor)).toBe('COMPLETED · no_change (agent run suppressed)')
  })
  it('main bounds what it sends to the window: whitespace folded, title 500, preview 200', () => {
    const row = cronRunRow({ id: 'a', source: 'cron_output', title: `FAILED · ${'line\n'.repeat(400)}`, preview: 'p '.repeat(300), started_at: 5 })
    expect(row.title.length).toBe(500)
    expect(row.title).not.toContain('\n')
    expect(row.preview.length).toBe(200)
    expect(cronRunRow({ id: 'a', preview: null, title: null })).toMatchObject({ title: '', preview: '' })
  })
})

describe('main: edit, create, read, run history, targets', () => {
  const handlers = new Map<string, (...args: unknown[]) => any>()
  const webContents = { send: vi.fn() }
  const event = { sender: webContents }
  registerOpsIpc({ handle: (c: string, fn: (...a: unknown[]) => unknown) => handlers.set(c, fn) } as never, () => ({ isDestroyed: () => false, webContents }) as never, { request: vi.fn() })
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args)

  it('cronJobPath: the job itself, its runs, always the gateway profile', () => {
    expect(cronJobPath(ID, '', 'C:\\h')).toBe(`/api/cron/jobs/${ID}?profile=default`)
    expect(cronJobPath(ID, 'runs', 'C:\\h', '&limit=5')).toBe(`/api/cron/jobs/${ID}/runs?profile=default&limit=5`)
    expect(() => cronJobPath('../x', '', 'h')).toThrow('not a job id')
  })

  it('cron:update is PUT {updates} on the job route, and answers the job as the form reads it', async () => {
    fetched.mockResolvedValueOnce({ ...stored, schedule: { expr: '15 8 * * *' } })
    const out = await call('cron:update', ID, { schedule: '15 8 * * *' })
    const [path, opts] = fetched.mock.calls[0] as [string, { method: string; body: unknown }]
    expect(path).toBe(`/api/cron/jobs/${ID}?profile=default`)
    expect(opts.method).toBe('PUT')
    expect(opts.body).toEqual({ updates: { schedule: '15 8 * * *' } })
    expect(out.schedule).toBe('15 8 * * *')
    expect(out).not.toHaveProperty('enabled_toolsets') // the window gets the form's fields, not the whole record
  })

  it('cron:update refuses a bad id, an empty edit, a field outside the form and a wrong type, before Hermes hears of it', async () => {
    await expect(call('cron:update', 'x; calc', { name: 'a' })).rejects.toThrow('not a job id')
    await expect(call('cron:update', ID, {})).rejects.toThrow('nothing to change')
    await expect(call('cron:update', ID, { enabled: false })).rejects.toThrow('cannot be set from here')
    await expect(call('cron:update', ID, { enabled_toolsets: ['web'] })).rejects.toThrow('cannot be set from here')
    await expect(call('cron:update', ID, { name: 7 })).rejects.toThrow('must be text')
    await expect(call('cron:update', ID, { name: null })).rejects.toThrow('must be text')
    await expect(call('cron:update', ID, { skills: 'a,b' })).rejects.toThrow('list of names')
    await expect(call('cron:update', ID, { catch_up: 'yes' })).rejects.toThrow('true, false or null')
    await expect(call('cron:update', ID, [1])).rejects.toThrow('set of fields')
    expect(fetched).not.toHaveBeenCalled()
  })

  it('cron:update accepts the clears: script, workdir, timezone, catch_up null, skills empty', async () => {
    fetched.mockResolvedValueOnce(stored)
    await call('cron:update', ID, { script: null, workdir: null, timezone: null, catch_up: null, skills: [] })
    expect((fetched.mock.calls[0][1] as { body: unknown }).body).toEqual({ updates: { script: null, workdir: null, timezone: null, catch_up: null, skills: [] } })
  })

  it('cron:update surfaces Hermes\'s own refusal', async () => {
    fetched.mockRejectedValueOnce(new Error('400: script does not exist: C:\\x'))
    await expect(call('cron:update', ID, { script: 'x' })).rejects.toThrow('script does not exist')
  })

  it('cron:create posts the job route with local delivery by default, and needs a schedule', async () => {
    fetched.mockResolvedValueOnce(stored)
    await call('cron:create', { name: 'n', schedule: '0 9 * * *', prompt: 'p', skills: ['obsidian'], catch_up: false })
    const [path, opts] = fetched.mock.calls[0] as [string, { method: string; body: Record<string, unknown> }]
    expect(path).toBe('/api/cron/jobs?profile=default')
    expect(opts.method).toBe('POST')
    expect(opts.body).toEqual({ deliver: 'local', name: 'n', schedule: '0 9 * * *', prompt: 'p', skills: ['obsidian'], catch_up: false })
    await expect(call('cron:create', { name: 'n', prompt: 'p' })).rejects.toThrow('needs a schedule')
    await expect(call('cron:create', { name: 'n', schedule: '0 9 * * *', monitor_script: 'x' })).rejects.toThrow('cannot be set from here')
    expect(fetched).toHaveBeenCalledTimes(1)
  })

  it('cron:job projects the job for the form (schedule expression, skills, catch_up, no_agent, model, repeat, context_from)', async () => {
    fetched.mockResolvedValueOnce({ ...stored, catch_up: false, no_agent: true, repeat: { times: 4, completed: 1 }, context_from: ['other', 'self'] })
    expect(await call('cron:job', ID)).toEqual({ id: ID, name: 'Mail triage', prompt: 'Triage the inbox.\n', deliver: 'local', schedule: '0 9 * * *', skills: ['email-inbox-triage', 'obsidian'], script: 'mail/inventory.py', workdir: 'C:\\w', timezone: '', catch_up: false, no_agent: true, model: 'anthropic/claude-sonnet-5.5', provider: '', repeat: 4, context_from: ['other', 'self'] })
    expect(fetched.mock.calls[0][0]).toBe(`/api/cron/jobs/${ID}?profile=default`)
    await expect(call('cron:job', '../x')).rejects.toThrow('not a job id')
  })

  it('cron:runs reads the /runs route and keeps sessions and output-only runs (no_agent, gated, harvested)', async () => {
    fetched.mockResolvedValueOnce({ limit: 5, runs: [
      { id: 'local-abc', source: 'cron', title: 'Mail triage · Dec 01 08:15', preview: null, last_active: 200, started_at: 100 },
      { id: `cron_output:${ID}:2026-11-27_12-00-19`, source: 'cron_output', title: 'COMPLETED · Script gate returned wakeAgent=false', preview: 'Script gate returned', started_at: 50, input_tokens: 0 }
    ] })
    expect(await call('cron:runs', ID)).toEqual([
      { id: 'local-abc', source: 'cron', title: 'Mail triage · Dec 01 08:15', preview: '', at: 200 },
      { id: `cron_output:${ID}:2026-11-27_12-00-19`, source: 'cron_output', title: 'COMPLETED · Script gate returned wakeAgent=false', preview: 'Script gate returned', at: 50 }
    ])
    expect(fetched.mock.calls[0][0]).toBe(`/api/cron/jobs/${ID}/runs?profile=default&limit=5`)
    fetched.mockResolvedValueOnce({})
    expect(await call('cron:runs', ID)).toEqual([])
  })

  it('cron:targets lists where a job may deliver, local first as Hermes names it', async () => {
    fetched.mockResolvedValueOnce({ targets: [{ id: 'local', name: 'Local (save only)', home_target_set: true }, { id: 'telegram', name: 'Telegram', home_target_set: false }, { name: 'no id' }] })
    expect(await call('cron:targets')).toEqual([{ id: 'local', name: 'Local (save only)', ready: true }, { id: 'telegram', name: 'Telegram', ready: false }])
    expect(fetched.mock.calls[0][0]).toBe('/api/cron/delivery-targets?profile=default')
  })

  it('every one of these channels answers the Workstation window only', async () => {
    const stranger = { sender: {} }
    for (const channel of ['cron:job', 'cron:update', 'cron:create', 'cron:runs', 'cron:targets']) {
      await expect(Promise.resolve().then(() => handlers.get(channel)!(stranger, ID, { name: 'a' })), channel).rejects.toThrow('workstation window only')
    }
    expect(fetched).not.toHaveBeenCalled()
  })

  it('preload, types and main agree on the channels', () => {
    const preload = readFileSync('src/preload/index.ts', 'utf8')
    const types = readFileSync('src/shared/types.ts', 'utf8')
    for (const [method, channel] of [['cronJob', 'cron:job'], ['cronUpdate', 'cron:update'], ['cronCreate', 'cron:create'], ['cronRuns', 'cron:runs'], ['cronTargets', 'cron:targets']]) {
      expect(preload, method).toContain(`ipcRenderer.invoke('${channel}'`)
      expect(types, method).toContain(`${method}(`)
      expect(handlers.has(channel), channel).toBe(true)
    }
  })
})

describe('the panel', () => {
  const panel = async (jobs: CronJob[], ops: Record<string, unknown> = {}, rows: unknown[] = []) => {
    w.gw = { onEvent: () => () => {}, request: async () => ({ jobs }) }
    w.ops = {
      cronRunning: async () => [], cronLive: async () => [], onCronDone: () => () => {}, cronRun: vi.fn(), cronCancel: vi.fn(async () => true),
      cronRuns: vi.fn(async () => []), cronTargets: vi.fn(async () => [{ id: 'local', name: 'Local (save only)', ready: true }, { id: 'bot-chat:default', name: 'Bot Chat (default)', ready: true }]),
      cronJob: vi.fn(async () => cronEditable(stored)), cronUpdate: vi.fn(async () => cronEditable(stored)), cronCreate: vi.fn(async () => cronEditable(stored)), ...ops
    }
    useSessions.setState({ jobs: jobs as never, rows: rows as never })
    useCronPanel.setState({ open: true })
    render(createElement(CronPanel))
    await flush()
  }
  const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

  it('Edit opens the form with the stored values and saves only the changed field', async () => {
    await panel([job()])
    fireEvent.click(screen.getByRole('button', { name: 'Edit Mail triage' }))
    await flush()
    expect((screen.getByLabelText('Skills') as HTMLInputElement).value).toBe('email-inbox-triage, obsidian')
    expect((screen.getByLabelText('Script') as HTMLInputElement).value).toBe('mail/inventory.py')
    expect((screen.getByLabelText('Prompt') as HTMLTextAreaElement).value).toBe('Triage the inbox.\n')
    type('Cron schedule', '15 8 * * *')
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await flush()
    expect(w.ops.cronUpdate).toHaveBeenCalledWith(ID, { schedule: '15 8 * * *' })
    expect(w.ops.cronCreate).not.toHaveBeenCalled()
  })

  it('a double submit in one tick is one call: the guard is a ref, not state', async () => {
    let release: () => void = () => {}
    const cronCreate = vi.fn(() => new Promise(resolve => { release = () => resolve(cronEditable(stored)) }))
    await panel([], { cronCreate })
    fireEvent.click(screen.getByRole('button', { name: /New job/ }))
    await flush()
    type('Job name', 'Probe'); type('Prompt', 'do it')
    const save = screen.getByRole('button', { name: 'Create scheduled job' })
    act(() => { save.dispatchEvent(new MouseEvent('click', { bubbles: true })); save.dispatchEvent(new MouseEvent('click', { bubbles: true })) }) // no render between them
    await flush()
    expect(cronCreate).toHaveBeenCalledTimes(1)
    await act(async () => { release() })
    await flush()
    expect(screen.queryByLabelText('Job name')).toBeNull() // saved and closed
    // and the guard lets go: the next create goes through
    fireEvent.click(screen.getByRole('button', { name: /New job/ }))
    await flush()
    type('Job name', 'Probe 2'); type('Prompt', 'again')
    fireEvent.click(screen.getByRole('button', { name: 'Create scheduled job' }))
    await flush()
    expect(cronCreate).toHaveBeenCalledTimes(2)
    await act(async () => { release() })
  })

  it('a failed save lets go of the guard, so Save can be pressed again', async () => {
    const cronCreate = vi.fn(async () => { throw new Error('x') })
    await panel([], { cronCreate })
    fireEvent.click(screen.getByRole('button', { name: /New job/ }))
    await flush()
    type('Job name', 'Probe'); type('Prompt', 'do it')
    for (let i = 0; i < 2; i += 1) { fireEvent.click(screen.getByRole('button', { name: 'Create scheduled job' })); await flush() }
    expect(cronCreate).toHaveBeenCalledTimes(2)
  })

  it('while a save is in flight no other form can open and the open form cannot be closed or replaced', async () => {
    let release: () => void = () => {}
    const cronUpdate = vi.fn(() => new Promise(resolve => { release = () => resolve(cronEditable(stored)) }))
    const other = { ...job({ job_id: 'aaaaaa000002', name: 'Other job' }) }
    await panel([job(), other], { cronUpdate })
    fireEvent.click(screen.getByRole('button', { name: 'Edit Mail triage' }))
    await flush()
    type('Cron schedule', '15 8 * * *')
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await flush()
    expect(screen.getByRole('button', { name: 'Edit Other job' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: 'Edit Mail triage' })).toHaveProperty('disabled', true)
    for (const b of screen.getAllByRole('button', { name: /Cancel|New job/ })) expect(b.hasAttribute('disabled'), b.textContent ?? '').toBe(true)
    w.ops.cronJob.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Edit Other job' })) // a click on a disabled button does nothing
    await flush()
    expect(w.ops.cronJob).not.toHaveBeenCalled()
    expect((screen.getByLabelText('Cron schedule') as HTMLInputElement).value).toBe('15 8 * * *') // the typing is still there
    await act(async () => { release() })
    await flush()
    expect(screen.getByRole('button', { name: 'Edit Other job' })).toHaveProperty('disabled', false)
  })

  it('while a job is being read for its form, a second Edit or New job does nothing', async () => {
    let release: () => void = () => {}
    const cronJob = vi.fn(() => new Promise(resolve => { release = () => resolve(cronEditable(stored)) }))
    await panel([job(), { ...job({ job_id: 'aaaaaa000002', name: 'Other job' }) }], { cronJob })
    fireEvent.click(screen.getByRole('button', { name: 'Edit Mail triage' }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Edit Other job' }))
    expect(screen.getByRole('button', { name: /New job/ })).toHaveProperty('disabled', true)
    await flush()
    expect(cronJob).toHaveBeenCalledTimes(1)
    await act(async () => { release() })
    await flush()
    expect((screen.getByLabelText('Job name') as HTMLInputElement).value).toBe('Mail triage')
  })

  it('a failed run with no session shows its reason in the list', async () => {
    const cronRuns = vi.fn(async () => [{ id: 'cron_output:x:1', source: 'cron_output', title: 'FAILED · Script exited with code 1 stdout: backup FAILED', preview: '# Cron Job: X **Status:** script failed', at: 5 }])
    await panel([job({ last_status: 'ok', last_run_at: new Date().toISOString() })], { cronRuns })
    fireEvent.click(screen.getByRole('button', { name: 'Runs' }))
    const row = screen.getByText('FAILED · Script exited with code 1 stdout: backup FAILED')
    expect(row.className).toContain('line-clamp-2')
    expect(row.getAttribute('title')).toContain('Script exited with code 1')
  })

  it('Save with nothing changed sends nothing; a refusal stays on screen with Hermes\'s words', async () => {
    await panel([job()])
    fireEvent.click(screen.getByRole('button', { name: 'Edit Mail triage' }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await flush()
    expect(w.ops.cronUpdate).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()
    cleanup()
    await panel([job()], { cronUpdate: vi.fn(async () => { throw new Error("Error invoking remote method 'cron:update': Error: 400: script does not exist") }) })
    fireEvent.click(screen.getByRole('button', { name: 'Edit Mail triage' }))
    await flush()
    type('Script', 'nope.py')
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await flush()
    expect(screen.getByRole('alert').textContent).toBe('Edit failed: 400: script does not exist')
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeTruthy() // the form stays open
  })

  it('New job delivers local by default, offers the targets Hermes lists, and sends the settings that were filled in', async () => {
    await panel([])
    fireEvent.click(screen.getByRole('button', { name: /New job/ }))
    await flush()
    expect((screen.getByRole('checkbox', { name: 'Bot Chat (default)' }) as HTMLInputElement).checked).toBe(false)
    type('Job name', 'Probe'); type('Prompt', 'do it'); type('Skills', 'obsidian'); type('Time zone', 'America/New_York')
    fireEvent.change(screen.getByLabelText('Missed runs'), { target: { value: 'skip' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create scheduled job' }))
    await flush()
    expect(w.ops.cronCreate).toHaveBeenCalledWith({ name: 'Probe', schedule: '0 9 * * 1-5', prompt: 'do it', deliver: 'local', skills: ['obsidian'], timezone: 'America/New_York', catch_up: false })
  })

  it('a job delivering somewhere the target list no longer has still shows that value', async () => {
    await panel([job()], { cronJob: vi.fn(async () => cronEditable({ ...stored, deliver: 'origin' })) })
    fireEvent.click(screen.getByRole('button', { name: 'Edit Mail triage' }))
    await flush()
    expect((screen.getByRole('checkbox', { name: 'origin' }) as HTMLInputElement).checked).toBe(true)
  })

  it('a stopped job is neutral in the list: no red, "cancelled" as its word', async () => {
    await panel([job({ last_status: 'cancelled', last_error: null, last_run_at: new Date().toISOString() })])
    expect(screen.getByText('cancelled').className).not.toContain('text-rk')
    expect(screen.getByTitle(/stopped by you/)).toBeTruthy()
  })

  it('run history from the /runs route: a run with no session is listed, one with a session opens it', async () => {
    const cronRuns = vi.fn(async () => [
      { id: 'cron_output:aaaaaaaa0001:x', source: 'cron_output', title: 'COMPLETED · Script gate returned wakeAgent=false', preview: '', at: Date.now() / 1000 },
      { id: 'local-abc', source: 'cron', title: 'Mail triage · Nov 27 09:09', preview: '', at: Date.now() / 1000 - 3600 }
    ])
    await panel([job({ last_status: 'ok', last_run_at: new Date().toISOString() })], { cronRuns })
    expect(cronRuns).toHaveBeenCalledWith(ID)
    expect(screen.queryByText('COMPLETED · Script gate returned wakeAgent=false')).toBeNull() // folded until asked for
    fireEvent.click(screen.getByRole('button', { name: 'Runs' }))
    expect(screen.getByText('COMPLETED · Script gate returned wakeAgent=false')).toBeTruthy()
    expect(screen.getByText('Mail triage · Nov 27 09:09').tagName).toBe('BUTTON')
    expect(screen.getByText('COMPLETED · Script gate returned wakeAgent=false').tagName).toBe('SPAN') // no session to open
    expect(screen.queryByRole('button', { name: 'Open last run' })).toBeNull() // the newest run left no session
  })

  it('Open last run needs no session list: the run history names the session', async () => {
    const select = vi.spyOn(useSessions.getState(), 'select')
    await panel([job({ last_run_at: new Date().toISOString(), last_status: 'ok' })], { cronRuns: vi.fn(async () => [{ id: 'local-abc', source: 'cron', title: 'Mail triage · Dec 01', preview: '', at: 1 }]) }, [])
    fireEvent.click(screen.getByRole('button', { name: 'Open last run' }))
    expect(useSessions.getState().selected).toBe('local-abc')
    select.mockRestore()
  })

  it('a job with no run history and no session shows neither Runs nor Open last run, and a failed history read changes nothing', async () => {
    await panel([job()], { cronRuns: vi.fn(async () => { throw new Error('x') }) })
    expect(screen.queryByRole('button', { name: 'Runs' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open last run' })).toBeNull()
  })
})
