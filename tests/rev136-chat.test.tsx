// @vitest-environment jsdom
// Revision 136, conversation parity: side answers, local slash commands, failed-turn actions,
// reasoning.available, tool.progress, sub-agent steer/tail, skills.changed, notices, dictation,
// notice placement on a page merge, the attachment tray, and bounded chat-side stores.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from '../src/renderer/chat/Composer'
import { resetDrafts } from '../src/renderer/chat/drafts'
import { EMPTY_TURN, reduceTurn } from '../src/renderer/chat/reduceTurn'
import { buildSlashItems, resetSlashCatalog, useSlashCatalog } from '../src/renderer/chat/slashCatalog'
import { isRunnableSlash } from '../src/renderer/palette/paletteLogic'
import { Transcript, ToolLine, pruneUndone, useUndone } from '../src/renderer/chat/Transcript'
import { capSet, clearSessionTabCache, createChat, mergeLatest, OWN_SLASH_NAMES, sideAnswer, useChat, withNotice } from '../src/renderer/chat/useChat'
import { parseVoicePrefs, useVoicePrefs } from '../src/renderer/chat/voicePrefs'
import { useWakeWord } from '../src/renderer/chat/useWakeWord'
import { SubAgentWindow, useSubView } from '../src/renderer/context/SubAgentWindow'
import { resetInstancesStore } from '../src/renderer/sessions/useInstances'
import { useSessions } from '../src/renderer/sessions/useSessions'
import { useTabs } from '../src/renderer/viewport/useTabs'
import { usePanelControl } from '../src/renderer/shell/panelControl'

const tick = (ms = 0) => new Promise<void>(resolve => setTimeout(resolve, ms))
const w = window as unknown as Record<string, any>
const ORIGINAL = { answer: useChat.getState().answer, stop: useChat.getState().stop, retry: useChat.getState().retry, send: useChat.getState().send }

beforeEach(() => {
  clearSession()
  clearSessionTabCache()
  resetSlashCatalog()
  resetDrafts()
  resetInstancesStore()
  useSessions.setState({ rows: [], selected: null } as never)
  useTabs.setState({ tabs: [], active: '' } as never)
  usePanelControl.setState({ leftCollapsed: false })
  Element.prototype.scrollIntoView = () => {}
  w.gw = { request: vi.fn(async () => ({})), respondClarify: vi.fn(), respondServerRequest: vi.fn(), onEvent: () => () => {}, onStatus: () => () => {} }
  w.shell = {
    copy: vi.fn(async () => true), openUrl: vi.fn(), openNative: vi.fn(async () => ''), pathForFile: () => '',
    attachPaths: vi.fn(async () => []), pickAttachments: vi.fn(async () => []), notify: vi.fn(),
    sessionCost: async () => null, sessionFigures: async () => null, sessionCostBreakdown: async () => null, sessionFiles: async () => null
  }
  w.voice = { status: vi.fn(async () => ({ available: false })), warm: vi.fn(async () => {}), transcribe: vi.fn(async () => ({ text: '' })), onEvent: () => () => {}, listenStart: vi.fn(async () => null), onListenEvent: vi.fn(() => () => {}) }
  w.files = { saveText: vi.fn(async () => null) }
})
afterEach(() => {
  cleanup()
  resetSlashCatalog()
  useSubView.setState({ id: null })
  useUndone.setState({})
  useChat.setState({ ...ORIGINAL, sessionId: null, subscriptionId: null, rows: [], turn: EMPTY_TURN, attachments: [], queue: [], error: null, loading: false } as never)
  vi.restoreAllMocks()
})

function clearSession() {
  useChat.setState({
    sessionId: null, subscriptionId: null, rows: [], turn: EMPTY_TURN, loading: false, error: null, attachments: [], queue: [],
    ...ORIGINAL
  } as never)
}

const fakeStore = (over: Record<string, unknown> = {}) => {
  const store = createChat('main')
  store.setState({ sessionId: 's1', subscriptionId: 'sub1', generation: 1, revision: 1, turn: EMPTY_TURN, ...over } as never)
  return store
}

// ---------------- B4: /btw and /bg side answers ----------------

