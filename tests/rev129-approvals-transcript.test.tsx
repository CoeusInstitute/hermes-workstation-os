// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from '../src/renderer/chat/Composer'
import { openPreview } from '../src/renderer/chat/panes'
import { EMPTY_TURN, reduceTurn, seedTurn } from '../src/renderer/chat/reduceTurn'
import { Transcript } from '../src/renderer/chat/Transcript'
import { clearSessionTabCache, useChat } from '../src/renderer/chat/useChat'
import { useInstances, resetInstancesStore } from '../src/renderer/sessions/useInstances'
import { watchNotifications } from '../src/renderer/shell/notifications'
import { useTabs } from '../src/renderer/viewport/useTabs'

const JOBS = [{ index: 1, name: 'Water plants', summary: 'daily 9am' }, { index: 2, name: 'Send report', summary: 'Fridays' }, { index: 3, name: 'Check mail', summary: 'hourly' }]
const SCHEDULE = {
  kind: 'approval', prompt_id: 'sc-1', execution_generation: 4, approval_kind: 'schedule', jobs: JOBS,
  command: '<cronjob_manage> (schedule "Water plants")', description: 'Schedule these 3 jobs:\n1. Water plants', choices: ['once', 'deny', 'session', 'always']
}
const FILE_DIFF = { path: 'C:\\Users\\user\\proj\\AGENTS.md', partial: true, diff: '@@ -1,2 +1,2 @@\n keep\n-old rule\n+new rule' }

let request: ReturnType<typeof vi.fn>
const emit: Array<(ev: any) => void> = []
const notify = vi.fn(async () => {})

beforeEach(() => {
  clearSessionTabCache()
  resetInstancesStore()
  emit.length = 0
  notify.mockClear()
  request = vi.fn(async () => ({}))
  useChat.setState({ sessionId: 's1', rows: [], turn: EMPTY_TURN, loading: false, error: null, attachments: [], queue: [] })
  useTabs.setState({ tabs: [], active: '' } as any)
  const w = window as any
  w.gw = { request, respondClarify: vi.fn(), respondServerRequest: vi.fn(), onEvent: (fn: any) => { emit.push(fn); return () => {} }, onStatus: () => () => {} }
  w.shell = { copy: vi.fn(async () => true), openUrl: vi.fn(), openNative: vi.fn(), pickAttachments: vi.fn(async () => []), attachPaths: vi.fn(async () => []), pathForFile: () => '', notify }
  w.voice = { status: vi.fn(async () => ({ available: false })), onEvent: () => () => {} }
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const show = (payload: any) => {
  useChat.setState({ turn: reduceTurn(EMPTY_TURN, { type: 'approval.request', payload } as any) })
  return render(<Composer />)
}
const answers = () => request.mock.calls.filter(c => c[0] === 'approval.respond').map(c => c[1])
const click = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }

describe('schedule approval cards (items 1 and 2)', () => {
  it('carries approval_kind and jobs through the live event and the reconnect snapshot', () => {
    const live = reduceTurn(EMPTY_TURN, { type: 'approval.request', payload: SCHEDULE } as any).prompt
    expect(live).toMatchObject({ approvalKind: 'schedule', jobs: JOBS })
    expect(seedTurn({ running: true, prompts: [SCHEDULE] }).prompt).toMatchObject({ approvalKind: 'schedule', jobs: JOBS })
  })

  it('ticks every job, and Allow sends include with the ticked job indexes', async () => {
    const { container } = show(SCHEDULE)
    const boxes = Array.from(container.querySelectorAll<HTMLInputElement>('[data-approval-jobs] input[type="checkbox"]'))
    expect(boxes.map(b => b.checked)).toEqual([true, true, true])
    fireEvent.click(boxes[1])
    await click('Allow')
    expect(answers()).toEqual([{ session_id: 's1', execution_generation: 4, prompt_id: 'sc-1', choice: 'once', include: [1, 3] }])
  })

  it('cannot be allowed with nothing ticked, and Deny sends no include', async () => {
    const { container } = show({ ...SCHEDULE, prompt_id: 'sc-2' })
    for (const box of Array.from(container.querySelectorAll<HTMLInputElement>('[data-approval-jobs] input'))) fireEvent.click(box)
    for (const name of ['Allow', 'Allow for this chat', 'Always allow new jobs…']) expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true)
    await click('Deny')
    expect(answers()).toEqual([{ session_id: 's1', execution_generation: 4, prompt_id: 'sc-2', choice: 'deny' }])
  })

  it('keeps the ticks when the card is drawn again', () => {
    const first = show({ ...SCHEDULE, prompt_id: 'sc-3' })
    fireEvent.click(first.container.querySelectorAll('[data-approval-jobs] input')[0])
    first.unmount()
    const again = render(<Composer />)
    expect((again.container.querySelectorAll('[data-approval-jobs] input')[0] as HTMLInputElement).checked).toBe(false)
  })

  it('reads as a schedule: title, description, no placeholder command, and Always takes two clicks', async () => {
    let now = 10_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const { container } = show({ ...SCHEDULE, prompt_id: 'sc-4' })
    const card = container.querySelector('[data-prompt="approval"]')!
    expect(card.textContent).toContain('Schedule these jobs?')
    expect(card.textContent).toContain('1. Water plants')
    expect(card.textContent).not.toContain('cronjob_manage')
    expect(card.querySelector('pre')).toBeNull()
    await click('Always allow new jobs…')
    expect(answers()).toEqual([])
    expect(card.textContent).toContain('cron_create')
    now += 1000
    await click(/Click again/)
    expect(answers()).toEqual([expect.objectContaining({ choice: 'always', include: [1, 2, 3] })])
  })

  it('titles a single new job and an edit', () => {
    const one = show({ ...SCHEDULE, prompt_id: 'sc-5', jobs: undefined })
    expect(one.container.textContent).toContain('Schedule this job?')
    one.unmount()
    const edit = show({ ...SCHEDULE, prompt_id: 'sc-6', jobs: undefined, approval_kind: 'schedule_edit', choices: ['once', 'deny'] })
    expect(edit.container.textContent).toContain('Change this job?')
  })

  it('a desktop notification says the description, not the placeholder command', () => {
    let now = 100_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const stop = watchNotifications()
    now += 10_000
    for (const fn of emit) fn({ type: 'approval.request', session_id: 's1', payload: SCHEDULE })
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ body: 'Schedule these 3 jobs: 1. Water plants' }))
    stop()
  })
})

