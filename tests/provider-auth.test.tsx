// @vitest-environment jsdom
// A Nous, Codex or Anthropic sign-in that went stale is said in the connection banner (Desktop 7c55a190cd).
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConnectionBanner } from '../src/renderer/shell/ConnectionBanner'
import { isAllowedMethod, MAIN_METHODS, USED_EVENTS, USED_METHODS } from '../src/shared/used-contract'

const handlers = new Map<string, (...args: any[]) => any>()
const requests: Array<[string, unknown]> = []
vi.mock('electron', () => ({ ipcMain: { handle: (ch: string, fn: (...args: any[]) => any) => { handlers.set(ch, fn) } } }))
vi.mock('@hermes/shared/node/gateway-client', () => ({
  GatewayClient: class extends EventEmitter {
    request = async (method: string, params: unknown) => { requests.push([method, params]); return { health: { status: 'healthy' } } }
    start() {}
    drain() {}
  }
}))
vi.mock('../src/main/attach', () => ({ attach: vi.fn(), missingCapabilities: () => [] }))
vi.mock('../src/main/hermesHttp', () => ({ warmTickets: vi.fn() }))

const health = (status: 'stale' | 'healthy', checked_at: number) => ({ provider: 'nous', provider_label: 'Nous Portal', status, checked_at, cli_command: 'hermes auth add nous', detail: status === 'stale' ? 'Your Nous Portal session ended.' : '' })

let emit: (event: unknown) => void = () => {}
const request = vi.fn(async (_method: string, _params?: unknown) => ({ providers: [health('stale', 1)] }))
const refreshProviderAuth = vi.fn(async () => ({ health: health('healthy', 10) }))
const copy = vi.fn(async () => true)
;(window as any).shell = { copy }
;(window as any).gw = { request, refreshProviderAuth, status: async () => ({ state: 'ready' }), onStatus: () => () => {}, onEvent: (l: (event: unknown) => void) => { emit = l; return () => {} } }
const changed = (status: 'stale' | 'healthy', at: number) => act(() => emit({ type: 'provider.auth.changed', session_id: '', payload: health(status, at) }))

afterEach(() => cleanup())

describe('stale sign-in notice', () => {
  it('asks once when ready, shows the command as text to copy, and a healthy event clears it', async () => {
    render(<ConnectionBanner />)
    await waitFor(() => expect(screen.getByText('Nous Portal sign-in expired')).toBeTruthy())
    expect(request.mock.calls).toEqual([['provider.auth.status', {}]])
    expect(screen.getByText('hermes auth add nous').tagName).toBe('CODE')
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    expect(copy).toHaveBeenCalledWith('hermes auth add nous')

    changed('healthy', 2)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('Refresh goes to main, and a healthy answer clears the notice', async () => {
    render(<ConnectionBanner />)
    changed('stale', 3)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })) })
    expect(refreshProviderAuth).toHaveBeenCalledWith('nous', null)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a dismissed notice stays away until the sign-in recovers', async () => {
    render(<ConnectionBanner />)
    changed('stale', 11)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss this notice' }))
    changed('stale', 12)
    expect(screen.queryByRole('alert')).toBeNull()
    changed('healthy', 13)
    changed('stale', 14)
    expect(screen.getByRole('alert')).toBeTruthy()
  })
})

describe('provider.auth on the trust boundary', () => {
  it('lists the read for the window and the refresh for main alone', () => {
    expect(USED_METHODS).toContain('provider.auth.status')
    expect(USED_EVENTS).toContain('provider.auth.changed')
    expect(MAIN_METHODS).toContain('provider.auth.refresh')
    expect(isAllowedMethod('provider.auth.refresh')).toBe(false)
  })

  it('main refreshes only for the app window, and takes only a provider and profile name', async () => {
    const win = { isDestroyed: () => false, webContents: { send: vi.fn() } }
    const { startGateway } = await import('../src/main/gateway')
    startGateway(() => win as never, '0', async () => false)
    const refresh = handlers.get('gw:auth-refresh')!
    await expect(refresh({ sender: {} }, 'nous', null)).rejects.toThrow(/workstation window/)
    await expect(refresh({ sender: win.webContents }, 'nous; rm -rf', null)).rejects.toThrow(/unknown/)
    await expect(refresh({ sender: win.webContents }, 'nous', { a: 1 })).rejects.toThrow(/unknown/)
    expect(requests).toEqual([])
    await refresh({ sender: win.webContents }, 'openai-codex', 'work')
    expect(requests).toEqual([['provider.auth.refresh', { provider: 'openai-codex', profile: 'work' }]])
  })
})
