// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SettingField } from '../src/shared/settings'
import { useModelCatalog } from '../src/renderer/chat/ModelMenus'
import { Palette, usePalette } from '../src/renderer/palette/Palette'
import { CapabilitiesTab, invalidatePluginCatalogCache } from '../src/renderer/plugins/CapabilitiesTab'
import { ModelMainSubpage } from '../src/renderer/settings/DesktopModelPages'
import { UnifiedSpeechPage } from '../src/renderer/settings/VoiceSettings'
import { useSettings } from '../src/renderer/settings/useSettings'
import { useGatewayStatus } from '../src/renderer/shell/ConnectionBanner'

const w = window as unknown as Record<string, unknown>

function field(key: string, value: unknown, type: SettingField['type'] = 'string', extra: Partial<SettingField> = {}): SettingField {
  return {
    key, value, fallback: value, type, category: key.split('.')[0],
    description: `${key} desc`, known: true, changed: false, secret: false, hasValue: value !== '', ...extra
  }
}

beforeEach(() => {
  if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
  useGatewayStatus.setState({ status: { state: 'ready' }, epoch: 1 })
  useModelCatalog.setState({ options: null, catalog: null, priced: false })
  usePalette.setState({ open: false, from: null })
  invalidatePluginCatalogCache()
})

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('UI dropdown catalogues refresh on gateway restart', () => {
  it('useModelCatalog.refresh() refetches both model.options(refresh:true) and shell.modelCatalog(true), ignoring stale earlier answers', async () => {
    let resolveSlow!: (v: unknown) => void
    const slowOptions = new Promise(resolve => { resolveSlow = resolve })
    const gwRequest = vi.fn()
      .mockReturnValueOnce(slowOptions)
      .mockResolvedValueOnce({
        providers: [
          { slug: 'openrouter', name: 'OpenRouter', models: ['a/new'], authenticated: true },
          { slug: 'xai', name: 'xAI', models: ['grok-4'], authenticated: true }
        ],
        model: 'a/new',
        provider: 'openrouter'
      })
    const modelCatalog = vi.fn()
      .mockResolvedValueOnce({ models: [{ id: 'a/v1' }], policy: [] })
      .mockResolvedValueOnce({ models: [{ id: 'a/v2' }], policy: ['a/v2'] })

    w.gw = { request: gwRequest, status: async () => ({ state: 'ready' }), onStatus: () => () => {}, onEvent: () => () => {} }
    w.shell = { modelCatalog }

    useModelCatalog.getState().ensure()
    useModelCatalog.getState().refresh()

    await waitFor(() => {
      expect(useModelCatalog.getState().options?.providers.map(p => p.slug)).toEqual(['openrouter', 'xai'])
      expect(useModelCatalog.getState().catalog?.models.map(m => m.id)).toEqual(['a/v2'])
    })

    // Out-of-order stale response from earlier ensure() must NOT overwrite newer refresh().
    resolveSlow({ providers: [{ slug: 'stale', name: 'Stale', models: ['old'], authenticated: true }], model: 'old', provider: 'stale' })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(useModelCatalog.getState().options?.providers.map(p => p.slug)).toEqual(['openrouter', 'xai'])
    expect(gwRequest).toHaveBeenCalledWith('model.options', { refresh: true })
    expect(modelCatalog).toHaveBeenCalledWith(true)
  })

  it('ModelMainSubpage provider dropdown updates live when useModelCatalog refreshes with a new provider', async () => {
    const gwRequest = vi.fn()
      .mockResolvedValueOnce({ providers: [{ slug: 'openrouter', name: 'OpenRouter', models: ['a/1'], authenticated: true }], model: 'a/1', provider: 'openrouter' })
      .mockResolvedValueOnce({
        providers: [
          { slug: 'openrouter', name: 'OpenRouter', models: ['a/1'], authenticated: true },
          { slug: 'custom:local-vllm', name: 'Local vLLM', models: ['llama-4'], authenticated: true }
        ],
        model: 'a/1',
        provider: 'openrouter'
      })
    w.gw = { request: gwRequest, status: async () => ({ state: 'ready' }), onStatus: () => () => {}, onEvent: () => () => {} }
    w.shell = { modelCatalog: vi.fn().mockResolvedValue({ models: [], policy: [] }) }

    const fields = [field('model', 'a/1'), field('model.provider', 'openrouter')]
    render(createElement(ModelMainSubpage, { fields }))

    const select = () => screen.getByLabelText('Default provider') as HTMLSelectElement
    await waitFor(() => expect(gwRequest).toHaveBeenCalledTimes(1))
    expect([...select().options].map(o => o.value)).not.toContain('custom:local-vllm')

    act(() => { useModelCatalog.getState().refresh() })
    await waitFor(() => expect([...select().options].map(o => o.value)).toContain('custom:local-vllm'))
  })

  it('Command Palette refetches commands.catalog after a gateway restart epoch bump', async () => {
    const gwRequest = vi.fn()
      .mockResolvedValueOnce({ pairs: [['/oldcmd', 'Before restart']], commands: {} })
      .mockResolvedValueOnce({ pairs: [['/newcmd', 'After restart']], commands: {} })
    w.gw = { request: gwRequest, status: async () => ({ state: 'ready' }), onStatus: () => () => {}, onEvent: () => () => {} }
    w.graph = { scan: vi.fn().mockResolvedValue({ nodes: [], edges: [], stats: { missingRoots: [] } }) }

    usePalette.setState({ open: true, from: null })
    render(createElement(Palette))
    await waitFor(() => expect(screen.getByText('/oldcmd')).toBeTruthy())
    expect(gwRequest).toHaveBeenCalledTimes(1)

    // Simulate gateway restart: status drops and returns ready with epoch 2.
    act(() => { useGatewayStatus.setState({ status: { state: 'reconnecting' }, epoch: 1 }) })
    act(() => { useGatewayStatus.setState({ status: { state: 'ready' }, epoch: 2 }) })

    await waitFor(() => expect(screen.getByText('/newcmd')).toBeTruthy())
    expect(gwRequest).toHaveBeenCalledTimes(2)
  })

  it('Settings -> Voice re-probes voiceEngines(true) on gateway restart so newly installed engines become ready', async () => {
    const voiceEngines = vi.fn()
      .mockResolvedValueOnce({ checked: true, cudaDevices: 1, localPackages: { faster_whisper: true, edge_tts: true, piper: false, kittentts: false, neutts: false } })
      .mockResolvedValueOnce({ checked: true, cudaDevices: 1, localPackages: { faster_whisper: true, edge_tts: true, piper: true, kittentts: true, neutts: false } })
    const envList = vi.fn().mockResolvedValue({ GEMINI_API_KEY: { is_set: true } })
    w.gw = { request: vi.fn().mockResolvedValue({}), status: async () => ({ state: 'ready' }), onStatus: () => () => {}, onEvent: () => () => {} }
    w.settings = { envList, envSet: vi.fn(), envDelete: vi.fn(), voiceEngines }
    w.shell = { openUrl: vi.fn() }

    const fields = [
      field('stt.provider', 'local', 'select', { options: ['local', 'groq'] }),
      field('tts.provider', 'piper', 'select', { options: ['edge', 'piper', 'kittentts', 'gemini'] })
    ]
    useSettings.setState({ fields, writes: {}, set: vi.fn().mockResolvedValue(undefined) as never })

    render(createElement(UnifiedSpeechPage, { fields, changedOnly: false }))
    await waitFor(() => expect(screen.getByText(/is not installed in Hermes yet/i)).toBeTruthy())
    expect(voiceEngines).toHaveBeenCalledTimes(1)

    // Gateway restarts after `piper` was installed in Hermes's PM environment.
    act(() => { useGatewayStatus.setState({ status: { state: 'ready' }, epoch: 2 }) })

    await waitFor(() => expect(voiceEngines).toHaveBeenCalledWith(true))
    await waitFor(() => expect(screen.queryByText(/is not installed in Hermes yet/i)).toBeNull())
  })

  it('CapabilitiesTab refetches the plugin catalog after a gateway restart instead of serving stale catalogCache', async () => {
    const pluginsCatalog = vi.fn()
      .mockResolvedValueOnce({ entries: [{ name: 'plugin-before', description: 'Before', category: 'tools', tier: 'official' }] })
      .mockResolvedValueOnce({ entries: [{ name: 'plugin-after', description: 'After', category: 'tools', tier: 'official' }] })
    w.gw = { request: vi.fn().mockResolvedValue({ plugins: [] }), status: async () => ({ state: 'ready' }), onStatus: () => () => {}, onEvent: () => () => {} }
    w.capabilities = {
      skills: vi.fn().mockResolvedValue([]),
      toolsets: vi.fn().mockResolvedValue([]),
      mcpList: vi.fn().mockResolvedValue({ servers: [] }),
      pluginsAutoUpdateGet: vi.fn().mockResolvedValue({ auto_apply: false }),
      pluginsHub: vi.fn().mockResolvedValue({ plugins: [] }),
      pluginsCatalog
    }
    w.plugins = { status: vi.fn().mockResolvedValue({}) }

    render(createElement(CapabilitiesTab, { initialTab: 'plugins' }))
    await waitFor(() => expect(pluginsCatalog).toHaveBeenCalledTimes(1))

    // Simulate gateway restart while Capabilities -> Plugins is mounted.
    act(() => { useGatewayStatus.setState({ status: { state: 'ready' }, epoch: 2 }) })
    await waitFor(() => expect(pluginsCatalog).toHaveBeenCalledTimes(2))
  })
})
