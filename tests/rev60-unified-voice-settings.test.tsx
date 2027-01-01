// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SettingField } from '../src/shared/settings'
import { VOICE_FIELD_PRESETS } from '../src/renderer/chat/voicePrefs'
import { SettingRow } from '../src/renderer/settings/SettingRow'
import { ModelAuxiliarySubpage } from '../src/renderer/settings/DesktopModelPages'
import { GatewayVoiceSection, SttSubpage, TtsSubpage, UnifiedSpeechPage, VoiceProviderSection } from '../src/renderer/settings/VoiceSettings'
import { useSettings } from '../src/renderer/settings/useSettings'
import { providerAvailability, providerReady, STT_PROVIDERS, TTS_PROVIDERS, type VoiceEngineStatus } from '../src/renderer/settings/voiceProviders'

function field(key: string, value: unknown, type: SettingField['type'] = 'string', extra: Partial<SettingField> = {}): SettingField {
  return {
    key, value, fallback: value, type, category: key.split('.')[0],
    description: `${key} description`, known: true, changed: false, secret: false, hasValue: value !== '', ...extra
  }
}

function voiceFields(overrides: Record<string, unknown> = {}): SettingField[] {
  const get = (k: string, fallback: unknown) => (k in overrides ? overrides[k] : fallback)
  return [
    field('stt.provider', get('stt.provider', 'local'), 'select', { options: ['local', 'groq', 'openai', 'mistral', 'xai', 'elevenlabs', 'deepinfra'] }),
    field('stt.enabled', true, 'boolean'),
    field('stt.language', '', 'string'),
    field('stt.streaming', false, 'boolean'),
    field('stt.echo_transcripts', true, 'boolean'),
    field('stt.cloud_trim_silence', true, 'boolean'),
    field('stt.local.model', get('stt.local.model', 'base'), 'string'),
    field('stt.groq.model', get('stt.groq.model', 'whisper-large-v3-turbo'), 'string'),
    field('stt.openai.model', get('stt.openai.model', 'whisper-1'), 'string'),
    field('stt.openai.base_url', '', 'string'),
    field('tts.provider', get('tts.provider', 'gemini'), 'select', { options: ['edge', 'elevenlabs', 'openai', 'neutts', 'kittentts', 'piper', 'minimax', 'mistral', 'xai', 'gemini'] }),
    field('tts.speed', 1, 'number'),
    field('tts.keep_warm_seconds', 60, 'number'),
    field('tts.streaming.min_len', 20, 'number'),
    field('voice.auto_tts', false, 'boolean'),
    field('tts.gemini.model', get('tts.gemini.model', 'gemini-2.5-flash-preview-tts'), 'string'),
    field('tts.gemini.voice', get('tts.gemini.voice', 'Kore'), 'string'),
    field('tts.gemini.audio_tags', get('tts.gemini.audio_tags', false), 'boolean'),
    field('tts.gemini.persona_prompt_file', '', 'string'),
    field('tts.gemini.base_url', '', 'string'),
    field('tts.openai.model', get('tts.openai.model', 'gpt-4o-mini-tts'), 'string'),
    field('tts.openai.voice', get('tts.openai.voice', 'alloy'), 'string'),
    field('tts.piper.voice', 'en_US-lessac-medium', 'string'),
    field('auxiliary.voice_chat.model', 'z-ai/glm-5.3-flashx', 'string'),
    field('auxiliary.voice_chat.reasoning_effort', 'none', 'select', { options: ['none', 'minimal', 'low', 'medium', 'high'] }),
    field('auxiliary.tts_audio_tags.model', 'deepseek/deepseek-v4.1-flash-1017', 'string'),
    field('auxiliary.tts_audio_tags.reasoning_effort', 'high', 'select', { options: ['none', 'minimal', 'low', 'medium', 'high'] }),
    field('voice.voice_chat_mode', get('voice.voice_chat_mode', 'chained'), 'select', { options: ['chained', 'gpt-live'] }),
    field('voice.max_recording_seconds', 120, 'number'),
    field('voice.client_direct', false, 'boolean'),
    field('voice.gpt_live.model', 'gpt-live-1', 'string'),
    field('voice.gpt_live.voice', 'marin', 'string'),
    field('voice.gpt_live.instructions', '', 'string'),
    field('wake_word.enabled', get('wake_word.enabled', false), 'boolean'),
    field('wake_word.provider', get('wake_word.provider', 'openwakeword'), 'select', { options: ['auto', 'openwakeword', 'sherpa', 'porcupine'] }),
    field('wake_word.phrase', 'hey hermes', 'string'),
    field('wake_word.openwakeword.model', 'hey_hermes', 'string'),
    field('wake_word.sherpa.model_dir', '', 'string'),
    field('wake_word.porcupine.keyword', 'jarvis', 'string')
  ]
}

