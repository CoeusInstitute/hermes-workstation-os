// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildFields, writableKey } from '../src/shared/settings'
import { SettingRow, useElevenlabsVoices } from '../src/renderer/settings/SettingRow'
import { VoiceProviderSection } from '../src/renderer/settings/VoiceSettings'
import { useSettings } from '../src/renderer/settings/useSettings'
import { useGatewayStatus } from '../src/renderer/shell/ConnectionBanner'

const w = window as unknown as Record<string, unknown>

beforeEach(() => {
  useGatewayStatus.setState({ status: { state: 'ready' }, epoch: 1 })
  useElevenlabsVoices.setState({ voices: [], available: false, loaded: true })
  useSettings.setState({ fields: [], writes: {} })
  w.settings = { elevenlabsVoices: vi.fn().mockResolvedValue({ available: true, voices: [] }) }
})

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('rev 68: ElevenLabs voice tuning sliders & speaker boost', () => {
  it('buildFields exposes all five ElevenLabs tuning keys as writable with accurate ElevenLabs defaults', () => {
    const fields = buildFields({}, { tts: { provider: 'edge', elevenlabs: { voice_id: 'ExamplePresetVoice01', model_id: 'eleven_multilingual_v2' } } }, { tts: { provider: 'elevenlabs' } })
    const byKey = Object.fromEntries(fields.map(f => [f.key, f]))

    expect(byKey['tts.elevenlabs.stability']).toMatchObject({ type: 'number', value: 0.5, fallback: 0.5, changed: false, known: true })
    expect(byKey['tts.elevenlabs.similarity_boost']).toMatchObject({ type: 'number', value: 0.75, fallback: 0.75, changed: false, known: true })
    expect(byKey['tts.elevenlabs.style']).toMatchObject({ type: 'number', value: 0, fallback: 0, changed: false, known: true })
    expect(byKey['tts.elevenlabs.speed']).toMatchObject({ type: 'number', value: 1, fallback: 1, changed: false, known: true })
    expect(byKey['tts.elevenlabs.use_speaker_boost']).toMatchObject({ type: 'boolean', value: true, fallback: true, changed: false, known: true })

    for (const k of ['tts.elevenlabs.stability', 'tts.elevenlabs.similarity_boost', 'tts.elevenlabs.style', 'tts.elevenlabs.speed', 'tts.elevenlabs.use_speaker_boost']) {
      expect(writableKey(k, fields)).toBe(true)
    }
  })

  it('SettingRow renders bounded range sliders with formatted readouts and commits clamped numeric values on release', async () => {
    const setSpy = vi.fn().mockResolvedValue(undefined)
    useSettings.setState({ set: setSpy as never })
    const fields = buildFields({}, {}, { tts: { provider: 'elevenlabs', elevenlabs: { stability: 0.65, speed: 1.1 } } })
    const stability = fields.find(f => f.key === 'tts.elevenlabs.stability')!
    const speed = fields.find(f => f.key === 'tts.elevenlabs.speed')!

    render(createElement('div', null, createElement(SettingRow, { field: stability }), createElement(SettingRow, { field: speed })))

    const stabSlider = screen.getByRole('slider', { name: 'Stability' }) as HTMLInputElement
    expect(stabSlider.value).toBe('0.65')
    expect(screen.getByText('65%')).toBeTruthy()
    expect(screen.getByText('Default: 50%')).toBeTruthy()

    fireEvent.change(stabSlider, { target: { value: '0.4' } })
    fireEvent.pointerUp(stabSlider)
    await waitFor(() => expect(setSpy).toHaveBeenCalledWith('tts.elevenlabs.stability', 0.4))

    const speedSlider = screen.getByRole('slider', { name: 'ElevenLabs Speed' }) as HTMLInputElement
    expect(speedSlider.value).toBe('1.1')
    expect(screen.getByText('1.10×')).toBeTruthy()

    fireEvent.change(speedSlider, { target: { value: '1.15' } })
    fireEvent.blur(speedSlider)
    await waitFor(() => expect(setSpy).toHaveBeenCalledWith('tts.elevenlabs.speed', 1.15))
  })

  it('VoiceProviderSection shows all 5 ElevenLabs tuning controls on the primary card in order and shows the v3 note only for eleven_v3', () => {
    const schema = {
      'tts.provider': { type: 'select', category: 'tts', options: ['edge', 'elevenlabs'] },
      'tts.elevenlabs.model_id': { type: 'string', category: 'tts' },
      'tts.elevenlabs.voice_id': { type: 'string', category: 'tts' }
    }
    const defaults = { tts: { provider: 'edge', elevenlabs: { model_id: 'eleven_multilingual_v2', voice_id: 'ExamplePresetVoice01' } } }

    const flashFields = buildFields(schema, defaults, { tts: { provider: 'elevenlabs', elevenlabs: { model_id: 'eleven_flash_v2_5' } } })
    const { rerender } = render(createElement(VoiceProviderSection, {
      kind: 'tts',
      fields: flashFields,
      changedOnly: false,
      env: { ELEVENLABS_API_KEY: { is_set: true, redacted_value: '…0000' } }
    }))

    expect(screen.getByRole('slider', { name: 'Stability' })).toBeTruthy()
    expect(screen.getByRole('slider', { name: 'Similarity Boost' })).toBeTruthy()
    expect(screen.getByRole('slider', { name: 'Style Exaggeration' })).toBeTruthy()
    expect(screen.getByRole('slider', { name: 'ElevenLabs Speed' })).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'Speaker Boost' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText(/backend that forwards voice settings/i)).toBeTruthy()
    expect(screen.queryByText(/On Eleven v3/i)).toBeNull()

    const v3Fields = buildFields(schema, defaults, { tts: { provider: 'elevenlabs', elevenlabs: { model_id: 'eleven_v3' } } })
    rerender(createElement(VoiceProviderSection, {
      kind: 'tts',
      fields: v3Fields,
      changedOnly: false,
      env: { ELEVENLABS_API_KEY: { is_set: true, redacted_value: '…0000' } }
    }))
    expect(screen.getByText(/On Eleven v3/i)).toBeTruthy()
  })
})