describe('B4: /btw and /bg side answers', () => {
  it('shows each side answer once per task as a transcript line', () => {
    const store = fakeStore()
    act(() => {
      store.getState().onEvent({ type: 'btw.complete', session_id: 's1', payload: { task_id: 'btw_1', question: 'which file?', text: 'src/main.ts' } } as never)
      store.getState().onEvent({ type: 'btw.complete', session_id: 's1', payload: { task_id: 'btw_1', question: 'which file?', text: 'src/main.ts' } } as never)
      store.getState().onEvent({ type: 'background.complete', session_id: 's1', payload: { task_id: 'bg_2', text: 'done' } } as never)
    })
    expect(store.getState().rows.filter(r => r.role === 'notice').map(r => r.text)).toEqual([
      '[btw "which file?" (btw_1)]\nsrc/main.ts',
      '[bg bg_2]\ndone'
    ])
    expect(sideAnswer({ type: 'btw.complete', payload: { task_id: 't', text: '  ' } } as never)).toBeNull()
  })

  it('/btw and /bg call their RPCs and say what happened', async () => {
    w.gw.request = vi.fn(async (method: string) => (method === 'prompt.btw' ? { task_id: 'btw_9' } : { task_id: 'bg_9' }))
    const store = fakeStore()
    await act(async () => { await store.getState().send('/btw what changed?') })
    expect(w.gw.request).toHaveBeenCalledWith('prompt.btw', { session_id: 's1', text: 'what changed?' })
    expect(store.getState().rows.at(-1)).toMatchObject({ role: 'notice', text: expect.stringContaining('Asked in the background') })

    await act(async () => { await store.getState().send('/bg run the suite') })
    expect(w.gw.request).toHaveBeenCalledWith('prompt.background', { session_id: 's1', text: 'run the suite' })
    expect(store.getState().rows.at(-1)).toMatchObject({ role: 'notice', text: expect.stringContaining('Background task bg_9 started') })
  })

  it('says so when the gateway has no side RPC', async () => {
    w.gw.request = vi.fn(async () => { throw Object.assign(new Error('method not found'), { code: -32601 }) })
    const store = fakeStore()
    await act(async () => { await store.getState().send('/btw hello') })
    expect(store.getState().rows.at(-1)).toMatchObject({ role: 'notice', text: expect.stringContaining('not available on this Hermes') })
  })
})

// ---------------- B5: client-local slash commands ----------------

