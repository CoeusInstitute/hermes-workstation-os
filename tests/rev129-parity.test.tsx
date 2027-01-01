// @vitest-environment jsdom
// Small parity items against Hermes fe37c106ab: Undo a schedule saved without a card, an app call that may have run,
// the sub-agent count line, a plugin's installed commit, the real-profile pickers and the last prompt-cache miss.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fetched = vi.fn(async (_path: string, _opts?: unknown): Promise<unknown> => ({}))
vi.mock('../src/main/hermesHttp', () => ({ hermesFetchJson: (path: string, opts?: unknown) => fetched(path, opts) }))
vi.mock('electron', () => ({ app: {} }))

import { registerOpsIpc } from '../src/main/ops'
import { registerSettingsIpc } from '../src/main/settings'
import { EMPTY_TURN, reduceTurn, type SubRow, type TurnState } from '../src/renderer/chat/reduceTurn'
import { Transcript } from '../src/renderer/chat/Transcript'
import { stepsToRows } from '../src/renderer/chat/transcriptLogic'
import { clearSessionTabCache, useChat } from '../src/renderer/chat/useChat'
import { StatusBlock } from '../src/renderer/context/StatusBlock'
import { useStatusPanel } from '../src/renderer/context/statusPanel'
import { subSummary } from '../src/renderer/context/subs'
import { CapabilitiesTab } from '../src/renderer/plugins/CapabilitiesTab'
import { resetInstancesStore, useInstances } from '../src/renderer/sessions/useInstances'
import { SettingRow } from '../src/renderer/settings/SettingRow'
import { useSettings } from '../src/renderer/settings/useSettings'
import { StatusBar } from '../src/renderer/shell/StatusBar'
import type { SettingField } from '../src/shared/settings'

const w = window as unknown as Record<string, any>
const JOB = '0a1b2c3d4e5f'
const saved = (id: string, name = 'Water plants') => JSON.stringify({ success: true, job_id: id, name, saved_without_card: { job_id: id } })

/** A turn that ran these tool calls, as the gateway's events build it. */
function ran(calls: Array<{ name: string; result?: unknown; args?: unknown; is_error?: boolean }>): TurnState {
  let turn = reduceTurn(EMPTY_TURN, { type: 'message.start' } as any)
  calls.forEach((c, i) => {
    turn = reduceTurn(turn, { type: 'tool.start', payload: { tool_id: `t${i}`, name: c.name, args: c.args } } as any)
    turn = reduceTurn(turn, { type: 'tool.complete', payload: { tool_id: `t${i}`, name: c.name, args: c.args, result: c.result, is_error: c.is_error } } as any)
  })
  return turn
}

