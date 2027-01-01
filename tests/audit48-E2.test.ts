// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BackupSubpage, CheckpointsCard, GatewaySettingsSubpage } from '../src/renderer/settings/DesktopExtraPages'
import { MemoryTab } from '../src/renderer/plugins/MemoryTab'
import { SecurityTab, scanChatTitle, scanPrompt } from '../src/renderer/plugins/SecurityTab'
import { SettingRow } from '../src/renderer/settings/SettingRow'
import { SettingsTab } from '../src/renderer/settings/SettingsTab'
import { useSettings } from '../src/renderer/settings/useSettings'
import { useGatewayStatus } from '../src/renderer/shell/ConnectionBanner'

const w = window as unknown as Record<string, unknown>
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })
const wait = (ms: number) => act(async () => { vi.advanceTimersByTime(ms) })

afterEach(() => { cleanup(); vi.useRealTimers() })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  w.gw = { status: async () => ({ state: 'ready' }), onStatus: () => () => {}, onEvent: () => () => {}, request: async () => ({}) }
  useGatewayStatus.setState({ status: { state: 'ready' } })
})

describe('audit 48 lane E2, E8: resets and gateway Stop/Restart take two clicks through useTwoClick', () => {
  it('gateway Stop and Restart: a double click fires nothing, a pause then a second click fires once, an armed one rests by itself', async () => {
    const stop = vi.fn(async () => ({ ok: true })), restart = vi.fn(async () => ({ ok: true }))
    w.ops = { status: async () => null, state: async () => null, reconnect: async () => true, gatewayStop: stop, gatewayRestart: restart, gatewayStart: async () => ({ ok: true }), run: async () => null, onLine: () => () => {}, onDone: () => () => {} }
    render(createElement(GatewaySettingsSubpage)); await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    fireEvent.click(screen.getByRole('button', { name: /Confirm stop/ }))
    expect(stop).not.toHaveBeenCalled()
    await wait(5000)
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop' })); await wait(700)
    fireEvent.click(screen.getByRole('button', { name: /Confirm stop/ })); await flush()
    expect(stop).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /Restart gateway/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm restart' }))
    expect(restart).not.toHaveBeenCalled()
    await wait(700)
    fireEvent.click(screen.getByRole('button', { name: 'Confirm restart' })); await flush()
    expect(restart).toHaveBeenCalledTimes(1)
  })

  it('a single setting\'s reset: a double click does not reset, and it disarms by itself', async () => {
    const reset = vi.fn(async () => {})
    useSettings.setState({ reset } as never)
    const field = { key: 'agent.max_turns', type: 'number', description: 'd', category: 'agent', value: 5, fallback: 90, changed: true, secret: false, hasValue: true, known: true }
    render(createElement(SettingRow, { field: field as never })); await flush()
    const btn = () => screen.getByRole('button', { name: /Reset to default|Click again to confirm/ })
    fireEvent.click(btn()); fireEvent.click(btn())
    expect(reset).not.toHaveBeenCalled()
    await wait(5000)
    expect(btn().textContent).toBe('Reset to default')
    fireEvent.click(btn()); await wait(700); fireEvent.click(btn()); await flush()
    expect(reset).toHaveBeenCalledWith('agent.max_turns')
  })

  it('Reset all settings: a double click does not reset, the warning goes away with the arming, a paused second click resets', async () => {
    const resetAll = vi.fn(async () => ({}))
    w.shell = { modelCatalog: async () => ({ models: [], policy: [] }) }
    w.settings = { load: async () => ({ fields: [] }), resetAll, envList: async () => ({}), envCatalog: async () => ({}) }
    useSettings.setState({ fields: [], loaded: true, loading: false, error: null, load: async () => {} } as never)
    render(createElement(SettingsTab)); await flush()
    const btn = () => screen.getByRole('button', { name: 'Reset to defaults' })
    fireEvent.click(btn()); fireEvent.click(btn())
    expect(resetAll).not.toHaveBeenCalled()
    expect(screen.getByText(/Click Confirm to reset the settings/)).toBeTruthy()
    await wait(5000)
    expect(screen.queryByText(/Click Confirm to reset the settings/)).toBeNull()
    fireEvent.click(btn()); await wait(700); fireEvent.click(btn()); await flush()
    expect(resetAll).toHaveBeenCalledTimes(1)
  })
})

