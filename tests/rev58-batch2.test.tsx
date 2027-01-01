// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import { ChatProvider } from '../src/renderer/chat/ChatContext'
import { ModelControls, useModelCatalog } from '../src/renderer/chat/ModelMenus'
import { createChat, OWN_SLASH_NAMES } from '../src/renderer/chat/useChat'
import { filterRunnableCommands, isRunnableSlash } from '../src/renderer/palette/paletteLogic'
import { useSessions } from '../src/renderer/sessions/useSessions'

afterEach(cleanup)

describe('rev 58 batch 2: guarded model confirmation', () => {
  it('setModel keeps current model on confirmation_required, attaches confirmToken, and applies once confirmed', async () => {
    const requests: Array<{ method: string; params: any }> = []
    ;(window as any).gw = {
      request: vi.fn(async (method: string, params: any) => {
        requests.push({ method, params })
        if (method === 'session.mutate' && params.operation === 'model') {
          if (!params.payload.confirm) {
            return { status: 'confirmation_required', confirm: 'tok-99', confirm_message: 'This model costs 10x more.', revision: 3, execution_generation: 2 }
          }
          return { status: 'ok', revision: 4, execution_generation: 2 }
        }
        return {}
      })
    }
    ;(window as any).shell = { sessionCost: vi.fn(async () => null), sessionFigures: vi.fn(async () => ({})) }

    const store = createChat('main')
    store.setState({
      sessionId: 's1', subscriptionId: 'sub1', revision: 2, generation: 2,
      turn: { ...store.getState().turn, model: 'old/model', provider: 'openrouter' }
    })

    // First attempt returns confirmation_required: model must NOT change in store.
    let caught: any
    try { await store.getState().setModel('expensive/model', 'openrouter') } catch (e) { caught = e }
    expect(caught?.message).toBe('This model costs 10x more.')
    expect(caught?.confirmToken).toBe('tok-99')
    expect(store.getState().turn.model).toBe('old/model')

    // Confirmed attempt sends the token and updates turn.model.
    await store.getState().setModel('expensive/model', 'openrouter', 'tok-99')
    expect(store.getState().turn.model).toBe('expensive/model')
    expect(requests.at(-1)?.params?.payload).toEqual({ model: 'expensive/model', provider: 'openrouter', confirm: 'tok-99' })
  })

  it('setModel keeps current model when deferred mid-turn', async () => {
    ;(window as any).gw = { request: vi.fn(async () => ({ status: 'deferred', revision: 2, execution_generation: 1 })) }
    ;(window as any).shell = { sessionCost: vi.fn(async () => null), sessionFigures: vi.fn(async () => ({})) }
    const store = createChat('main')
    store.setState({
      sessionId: 's1', subscriptionId: 'sub1', revision: 1, generation: 1,
      turn: { ...store.getState().turn, model: 'keep/me', provider: 'openrouter' }
    })

    await store.getState().setModel('other/model', 'openrouter')
    expect(store.getState().turn.model).toBe('keep/me')
  })

  it('ModelControls handles chained confirmation tokens, clears on platform switch, and drops stale session rejections', async () => {
    const onError = vi.fn()
    let attempt = 0
    const setModel = vi.fn(async (_m: string, _p: string, confirm?: string) => {
      attempt += 1
      if (!confirm) throw Object.assign(new Error('High-cost model warning'), { confirmToken: 'tok-1' })
      if (confirm === 'tok-1') throw Object.assign(new Error('Session moved; confirm again'), { confirmToken: 'tok-2' })
    })
    const store = create(() => ({
      sessionId: 's1', rows: [{ role: 'user' }],
      turn: { model: 'x/old', provider: 'openrouter', effort: null },
      setModel, setEffort: vi.fn()
    })) as any
    useModelCatalog.setState({
      options: {
        providers: [
          { slug: 'openrouter', name: 'OpenRouter', models: ['x/old', 'x/pricey'], authenticated: true },
          { slug: 'nous', name: 'Nous', models: ['nous/model'], authenticated: true }
        ],
        model: 'x/old', provider: 'openrouter'
      },
      catalog: { models: [{ id: 'x/old' }, { id: 'x/pricey' }], policy: [] },
      priced: true
    })

    render(<ChatProvider value={store}><ModelControls onError={onError} /></ChatProvider>)
    fireEvent.click(screen.getByTitle('Change the model of this session'))
    fireEvent.click(screen.getByRole('menuitem', { name: /pricey/i }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirm switch' })).toBeTruthy())
    expect(onError).toHaveBeenCalledWith('High-cost model warning')

    // First confirm gets a fresh confirmation_required token: button stays up with tok-2.
    fireEvent.click(screen.getByRole('button', { name: 'Confirm switch' }))
    await waitFor(() => expect(onError).toHaveBeenCalledWith('Session moved; confirm again'))
    expect(screen.getByRole('button', { name: 'Confirm switch' })).toBeTruthy()

    // Second confirm sends tok-2 and clears error cleanly.
    fireEvent.click(screen.getByRole('button', { name: 'Confirm switch' }))
    await waitFor(() => expect(setModel).toHaveBeenCalledWith('x/pricey', 'openrouter', 'tok-2'))
    expect(screen.queryByRole('button', { name: 'Confirm switch' })).toBeNull()
    expect(onError).toHaveBeenLastCalledWith('')
    expect(attempt).toBe(3)

    // Switching platform cancels an active confirm prompt.
    fireEvent.click(screen.getByTitle('Change the model of this session'))
    fireEvent.click(screen.getByRole('menuitem', { name: /pricey/i }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirm switch' })).toBeTruthy())
    fireEvent.click(screen.getByTitle('Change the platform that serves and bills this session'))
    fireEvent.click(screen.getByRole('menuitem', { name: /Nous/i }))
    expect(screen.queryByRole('button', { name: 'Confirm switch' })).toBeNull()

    // Stale rejection from an old session does NOT show Confirm switch in the new session.
    let rejectStale!: (e: any) => void
    store.setState({
      sessionId: 's1',
      setModel: vi.fn(() => new Promise((_res, rej) => { rejectStale = rej }))
    })
    fireEvent.click(screen.getByTitle('Change the platform that serves and bills this session'))
    fireEvent.click(screen.getByRole('menuitem', { name: /OpenRouter/i }))
    fireEvent.click(screen.getByTitle('Change the model of this session'))
    fireEvent.click(screen.getByRole('menuitem', { name: /pricey/i }))
    store.setState({ sessionId: 's2' })
    rejectStale(Object.assign(new Error('Late warning'), { confirmToken: 'tok-stale' }))
    await new Promise(r => setTimeout(r, 10))
    expect(screen.queryByRole('button', { name: 'Confirm switch' })).toBeNull()
  })
})

describe('rev 58 batch 2: slash command filtering and native /compact, /compress, /new, /clear, /reset, /s', () => {
  it('filters slash_exec: false commands unless Workstation handles them natively, and handles _/-/case and legacy catalogs', () => {
    const commands = {
      '/status': { slash_exec: true },
      '/model': { slash_exec: false },
      '/exit': { slash_exec: false },
      '/compact': { slash_exec: false },
      '/new': { slash_exec: false },
      '/reset': { slash_exec: false },
      '/s': { slash_exec: false },
      '/memory-graph': { slash_exec: false }
    }
    expect(isRunnableSlash('/status', commands, OWN_SLASH_NAMES)).toBe(true)
    expect(isRunnableSlash('/model', commands, OWN_SLASH_NAMES)).toBe(true)
    expect(isRunnableSlash('exit', commands, OWN_SLASH_NAMES)).toBe(false)
    expect(isRunnableSlash('/MEMORY_GRAPH', commands, OWN_SLASH_NAMES)).toBe(false)
    // Locally handled commands stay runnable even though gateway marks slash_exec: false.
    expect(isRunnableSlash('/compact', commands, OWN_SLASH_NAMES)).toBe(true)
    expect(isRunnableSlash('/compress', commands, OWN_SLASH_NAMES)).toBe(true)
    expect(isRunnableSlash('/new', commands, OWN_SLASH_NAMES)).toBe(true)
    expect(isRunnableSlash('/clear', commands, OWN_SLASH_NAMES)).toBe(true)
    expect(isRunnableSlash('/reset', commands, OWN_SLASH_NAMES)).toBe(true)
    expect(isRunnableSlash('/s', commands, OWN_SLASH_NAMES)).toBe(true)
    expect(isRunnableSlash('/undo', commands, OWN_SLASH_NAMES)).toBe(true)
    // Unknown/plugin commands and older gateways omitting `commands` pass through.
    expect(isRunnableSlash('/custom-plugin', commands, OWN_SLASH_NAMES)).toBe(true)
    expect(isRunnableSlash('/exit', undefined, OWN_SLASH_NAMES)).toBe(true)

    const pairs: Array<[string, string]> = [
      ['/status', 'Show status'],
      ['/exit', 'Quit CLI'],
      ['/compact', 'Compact context'],
      ['/reset', 'Reset chat'],
      ['/model', 'Switch model']
    ]
    expect(filterRunnableCommands(pairs, commands, OWN_SLASH_NAMES).map(x => x.cmd)).toEqual(['/status', '/compact', '/reset', '/model'])
  })

  it('runs /compact, /reset, /s locally and guards /compact notice across session switch', async () => {
    const gwCalls: Array<{ method: string; params: any }> = []
    ;(window as any).gw = {
      request: vi.fn(async (method: string, params: any) => {
        gwCalls.push({ method, params })
        if (method === 'session.mutate' && params.operation === 'compress') {
          return { status: 'noop', summary: { headline: 'Nothing to compress', noop: true }, revision: 2, execution_generation: 1 }
        }
        if (method === 'session.steer') return { status: 'queued' }
        return {}
      })
    }
    ;(window as any).shell = { sessionCost: vi.fn(async () => null), sessionFigures: vi.fn(async () => ({})) }
    const store = createChat('main')
    store.setState({ sessionId: 's1', subscriptionId: 'sub1', revision: 1, generation: 1, rows: [] })

    await store.getState().send('/compact focus on auth')
    expect(gwCalls.some(c => c.method === 'session.mutate')).toBe(true)
    expect(gwCalls.some(c => c.method === 'slash.exec')).toBe(false)
    expect(store.getState().rows.at(-1)?.text).toContain('Nothing to compress')

    // /s steers a busy turn natively without hitting slash.exec.
    store.setState({ turn: { ...store.getState().turn, busy: true }, generation: 2 })
    await store.getState().send('/s check tests too')
    expect(gwCalls.some(c => c.method === 'session.steer' && c.params.text === 'check tests too')).toBe(true)
    expect(gwCalls.some(c => c.method === 'slash.exec')).toBe(false)

    // /compact drops its notice if the user switches away while compression runs.
    store.setState({ turn: { ...store.getState().turn, busy: false }, rows: [] })
    let finishCompress: ((v: any) => void) | undefined
    ;(window as any).gw.request = vi.fn(async (method: string) => {
      if (method === 'session.mutate') return new Promise(res => { finishCompress = res })
      return {}
    })
    const compacting = store.getState().send('/compact')
    await waitFor(() => expect(finishCompress).toBeDefined())
    store.setState({ sessionId: 's2', rows: [] })
    finishCompress!({ status: 'noop', summary: { headline: 'Late compress', noop: true }, revision: 3, execution_generation: 2 })
    await compacting
    expect(store.getState().rows).toEqual([])

    // /reset starts a fresh chat in main, while /new in a pane leaves a notice instead.
    useSessions.setState({ selected: 's2' })
    await store.getState().send('/reset')
    expect(useSessions.getState().selected).toBeNull()
    expect(store.getState().sessionId).toBeNull()

    const pane = createChat('pane')
    pane.setState({ sessionId: 'p1', rows: [] })
    await pane.getState().send('/new')
    expect(pane.getState().sessionId).toBe('p1')
    expect(pane.getState().rows.at(-1)?.text).toContain('right column')
  })
})
