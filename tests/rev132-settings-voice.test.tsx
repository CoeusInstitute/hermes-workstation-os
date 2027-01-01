// @vitest-environment jsdom
// Gemini 3.8 TTS takes audio tags, and OpenAI's speech models give way to the Realtime one (2027-01).
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { VOICE_FIELD_PRESETS } from '../src/renderer/chat/voicePrefs'
import { SettingRow } from '../src/renderer/settings/SettingRow'
import { useSettings } from '../src/renderer/settings/useSettings'
import { TtsSubpage, UnifiedSpeechPage, VoiceProviderSection } from '../src/renderer/settings/VoiceSettings'
import { geminiTakesTags, TTS_PROVIDERS } from '../src/renderer/settings/voiceProviders'
import { auxTaskDetail } from '../src/shared/help'
import type { SettingField } from '../src/shared/settings'

const field = (key: string, value: unknown, type: SettingField['type'] = 'string'): SettingField => ({
  key, value, fallback: value, type, category: key.split('.')[0], description: '', known: true, changed: false, secret: false, hasValue: value !== ''
})
const gemini = (model: string) => [
  field('tts.provider', 'gemini', 'select'), field('tts.gemini.model', model), field('tts.gemini.audio_tags', true, 'boolean'),
  field('auxiliary.tts_audio_tags.model', 'm/x')
]

beforeEach(() => {
  ;(window as any).settings = {}
  useSettings.setState({ fields: [], writes: {} })
})
afterEach(cleanup)

describe('rev 132: Gemini TTS audio tags', () => {
  it('takes tags on 3.1 and 3.8, not on 2.5', () => {
    for (const id of ['', 'gemini-3.1-flash-tts-preview', 'gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts', 'models/gemini-3.8-flash-tts']) expect(geminiTakesTags(id, 'gemini-3.8-flash-tts'), id).toBe(true)
    for (const id of ['', 'gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts']) expect(geminiTakesTags(id, 'gemini-2.5-flash-preview-tts'), id).toBe(false)
  })

  it('offers both 3.8 models first', () => {
    expect(VOICE_FIELD_PRESETS['tts.gemini.model'].slice(0, 2)).toEqual(['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'])
  })

  it('gives no warning and no model button on 3.8 with Audio tags on', () => {
    render(<VoiceProviderSection kind="tts" fields={gemini('gemini-3.8-flash-tts')} changedOnly={false} />)
    expect(screen.queryByText(/Gemini audio tags only work with/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /Switch to Gemini/i })).toBeNull()
  })

  it('shows the Speech tags card as active on 3.8, with its angle-bracket cues', () => {
    render(<TtsSubpage fields={gemini('gemini-3.8-flash-lite-tts')} changedOnly={false} />)
    const card = screen.getByRole('region', { name: 'Speech tags rewriter' })
    expect(card.textContent).toContain('Active')
    expect(card.textContent).toContain('<laugh>')
    expect(card.textContent).not.toContain('[laughs]')
  })

  it('keeps the square-bracket wording on 3.1', () => {
    render(<TtsSubpage fields={gemini('gemini-3.1-flash-tts-preview')} changedOnly={false} />)
    expect(screen.getByRole('region', { name: 'Speech tags rewriter' }).textContent).toContain('[laughs]')
  })

  it('counts 3.8 as active on the pipeline overview, and the texts name it', () => {
    render(<UnifiedSpeechPage fields={gemini('gemini-3.8-flash-tts')} changedOnly={false} />)
    expect(screen.getByText('3. Speech Tags LLM (Optional)').parentElement!.textContent).toContain('Active')
    const spec = TTS_PROVIDERS.find(p => p.id === 'gemini')!
    for (const text of [spec.tagline, spec.note!, auxTaskDetail('tts_audio_tags').description]) expect(text).toContain('3.8')
  })
})

describe('rev 132: OpenAI Realtime speech model', () => {
  it('is not offered to a gateway that cannot synthesize with it, and a saved id still narrows voices', () => {
    expect(VOICE_FIELD_PRESETS['tts.openai.model']).not.toContain('gpt-realtime-2.1-mini')
    useSettings.setState({ fields: [field('tts.openai.model', 'gpt-realtime-2.1-mini')] })
    render(<SettingRow field={field('tts.openai.voice', '')} />)
    fireEvent.click(screen.getByRole('button', { name: /Browse .* presets/i }))
    const voices = screen.getAllByRole('menuitem').map(el => el.textContent)
    expect(voices).toHaveLength(10)
    for (const refused of ['fable', 'nova', 'onyx']) expect(voices.some(v => v?.includes(refused)), refused).toBe(false)
  })
})
