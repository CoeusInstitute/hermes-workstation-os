// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { describeCheckUpdates } from '../src/shared/pluginOutcome'
import { CapabilitiesTab } from '../src/renderer/plugins/CapabilitiesTab'
import { ProvidersSubpage } from '../src/renderer/settings/DesktopExtraPages'

afterEach(cleanup)

describe('rev 58 batch 3: describeCheckUpdates', () => {
  it('summarizes available updates, ignores manual plugins when all are current, and flags real check errors', () => {
    expect(describeCheckUpdates({
      check_results: [
        { name: 'honcho', class: 'catalog', update_available: false },
        { name: 'local-notes', class: 'manual', update_available: null, reason: 'no provenance; not auto-updatable' }
      ]
    })).toEqual({ text: 'All checked plugins are up to date.' })

    expect(describeCheckUpdates({
      check_results: [
        { name: 'agentchat', class: 'catalog', update_available: true },
        { name: 'ponytail', class: 'git', update_available: false }
      ]
    })).toEqual({ text: '1 plugin update available: agentchat.' })

    expect(describeCheckUpdates({
      check_results: [
        { name: 'ponytail', class: 'git', update_available: null, reason: 'network timeout' }
      ]
    })).toEqual({ text: 'All checked plugins are up to date. Could not check: ponytail (network timeout).', bad: true })

    // Security signal: `needs_fixing` (swapped/tampered update URL) must never read as "up to date".
    expect(describeCheckUpdates({
      check_results: [
        { name: 'tampered-plugin', class: 'git', update_available: null, needs_fixing: 'remote URL changed' }
      ]
    })).toEqual({ text: 'Needs attention: tampered-plugin (remote URL changed).', bad: true })

    // Plural, null payload safety, and fallback to plugins rows.
    expect(describeCheckUpdates(null)).toEqual({ text: 'All checked plugins are up to date.' })
    expect(describeCheckUpdates({
      plugins: [{ name: 'a', update_available: true }, { name: 'b', update_available: true }]
    })).toEqual({ text: '2 plugin updates available: a, b.' })
  })
})

describe('rev 58 batch 3: CapabilitiesTab Check updates button', () => {
  const setupWindow = (gwRequest: any) => {
    ;(window as any).gw = {
      request: gwRequest,
      onEvent: () => () => {},
      onStatus: () => () => {},
      status: async () => ({ state: 'ready' })
    }
    ;(window as any).capabilities = {
      skills: async () => [],
      toolsets: async () => [],
      mcpList: async () => ({ servers: [] }),
      pluginsHub: async () => ({ plugins: [] }),
      pluginsAutoUpdateGet: async () => ({ auto_apply: false }),
      pluginsCatalog: async () => ({ entries: [] })
    }
    ;(window as any).plugins = { status: async () => ({}) }
  }

  it('runs read-only plugins.manage check, refreshes plugin list, and displays available updates', async () => {
    const gwRequest = vi.fn(async (method: string, params: any) => {
      if (method === 'plugins.manage' && params.action === 'list') {
        return { plugins: [{ name: 'agentchat', key: 'agentchat', status: 'enabled', version: '1.0', update_available: false }] }
      }
      if (method === 'plugins.manage' && params.action === 'check') {
        return {
          check_results: [{ name: 'agentchat', class: 'catalog', update_available: true }],
          plugins: [{ name: 'agentchat', key: 'agentchat', status: 'enabled', version: '1.0', update_available: true }]
        }
      }
      return {}
    })
    setupWindow(gwRequest)

    render(<CapabilitiesTab initialTab="plugins" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check updates' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Check updates' }))

    await waitFor(() => expect(screen.getByText(/1 plugin update available: agentchat/i)).toBeTruthy())
    expect(gwRequest).toHaveBeenCalledWith('plugins.manage', { action: 'check' })
    // Existing Updates tier chip lights up once plugins list updates.
    expect(screen.getByRole('button', { name: /^Updates\s*1$/i })).toBeTruthy()
  })

  it('handles older gateway 4017 error gracefully without crashing', async () => {
    const gwRequest = vi.fn(async (method: string, params: any) => {
      if (method === 'plugins.manage' && params.action === 'list') return { plugins: [] }
      if (method === 'plugins.manage' && params.action === 'check') {
        throw new Error(JSON.stringify({ gw: { message: 'unknown action: check', code: 4017 } }))
      }
      return {}
    })
    setupWindow(gwRequest)

    render(<CapabilitiesTab initialTab="plugins" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check updates' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Check updates' }))

    await waitFor(() => expect(screen.getByText(/does not support read-only plugin update checks/i)).toBeTruthy())
  })
})

