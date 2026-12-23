import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const fetched = vi.fn(async (_path: string, _opts?: unknown) => ({ ok: true }))
vi.mock('../src/main/hermesHttp', () => ({ hermesFetchJson: (path: string, opts?: unknown) => fetched(path, opts) }))

import { partitionFor } from '../src/main/browser'
import { joinEol, readForEdit, splitEol, writeEdited } from '../src/main/files'
import { mcpCommandLine, registerHermesApiIpc } from '../src/main/hermesApi'

const dir = mkdtempSync(join(tmpdir(), 'hw-rev34-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const bytes = (file: string) => readFileSync(file).toString('latin1')

describe('revision 34, a file is saved with the line endings and byte order mark it had', () => {
  it('an unedited save of a file that mixes line endings changes no byte', async () => {
    const file = join(dir, 'mixed.txt')
    const original = 'one\r\ntwo\nthree\r\n\r\nfive\nsix'
    writeFileSync(file, original)
    const { text } = await readForEdit(file)
    expect(text).toBe('one\ntwo\nthree\n\nfive\nsix')
    await writeEdited(file, text)
    expect(bytes(file)).toBe(original)
  })

  it('an edit in the middle leaves the endings of the lines around it alone', () => {
    const { text, eol } = splitEol('a\r\nb\nc\r\nd\ne\r\n')
    expect(text).toBe('a\nb\nc\nd\ne\n')
    // Line c is replaced by two lines: they take the commoner ending (CRLF, three of five); a, b, d, e keep theirs.
    expect(joinEol('a\nb\nC1\nC2\nd\ne\n', eol)).toBe('a\r\nb\nC1\r\nC2\r\nd\ne\r\n')
    // A line appended at the end, and a line removed from the start.
    expect(joinEol('a\nb\nc\nd\ne\nf', eol)).toBe('a\r\nb\nc\r\nd\ne\r\nf')
    expect(joinEol('b\nc\nd\ne\n', eol)).toBe('b\nc\r\nd\ne\r\n')
    // Two edits at once (found by the first real save: a line changed and a line added at the end): the untouched
    // line between them keeps its ending, and so does every line around a line moved up.
    const csv = splitEol('a,b\r\n1,2\n3,4\r\n5,6\n')
    expect(joinEol('a,b\n1,2\n3,4,edited\n5,6\n7,8\n', csv.eol)).toBe('a,b\r\n1,2\n3,4,edited\r\n5,6\n7,8\r\n')
    expect(joinEol('NEW\na\nb\nX\nd\nY\ne\n', eol)).toBe('NEW\r\na\r\nb\nX\r\nd\nY\r\ne\r\n')
  })

  it('a file with one kind of ending keeps it for every line, new ones included', () => {
    expect(joinEol('x\ny\nz', splitEol('x\r\ny').eol)).toBe('x\r\ny\r\nz')
    expect(joinEol('x\r\ny\nz', splitEol('x\ny').eol)).toBe('x\ny\nz')
    expect(splitEol('no breaks').eol).toBe('\n')
  })

  it('a byte order mark is not shown in the editor and is written back', async () => {
    const file = join(dir, 'bom.csv')
    writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a,b\r\n1,2\r\n')]))
    const { text } = await readForEdit(file)
    expect(text).toBe('a,b\n1,2\n')
    await writeEdited(file, 'a,b\n1,2\n3,4\n')
    expect(bytes(file)).toBe('\u00ef\u00bb\u00bfa,b\r\n1,2\r\n3,4\r\n')
    // A second save still knows about it; a file without one gets none.
    await writeEdited(file, 'a,b\n')
    expect(readFileSync(file).subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]))
    const plain = join(dir, 'plain.txt')
    writeFileSync(plain, 'x')
    await readForEdit(plain)
    await writeEdited(plain, 'y')
    expect(bytes(plain)).toBe('y')
  })
})

