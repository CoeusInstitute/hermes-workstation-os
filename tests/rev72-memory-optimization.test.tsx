// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDictation } from '../src/renderer/chat/Composer'
import { Orb } from '../src/renderer/context/Orb'
import { useGraphActivity } from '../src/renderer/graph/activity'
import { GLOBE_IDLE_RELEASE_MS } from '../src/renderer/graph/GraphTab'
import ThinkingOrbsPill from '../src/renderer/vendor/ThinkingOrbsPill'
import { IDLE_SLEEP_MS, canSleepTab, idleTabsToSleep, withoutIds } from '../src/renderer/viewport/activated'
import { useTabs } from '../src/renderer/viewport/useTabs'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')

function make2DContext() {
  return {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    globalAlpha: 1,
    fillStyle: ''
  }
}

describe('rev 72: Electron memory, GPU & bundle optimization', () => {
  const origGpu = (navigator as any).gpu
  const origGetContext = HTMLCanvasElement.prototype.getContext
  const origRaf = window.requestAnimationFrame
  const origCancelRaf = window.cancelAnimationFrame
  const origMatchMedia = window.matchMedia
  const origMediaDevices = navigator.mediaDevices

  beforeEach(() => {
    document.documentElement.style.setProperty('--tx2', '#c8c4bc')
    document.documentElement.style.setProperty('--ac', '#d48b3b')
    document.documentElement.style.setProperty('--rk', '#d85b5b')
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as any
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
    Object.defineProperty(navigator, 'gpu', { value: origGpu, configurable: true, writable: true })
    Object.defineProperty(navigator, 'mediaDevices', { value: origMediaDevices, configurable: true, writable: true })
    HTMLCanvasElement.prototype.getContext = origGetContext
    window.requestAnimationFrame = origRaf
    window.cancelAnimationFrame = origCancelRaf
    window.matchMedia = origMatchMedia
  })

  it('Orb and ThinkingOrbsPill(prefer2D) draw via Canvas 2D without touching WebGPU and throttle idle drift to ~20 fps', async () => {
    const ctx2d = make2DContext()
    HTMLCanvasElement.prototype.getContext = vi.fn((type: string, opts?: { willReadFrequently?: boolean }) => {
      if (opts?.willReadFrequently) return { fillStyle: '', fillRect: vi.fn(), getImageData: () => ({ data: [200, 196, 188, 255] }) }
      return type === '2d' ? ctx2d : null
    }) as any

    const requestAdapter = vi.fn()
    Object.defineProperty(navigator, 'gpu', { value: { requestAdapter, getPreferredCanvasFormat: () => 'bgra8unorm' }, configurable: true, writable: true })

    let now = 100
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const frames: FrameRequestCallback[] = []
    window.requestAnimationFrame = vi.fn(cb => { frames.push(cb); return frames.length })
    window.cancelAnimationFrame = vi.fn()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)

    // Orb uses prefer2D so Dawn/WebGPU is never initialized.
    const orb = render(<Orb loop="noise" size={136} speed={0.3} />)
    await act(async () => { await Promise.resolve() })
    expect(requestAdapter).not.toHaveBeenCalled()
    expect(ctx2d.clearRect).toHaveBeenCalledTimes(1)

    // At idle (speed <= 0.35), Orb paces to 15 fps (~66.7 ms): 34 ms is skipped and 68 ms redraws cleanly.
    now += 34
    frames[frames.length - 1]?.(now)
    expect(ctx2d.clearRect).toHaveBeenCalledTimes(1)
    now += 34
    frames[frames.length - 1]?.(now)
    expect(ctx2d.clearRect).toHaveBeenCalledTimes(2)
    orb.unmount()

    // Active Orb (speed = 1) keeps full 30 fps (~33.3 ms) cadence.
    ctx2d.clearRect.mockClear()
    const busyOrb = render(<Orb loop="vortex" size={136} speed={1} />)
    await act(async () => { await Promise.resolve() })
    expect(ctx2d.clearRect).toHaveBeenCalledTimes(1)
    now += 16
    frames[frames.length - 1]?.(now)
    expect(ctx2d.clearRect).toHaveBeenCalledTimes(1)
    now += 18
    frames[frames.length - 1]?.(now)
    expect(ctx2d.clearRect).toHaveBeenCalledTimes(2)
    busyOrb.unmount()

    // ThinkingOrbsPill without maxFps at active speed (1.0) draws on every 16 ms frame; maxFps=30 paces active loops to 30 fps too.
    ctx2d.clearRect.mockClear()
    const active = render(<ThinkingOrbsPill style="vortex" showsPill={false} showsLabel={false} speed={1} prefer2D />)
    expect(requestAdapter).not.toHaveBeenCalled()
    expect(ctx2d.clearRect).toHaveBeenCalledTimes(1)
    now += 16
    frames[frames.length - 1]?.(now)
    expect(ctx2d.clearRect).toHaveBeenCalledTimes(2)
    active.unmount()
  })

  it('useDictation does not call enumerateDevices on mount and marks hasMic=false on NotFoundError', async () => {
    const enumerateDevices = vi.fn(async () => [])
    const addEventListener = vi.fn()
    const notFound = Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' })
    const getUserMedia = vi.fn().mockRejectedValueOnce(notFound)
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { enumerateDevices, addEventListener, removeEventListener: vi.fn(), getUserMedia }
    })
    ;(window as unknown as { voice: unknown }).voice = { warm: async () => {}, transcribe: async () => ({ text: '' }) }

    const errors: string[] = []
    const { result, unmount } = renderHook(() => useDictation(() => {}, msg => errors.push(msg)))
    expect(enumerateDevices).not.toHaveBeenCalled()
    expect(addEventListener).not.toHaveBeenCalled()
    expect(result.current.hasMic).toBeNull()
    await act(async () => { result.current.toggle() })
    expect(result.current.hasMic).toBe(false)
    expect(errors[0]).toMatch(/Requested device not found/)
    unmount()
  })

  it('useGraphActivity buffers touches prior to initial GraphTab scan and replays them on setLookup', () => {
    // Reset lookup to empty (simulate cold start with GraphTab not yet mounted).
    useGraphActivity.getState().setLookup([], [], false)
    useGraphActivity.getState().beginTurn()

    // Touch arrives while GraphTab has not scanned yet.
    useGraphActivity.getState().touch('read', { path: 'C:/vault/Note.md' })
    expect(Object.keys(useGraphActivity.getState().trace)).toHaveLength(0)

    // A new prompt clears any un-replayed backlog.
    useGraphActivity.getState().beginTurn()
    useGraphActivity.getState().touch('read', { path: 'C:/vault/Fresh.md' })

    // When the user later opens the Graph tab and scan completes, only the current turn's touch lights up.
    useGraphActivity.getState().setLookup([
      { id: 'v:Note.md', kind: 'note', source: 'v', group: 'g', title: 'Note', path: 'C:/vault/Note.md', degree: 0 },
      { id: 'v:Fresh.md', kind: 'note', source: 'v', group: 'g', title: 'Fresh', path: 'C:/vault/Fresh.md', degree: 0 }
    ], [], false)
    expect(useGraphActivity.getState().trace['v:Note.md']).toBeUndefined()
    expect(useGraphActivity.getState().trace['v:Fresh.md']?.kind).toBe('read')
  })

  it('Tab sleeping helpers respect active, recording, audio, piloted and non-page guards and sleep stale warmed tabs too', () => {
    const tabs = [
      { id: 'graph', kind: 'graph' },
      { id: 'web-active', kind: 'web' },
      { id: 'mail-stale', kind: 'mail' },
      { id: 'web-warm-stale', kind: 'web' },
      { id: 'web-fresh', kind: 'web' },
      { id: 'web-rec', kind: 'web' },
      { id: 'web-audio', kind: 'web' },
      { id: 'web-piloted', kind: 'web' },
      { id: 'term-1', kind: 'terminal' }
    ]
    const seen = new Set(tabs.filter(t => t.id !== 'web-warm-stale').map(t => t.id))
    const warm: Record<string, boolean> = { 'web-warm-stale': true }
    const isMounted = (id: string) => seen.has(id) || Boolean(warm[id])
    const now = 10_000_000
    const lastActiveAt: Record<string, number> = {
      'web-active': now - IDLE_SLEEP_MS - 1000,
      'mail-stale': now - IDLE_SLEEP_MS - 1000,
      'web-warm-stale': now - IDLE_SLEEP_MS - 1000,
      'web-fresh': now - 60_000,
      'web-rec': now - IDLE_SLEEP_MS - 1000,
      'web-audio': now - IDLE_SLEEP_MS - 1000,
      'web-piloted': now - IDLE_SLEEP_MS - 1000,
      'term-1': now - IDLE_SLEEP_MS - 1000
    }
    const guard = {
      active: 'web-active',
      recordingTabId: 'web-rec',
      isAudible: (id: string) => id === 'web-audio',
      isPiloted: (id: string) => id === 'web-piloted'
    }

    expect(canSleepTab({ id: 'mail-stale', kind: 'mail' }, guard)).toBe(true)
    expect(canSleepTab({ id: 'web-warm-stale', kind: 'web' }, guard)).toBe(true)
    expect(canSleepTab({ id: 'web-active', kind: 'web' }, guard)).toBe(false)
    expect(canSleepTab({ id: 'web-rec', kind: 'web' }, guard)).toBe(false)
    expect(canSleepTab({ id: 'web-audio', kind: 'web' }, guard)).toBe(false)
    expect(canSleepTab({ id: 'web-piloted', kind: 'web' }, guard)).toBe(false)
    expect(canSleepTab({ id: 'term-1', kind: 'terminal' }, guard)).toBe(false)

    const toSleep = idleTabsToSleep(tabs, isMounted, lastActiveAt, now, IDLE_SLEEP_MS, guard)
    expect(toSleep).toEqual(['mail-stale', 'web-warm-stale'])

    const after = withoutIds(seen, toSleep)
    expect(after.has('mail-stale')).toBe(false)
    expect(after.has('web-fresh')).toBe(true)
    expect(withoutIds(after, ['nonexistent'])).toBe(after)

    // useTabs.coolDown releases warm entries without touching unrelated ones.
    useTabs.setState({ warm: { a: true, b: true } })
    useTabs.getState().coolDown(['a'])
    expect(useTabs.getState().warm).toEqual({ b: true })
  })

  it('pins renderer minification, cache cap, Globe idle-release, watchTurns in App and lazy splitting', () => {
    const vite = read('electron.vite.config.mts')
    expect(vite).toContain('minify: true')
    expect(read('src/main/index.ts')).toContain("appendSwitch('disk-cache-size'")
    expect(read('src/renderer/graph/Globe.tsx')).toContain('dpr={[1, 2]}')
    expect(GLOBE_IDLE_RELEASE_MS).toBe(30_000)
    expect(read('src/renderer/main.tsx')).toMatch(/lazy\(\(\) => import\('\.\/PopoutApp'\)/)
    expect(read('src/renderer/App.tsx')).toMatch(/lazy\(\(\) => import\('\.\/graph\/GraphTab'\)/)
    expect(read('src/renderer/App.tsx')).toContain('watchTurns(')
    expect(read('src/renderer/viewport/ProjectTab.tsx')).not.toContain('watchTurns(')
    expect(read('src/renderer/viewport/Viewport.tsx')).toContain('Sleep tab')
    expect(read('src/renderer/viewport/Viewport.tsx')).toContain('Sleep inactive tabs')
  })
})