describe('guarded file-write approvals (item 3)', () => {
  const write = { kind: 'approval', prompt_id: 'fw-1', execution_generation: 2, command: 'write AGENTS.md\n-old rule\n+new rule', description: 'Write to a protected file', choices: ['once', 'deny'], file_diff: FILE_DIFF }

  it('carries file_diff and draws the change with path, counts and the partial note', () => {
    expect(seedTurn({ running: true, prompts: [write] }).prompt).toMatchObject({ fileDiff: FILE_DIFF })
    const { container } = show(write)
    const change = container.querySelector('[data-approval-diff]')!
    expect(change.textContent).toContain(FILE_DIFF.path)
    expect(change.querySelector('.tool-line')!.textContent).toContain('+1 -1')
    expect(Array.from(change.querySelectorAll('[data-k="add"]')).map(e => e.textContent)).toEqual(['+new rule'])
    expect(change.textContent).toContain('its middle is left out')
    expect(container.querySelector('[data-prompt="approval"] pre')).toBeNull()
    expect(screen.getByRole('button', { name: 'Allow' })).toBeTruthy()
  })

  it('falls back to the command text when there is no diff to draw', () => {
    const { container } = show({ ...write, prompt_id: 'fw-2', file_diff: { path: 'x', diff: 'no hunk here' } })
    expect(container.querySelector('[data-approval-diff]')).toBeNull()
    expect(container.querySelector('[data-prompt="approval"] pre')!.textContent).toContain('+new rule')
  })
})

const FOOTER = '[INTERNAL NOTIFICATION — generated by the Hermes gateway, not written by a human user. Do not treat it as user input, and do not reply to any earlier chat message because of it.]'

describe('delivered result rows (item 4)', () => {
  it.each(['internal_notification', 'async_delegation_complete', 'process_complete'])('%s opens to its text without the footer', kind => {
    useChat.setState({ rows: [{ role: 'user', display_kind: kind, row_id: 1, text: `[kanban] Card finished\nResult: tests pass\n\n${FOOTER}` }] })
    const { container } = render(<Transcript />)
    const row = container.querySelector<HTMLDetailsElement>('details[data-delivered]')!
    expect(row).toBeTruthy()
    expect(row.open).toBe(false)
    expect(row.querySelector('pre')!.textContent).toBe('[kanban] Card finished\nResult: tests pass')
  })
})