describe('audit 48 lane E2, E4: the security scan prompt, title and profile', () => {
  beforeEach(() => vi.useRealTimers())

  it('the prompt tells the agent to honour the scan context; the title is unique per scan and at most 100 characters', () => {
    expect(scanPrompt('scan_abc123def', 'D:/r')).toMatch(/security_scan_get section summary and honor its user-supplied context/)
    expect(scanChatTitle('repo', 'scan_abc123def')).toBe('Security scan · repo · abc123')
    expect(scanChatTitle('repo', 'scan_zzzzzz1')).not.toBe(scanChatTitle('repo', 'scan_abc123def'))
    expect(scanChatTitle('x'.repeat(300), 'scan_abc123def').length).toBe(100)
    expect(scanChatTitle('x'.repeat(300), 'scan_abc123def').endsWith(' · abc123')).toBe(true)
  })

  const run = async (owner: () => Promise<unknown>) => {
    const calls: Array<[string, Record<string, unknown>]> = []
    w.plugins = { rest: async (_p: string, path: string) => path === '/owner' ? owner() : path.startsWith('/scans') && !path.includes('/session') ? { scanId: 'scan_abc123def' } : { items: [] } }
    w.gw = { status: async () => ({ state: 'ready' }), onStatus: () => () => {}, onEvent: () => () => {}, request: async (m: string, a: Record<string, unknown>) => { calls.push([m, a]); return m === 'session.create' ? { session_id: 's1' } : {} } }
    render(createElement(SecurityTab)); await flush()
    fireEvent.click(screen.getByRole('button', { name: /New scan/ }))
    fireEvent.change(screen.getByPlaceholderText(/Local repository path/), { target: { value: 'C:/Projects/repo' } })
    fireEvent.click(screen.getByRole('button', { name: /Start scan/ }))
    await vi.waitFor(() => expect(calls.length).toBe(2))
    return calls
  }

  it('session.create carries the unique title and no profile (Hermes refuses one there); prompt.submit carries the owner', async () => {
    const calls = await run(async () => ({ profile: ' work ' }))
    expect(calls.map(c => c[0])).toEqual(['session.create', 'prompt.submit'])
    expect(calls[0][1]).toEqual({ title: 'Security scan · repo · abc123', cwd: 'C:/Projects/repo' })
    expect(calls[1][1]).toMatchObject({ profile: 'work', session_id: 's1' })
  })

  it('an owner route that is refused or fails starts the scan without a profile, as before', async () => {
    const calls = await run(async () => { throw new Error('not allowed') })
    expect(calls[0][1]).not.toHaveProperty('profile')
    expect(calls[1][1]).not.toHaveProperty('profile')
  })
})

