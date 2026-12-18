// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startStreamDeck, type StreamDeckSocket } from '../src/main/streamdeck'
import { cpuPercentFromDelta, createSystemSampler, parseNvidiaSmi, registerSysInfoIpc, resolveNvidiaSmi } from '../src/main/sysinfo'
import { EMPTY_TURN, reduceTurn } from '../src/renderer/chat/reduceTurn'
import { useChat } from '../src/renderer/chat/useChat'
import { useSessions } from '../src/renderer/sessions/useSessions'
import { StatusBar } from '../src/renderer/shell/StatusBar'
import {
  formatBytesGb,
  formatElapsed,
  formatMbGb,
  isDefaultStatusBarLayout,
  loadBarTone,
  loadTone,
  promptCacheNextTickMs,
  promptCacheStatus,
  sanitizeHiddenIds,
  STATUSBAR_CATALOG,
  STATUSBAR_DEFAULT_HIDDEN,
  STATUSBAR_HIDDEN_KEY,
  STATUSBAR_VISIBLE_KEY,
  useStatusBarPrefs
} from '../src/renderer/shell/statusBarPrefs'

const readSrc = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')

describe('rev 56: main system resources sampler & IPC trust boundary', () => {
  it('parseNvidiaSmi parses valid RTX output, handles missing temp, and rejects invalid rows', () => {
    expect(parseNvidiaSmi('NVIDIA GeForce RTX 4070, 42, 1981, 24576, 38.06\n')).toEqual({
      name: 'NVIDIA GeForce RTX 4070',
      utilPercent: 42,
      vramUsedMb: 1981,
      vramTotalMb: 24576,
      tempC: 38
    })
    expect(parseNvidiaSmi('RTX A4000, 12, 512, 16384, [N/A]')).toEqual({
      name: 'RTX A4000',
      utilPercent: 12,
      vramUsedMb: 512,
      vramTotalMb: 16384,
      tempC: null
    })
    expect(parseNvidiaSmi('')).toBeNull()
    expect(parseNvidiaSmi('BadRow, NaN, 100, 0')).toBeNull()
  })

  it('cpuPercentFromDelta computes accurate utilisation from consecutive tick snapshots', () => {
    expect(cpuPercentFromDelta(null, { idle: 100, total: 200 })).toBeNull()
    expect(cpuPercentFromDelta({ idle: 100, total: 200 }, { idle: 100, total: 200 })).toBeNull()
    expect(cpuPercentFromDelta({ idle: 100, total: 200 }, { idle: 175, total: 300 })).toBe(25)
    expect(cpuPercentFromDelta({ idle: 100, total: 200 }, { idle: 100, total: 300 })).toBe(100)
  })

  it('createSystemSampler coalesces concurrent calls, throttles within minIntervalMs, retries transient GPU errors, and disables missing binary', async () => {
    let ticks = 0
    let clock = 1_700_000_000_000
    const queryNvidia = vi.fn(async () => ({ kind: 'ok' as const, output: 'NVIDIA GeForce RTX 4070, 35, 4096, 24576, 44' }))
    const sample = createSystemSampler({
      readCpus: () => {
        ticks += 1
        return [{ model: 'x', speed: 1, times: { user: ticks * 20, nice: 0, sys: 0, idle: ticks * 80, irq: 0 } }]
      },
      readTotalMem: () => 64 * 1024 ** 3,
      readFreeMem: () => 40 * 1024 ** 3,
      queryNvidia,
      now: () => clock,
      minIntervalMs: 1_000
    })

    const [a, b] = await Promise.all([sample(), sample()])
    expect(a).toBe(b)
    expect(queryNvidia).toHaveBeenCalledTimes(1)
    expect(a.cpuPercent).toBe(20)
    expect(a.ramPercent).toBe(38)
    expect(a.gpu?.utilPercent).toBe(35)

    // Within 1 s returns cached sample without respawning nvidia-smi or skewing CPU delta.
    clock += 200
    expect(await sample()).toBe(a)
    expect(queryNvidia).toHaveBeenCalledTimes(1)

    // Transient GPU error does NOT permanently disable GPU telemetry; missing binary does.
    const transient = vi.fn()
      .mockResolvedValueOnce({ kind: 'error' })
      .mockResolvedValueOnce({ kind: 'ok', output: 'RTX 4070, 12, 1024, 24576, 40' })
    const flaky = createSystemSampler({
      readCpus: () => [{ model: 'x', speed: 1, times: { user: 10, nice: 0, sys: 0, idle: 90, irq: 0 } }],
      readTotalMem: () => 16 * 1024 ** 3,
      readFreeMem: () => 8 * 1024 ** 3,
      queryNvidia: transient,
      minIntervalMs: 0
    })
    expect((await flaky()).gpu).toBeNull()
    expect((await flaky()).gpu?.utilPercent).toBe(12)
    expect(transient).toHaveBeenCalledTimes(2)

    const missing = vi.fn(async () => ({ kind: 'missing' as const }))
    const noGpu = createSystemSampler({
      readCpus: () => [{ model: 'x', speed: 1, times: { user: 10, nice: 0, sys: 0, idle: 90, irq: 0 } }],
      readTotalMem: () => 16 * 1024 ** 3,
      readFreeMem: () => 8 * 1024 ** 3,
      queryNvidia: missing,
      minIntervalMs: 0
    })
    expect((await noGpu()).gpu).toBeNull()
    expect((await noGpu()).gpu).toBeNull()
    expect(missing).toHaveBeenCalledTimes(1)

    expect(resolveNvidiaSmi(p => String(p).endsWith('System32\\nvidia-smi.exe'), { SystemRoot: 'C:\\Windows' } as any)).toBe('C:\\Windows\\System32\\nvidia-smi.exe')
    expect(resolveNvidiaSmi(() => false, { SystemRoot: 'C:\\Windows' } as any)).toBeNull()
  })

  it('registerSysInfoIpc rejects callers outside the main workstation window', () => {
    let handler!: (event: any) => unknown
    const sampler = vi.fn(async () => ({ cpuPercent: 10, cpuCores: 8, ramUsedBytes: 1, ramTotalBytes: 2, ramPercent: 50, gpu: null, sampledAt: 1 }))
    const mainSender = { id: 1 }
    registerSysInfoIpc(
      { handle: (ch: string, fn: (event: any) => unknown) => { expect(ch).toBe('sys:resources'); handler = fn } } as any,
      event => { if (event.sender !== mainSender) throw new Error('action is for the workstation window only') },
      sampler
    )
    expect(() => handler({ sender: { id: 2 } })).toThrow(/workstation window only/)
    expect(sampler).not.toHaveBeenCalled()
    expect(handler({ sender: mainSender })).toBeInstanceOf(Promise)
    expect(sampler).toHaveBeenCalledTimes(1)
  })
})

