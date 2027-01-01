// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatElapsed, planBatchUpdate } from '../src/shared/pluginOutcome'
import { CapabilitiesTab } from '../src/renderer/plugins/CapabilitiesTab'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('planBatchUpdate and formatElapsed', () => {
  it('separates movable catalog/git updates, quiet local/manual plugins, and real issues', () => {
    const plan = planBatchUpdate({
      check_results: [
        { name: 'rea', class: 'catalog', update_available: true },
        { name: 'ponytail', class: 'git', update_available: true },
        { name: 'google', class: 'catalog', update_available: false },
        { name: 'local-plugin', class: 'manual', update_available: null, reason: 'no provenance; not auto-updatable' },
        { name: 'tampered', class: 'git', update_available: null, needs_fixing: 'update_url mismatch' },
        { name: 'pip-only', class: 'pip', update_available: true },
        { name: 'offline', class: 'git', update_available: null, reason: 'ls-remote timed out' },
        { name: 'rea', class: 'catalog', update_available: true }
      ]
    })
    expect(plan).toEqual({
      movable: ['rea', 'ponytail'],
      manualSkipped: ['local-plugin'],
      otherSkipped: [
        { name: 'tampered', reason: 'update_url mismatch' },
        { name: 'pip-only', reason: 'pip distribution; Hermes does not upgrade it' },
        { name: 'offline', reason: 'ls-remote timed out' }
      ]
    })
    expect(planBatchUpdate(null)).toEqual({ movable: [], manualSkipped: [], otherSkipped: [] })
  })

  it('formats elapsed durations concisely', () => {
    expect(formatElapsed(-500)).toBe('0s')
    expect(formatElapsed(4200)).toBe('4s')
    expect(formatElapsed(60_000)).toBe('1m 0s')
    expect(formatElapsed(72_900)).toBe('1m 12s')
  })
})

