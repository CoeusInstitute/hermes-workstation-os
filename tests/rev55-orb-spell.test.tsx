// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Orb } from '../src/renderer/context/Orb'
import { PageMenu } from '../src/renderer/ui/PageMenu'
import { SpellMenu } from '../src/renderer/ui/SpellMenu'
import ThinkingOrbsPill from '../src/renderer/vendor/ThinkingOrbsPill'
import { focusWebviewByContentsId } from '../src/renderer/viewport/webviews'
import type { PageMenuPayload } from '../src/shared/pageMenu'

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

function makeFakeWebGPU(options: { adapter?: 'ok' | 'null'; lostPromise?: Promise<{ reason: string }> }) {
  const unconfigure = vi.fn()
  const destroy = vi.fn()
  const device = {
    lost: options.lostPromise ?? new Promise(() => {}),
    destroy,
    createShaderModule: vi.fn(() => ({})),
    createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createRenderPipelineAsync: vi.fn(async () => ({})),
    createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
    createBindGroup: vi.fn(() => ({})),
    queue: { writeBuffer: vi.fn(), submit: vi.fn() },
    createCommandEncoder: vi.fn(() => ({
      beginRenderPass: vi.fn(() => ({ setPipeline: vi.fn(), setBindGroup: vi.fn(), draw: vi.fn(), end: vi.fn() })),
      finish: vi.fn(() => ({}))
    }))
  }
  const adapter = options.adapter === 'null' ? null : { requestDevice: vi.fn(async () => device) }
  const gpu = {
    requestAdapter: vi.fn(async () => adapter),
    getPreferredCanvasFormat: vi.fn(() => 'bgra8unorm')
  }
  const webgpuCtx = {
    configure: vi.fn(),
    unconfigure,
    getCurrentTexture: vi.fn(() => ({ createView: vi.fn(() => ({})) }))
  }
  return { gpu, adapter, device, webgpuCtx, unconfigure, destroy }
}

