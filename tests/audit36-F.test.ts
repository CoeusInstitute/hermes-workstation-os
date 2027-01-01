// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fetched = vi.fn(async (_path: string, _opts?: unknown): Promise<unknown> => ({ ok: true }))
vi.mock('../src/main/hermesHttp', () => ({ hermesFetchJson: (path: string, opts?: unknown) => fetched(path, opts) }))
vi.mock('electron', () => ({ app: {} }))

import { registerHermesApiIpc } from '../src/main/hermesApi'
import { registerSettingsIpc } from '../src/main/settings'
import { BackendPanel } from '../src/renderer/backend/Backend'
import { RESTART_DROP_MS } from '../src/renderer/backend/ops'
import { humanSchedule, isFinished, isPaused, nextRunLabel, statusTone, type CronJob } from '../src/renderer/cron/cronLogic'
import { MemoryWikiTab } from '../src/renderer/plugins/MemoryWikiTab'
import { ObsidianTab } from '../src/renderer/plugins/ObsidianTab'
import { PluginSettings } from '../src/renderer/plugins/CapabilitiesTab'
import { GatewaySettingsSubpage, ProvidersSubpage } from '../src/renderer/settings/DesktopExtraPages'
import { ProfilesSubpage } from '../src/renderer/settings/ProfilesSubpage'
import { useGatewayStatus } from '../src/renderer/shell/ConnectionBanner'

const read = (path: string) => readFileSync(path, 'utf8')
const w = window as unknown as Record<string, unknown>
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })
const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r }); return { promise, resolve } }

afterEach(() => { cleanup(); vi.useRealTimers() })
beforeEach(() => {
  fetched.mockClear()
  w.gw = { status: async () => ({ state: 'ready' }), onStatus: () => () => {}, onEvent: () => () => {}, request: async () => ({}) }
  useGatewayStatus.setState({ status: { state: 'ready' } })
})

describe('audit 36 lane F: the backend popover and the gateway page', () => {
  const ops = (over: Record<string, unknown> = {}) => ({
    status: async () => null, state: async () => null, reconnect: async () => true, gatewayRestart: vi.fn(async () => ({ ok: true })),
    gatewayStart: async () => ({ ok: true }), gatewayStop: async () => ({ ok: true }), run: async () => null, onLine: () => () => {}, onDone: () => () => {}, ...over
  })
  const askAndConfirm = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Restart gateway' }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Restart gateway' }))
  }

  it('F1: the popover does not say "Gateway restarted." while the socket never left ready; it says so once it came back', async () => {
    w.ops = ops()
    const panel = (state: 'ready' | 'reconnecting') => createElement(BackendPanel, { close: () => {}, conn: { state } })
    const { rerender } = render(panel('ready'))
    await flush()
    askAndConfirm()
    await flush()
    expect(screen.queryByText('Gateway restarted.')).toBeNull()
    expect(screen.getByRole('button', { name: 'Restart gateway' }).hasAttribute('disabled')).toBe(true)
    rerender(panel('reconnecting'))
    await flush()
    expect(screen.queryByText('Gateway restarted.')).toBeNull()
    rerender(panel('ready'))
    await flush()
    expect(screen.getByText('Gateway restarted.')).toBeTruthy()
  })

  it('F1: a restart whose connection never dropped is reported as unconfirmed after a while, and the button is free again', async () => {
    w.ops = ops()
    vi.useFakeTimers()
    render(createElement(BackendPanel, { close: () => {}, conn: { state: 'ready' } }))
    await flush()
    askAndConfirm()
    await flush()
    await act(async () => { vi.advanceTimersByTime(RESTART_DROP_MS + 10) })
    expect(screen.getByText(/never dropped/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Restart gateway' }).hasAttribute('disabled')).toBe(false)
  })

  it('F5: Settings > Gateway names the sessions a restart interrupts, shows a result line, and reads the status again when the connection moves', async () => {
    const status = vi.fn(async () => ({ version: '1', sha: 'abcdef12', state: 'running', components: {}, logPath: 'x', log: [], platforms: [] }))
    const restart = vi.fn(async () => ({ ok: true }))
    w.ops = ops({ status, gatewayRestart: restart })
    const { useSessions } = await import('../src/renderer/sessions/useSessions')
    useSessions.setState({ rows: [{ session_id: 's1', title: 'Big job', running: true }] as never })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }) // the second click counts only after ARM_MS
    render(createElement(GatewaySettingsSubpage))
    await flush()
    const before = status.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: /Restart gateway/ }))
    expect(screen.getByText(/1 session is working and will be interrupted/)).toBeTruthy()
    await act(async () => { vi.advanceTimersByTime(700) })
    fireEvent.click(screen.getByRole('button', { name: 'Confirm restart' }))
    await flush()
    expect(restart).toHaveBeenCalledTimes(1)
    expect(screen.getByText(/Restarting the gateway/)).toBeTruthy()
    expect(screen.queryByText('Gateway restarted.')).toBeNull()
    act(() => useGatewayStatus.setState({ status: { state: 'reconnecting' } }))
    act(() => useGatewayStatus.setState({ status: { state: 'ready' } }))
    await flush()
    expect(screen.getByText('Gateway restarted.')).toBeTruthy()
    expect(status.mock.calls.length).toBeGreaterThan(before)
    useSessions.setState({ rows: [] })
  })
})