describe('B5: slash commands the window runs itself', () => {
  const names = ['stop', 'branch', 'fork', 'save', 'history', 'agents', 'tasks', 'model', 'resume', 'btw', 'bg', 'background']

  it('are listed in the / menu even where the gateway marks them slash_exec: false', () => {
    const pairs = names.map(n => [`/${n}`, n] as [string, string])
    const commands = Object.fromEntries(pairs.map(([k]) => [k, { slash_exec: false }]))
    for (const n of names) expect(isRunnableSlash(`/${n}`, commands, OWN_SLASH_NAMES)).toBe(true)
    expect(buildSlashItems({ pairs, commands, skills: {} }, '/', OWN_SLASH_NAMES).map(i => i.text).sort()).toEqual([...names].sort())
  })

  it('/stop stops a running reply and says when there is none', async () => {
    const store = fakeStore({ turn: { ...EMPTY_TURN, busy: true, phase: 'writing' } })
    const stop = vi.fn(async () => {})
    store.setState({ stop } as never)
    await act(async () => { await store.getState().send('/stop') })
    expect(stop).toHaveBeenCalledOnce()
    store.setState({ turn: EMPTY_TURN } as never)
    await act(async () => { await store.getState().send('/stop') })
    expect(store.getState().rows.at(-1)).toMatchObject({ role: 'notice', text: expect.stringContaining('No reply is running') })
  })

  it('/history shows the stored turns as a notice, /agents lists work, /model switches a model', async () => {
    w.gw.request = vi.fn(async (method: string, params: any) => {
      if (method === 'session.history') return { messages: [{ role: 'user', text: 'one\n\n[workstation-ui: surface=hermes-workstation. In view: a tab.\n1 graph]' }, { role: 'assistant', text: 'two' }, { role: 'tool', name: 't', text: 'x' }] }
      if (method === 'model.options') return { providers: [{ slug: 'openrouter', name: 'OpenRouter', models: ['a/b'] }, { slug: 'nous', name: 'Nous', models: ['n/m'] }], model: 'a/b', provider: 'openrouter' }
      if (method === 'process.list') return { processes: [] }
      return {}
    })
    const store = fakeStore({ turn: { ...EMPTY_TURN, subs: [{ id: 'sa-1', index: 0, goal: 'find it', status: 'running', log: [] }] } })
    await act(async () => { await store.getState().send('/history') })
    expect(store.getState().rows.at(-1)).toMatchObject({ role: 'notice', text: expect.stringContaining('You: one') })
    expect(store.getState().rows.at(-1)?.text).toContain('Hermes: two')
    expect(store.getState().rows.at(-1)?.text).not.toContain('workstation-ui')
    await act(async () => { await store.getState().send('/tasks') })
    expect(store.getState().rows.at(-1)).toMatchObject({ role: 'notice', text: expect.stringContaining('Sub-agent S1 (running): find it') })
    const setModel = vi.fn(async () => {})
    store.setState({ setModel } as never)
    await act(async () => { await store.getState().send('/model n/m') })
    expect(setModel).toHaveBeenCalledWith('n/m', 'nous')
    expect(store.getState().rows.at(-1)).toMatchObject({ role: 'notice', text: expect.stringContaining('Model set to n/m') })
    setModel.mockRejectedValueOnce(new Error('model_resolution_failed'))
    await expect(store.getState().send('/model no/such')).rejects.toThrow('Hermes does not know a model named no/such on OpenRouter')
  })

  it('/branch branches from the last reply, /save exports, /resume opens the session search', async () => {
    const store = fakeStore({ rows: [{ role: 'user', text: 'q', row_id: 1 }, { role: 'assistant', text: 'a', row_id: 2 }] })
    const branch = vi.fn(async () => ({ child: 'child-1', text: '' }))
    store.setState({ branch } as never)
    await act(async () => { await store.getState().send('/fork') })
    expect(branch).toHaveBeenCalledWith(expect.objectContaining({ row_id: 2 }))

    w.gw.request = vi.fn(async () => ({ rows: [{ role: 'user', text: 'hi', row_id: 1 }], next_cursor: null }))
    w.files.saveText = vi.fn(async () => 'C:\\x\\chat.md')
    await act(async () => { await store.getState().send('/save') })
    expect(w.files.saveText).toHaveBeenCalledWith(expect.stringContaining('.md'), expect.objectContaining({ md: expect.stringContaining('**You**') }))
    expect(store.getState().rows.at(-1)).toMatchObject({ role: 'notice', text: expect.stringContaining('Saved this conversation to') })

    const seen: string[] = []
    const spy = vi.spyOn(window, 'dispatchEvent').mockImplementation((ev: Event) => { seen.push(ev.type); return true })
    await act(async () => { await store.getState().send('/resume') })
    expect(seen).toContain('hw:session-search')
    expect(spy).toHaveBeenCalled()
  })
})

// ---------------- B7: actions on a failed turn ----------------

describe('B7: failed turn actions', () => {
  it('offers Retry, Copy details and Switch model under the error', async () => {
    const retry = vi.fn(async () => {})
    useChat.setState({
      sessionId: 's1', rows: [{ role: 'user', text: 'do it', row_id: 4 }], turn: { ...EMPTY_TURN, error: 'The model refused the request.' },
      retry
    } as never)
    render(createElement(Transcript))
    expect(screen.getByRole('alert').textContent).toContain('The model refused')
    expect(screen.getByRole('button', { name: 'Switch model' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Copy details' }))
    expect(w.shell.copy).toHaveBeenCalledWith('The model refused the request.')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })) })
    expect(retry).toHaveBeenCalledWith(expect.objectContaining({ row_id: 4 }))
  })
})

