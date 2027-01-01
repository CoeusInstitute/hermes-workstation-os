// @vitest-environment jsdom
// Revision 134: a conversation's background processes are on screen, the header does not call it Ready while one runs,
// and Hermes is asked for them on events and on a clock only while one runs.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { orbFor } from '../src/renderer/context/orbMap'
import { lastLine, parseProcesses, shortCommand, shownProcesses } from '../src/renderer/chat/processes'
import { EMPTY_TURN } from '../src/renderer/chat/reduceTurn'

const proc = (over: Record<string, unknown> = {}) => ({ session_id: 'proc_1', command: 'cd "D:/x y" && python studio.py bring', status: 'running', exit_code: null, started_epoch: 1000, exited_at: null, completion_reason: null, output_tail: 'one\ntwo\n', ...over })
const ended = (over: Record<string, unknown> = {}) => proc({ status: 'exited', exit_code: 0, exited_at: 1060, completion_reason: 'exited', ...over })

async function chatWith(script: Record<string, (params: any) => unknown>) {
  vi.resetModules()
  const calls: Array<[string, any]> = []
  Object.assign(window, {
    gw: { request: async (method: string, params: any) => { calls.push([method, params]); return script[method]?.(params) ?? {} } },
    shell: { sessionCost: async () => 0, sessionFigures: async () => ({}) }
  })
  const { useChat } = await import('../src/renderer/chat/useChat')
  const of = (method: string) => calls.filter(([m]) => m === method).map(([, p]) => p)
  return { useChat, of }
}

afterEach(() => { cleanup(); vi.useRealTimers() })

describe('rev 134: background processes', () => {
  it('says what runs in short form, with its latest line', () => {
    expect(shortCommand('cd "D:/x y" && export A=1; python studio.py bring')).toBe('python studio.py bring')
    expect(shortCommand('# import\ncd /tmp\nfor i in 1 2; do echo $i; done')).toBe('for i in 1 2; do echo $i; done')
    expect(shortCommand('cd /tmp')).toBe('cd /tmp')
    expect(lastLine('a\n\u001b[32mb 10%\rb 20%\u001b[0m\n\n')).toBe('b 20%')
    expect(lastLine('boom: no such input\nlogout\n')).toBe('boom: no such input') // the login shell's word after `exit`
    expect(parseProcesses([proc({ session_id: 'late', started_epoch: 2000 }), ended()]).map(p => p.id)).toEqual(['proc_1', 'late']) // oldest first
    expect(parseProcesses(undefined)).toEqual([]) // a peer without the method answers {}
    expect(parseProcesses([proc()])[0]).toMatchObject({ id: 'proc_1', running: true, startedAt: 1_000_000, line: 'two' })
  })

  it('a finished row leaves by itself, a failure later than a success, and a stopped one is no failure', () => {
    const list = parseProcesses([proc(), ended({ session_id: 'ok' }), ended({ session_id: 'bad', exit_code: 3 }), ended({ session_id: 'stopped', exit_code: -15, completion_reason: 'killed' })])
    const at = (seconds: number) => shownProcesses(list, (1060 + seconds) * 1000).map(p => p.id)
    expect(at(5)).toEqual(['proc_1', 'ok', 'bad', 'stopped'])
    expect(at(60)).toEqual(['proc_1', 'bad'])
    expect(at(600)).toEqual(['proc_1'])
  })

  it('the header does not say Ready while a background process runs', () => {
    expect(orbFor(EMPTY_TURN).word).toBe('Ready')
    expect(orbFor(EMPTY_TURN, 1).word).toBe('Running')
    expect(orbFor({ ...EMPTY_TURN, busy: true, phase: 'writing' }, 1).word).toBe('Streaming') // a turn says what the turn does
  })

  it('is read when a conversation opens, polled only while something runs, and read again on a terminal tool and a turn end', async () => {
    vi.useFakeTimers()
    let answer: unknown[] = [proc()]
    const { useChat, of } = await chatWith({ 'session.transcript': () => ({ rows: [] }), 'process.list': () => ({ processes: answer }) })
    await useChat.getState().open('a')
    await vi.advanceTimersByTimeAsync(0)
    expect(of('process.list')).toEqual([{ session_id: 'a' }])
    expect(useChat.getState().processes.map(p => p.id)).toEqual(['proc_1'])
    await vi.advanceTimersByTimeAsync(5000)
    expect(of('process.list')).toHaveLength(2)
    answer = [ended()]
    await vi.advanceTimersByTimeAsync(5000)
    expect(of('process.list')).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(of('process.list')).toHaveLength(3) // nothing runs: no idle polling
    const send = async (type: string, payload: Record<string, unknown>) => { useChat.getState().onEvent({ type, session_id: 'a', payload } as any); await vi.advanceTimersByTimeAsync(0) }
    await send('tool.complete', { tool_id: 't', name: 'read_file' })
    expect(of('process.list')).toHaveLength(3)
    await send('tool.complete', { tool_id: 't', name: 'terminal' })
    await send('message.complete', { text: 'done' })
    expect(of('process.list')).toHaveLength(5)
  })

  it('the strip stops a process on the second click only, and a conversation Hermes no longer holds shows none', async () => {
    let gone = false
    const { useChat, of } = await chatWith({
      'session.transcript': () => ({ rows: [] }), 'process.kill': () => ({ status: 'killed' }),
      'process.list': () => { if (gone) throw new Error('{"gw":{"message":"not_found","data":{"reason":"not_found"}}}'); return { processes: [proc()] } }
    })
    const { BackgroundWork } = await import('../src/renderer/chat/BackgroundWork')
    await useChat.getState().open('a')
    await new Promise(resolve => setTimeout(resolve, 0))
    render(createElement(BackgroundWork))
    expect(screen.getByRole('region', { name: 'Background processes' }).textContent).toContain('python studio.py bring')
    const now = vi.spyOn(Date, 'now')
    now.mockReturnValue(2_000_000)
    fireEvent.click(screen.getByRole('button', { name: 'Stop this process' }))
    expect(of('process.kill')).toHaveLength(0)
    now.mockReturnValue(2_001_000)
    gone = true
    fireEvent.click(screen.getByRole('button', { name: 'Click again to stop' }))
    await new Promise(resolve => setTimeout(resolve, 0))
    now.mockRestore()
    expect(of('process.kill')).toEqual([{ session_id: 'a', process_id: 'proc_1' }])
    expect(useChat.getState().processes).toEqual([])
    await useChat.getState().open(null) // ends the poll
  })
})
