// @vitest-environment jsdom
// Upstream review C1, C5, C6/D6/D11 and the Kanban card's links: what the conversation and the markdown views draw.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { branchable, lastUser, rewindable } from '../src/renderer/chat/history'
import { EMPTY_TURN, type SubRow } from '../src/renderer/chat/reduceTurn'
import { useElsewhere } from '../src/renderer/chat/remoteFile'
import { Transcript } from '../src/renderer/chat/Transcript'
import { changedFiles } from '../src/renderer/chat/transcriptLogic'
import { clearSessionTabCache, type Row, useChat } from '../src/renderer/chat/useChat'
import { SubAgentWindow, useSubView } from '../src/renderer/context/SubAgentWindow'
import { TaskModal } from '../src/renderer/kanban/TaskModal'
import { useSessions } from '../src/renderer/sessions/useSessions'
import { useTabs } from '../src/renderer/viewport/useTabs'

beforeEach(() => {
  clearSessionTabCache()
  useChat.setState({ sessionId: 's1', rows: [], turn: EMPTY_TURN, loading: false, error: null, attachments: [], queue: [] })
  useSessions.setState({ rows: [{ session_id: 's1', cwd: 'D:\\proj' }] } as never)
  useTabs.setState({ tabs: [], active: '' } as never)
  useElsewhere.setState({ name: '' })
  const w = window as any
  w.gw = { request: vi.fn(async () => ({})), onEvent: () => () => {}, onStatus: () => () => {} }
  w.shell = { copy: vi.fn(async () => true), openUrl: vi.fn() }
})
afterEach(() => { cleanup(); useSubView.setState({ id: null }) })

const show = (rows: Row[]) => { useChat.setState({ rows }); return render(<Transcript />).container }
const reply = (text: string) => show([{ role: 'assistant', text, row_id: 1 }]).querySelector('.prose-hw')!
const opened = () => useTabs.getState().tabs.map(t => (t as { path?: string }).path)

describe('C1: words a person wrote reopen as their message', () => {
  const rows: Row[] = [
    { role: 'user', text: 'first ask', row_id: 1 },
    { role: 'tool', name: 'patch', inline_diff: '--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b', row_id: 2 },
    { role: 'user', display_kind: 'steer', text: 'also check X', row_id: 3 },
    { role: 'user', display_kind: 'internal_notification', display_metadata: { presentation: 'user' } as never, text: 'from a peer', row_id: 4 },
    { role: 'user', display_kind: 'content_refused', display_metadata: { content_refused: { notice: 'Stopped before this turn started.' } } as never, text: 'stopped ask', row_id: 5 }
  ]

  it('draws steer, peer and kept-for-show rows as messages, the last one greyed with its reason', () => {
    const container = show(rows)
    const bubbles = Array.from(container.querySelectorAll('[data-query] .whitespace-pre-wrap'))
    expect(bubbles.map(b => b.textContent)).toEqual(['first ask', 'also check X', 'from a peer', 'stopped ask'])
    expect(bubbles.map(b => b.classList.contains('opacity-60'))).toEqual([false, false, false, true])
    expect(container.querySelector('[data-refused]')!.textContent).toBe('Stopped before this turn started.')
  })

  it('offers no Edit, Retry, Rewind or Branch on them, and they start no turn of their own', () => {
    const container = show(rows)
    for (const row of Array.from(container.querySelectorAll('[data-query]')).slice(1)) {
      expect(row.querySelector('[aria-label="Edit message"], [aria-label="Retry from here"], [aria-label="Rewind to here"], [aria-label="Branch from here"]')).toBeNull()
    }
    expect(rows.slice(2).some(row => rewindable(row) || branchable(row))).toBe(false)
    expect(lastUser(rows)).toBe(rows[0])
    expect(changedFiles(rows)).toHaveLength(1)
  })

  it('says why in plain words when an older backend sends no reason, and leaves machine notices as markers', () => {
    const container = show([{ role: 'user', display_kind: 'content_refused', text: 'x', row_id: 1 }, { role: 'user', display_kind: 'internal_notification', display_metadata: { presentation: 'notice' } as never, text: 'done', row_id: 2 }])
    expect(container.querySelector('[data-refused]')!.textContent).toBe('Hermes did not process this message.')
    expect(container.querySelectorAll('[data-query]')).toHaveLength(1)
    expect(container.querySelector('[data-delivered]')).toBeTruthy()
  })
})

