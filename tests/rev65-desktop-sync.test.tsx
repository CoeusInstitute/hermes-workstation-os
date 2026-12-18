// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attachCommand } from '../src/main/attach'
import { safeMcpNamePath } from '../src/main/hermesApi'
import { updateTrackLabel } from '../src/renderer/backend/ops'
import { modelRows } from '../src/renderer/chat/models'
import { EMPTY_TURN, reduceTurn } from '../src/renderer/chat/reduceTurn'
import { useChat } from '../src/renderer/chat/useChat'
import { ContextBreakdown } from '../src/renderer/context/ContextBreakdown'
import { CapabilitiesTab, invalidatePluginCatalogCache } from '../src/renderer/plugins/CapabilitiesTab'
import { useSessions } from '../src/renderer/sessions/useSessions'
import { resetWatch } from '../src/renderer/sessions/watch'
import { useGatewayStatus } from '../src/renderer/shell/ConnectionBanner'
import { needsPluginRestart } from '../src/shared/pluginOutcome'
import slashVerdicts from '../vendor/hermes-shared/src/slash-exec-verdicts.json'

const w = window as unknown as Record<string, unknown>

beforeEach(() => {
  if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
  useGatewayStatus.setState({ status: { state: 'ready' }, epoch: 1 })
  invalidatePluginCatalogCache()
  resetWatch()
  useSessions.setState({ rows: [], selected: null })
  useChat.setState({ sessionId: null, subscriptionId: null, rows: [], turn: EMPTY_TURN, loading: false, error: null, queue: [] })
})

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('rev 65: protocol, usage compaction & mid-turn stability', () => {
  it('vendored slash-exec-verdicts marks /mcp as non-runnable in GUI', () => {
    expect((slashVerdicts as Record<string, boolean>)['/mcp']).toBe(false)
  })

  it('reduceTurn parses canonical top-level session.usage compaction frames and preserves prior counters', () => {
    const seeded = {
      ...EMPTY_TURN,
      usage: { context_used: 480_000, context_max: 1_048_576, context_percent: 46, calls: 12, cache_hit_pct: 88, cache_warm_until: 9_999_999 }
    }
    const next = reduceTurn(seeded, {
      type: 'session.usage',
      payload: {
        prompt_cache_warm_until: 0.0,
        compression_count: 2,
        last_prompt_tokens: 18_000,
        context_tokens: 18_000,
        context_length: 1_048_576,
        context_source: 'local_estimate'
      }
    })
    expect(next.usage?.context_used).toBe(18_000)
    expect(next.usage?.context_max).toBe(1_048_576)
    expect(next.usage?.context_percent).toBe(2)
    expect(next.usage?.compressions).toBe(2)
    expect(next.usage?.cache_warm_until).toBe(0)
    // Partial frame omits api_calls, so existing cumulative counters stay intact.
    expect(next.usage?.calls).toBe(12)
    expect(next.usage?.cache_hit_pct).toBe(88)
  })

  it('reduceTurn handles cold-cache-only usage ticks and settles stuck running tools on message.complete', () => {
    let state = reduceTurn(EMPTY_TURN, { type: 'message.start', payload: {} })
    state = reduceTurn(state, { type: 'tool.start', payload: { tool_id: 't1', name: 'terminal', context: 'ls' } })
    expect(state.tools[0].status).toBe('running')

    const cold = reduceTurn({ ...state, usage: { calls: 3, cache_warm_until: 5000 } }, {
      type: 'session.usage',
      payload: { prompt_cache_warm_until: 0.0 }
    })
    expect(cold.usage?.cache_warm_until).toBe(0)
    expect(cold.usage?.calls).toBe(3)

    const done = reduceTurn(cold, { type: 'message.complete', payload: { text: 'finished' } })
    expect(done.busy).toBe(false)
    expect(done.tools[0].status).toBe('done')

    const stopped = reduceTurn(cold, { type: 'message.complete', payload: { status: 'interrupted' } })
    expect(stopped.tools[0].status).toBe('failed')
    const errored = reduceTurn(cold, { type: 'message.complete', payload: { status: 'error' } })
    expect(errored.tools[0].status).toBe('failed')
  })

  it('attachCommand passes --timeout 180 and 195 s exec headroom on --start and --recover', () => {
    expect(attachCommand(true, false)).toEqual({ command: 'hermes gateway attach --json --start --timeout 180', timeout: 195_000 })
    expect(attachCommand(false, true)).toEqual({ command: 'hermes gateway attach --json --recover --timeout 180', timeout: 195_000 })
    expect(attachCommand(false, false)).toEqual({ command: 'hermes gateway attach --json', timeout: 90_000 })
  })

  it('ContextBreakdown refetches when turn.usage.compressions bumps from an off-turn compaction', async () => {
    const gwRequest = vi.fn()
      .mockResolvedValueOnce({ context_used: 480_000, context_max: 1_000_000, categories: [{ id: 'messages', label: 'Messages', tokens: 480_000 }] })
      .mockResolvedValueOnce({ context_used: 22_000, context_max: 1_000_000, categories: [{ id: 'messages', label: 'Messages', tokens: 22_000 }] })
    w.gw = { request: gwRequest }
    useChat.setState({
      sessionId: 's-compact',
      subscriptionId: 'sub-1',
      turn: { ...EMPTY_TURN, usage: { context_used: 480_000, context_max: 1_000_000, compressions: 0 } }
    })

    render(createElement(ContextBreakdown, { percent: 48, used: 480_000, max: 1_000_000 }))
    fireEvent.click(screen.getByRole('button', { name: /Context window/i }))
    await waitFor(() => expect(gwRequest).toHaveBeenCalledTimes(1))
    const dialog = screen.getByRole('dialog', { name: 'Context breakdown' })
    expect(within(dialog).getByText(/480k \/ 1M/i)).toBeTruthy()

    act(() => {
      useChat.setState(s => ({
        turn: { ...s.turn, usage: { ...s.turn.usage, context_used: 22_000, compressions: 1 } }
      }))
    })
    await waitFor(() => expect(gwRequest).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(within(dialog).getByText(/22k \/ 1M/i)).toBeTruthy())
  })

  it('reopening a watched running chat restores running tools into turn.steps as well as turn.tools', async () => {
    w.shell = { sessionCost: vi.fn().mockResolvedValue(0), sessionFigures: vi.fn().mockResolvedValue({}) }
    const gwRequest = vi.fn(async (method: string) => {
      if (method === 'session.transcript') return { rows: [], next_cursor: null }
      if (method === 'session.resume') return { subscription_id: 'sub-2', running: true, execution_generation: 1, revision: 1, info: {} }
      if (method === 'session.control.read') return {}
      if (method === 'delegation.status') return { active: [] }
      return {}
    })
    w.gw = { request: gwRequest }

    useSessions.setState({ rows: [{ session_id: 's1', running: true, message_count: 1 } as never, { session_id: 's2', running: false, message_count: 1 } as never] })
    const liveTurn = reduceTurn(
      reduceTurn(EMPTY_TURN, { type: 'message.start', payload: {} }),
      { type: 'tool.start', payload: { tool_id: 'call-9', name: 'terminal', context: 'npm test' } }
    )
    useChat.setState({ sessionId: 's1', subscriptionId: 'sub-1', turn: liveTurn })

    // Switch away to s2 (s1 hands off to watch.ts), then switch back to s1.
    await act(async () => { await useChat.getState().open('s2') })
    await act(async () => { await useChat.getState().open('s1') })

    const restored = useChat.getState().turn
    expect(restored.tools.map(t => t.id)).toEqual(['call-9'])
    expect(restored.steps).toEqual([{ kind: 'tool', id: 'call-9' }])
  })
})

