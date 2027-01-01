// @vitest-environment jsdom
// Defects found by running the window against the official Hermes 1.1.2 (2026-12-31).
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from '../src/renderer/chat/Composer'
import { lastLine } from '../src/renderer/chat/processes'
import { applyPending } from '../src/renderer/chat/queue'
import { EMPTY_TURN, reduceTurn } from '../src/renderer/chat/reduceTurn'
import { clearSessionTabCache, useChat } from '../src/renderer/chat/useChat'
import { resetInstancesStore } from '../src/renderer/sessions/useInstances'
import { ipcMessage } from '../src/renderer/ui/ipcMessage'

const NOTICE = '[IMPORTANT: Background process proc_1 completed normally (exit code 0).\nCommand: sleep 25\nOutput:\n]'

beforeEach(() => {
  clearSessionTabCache()
  resetInstancesStore()
  useChat.setState({ sessionId: 's1', rows: [], turn: EMPTY_TURN, loading: false, error: null, attachments: [], queue: [] })
  const w = window as any
  w.gw = { request: vi.fn(async () => ({})), respondClarify: vi.fn(), respondServerRequest: vi.fn(), onEvent: () => () => {}, onStatus: () => () => {} }
  w.shell = { copy: vi.fn(), openUrl: vi.fn(), openNative: vi.fn(), pickAttachments: vi.fn(async () => []), attachPaths: vi.fn(async () => []), pathForFile: () => '', notify: vi.fn(), sessionCost: async () => null, sessionFigures: async () => null }
  w.voice = { status: vi.fn(async () => ({ available: false })), onEvent: () => () => {} }
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('work Hermes queues itself', () => {
  const auto = (status: string) => [{ admission_id: 'a1', input_id: 'n1', status, text: NOTICE, automation: true }]
  it('is never a waiting message, and never a message of the person once it starts', () => {
    expect(applyPending([], auto('queued')).queue).toEqual([])
    const info = (status: string) => useChat.getState().onEvent({ type: 'session.info', session_id: 's1', payload: { pending: [...auto(status), { admission_id: 'a2', input_id: 'p2', status, text: 'mine' }] } } as any)
    act(() => { info('queued'); info('started') })
    expect(useChat.getState().rows.map(r => r.text)).toEqual(['mine'])
  })
  it('text no person may see is not listed either', () => {
    expect(applyPending([], [{ admission_id: 'a1', input_id: 'n1', status: 'queued', text: 'x', display_kind: 'hidden' }]).queue).toEqual([])
  })
  it('shows the report its transcript will hold when the turn starts', () => {
    act(() => useChat.getState().onEvent({ type: 'message.start', session_id: 's1', payload: { display_kind: 'process_complete', display_text: 'sleep 25 finished', text: NOTICE } } as any))
    expect(useChat.getState().rows).toMatchObject([{ role: 'user', display_kind: 'process_complete', display_metadata: { display_text: 'sleep 25 finished' } }])
    act(() => useChat.getState().onEvent({ type: 'message.start', session_id: 's1', payload: { display_kind: 'hidden', display_text: 'x', text: 'x' } } as any))
    expect(useChat.getState().rows).toHaveLength(1)
  })
})

it('the last line of a process leaves out the marks Hermes\'s own shell prints', () => {
  const marks = '__HERMES_PIPE_568e54df0410__0__HERMES_PIPE_568e54df0410__\n\n__HERMES_CWD_568e54df0410__/c/Users/someone__HERMES_CWD_568e54df0410__\n'
  expect(lastLine(`built in 4s\n\n${marks}`)).toBe('built in 4s')
  expect(lastLine(marks)).toBe('')
  expect(lastLine('__HERMES_CWD_ is only a word here')).toBe('__HERMES_CWD_ is only a word here')
})

it('a gateway error reads as its message, not as the JSON it crossed in', () => {
  const crossed = new Error(`Error invoking remote method 'gw:request': Error: ${JSON.stringify({ gw: { message: 'the gateway did not start', code: 7 } })}`)
  expect(ipcMessage(crossed)).toBe('the gateway did not start')
  expect(ipcMessage(new Error("Error invoking remote method 'x': Error: plain"))).toBe('plain')
  expect(ipcMessage(new Error('{"gw": broken'))).toBe('{"gw": broken')
})

it('a command approval says what each button does and keeps a choice it does not know', () => {
  useChat.setState({ turn: reduceTurn(EMPTY_TURN, { type: 'approval.request', payload: { kind: 'approval', prompt_id: 'p1', execution_generation: 1, command: 'rm -rf x', description: 'recursive delete', choices: ['once', 'deny', 'session', 'always', 'view'] } } as any) })
  render(<Composer />)
  for (const name of ['Allow once', 'Deny', 'Allow for this chat', 'Always allow', 'view']) expect(screen.getByRole('button', { name })).toBeTruthy()
})