describe('C5: Windows paths keep their backslashes', () => {
  it.each([
    'C:\\Users\\me\\.hermes', 'C:\\Users\\<name>\\AppData', 'C:\\Users\\Jane Doe\\.ssh', 'C:\\proj\\node_modules\\@types\\node',
    'C:\\p\\__pycache__\\a.pyc', 'C:\\$Recycle.Bin\\{id}\\_build', 'C:\\logs\\*.txt and C:\\docs\\*.md', '%APPDATA%\\.hermes', '~\\.ssh\\config'
  ])('%s', path => {
    expect(reply(`Look in ${path} first.`).textContent).toBe(`Look in ${path} first.`)
  })

  it('keeps a bold path that ends in a separator bold', () => {
    expect(reply('**C:\\Users\\me\\**').querySelector('strong')!.textContent).toBe('C:\\Users\\me\\')
  })

  it('leaves code spans, fences and indented code exactly as written', () => {
    const box = reply('`C:\\a\\.b`\n\n```\nC:\\a\\.b\n```\n\ntext\n\n    C:\\a\\.b')
    expect(Array.from(box.querySelectorAll('code')).map(c => c.textContent!.trim())).toEqual(['C:\\a\\.b', 'C:\\a\\.b', 'C:\\a\\.b'])
  })

  it('leaves an escaped path alone', () => {
    expect(reply('C:\\\\Users\\\\.x').textContent).toBe('C:\\Users\\.x')
  })

  it('does the same in a sub-agent report and on a Kanban card', async () => {
    const summary = 'Wrote C:\\Users\\me\\.hermes today.'
    const sub: SubRow = { id: 'sub-1', index: 0, goal: 'g', status: 'completed', log: [], summary }
    useChat.setState({ turn: { ...EMPTY_TURN, subs: [sub] } })
    render(<SubAgentWindow />)
    act(() => { useSubView.getState().open('sub-1') })
    expect(document.querySelector('.prose-hw')!.textContent).toBe(summary)
    cleanup()
    await card(summary)
    expect(document.querySelector('.prose-hw')!.textContent).toBe(summary)
  })
})

/** The Kanban card window with `body` as its text. */
async function card(body: string) {
  ;(window as any).kanban = {
    task: async () => ({ task: { id: 't', title: 'T', status: 'ready', created_at: 1, priority: 0, body }, links: { parents: [], children: [] }, events: [], comments: [], runs: [], attachments: [] }),
    homeChannels: async () => ({ home_channels: [] }), estimate: async () => ({ ok: false })
  }
  await act(async () => { render(createElement(TaskModal, { taskId: 't', onClose: () => {} })) })
}

describe('links on a Kanban card', () => {
  it('open outside the app window, and an unsafe one is plain text', async () => {
    await card('[site](https://example.com/a) [bad](javascript:alert(1))')
    expect(screen.getByRole('link', { name: 'site' }).getAttribute('target')).toBe('_blank')
    expect(screen.queryByRole('link', { name: 'bad' })).toBeNull()
  })
})

describe('C6, D6, D11: file links and paths open the file', () => {
  it.each([
    ['[x](docs/report.md)', 'D:\\proj\\docs\\report.md'],
    ['[x](docs\\report.md)', 'D:\\proj\\docs\\report.md'],
    ['[x](<docs/my report.md>)', 'D:\\proj\\docs\\my report.md'],
    ['[x](report.md:12)', 'D:\\proj\\report.md'],
    ['[x](report.md#L3-L5)', 'D:\\proj\\report.md'],
    ['[x](C:\\x\\main.py:42)', 'C:\\x\\main.py'],
    ['[x](C:/x/main.py#L42)', 'C:/x/main.py'],
    ['[x](C:\\Users\\me\\.ssh\\config.md)', 'C:\\Users\\me\\.ssh\\config.md'],
    ['[x](file:///C:/x/a.py:3:4)', 'C:/x/a.py']
  ])('%s', (text, path) => {
    reply(text)
    fireEvent.click(screen.getByRole('link', { name: 'x' }))
    expect(opened()).toEqual([path])
  })

  it('opens an inline path with a line number', () => {
    reply('see `C:\\x\\main.py:42`')
    fireEvent.click(screen.getByRole('link', { name: 'C:\\x\\main.py:42' }))
    expect(opened()).toEqual(['C:\\x\\main.py'])
  })

  it('offers the file menu on a relative link', () => {
    reply('[x](docs/report.md)')
    fireEvent.contextMenu(screen.getByRole('link', { name: 'x' }))
    expect(screen.getByRole('menuitem', { name: 'Open in canvas' })).toBeTruthy()
  })

  it('says where the file is, and opens nothing here, for another machine’s chat', () => {
    useElsewhere.setState({ name: 'the other machine' })
    const toast = vi.fn()
    window.addEventListener('hw:toast', toast)
    reply('[x](docs/report.md)')
    fireEvent.click(screen.getByRole('link', { name: 'x' }))
    window.removeEventListener('hw:toast', toast)
    expect(opened()).toEqual([])
    expect((toast.mock.calls[0][0] as CustomEvent).detail).toBe('report.md is on the other machine, not on this computer.')
  })

  it.each(['[x](javascript:12)', '[x](javascript:alert(1).md)', '[x](%5C%5Cevil%5Cshare%5Ca.md)', '[x](data:text/html,a.md)', '[x](#top)', '[x](/etc/passwd.txt)'])('opens nothing for %s', text => {
    const link = reply(text).querySelector('a')
    if (link) fireEvent.click(link)
    expect(opened()).toEqual([])
  })

  it('opens a file a sub-agent handed back', () => {
    useChat.setState({ turn: { ...EMPTY_TURN, subs: [{ id: 'sub-1', index: 0, goal: 'g', status: 'completed', log: [], summary: '[x](C:\\x\\a.md)' }] } })
    render(<SubAgentWindow />)
    act(() => { useSubView.getState().open('sub-1') })
    fireEvent.click(screen.getByRole('button', { name: 'x' }))
    expect(opened()).toEqual(['C:\\x\\a.md'])
  })
})
