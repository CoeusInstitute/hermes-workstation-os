// @vitest-environment node
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const root = vi.hoisted(() => ({ downloads: '' }))
const disk = vi.hoisted(() => ({ otherDrive: false, full: false }))
vi.mock('node:fs/promises', async original => {
  const real = await original<typeof import('node:fs/promises')>()
  return {
    ...real,
    rename: async (from: string, to: string) => { if (disk.otherDrive && from.endsWith('.hwdownload')) throw Object.assign(new Error('cross-device'), { code: 'EXDEV' }); return real.rename(from, to) },
    copyFile: async (from: string, to: string) => { if (disk.full) { await real.writeFile(to, 'ha'); throw Object.assign(new Error('no space'), { code: 'ENOSPC' }) } return real.copyFile(from, to) }
  }
})
const electron = vi.hoisted(() => ({
  shell: { showItemInFolder: vi.fn(), openPath: vi.fn(async () => ''), trashItem: vi.fn(async (_path: string) => {}) },
  focused: true,
  dialog: { showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: ['C:\\from-windows.txt'] })), showSaveDialog: vi.fn(async () => ({ canceled: false, filePath: 'C:\\from-windows.txt' })) },
  quit: [] as (() => void)[]
}))
vi.mock('electron', () => ({
  shell: electron.shell, dialog: electron.dialog, BrowserWindow: { fromWebContents: () => (electron.focused ? { isFocused: () => true, isDestroyed: () => false } : null) },
  app: { getPath: () => root.downloads, on: (_e: string, f: () => void) => electron.quit.push(f) }
}))

import { atHand, holdDownload, initPicker, pickOpen, pickSave, showInExplorer, whileDriving } from '../src/main/picker'
import { acceptFilters, badName, matches, retype, withEnding } from '../src/shared/picker'

const dir = mkdtempSync(join(tmpdir(), 'hw-pick-'))
root.downloads = join(dir, 'Downloads')
mkdirSync(root.downloads)
const file = join(dir, 'a.txt')
writeFileSync(file, 'x')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const contents = Object.assign(new EventEmitter(), { send: vi.fn(), isDestroyed: () => false, isCrashed: () => false, isLoadingMainFrame: () => false })
let there = true
const win = Object.assign(new EventEmitter(), { webContents: contents, isDestroyed: () => false, isVisible: () => there, isMinimized: () => false, isFocused: () => true })
const handlers = new Map<string, any>()
initPicker({ handle: (c: string, f: any) => handlers.set(c, f), on: (c: string, f: any) => handlers.set(c, f) } as any, () => win as any)
const mine = { sender: contents }
/** The question main sent the window, as its picker would get it. */
const asked = async () => { await vi.waitFor(() => expect(contents.send).toHaveBeenCalled()); return contents.send.mock.calls.at(-1)![1] }
const shown = (id: string) => handlers.get('pick:shown')(mine, id)
const done = (id: string, answer: unknown) => handlers.get('pick:done')(mine, id, answer)
beforeEach(() => { contents.send.mockClear(); electron.dialog.showOpenDialog.mockClear(); electron.dialog.showSaveDialog.mockClear(); there = true })

