// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import { ChatProvider } from '../src/renderer/chat/ChatContext'
import { ModelControls, useModelCatalog } from '../src/renderer/chat/ModelMenus'
import { alignModelForProvider, effortsFor, findProvider, type GwProvider, platforms, providerMatches } from '../src/renderer/chat/models'
import { AuxTaskRow, ModelDelegationSubpage, ModelMainSubpage } from '../src/renderer/settings/DesktopModelPages'
import { useSettings } from '../src/renderer/settings/useSettings'
import { decideAuxPinSync, type SettingField } from '../src/shared/settings'

const UNSLOTH: GwProvider = {
  slug: 'unsloth-studio',
  name: 'Unsloth Studio',
  is_user_defined: true,
  api_url: 'http://127.0.0.1:8888/v1',
  authenticated: true,
  models: ['AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF'],
  aliases: ['custom:unsloth-studio', 'unsloth studio', 'unsloth-studio'],
  capabilities: {
    'AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF': {
      reasoning: true,
      reasoning_efforts: ['none', 'low', 'high', 'xhigh']
    }
  }
}

const OPENROUTER: GwProvider = {
  slug: 'openrouter',
  name: 'OpenRouter',
  authenticated: true,
  models: ['google/gemini-4-neon', 'deepseek/deepseek-v4.1-flash-1017']
}

function field(key: string, value: unknown, extra: Partial<SettingField> = {}): SettingField {
  return {
    key, value, fallback: '', type: 'string', category: key.split('.')[0],
    description: `${key} desc`, known: true, changed: false, secret: false, hasValue: value !== '', ...extra
  }
}

beforeEach(() => {
  if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
  useModelCatalog.setState({
    options: { providers: [OPENROUTER, UNSLOTH], model: 'google/gemini-4-neon', provider: 'openrouter' },
    catalog: { models: [{ id: 'google/gemini-4-neon' }, { id: 'deepseek/deepseek-v4.1-flash-1017' }], policy: [] },
    priced: true
  })
})

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('custom provider alias matching and declared local reasoning efforts', () => {
  it('matches custom:<key>, bare slug, and display name identically and keeps user-defined endpoints visible when offline', () => {
    expect(providerMatches(UNSLOTH, 'custom:unsloth-studio')).toBe(true)
    expect(providerMatches(UNSLOTH, 'unsloth-studio')).toBe(true)
    expect(providerMatches(UNSLOTH, 'Unsloth Studio')).toBe(true)
    expect(findProvider([OPENROUTER, UNSLOTH], 'custom:unsloth-studio')?.slug).toBe('unsloth-studio')
    const offlineCustom: GwProvider = { ...UNSLOTH, models: [] }
    expect(platforms([OPENROUTER, offlineCustom]).map(p => p.slug)).toEqual(['openrouter', 'unsloth-studio'])
  })

  it('uses model.options capabilities.reasoning_efforts for local custom models', () => {
    expect(effortsFor('AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF', UNSLOTH, null)).toEqual(['none', 'low', 'high', 'xhigh'])
  })
})

