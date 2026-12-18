// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fetched = vi.fn(async (_path: string, _opts?: unknown): Promise<unknown> => ({}))
vi.mock('../src/main/hermesHttp', () => ({ hermesFetchJson: (path: string, opts?: unknown) => fetched(path, opts) }))
vi.mock('electron', () => ({ app: {} }))
// The local package probe never spawns Hermes's Python here: it fails, so only the gateway's answers are under test.
vi.mock('node:child_process', async importOriginal => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile: (...args: unknown[]) => (args[args.length - 1] as (e: Error) => void)(new Error('no python in tests'))
}))

import { registerSettingsIpc } from '../src/main/settings'
import { explain } from '../src/shared/help'
import { buildFields, EXTRA_FIELDS, type SettingField, writableKey } from '../src/shared/settings'
import { GatewayVoiceSection, VoiceProviderSection } from '../src/renderer/settings/VoiceSettings'
import { useSettings } from '../src/renderer/settings/useSettings'
import { desktopCallSummary, providerAvailability, STT_PROVIDERS, TTS_PROVIDERS, type VoiceEngineStatus } from '../src/renderer/settings/voiceProviders'

const spec = (list: typeof STT_PROVIDERS, id: string) => list.find(p => p.id === id)!

function field(key: string, value: unknown, type: SettingField['type'] = 'string', extra: Partial<SettingField> = {}): SettingField {
  return { key, value, fallback: value, type, category: key.split('.')[0], description: '', known: true, changed: false, secret: false, hasValue: value !== '' && value !== null, ...extra }
}

const ROWS: VoiceEngineStatus = {
  checked: true, cudaDevices: 0, localPackages: { faster_whisper: true },
  stt: { auto: 'nous', rows: { local: { status: 'needs_setup' }, nous: { status: 'ready' }, gemini: { status: 'needs_keys' }, xai: { status: 'ready' } } },
  tts: { rows: { edge: { status: 'ready' }, nous: { status: 'needs_auth', notEntitled: true } } }
}

describe('rev 81 settings: voice readiness from Hermes rows', () => {
  it('reads sign-ins, Nous entitlement and installs from Hermes; a saved fallback key still counts; no rows keeps the old checks', () => {
    expect(providerAvailability(spec(STT_PROVIDERS, 'nous'), {}, ROWS, 'stt')).toEqual({ kind: 'ready', label: 'Ready · Nous' })
    expect(providerAvailability(spec(TTS_PROVIDERS, 'nous'), {}, ROWS, 'tts')).toEqual({ kind: 'needs-auth', label: 'Not in your plan' })
    // xAI signed in by OAuth: no XAI_API_KEY, still ready.
    expect(providerAvailability(spec(STT_PROVIDERS, 'xai'), {}, ROWS, 'stt').kind).toBe('ready')
    // Hermes's Gemini row names GEMINI_API_KEY only; the runtime also takes GOOGLE_API_KEY.
    expect(providerAvailability(spec(STT_PROVIDERS, 'gemini'), {}, ROWS, 'stt')).toEqual({ kind: 'needs-key', label: 'Needs API key' })
    expect(providerAvailability(spec(STT_PROVIDERS, 'gemini'), { GOOGLE_API_KEY: { is_set: true } }, ROWS, 'stt').kind).toBe('ready')
    expect(providerAvailability(spec(STT_PROVIDERS, 'local'), {}, ROWS, 'stt')).toEqual({ kind: 'not-installed', label: 'Not installed' })
    // The same id under the other kind is not read from these rows.
    expect(providerAvailability(spec(STT_PROVIDERS, 'local'), {}, ROWS)).toEqual({ kind: 'ready', label: 'Local · Ready' })
    expect(providerAvailability(spec(STT_PROVIDERS, 'nous'), {}, undefined, 'stt')).toEqual({ kind: 'unknown', label: 'Nous sign-in' })
  })

  it('the Nous and Gemini rows write the values Hermes reads', () => {
    expect(spec(STT_PROVIDERS, 'nous')).toMatchObject({ mode: 'managed', section: 'openai', envKeys: [] })
    expect(spec(TTS_PROVIDERS, 'nous')).toMatchObject({ mode: 'managed', section: 'openai', envKeys: [] })
    expect(spec(STT_PROVIDERS, 'gemini').envKeys.map(k => k.name)).toEqual(['GEMINI_API_KEY', 'GOOGLE_API_KEY'])
  })

  it('names what native Desktop calls start, and never claims Workstation goes live', () => {
    const live = (mode: string, available: boolean) => ({ selected: 'auto', mode, available, engines: {} })
    expect(desktopCallSummary(live('chained', false))).toMatch(/Voice Chat \(chained, not live\)/)
    expect(desktopCallSummary(live('gemini-live', true))).toBe('Native Desktop calls use Gemini Live live voice.')
    expect(desktopCallSummary(live('gpt-live', false))).toMatch(/GPT-Live, which is not ready, so its calls use Voice Chat/)
  })
})