describe('rev 56: Stream Deck status IPC reporting', () => {
  it('exposes sd:status and emits live connect/disconnect events to the main window only', () => {
    const handlers = new Map<string, (e: any, ...a: any[]) => any>()
    const sent: Array<[string, any]> = []
    const mainContents = { send: (ch: string, val: any) => sent.push([ch, val]) }
    let sock!: StreamDeckSocket
    const handle = startStreamDeck({
      ipcMain: {
        on: () => {},
        removeListener: () => {},
        handle: (ch: string, fn: (e: any, ...a: any[]) => any) => { handlers.set(ch, fn) },
        removeHandler: (ch: string) => { handlers.delete(ch) }
      } as any,
      getWindow: () => ({ isDestroyed: () => false, isFocused: () => true, webContents: mainContents as any }),
      getProfile: () => 'default',
      url: 'ws://127.0.0.1:47321/hermes',
      createSocket: () => {
        sock = { readyState: 1, send: vi.fn(), close: vi.fn(), onopen: null, onmessage: null, onclose: null, onerror: null }
        return sock
      }
    })

    const statusHandler = handlers.get('sd:status')!
    expect(statusHandler({ sender: mainContents })).toEqual({ connected: false, configured: true })
    sock.onopen?.({})
    expect(statusHandler({ sender: mainContents })).toEqual({ connected: true, configured: true })
    expect(statusHandler({ sender: {} })).toEqual({ connected: false, configured: false })
    expect(sent).toContainEqual(['sd:status', { connected: true, configured: true }])
    sock.onclose?.({})
    expect(statusHandler({ sender: mainContents })).toEqual({ connected: false, configured: true })
    expect(sent).toContainEqual(['sd:status', { connected: false, configured: true }])
    handle.stop()
  })
})