describe('audit 36 lane F: main', () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const webContents = {}
  const event = { sender: webContents }
  const win = () => ({ isDestroyed: () => false, webContents }) as never
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn) } as never
  registerHermesApiIpc(ipc, win)
  registerSettingsIpc(ipc, { request: async () => ({}) }, win)

  it('F2: the status of a hub action with the longest name Hermes makes is read; a longer or odd name is still refused', async () => {
    // _hub_action_name: skills-<verb>-<slug up to 48>-<8 hex>; uninstall is the longest verb.
    const name = `skills-uninstall-${'a'.repeat(48)}-0123abcd`
    expect(name.length).toBe(74)
    await handlers.get('cap:action-status')!(event, name)
    expect(fetched).toHaveBeenCalledWith(`/api/actions/${name}/status`, undefined)
    expect(() => handlers.get('cap:action-status')!(event, `${name}x`)).toThrow('invalid action name')
    expect(() => handlers.get('cap:action-status')!(event, 'a/b')).toThrow('invalid action name')
  })

  it('F7: an OAuth token preview leaves main with its last four characters at most', async () => {
    fetched.mockResolvedValueOnce({ providers: [
      { id: 'a', status: { token_preview: '…abcdef' } },
      { id: 'b', status: { token_preview: 'xyz' } },
      { id: 'c', status: { token_preview: '<entra-id-bearer>' } },
      { id: 'd', status: { token_preview: '' } },
      { id: 'e' }
    ] })
    const out = await handlers.get('settings:oauth-list')!(event) as { providers: Array<{ status?: { token_preview?: string } }> }
    expect(out.providers.map(p => p.status?.token_preview)).toEqual(['…cdef', '…xyz', '<entra-id-bearer>', '', undefined])
  })
})