describe('rev 81 settings: config fields and words', () => {
  it('an unset stt.provider is automatic, still writable, and offers nous and gemini', () => {
    const fields = buildFields({}, { stt: { enabled: true } }, { stt: { language: 'en' } })
    const stt = fields.find(f => f.key === 'stt.provider')!
    expect(stt).toMatchObject({ known: true, hasValue: false, value: null, changed: false })
    expect(stt.options).toEqual(expect.arrayContaining(['nous', 'gemini']))
    expect(writableKey('stt.provider', fields)).toBe(true)
    expect(EXTRA_FIELDS['stt.gemini.base_url']).toMatchObject({ type: 'string', category: 'stt' })
    expect(fields.find(f => f.key === 'stt.gemini.base_url')?.secret).toBe(false)
  })

  it('the call engine and client_direct say they set native Desktop only', () => {
    expect(explain('voice.voice_chat_mode')).toMatchObject({ label: 'Native Desktop call engine' })
    expect(explain('voice.voice_chat_mode').text).toMatch(/Workstation's own voice chat is always chained/)
    expect(explain('voice.client_direct').text).toMatch(/^Native Desktop only/)
    // Native Desktop's labels still win where Workstation adds none.
    expect(explain('voice.gemini_live.model').label).toBe('Gemini Live Model')
  })
})

describe('rev 81 settings: Voice pages', () => {
  const setMock = vi.fn().mockResolvedValue(undefined)
  const setPageMock = vi.fn()
  const voiceEngines = vi.fn()

  beforeEach(() => {
    setMock.mockClear(); setPageMock.mockClear(); voiceEngines.mockReset()
    Object.defineProperty(window, 'settings', { configurable: true, value: { envList: vi.fn().mockResolvedValue({}), envSet: vi.fn(), envDelete: vi.fn(), voiceEngines } })
    Object.defineProperty(window, 'shell', { configurable: true, value: { openUrl: vi.fn() } })
  })
  afterEach(() => cleanup())

  const sttFields = (provider: unknown) => [
    field('stt.provider', provider, 'select', { changed: provider !== null, fallback: null, options: ['local', 'nous', 'gemini'] }),
    field('stt.enabled', true, 'boolean'),
    field('stt.language', 'en'),
    field('voice.streaming_stt', 'auto'),
    field('stt.streaming', false, 'boolean'),
    field('stt.local.model', 'turbo'),
    field('stt.openai.model', 'whisper-1'),
    field('stt.openai.base_url', ''),
    field('stt.gemini.model', 'gemini-transcribe-1', 'select', { options: ['gemini-transcribe-1'] }),
    field('stt.gemini.mode', 'verbatim', 'select', { options: ['verbatim', 'smart'] })
  ]

  it('never tells a user that automatic microphone audio stays local while checking', () => {
    const fields = sttFields(null)
    useSettings.setState({ fields, writes: {}, set: setMock as never })
    render(<VoiceProviderSection kind="stt" fields={fields} changedOnly={false} onEnvUpdate={vi.fn()} />)
    expect(screen.getByText('Checking speech providers…')).toBeTruthy()
    expect(document.querySelector('[data-setting="stt.local.model"]')).toBeNull()
    expect(screen.queryByText(/runs locally on this workstation/)).toBeNull()
  })

  it('automatic STT shows what Hermes runs now and that pick\'s settings; picking a provider stores it', () => {
    const fields = sttFields(null)
    useSettings.setState({ fields, writes: {}, set: setMock as never })
    render(<VoiceProviderSection kind="stt" fields={fields} changedOnly={false} engines={ROWS} />)

    expect(screen.getAllByText('Automatic · Nous Subscription').length).toBeGreaterThan(0)
    expect(screen.getByText(/An API key alone never selects a paid service/)).toBeTruthy()
    fireEvent.click(document.querySelector('[data-setting="voice.streaming_stt"] [aria-haspopup="listbox"]')!)
    fireEvent.click(screen.getByRole('option', { name: 'on' }))
    expect(setMock).toHaveBeenCalledWith('voice.streaming_stt', 'on')
    expect(document.querySelector('[data-setting="stt.streaming"]')).toBeTruthy()
    // The managed row rides the OpenAI section; its endpoint is fixed, so no base_url row.
    expect(document.querySelector('[data-setting="stt.openai.model"]')).toBeTruthy()
    expect(document.querySelector('[data-setting="stt.local.model"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Advanced Nous Subscription/i }))
    expect(document.querySelector('[data-setting="stt.openai.base_url"]')).toBeNull()

    fireEvent.click(screen.getByLabelText('Speech-to-text provider'))
    fireEvent.click(screen.getByRole('option', { name: /Google Gemini/i }))
    expect(setMock).toHaveBeenCalledWith('stt.provider', 'gemini')
  })

  it('automatic STT with nothing ready points at Local Whisper\'s install, never at a paid key', () => {
    const fields = sttFields(null)
    useSettings.setState({ fields, writes: {}, set: setMock as never })
    render(<VoiceProviderSection kind="stt" fields={fields} changedOnly={false} engines={{ ...ROWS, stt: { ...ROWS.stt!, auto: 'none' } }} />)
    expect(screen.getAllByText('Automatic · nothing ready').length).toBeGreaterThan(0)
    expect(screen.getByText(/is not installed in Hermes yet/)).toBeTruthy()
  })

  it('explicit Gemini STT shows its model and mode, its key bar, and resets back to Automatic', () => {
    const fields = sttFields('gemini')
    useSettings.setState({ fields, writes: {}, set: setMock as never })
    render(<VoiceProviderSection kind="stt" fields={fields} changedOnly={false} env={{ GEMINI_API_KEY: { is_set: false } }} engines={ROWS} onEnvUpdate={vi.fn()} />)
    expect(document.querySelector('[data-setting="stt.gemini.model"]')).toBeTruthy()
    expect(screen.getByLabelText('GEMINI_API_KEY')).toBeTruthy()
    expect(screen.getByText('Default: Automatic')).toBeTruthy()
    expect(screen.queryByText(/^Automatic ·/)).toBeNull()
  })

  it('a Nous TTS pick outside the plan says so and opens Providers → Accounts', () => {
    const fields = [field('tts.provider', 'nous', 'select', { options: ['edge', 'openai'] }), field('tts.openai.model', 'gpt-4o-mini-tts'), field('tts.openai.voice', 'alloy')]
    useSettings.setState({ fields, writes: {}, set: setMock as never, setPage: setPageMock as never })
    render(<VoiceProviderSection kind="tts" fields={fields} changedOnly={false} engines={ROWS} />)
    expect(screen.getByText(/is not included in your Nous plan/)).toBeTruthy()
    expect(document.querySelector('[data-setting="tts.openai.voice"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open Accounts' }))
    expect(setPageMock).toHaveBeenCalledWith('providers', 'accounts')
  })

  const liveFields = (mode: string) => [
    field('voice.voice_chat_mode', mode, 'select', { options: ['auto', 'chained', 'gpt-live', 'grok-live', 'gemini-live', 'elevenlabs-live'] }),
    field('voice.greeting', true, 'boolean'),
    field('voice.gpt_live.voice', 'cedar'),
    field('voice.gemini_live.model', 'gemini-3.8-live'),
    field('voice.gemini_live.voice', 'Kore')
  ]

  it('Auto shows only the live engine Hermes resolved for native Desktop, and says Workstation stays chained', async () => {
    voiceEngines.mockResolvedValue({ ...ROWS, live: { selected: 'auto', mode: 'gemini-live', available: true, engines: { 'gpt-live': { available: false, reason: 'no key' }, 'gemini-live': { available: true } } } })
    const fields = liveFields('auto')
    useSettings.setState({ fields, writes: {}, set: setMock as never })
    render(<GatewayVoiceSection fields={fields} changedOnly={false} />)
    expect(screen.getByText(/Workstation voice chat always runs chained/)).toBeTruthy()
    await waitFor(() => expect(document.querySelector('[data-setting="voice.gemini_live.model"]')).toBeTruthy())
    expect(document.querySelector('[data-setting="voice.greeting"]')).toBeTruthy()
    expect(document.querySelector('[data-setting="voice.gpt_live.voice"]')).toBeNull()
    expect(screen.getByText(/Native Desktop calls use Gemini Live live voice/)).toBeTruthy()
    expect(screen.getByText('GPT-Live · Not set up').getAttribute('title')).toBe('no key')
  })

  it('chained shows no live-engine settings', async () => {
    voiceEngines.mockResolvedValue({ ...ROWS, live: { selected: 'chained', mode: 'chained', available: false, engines: {} } })
    const fields = liveFields('chained')
    useSettings.setState({ fields, writes: {}, set: setMock as never })
    render(<GatewayVoiceSection fields={fields} changedOnly={false} />)
    await waitFor(() => expect(screen.getByText(/Voice Chat \(chained, not live\)/)).toBeTruthy())
    expect(document.querySelector('[data-setting="voice.greeting"]')).toBeNull()
    expect(document.querySelector('[data-setting="voice.gemini_live.model"]')).toBeNull()
  })
})

describe('rev 81 settings: main reads voice readiness from Hermes', () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const webContents = {}
  const event = { sender: webContents }
  process.env.HERMES_HOME = 'Z:/no-hermes-here'
  registerSettingsIpc({ handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn) } as never, { request: async () => ({}) }, () => ({ isDestroyed: () => false, webContents }) as never)

  it('settings:voice-engines keys rows by the value stt/tts.provider takes and passes statuses only', async () => {
    fetched.mockImplementation(async (path: string) => {
      if (path === '/api/tools/toolsets/stt/config') {
        return {
          stt_auto_provider: 'local',
          providers: [
            { name: 'Local Whisper', stt_provider: 'local', status: 'ready', env_vars: [] },
            { name: 'Nous Subscription', stt_provider: 'openai', managed_nous_feature: 'stt', status: 'needs_auth', auth_detail: 'signed_out' },
            { name: 'OpenAI', stt_provider: 'openai', status: 'needs_keys', env_vars: [{ key: 'VOICE_TOOLS_OPENAI_KEY', is_set: false }] },
            { name: 'Google Gemini', stt_provider: 'gemini', status: 'ready' }
          ]
        }
      }
      if (path === '/api/tools/toolsets/tts/config') return { providers: [{ name: 'Nous Subscription', tts_provider: 'openai', managed_nous_feature: 'tts', status: 'needs_auth', auth_detail: 'not_entitled' }] }
      if (path === '/api/audio/voice-live/status') return { ok: true, selected: 'auto', mode: 'chained', available: false, greeting: true, engines: { 'gpt-live': { available: false, reason: 'no key', credentials: { api_key: false }, source: null } } }
      return {}
    })
    const out = await handlers.get('settings:voice-engines')!(event, false) as VoiceEngineStatus
    expect(out.checked).toBe(false)
    expect(out.stt).toEqual({ auto: 'local', rows: { local: { status: 'ready' }, nous: { status: 'needs_auth' }, openai: { status: 'needs_keys' }, gemini: { status: 'ready' } } })
    expect(out.tts).toEqual({ rows: { nous: { status: 'needs_auth', notEntitled: true } } })
    expect(out.live).toEqual({ selected: 'auto', mode: 'chained', available: false, engines: { 'gpt-live': { available: false, reason: 'no key' } } })
  })

  it('a gateway that does not answer leaves the readiness parts out', async () => {
    fetched.mockImplementation(async () => { throw new Error('401: no ticket') })
    const out = await handlers.get('settings:voice-engines')!(event, false) as VoiceEngineStatus
    expect(out).toEqual({ localPackages: {}, cudaDevices: 0, checked: false })
  })
})