describe('rev 56: statusBarPrefs, prompt cache TTL, and reducer usage merge', () => {
  beforeEach(() => {
    localStorage.clear()
    useStatusBarPrefs.setState({ visible: true, hidden: [...STATUSBAR_DEFAULT_HIDDEN] })
  })

  it('computes prompt cache live/cold states (including warmUntil=0 cold) and exact <1m boundary ticks', () => {
    const now = 1_700_000_000_000
    expect(promptCacheStatus(undefined, now)).toEqual({})
    expect(promptCacheStatus(0, now)).toEqual({ live: false })
    expect(promptCacheStatus(now / 1000 - 1, now)).toEqual({ live: false })
    expect(promptCacheStatus(now / 1000 + 30, now)).toEqual({ live: true, timeLeft: '<1m' })
    expect(promptCacheStatus(now / 1000 + 125, now)).toEqual({ live: true, timeLeft: '2m' })
    expect(promptCacheStatus(now / 1000 + 28 * 60, now)).toEqual({ live: true, timeLeft: '28m' })
    expect(promptCacheStatus(now / 1000 + 90 * 60, now)).toEqual({ live: true, timeLeft: '1h 30m' })

    // Tick from 1m into <1m at 60 s remaining, then to cold at exact expiry.
    const warm = now / 1000 + 75
    expect(promptCacheStatus(warm, now)).toEqual({ live: true, timeLeft: '1m' })
    const tickToSubMin = promptCacheNextTickMs(warm, now)
    expect(promptCacheStatus(warm, tickToSubMin)).toEqual({ live: true, timeLeft: '<1m' })
    const tickToCold = promptCacheNextTickMs(warm, tickToSubMin)
    expect(promptCacheStatus(warm, tickToCold)).toEqual({ live: false })

    expect(formatElapsed(95_000)).toBe('01:35')
    expect(formatBytesGb(24 * 1024 ** 3, 0)).toBe('24 GB')
    expect(formatMbGb(24576, 0)).toBe('24 GB')
    expect([loadTone(30), loadTone(80), loadTone(95)]).toEqual(['text-tx3', 'text-ng', 'text-rk'])
    expect([loadBarTone(30), loadBarTone(60), loadBarTone(80), loadBarTone(95)]).toEqual(['bg-ps', 'bg-ac', 'bg-ng', 'bg-rk'])
  })

  it('sanitizes hidden ids, locks palette visible, persists customization, and resets to defaults', () => {
    expect(sanitizeHiddenIds(['cron', 'palette', 'bogus', 'cron'])).toEqual(['cron'])
    expect(sanitizeHiddenIds([])).toEqual([])
    expect(isDefaultStatusBarLayout([...STATUSBAR_DEFAULT_HIDDEN].reverse())).toBe(true)

    useStatusBarPrefs.getState().setItemVisible('palette', false)
    expect(useStatusBarPrefs.getState().hidden).not.toContain('palette')

    useStatusBarPrefs.getState().setItemVisible('cron', true)
    expect(useStatusBarPrefs.getState().hidden).not.toContain('cron')
    expect(isDefaultStatusBarLayout(useStatusBarPrefs.getState().hidden)).toBe(false)
    expect(JSON.parse(localStorage.getItem(STATUSBAR_HIDDEN_KEY)!)).not.toContain('cron')

    useStatusBarPrefs.getState().resetLayout()
    expect(isDefaultStatusBarLayout(useStatusBarPrefs.getState().hidden)).toBe(true)

    useStatusBarPrefs.getState().toggleVisible()
    expect(useStatusBarPrefs.getState().visible).toBe(false)
    expect(localStorage.getItem(STATUSBAR_VISIBLE_KEY)).toBe('0')
  })

  it('reduceTurn captures prompt_cache_warm_until on session.usage and session.info without losing prior usage fields', () => {
    const warm = 1_800_000_000
    const s1 = reduceTurn(EMPTY_TURN, { type: 'session.usage', payload: { usage: { calls: 3, context_used: 50000, context_max: 200000, cache_hit_pct: 84 } } })
    const s2 = reduceTurn(s1, { type: 'session.usage', payload: { prompt_cache_warm_until: warm } })
    expect(s2.usage?.calls).toBe(3)
    expect(s2.usage?.context_used).toBe(50000)
    expect(s2.usage?.cache_warm_until).toBe(warm)
    const s3 = reduceTurn(s2, { type: 'session.info', payload: { prompt_cache_warm_until: 0 } })
    expect(s3.usage?.context_used).toBe(50000)
    expect(s3.usage?.cache_warm_until).toBe(0)
  })
})

