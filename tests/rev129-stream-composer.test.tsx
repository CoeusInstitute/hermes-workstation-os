// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from '../src/renderer/chat/Composer'
import { resetDrafts } from '../src/renderer/chat/drafts'
import { EMPTY_TURN } from '../src/renderer/chat/reduceTurn'
import { clearSessionTabCache, useChat } from '../src/renderer/chat/useChat'

let refuse!: (error: Error) => void
beforeEach(() => {
  Element.prototype.scrollIntoView ??= () => {}
  ;(window as any).gw = {
    request: vi.fn(async (method: string) => {
      if (method === 'session.create') return { session_id: 'new1', subscription_id: 's', execution_generation: 1, revision: 1 }
      if (method === 'prompt.submit') return new Promise((_resolve, reject) => { refuse = reject })
      return {}
    }),
    status: async () => ({ state: 'ready' }), onStatus: () => () => {}, onEvent: () => () => {}
  }
  ;(window as any).shell = { pathForFile: () => '', attachPaths: async () => [], pickAttachments: async () => [], sessionCost: async () => 0, sessionFigures: async () => ({}), modelCatalog: async () => ({ models: [], policy: [] }) }
  ;(window as any).voice = { warm: async () => {}, transcribe: async () => ({ text: '' }) }
  ;(window as any).viewportKeys = { onShortcut: () => () => {} }
  resetDrafts()
  clearSessionTabCache()
  useChat.setState({ sessionId: null, warm: null, subscriptionId: null, rows: [], turn: EMPTY_TURN, attachments: [], queue: [], loading: false, error: null })
})
afterEach(() => { cleanup(); resetDrafts(); vi.restoreAllMocks() })

describe('4. a failed first message of a new conversation', () => {
  it('comes back to the message field, before what was typed meanwhile', async () => {
    const view = render(<Composer />)
    const field = view.container.querySelector('textarea')!
    fireEvent.change(field, { target: { value: 'first words' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect((window as any).gw.request).toHaveBeenCalledWith('prompt.submit', expect.anything()))
    fireEvent.change(field, { target: { value: 'typed meanwhile' } })
    await act(async () => { refuse(new Error('no')); await Promise.resolve() })
    await waitFor(() => expect(field.value).toBe('first words\ntyped meanwhile'))
  })
})