describe('rev 65: update track, model context_window & path/restart helpers', () => {
  it('updateTrackLabel formats channel, branch, release version and ahead-of-release states', () => {
    expect(updateTrackLabel({ channel: 'stable', source_version: '0.23.6', ahead_of_release: true })).toBe('ahead of stable v0.23.6')
    expect(updateTrackLabel({ channel: 'stable', source_version: 'v0.23.6', ahead_of_release: false })).toBe('stable v0.23.6')
    expect(updateTrackLabel({ channel: 'beta', branch: 'main', ahead_of_release: null })).toBe('beta (main)')
    expect(updateTrackLabel({ channel: null, branch: 'main' })).toBe('main')
    expect(updateTrackLabel(null)).toBe('')
  })

  it('modelRows surfaces capabilities.context_window hint for non-OpenRouter models', () => {
    const rows = modelRows({
      slug: 'openai-codex',
      name: 'Codex',
      models: ['gpt-5.3-codex-900k', 'gpt-5.3-codex'],
      capabilities: { 'gpt-5.3-codex-900k': { reasoning: true, context_window: 872_000 } }
    }, null)
    expect(rows[0].hint).toBe('872k context')
    expect(rows[1].hint).toBe('')
  })

  it('safeMcpNamePath supports slash-named MCP servers and rejects traversal', () => {
    expect(safeMcpNamePath('bambu_printer')).toBe('bambu_printer')
    expect(safeMcpNamePath('org/reports')).toBe('org/reports')
    expect(safeMcpNamePath('org/my server')).toBe('org/my%20server')
    expect(() => safeMcpNamePath('../etc')).toThrow()
    expect(() => safeMcpNamePath('org/..')).toThrow()
    expect(() => safeMcpNamePath('org\\reports')).toThrow()
    expect(() => safeMcpNamePath('')).toThrow()
  })

  it('needsPluginRestart detects restart_required and missing_dependencies', () => {
    expect(needsPluginRestart({ ok: true, restart_required: true })).toBe(true)
    expect(needsPluginRestart({ ok: true, activation: { missing_dependencies: ['piper'] } })).toBe(true)
    expect(needsPluginRestart({ ok: true, restart_required: false, activation: { missing_dependencies: [] } })).toBe(false)
    expect(needsPluginRestart(null)).toBe(false)
  })
})

