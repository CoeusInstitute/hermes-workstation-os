// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { createElement } from 'react'
import { create } from 'zustand'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChatProvider } from '../src/renderer/chat/ChatContext'
import { ModelControls, useModelCatalog } from '../src/renderer/chat/ModelMenus'
import { Transcript } from '../src/renderer/chat/Transcript'
import { executeStreamDeckCommand, pruneEnded } from '../src/renderer/chat/streamdeck'
import { useChat } from '../src/renderer/chat/useChat'
import { useVoice } from '../src/renderer/chat/useVoice'
import { watchReplies } from '../src/renderer/chat/speech'

const marks: string[] = []
vi.mock('../src/renderer/chat/speech', async orig => ({ ...(await orig<object>()), watchReplies: vi.fn(() => () => {}) }))
// Stands in for the Markdown parser: every parse of a text is one entry in `marks`.
vi.mock('react-markdown', async () => {
  const { createElement: h } = await import('react')
  return { default: ({ children }: { children: string }) => { marks.push(children); return h('p', null, children) } }
})

afterEach(() => { cleanup(); marks.length = 0; vi.restoreAllMocks() })

// ---- B8: a model pick on a platform that is not offered says why, instead of doing nothing ----

function controls(provider: string) {
  const setModel = vi.fn(async () => {})
  const store = create(() => ({ sessionId: 's1', rows: [{ role: 'user' }], turn: { model: 'x/old', provider, effort: null }, setModel, setEffort: vi.fn() }))
  useModelCatalog.setState({
    options: { providers: [{ slug: 'openrouter', name: 'OpenRouter', models: ['a/new'], authenticated: true }], model: '', provider: '' },
    catalog: { models: [], policy: [] }, priced: true
  })
  const onError = vi.fn()
  render(createElement(ChatProvider, { value: store as never }, createElement(ModelControls, { onError })))
  fireEvent.click(screen.getByLabelText('Change the model of this session'))
  fireEvent.click(screen.getByRole('menuitem', { name: /new/ }))
  return { setModel, onError }
}

describe('B8 model pick', () => {
  it('a conversation whose platform is not offered gets a message, not silence', () => {
    const { setModel, onError } = controls('a-removed-provider')
    expect(setModel).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('platform is not signed in'))
  })
  it('an offered platform still changes the model', () => {
    const { setModel, onError } = controls('openrouter')
    expect(setModel).toHaveBeenCalledWith('a/new', 'openrouter')
    expect(onError).not.toHaveBeenCalled()
  })
})

// ---- B1 render half and B9: a stored plugin card is a card; a streamed token does not re-parse stored rows ----

const row = (over: object) => ({ role: 'assistant', text: 'x', timestamp: 1, ...over })

describe('B1 plugin card, B9 re-render', () => {
  const rows = [
    row({ role: 'user', text: 'question', row_id: 1 }),
    row({ text: 'first reply', row_id: 2 }),
    row({ role: 'system', display_kind: 'plugin_card', text: 'raw', display_metadata: { display_text: '**Card text**', plugin_card: { plugin_id: 'p', card_id: 'c' } }, row_id: 3 }),
    row({ text: 'second reply', row_id: 4 })
  ]

  it('draws a plugin_card row as a card through Prose, not a one-line marker', () => {
    useChat.setState({ sessionId: 's1', rows: rows as never, loading: false, olderCursor: null })
    const { container } = render(createElement(Transcript))
    const card = container.querySelector('[data-plugin-card]')
    expect(card?.className).toContain('card')
    expect(marks).toContain('**Card text**')
  })

  it('a streamed token re-parses no stored row; a replaced row array of the same rows re-parses none either', () => {
    useChat.setState({ sessionId: 's1', rows: rows as never, loading: false, olderCursor: null })
    render(createElement(Transcript))
    const first = marks.length
    expect(first).toBeGreaterThanOrEqual(3)
    marks.length = 0
    act(() => { useChat.setState(s => ({ turn: { ...s.turn, busy: true, text: 'tok', steps: [{ kind: 'text', text: 'tok' }] as never } })) })
    expect(marks.filter(t => t !== 'tok')).toEqual([])
    marks.length = 0
    act(() => { useChat.setState(s => ({ rows: [...s.rows] })) })
    expect(marks.filter(t => t !== 'tok')).toEqual([])
  })
})

// ---- J17: read-aloud follows the window's focus, not the page's ----

describe('J17 read-aloud focus', () => {
  it('a click into a webview (document loses focus, window keeps it) does not silence the reading', async () => {
    localStorage.setItem('hermes-workstation:v1:voice', JSON.stringify({ readAloud: true, narrateProgress: false }))
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    let push: (focused: boolean) => void = () => {}
    ;(window as unknown as { shell: unknown }).shell = { isFocused: async () => true, onFocus: (fn: (f: boolean) => void) => { push = fn; return () => {} } }
    renderHook(() => useVoice(async () => true, () => {}))
    await act(async () => {})
    const here = vi.mocked(watchReplies).mock.calls.at(-1)![1]
    expect(here()).toBe(true)
    act(() => push(false)) // another application took the window
    expect(here()).toBe(false)
    act(() => push(true))
    expect(here()).toBe(true)
  })
})

// ---- B6 and B7: Stream Deck keys under a dialog; the finish-time map is pruned ----

describe('B6 Stream Deck under a dialog', () => {
  const composer = () => ({ dictationState: () => 'idle' as const, toggleDictation: vi.fn(() => ({ ok: true })), hasDraft: () => true, submitDraft: vi.fn(async () => ({ ok: true })), focus: vi.fn() })
  const setup = (modal: boolean) => {
    const ctrl = composer()
    const selectNewSession = vi.fn()
    const stop = vi.fn(async () => {})
    const store = { getState: () => ({ turn: { busy: true }, stop }) }
    const deps = { getStore: () => store as never, getComposer: () => ctrl, selectNewSession, focusMain: vi.fn(), modalOpen: () => modal, sleep: async () => {} }
    return { ctrl, selectNewSession, stop, deps }
  }

  it.each(['send', 'newchat', 'dictate'] as const)('%s does nothing while a dialog is open', async cmd => {
    const { ctrl, selectNewSession, deps } = setup(true)
    expect(await executeStreamDeckCommand(cmd, deps)).toEqual({ ok: false, reason: 'a dialog is open' })
    expect(ctrl.submitDraft).not.toHaveBeenCalled()
    expect(ctrl.toggleDictation).not.toHaveBeenCalled()
    expect(selectNewSession).not.toHaveBeenCalled()
  })

  it('stop still works under a dialog, and every key works with none', async () => {
    const open = setup(true)
    expect(await executeStreamDeckCommand('stop', open.deps)).toEqual({ ok: true })
    expect(open.stop).toHaveBeenCalledOnce()
    const clear = setup(false)
    expect(await executeStreamDeckCommand('send', clear.deps)).toEqual({ ok: true })
    expect(await executeStreamDeckCommand('newchat', clear.deps)).toEqual({ ok: true })
  })
})

describe('B7 finished sub-agents', () => {
  it('pruneEnded drops the ids that left the turn and keeps the rest', () => {
    const ended = new Map([['a', 1], ['b', 2], ['c', 3]])
    pruneEnded(ended, [{ id: 'b' }])
    expect([...ended.keys()]).toEqual(['b'])
  })
})