beforeEach(() => {
  fetched.mockReset()
  fetched.mockImplementation(async () => ({}))
  clearSessionTabCache()
  resetInstancesStore()
  useChat.setState({ sessionId: 's1', rows: [], turn: EMPTY_TURN, loading: false, error: null, attachments: [], queue: [], cost: null })
  w.gw = { request: vi.fn(async () => ({})), onEvent: () => () => {}, onStatus: () => () => {}, status: async () => ({ state: 'ready' }) }
  w.shell = { copy: vi.fn(async () => true), openUrl: vi.fn(), isFocused: vi.fn(async () => true), onFocus: vi.fn(() => () => {}) }
  w.voice = { status: vi.fn(async () => ({ available: false })), onEvent: () => () => {} }
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('a schedule Hermes saved without a card can be undone', () => {
  it('is read from the cron tool\'s own saved_without_card field, never from words in a result', () => {
    expect(ran([{ name: 'cronjob_manage', result: saved(JOB) }]).tools[0].saved).toEqual({ jobId: JOB, name: 'Water plants' })
    expect(ran([{ name: 'cronjob_manage', result: JSON.parse(saved(JOB)) }]).tools[0].saved).toEqual({ jobId: JOB, name: 'Water plants' })
    expect(ran([{ name: 'web_extract', result: saved(JOB) }]).tools[0].saved).toBeUndefined()
    expect(ran([{ name: 'cronjob_manage', result: JSON.stringify({ success: true, jobs: [], note: `Undo: /cron remove ${JOB}` }) }]).tools[0].saved).toBeUndefined()
    expect(ran([{ name: 'cronjob_manage', result: saved('../../etc') }]).tools[0].saved).toBeUndefined()
    const turn = ran([{ name: 'cronjob_manage', result: saved(JOB) }])
    expect(stepsToRows(turn.steps, turn.tools).find(r => r.role === 'tool')?.saved).toEqual({ jobId: JOB, name: 'Water plants' })
  })

  it('main removes it on the job route and names the chat, so Hermes is told', async () => {
    const handlers = new Map<string, (...args: unknown[]) => any>()
    const webContents = { send: vi.fn() }
    registerOpsIpc({ handle: (c: string, fn: (...a: unknown[]) => unknown) => handlers.set(c, fn) } as never, () => ({ isDestroyed: () => false, webContents }) as never, { request: vi.fn() })
    const undo = (...args: unknown[]) => handlers.get('cron:undo')!({ sender: webContents }, ...args)

    await expect(undo(JOB, 'local-ab12')).resolves.toBe(true)
    expect(fetched.mock.calls[0][0]).toBe(`/api/cron/jobs/${JOB}?profile=default&undo_session=local-ab12`)
    expect((fetched.mock.calls[0][1] as { method: string }).method).toBe('DELETE')
    fetched.mockRejectedValueOnce(new Error('404: Job not found')) // removed meanwhile: it is gone, which is what Undo asks
    await expect(undo(JOB, 's1')).resolves.toBe(true)
    fetched.mockRejectedValueOnce(new Error('500: no'))
    await expect(undo(JOB, 's1')).rejects.toThrow('500')
    fetched.mockClear()
    await expect(undo('../x', 's1')).rejects.toThrow('not a job id')
    await expect(undo(JOB, '')).rejects.toThrow('not a conversation')
    await expect(handlers.get('cron:undo')!({ sender: {} }, JOB, 's1')).rejects.toThrow()
    expect(fetched).not.toHaveBeenCalled()
  })

  it('offers Undo outside the folded tree, and removes only on the second click', async () => {
    let now = 50_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const cronUndo = vi.fn(async () => true)
    w.ops = { cronUndo }
    const id = 'aaaaaa000001'
    useChat.setState({ turn: ran([{ name: 'read_file' }, { name: 'read_file' }, { name: 'cronjob_manage', result: saved(id) }]) })
    render(<Transcript />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Undo' })) })
    expect(cronUndo).not.toHaveBeenCalled()
    now += 1000
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove this schedule?' })) })
    expect(cronUndo).toHaveBeenCalledWith(id, 's1')
    expect(document.querySelector(`[data-saved-job="${id}"]`)?.textContent).toContain('Removed')
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('stays on the rows kept after the turn, and is not offered for another machine\'s conversation', () => {
    w.ops = { cronUndo: vi.fn() }
    const turn = ran([{ name: 'cronjob_manage', result: saved('aaaaaa000002') }])
    useChat.setState({ rows: stepsToRows(turn.steps, turn.tools) })
    render(<Transcript />)
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
    act(() => { useInstances.setState({ activeId: 'cloud:abc' }) })
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })
})

describe('an app call that may have run is not a plain failure', () => {
  const unknown = { code: 'OUTCOME_UNKNOWN', message: 'STOPPED: this call was sent.' }
  it('reads the one code Hermes sends for it, direct or in a tool_call batch', () => {
    expect(ran([{ name: 'connectors__gmail__SEND', result: JSON.stringify({ error: unknown }), is_error: true }]).tools[0].unsure).toBe(true)
    expect(ran([{ name: 'tool_call', result: JSON.stringify({ results: [{ index: 0, name: 'connectors__gmail__SEND', response: {} }, { index: 1, name: 'connectors__slack__POST', error: unknown }] }) }]).tools[0].unsure).toBe(true)
    expect(ran([{ name: 'connectors__gmail__SEND', result: JSON.stringify({ error: { code: 'TOOL_NOT_ALLOWED' } }) }]).tools[0].unsure).toBeUndefined()
    expect(ran([{ name: 'web_extract', result: JSON.stringify({ error: unknown }) }]).tools[0].unsure).toBeUndefined()
  })

  it('says so on the row and on the folded line, also after the turn', () => {
    const turn = ran([{ name: 'read_file' }, { name: 'read_file' }, { name: 'connectors__gmail__SEND', result: JSON.stringify({ error: unknown }), is_error: true }])
    useChat.setState({ rows: stepsToRows(turn.steps, turn.tools) })
    const { container } = render(<Transcript />)
    expect(container.querySelector('[data-process]')?.textContent).toContain('1 may have run')
    fireEvent.click(container.querySelector('[data-process] button')!)
    expect(container.textContent).toContain('May have run: check before retrying')
  })
})

describe('sub-agents say how many are done', () => {
  const sub = (id: string, status: string): SubRow => ({ id, index: Number(id), goal: `g${id}`, status, log: [] })
  it('counts done, running and waiting, and says nothing of a single one', () => {
    expect(subSummary([sub('0', 'completed'), sub('1', 'failed'), sub('2', 'running')])).toBe('2 of 3 done · 1 running')
    expect(subSummary([sub('0', 'queued'), sub('1', 'running')])).toBe('0 of 2 done · 1 running · 1 waiting')
    expect(subSummary([sub('0', 'running')])).toBe('')
  })

  it('leads the sub-agent orbs in Session metrics', () => {
    const fake = new Proxy({ getImageData: () => ({ data: new Uint8ClampedArray([200, 195, 184, 255]) }), createRadialGradient: () => ({ addColorStop: () => {} }), createLinearGradient: () => ({ addColorStop: () => {} }) } as Record<string, any>,
      { get: (t, k: string) => (k in t ? t[k] : () => {}), set: (t, k: string, v) => { t[k] = v; return true } })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fake as any)
    useStatusPanel.setState({ collapsed: false })
    useChat.setState({ turn: { ...EMPTY_TURN, busy: true, subs: [sub('0', 'completed'), sub('1', 'completed'), sub('2', 'running')] } })
    const { container } = render(<StatusBlock />)
    expect(container.querySelector('[data-sub-summary]')?.textContent).toBe('2 of 3 done · 1 running')
  })
})

describe('a plugin card says which commit is installed', () => {
  it('shows the short commit with the full one and its source on hover', async () => {
    const sha = 'abc1234def5678900000000000000000000000aa'
    w.gw.request = vi.fn(async (method: string, params: any) => (method === 'plugins.manage' && params.action === 'list'
      ? { plugins: [{ name: 'agentchat', key: 'agentchat', status: 'enabled', installed_sha: sha, installed_source: 'https://github.com/x/agentchat' }] } : {}))
    w.capabilities = { skills: async () => [], toolsets: async () => [], mcpList: async () => ({ servers: [] }), pluginsHub: async () => ({ plugins: [] }), pluginsAutoUpdateGet: async () => ({ auto_apply: false }), pluginsCatalog: async () => ({ entries: [] }) }
    w.plugins = { status: async () => ({}) }
    render(<CapabilitiesTab initialTab="plugins" />)
    const chip = await waitFor(() => screen.getByText('@abc1234'))
    expect(chip.getAttribute('title')).toContain(sha)
    expect(chip.getAttribute('title')).toContain('https://github.com/x/agentchat')
  })
})

describe('real-profile browsing is chosen from a list', () => {
  const field = (key: string, value: string): SettingField => ({ key, value, fallback: '', type: 'string', category: 'browser', description: '', known: true, changed: false, secret: false, hasValue: value !== '' })
  const CANDIDATES = {
    supported: true, detected_default: 'chrome', resolved_browser: 'chrome', resolved_profile: 'Default', error: null,
    browsers: [
      { key: 'chrome', label: 'Google Chrome', installed: true, has_profile: true, profiles: [{ directory: 'Default', name: 'Alex', last_used: true }, { directory: 'Profile 2', name: 'Work', last_used: false }] },
      { key: 'brave', label: 'Brave', installed: true, has_profile: true, profiles: [] },
      { key: 'edge', label: 'Microsoft Edge', installed: false, has_profile: false, profiles: [] }
    ]
  }

  it('main reads Hermes\'s list for the workstation window only', async () => {
    const handlers = new Map<string, (...args: unknown[]) => any>()
    const webContents = {}
    registerSettingsIpc({ handle: (c: string, fn: (...a: unknown[]) => unknown) => handlers.set(c, fn) } as never, { request: vi.fn() }, () => ({ isDestroyed: () => false, webContents }) as never)
    fetched.mockResolvedValueOnce(CANDIDATES)
    await expect(handlers.get('settings:real-profile')!({ sender: webContents })).resolves.toEqual(CANDIDATES)
    expect(fetched.mock.calls[0][0]).toBe('/api/tools/browser/real-profile')
    expect(() => handlers.get('settings:real-profile')!({ sender: {} })).toThrow('workstation window only')
  })

  it('picks a browser from the usable ones and clears the other browser\'s pinned profile', async () => {
    const set = vi.fn(async () => {})
    w.settings = { realProfile: vi.fn(async () => CANDIDATES) }
    const browser = field('browser.real_profile_browser', '')
    useSettings.setState({ fields: [browser, field('browser.real_profile_pin', 'Profile 2')], writes: {}, set: set as never })
    render(<SettingRow field={browser} />)
    await waitFor(() => expect(document.querySelector('[data-glass-select]')).toBeTruthy())
    expect(document.querySelector('input[type="text"]')).toBeNull()
    fireEvent.click(document.querySelector('[data-glass-select]')!)
    expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['System default (Google Chrome)', 'Google Chrome', 'Brave'])
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'Brave' })) })
    expect(set.mock.calls).toEqual([['browser.real_profile_browser', 'brave'], ['browser.real_profile_pin', '']])
  })

  it('lists the profiles of the chosen browser for the pin', async () => {
    const set = vi.fn(async () => {})
    w.settings = { realProfile: vi.fn(async () => CANDIDATES) }
    const pin = field('browser.real_profile_pin', '')
    useSettings.setState({ fields: [field('browser.real_profile_browser', ''), pin], writes: {}, set: set as never })
    render(<SettingRow field={pin} />)
    await waitFor(() => expect(document.querySelector('[data-glass-select]')).toBeTruthy())
    fireEvent.click(document.querySelector('[data-glass-select]')!)
    expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['Last used (Alex)', 'Alex (Default)', 'Work (Profile 2)'])
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'Work (Profile 2)' })) })
    expect(set.mock.calls).toEqual([['browser.real_profile_pin', 'Profile 2']])
  })

  it('stays a text field when Hermes cannot list them', async () => {
    w.settings = { realProfile: vi.fn(async () => { throw new Error('404: Not Found') }) }
    const pin = field('browser.real_profile_pin', 'Default')
    useSettings.setState({ fields: [pin], writes: {} })
    render(<SettingRow field={pin} />)
    await act(async () => { await Promise.resolve() })
    expect(document.querySelector('[data-glass-select]')).toBeNull()
    expect((document.querySelector('input[type="text"]') as HTMLInputElement).value).toBe('Default')
  })
})