describe('rev 56: StatusBar component rendering, right-click customization, and Sidebar cleanup', () => {
  const origOps = (window as any).ops
  const origShell = (window as any).shell
  const origGw = (window as any).gw

  beforeEach(() => {
    localStorage.clear()
    useStatusBarPrefs.setState({ visible: true, hidden: [...STATUSBAR_DEFAULT_HIDDEN] })
    useSessions.setState({
      rows: [{ session_id: 's1', title: 'Test', model: 'm', message_count: 2, running: false, cwd: 'C:\\Users\\user' } as any],
      selected: 's1',
      delegated: [],
      jobs: []
    })
    useChat.setState({
      sessionId: 's1',
      turn: { ...EMPTY_TURN, usage: { calls: 2, context_used: 40_000, context_max: 200_000, context_percent: 20, cache_hit_pct: 88, avg_tps: 72, cache_warm_until: Math.floor(Date.now() / 1000) + 1500 } }
    })
    ;(window as any).ops = {
      systemResources: vi.fn(async () => ({
        cpuPercent: 18,
        cpuCores: 24,
        ramUsedBytes: 24 * 1024 ** 3,
        ramTotalBytes: 64 * 1024 ** 3,
        ramPercent: 38,
        gpu: { name: 'NVIDIA GeForce RTX 4070', utilPercent: 42, vramUsedMb: 2048, vramTotalMb: 24576, tempC: 39 },
        sampledAt: Date.now()
      })),
      status: vi.fn(async () => null)
    }
    ;(window as any).shell = {
      isFocused: vi.fn(async () => true),
      onFocus: vi.fn(() => () => {}),
      copy: vi.fn(async () => true),
      popout: { open: vi.fn(async () => true) }
    }
    ;(window as any).gw = {
      status: vi.fn(async () => ({ state: 'ready' })),
      onStatus: vi.fn(() => () => {}),
      onEvent: vi.fn(() => () => {})
    }
  })

  afterEach(() => {
    cleanup()
    ;(window as any).ops = origOps
    ;(window as any).shell = origShell
    ;(window as any).gw = origGw
  })

  it('renders full-width rail with moved footer items, live resources, prompt cache, and no accent swatch or version number', async () => {
    const spyFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    try {
      const { container, getByText } = render(<StatusBar />)
      await act(async () => { await Promise.resolve(); await Promise.resolve() })
      const bar = container.querySelector('footer[data-statusbar]')!
      expect(bar).not.toBeNull()
      expect(bar.textContent).toContain('Backend')
      expect(bar.textContent).toContain('user')
      expect(bar.textContent).toContain('Agents')
      expect(bar.textContent).toContain('Cache live')
      expect(bar.textContent).toContain('CPU 18%')
      expect(bar.textContent).toContain('RAM 38%')
      expect(bar.textContent).toContain('GPU 42%')
      expect(bar.textContent).toContain('Warm')
      expect(bar.textContent).toContain('Cool')
      expect(bar.textContent).not.toMatch(/#[0-9a-f]{6}/i)
      expect(bar.textContent).not.toMatch(/\bv\d+\.\d+\.\d+/)

      // Right-click opens customize menu with every catalogue item, keeps menu open on toggle, resets, and hides bar.
      fireEvent.contextMenu(bar, { clientX: 200, clientY: 600 })
      const menu = document.querySelector('[data-statusbar-menu]')!
      expect(menu).not.toBeNull()
      expect(menu.className).toContain('flex-col')
      expect(menu.querySelectorAll('[role=menuitemcheckbox]').length).toBe(STATUSBAR_CATALOG.length)

      const resetBtn = getByText('Reset to defaults').closest('button')!
      expect(resetBtn.disabled).toBe(true)

      fireEvent.click(getByText('Terminal shortcut'))
      expect(document.querySelector('[data-statusbar-menu]')).not.toBeNull() // stays open for multi-toggle
      expect(bar.querySelector('[data-statusbar-item="terminal"]')).not.toBeNull()
      expect(resetBtn.disabled).toBe(false)

      fireEvent.click(resetBtn)
      expect(bar.querySelector('[data-statusbar-item="terminal"]')).toBeNull()

      fireEvent.click(getByText('Hide status bar'))
      expect(container.querySelector('footer[data-statusbar]')).toBeNull()
    } finally {
      spyFocus.mockRestore()
    }
  })

  it('removes the old StatusRow from Sidebar and wires StatusBar + Ctrl+Shift+S in App', () => {
    const sidebar = readSrc('src/renderer/sessions/Sidebar.tsx')
    expect(sidebar).not.toContain('function StatusRow')
    expect(sidebar).not.toContain('data-status-row')
    const app = readSrc('src/renderer/App.tsx')
    expect(app).toContain('<ErrorBoundary name="Status bar" quiet><StatusBar /></ErrorBoundary>')
    expect(app).toContain('useStatusBarPrefs.getState().toggleVisible()')
  })
})