describe('session agent, auxiliary, and subagent selection for Unsloth Studio', () => {
  it('ModelControls recognizes custom:unsloth-studio session state and lets user switch to Unsloth Studio', () => {
    const setModel = vi.fn(async () => {})
    const onError = vi.fn()
    const store = create(() => ({
      sessionId: 's1', rows: [],
      turn: { model: 'google/gemini-4-neon', provider: 'openrouter', effort: null },
      setModel, setEffort: vi.fn()
    })) as any

    render(<ChatProvider value={store}><ModelControls onError={onError} /></ChatProvider>)
    fireEvent.click(screen.getByLabelText('Platform that serves and bills this session'))
    fireEvent.click(screen.getByRole('menuitem', { name: /Unsloth Studio/i }))
    fireEvent.click(screen.getByLabelText(/Pick a Unsloth Studio model/i))
    fireEvent.click(screen.getByRole('menuitem', { name: /Qwen4-35B-A3B-Uncensored-GGUF/i }))
    expect(setModel).toHaveBeenCalledWith('AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF', 'unsloth-studio')
    expect(onError).not.toHaveBeenCalled()
  })

  it('ModelControls keeps Unsloth Studio matched when gateway reports custom:unsloth-studio', () => {
    const store = create(() => ({
      sessionId: 's2', rows: [],
      turn: { model: 'AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF', provider: 'custom:unsloth-studio', effort: 'high' },
      setModel: vi.fn(), setEffort: vi.fn()
    })) as any

    render(<ChatProvider value={store}><ModelControls onError={vi.fn()} /></ChatProvider>)
    expect(screen.getByLabelText('Platform that serves and bills this session').textContent).toContain('Unsloth Studio')
    expect(screen.getByLabelText('Thinking level for this session').textContent).toContain('High')
  })

  it('AuxTaskRow offers inline provider selector, switches to Unsloth Studio, and auto-selects its sole model', async () => {
    const setMock = vi.fn().mockResolvedValue(undefined)
    const fields = [
      field('model.provider', 'openrouter'),
      field('auxiliary.compression.provider', 'openrouter'),
      field('auxiliary.compression.model', 'deepseek/deepseek-v4.1-flash-1017'),
      field('auxiliary.compression.reasoning_effort', 'high'),
      field('auxiliary.compression.extra_body.provider.only', ['deepseek'], { known: false, type: 'list' })
    ]
    useSettings.setState({ fields, writes: {}, set: setMock as never })

    render(<AuxTaskRow name="compression" taskFields={fields.slice(1, 4)} allFields={fields} />)
    fireEvent.click(screen.getByLabelText('Compression provider'))
    fireEvent.click(screen.getByRole('option', { name: /Unsloth Studio/i }))

    await waitFor(() => {
      expect(setMock).toHaveBeenNthCalledWith(1, 'auxiliary.compression.provider', 'unsloth-studio')
      expect(setMock).toHaveBeenNthCalledWith(2, 'auxiliary.compression.model', 'AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF')
    })
  })

  it('AuxTaskRow flags a stale OpenRouter pin on a non-OpenRouter provider (positive control)', () => {
    const fields = [
      field('model.provider', 'openrouter'),
      field('auxiliary.compression.provider', 'unsloth-studio'),
      field('auxiliary.compression.model', 'AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF'),
      field('auxiliary.compression.extra_body.provider.only', ['deepseek'], { known: false, type: 'list' })
    ]
    useSettings.setState({ fields, writes: {}, set: vi.fn() as never })

    render(<AuxTaskRow name="compression" taskFields={fields.slice(1, 3)} allFields={fields} />)
    expect(screen.getByText(/Pin mismatch: deepseek/i)).toBeTruthy()
  })

  it('ModelDelegationSubpage lets a specialist subagent route pick Unsloth Studio and auto-fills its local model', async () => {
    const delegationGet = vi.fn().mockResolvedValue({
      configured: 'model_map',
      blocked_reason: null,
      backends: [{ name: 'model_map', label: 'Model routes', description: 'Named routes', available: true, reason: '' }],
      model_map: {
        default: 'GeneralWorker',
        options: [{ name: 'GeneralWorker', description: 'Routine work', provider: 'openrouter', model: 'deepseek/deepseek-v4.1-flash-1017', reasoning_effort: 'high' }]
      }
    })
    const delegationModelMap = vi.fn().mockResolvedValue({ ok: true })
    Object.defineProperty(window, 'settings', {
      configurable: true,
      value: { delegationGet, delegationModelMap, delegationBackend: vi.fn(), load: vi.fn() }
    })
    useSettings.setState({ fields: [], writes: {}, load: vi.fn().mockResolvedValue(undefined) as never })

    render(<ModelDelegationSubpage fields={[]} />)
    const provSelect = await screen.findByLabelText('Route 1 provider') as HTMLSelectElement
    expect([...provSelect.options].map(o => o.value)).toContain('unsloth-studio')
    fireEvent.change(provSelect, { target: { value: 'unsloth-studio' } })

    const saveBtn = await screen.findByRole('button', { name: 'Save routes' })
    fireEvent.click(saveBtn)
    await waitFor(() => {
      expect(delegationModelMap).toHaveBeenCalledWith({
        default: 'GeneralWorker',
        options: [expect.objectContaining({
          name: 'GeneralWorker',
          provider: 'unsloth-studio',
          model: 'AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF'
        })]
      })
    })
  })

  it('ModelMainSubpage sends base_url when selecting a custom endpoint like Unsloth Studio', async () => {
    const modelSet = vi.fn().mockResolvedValue({ ok: true })
    Object.defineProperty(window, 'settings', {
      configurable: true,
      value: { modelSet, load: vi.fn().mockResolvedValue({ fields: [] }) }
    })
    useSettings.setState({ fields: [], writes: {}, load: vi.fn().mockResolvedValue(undefined) as never })

    const fields = [field('model', 'google/gemini-4-neon'), field('model.provider', 'openrouter')]
    render(<ModelMainSubpage fields={fields} />)
    fireEvent.change(screen.getByLabelText('Default provider'), { target: { value: 'unsloth-studio' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply route' }))

    await waitFor(() => {
      expect(modelSet).toHaveBeenCalledWith({
        scope: 'main',
        provider: 'unsloth-studio',
        model: 'AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF',
        base_url: 'http://127.0.0.1:8888/v1'
      })
    })
  })

  it('alignModelForProvider preserves non-curated OpenRouter models and clears local models when leaving Unsloth', () => {
    expect(alignModelForProvider('qwen/qwen3-next-80b', undefined, OPENROUTER)).toBe('qwen/qwen3-next-80b')
    expect(alignModelForProvider('AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF', UNSLOTH, undefined)).toBe('')
    expect(alignModelForProvider('AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF', UNSLOTH, OPENROUTER)).toBe('')
    expect(alignModelForProvider('deepseek/deepseek-v4.1-flash-1017', OPENROUTER, UNSLOTH)).toBe('AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF')
  })

  it('AuxTaskRow clears local model when switching from Unsloth back to auto, and Use main resets both provider and model', async () => {
    const setMock = vi.fn().mockResolvedValue(undefined)
    const resetMock = vi.fn().mockResolvedValue(undefined)
    const fields = [
      field('model.provider', 'openrouter'),
      field('auxiliary.compression.provider', 'unsloth-studio', { changed: true }),
      field('auxiliary.compression.model', 'AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF', { changed: true })
    ]
    useSettings.setState({ fields, writes: {}, set: setMock as never, reset: resetMock as never })

    render(<AuxTaskRow name="compression" taskFields={fields.slice(1)} allFields={fields} />)
    fireEvent.click(screen.getByLabelText('Compression provider'))
    fireEvent.click(screen.getByRole('option', { name: /auto \(main\)/i }))

    await waitFor(() => {
      expect(setMock).toHaveBeenNthCalledWith(1, 'auxiliary.compression.provider', 'auto')
      expect(setMock).toHaveBeenNthCalledWith(2, 'auxiliary.compression.model', '')
    })

    let now = 10_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Use main' }))
      now += 700
      fireEvent.click(screen.getByRole('button', { name: 'Confirm reset' }))
      await waitFor(() => {
        expect(resetMock).toHaveBeenCalledWith('auxiliary.compression.provider')
        expect(resetMock).toHaveBeenCalledWith('auxiliary.compression.model')
      })
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('decideAuxPinSync strips OpenRouter pins on non-OpenRouter providers and aligns on OpenRouter/auto', () => {
    const policy = { 'deepseek/deepseek-v4.1-flash-1017': { only: ['deepseek'] } }
    // Switching provider to unsloth-studio strips stale pin
    expect(decideAuxPinSync({
      model: { provider: 'openrouter' },
      provider_routing: { models: policy },
      auxiliary: { compression: { provider: 'unsloth-studio', model: 'AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF', extra_body: { provider: { only: ['deepseek'] } } } }
    }, 'compression')).toEqual({ action: 'unset' })
    // Unsloth without existing pin is a no-op
    expect(decideAuxPinSync({
      model: { provider: 'openrouter' },
      provider_routing: { models: policy },
      auxiliary: { compression: { provider: 'unsloth-studio', model: 'AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF' } }
    }, 'compression')).toEqual({ action: 'noop' })
    // Resetting provider back to auto with main=auto treats main as openrouter and re-applies pin
    expect(decideAuxPinSync({
      model: { provider: 'auto' },
      provider_routing: { models: policy },
      auxiliary: { compression: { provider: 'auto', model: 'deepseek/deepseek-v4.1-flash-1017' } }
    }, 'compression')).toEqual({ action: 'set', only: ['deepseek'] })
    // Resetting model to empty strips existing pin
    expect(decideAuxPinSync({
      model: { provider: 'openrouter' },
      provider_routing: { models: policy },
      auxiliary: { compression: { provider: 'openrouter', model: '', extra_body: { provider: { only: ['deepseek'] } } } }
    }, 'compression', '')).toEqual({ action: 'unset' })
    // Switching back to openrouter with a new model updates pin
    expect(decideAuxPinSync({
      model: { provider: 'openrouter' },
      provider_routing: { models: policy },
      auxiliary: { compression: { provider: 'openrouter', model: 'anthropic/claude-haiku-5.5', extra_body: { provider: { only: ['deepseek'] } } } }
    }, 'compression', 'anthropic/claude-haiku-5.5')).toEqual({ action: 'set', only: ['anthropic'] })
  })
})