describe('rev 65: CapabilitiesTab unified plugin MCP & plugin restart badges', () => {
  it('omits dead Browse MCP catalog button, enables toggle/auth/description/re-probe on plugin MCP servers', async () => {
    const mcpToggle = vi.fn().mockResolvedValue({ ok: true })
    const mcpAuth = vi.fn().mockResolvedValue({ ok: true, auth_url: 'https://auth.example.com/start' })
    const mcpTest = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        prompts: 1,
        tools: [{ name: 'inspect_scene', description: 'Read Blender scene', schema_chars: 412, annotations: { readOnlyHint: true } }]
      })
      .mockResolvedValueOnce({
        ok: true,
        tools: [{ name: 'inspect_scene', description: 'Read Blender scene', schema_chars: 412, annotations: { readOnlyHint: true } }]
      })
    w.gw = { request: vi.fn().mockResolvedValue({ plugins: [] }), status: async () => ({ state: 'ready' }), onStatus: () => () => {}, onEvent: () => () => {} }
    w.capabilities = {
      skills: vi.fn().mockResolvedValue([]),
      toolsets: vi.fn().mockResolvedValue([]),
      mcpList: vi.fn().mockResolvedValue({
        servers: [
          {
            name: 'blender',
            source: 'plugin',
            plugin: 'blender',
            enabled: true,
            transport: 'stdio',
            auth: 'oauth',
            description: 'Official Blender Lab MCP server.'
          }
        ]
      }),
      mcpToggle,
      mcpAuth,
      mcpTest,
      pluginsAutoUpdateGet: vi.fn().mockResolvedValue({ auto_apply: false }),
      pluginsHub: vi.fn().mockResolvedValue({ plugins: [] }),
      pluginsCatalog: vi.fn().mockResolvedValue({ entries: [] })
    }
    w.plugins = { status: vi.fn().mockResolvedValue({}) }

    render(createElement(CapabilitiesTab, { initialTab: 'connectors' }))
    await waitFor(() => expect(screen.getByText('blender')).toBeTruthy())

    expect(screen.queryByRole('button', { name: /Browse MCP catalog/i })).toBeNull()
    expect(screen.getByText('Official Blender Lab MCP server.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Remove MCP server blender/i })).toBeNull()

    // Plugin MCP server switch & OAuth auth are now enabled.
    fireEvent.click(screen.getByRole('switch', { name: 'Toggle blender' }))
    await waitFor(() => expect(mcpToggle).toHaveBeenCalledWith('blender', false))

    fireEvent.click(screen.getByRole('button', { name: /Auth/i }))
    await waitFor(() => expect(mcpAuth).toHaveBeenCalledWith('blender'))

    // Test uses cached live tools by default (refresh=false); Re-probe passes refresh=true.
    fireEvent.click(screen.getByRole('button', { name: /^Test$/i }))
    await waitFor(() => expect(screen.getByText(/Connected · 1 tools · 1 prompt/)).toBeTruthy())
    expect(mcpTest).toHaveBeenCalledWith('blender', false)
    const toolChip = screen.getByText('inspect_scene')
    expect(toolChip.getAttribute('title')).toContain('read-only')
    expect(toolChip.getAttribute('title')).toContain('412 schema chars')

    fireEvent.click(screen.getByRole('button', { name: 'Re-probe' }))
    await waitFor(() => expect(mcpTest).toHaveBeenCalledWith('blender', true))
  })

  it('tracks plugin restart_required badges on enable and clears them after gateway restart', async () => {
    const pluginToggle = vi.fn().mockResolvedValue({ ok: true, restart_required: true })
    w.gw = {
      request: vi.fn().mockResolvedValue({
        plugins: [{ name: 'demo-plug', key: 'demo-plug', enabled: false, status: 'disabled', description: 'Demo plugin', source: 'git' }]
      }),
      status: async () => ({ state: 'ready' }),
      onStatus: () => () => {},
      onEvent: () => () => {}
    }
    w.capabilities = {
      skills: vi.fn().mockResolvedValue([]),
      toolsets: vi.fn().mockResolvedValue([]),
      mcpList: vi.fn().mockResolvedValue({ servers: [] }),
      pluginsAutoUpdateGet: vi.fn().mockResolvedValue({ auto_apply: false }),
      pluginsHub: vi.fn().mockResolvedValue({ plugins: [{ name: 'demo-plug', key: 'demo-plug', source: 'git', runtime_status: 'disabled' }] }),
      pluginsCatalog: vi.fn().mockResolvedValue({ entries: [] }),
      pluginToggle
    }
    w.plugins = { status: vi.fn().mockResolvedValue({}) }

    render(createElement(CapabilitiesTab, { initialTab: 'plugins' }))
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Toggle demo-plug' })).toBeTruthy())
    expect(screen.queryByText('Restart required')).toBeNull()

    fireEvent.click(screen.getByRole('switch', { name: 'Toggle demo-plug' }))
    await waitFor(() => expect(screen.getByText('Restart required')).toBeTruthy())

    // Simulate gateway restart epoch bump: badge clears automatically.
    act(() => { useGatewayStatus.setState({ status: { state: 'ready' }, epoch: 2 }) })
    await waitFor(() => expect(screen.queryByText('Restart required')).toBeNull())
  })
})
