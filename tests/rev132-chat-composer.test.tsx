// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import { ChatProvider } from '../src/renderer/chat/ChatContext'
import { Composer } from '../src/renderer/chat/Composer'
import { resetDrafts } from '../src/renderer/chat/drafts'
import { EMPTY_TURN } from '../src/renderer/chat/reduceTurn'
import { resetSlashCatalog, type SlashCatalog, useSlashCatalog } from '../src/renderer/chat/slashCatalog'

const catalog = (...names: string[]): SlashCatalog => ({ pairs: names.map(n => [`/${n}`, n] as [string, string]), commands: {}, skills: {} })
const store = (more: Record<string, unknown> = {}) => create(() => ({
  sessionId: 's1', warm: null, rows: [], turn: EMPTY_TURN, queue: [], attachments: [], busyMode: null,
  prepare: vi.fn(), send: vi.fn(), stop: vi.fn(), steer: vi.fn(), redirect: vi.fn(), attach: vi.fn(), attachBlob: vi.fn(), detach: vi.fn(),
  completeAt: vi.fn(async () => []), nextQueued: vi.fn(async () => {}), ...more
})) as any

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {}
  resetSlashCatalog()
  resetDrafts()
  ;(window as any).gw = { request: vi.fn(() => new Promise(() => {})), onStatus: () => () => {}, onEvent: () => () => {} }
  ;(window as any).shell = { pathForFile: () => '', attachPaths: async () => [], pickAttachments: async () => [], openNative: async () => '', modelCatalog: async () => ({ models: [], policy: [] }) }
  ;(window as any).voice = { warm: async () => {}, transcribe: async () => ({ text: '' }) }
})
afterEach(() => { cleanup(); resetSlashCatalog(); vi.restoreAllMocks() })

const highlighted = () => screen.getAllByRole('option').find(o => o.getAttribute('aria-selected') === 'true')?.textContent
const open = () => {
  useSlashCatalog.setState({ catalog: catalog('alpha', 'beta', 'gamma'), loadedAt: Date.now() })
  render(<ChatProvider value={store()}><Composer /></ChatProvider>)
  const box = screen.getByLabelText('Message')
  fireEvent.change(box, { target: { value: '/', selectionStart: 1 } })
  return box
}

describe('C12: the highlight of the command list', () => {
  it("stays on its command when the session's catalog replaces the global one, and goes back to the top when the word changes", () => {
    const box = open()
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    expect(highlighted()).toContain('/beta')
    act(() => { useSlashCatalog.setState({ sessionCatalogs: { s1: { catalog: catalog('local', 'alpha', 'beta', 'gamma'), loadedAt: Date.now() } } }) })
    expect(screen.getAllByRole('option')).toHaveLength(4)
    expect(highlighted()).toContain('/beta')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect((box as HTMLTextAreaElement).value).toBe('/beta ')
    fireEvent.change(box, { target: { value: '/', selectionStart: 1 } })
    expect(highlighted()).toContain('/local')
  })

  it('follows the pointer only when it moves: rows scrolled under a resting pointer leave it', () => {
    open()
    const third = screen.getAllByRole('option')[2]
    fireEvent.mouseEnter(third)
    expect(highlighted()).toContain('/alpha')
    fireEvent.mouseMove(third)
    expect(highlighted()).toContain('/gamma')
  })
})

describe('C7: the Send next button', () => {
  const waiting = (canSendNext?: boolean) => ({ id: 'q', text: 'fig', status: 'queued', admissionId: 'adm1', canSteer: false, canReplace: false, local: false, ...(canSendNext ? { canSendNext } : {}) })

  it('is offered with no reply running only where Hermes lists the control', () => {
    const chat = store({ queue: [waiting()] })
    render(<ChatProvider value={chat}><Composer /></ChatProvider>)
    expect(screen.queryByRole('button', { name: 'Send next' })).toBeNull()
    act(() => { chat.setState({ queue: [waiting(true)] }) })
    const button = screen.getByRole('button', { name: 'Send next' })
    expect(button.getAttribute('title')).toBe('Run this message now')
    fireEvent.click(button)
    expect(chat.getState().nextQueued).toHaveBeenCalledWith('q')
  })
})