describe('audit 36 lane F: Settings deletes take two clicks and say what failed', () => {
  const settings = (over: Record<string, unknown> = {}) => ({
    oauthList: async () => ({ providers: [{ id: 'nous', name: 'Nous', status: { logged_in: true } }] }),
    envList: async () => ({ OPENAI_API_KEY: { is_set: true, category: 'provider', provider: 'openai', redacted_value: '…1234' } }),
    customEndpointsList: async () => ({ endpoints: [{ id: 'ep1', name: 'Local', base_url: 'http://x/v1', is_current: false }] }),
    oauthDisconnect: vi.fn(async () => ({})), envDelete: vi.fn(async () => ({})),
    customEndpointsDelete: vi.fn(async () => ({})), customEndpointsActivate: vi.fn(async () => ({})), ...over
  })

  it('F3: a double click on API key Remove, OAuth sign-out and custom endpoint delete changes nothing; the first click only asks', async () => {
    const s = settings(); w.settings = s
    render(createElement(ProvidersSubpage, { subpage: 'api-keys' })); await flush()
    const remove = screen.getByRole('button', { name: 'Remove' })
    fireEvent.click(remove); fireEvent.click(remove)
    expect(s.envDelete).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Confirm remove' })).toBeTruthy()
    cleanup()
    render(createElement(ProvidersSubpage, { subpage: 'accounts' })); await flush()
    const out = screen.getByRole('button', { name: 'Disconnect' })
    fireEvent.click(out); fireEvent.click(out)
    expect(s.oauthDisconnect).not.toHaveBeenCalled()
    cleanup()
    render(createElement(ProvidersSubpage, { subpage: 'custom-endpoints' })); await flush()
    const del = screen.getByRole('button', { name: 'Delete endpoint Local' })
    fireEvent.click(del); fireEvent.click(del)
    expect(s.customEndpointsDelete).not.toHaveBeenCalled()
  })

  it('F3: an armed delete goes back to rest by itself, and fires on a second click after a pause', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const s = settings(); w.settings = s
    render(createElement(ProvidersSubpage, { subpage: 'custom-endpoints' })); await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Delete endpoint Local' }))
    await act(async () => { vi.advanceTimersByTime(5000) })
    expect(screen.getByRole('button', { name: 'Delete endpoint Local' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Delete endpoint Local' }))
    await act(async () => { vi.advanceTimersByTime(700) })
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete endpoint Local' }))
    await flush()
    expect(s.customEndpointsDelete).toHaveBeenCalledWith('ep1')
  })

  it('F3: the credential vault and the archived sessions and checkpoints use useTwoClick, not a toggle of their own', () => {
    const src = read('src/renderer/settings/DesktopExtraPages.tsx')
    expect(src).not.toMatch(/confirmRemoveId|confirmDeleteId|confirmDeleteEp|confirmDisconnect|confirmPrune|confirmRemove\b/)
    expect(src).toMatch(/twoClick\.confirm\(it\.id\)/)
  })

  it('F6: a refused Activate or Delete of a custom endpoint is shown in the page notice', async () => {
    const s = settings({ customEndpointsActivate: vi.fn(async () => { throw new Error('Error invoking remote method \'x\': Error: endpoint is gone') }) }); w.settings = s
    render(createElement(ProvidersSubpage, { subpage: 'custom-endpoints' })); await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }))
    await flush()
    expect(screen.getByText('endpoint is gone')).toBeTruthy()
  })

  it('F11: Set active takes two clicks and says it applies to the next start of Hermes', async () => {
    const activate = vi.fn(async () => ({ ok: true }))
    w.ops = { profilesList: async () => ({ active: 'default', profiles: [{ name: 'default', is_active: true }, { name: 'work' }] }), profileActivate: activate }
    render(createElement(ProfilesSubpage)); await flush()
    const set = screen.getByRole('button', { name: 'Set active' })
    fireEvent.click(set); fireEvent.click(set)
    expect(activate).not.toHaveBeenCalled()
    expect(screen.getByText(/next start of Hermes/)).toBeTruthy()
  })
})

describe('audit 36 lane F: cron', () => {
  const job = (patch: Partial<CronJob> = {}): CronJob => ({ job_id: 'j', name: 'n', schedule: '0 8 * * *', enabled: true, state: 'scheduled', ...patch })

  it('F4: a finished job (enabled false, state completed) is "completed", not paused, and cannot be resumed or run', () => {
    const done = job({ enabled: false, state: 'completed', next_run_at: null, last_status: 'ok' })
    expect(isFinished(done)).toBe(true)
    expect(isPaused(done)).toBe(false)
    expect(nextRunLabel(done, Date.now())).toBe('completed')
    expect(statusTone(done)).toBe('ok')
    expect(nextRunLabel(job({ enabled: false, state: 'error' }), Date.now())).toBe('stopped: error')
    expect(statusTone(job({ state: 'error', last_status: 'ok' }))).toBe('failed')
    // A paused job is still paused, with or without a state.
    expect(isPaused(job({ enabled: false, state: 'paused' }))).toBe(true)
    expect(isPaused(job({ enabled: false }))).toBe(true)
    const panel = read('src/renderer/cron/CronPanel.tsx')
    expect(panel).toMatch(/disabled=\{started \|\| paused \|\| finished\}/)
    expect(panel).toMatch(/disabled=\{busy === job\.job_id \|\| finished\}/)
  })

  it('F8: "every N min" and "every N hours" are said only when every day matches', () => {
    expect(humanSchedule('0 */2 * * 1-5')).toBe('0 */2 * * 1-5')
    expect(humanSchedule('*/15 * * * 1-5')).toBe('*/15 * * * 1-5')
    expect(humanSchedule('* * 1 * *')).toBe('* * 1 * *')
    expect(humanSchedule('0 */2 * * *')).toBe('every 2 hours')
    expect(humanSchedule('*/15 * * * *')).toBe('every 15 min')
    expect(humanSchedule('* * * * *')).toBe('every minute')
  })

  it('a refused pause or delete reads the list again', () => {
    const panel = read('src/renderer/cron/CronPanel.tsx')
    expect(panel.match(/void useSessions\.getState\(\)\.loadJobs\(\)[^\r\n]*\r?\n\s*\} finally \{ setBusy\(null\)/g)).toHaveLength(2)
  })
})