describe('audit 48 lane E2, E6: background-action polling stops when the page is left and says so when the status call is dead', () => {
  const caps = (status: () => Promise<unknown>) => { w.capabilities = { actionStatus: vi.fn(status) }; return w.capabilities as { actionStatus: ReturnType<typeof vi.fn> } }
  const snap = () => { w.ops = { snapshotBackup: async () => ({ archive: 'a.zip' }) } }

  it('snapshot: five failed status calls in a row end in a failure note, not "running in the background"', async () => {
    snap(); const c = caps(async () => { throw new Error('down') })
    render(createElement(BackupSubpage, { onExport: () => {}, onImport: () => {} })); await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Create snapshot' }))
    await flush()
    for (let i = 0; i < 6; i += 1) await wait(1000)
    expect(c.actionStatus).toHaveBeenCalledTimes(5)
    const note = screen.getByText(/Could not read the snapshot status/)
    expect(note.className).toContain('text-rk')
  })

  it('snapshot: a status call that fails now and then does not end the wait', async () => {
    snap(); let n = 0
    const c = caps(async () => { n += 1; if (n % 2) throw new Error('blip'); return { running: n < 8, exit_code: 0 } })
    render(createElement(BackupSubpage, { onExport: () => {}, onImport: () => {} })); await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Create snapshot' })); await flush()
    for (let i = 0; i < 9; i += 1) await wait(1000)
    expect(c.actionStatus.mock.calls.length).toBe(8)
    expect(screen.getByText('Snapshot written to a.zip')).toBeTruthy()
  })

  it('snapshot and prune: leaving the page stops the polling', async () => {
    snap(); const c = caps(async () => ({ running: true }))
    w.ops = { ...(w.ops as object), checkpointsList: async () => ({ sessions: [], total_bytes: 0 }), checkpointsPrune: async () => ({}) }
    const first = render(createElement(BackupSubpage, { onExport: () => {}, onImport: () => {} })); await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Create snapshot' })); await flush()
    await wait(1000)
    expect(c.actionStatus).toHaveBeenCalledTimes(1)
    first.unmount()
    for (let i = 0; i < 5; i += 1) await wait(1000)
    expect(c.actionStatus).toHaveBeenCalledTimes(1)
    cleanup(); c.actionStatus.mockClear()
    render(createElement(CheckpointsCard)); await flush()
    const prune = () => screen.getByRole('button', { name: /Prune checkpoints|Confirm prune/ })
    fireEvent.click(prune()); await wait(700); fireEvent.click(prune()); await flush()
    await wait(1000)
    expect(c.actionStatus).toHaveBeenCalledTimes(1)
    cleanup()
    for (let i = 0; i < 5; i += 1) await wait(1000)
    expect(c.actionStatus).toHaveBeenCalledTimes(1)
  })
})

describe('audit 48 lane E2, I5: the Memory tab shows the ByteRover row only when it is configured', () => {
  beforeEach(() => vi.useRealTimers())
  const open = async (byterover: unknown) => {
    w.plugins = { rest: async () => ({ builtin: { stores: [] }, honcho: {}, byterover }) }
    render(createElement(MemoryTab)); await flush()
    fireEvent.click(screen.getByRole('tab', { name: /Memory Providers/ })); await flush()
  }
  it('hidden when not configured, shown when configured', async () => {
    await open({ provider_configured: false, brv_available: false })
    expect(screen.getByText('Honcho')).toBeTruthy()
    expect(screen.queryAllByText('ByteRover')).toHaveLength(0)
    cleanup()
    await open({ provider_configured: true, brv_available: true })
    expect(screen.getAllByText('ByteRover').length).toBeGreaterThan(0)
  })
})

describe('audit 48 lane E2, S4: plugin tab headers wrap instead of overflowing', () => {
  // jsdom has no layout, so the class tokens are all that can be pinned; the pixels are checked in the window.
  it.each(['CapabilitiesTab', 'MemoryTab', 'MemoryWikiTab', 'SecurityTab'])('%s: the strip wraps and its tab list has its own height', name => {
    const src = readFileSync(`src/renderer/plugins/${name}.tsx`, 'utf8')
    expect(src).toContain('flex min-h-9 shrink-0 flex-wrap items-center')
    expect(src).toContain('flex h-9 items-center" role="tablist"')
    expect(src).not.toContain('flex h-9 shrink-0 items-center gap-2 bg-sb')
  })
  it.each(['CapabilitiesTab', 'MemoryTab', 'MemoryWikiTab'])('%s: the search field shrinks before the Refresh button wraps', name => {
    const src = readFileSync(`src/renderer/plugins/${name}.tsx`, 'utf8')
    expect(src).toContain('min-w-[190px] flex-1 basis-0')
    expect(src).toMatch(/min-w-0 shrink items-center/)
  })
})