describe('rev 58 batch 3: Settings Providers PKCE OAuth and disconnect revoke_error', () => {
  it('enables Connect for flow=pkce, submits callback code, and surfaces revoke_error on disconnect', async () => {
    const oauthSubmit = vi.fn(async (): Promise<any> => ({ ok: true, status: 'approved' }))
    const oauthDisconnect = vi.fn(async () => ({ ok: true, revoke_error: 'upstream 503' }))
    let connected = false
    ;(window as any).settings = {
      oauthList: vi.fn(async () => ({
        providers: [
          { id: 'demo-pkce', name: 'Demo PKCE', flow: 'pkce', status: { logged_in: connected } },
          { id: 'already-in', name: 'Already Connected', flow: 'device_code', status: { logged_in: true } }
        ]
      })),
      oauthStart: vi.fn(async () => ({ session_id: 'sid-1', flow: 'pkce', auth_url: 'https://example.com/auth' })),
      oauthPoll: vi.fn(async () => ({ status: 'pending' })),
      oauthSubmit,
      oauthCancel: vi.fn(async () => ({ ok: true })),
      oauthDisconnect,
      envList: vi.fn(async () => ({})),
      customEndpointsList: vi.fn(async () => ({ endpoints: [] }))
    }
    ;(window as any).shell = { copy: vi.fn(async () => true) }

    render(<ProvidersSubpage subpage="accounts" />)
    await waitFor(() => expect(screen.getByText('Demo PKCE')).toBeTruthy())

    // Connect button appears for flow='pkce' and starts the PKCE submit input.
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(screen.getByLabelText('Callback URL or authorization code')).toBeTruthy())

    // Rejected submit keeps the PKCE form open and surfaces the server message.
    oauthSubmit.mockResolvedValueOnce({ ok: false, status: 'rejected', message: 'Invalid authorization code' })
    fireEvent.change(screen.getByLabelText('Callback URL or authorization code'), { target: { value: 'bad-code' } })
    fireEvent.click(screen.getByRole('button', { name: 'Submit code' }))
    await waitFor(() => expect(screen.getByText('Invalid authorization code')).toBeTruthy())
    expect(screen.getByLabelText('Callback URL or authorization code')).toBeTruthy()

    // While submit is in flight, Cancel is disabled so a race cannot clear a replacement sign-in.
    let finishSubmit!: (v: any) => void
    oauthSubmit.mockImplementationOnce(() => new Promise(res => { finishSubmit = res }))
    connected = true
    fireEvent.change(screen.getByLabelText('Callback URL or authorization code'), { target: { value: 'http://127.0.0.1:9999/cb?code=xyz' } })
    fireEvent.click(screen.getByRole('button', { name: 'Submit code' }))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true))
    finishSubmit({ ok: true, status: 'approved' })

    await waitFor(() => expect(oauthSubmit).toHaveBeenCalledWith('demo-pkce', 'sid-1', 'http://127.0.0.1:9999/cb?code=xyz'))
    await waitFor(() => expect(screen.queryByLabelText('Callback URL or authorization code')).toBeNull())

    // Two-click disconnect surfaces revoke_error warning instead of swallowing it.
    vi.useFakeTimers()
    const disconnectBtns = screen.getAllByRole('button', { name: 'Disconnect' })
    fireEvent.click(disconnectBtns[0])
    vi.advanceTimersByTime(700)
    fireEvent.click(screen.getByRole('button', { name: 'Confirm sign-out' }))
    vi.useRealTimers()

    await waitFor(() => expect(screen.getByText(/remote revocation failed: upstream 503/i)).toBeTruthy())
  })
})