describe('audit 36 lane F: plugin tabs', () => {
  it('F9: a plugin text setting is written on Enter or Save, not when focus leaves it', async () => {
    const request = vi.fn(async () => ({ plugin: undefined }))
    w.gw = { ...(w.gw as object), request }
    render(createElement(PluginSettings, { pluginId: 'p', fields: [{ key: 'k', label: 'Name', type: 'string', value: 'old' }] as never, onSaved: () => {} }))
    const input = screen.getByRole('textbox', { name: 'Name' })
    fireEvent.change(input, { target: { value: 'half-typed' } })
    fireEvent.blur(input)
    await flush()
    expect(request).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save Name' }))
    await flush()
    expect(request).toHaveBeenCalledWith('plugins.manage', { action: 'settings', key: 'p', values: { k: 'half-typed' } })
    request.mockClear()
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'again' } })
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Name' }), { key: 'Enter' })
    await flush()
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('F10: a late answer for the vault chosen first does not overwrite the notes of the vault chosen second', async () => {
    const slow = deferred<unknown>()
    const rest = vi.fn(async (_plugin: string, path: string) => {
      if (path === '/vaults') return [{ name: 'A', path: 'C:/a', note_count: 1 }, { name: 'B', path: 'C:/b', note_count: 1 }]
      if (path.startsWith('/notes?vault=A')) return slow.promise
      if (path.startsWith('/notes?vault=B')) return [{ id: 'b1', name: 'Note of B', path: 'b1.md' }]
      return []
    })
    w.plugins = { rest }
    render(createElement(ObsidianTab))
    await flush()
    fireEvent.change(screen.getByRole('combobox', { name: 'Select Obsidian vault' }), { target: { value: 'B' } })
    await flush()
    expect(screen.getByText('Note of B')).toBeTruthy()
    slow.resolve([{ id: 'a1', name: 'Note of A', path: 'a1.md' }])
    await flush()
    expect(screen.queryByText('Note of A')).toBeNull()
    expect(screen.getByText('Note of B')).toBeTruthy()
  })

  it('F10: Memory Wiki keeps the answer to the newest search when an older one is slower', async () => {
    const slow = deferred<unknown>()
    const rest = vi.fn(async (_plugin: string, path: string) => {
      if (path.includes('q=&')) return slow.promise
      return { subjects: [{ slug: 'new', name: 'Fresh subject', session_count: 1, message_count: 1 }] }
    })
    w.plugins = { rest }
    render(createElement(MemoryWikiTab))
    await flush()
    fireEvent.change(screen.getByRole('textbox', { name: 'Search subjects' }), { target: { value: 'x' } })
    await act(async () => { await new Promise(r => setTimeout(r, 300)) })
    expect(screen.getByText('Fresh subject')).toBeTruthy()
    slow.resolve({ subjects: [{ slug: 'old', name: 'Stale subject', session_count: 1, message_count: 1 }] })
    await flush()
    expect(screen.queryByText('Stale subject')).toBeNull()
    expect(screen.getByText('Fresh subject')).toBeTruthy()
  })

  it('S-1 and S-3: the missing-plugin message is balanced, and a long unbroken description wraps anywhere and carries its whole text', () => {
    expect(read('src/renderer/plugins/PluginGate.tsx')).toMatch(/max-w-\[460px\][^"]*\[text-wrap:balance\]/)
    expect(read('src/renderer/plugins/CapCards.tsx')).toMatch(/\[overflow-wrap:anywhere\]`\} title=\{description\}/)
  })

  it('a hub search that timed out says so instead of "No hub skill matches."', () => {
    const src = read('src/renderer/plugins/CapabilitiesTab.tsx')
    expect(src).toMatch(/res\?\.timed_out/)
    expect(src).toMatch(/hubLoading \|\| hubNotice\?\.bad \? null/)
  })
})
