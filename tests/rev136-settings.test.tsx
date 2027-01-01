// @vitest-environment jsdom
// Revision 136 package `settings`: Settings and notification parity findings.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ModelPicker, useModelCatalog } from '../src/renderer/chat/ModelMenus'
import { EMPTY_TURN } from '../src/renderer/chat/reduceTurn'
import { useChat } from '../src/renderer/chat/useChat'
import { VOICE_FIELD_PRESETS } from '../src/renderer/chat/voicePrefs'
import { AutoArchiveCard } from '../src/renderer/settings/AutoArchiveCard'
import { BackupSubpage, NotificationsSubpage, ProvidersSubpage, SessionsSettingsSubpage, ToolsKeysSubpage } from '../src/renderer/settings/DesktopExtraPages'
import { EmptySessionsCard } from '../src/renderer/settings/EmptySessionsCard'
import { MemoryPendingCard } from '../src/renderer/settings/MemoryPendingCard'
import { SettingRow } from '../src/renderer/settings/SettingRow'
import { useSettings } from '../src/renderer/settings/useSettings'
import { VoiceProviderSection } from '../src/renderer/settings/VoiceSettings'
import { geminiTakesTags, providerAvailability, STT_PROVIDERS } from '../src/renderer/settings/voiceProviders'
import { parseNotificationPrefs, watchNotifications } from '../src/renderer/shell/notifications'
import { OpsPulseHub } from '../src/main/opsPulse'
import {
  envPage, EXTRA_FIELDS, mergeListEdit, parseRouteList, pendingMemoryIds, pendingMemoryTarget, routeListIncomplete, type SettingField
} from '../src/shared/settings'

const field = (key: string, value: unknown, more: Partial<SettingField> = {}): SettingField => ({
  key, value, fallback: value, type: 'string', category: key.split('.')[0], description: '', known: true, changed: false, secret: false, hasValue: value !== '', ...more
})