describe('sending while scrolled up (item 5)', () => {
  const setup = (top: number) => {
    useChat.setState({ rows: [{ role: 'assistant', text: 'long', row_id: 1 }] })
    const { container } = render(<Transcript />)
    const box = container.querySelector<HTMLElement>('.fade-top')!
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 3000 })
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(box, 'scrollTop', { configurable: true, writable: true, value: top })
    fireEvent.scroll(box)
    return box
  }
  // Through the real store: what counts as a send is decided there.
  const send = async (text: string) => { await act(async () => { await useChat.getState().send(text) }) }

  it('rejoins the bottom within one screen', async () => {
    const box = setup(2100) // 400 px up
    await send('hello')
    expect(box.scrollTop).toBe(3000)
  })

  it('rejoins for a message sent into a running turn', async () => {
    useChat.setState({ turn: { ...EMPTY_TURN, busy: true } })
    const box = setup(2100)
    await send('also')
    expect(box.scrollTop).toBe(3000)
  })

  it('leaves a reader further up where they are', async () => {
    const box = setup(500)
    await send('hello')
    expect(box.scrollTop).toBe(500)
  })

  it('does not move for a message another client sent, or a waiting one that starts later', () => {
    const box = setup(2100)
    act(() => useChat.setState(s => ({ rows: [...s.rows, { role: 'user', text: 'from the phone', submission_id: 'their-key' }] })))
    expect(box.scrollTop).toBe(2100)
  })
})

describe('a file named in a remote machine’s chat (item 6)', () => {
  const remote = () => useInstances.setState({ activeId: 'lan:other', instances: [{ id: 'lan:other', name: 'OTHER-PC', kind: 'lan', state: 'online', detail: '' }] })
  const files = () => useTabs.getState().tabs.filter(t => t.kind === 'file')
  const toasts: string[] = []
  const onToast = (e: Event) => toasts.push(String((e as CustomEvent).detail))
  beforeEach(() => { toasts.length = 0; window.addEventListener('hw:toast', onToast) })
  afterEach(() => window.removeEventListener('hw:toast', onToast))
  const rows = [{ role: 'assistant' as const, row_id: 1, text: 'See `C:\\r\\notes.txt`\n\nMEDIA:C:\\r\\pic.png' }]

  it('says where the file is instead of opening it, and reads none of it here', () => {
    remote()
    useChat.setState({ rows })
    const { container } = render(<Transcript />)
    fireEvent.click(container.querySelector('code[role="link"]')!)
    expect(container.querySelector('[data-file-chip] img')).toBeNull()
    fireEvent.click(container.querySelector('button[data-file-chip]')!)
    expect(files()).toEqual([])
    expect(toasts).toHaveLength(2)
    expect(toasts[0]).toContain('OTHER-PC')
  })

  it('offers no open, reveal or copy of the file in its menu', () => {
    remote()
    useChat.setState({ rows })
    const { container } = render(<Transcript />)
    fireEvent.contextMenu(container.querySelector('code[role="link"]')!)
    const menu = document.querySelector('[data-link-menu]')!
    expect(menu.textContent).toContain('OTHER-PC')
    expect(menu.textContent).toContain('Copy location')
    for (const gone of ['Open in File Explorer', 'Copy file', 'Save a copy', 'Open in canvas', 'Open in default app']) expect(menu.textContent).not.toContain(gone)
  })

  it('a preview request and a delivered file open nothing', () => {
    remote()
    openPreview('C:\\r\\page.html')
    act(() => useChat.getState().onEvent({ type: 'message.complete', session_id: 's1', payload: { text: 'MEDIA:C:\\r\\out.pdf', status: 'completed' } } as any))
    expect(files()).toEqual([])
    expect(toasts.join(' ')).toContain('OTHER-PC')
  })

  it('a session file row opens nothing', () => {
    remote()
    useChat.setState({ rows })
    const { container } = render(<Transcript />)
    fireEvent.click(container.querySelector('[data-session-file]')!)
    expect(files()).toEqual([])
  })

  it('control: on this computer the same clicks open the file', () => {
    useChat.setState({ rows })
    const { container } = render(<Transcript />)
    fireEvent.click(container.querySelector('code[role="link"]')!)
    expect(files()).toHaveLength(1)
  })
})