describe('CapabilitiesTab live plugin update progress and inline review', () => {
  const setupWindow = (gwRequest: any, capOverrides: Record<string, any> = {}) => {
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
      pluginsHub: async () => ({ plugins: [{ name: 'rea', can_remove: true }, { name: 'honcho', can_remove: true }] }),
      pluginsAutoUpdateGet: async () => ({ auto_apply: false }),
      pluginsCatalog: async () => ({ entries: [] }),
      pluginsUpdate: vi.fn(async () => ({ ok: true, unchanged: true })),
      pluginsUpdateAll: vi.fn(async () => ({ results: [], skipped: [], current: 0 })),
      ...capOverrides
    }
    ;(window as any).plugins = { status: async () => ({}) }
  }

  it('shows live TerminalLoader + per-plugin status during Update all, separates local skipped plugins, and supports inline Review & update', async () => {
    let resolveRea!: (v: any) => void
    let resolveHoncho!: (v: any) => void
    const pluginsUpdate = vi.fn((name: string, opts?: any) => {
      if (name === 'rea') return new Promise(res => { resolveRea = res })
      if (name === 'honcho' && !opts?.accept_capabilities) return new Promise(res => { resolveHoncho = res })
      if (name === 'honcho' && opts?.accept_capabilities) {
        return Promise.resolve({ ok: true, name: 'honcho', sha: 'cf6dc97c1a58', unchanged: false, restart_required: true })
      }
      return Promise.resolve({ ok: true, unchanged: true })
    })
    const gwRequest = vi.fn(async (method: string, params: any) => {
      if (method === 'plugins.manage' && params.action === 'list') {
        return {
          plugins: [
            { name: 'rea', key: 'rea', status: 'enabled', update_available: true },
            { name: 'honcho', key: 'honcho', status: 'enabled', update_available: true }
          ]
        }
      }
      if (method === 'plugins.manage' && params.action === 'check') {
        return {
          check_results: [
            { name: 'rea', class: 'catalog', update_available: true },
            { name: 'honcho', class: 'catalog', update_available: true },
            { name: 'local-plugin', class: 'manual', update_available: null, reason: 'no provenance; not auto-updatable' }
          ],
          plugins: [
            { name: 'rea', key: 'rea', status: 'enabled', update_available: true },
            { name: 'honcho', key: 'honcho', status: 'enabled', update_available: true }
          ]
        }
      }
      return {}
    })
    setupWindow(gwRequest, { pluginsUpdate })

    render(<CapabilitiesTab initialTab="plugins" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Update all' })).toBeTruthy())
    // Direct 1-click Update button renders right on cards with update_available: true.
    expect(screen.getAllByRole('button', { name: 'Update' }).length).toBeGreaterThanOrEqual(2)

    fireEvent.click(screen.getByRole('button', { name: 'Update all' }))

    // Live progress shows TerminalLoader with "1 of 2 · rea" and marks rea running while honcho waits.
    await waitFor(() => expect(document.querySelector('[data-term-loader]')?.textContent).toContain('1 of 2 · rea'))
    expect(document.querySelector('[data-update-row="rea"]')?.getAttribute('data-update-status')).toBe('running')
    expect(document.querySelector('[data-update-row="honcho"]')?.getAttribute('data-update-status')).toBe('pending')

    await act(async () => { resolveRea({ ok: true, name: 'rea', sha: 'b1d6cd07a49f', unchanged: false }) })
    await waitFor(() => expect(document.querySelector('[data-term-loader]')?.textContent).toContain('2 of 2 · honcho'))
    expect(document.querySelector('[data-update-row="rea"]')?.getAttribute('data-update-status')).toBe('updated')
    expect(document.querySelector('[data-update-row="honcho"]')?.getAttribute('data-update-status')).toBe('running')

    await act(async () => {
      resolveHoncho({
        ok: false,
        consent_required: true,
        error: "Updating 'honcho' adds Python dependencies: honcho-ai>=2.5.0,<3.",
        delta_lines: ['Python dependencies: honcho-ai>=2.5.0,<3']
      })
    })
    await waitFor(() => expect(document.querySelector('[data-update-row="honcho"]')?.getAttribute('data-update-status')).toBe('needs_review'))
    // Local skipped plugin sits in quiet muted text, not as a failure.
    expect(document.querySelector('[data-manual-skipped]')?.textContent).toContain('Skipped 1 local plugin')
    expect(document.querySelector('[data-manual-skipped]')?.textContent).toContain('local-plugin')

    // Inline Review & update opens the delta and accepts cleanly with accept_capabilities: true.
    fireEvent.click(screen.getByRole('button', { name: /Review & update/i }))
    await waitFor(() => expect(screen.getByText('Python dependencies: honcho-ai>=2.5.0,<3')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /Accept these and update honcho/i }))

    await waitFor(() => expect(pluginsUpdate).toHaveBeenCalledWith('honcho', { accept_capabilities: true }))
    await waitFor(() => expect(document.querySelector('[data-update-row="honcho"]')?.getAttribute('data-update-status')).toBe('updated'))
  })

  it('falls back to monolithic pluginsUpdateAll when gateway returns 4017 for plugins.manage check', async () => {
    const pluginsUpdateAll = vi.fn(async () => ({
      results: [{ name: 'rea', status: 'updated', detail: '' }],
      skipped: [],
      current: 0
    }))
    const gwRequest = vi.fn(async (method: string, params: any) => {
      if (method === 'plugins.manage' && params.action === 'list') return { plugins: [] }
      if (method === 'plugins.manage' && params.action === 'check') {
        throw new Error(JSON.stringify({ gw: { message: 'unknown action: check', code: 4017 } }))
      }
      return {}
    })
    setupWindow(gwRequest, { pluginsUpdateAll })

    render(<CapabilitiesTab initialTab="plugins" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Update all' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Update all' }))

    await waitFor(() => expect(pluginsUpdateAll).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByText(/Updated rea\./)).toBeTruthy())
  })
})