describe('the last prompt-cache miss is explained', () => {
  const miss = { scope: 'main', observed: 'miss', requests: 4, expected: 1, surprises: 2, recached_tokens: 12000, last: { at: 1_800_000_000, kind: 'surprise', cause: 'tools_changed', confidence: 'likely', read_tokens: 100, write_tokens: null, prompt_tokens: 12100, diverged_at: 'tools' } }
  const usage = (extra: Record<string, unknown>) => ({ calls: 4, cache_warm_until: Math.floor(Date.now() / 1000) + 600, ...extra })
  beforeEach(() => { w.ops = { systemResources: vi.fn(async () => null), status: vi.fn(async () => null) } })

  it('opens the cause, how sure Hermes is and the counts from the prompt-cache pill', async () => {
    useChat.setState({ turn: reduceTurn(EMPTY_TURN, { type: 'session.usage', payload: { api_calls: 4, prompt_cache_warm_until: Math.floor(Date.now() / 1000) + 600, prompt_cache_miss: miss } } as any) })
    const { container } = render(<StatusBar />)
    await act(async () => { await Promise.resolve() })
    fireEvent.click(container.querySelector('[data-statusbar-item="prompt-cache"] button')!)
    const panel = document.querySelector('[data-cache-miss]')!
    expect(panel.textContent).toContain('tool list changed · likely')
    expect(panel.textContent).toContain('Read 100 · wrote not reported tokens')
    expect(panel.textContent).toContain('Expected rebuilds: 1 · unexpected misses: 2')
  })

  it('stays a plain pill until Hermes reports one', async () => {
    useChat.setState({ turn: { ...EMPTY_TURN, usage: usage({}) } })
    const { container } = render(<StatusBar />)
    await act(async () => { await Promise.resolve() })
    const pill = container.querySelector('[data-statusbar-item="prompt-cache"]')!
    expect(pill.textContent).toContain('Cache live')
    expect(pill.querySelector('button')).toBeNull()
  })
})