describe('revision 34, a page from disk does not share the signed-in browser session', () => {
  it('main picks the session from the address the webview starts at', () => {
    expect(partitionFor('https://mail.google.com/')).toBe('persist:hw-browser')
    expect(partitionFor('about:blank')).toBe('persist:hw-browser')
    for (const src of ['file:///C:/Users/x/report.html', 'FILE:///C:/x.pdf', ' file:///c:/a.html']) expect(partitionFor(src)).toBe('hw-file-pages')
    // Not persisted: nothing a delivered page stores outlives the window.
    expect(partitionFor('file:///x.html').startsWith('persist:')).toBe(false)
    expect(readFileSync('src/main/browser.ts', 'utf8')).toMatch(/webPreferences\.partition = partitionFor\(/)
  })
})

describe('revision 34, the conversation chord from anywhere, and a watcher that lets go of a reclaimed session', () => {
  it('Ctrl+Tab pressed inside a page or a terminal is handed to the window', async () => {
    const { shortcutKey } = await import('../src/main/browser')
    const { keyAction } = await import('../src/renderer/viewport/terminalLogic')
    const k = (key: string, o: object = {}) => ({ type: 'keyDown', control: true, alt: false, shift: false, key, ...o })
    expect(shortcutKey(k('Tab'))).toBe('tab')
    expect(shortcutKey(k('Tab', { shift: true }))).toBe('shift+tab')
    expect(shortcutKey(k('Tab', { control: false }))).toBeNull()
    expect(shortcutKey(k('Tab', { alt: true }))).toBeNull()
    expect(shortcutKey(k('t', { shift: true }))).toBeNull()
    const t = (o: object) => ({ type: 'keydown', ctrlKey: false, shiftKey: false, altKey: false, key: 'Tab', ...o })
    expect(keyAction(t({ ctrlKey: true }), false)).toBe('app')
    expect(keyAction(t({ ctrlKey: true, shiftKey: true }), false)).toBe('app')
    expect(keyAction(t({}), false)).toBe('shell') // a plain Tab is the shell's completion
    // The canvas takes only its own two chords from that channel (and none pressed in an explorer window), the strip takes the other two.
    expect(readFileSync('src/renderer/viewport/Viewport.tsx', 'utf8')).toMatch(/onShortcut\(key => \{ if \(\(key === 't' \|\| key === 'w'\) && forCanvas\(\)\) shortcutRef\.current\(key\) \}\)/)
    expect(readFileSync('src/renderer/sessions/SessionTabs.tsx', 'utf8')).toMatch(/onShortcut\(key => \{ if \(shownRef\.current && \(key === 'tab' \|\| key === 'shift\+tab'\)\)/)
  })

  it('a session Hermes reclaimed is no longer held by the watcher', async () => {
    const { adoptWatch, isWatched, resetWatch, useWatch, watchEvent } = await import('../src/renderer/sessions/watch')
    const { EMPTY_TURN } = await import('../src/renderer/chat/reduceTurn')
    resetWatch()
    adoptWatch('s-kept', 'sub-1', { ...EMPTY_TURN, busy: true })
    adoptWatch('s-gone', 'sub-2', { ...EMPTY_TURN, busy: true })
    watchEvent({ type: 'session.reclaimed', payload: { stored_session_id: 's-gone' } } as never)
    expect(isWatched('s-gone')).toBe(false)
    expect(useWatch.getState().turns['s-gone']).toBeUndefined()
    expect(isWatched('s-kept')).toBe(true)
    resetWatch()
  })
})

describe('revision 34, the command of a local MCP server is confirmed by main', () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const webContents = {}
  const event = { sender: webContents }
  const confirm = vi.fn(async (_line: string) => false)
  registerHermesApiIpc({ handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn) } as never,
    () => ({ isDestroyed: () => false, webContents }) as never, confirm)
  const add = (body: unknown) => handlers.get('cap:mcp-add')!(event, body)
  beforeEach(() => { fetched.mockClear(); confirm.mockClear() })

  it('shows the whole command line and sends nothing to Hermes when it is refused', async () => {
    confirm.mockResolvedValueOnce(false)
    expect(await add({ name: 'x', command: 'npx', args: ['-y', 'some-server'], env: { A: '1' } })).toEqual({ ok: false, error: 'Not added: the command was not confirmed.' })
    expect(confirm).toHaveBeenCalledWith('npx -y some-server')
    expect(fetched).not.toHaveBeenCalled()
  })

  it('adds it once accepted, and never asks for a remote server', async () => {
    confirm.mockResolvedValueOnce(true)
    await add({ name: 'x', command: 'node', args: ['s.js'] })
    expect(fetched).toHaveBeenCalledWith('/api/mcp/servers', expect.objectContaining({ method: 'POST', body: { name: 'x', command: 'node', args: ['s.js'] } }))
    fetched.mockClear(); confirm.mockClear()
    await add({ name: 'y', url: 'https://example.com/mcp', auth: 'none' })
    expect(confirm).not.toHaveBeenCalled()
    expect(fetched).toHaveBeenCalledTimes(1)
  })

  it('an artifact path in home-folder notation is resolved by main before the window gets it', async () => {
    const { homedir } = await import('node:os')
    fetched.mockImplementation((async (path: string) => (path.startsWith('/api/sessions?')
      ? { sessions: [{ id: 's1', title: 'T' }] }
      : { messages: [{ role: 'assistant', content: 'Saved to ~/out/report.pdf for you.', timestamp: 1 }] })) as never)
    const out = await handlers.get('artifacts:list')!(event) as { artifacts: Array<{ value: string }> }
    fetched.mockImplementation(async () => ({ ok: true }))
    expect(out.artifacts.map(a => a.value)).toEqual([join(homedir(), 'out/report.pdf')])
  })

  it('without a dialog to ask in, a command is refused', async () => {
    const lone = new Map<string, (...args: unknown[]) => unknown>()
    registerHermesApiIpc({ handle: (channel: string, fn: (...args: unknown[]) => unknown) => lone.set(channel, fn) } as never, () => ({ isDestroyed: () => false, webContents }) as never)
    expect(await lone.get('cap:mcp-add')!(event, { name: 'x', command: 'calc' })).toMatchObject({ ok: false })
    expect(fetched).not.toHaveBeenCalled()
    expect(mcpCommandLine({ name: 'x', url: 'https://e' })).toBe('')
    expect(mcpCommandLine({ command: '  ' })).toBe('')
  })

  it('the window keeps no confirmation of its own to be clicked by a script', () => {
    expect(readFileSync('src/renderer/plugins/CapabilitiesTab.tsx', 'utf8')).not.toMatch(/onfirmStdioAdd/)
    expect(readFileSync('src/main/index.ts', 'utf8')).toMatch(/dialog\.showMessageBox\(win, \{[\s\S]{0,200}defaultId: 1, cancelId: 1/)
  })
})
