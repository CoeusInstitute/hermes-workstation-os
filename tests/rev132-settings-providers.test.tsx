// @vitest-environment jsdom
// A sign-in Hermes could not check, Test on a saved endpoint, and a fallback route that changes platform.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useModelCatalog } from '../src/renderer/chat/ModelMenus'
import { ProvidersSubpage } from '../src/renderer/settings/DesktopExtraPages'
import { SettingRow } from '../src/renderer/settings/SettingRow'
import { useSettings } from '../src/renderer/settings/useSettings'
import type { SettingField } from '../src/shared/settings'

const port = (over: Record<string, unknown>) => {
  ;(window as any).settings = {
    oauthList: vi.fn(async () => ({ providers: [] })), envList: vi.fn(async () => ({})), customEndpointsList: vi.fn(async () => ({ endpoints: [] })), ...over
  }
}
afterEach(cleanup)

describe('rev 132: a sign-in Hermes could not check', () => {
  it('says so, offers no Connect over it, and Retry asks again', async () => {
    let failed = true
    const oauthList = vi.fn(async () => ({
      providers: [{ id: 'demo', name: 'Demo', flow: 'device_code', cli_command: 'hermes auth add demo',
        status: failed ? { logged_in: false, check_failed: true, error: 'auth.json is locked' } : { logged_in: true } }]
    }))
    port({ oauthList })
    render(<ProvidersSubpage subpage="accounts" />)
    await waitFor(() => expect(screen.getByText(/Hermes could not check this sign-in: auth\.json is locked/)).toBeTruthy())
    expect(screen.getByText('Not checked')).toBeTruthy()
    expect(screen.queryByText('Not connected')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull()
    expect(screen.queryByText(/External CLI/)).toBeNull()

    failed = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy())
    expect(oauthList).toHaveBeenCalledTimes(2)
  })
})

describe('rev 132: Validate on a custom endpoint', () => {
  it('sends the id of a saved endpoint, so Hermes can use its stored key, and none for a new one', async () => {
    const customEndpointsValidate = vi.fn(async (_body: Record<string, unknown>) => ({ ok: true, message: 'fine' }))
    port({ customEndpointsValidate, customEndpointsList: vi.fn(async () => ({ endpoints: [{ id: 'vllm', name: 'vLLM', base_url: 'http://box:8000/v1' }] })) })
    render(<ProvidersSubpage subpage="custom-endpoints" />)
    fireEvent.change(screen.getByLabelText('Endpoint base URL'), { target: { value: 'http://new/v1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Validate' }))
    await waitFor(() => expect(customEndpointsValidate).toHaveBeenCalledTimes(1))
    expect(customEndpointsValidate.mock.calls[0][0]).not.toHaveProperty('id')

    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Validate' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Validate' }))
    await waitFor(() => expect(customEndpointsValidate).toHaveBeenCalledTimes(2))
    expect(customEndpointsValidate.mock.calls[1][0]).toMatchObject({ id: 'vllm', base_url: 'http://box:8000/v1' })
    expect(customEndpointsValidate.mock.calls[1][0]).not.toHaveProperty('api_key')
  })
})

describe('rev 132: a fallback route that changes platform', () => {
  const own = { base_url: 'http://box/v1', api_key: 'k', api: 'x', key_env: 'A', api_key_env: 'B', api_mode: 'chat_completions', transport: 't', reasoning_echo: true }
  const set = vi.fn().mockResolvedValue(undefined)
  const provider = (slug: string) => ({ slug, name: slug, models: ['m/one'], authenticated: true })

  beforeEach(() => {
    set.mockClear()
    useSettings.setState({ fields: [], writes: {}, set: set as never })
    useModelCatalog.setState({ options: { model: 'm/one', provider: 'openrouter', providers: [provider('openrouter'), provider('nous')] }, catalog: { models: [], policy: [] } as never })
  })

  const change = (entry: Record<string, unknown>) => {
    const value = [entry]
    render(<SettingRow field={{ key: 'fallback_providers', value, fallback: [], type: 'list', category: 'general', description: '', known: true, changed: true, secret: false, hasValue: true } as SettingField} />)
    fireEvent.change(screen.getByLabelText('Fallback 1 provider'), { target: { value: 'nous' } })
    fireEvent.click(screen.getByRole('button', { name: /^Save$/ }))
    return set.mock.calls[0][1] as unknown
  }

  it('drops the old endpoint and key fields and keeps the rest', () => {
    const saved = change({ provider: 'openrouter', model: 'm/one', ...own, request_timeout: 30 })
    expect(typeof saved === 'string' ? JSON.parse(saved) : saved).toEqual([{ provider: 'nous', model: expect.any(String), request_timeout: 30 }])
  })

  it('keeps what was written on a row that had no platform yet', () => {
    const saved = change({ provider: '', model: 'm/one', base_url: 'http://box/v1' })
    expect(typeof saved === 'string' ? JSON.parse(saved) : saved).toMatchObject([{ provider: 'nous', base_url: 'http://box/v1' }])
  })
})