describe('B7: a turn that Hermes ends as an error with the text as its reply', () => {
  const ended = (payload: Record<string, unknown>) => reduceTurn({ ...EMPTY_TURN, busy: true }, { type: 'message.complete', payload } as never)
  it('offers the same actions, with the error code in the copied details', () => {
    const turn = ended({ status: 'error', text: 'That model is not available.', error_surface: { code: 'model_not_found' } })
    expect(turn.failed).toBe('model_not_found: That model is not available.')
    useChat.setState({ sessionId: 's1', rows: [{ role: 'user', text: 'do it', row_id: 4 }, { role: 'assistant', text: 'That model is not available.' }], turn } as never)
    render(createElement(Transcript))
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Copy details' }))
    expect(w.shell.copy).toHaveBeenCalledWith('model_not_found: That model is not available.')
  })
  it('opened again later, the stored reason is shown instead of "stopped", with the same actions', () => {
    const closes = (display_metadata?: object) => ({ role: 'assistant', text: 'Your request was not processed.', display_kind: 'failed_turn', display_metadata })
    useChat.setState({ sessionId: 's1', rows: [{ role: 'user', text: 'do it', row_id: 4 }, closes({ error: 'HTTP 400: no such model', error_surface: { code: 'model_not_found' } })], turn: EMPTY_TURN } as never)
    const { unmount } = render(createElement(Transcript))
    expect(screen.getByText('This turn failed: HTTP 400: no such model')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    unmount()
    useChat.setState({ rows: [{ role: 'user', text: 'do it', row_id: 4 }, closes()] } as never)
    render(createElement(Transcript))
    expect(screen.getByText('This turn was stopped before it finished')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })
  it('a turn Hermes started itself offers no Retry: the finished reply before it would be dropped', () => {
    const before = [{ role: 'user', text: 'first', row_id: 4 }, { role: 'assistant', text: 'a finished answer', row_id: 5 }]
    const failed = ended({ status: 'error', text: 'Out of credit.' })
    useChat.setState({ sessionId: 's1', rows: [...before, { role: 'user', text: 'report', display_kind: 'async_delegation_complete' }, { role: 'assistant', text: 'Out of credit.' }], turn: failed } as never)
    const { unmount } = render(createElement(Transcript))
    expect(screen.getByRole('button', { name: 'Copy details' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    unmount()
    // A wake without a row on screen.
    const woken = [{ type: 'message.start', payload: { display_kind: 'hidden' } }, { type: 'message.complete', payload: { status: 'error', text: 'Out of credit.' } }].reduce((turn, event) => reduceTurn(turn, event as never), EMPTY_TURN)
    useChat.setState({ rows: [...before, { role: 'assistant', text: 'Out of credit.' }], turn: woken } as never)
    render(createElement(Transcript))
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })
  it('a finished or stopped turn offers none, and the next turn clears them', () => {
    expect(ended({ status: 'complete', text: 'ok' }).failed).toBeUndefined()
    expect(ended({ status: 'interrupted', text: '' }).failed).toBeUndefined()
    expect(reduceTurn(ended({ status: 'error', text: 'x' }), { type: 'message.start', payload: {} } as never).failed).toBeUndefined()
  })
})

// ---------------- B8, B11, B13: reducer and event lines ----------------

describe('B8, B11, B13: live events the window now reads', () => {
  it('B8: reasoning.available adds the thought once and finishes the open thinking block', () => {
    const started = reduceTurn(EMPTY_TURN, { type: 'reasoning.started' } as never)
    const got = reduceTurn(started, { type: 'reasoning.available', payload: { text: 'I checked the file.' } } as never)
    expect(got).toMatchObject({ busy: true, phase: 'thinking', reasoning: 'I checked the file.' })
    expect(got.steps).toEqual([{ kind: 'thought', text: 'I checked the file.' }])
    expect(got.opened).toBeUndefined()
    const again = reduceTurn(got, { type: 'reasoning.available', payload: { text: 'I checked the file.' } } as never)
    expect(again.reasoning).toBe('I checked the file.')
    expect(again.steps).toHaveLength(1)
    // Hermes sends only the first 500 characters, also of a thought that was streamed whole, and tools may have run since.
    const long = 'x'.repeat(700)
    const streamed = [{ type: 'reasoning.delta', payload: { text: long } }, { type: 'tool.start', payload: { tool_id: 't', name: 'read_file' } }, { type: 'reasoning.available', payload: { text: long.slice(0, 500) } }]
      .reduce((s, e) => reduceTurn(s, e as never), EMPTY_TURN)
    expect(streamed.steps.filter(step => step.kind === 'thought')).toHaveLength(1)
  })

  it('B11: tool.progress lands on the running tool, and its line says the message or percent', () => {
    let s = reduceTurn(EMPTY_TURN, { type: 'tool.start', payload: { tool_id: 't1', name: 'mcp_call' } } as never)
    s = reduceTurn(s, { type: 'tool.progress', payload: { tool_id: 't1', name: 'mcp_call', progress: 4, total: 10, percent: 40, message: 'halfway' } } as never)
    expect(s.tools[0].progress).toEqual({ percent: 40, message: 'halfway' })
    const view = render(createElement(ToolLine, { text: 'mcp_call', name: 'mcp_call', state: 'running', progress: s.tools[0].progress }))
    expect(view.container.querySelector('[data-tool-progress]')?.textContent).toBe('halfway')
    view.unmount()
    s = reduceTurn(s, { type: 'tool.progress', payload: { tool_id: 't1', name: 'mcp_call', progress: 5, total: 10 } } as never)
    expect(s.tools[0].progress).toEqual({ percent: 50 })
  })

  it('B12: skills.changed refetches the slash catalog', async () => {
    useSlashCatalog.setState({ catalog: { pairs: [] }, loadedAt: Date.now() } as never)
    w.gw.request = vi.fn(async () => ({ pairs: [['/new', 'New']], commands: {} }))
    const store = fakeStore()
    act(() => { store.getState().onEvent({ type: 'skills.changed' } as never) })
    await waitFor(() => expect(w.gw.request).toHaveBeenCalledWith('commands.catalog', {}))
    expect(useSlashCatalog.getState().loadedAt).toBeGreaterThan(0)
  })

  it('B13: notice becomes a notice row', () => {
    const store = fakeStore()
    act(() => { store.getState().onEvent({ type: 'notice', session_id: 's1', payload: { message: 'capabilities refreshed' } } as never) })
    expect(store.getState().rows.at(-1)).toMatchObject({ role: 'notice', text: 'capabilities refreshed' })
  })
})

// ---------------- B10: sub-agent steer and tail ----------------

describe('B10: sub-agent steer box and live transcript', () => {
  const sub = { id: 'sa-0-x', index: 0, goal: 'find it', status: 'running', log: [] }
  const setup = (impl: (method: string, params: any) => unknown) => {
    useChat.setState({ sessionId: 's1', turn: { ...EMPTY_TURN, subs: [sub] } } as never)
    w.gw.request = vi.fn(async (method: string, params: any) => impl(method, params))
    render(createElement(SubAgentWindow))
    act(() => useSubView.getState().open('sa-0-x'))
  }

  it('sends a steer message and says it was queued', async () => {
    setup(method => (method === 'subagent.steer' ? { status: 'queued' } : { available: false }))
    const input = screen.getByLabelText('Message this sub-agent') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'focus on tests' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Steer' })) })
    expect(w.gw.request).toHaveBeenCalledWith('subagent.steer', { session_id: 's1', subagent_id: 'sa-0-x', text: 'focus on tests' })
    expect(input.value).toBe('')
    expect(screen.getByText('Message queued for this sub-agent.')).toBeTruthy()
  })

  it('hides the steer box when the gateway has no subagent.steer', async () => {
    setup(method => {
      if (method === 'subagent.steer') throw Object.assign(new Error('method not found'), { code: -32601 })
      return { available: false }
    })
    const input = screen.getByLabelText('Message this sub-agent') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'hi' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Steer' })) })
    await waitFor(() => expect(screen.queryByLabelText('Message this sub-agent')).toBeNull())
  })

  it('polls subagent.tail only while the Transcript section is open on a running child', async () => {
    setup(method => (method === 'subagent.tail' ? { available: true, text: 'child said hello', truncated: false } : {}))
    expect(w.gw.request.mock.calls.filter((c: any[]) => c[0] === 'subagent.tail')).toHaveLength(0)
    const details = document.querySelector<HTMLDetailsElement>('[data-sub-transcript]')!
    act(() => { details.open = true; fireEvent(details, new Event('toggle')) })
    await waitFor(() => expect(w.gw.request).toHaveBeenCalledWith('subagent.tail', { session_id: 's1', subagent_id: 'sa-0-x' }))
    expect(await screen.findByText('child said hello')).toBeTruthy()
  })
})

// ---------------- H5: dictation stop, Esc, failed take ----------------

class FakeRecorder {
  static isTypeSupported = () => true
  state: 'inactive' | 'recording' = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  start() { this.state = 'recording' }
  stop() {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' }) })
    this.onstop?.()
  }
}

class FakeCtx {
  sampleRate = 48_000
  destination = {}
  node: { onaudioprocess: ((e: unknown) => void) | null; connect: () => void; disconnect: () => void } | null = null
  resume() { return Promise.resolve() }
  close() { return Promise.resolve() }
  createMediaStreamSource() { return { connect: () => {}, disconnect: () => {} } }
  createScriptProcessor() {
    this.node = { onaudioprocess: null, connect: () => {}, disconnect: () => {} }
    return this.node
  }
}

function fakeVoice(o: { preview?: boolean; transcript?: string } = {}) {
  const listeners = new Set<(ev: { listenId: string; text: string }) => void>()
  const voice = {
    warm: vi.fn(async () => {}),
    transcribe: vi.fn(async () => ({ text: o.transcript ?? 'Words kept.' })),
    speak: vi.fn(async () => ({ ok: true, data_url: 'data:audio/mpeg;base64,AA==' })),
    narrate: vi.fn(async () => ({ text: '' })),
    listenStart: vi.fn(async () => ({ listenId: 'L1', preview: Boolean(o.preview) })),
    listenAudio: vi.fn(async () => {}),
    listenStop: vi.fn(async () => ({ text: null })),
    listenCancel: vi.fn(async () => {}),
    onListenEvent: vi.fn((fn: (ev: { listenId: string; text: string }) => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }),
    emit: (text: string, listenId = 'L1') => listeners.forEach(fn => fn({ listenId, text }))
  }
  w.voice = voice
  return voice
}

const startDictation = async () => {
  render(createElement(Composer))
  fireEvent.click(screen.getByRole('button', { name: 'Listening' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Dictate into box' }))
  await waitFor(() => expect(screen.getByRole('button', { name: /^Recording \d+:\d\d: click to stop/ })).toBeTruthy())
}

describe('H5: dictation stops with Stop and Esc, and a failed take keeps its words', () => {
  beforeEach(() => {
    useVoicePrefs.setState({ prefs: { ...parseVoicePrefs(null), conversation: false, readAloud: false, pushToTalk: true, narrateProgress: false }, muted: false, dictating: false, hasMic: true, pttSpeech: null })
    useWakeWord.setState({ enabled: false, listening: false, paused: false, available: true, ownedByUs: false, phrase: 'hey hermes', provider: '', hint: '', pending: false, audioSilent: false })
    ;(globalThis as unknown as Record<string, unknown>).MediaRecorder = FakeRecorder
    ;(globalThis as unknown as Record<string, unknown>).AudioContext = FakeCtx
    const fakeTrack = { stop: vi.fn(), enabled: true }
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { addEventListener: vi.fn(), removeEventListener: vi.fn(), getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [fakeTrack], getAudioTracks: () => [fakeTrack] }) } })
  })

  it('Esc ends a recording and puts the words in the message field', async () => {
    const v = fakeVoice({ transcript: 'Check the build.' })
    await startDictation()
    await waitFor(() => expect(v.listenStart).toHaveBeenCalled())
    const box = screen.getByLabelText('Message')
    fireEvent.keyDown(box, { key: 'Escape' })
    await waitFor(() => expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('Check the build.'))
    expect(v.transcribe).toHaveBeenCalledOnce()
  })

  it('Stop ends a dictation while a reply runs', async () => {
    const v = fakeVoice({ transcript: 'Stop talking.' })
    const stop = vi.fn(async () => {})
    useChat.setState({ sessionId: 's1', subscriptionId: 'sub', generation: 1, turn: { ...EMPTY_TURN, busy: true, startedAt: Date.now() }, stop } as never)
    await startDictation()
    await waitFor(() => expect(v.listenStart).toHaveBeenCalled())
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop the running turn' })) })
    expect(stop).toHaveBeenCalledOnce()
    await waitFor(() => expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('Stop talking.'))
  })

  it('keeps the words when transcription fails and reads the take again from Retry', async () => {
    const v = fakeVoice({ preview: true })
    v.transcribe.mockRejectedValueOnce(new Error('network down')).mockResolvedValueOnce({ text: 'Read it again.' })
    await startDictation()
    await waitFor(() => expect(v.onListenEvent).toHaveBeenCalled())
    act(() => { v.emit('keep these words') })
    expect(document.querySelector('[data-live-words]')?.textContent).toBe('keep these words')
    fireEvent.click(screen.getByRole('button', { name: /^Recording \d+:\d\d: click to stop/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy())
    expect(document.querySelector('[data-live-words]')?.textContent).toBe('keep these words')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })) })
    await waitFor(() => expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('Read it again.'))
  })
})

// ---------------- H12: notice rows keep their place ----------------

describe('H12: local notice rows keep their place when a page merges', () => {
  it('anchors a notice to the last stored row below it, and mergeLatest keeps it between page rows', () => {
    const rows = withNotice([{ role: 'user', text: 'u1', row_id: 1 }, { role: 'assistant', text: 'a1', row_id: 2 }], 'usage line')
    expect(rows[2]).toMatchObject({ role: 'notice', text: 'usage line', anchor_row_id: 2 })
    const state = { rows: [...rows, { role: 'user', text: 'u2', row_id: 3 }, { role: 'assistant', text: 'a2', row_id: 4 }], olderCursor: null }
    const merged = mergeLatest(state as never, { rows: [{ role: 'user', text: 'u2', row_id: 3 }, { role: 'assistant', text: 'a2', row_id: 4 }], next_cursor: null })
    expect(merged.rows.map(r => r.text)).toEqual(['u1', 'a1', 'usage line', 'u2', 'a2'])
  })
})

// ---------------- H15: attachment tray scrolls ----------------

describe('H15: attachment tray has a maximum height and scrolls', () => {
  it('caps the tray and scrolls the newest chip into view', () => {
    useChat.setState({
      sessionId: 's1',
      attachments: Array.from({ length: 12 }, (_, i) => ({ name: `file-${i}.txt`, size: 10, image: false, path: `C:\\x\\file-${i}.txt` }))
    } as never)
    render(createElement(Composer))
    const tray = Array.from(document.querySelectorAll<HTMLElement>('div')).find(el => el.className.includes('max-h-[40dvh]'))
    expect(tray).toBeTruthy()
    expect(tray!.className).toContain('overflow-y-auto')
    expect(tray!.className).toContain('overscroll-contain')
    const more = [...useChat.getState().attachments, { name: 'new.txt', size: 10, image: false, path: 'C:\\x\\new.txt' }]
    act(() => { useChat.setState({ attachments: more } as never) })
    expect(tray!.scrollTop).toBe(tray!.scrollHeight)
  })
})

// ---------------- G2-3: bounded chat-side stores ----------------

describe('G2-3: chat-side stores do not grow without bound', () => {
  it('caps a set of ids to its newest entries, and prunes undo marks for rows no longer held', () => {
    const set = new Set<string>()
    for (const id of ['a', 'b', 'c', 'd']) { set.add(id); capSet(set, 3) }
    expect([...set]).toEqual(['b', 'c', 'd'])
    useUndone.setState({ gone: 'removed', there: { error: 'x' } })
    pruneUndone(['there'])
    expect(useUndone.getState()).toEqual({ there: { error: 'x' } })
  })

  it('forgets a prompt job tick after the prompt is answered', async () => {
    const answer = vi.fn(async () => {})
    useChat.setState({
      sessionId: 's1', answer,
      turn: reduceTurn(EMPTY_TURN, {
        type: 'approval.request',
        payload: { prompt_id: 'p-jobs', execution_generation: 1, approval_kind: 'schedule', choices: ['once', 'deny'], jobs: [{ index: 1, name: 'a', summary: 'a' }, { index: 2, name: 'b', summary: 'b' }] }
      } as never)
    } as never)
    const first = render(createElement(Composer))
    const boxes = () => screen.getAllByRole('checkbox') as HTMLInputElement[]
    fireEvent.click(boxes()[1])
    expect(boxes()[1].checked).toBe(false)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow' })) })
    expect(answer).toHaveBeenCalled()
    first.unmount()
    render(createElement(Composer))
    expect(screen.getAllByRole('checkbox').every(b => (b as HTMLInputElement).checked)).toBe(true)
  })
})