const SAMPLE_ENGINES: VoiceEngineStatus = {
  checked: true,
  cudaDevices: 1,
  localPackages: { faster_whisper: true, edge_tts: true, piper: false, kittentts: false, neutts: false }
}

describe('rev 60 — unified TTS & STT configuration page and glass preset combobox', () => {
  const setMock = vi.fn().mockResolvedValue(undefined)
  const envListMock = vi.fn().mockResolvedValue({
    GEMINI_API_KEY: { is_set: true, redacted_value: '…9999' },
    GOOGLE_API_KEY: { is_set: true, redacted_value: '…1234' },
    OPENAI_API_KEY: { is_set: false }
  })
  const envSetMock = vi.fn().mockResolvedValue({
    GEMINI_API_KEY: { is_set: true, redacted_value: '…9999' },
    GROQ_API_KEY: { is_set: true, redacted_value: '…8888' }
  })
  const envDeleteMock = vi.fn().mockResolvedValue({ GEMINI_API_KEY: { is_set: false } })
  const voiceEnginesMock = vi.fn().mockResolvedValue(SAMPLE_ENGINES)

  beforeEach(() => {
    setMock.mockClear()
    envListMock.mockClear()
    envSetMock.mockClear()
    envDeleteMock.mockClear()
    voiceEnginesMock.mockClear()
    Object.defineProperty(window, 'settings', {
      configurable: true,
      value: {
        envList: envListMock,
        envSet: envSetMock,
        envDelete: envDeleteMock,
        voiceEngines: voiceEnginesMock
      }
    })
    Object.defineProperty(window, 'shell', {
      configurable: true,
      value: { openUrl: vi.fn() }
    })
    useSettings.setState({ fields: voiceFields(), writes: {}, set: setMock as never })
  })

  afterEach(() => {
    cleanup()
  })

  it('includes the Gemini 3.8 and older TTS models and all 30 Gemini voices in presets', () => {
    expect(VOICE_FIELD_PRESETS['tts.gemini.model']).toEqual([
      'gemini-3.8-flash-tts',
      'gemini-3.8-flash-lite-tts',
      'gemini-3.1-flash-tts-preview',
      'gemini-2.5-flash-preview-tts',
      'gemini-2.5-pro-preview-tts'
    ])
    expect(VOICE_FIELD_PRESETS['tts.gemini.voice']).toHaveLength(30)
    expect(VOICE_FIELD_PRESETS['tts.gemini.voice']).toContain('Kore')
    expect(VOICE_FIELD_PRESETS['tts.gemini.voice']).toContain('Zephyr')
    expect(VOICE_FIELD_PRESETS['tts.gemini.voice']).toContain('Sulafat')
    expect(VOICE_FIELD_PRESETS['tts.xai.voice_id']).toHaveLength(28)
    expect(VOICE_FIELD_PRESETS['tts.xai.voice_id']).toContain('eve')
    expect(VOICE_FIELD_PRESETS['tts.xai.voice_id']).toContain('ara')
    expect(VOICE_FIELD_PRESETS['tts.xai.voice_id']).toContain('rex')
  })

  it('PresetCombobox shows EVERY Gemini TTS model and EVERY Gemini voice even when a value is already filled in (no <datalist> filtering trap)', () => {
    // On a Hermes whose schema offers Gemini 3.8 (its default) all five presets are listed.
    useSettings.setState({ fields: voiceFields().map(f => (f.key === 'tts.gemini.model' ? { ...f, fallback: 'gemini-3.8-flash-tts' } : f)) })
    const modelField = field('tts.gemini.model', 'gemini-2.5-flash-preview-tts', 'string')
    const { rerender } = render(<SettingRow field={modelField} />)
    expect(document.querySelector('datalist')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Browse .* presets \(5\)/i }))
    expect(screen.getByRole('menuitem', { name: /gemini-3\.1-flash-tts-preview/i })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: /gemini-2\.5-flash-preview-tts/i })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: /gemini-2\.5-pro-preview-tts/i })).toBeTruthy()

    fireEvent.click(screen.getByRole('menuitem', { name: /gemini-3\.1-flash-tts-preview/i }))
    expect(setMock).toHaveBeenCalledWith('tts.gemini.model', 'gemini-3.1-flash-tts-preview')

    // Now test the 30 Gemini voices combobox with "Kore" already selected
    const voiceField = field('tts.gemini.voice', 'Kore', 'string')
    rerender(<SettingRow field={voiceField} />)
    fireEvent.click(screen.getByRole('button', { name: /Browse .* presets \(30\)/i }))
    expect(screen.getAllByRole('menuitem')).toHaveLength(30)

    // Typing into the glass filter input narrows the 30 voices on demand
    fireEvent.change(screen.getByPlaceholderText(/Filter 30 presets/i), { target: { value: 'zeph' } })
    expect(screen.getAllByRole('menuitem')).toHaveLength(1)
    expect(screen.getByRole('menuitem', { name: /Zephyr/i })).toBeTruthy()
  })

  it('UnifiedSpeechPage shows only the active STT and TTS provider via single dropdowns, real CUDA/install status, and folded advanced options', async () => {
    const fields = voiceFields({ 'stt.provider': 'local', 'tts.provider': 'gemini' })
    useSettings.setState({ fields })
    render(<UnifiedSpeechPage fields={fields} changedOnly={false} />)

    // 4-stage pipeline map clarifies STT vs Voice Chat LLM vs Speech Tags LLM vs TTS
    expect(screen.getByText(/Active Voice Pipeline/i)).toBeTruthy()
    expect(screen.getByText(/1\. Speech-to-Text/i)).toBeTruthy()
    expect(screen.getByText(/2\. Voice Chat LLM/i)).toBeTruthy()
    expect(screen.getByText(/3\. Speech Tags LLM/i)).toBeTruthy()
    expect(screen.getByText(/4\. Text-to-Speech/i)).toBeTruthy()
    expect(screen.getByText(/z-ai\/glm-5\.3-flashx/i)).toBeTruthy()
    expect(screen.getByText(/deepseek\/deepseek-v4\.1-flash-1017/i)).toBeTruthy()

    // No duplicate provider rows and no "All providers" clutter
    expect(document.querySelectorAll('[data-setting="stt.provider"]')).toHaveLength(1)
    expect(document.querySelectorAll('[data-setting="tts.provider"]')).toHaveLength(1)
    expect(screen.queryByText(/All providers/i)).toBeNull()

    // Live envList() + voiceEngines() show CUDA GPU detected for Local Whisper and compact saved key chip for Gemini
    await waitFor(() => {
      expect(screen.getByText(/installed · CUDA GPU detected/i)).toBeTruthy()
      expect(screen.getByText(/Key saved …9999/i)).toBeTruthy()
    })

    // Configured key panel starts collapsed; clicking Manage keys expands GEMINI_API_KEY + GOOGLE_API_KEY
    expect(screen.queryByLabelText('GEMINI_API_KEY')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Manage keys/i }))
    // The key panel mounts after the click's async work; a sync query races it on a loaded machine.
    expect(await screen.findByLabelText('GEMINI_API_KEY', {}, { timeout: 8000 })).toBeTruthy()
    expect(screen.getByLabelText('GOOGLE_API_KEY')).toBeTruthy()

    // Essential active fields are shown; inactive providers & advanced knobs stay hidden until expanded
    expect(document.querySelector('[data-setting="tts.gemini.model"]')).toBeTruthy()
    expect(document.querySelector('[data-setting="tts.gemini.voice"]')).toBeTruthy()
    expect(document.querySelector('[data-setting="tts.gemini.base_url"]')).toBeNull()
    expect(document.querySelector('[data-setting="tts.openai.model"]')).toBeNull()

    // Expanding Advanced TTS options reveals tts.gemini.base_url while still hiding local-only tts.keep_warm_seconds
    fireEvent.click(screen.getByRole('button', { name: /Advanced Google Gemini & TTS options/i }))
    expect(document.querySelector('[data-setting="tts.gemini.base_url"]')).toBeTruthy()
    expect(document.querySelector('[data-setting="tts.keep_warm_seconds"]')).toBeNull()

    // Switching STT provider via Workstation glass dropdown calls store('stt.provider', 'groq')
    fireEvent.click(screen.getByLabelText('Speech-to-text provider'))
    fireEvent.click(screen.getByRole('option', { name: /Groq/i }))
    expect(setMock).toHaveBeenCalledWith('stt.provider', 'groq')
  })

  it('activates Groq STT credentials automatically when missing and saves key via envSet', async () => {
    const fields = voiceFields({ 'stt.provider': 'groq' })
    useSettings.setState({ fields })
    const onEnvUpdate = vi.fn()
    render(<VoiceProviderSection kind="stt" fields={fields} changedOnly={false} env={{ GROQ_API_KEY: { is_set: false } }} engines={SAMPLE_ENGINES} onEnvUpdate={onEnvUpdate} />)

    // Key panel is auto-expanded when key is missing; local STT stays hidden
    expect(screen.getByText('GROQ_API_KEY')).toBeTruthy()
    expect(document.querySelector('[data-setting="stt.groq.model"]')).toBeTruthy()
    expect(document.querySelector('[data-setting="stt.local.model"]')).toBeNull()

    // Expanding Advanced STT reveals cloud_trim_silence for cloud provider Groq
    fireEvent.click(screen.getByRole('button', { name: /Advanced Groq & STT options/i }))
    expect(document.querySelector('[data-setting="stt.cloud_trim_silence"]')).toBeTruthy()

    const keyInput = screen.getByLabelText('GROQ_API_KEY')
    fireEvent.change(keyInput, { target: { value: 'demo-groq-key' } })
    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }))
    await waitFor(() => expect(envSetMock).toHaveBeenCalledWith('GROQ_API_KEY', 'demo-groq-key'))
    expect(onEnvUpdate).toHaveBeenCalled()
  })

  it('warns when Gemini audio_tags is enabled with a Gemini 2.5 model and offers 1-click switch to Gemini 3.8 TTS', () => {
    const fields = voiceFields({ 'tts.provider': 'gemini', 'tts.gemini.audio_tags': true, 'tts.gemini.model': 'gemini-2.5-flash-preview-tts' })
      .map(f => (f.key === 'tts.gemini.model' ? { ...f, fallback: 'gemini-3.8-flash-tts' } : f))
    useSettings.setState({ fields })
    render(<VoiceProviderSection kind="tts" fields={fields} changedOnly={false} />)

    expect(screen.getByText(/Gemini audio tags only work with/i)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Switch to Gemini 3\.8 TTS/i }))
    expect(setMock).toHaveBeenCalledWith('tts.gemini.model', 'gemini-3.8-flash-tts')
  })

  it('reports honest Not installed warning for Piper when piper-tts is absent and exposes local keep_warm_seconds under Advanced', () => {
    const fields = voiceFields({ 'tts.provider': 'piper' })
    useSettings.setState({ fields })
    render(<VoiceProviderSection kind="tts" fields={fields} changedOnly={false} engines={SAMPLE_ENGINES} />)

    expect(screen.getByText(/is not installed in Hermes yet/i)).toBeTruthy()
    expect(screen.getByText(/hermes tools/i)).toBeTruthy()
    expect(document.querySelector('[data-setting="tts.piper.voice"]')).toBeTruthy()
    expect(document.querySelector('[data-setting="tts.gemini.model"]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Advanced Piper & TTS options/i }))
    expect(document.querySelector('[data-setting="tts.keep_warm_seconds"]')).toBeTruthy()
  })

  it('TtsSubpage, SttSubpage, and ModelAuxiliarySubpage aggregate all voice configs cleanly under Settings -> Voice', () => {
    const fields = voiceFields({ 'tts.provider': 'gemini', 'tts.gemini.model': 'gemini-3.1-flash-tts-preview', 'tts.gemini.audio_tags': true })
    useSettings.setState({ fields })

    const rTts = render(<TtsSubpage fields={fields} changedOnly={false} />)
    expect(document.querySelector('[data-tts-subpage]')).toBeTruthy()
    expect(document.querySelector('[data-setting="tts.provider"]')).toBeTruthy()
    expect(document.querySelector('[data-setting="stt.provider"]')).toBeNull()
    expect(screen.getByText(/Expressive Speech Tags Rewriter/i)).toBeTruthy()
    expect(document.querySelector('[data-aux-task="tts_audio_tags"]')).toBeTruthy()
    rTts.unmount()

    const rStt = render(<SttSubpage fields={fields} changedOnly={false} />)
    expect(document.querySelector('[data-stt-subpage]')).toBeTruthy()
    expect(document.querySelector('[data-setting="stt.provider"]')).toBeTruthy()
    expect(document.querySelector('[data-setting="tts.provider"]')).toBeNull()
    rStt.unmount()

    const rAux = render(<ModelAuxiliarySubpage fields={fields} />)
    expect(document.querySelector('[data-aux-task="voice_chat"]')).toBeNull()
    expect(document.querySelector('[data-aux-task="tts_audio_tags"]')).toBeNull()
    expect(screen.getByText(/Voice chat & speech tag models/i)).toBeTruthy()
    rAux.unmount()
  })

  it('GatewayVoiceSection embeds Voice Chat Model Override and hides gpt_live / wake_word fields when inactive', () => {
    const fieldsOff = voiceFields({ 'voice.voice_chat_mode': 'chained', 'wake_word.enabled': false })
    useSettings.setState({ fields: fieldsOff })
    const { rerender } = render(<GatewayVoiceSection fields={fieldsOff} changedOnly={false} />)

    expect(document.querySelector('[data-setting="voice.voice_chat_mode"]')).toBeTruthy()
    expect(document.querySelector('[data-setting="voice.gpt_live.model"]')).toBeNull()
    expect(document.querySelector('[data-setting="voice.gpt_live.voice"]')).toBeNull()
    expect(document.querySelector('[data-setting="wake_word.enabled"]')).toBeTruthy()
    expect(document.querySelector('[data-setting="wake_word.openwakeword.model"]')).toBeNull()
    expect(document.querySelector('[data-setting="wake_word.porcupine.keyword"]')).toBeNull()

    // Enabling gpt-live + wake word (openwakeword) reveals only the selected provider's fields
    const fieldsOn = voiceFields({ 'voice.voice_chat_mode': 'gpt-live', 'wake_word.enabled': true, 'wake_word.provider': 'openwakeword' })
    useSettings.setState({ fields: fieldsOn })
    rerender(<GatewayVoiceSection fields={fieldsOn} changedOnly={false} />)

    expect(document.querySelector('[data-setting="voice.gpt_live.model"]')).toBeTruthy()
    expect(document.querySelector('[data-setting="voice.gpt_live.voice"]')).toBeTruthy()
    expect(document.querySelector('[data-setting="wake_word.openwakeword.model"]')).toBeTruthy()
    expect(document.querySelector('[data-setting="wake_word.porcupine.keyword"]')).toBeNull()
    expect(document.querySelector('[data-setting="wake_word.sherpa.model_dir"]')).toBeNull()
  })

  it('providerAvailability reports real local package install status and cloud API key readiness', () => {
    const localStt = STT_PROVIDERS.find(p => p.id === 'local')!
    const geminiTts = TTS_PROVIDERS.find(p => p.id === 'gemini')!
    const edgeTts = TTS_PROVIDERS.find(p => p.id === 'edge')!
    const piperTts = TTS_PROVIDERS.find(p => p.id === 'piper')!
    const groqStt = STT_PROVIDERS.find(p => p.id === 'groq')!

    expect(providerAvailability(localStt, {}, SAMPLE_ENGINES)).toEqual({ kind: 'ready', label: 'Ready · CUDA GPU detected' })
    expect(providerAvailability(edgeTts, {}, SAMPLE_ENGINES)).toEqual({ kind: 'ready', label: 'Free · Ready' })
    expect(providerAvailability(piperTts, {}, SAMPLE_ENGINES)).toEqual({ kind: 'not-installed', label: 'Not installed' })
    expect(providerReady(piperTts, {}, SAMPLE_ENGINES)).toBe(false)
    expect(providerReady(geminiTts, {})).toBe(false)
    expect(providerReady(geminiTts, { GOOGLE_API_KEY: { is_set: true } })).toBe(true)
    expect(providerReady(geminiTts, { GEMINI_API_KEY: { is_set: true } })).toBe(true)
    expect(providerReady(groqStt, { GROQ_API_KEY: { is_set: false } })).toBe(false)
    expect(providerReady(groqStt, { GROQ_API_KEY: { is_set: true } })).toBe(true)
  })
})