describe('rev 125: the Workstation explorer answers where Windows opened a file window', () => {
  it('asks in the Workstation, and takes only what was asked for', async () => {
    const result = pickOpen(win as any, { properties: ['openFile'] })
    const ask = await asked()
    shown(ask.id)
    expect(ask).toMatchObject({ mode: 'open', multi: false, away: false })
    expect(await done(ask.id, { paths: [dir] })).toHaveProperty('error') // a folder is not a file
    expect(await done(ask.id, { paths: [file, file] })).toHaveProperty('error') // one was asked
    expect(await done(ask.id, { paths: ['\\\\server\\share\\x'] })).toHaveProperty('error')
    expect(await done(ask.id, { paths: [file] })).toEqual({ ok: true })
    expect(await result).toEqual({ canceled: false, filePaths: [file] })
    expect(electron.dialog.showOpenDialog).not.toHaveBeenCalled()
  })

  it('asks before replacing a file, and refuses names Windows cannot hold', async () => {
    const result = pickSave(win as any, { defaultPath: 'a.txt' })
    const { id } = await asked()
    shown(id)
    expect(await done(id, { paths: [join(dir, 'CON.txt')] })).toHaveProperty('error')
    expect(await done(id, { paths: [dir] })).toHaveProperty('error')
    expect(await done(id, { paths: [file] })).toEqual({ replace: true })
    expect(await done(id, { paths: [file], replace: true })).toEqual({ ok: true })
    expect(await result).toEqual({ canceled: false, filePath: file, replace: true })
  })

  it('refuses an answer from any other page', async () => {
    await expect(handlers.get('pick:done')({ sender: {} }, 'x', null)).rejects.toThrow(/workstation window only/)
  })

  it('opens Windows own window when the Workstation cannot: not on screen, silent, or asked for by the user', async () => {
    there = false
    expect((await pickOpen(win as any, {})).filePaths).toEqual(['C:\\from-windows.txt'])
    await showInExplorer(file)
    expect(electron.shell.showItemInFolder).toHaveBeenCalledWith(file)
    await showInExplorer(dir)
    expect(electron.shell.openPath).toHaveBeenCalledWith(dir)
    expect(contents.send).not.toHaveBeenCalled()

    there = true
    vi.useFakeTimers()
    const slow = pickSave(win as any, {})
    await vi.advanceTimersByTimeAsync(4100)
    expect((await slow).filePath).toBe('C:\\from-windows.txt')
    expect(contents.send).toHaveBeenLastCalledWith('pick:cancel', expect.any(String))
    vi.useRealTimers()

    contents.send.mockClear()
    const chosen = pickOpen(win as any, {})
    const { id } = await asked()
    shown(id)
    await done(id, { windows: true })
    expect((await chosen).filePaths).toEqual(['C:\\from-windows.txt'])
  })

  it('is cancelled when the question is withdrawn or the window reloads', async () => {
    const stop = new AbortController()
    const withdrawn = pickOpen(win as any, {}, { signal: stop.signal })
    shown((await asked()).id)
    stop.abort()
    expect(await withdrawn).toEqual({ canceled: true, filePaths: [] })
    contents.send.mockClear()
    const reloaded = pickOpen(win as any, {})
    shown((await asked()).id)
    const { id } = contents.send.mock.calls[0][1]
    contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }) // refused: the page stays, and so does the picker
    expect(await done(id, { paths: [dir] })).toHaveProperty('error')
    contents.emit('did-navigate')
    expect(await reloaded).toEqual({ canceled: true, filePaths: [] })
    expect(contents.send).toHaveBeenLastCalledWith('pick:cancel', id)
    expect(await done(id, { paths: [file] })).toHaveProperty('error') // never a silent "ok" for a choice nobody gets
    expect(await done(id, null)).toEqual({ ok: true })
    expect(electron.dialog.showOpenDialog).not.toHaveBeenCalled()
  })

  const download = (body = 'body') => Object.assign(new EventEmitter(), { path: '', getFilename: () => 'r.bin', getURL: () => 'https://x.example/r.bin', setSavePath(p: string) { this.path = p; writeFileSync(p, body) }, cancel: vi.fn(), resume: vi.fn(), canResume: () => true })
  const clean = () => { for (const f of readdirSync(root.downloads)) rmSync(join(root.downloads, f)) }

  it('holds a download under a temporary name and moves it where the user says, or removes it on cancel', async () => {
    clean()
    const item = download(), to = join(dir, 'saved.bin')
    const saving = holdDownload(item as any, null)!
    expect(item.path).toMatch(/\.hwdownload$/)
    const { id } = await asked()
    shown(id)
    item.emit('done', {}, 'completed')
    await done(id, { paths: [to] })
    expect(await saving).toEqual({ ok: true, path: to })
    expect(readFileSync(to, 'utf8')).toBe('body')

    contents.send.mockClear()
    const dropped = download()
    const cancelled = holdDownload(dropped as any, null)!
    const next = await asked()
    shown(next.id)
    await done(next.id, null)
    await vi.waitFor(() => expect(dropped.cancel).toHaveBeenCalled())
    dropped.emit('done', {}, 'cancelled')
    expect(await cancelled).toEqual({ ok: false, path: '' })
    expect(readdirSync(root.downloads)).toEqual([])
  })

  it('keeps a finished download when the window goes before the user answers, and leaves Windows to ask without one', async () => {
    clean()
    const item = download()
    const saving = holdDownload(item as any, null)!
    shown((await asked()).id)
    win.emit('closed')
    item.emit('done', {}, 'completed')
    expect(await saving).toEqual({ ok: true, path: join(root.downloads, 'r.bin') })
    there = false
    const plain = download()
    expect(holdDownload(plain as any, null)).toBeNull()
    expect(plain.path).toBe('')
  })

  it('never gives a half download its real name when the app quits', async () => {
    clean()
    const half = download()
    void holdDownload(half as any, null)
    shown((await asked()).id)
    for (const quit of electron.quit) quit()
    expect(existsSync(join(root.downloads, 'r.bin'))).toBe(false)
    half.emit('done', {}, 'interrupted')
  })

  it('never lets a second download of a name replace the first, which the user did not say', async () => {
    clean()
    electron.shell.trashItem.mockClear()
    const first = download('one'), second = download('two'), to = join(root.downloads, 'r.bin')
    const a = holdDownload(first as any, null)!
    const one = await asked()
    contents.send.mockClear()
    const b = holdDownload(second as any, null)!
    const two = await asked()
    for (const q of [one, two]) { shown(q.id); expect(await done(q.id, { paths: [to] })).toEqual({ ok: true }) } // neither file is there yet
    first.emit('done', {}, 'completed')
    await a
    second.emit('done', {}, 'completed')
    expect(await b).toEqual({ ok: true, path: join(root.downloads, 'r (1).bin') })
    expect([readFileSync(to, 'utf8'), readFileSync(join(root.downloads, 'r (1).bin'), 'utf8')]).toEqual(['one', 'two'])
    expect(electron.shell.trashItem).not.toHaveBeenCalled()
  })

  it('replaces only on the user\'s word, and what was there goes to the Recycle Bin', async () => {
    clean()
    electron.shell.trashItem.mockClear()
    const to = join(root.downloads, 'r.bin')
    writeFileSync(to, 'old')
    const item = download('new')
    const saving = holdDownload(item as any, null)!
    const { id } = await asked()
    shown(id)
    expect(await done(id, { paths: [to] })).toEqual({ replace: true })
    await done(id, { paths: [to], replace: true })
    item.emit('done', {}, 'completed')
    expect(await saving).toEqual({ ok: true, path: to })
    expect(electron.shell.trashItem).toHaveBeenCalledWith(to)
    expect(readFileSync(to, 'utf8')).toBe('new')
  })

  it.each([false, true])('saves to another drive whole or not at all (disk full: %s)', async full => {
    clean()
    Object.assign(disk, { otherDrive: true, full })
    const other = mkdtempSync(join(dir, 'drive-')), to = join(other, 'r.bin')
    const item = download('whole')
    const saving = holdDownload(item as any, null)!
    const { id } = await asked()
    shown(id)
    await done(id, { paths: [to] })
    item.emit('done', {}, 'completed')
    const out = await saving
    Object.assign(disk, { otherDrive: false, full: false })
    expect(out.ok).toBe(true)
    // Full: nothing under the real name or any other there, and the download is kept whole in Downloads.
    expect(readdirSync(other)).toEqual(full ? [] : ['r.bin'])
    expect(readFileSync(out.path, 'utf8')).toBe('whole')
    expect(readdirSync(root.downloads)).toHaveLength(full ? 1 : 0)
  })

  it('resumes a dropped download a few times, then gives it up in the open', async () => {
    clean()
    const item = download()
    vi.useFakeTimers()
    void holdDownload(item as any, null)
    for (let i = 0; i < 3; i += 1) { item.emit('updated', {}, 'interrupted'); await vi.advanceTimersByTimeAsync(2100) }
    expect(item.resume).toHaveBeenCalledTimes(3)
    expect(item.cancel).not.toHaveBeenCalled()
    item.emit('updated', {}, 'interrupted')
    expect(item.cancel).toHaveBeenCalled()
    item.emit('done', {}, 'cancelled')
    vi.useRealTimers()
  })

  it('takes no keyboard for a page the user is not at, or while Hermes works one', async () => {
    const page = { isDestroyed: () => false, isFocused: () => true, hostWebContents: null } as any
    expect(atHand(null)).toBe(false)
    expect(atHand({ ...page, isFocused: () => false })).toBe(false)
    electron.focused = false
    expect(atHand(page)).toBe(false) // the app itself is not in front
    electron.focused = true
    expect(atHand(page)).toBe(true)
    let finish = () => {}
    const act = whileDriving(new Promise<void>(r => { finish = r }))
    expect(atHand(page)).toBe(false)
    finish(); await act
    expect(atHand(page)).toBe(false) // and for a moment after, when the click's picker arrives
  })

  it('renames the ending with the file type, as Windows does', () => {
    const all = [{ name: 'Markdown', extensions: ['md'] }, { name: 'JSON', extensions: ['json'] }]
    expect(retype('talk.md', all[1], all)).toBe('talk.json')
    expect(retype('talk.v2', all[1], all)).toBe('talk.v2')
    expect(retype('talk.JSON', all[1], all)).toBe('talk.JSON')
  })

  it('reads what an upload field accepts, and does not filter on a kind it does not know', () => {
    expect(acceptFilters('.PDF, image/png')).toEqual([{ name: 'Accepted files', extensions: ['pdf', 'png'] }])
    expect(acceptFilters('.pdf, application/x-strange')).toEqual([])
    expect(acceptFilters('')).toEqual([])
    expect(matches('a.TAR.GZ', ['tar.gz'])).toBe(true)
    expect(withEnding('board', { name: 'x', extensions: ['tar.gz'] })).toBe('board.tar.gz')
    expect(withEnding('notes.txt', { name: 'x', extensions: ['md'] })).toBe('notes.txt')
    expect(badName('ok name.txt')).toBe('')
    expect(badName('a:b')).not.toBe('')
    expect(badName('end.')).not.toBe('')
  })

  it('leaves no file window of Windows outside that one place', () => {
    const users = (word: RegExp) => readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter(f => /\.tsx?$/.test(f) && word.test(readFileSync(join('src', f), 'utf8'))).map(f => f.replace(/\\/g, '/')).sort()
    expect(users(/dialog\.show(Open|Save)Dialog\(/)).toEqual(['main/picker.ts'])
    expect(users(/type="file"/)).toEqual([])
  })
})