describe('rev 55: ThinkingOrbsPill WebGPU recovery & Canvas 2D fallback', () => {
  const origGpu = (navigator as any).gpu
  const origGetContext = HTMLCanvasElement.prototype.getContext
  const origRaf = window.requestAnimationFrame
  const origCancelRaf = window.cancelAnimationFrame
  const origMatchMedia = window.matchMedia
  const origShaderStage = (globalThis as any).GPUShaderStage
  const origBufferUsage = (globalThis as any).GPUBufferUsage

  beforeEach(() => {
    document.documentElement.style.setProperty('--tx2', '#c8c4bc')
    document.documentElement.style.setProperty('--ac', '#d48b3b')
    document.documentElement.style.setProperty('--rk', '#d85b5b')
    ;(globalThis as any).GPUShaderStage = { VERTEX: 1, FRAGMENT: 2 }
    ;(globalThis as any).GPUBufferUsage = { UNIFORM: 64, STORAGE: 128, COPY_DST: 8 }
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as any
    window.requestAnimationFrame = vi.fn(() => 1)
    window.cancelAnimationFrame = vi.fn()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    Object.defineProperty(navigator, 'gpu', { value: origGpu, configurable: true, writable: true })
    HTMLCanvasElement.prototype.getContext = origGetContext
    window.requestAnimationFrame = origRaf
    window.cancelAnimationFrame = origCancelRaf
    window.matchMedia = origMatchMedia
    ;(globalThis as any).GPUShaderStage = origShaderStage
    ;(globalThis as any).GPUBufferUsage = origBufferUsage
  })

  it('draws animated dots via Canvas 2D when navigator.gpu is absent or requestAdapter() returns null', async () => {
    const ctx2d = make2DContext()
    HTMLCanvasElement.prototype.getContext = vi.fn((type: string) => (type === '2d' ? ctx2d : null)) as any

    // Case 1: no navigator.gpu at all
    Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true, writable: true })
    const r1 = render(<ThinkingOrbsPill style="noise" showsPill={false} showsLabel={false} />)
    expect(r1.container.querySelector('canvas')).not.toBeNull()
    expect(r1.container.textContent).not.toContain('No WebGPU')
    expect(ctx2d.arc).toHaveBeenCalled()
    r1.unmount()

    // Case 2: navigator.gpu exists, requestAdapter() resolves to null (e.g. after GPU driver restarts)
    ctx2d.arc.mockClear()
    const { gpu } = makeFakeWebGPU({ adapter: 'null' })
    Object.defineProperty(navigator, 'gpu', { value: gpu, configurable: true, writable: true })
    const r2 = render(<ThinkingOrbsPill style="vortex" showsPill={false} showsLabel={false} />)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(gpu.requestAdapter).toHaveBeenCalledTimes(1)
    expect(r2.container.querySelector('canvas')).not.toBeNull()
    expect(r2.container.textContent).not.toContain('No WebGPU')
    expect(ctx2d.arc).toHaveBeenCalled()
  })

  it('recovers onto a fresh canvas with Canvas 2D when a running WebGPU device is lost and no adapter remains', async () => {
    vi.useFakeTimers()
    let loseDevice!: (info: { reason: string }) => void
    const lostPromise = new Promise<{ reason: string }>(resolve => { loseDevice = resolve })
    const fake = makeFakeWebGPU({ adapter: 'ok', lostPromise })
    const ctx2d = make2DContext()
    // Simulate real HTMLCanvasElement rule: a canvas bound to webgpu cannot later provide a 2d context.
    const bound = new WeakMap<HTMLCanvasElement, string>()
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string) {
      const prev = bound.get(this)
      if (prev && prev !== type) return null
      bound.set(this, type)
      if (type === 'webgpu') return fake.webgpuCtx as any
      if (type === '2d') return ctx2d as any
      return null
    } as any

    Object.defineProperty(navigator, 'gpu', { value: fake.gpu, configurable: true, writable: true })
    const { container } = render(<ThinkingOrbsPill style="noise" showsPill={false} showsLabel={false} />)
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    const firstCanvas = container.querySelector('canvas')
    expect(firstCanvas).not.toBeNull()
    expect(fake.webgpuCtx.configure).toHaveBeenCalledTimes(1)

    // Mid-session GPU driver restart: Chromium disables WebGPU and fires device.lost.
    fake.gpu.requestAdapter.mockResolvedValueOnce(null as any)
    await act(async () => {
      loseDevice({ reason: 'unknown' })
      await Promise.resolve()
    })
    expect(fake.unconfigure).toHaveBeenCalledTimes(1)

    await act(async () => {
      vi.advanceTimersByTime(300)
      await Promise.resolve()
      await Promise.resolve()
    })
    const secondCanvas = container.querySelector('canvas')
    expect(secondCanvas).not.toBeNull()
    expect(secondCanvas).not.toBe(firstCanvas) // fresh canvas so 2D context succeeds
    expect(ctx2d.arc).toHaveBeenCalled()
    expect(container.textContent).not.toContain('No WebGPU')
  })

  it('caps repeated WebGPU device loss at two attempts and switches to Canvas 2D without re-requesting an adapter', async () => {
    vi.useFakeTimers()
    let lose1!: (info: { reason: string }) => void
    let lose2!: (info: { reason: string }) => void
    const d1 = makeFakeWebGPU({ adapter: 'ok', lostPromise: new Promise(r => { lose1 = r }) })
    const d2 = makeFakeWebGPU({ adapter: 'ok', lostPromise: new Promise(r => { lose2 = r }) })
    const gpu = {
      requestAdapter: vi.fn().mockResolvedValueOnce(d1.adapter).mockResolvedValueOnce(d2.adapter),
      getPreferredCanvasFormat: vi.fn(() => 'bgra8unorm')
    }
    const ctx2d = make2DContext()
    const bound = new WeakMap<HTMLCanvasElement, string>()
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string) {
      const prev = bound.get(this)
      if (prev && prev !== type) return null
      bound.set(this, type)
      if (type === 'webgpu') return d1.webgpuCtx as any
      if (type === '2d') return ctx2d as any
      return null
    } as any
    Object.defineProperty(navigator, 'gpu', { value: gpu, configurable: true, writable: true })

    render(<ThinkingOrbsPill style="vortex" showsPill={false} showsLabel={false} />)
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    expect(gpu.requestAdapter).toHaveBeenCalledTimes(1)

    // First device loss retries WebGPU after 250 ms.
    await act(async () => { lose1({ reason: 'unknown' }); await Promise.resolve() })
    await act(async () => { vi.advanceTimersByTime(300); await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    expect(gpu.requestAdapter).toHaveBeenCalledTimes(2)

    // Second device loss sets prefer2D = true and moves straight to Canvas 2D without another requestAdapter().
    await act(async () => { lose2({ reason: 'unknown' }); await Promise.resolve() })
    await act(async () => { vi.advanceTimersByTime(300); await Promise.resolve() })
    expect(gpu.requestAdapter).toHaveBeenCalledTimes(2)
    expect(ctx2d.arc).toHaveBeenCalled()
  })

  it('aborts cleanly if unmounted while requestAdapter() is still pending', async () => {
    let resolveAdapter!: (a: any) => void
    const requestDevice = vi.fn()
    const gpu = {
      requestAdapter: vi.fn(() => new Promise(r => { resolveAdapter = r })),
      getPreferredCanvasFormat: vi.fn(() => 'bgra8unorm')
    }
    const onError = vi.fn()
    Object.defineProperty(navigator, 'gpu', { value: gpu, configurable: true, writable: true })

    const { unmount } = render(<ThinkingOrbsPill style="noise" showsPill={false} showsLabel={false} onError={onError} />)
    unmount()
    await act(async () => { resolveAdapter({ requestDevice }); await Promise.resolve(); await Promise.resolve() })
    expect(requestDevice).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  })

  it('Orb falls back to the still disc (never printing error text) if both WebGPU and Canvas 2D fail', async () => {
    HTMLCanvasElement.prototype.getContext = vi.fn((_type: string, opts?: { willReadFrequently?: boolean }) => {
      // Allow appearance.ts tokenHex's 1x1 color probe while failing the orb's own canvas contexts.
      if (opts?.willReadFrequently) return { fillStyle: '', fillRect: vi.fn(), getImageData: () => ({ data: [200, 196, 188, 255] }) }
      return null
    }) as any
    Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true, writable: true })
    const spyFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    try {
      const { container } = render(<Orb loop="noise" size={136} />)
      await act(async () => { await Promise.resolve() })
      expect(container.querySelector('.orb-still')).not.toBeNull()
      expect(container.textContent).toBe('')
    } finally {
      spyFocus.mockRestore()
    }
  })
})