beforeEach(() => {
  ;(window as any).gw = { request: vi.fn(async () => ({})), onEvent: () => () => {}, onStatus: () => () => {}, status: async () => ({ state: 'ready' }) }
  ;(window as any).shell = { notify: vi.fn(async () => true), copy: vi.fn(async () => true), openUrl: vi.fn(async () => {}) }
  useSettings.setState({ fields: [], writes: {}, loaded: true, loading: false, error: null, note: null, page: 'model', subpage: 'main' })
  useModelCatalog.setState({ options: null, catalog: null, priced: false, favourites: [] })
  useChat.setState({ sessionId: 'open', rows: [], turn: EMPTY_TURN, loading: false, error: null, attachments: [], queue: [] })
  localStorage.clear()
  delete document.documentElement.dataset.focus
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('A2 pending memory writes', () => {
  const items = [
    { id: 'a1b2c3d4', summary: 'Remember the tea order', target: 'memory', action: 'add', created_at: 1_800_000_000, stale: false, unpinned: true },
    { id: 'deadbeef', summary: 'Remember the vet visit', target: 'user', action: 'add', created_at: 1_800_000_100, stale: true, unpinned: false }
  ]

  it('lists, approves one, and limits Approve all to the ids shown', async () => {
    let now = 10_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const memoryPending = vi.fn(async () => ({ write_approval: true, items }))
    const memoryPendingApprove = vi.fn(async () => ({ ok: true, applied: 1, failed: [], warnings: [], remaining: 1 }))
    const memoryPendingDiscard = vi.fn(async () => ({ ok: true, discarded: 2, failed: [], remaining: 0 }))
    ;(window as any).settings = { memoryPending, memoryPendingApprove, memoryPendingDiscard }
    render(<MemoryPendingCard />)
    await waitFor(() => expect(screen.getByText('Remember the tea order')).toBeTruthy())
    fireEvent.click(screen.getAllByRole('button', { name: 'Approve' })[0])
    now += 1000
    fireEvent.click(screen.getByRole('button', { name: 'Confirm approve' }))
    await waitFor(() => expect(memoryPendingApprove).toHaveBeenCalledWith('a1b2c3d4', undefined))
    fireEvent.click(screen.getByRole('button', { name: 'Discard all' }))
    now += 1000
    fireEvent.click(screen.getByRole('button', { name: 'Confirm discard all' }))
    await waitFor(() => expect(memoryPendingDiscard).toHaveBeenCalledWith('all', ['a1b2c3d4', 'deadbeef']))
  })

  it('says when Hermes did not list the queue, and validates ids', async () => {
    ;(window as any).settings = { memoryPending: vi.fn(async () => { throw new Error('404: no route') }) }
    render(<MemoryPendingCard />)
    await waitFor(() => expect(screen.getByText(/Hermes did not list pending memory writes/)).toBeTruthy())
    expect(pendingMemoryTarget('all')).toBe('all')
    expect(pendingMemoryTarget('a1b2c3d4')).toBe('a1b2c3d4')
    expect(() => pendingMemoryTarget('../x')).toThrow()
    expect(pendingMemoryIds(['a1b2c3d4'])).toEqual(['a1b2c3d4'])
    expect(() => pendingMemoryIds(['nope'])).toThrow()
  })
})

describe('A3 custom env keys', () => {
  it('lists custom rows, adds one, and routes a custom key search to the page', async () => {
    const envSet = vi.fn(async () => ({
      STORED_CUSTOM: { is_set: true, category: 'custom', is_password: true, description: 'on disk' },
      NEW_KEY: { is_set: true, category: 'custom', is_password: true },
      TOOL_KEY: { is_set: false, category: 'tool', is_password: true }
    }))
    ;(window as any).settings = {
      envList: vi.fn(async () => ({ STORED_CUSTOM: { is_set: true, category: 'custom', is_password: true, description: 'on disk' }, TOOL_KEY: { category: 'tool' } })),
      envSet
    }
    render(<ToolsKeysSubpage subpage="custom" />)
    await waitFor(() => expect(screen.getByText('STORED_CUSTOM')).toBeTruthy())
    expect(screen.queryByText('TOOL_KEY')).toBeNull()
    const name = screen.getByLabelText('Custom key name')
    const value = screen.getByLabelText('Custom key value')
    fireEvent.change(name, { target: { value: 'NEW_KEY' } })
    fireEvent.change(value, { target: { value: 'secret-value' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add key' }))
    await waitFor(() => expect(envSet).toHaveBeenCalledWith('NEW_KEY', 'secret-value'))
    expect(envPage({ category: 'custom' })).toEqual({ page: 'keys', subpage: 'custom' })
    expect(screen.getByText('Custom Environment Variables')).toBeTruthy()
  })
})

describe('A4 CLI login accounts and F-04 unchecked sign-in', () => {
  it('lists pooled accounts, adds one via new, removes after two clicks, and shows cli_missing', async () => {
    let now = 5_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const oauthStart = vi.fn(async () => ({ ok: true }))
    const oauthAccountRemove = vi.fn(async () => ({ ok: true }))
    ;(window as any).settings = {
      oauthList: vi.fn(async () => ({
        providers: [
          { id: 'claude', name: 'Claude Code', flow: 'external', cli_login: { accounts: true }, cli_missing: 'Install the Claude Code CLI to use this provider.' },
          { id: 'broken', name: 'Broken', flow: 'device_code', status: { logged_in: false, error: 'auth.json is locked' } }
        ]
      })),
      envList: vi.fn(async () => ({})),
      customEndpointsList: vi.fn(async () => ({ endpoints: [] })),
      oauthAccounts: vi.fn(async () => ({ accounts: [{ id: 'a1', label: 'work@example.com', state: 'ready' }] })),
      oauthAccountRemove,
      oauthStart
    }
    render(<ProvidersSubpage subpage="accounts" />)
    await waitFor(() => expect(screen.getByText('work@example.com')).toBeTruthy())
    expect(screen.getByText('Install the Claude Code CLI to use this provider.')).toBeTruthy()
    expect(screen.getByText(/Hermes could not check this sign-in: auth\.json is locked/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Add account' }))
    await waitFor(() => expect(oauthStart).toHaveBeenCalledWith('claude', 'new'))
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    now += 1000
    fireEvent.click(screen.getByRole('button', { name: 'Confirm remove' }))
    await waitFor(() => expect(oauthAccountRemove).toHaveBeenCalledWith('claude', 'a1'))
  })
})

describe('A5 saved endpoint test on 1.1.2', () => {
  const setupPort = (message: string) => {
    ;(window as any).settings = {
      oauthList: vi.fn(async () => ({ providers: [] })),
      envList: vi.fn(async () => ({})),
      customEndpointsList: vi.fn(async () => ({ endpoints: [{ id: 'vllm', name: 'vLLM', base_url: 'http://box:8000/v1' }] })),
      customEndpointsValidate: vi.fn(async () => ({ ok: false, reachable: true, message }))
    }
    render(<ProvidersSubpage subpage="custom-endpoints" />)
  }

  it('does not report a false key rejection from Hermes 1.1.2 for a blank key on a saved endpoint', async () => {
    setupPort('The endpoint rejected the API key.')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getByRole('button', { name: 'Validate' }))
    await waitFor(() => expect(screen.getByText(/Hermes 1\.1\.2 cannot test with the saved key/)).toBeTruthy())
    expect(screen.queryByText('The endpoint rejected the API key.')).toBeNull()
  })

  it('keeps the real rejection from a Hermes that tested with the saved key', async () => {
    setupPort('The endpoint rejected the API key saved for this endpoint.')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getByRole('button', { name: 'Validate' }))
    await waitFor(() => expect(screen.getByText('The endpoint rejected the API key saved for this endpoint.')).toBeTruthy())
  })
})

describe('A10 and C6 notifications', () => {
  it('reads old off and per-kind preferences', () => {
    expect(parseNotificationPrefs('off')).toMatchObject({ off: true })
    expect(parseNotificationPrefs(null)).toMatchObject({ off: false, kinds: { complete: true, approval: true, error: true, input: true, job: true } })
    const parsed = parseNotificationPrefs(JSON.stringify({ off: false, kinds: { approval: false } }))
    expect(parsed.kinds.approval).toBe(false)
    expect(parsed.kinds.complete).toBe(true)
  })

  it('gates each notice kind and surfaces another conversation approval while focused', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
    let onEvent: (ev: any) => void = () => {}
    ;(window as any).gw = { request: async () => ({ jobs: [] }), onStatus: () => () => {}, onEvent: (fn: typeof onEvent) => { onEvent = fn; return () => {} } }
    const notify = vi.fn(async () => true)
    ;(window as any).shell = { notify }
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    localStorage.setItem('hermes-workstation:v1:notify', JSON.stringify({ off: false, kinds: { approval: false } }))
    const off = watchNotifications()
    vi.setSystemTime(110_000)
    onEvent({ type: 'approval.request', session_id: 'open', payload: { command: 'rm x' } })
    expect(notify).not.toHaveBeenCalled()
    onEvent({ type: 'error', session_id: 'open', payload: { message: 'boom' } })
    expect(notify).toHaveBeenCalledTimes(1)
    off()

    // focused window, approval in ANOTHER conversation
    localStorage.removeItem('hermes-workstation:v1:notify')
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    document.documentElement.dataset.focus = 'true'
    notify.mockClear()
    const off2 = watchNotifications()
    vi.setSystemTime(120_000)
    onEvent({ type: 'approval.request', session_id: 'open', payload: { command: 'rm x' } })
    expect(notify).not.toHaveBeenCalled()
    onEvent({ type: 'approval.request', session_id: 'other', payload: { command: 'rm y' } })
    expect(notify).toHaveBeenCalledTimes(1)
    onEvent({ type: 'clarify.request', session_id: 'other', payload: { question: 'which one?' } })
    expect(notify).toHaveBeenCalledTimes(2)
    off2()
  })

  it('draws a switch per kind, a master switch and a test button', async () => {
    localStorage.setItem('hermes-workstation:v1:notify', 'off')
    render(<NotificationsSubpage />)
    const master = screen.getByRole('switch', { name: 'Desktop notifications' })
    expect(master.getAttribute('aria-checked')).toBe('false')
    for (const name of ['Reply finished', 'Approval needed', 'Turn failed', 'Question waiting', 'Scheduled job finished']) {
      expect(screen.getByRole('switch', { name })).toBeTruthy()
    }
    fireEvent.click(master)
    expect(JSON.parse(localStorage.getItem('hermes-workstation:v1:notify')!)).toMatchObject({ off: false })
    fireEvent.click(screen.getByRole('switch', { name: 'Approval needed' }))
    expect(JSON.parse(localStorage.getItem('hermes-workstation:v1:notify')!).kinds.approval).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Send test notification' }))
    await waitFor(() => expect((window as any).shell.notify).toHaveBeenCalled())
  })
})

describe('A11 and F-03 voice presets, Gemini default and tag logic', () => {
  it('offers Desktop live voice presets and no model 1.1.2 cannot speak with', () => {
    expect(VOICE_FIELD_PRESETS['voice.gpt_live.model']).toEqual(['gpt-live-1.2', 'gpt-live-1.1', 'gpt-live-1'])
    expect(VOICE_FIELD_PRESETS['voice.grok_live.voice']).toEqual(['eve', 'ara', 'rex', 'sal', 'leo'])
    expect(VOICE_FIELD_PRESETS['voice.gemini_live.model']).toContain('gemini-3.8-live')
    expect(VOICE_FIELD_PRESETS['voice.gemini_live.voice'].length).toBe(30)
    expect(VOICE_FIELD_PRESETS['voice.elevenlabs_live.model']).toEqual(['eleven_realtime_v1_mini', 'eleven_realtime_v1_max'])
    expect(VOICE_FIELD_PRESETS['tts.openai.model']).not.toContain('gpt-realtime-2.1-mini')
    expect(VOICE_FIELD_PRESETS['stt.local.model'][0]).toBe('base') // Hermes's own default
  })

  it('judges an unset Gemini model by the schema default, never a newer constant', () => {
    expect(geminiTakesTags('', 'gemini-2.5-flash-preview-tts')).toBe(false)
    expect(geminiTakesTags('', 'gemini-3.8-flash-tts')).toBe(true)
    expect(geminiTakesTags('gemini-3.1-flash-tts-preview', 'gemini-2.5-flash-preview-tts')).toBe(true)
  })

  it('hides the 3.8 switch on a schema that does not offer 3.8 and keeps it on one that does', () => {
    const fields = (fallback: string) => [
      field('tts.provider', 'gemini', { type: 'select' }),
      field('tts.gemini.model', 'gemini-2.5-flash-preview-tts', { fallback }),
      field('tts.gemini.audio_tags', true, { type: 'boolean' })
    ]
    const v112 = render(<VoiceProviderSection kind="tts" fields={fields('gemini-2.5-flash-preview-tts')} changedOnly={false} />)
    expect(screen.getByText(/does not offer a Gemini 3\.8 model/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Switch to Gemini/ })).toBeNull()
    v112.unmount()
    render(<VoiceProviderSection kind="tts" fields={fields('gemini-3.8-flash-tts')} changedOnly={false} />)
    expect(screen.getByRole('button', { name: 'Switch to Gemini 3.8 TTS' })).toBeTruthy()
  })

  it('filters 3.8 Gemini presets on an older schema while a saved 3.8 value stays in the box', () => {
    useSettings.setState({ fields: [{ ...field('tts.gemini.model', 'gemini-2.5-flash-preview-tts', { fallback: 'gemini-2.5-flash-preview-tts' }) }] })
    render(<SettingRow field={field('tts.gemini.model', 'gemini-2.5-flash-preview-tts', { fallback: 'gemini-2.5-flash-preview-tts' })} />)
    fireEvent.click(screen.getByRole('button', { name: /Browse .* presets/i }))
    const items = screen.getAllByRole('menuitem').map(el => el.textContent ?? '')
    expect(items.some(t => t.includes('gemini-3.1-flash-tts-preview'))).toBe(true)
    expect(items.some(t => t.includes('gemini-3.8-flash-tts'))).toBe(false)
    cleanup()
    useSettings.setState({ fields: [{ ...field('tts.gemini.model', 'gemini-3.8-flash-tts', { fallback: 'gemini-2.5-flash-preview-tts' }) }] })
    render(<SettingRow field={field('tts.gemini.model', 'gemini-3.8-flash-tts', { fallback: 'gemini-2.5-flash-preview-tts' })} />)
    expect(screen.getByDisplayValue('gemini-3.8-flash-tts')).toBeTruthy()
  })
})

describe('A12 backup save a copy', () => {
  it('offers Save a copy after a snapshot succeeds and reports where it went', async () => {
    vi.useFakeTimers()
    const backupDownload = vi.fn(async () => 'D:\\copies\\hermes-backup.zip')
    ;(window as any).ops = { snapshotBackup: vi.fn(async () => ({ archive: 'C:\\b\\hermes-backup.zip' })), backupDownload }
    ;(window as any).capabilities = { actionStatus: vi.fn(async () => ({ running: false, exit_code: 0 })) }
    render(<BackupSubpage onExport={() => {}} onImport={() => {}} />)
    expect(screen.queryByRole('button', { name: 'Save a copy' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Create snapshot' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(1100) })
    const save = screen.getByRole('button', { name: 'Save a copy' })
    fireEvent.click(save)
    await act(async () => { await Promise.resolve() })
    expect(backupDownload).toHaveBeenCalledWith('C:\\b\\hermes-backup.zip')
    expect(screen.getByText(/Copy saved to D:\\copies\\hermes-backup\.zip/)).toBeTruthy()
  })
})

describe('A13 auto-archive controls', () => {
  it('writes the switch and the period through settings:set', async () => {
    const fields = [
      field('sessions.auto_archive', false, { type: 'boolean' }),
      field('sessions.auto_archive_days', 3, { type: 'number' })
    ]
    const set = vi.fn(async () => ({ fields }))
    ;(window as any).settings = { set }
    render(<AutoArchiveCard fields={fields} />)
    fireEvent.click(screen.getByRole('switch', { name: 'Auto-archive idle sessions' }))
    await waitFor(() => expect(set).toHaveBeenCalledWith('sessions.auto_archive', true))
    cleanup()
    set.mockClear()
    render(<AutoArchiveCard fields={[field('sessions.auto_archive', true, { type: 'boolean' }), field('sessions.auto_archive_days', 3, { type: 'number' })]} />)
    fireEvent.change(screen.getByLabelText('Idle days before archiving'), { target: { value: '7' } })
    await waitFor(() => expect(set).toHaveBeenCalledWith('sessions.auto_archive_days', 7))
    cleanup()
    // on the Sessions page the card sits on the Archived subpage
    ;(window as any).settings.archivedSessions = vi.fn(async () => ({ sessions: [], total: 0 }))
    render(<SessionsSettingsSubpage subpage="archived" fields={[field('sessions.auto_archive', false, { type: 'boolean' }), field('sessions.auto_archive_days', 3, { type: 'number' })]} />)
    expect(screen.getByRole('region', { name: 'Auto-archive old sessions' })).toBeTruthy()
  })
})

describe('E08 delete empty conversations', () => {
  it('reads the count, deletes after two clicks, rereads the count, and says how many went', async () => {
    let now = 20_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    ;(window as any).gw.request = vi.fn(async (method: string) => method === 'session.list' ? { sessions: [] } : {})
    let countNow = 2
    const sessionsEmptyCount = vi.fn(async () => ({ count: countNow }))
    const sessionsEmptyDelete = vi.fn(async () => { countNow = 0; return { ok: true, deleted: 2 } })
    ;(window as any).settings = { sessionsEmptyCount, sessionsEmptyDelete }
    render(<EmptySessionsCard />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete empty conversations (2)' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Delete empty conversations (2)' }))
    now += 1000
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete (2)' }))
    await waitFor(() => expect(sessionsEmptyDelete).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByText('Deleted 2 empty conversations.')).toBeTruthy())
    expect(sessionsEmptyCount).toHaveBeenCalledTimes(2)
    expect((screen.getByRole('button', { name: 'Delete empty conversations (0)' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows the reason and no button when the count fails', async () => {
    ;(window as any).settings = { sessionsEmptyCount: vi.fn(async () => { throw new Error('500: the session store is locked') }) }
    render(<EmptySessionsCard />)
    await waitFor(() => expect(screen.getByText(/Could not count empty conversations: 500: the session store is locked/)).toBeTruthy())
    expect(screen.queryByRole('button', { name: /Delete empty conversations/ })).toBeNull()
  })
})

describe('H10 list writes merge with grants made elsewhere', () => {
  it('keeps what the box holds, in its order, and adds only what came in meanwhile', () => {
    expect(mergeListEdit(['a', 'b'], ['a', 'c'], ['a', 'b', 'granted'])).toEqual(['a', 'c', 'granted'])
    expect(mergeListEdit([], ['x'], ['granted'])).toEqual(['x', 'granted'])
    expect(mergeListEdit(['a', 'b'], ['b', 'a'], ['a', 'b'])).toEqual(['b', 'a'])
    expect(mergeListEdit(['a', 'b'], ['a', 'b', 'c'], undefined)).toEqual(['a', 'b', 'c'])
  })
  it('leaves routes as the box has them: a removed or moved one, or one whose key the window never saw, does not come back', () => {
    const [one, two] = [{ provider: 'p', model: 'one' }, { provider: 'p', model: 'two' }]
    expect(mergeListEdit([one, two], [two, one], [one, two])).toEqual([two, one])
    expect(mergeListEdit([one, two], [one], [one, { ...two, api_key: 'k' }])).toEqual([one])
  })
})

describe('H11 fallback model of spaces only', () => {
  it('trims entries, flags an empty model, and blocks Save until it has one', () => {
    const parsed = parseRouteList([{ provider: ' openrouter ', model: '   gpt-x  ' }, { provider: 'nous', model: '   ' }])
    expect(parsed?.[0]).toMatchObject({ provider: 'openrouter', model: 'gpt-x' })
    expect(parsed?.[1].model).toBe('')
    expect(routeListIncomplete(parsed)).toBe(true)
    useSettings.setState({ fields: [], writes: {}, set: vi.fn() as never })
    useModelCatalog.setState({ options: { model: 'm/one', provider: 'openrouter', providers: [{ slug: 'openrouter', name: 'OpenRouter', models: ['m/one'] }] }, catalog: { models: [], policy: [] } as never })
    render(<SettingRow field={field('fallback_providers', [], { type: 'list', fallback: [], known: true })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add fallback' }))
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Every fallback route needs a model')).toBeTruthy()
  })
})

describe('H16 Refresh models in the shared picker', () => {
  it('asks for a refresh and reports the result without closing the menu', async () => {
    const request = vi.fn(async (method: string, _params?: Record<string, unknown>) => method === 'model.options'
      ? { providers: [{ slug: 'openrouter', name: 'OpenRouter', models: ['a/one', 'a/two'] }], model: 'a/one', provider: 'openrouter' }
      : {})
    ;(window as any).gw.request = request
    ;(window as any).shell.modelCatalog = vi.fn(async () => ({ models: [], policy: [] }))
    render(<ModelPicker value="a/one" providerSlug="openrouter" onSelect={() => {}} title="Pick a model" />)
    fireEvent.click(screen.getByRole('button', { name: 'Pick a model' }))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh models' }))
    await waitFor(() => expect(screen.getByText('Models refreshed: 2 listed.')).toBeTruthy())
    expect(request.mock.calls.some(([method, params]) => method === 'model.options' && (params as any)?.refresh === true)).toBe(true)
  })
})

describe('I1 local STT wording and readiness', () => {
  it('calls the engine local on-device, and says when faster-whisper is not installed', () => {
    const local = STT_PROVIDERS.find(p => p.id === 'local')!
    expect(local.name).toBe('Local (on-device)')
    expect(local.tagline).not.toMatch(/tinyasr/i) // an optional plugin, never Hermes's default
    const avail = providerAvailability(local, {}, { localPackages: { faster_whisper: false }, cudaDevices: 0, checked: true }, 'stt')
    expect(avail.kind).toBe('not-installed')
    expect(EXTRA_FIELDS['stt.provider'].description).not.toContain('Local Whisper')
  })

  it('does not call TinyASR slow at 900 ms, only a Whisper model is held to 550 ms', () => {
    const hub = new OpsPulseHub()
    hub.setSttModel('tinyasr')
    hub.recordVoice({ ok: true, provider: 'local', lastTranscribeMs: 900 })
    expect(hub.snapshot().voice?.slowCpuFallback).toBe(false)
    hub.recordVoice({ ok: true, provider: 'local', lastTranscribeMs: 3500 })
    expect(hub.snapshot().voice?.slowCpuFallback).toBe(true)
    hub.setSttModel('base')
    hub.recordVoice({ ok: true, provider: 'local', lastTranscribeMs: 900 })
    expect(hub.snapshot().voice?.slowCpuFallback).toBe(true)
  })
})