describe('rev 55: restoring <webview> focus before guest PageMenu and SpellMenu actions', () => {
  const origRaf = window.requestAnimationFrame
  const origPageMenu = (window as any).pageMenu
  const origShell = (window as any).shell

  beforeEach(() => {
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => { cb(0); return 1 }) as any
  })

  afterEach(() => {
    cleanup()
    document.body.innerHTML = ''
    window.requestAnimationFrame = origRaf
    ;(window as any).pageMenu = origPageMenu
    ;(window as any).shell = origShell
  })

  function mountFakeWebview(contentsId: number, throws = false) {
    const wv = document.createElement('webview') as any
    wv.getWebContentsId = throws ? () => { throw new Error('not attached') } : () => contentsId
    wv.focus = vi.fn()
    document.body.appendChild(wv)
    return wv
  }

  it('focusWebviewByContentsId focuses the matching webview and ignores unattached or non-matching ones', () => {
    const bad = mountFakeWebview(1, true)
    const wvA = mountFakeWebview(41)
    const wvB = mountFakeWebview(42)
    expect(focusWebviewByContentsId(undefined)).toBe(false)
    expect(focusWebviewByContentsId(99)).toBe(false)
    expect(focusWebviewByContentsId(42)).toBe(true)
    expect(wvB.focus).toHaveBeenCalledTimes(1)
    expect(wvA.focus).not.toHaveBeenCalled()
    expect(bad.focus).not.toHaveBeenCalled()
  })

  it('PageMenu restores webview focus before spell-replace, edit verbs and selection-copy, but not link-copy', async () => {
    let emitMenu!: (p: PageMenuPayload) => void
    const order: string[] = []
    const wv = mountFakeWebview(7)
    wv.focus = vi.fn(() => order.push('focus'))
    const actFn = vi.fn(async (_cid: number, id: string) => { order.push(`act:${id}`); return true })
    ;(window as any).pageMenu = {
      onMenu: (fn: (p: PageMenuPayload) => void) => { emitMenu = fn; return () => {} },
      act: actFn
    }

    const { getByText } = render(<PageMenu />)
    const base: PageMenuPayload = {
      x: 40, y: 40, contentsId: 7, linkURL: 'https://example.com', linkText: 'Example', srcURL: '', mediaType: 'none',
      selectionText: '', isEditable: true, misspelledWord: 'proffessional', suggestions: ['professional'],
      editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true }, canGoBack: false, canGoForward: false
    }

    // Spelling replacement must focus the guest <webview> before invoking main.
    act(() => emitMenu(base))
    fireEvent.click(getByText('professional'))
    expect(order).toEqual(['focus', 'focus', 'act:spell-replace:0'])

    // Edit verb (Cut) must focus the guest <webview> before invoking main.
    order.length = 0
    act(() => emitMenu(base))
    fireEvent.click(getByText('Cut'))
    expect(order).toEqual(['focus', 'focus', 'act:edit-cut'])

    // Selection copy on non-editable text must also restore guest focus.
    order.length = 0
    act(() => emitMenu({ ...base, isEditable: false, misspelledWord: '', suggestions: [], linkURL: '', selectionText: 'hello world' }))
    fireEvent.click(getByText('Copy'))
    expect(order).toEqual(['focus', 'focus', 'act:selection-copy'])

    // Link copy does not need guest focus.
    order.length = 0
    act(() => emitMenu(base))
    fireEvent.click(getByText('Copy link address'))
    expect(order).toEqual(['act:link-copy'])
  })

  it('SpellMenu restores webview focus for guest file pages (contentsId set) and leaves host inputs alone', () => {
    let emitSpell!: (p: { x: number; y: number; word: string; suggestions: string[]; contentsId?: number }) => void
    const order: string[] = []
    const wv = mountFakeWebview(12)
    wv.focus = vi.fn(() => order.push('focus'))
    const spellReplace = vi.fn(async (word: string, cid?: number) => { order.push(`replace:${word}:${cid}`) })
    const spellLearn = vi.fn(async (word: string, cid?: number) => { order.push(`learn:${word}:${cid}`); return true })
    ;(window as any).shell = {
      onSpellMenu: (fn: typeof emitSpell) => { emitSpell = fn; return () => {} },
      spellReplace,
      spellLearn
    }

    const { getByText } = render(<SpellMenu />)

    // Guest <webview> file page: focus restored first for pick and learn.
    act(() => emitSpell({ x: 30, y: 30, word: 'teh', suggestions: ['the'], contentsId: 12 }))
    fireEvent.click(getByText('the'))
    expect(order).toEqual(['focus', 'focus', 'replace:the:12'])

    order.length = 0
    act(() => emitSpell({ x: 30, y: 30, word: 'teh', suggestions: ['the'], contentsId: 12 }))
    fireEvent.click(getByText(/Add .*teh.* to the dictionary/))
    expect(order).toEqual(['focus', 'learn:teh:12'])

    // Host window input (no contentsId): no webview focus call.
    order.length = 0
    act(() => emitSpell({ x: 30, y: 30, word: 'teh', suggestions: ['the'] }))
    fireEvent.click(getByText('the'))
    expect(order).toEqual(['replace:the:undefined'])
  })
})
