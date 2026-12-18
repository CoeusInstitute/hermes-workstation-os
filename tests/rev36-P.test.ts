import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { canMove, parentOf, remap, renameEnd, within } from '../src/renderer/viewport/projectLogic'
import { checkName, commitMessage, discard, discardAll, moveEntry, renameEntry, trashEntry } from '../src/main/project'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')
let haveGit = true
try { execFileSync('git', ['--version']) } catch { haveGit = false }

const dir = mkdtempSync(join(tmpdir(), 'hw-rev36-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
afterEach(() => { delete process.env.HERMES_HOME })
const put = (path: string, text = 'x') => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text) }
const fresh = (name: string) => { const p = join(dir, name); mkdirSync(p, { recursive: true }); return p }

describe('revision 36, project: a new name is one plain segment', () => {
  it('accepts ordinary names, refuses separators, dots, reserved names, trailing dot or space', () => {
    for (const ok of ['notes.md', 'a b', '.env', 'résumé.txt', 'com10', 'console.log']) expect(checkName(ok)).toBe(ok)
    for (const bad of ['', '.', '..', 'a/b', 'a\\b', '..\\x', 'a:b', 'a*', 'a?', 'a"', 'a<', 'a>', 'a|', 'a\nb', 'dot.', 'space ', ' lead', 'CON', 'nul.txt', 'Lpt1', 'com9.log', 'x'.repeat(256), null, 7]) {
      expect(() => checkName(bad as never), JSON.stringify(bad)).toThrow()
    }
  })
})

describe('revision 36, project: rename and move through real files', () => {
  it('renames a file and a folder in place, and a case-only change is allowed', async () => {
    const root = fresh('rename')
    put(join(root, 'a.txt'), 'A'); put(join(root, 'sub', 'in.txt'), 'IN')
    await renameEntry(root, join(root, 'a.txt'), 'b.txt')
    expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('A')
    await renameEntry(root, 'sub', 'Sub2') // a path relative to the folder works as an absolute one does
    expect(readFileSync(join(root, 'Sub2', 'in.txt'), 'utf8')).toBe('IN')
    await renameEntry(root, join(root, 'b.txt'), 'B.txt')
    expect(readdirSync(root).sort()).toEqual(['B.txt', 'Sub2'])
  })
  it('never overwrites: a taken name is refused and both files keep their text', async () => {
    const root = fresh('overwrite')
    put(join(root, 'a.txt'), 'A'); put(join(root, 'b.txt'), 'B'); mkdirSync(join(root, 'dir'))
    await expect(renameEntry(root, join(root, 'a.txt'), 'b.txt')).rejects.toThrow(/already exists/)
    await expect(renameEntry(root, join(root, 'a.txt'), 'dir')).rejects.toThrow(/already exists/)
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('A')
    expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('B')
    await expect(moveEntry(root, join(root, 'a.txt'), root)).rejects.toThrow(/already in that folder/)
    put(join(root, 'dir', 'a.txt'), 'OTHER')
    await expect(moveEntry(root, join(root, 'a.txt'), join(root, 'dir'))).rejects.toThrow(/already exists/)
    expect(readFileSync(join(root, 'dir', 'a.txt'), 'utf8')).toBe('OTHER')
  })
  it('refuses a name with a separator, a path that leaves the folder, the folder itself and something that is not there', async () => {
    const root = fresh('bounds'); const outside = fresh('bounds-outside')
    put(join(root, 'a.txt')); put(join(outside, 'o.txt'))
    for (const name of ['../x', 'sub/x', 'sub\\x', 'NUL']) await expect(renameEntry(root, join(root, 'a.txt'), name)).rejects.toThrow()
    await expect(renameEntry(root, join(outside, 'o.txt'), 'p.txt')).rejects.toThrow(/outside/)
    await expect(renameEntry(root, '../bounds-outside/o.txt', 'p.txt')).rejects.toThrow(/outside/)
    await expect(renameEntry(root, root, 'x')).rejects.toThrow()
    await expect(renameEntry(root, join(root, 'gone.txt'), 'x')).rejects.toThrow(/not there/)
    await expect(renameEntry('relative/folder', 'a.txt', 'x')).rejects.toThrow(/absolute/)
    expect(readdirSync(outside)).toEqual(['o.txt'])
  })
  it('moves a file into a folder and into the folder itself, never a folder into itself or its own child', async () => {
    const root = fresh('move')
    put(join(root, 'a.txt'), 'A'); put(join(root, 'top', 'deep', 'f.txt'), 'F'); mkdirSync(join(root, 'other'))
    await moveEntry(root, join(root, 'a.txt'), join(root, 'other'))
    expect(existsSync(join(root, 'a.txt'))).toBe(false)
    expect(readFileSync(join(root, 'other', 'a.txt'), 'utf8')).toBe('A')
    await moveEntry(root, join(root, 'other', 'a.txt'), root)
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('A')
    await expect(moveEntry(root, join(root, 'top'), join(root, 'top'))).rejects.toThrow(/into itself/)
    await expect(moveEntry(root, join(root, 'top'), join(root, 'top', 'deep'))).rejects.toThrow(/into itself/)
    await expect(moveEntry(root, join(root, 'a.txt'), join(root, 'a.txt'))).rejects.toThrow(/not a folder/)
    await expect(moveEntry(root, join(root, 'a.txt'), fresh('move-outside'))).rejects.toThrow(/outside/)
    expect(readFileSync(join(root, 'top', 'deep', 'f.txt'), 'utf8')).toBe('F')
  })
})

describe('revision 36, project: Hermes\'s own folder is protected in both directions, next to a control that is changed', () => {
  const setup = (name: string) => {
    const root = fresh(name)
    const home = join(root, 'holder', 'hermes-home')
    put(join(home, 'config.yaml'), 'secret'); put(join(root, 'holder', 'ordinary.txt'), 'plain'); put(join(root, 'ordinary.txt'), 'plain')
    mkdirSync(join(root, 'target'))
    process.env.HERMES_HOME = home
    return { root, home }
  }
  it('rename: inside the folder and a folder that holds it are refused, an ordinary sibling is renamed', async () => {
    const { root, home } = setup('home-rename')
    await expect(renameEntry(root, join(home, 'config.yaml'), 'c.yaml')).rejects.toThrow(/Hermes/)
    await expect(renameEntry(root, home, 'elsewhere')).rejects.toThrow(/Hermes/)
    await expect(renameEntry(root, join(root, 'holder'), 'moved-holder')).rejects.toThrow(/Hermes/)
    await renameEntry(root, join(root, 'holder', 'ordinary.txt'), 'renamed.txt')
    expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toBe('secret')
    expect(existsSync(join(root, 'holder', 'renamed.txt'))).toBe(true)
  })
  it('move: out of it, in to it and a holder of it are refused, an ordinary file is moved', async () => {
    const { root, home } = setup('home-move')
    await expect(moveEntry(root, join(home, 'config.yaml'), join(root, 'target'))).rejects.toThrow(/Hermes/)
    await expect(moveEntry(root, join(root, 'holder'), join(root, 'target'))).rejects.toThrow(/Hermes/)
    await expect(moveEntry(root, join(root, 'ordinary.txt'), home)).rejects.toThrow(/Hermes/)
    await moveEntry(root, join(root, 'ordinary.txt'), join(root, 'target'))
    expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toBe('secret')
    expect(existsSync(join(root, 'target', 'ordinary.txt'))).toBe(true)
    expect(existsSync(join(home, 'ordinary.txt'))).toBe(false)
  })
  it('the Recycle Bin gets an ordinary file, and never the root, a missing path, something in Hermes\'s folder or a holder of it', async () => {
    const { root, home } = setup('home-trash')
    const bin = vi.fn(async () => {}) // the real bin is never used from a test
    await trashEntry(root, join(root, 'ordinary.txt'), bin)
    expect(bin).toHaveBeenCalledTimes(1)
    expect(bin).toHaveBeenCalledWith(join(root, 'ordinary.txt'))
    expect(existsSync(join(root, 'ordinary.txt'))).toBe(true) // the injected bin does not delete: nothing here removes for good
    for (const bad of [root, join(root, 'gone.txt'), home, join(home, 'config.yaml'), join(root, 'holder')]) await expect(trashEntry(root, bad, bin), bad).rejects.toThrow()
    expect(bin).toHaveBeenCalledTimes(1)
    await expect(trashEntry(root, join(root, 'holder', 'ordinary.txt'), async () => { throw new Error('The bin is full') })).rejects.toThrow(/bin is full/)
    expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toBe('secret')
  })
})

describe.skipIf(!haveGit)('revision 36, project: Discard all and the written commit message, through real git', () => {
  const repo = join(dir, 'repo')
  const g = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  const text = (name: string) => readFileSync(join(repo, name), 'utf8')
  mkdirSync(repo)
  g('init', '-q'); g('config', 'user.email', 't@example.com'); g('config', 'user.name', 'T'); g('config', 'core.autocrlf', 'false')
  for (const n of ['a.txt', 'b.txt', 'staged.txt', 'both.txt']) writeFileSync(join(repo, n), 'one\n')
  g('add', '-A'); g('commit', '-q', '-m', 'first')

  it('Changes: every changed file goes back, a staged-only file and the staged half of a half-staged one stay', async () => {
    writeFileSync(join(repo, 'a.txt'), 'edit\n'); writeFileSync(join(repo, 'b.txt'), 'edit\n')
    writeFileSync(join(repo, 'staged.txt'), 'staged\n'); g('add', 'staged.txt')
    writeFileSync(join(repo, 'both.txt'), 'in the index\n'); g('add', 'both.txt'); writeFileSync(join(repo, 'both.txt'), 'in the tree\n')
    writeFileSync(join(repo, 'new.txt'), 'new\n')
    expect(await discardAll(repo, 'changes', ['a.txt', 'b.txt', 'both.txt'])).toBe(3)
    expect(text('a.txt')).toBe('one\n'); expect(text('b.txt')).toBe('one\n')
    expect(text('staged.txt')).toBe('staged\n')
    expect(text('both.txt')).toBe('in the index\n')
    expect(g('diff', '--cached', '--name-only').split('\n').filter(Boolean).sort()).toEqual(['both.txt', 'staged.txt'])
    expect(text('new.txt')).toBe('new\n') // Untracked is its own group
    expect(await discardAll(repo, 'changes', [])).toBe(0)
  })
  it('Untracked: new files and folders go, tracked and staged files stay, and an unknown group is refused', async () => {
    mkdirSync(join(repo, 'newdir')); writeFileSync(join(repo, 'newdir', 'f.txt'), 'f')
    writeFileSync(join(repo, 'a.txt'), 'edit again\n')
    await expect(discardAll(repo, 'staged', [])).rejects.toThrow()
    await expect(discardAll(repo, undefined, [])).rejects.toThrow()
    expect(await discardAll(repo, 'untracked', ['new.txt', 'newdir/'])).toBe(2)
    expect(existsSync(join(repo, 'new.txt'))).toBe(false)
    expect(existsSync(join(repo, 'newdir'))).toBe(false)
    expect(text('a.txt')).toBe('edit again\n')
    expect(text('staged.txt')).toBe('staged\n')
    g('checkout', '--', 'a.txt')
  })
  it('stops at the first failure and says which file and how many went before it', async () => {
    writeFileSync(join(repo, 'a.txt'), 'edit\n'); writeFileSync(join(repo, 'b.txt'), 'edit\n')
    writeFileSync(join(repo, '.git', 'index.lock'), '') // git cannot check out while this is there: every file fails
    try {
      await expect(discardAll(repo, 'changes', ['a.txt', 'b.txt'])).rejects.toThrow(/Stopped at a\.txt.*\(0 of 2 discarded\)/s)
      expect(text('a.txt')).toBe('edit\n'); expect(text('b.txt')).toBe('edit\n')
    } finally { rmSync(join(repo, '.git', 'index.lock')) }
    expect(await discardAll(repo, 'changes', ['a.txt', 'b.txt'])).toBe(2)
  })
  it('a new folder that holds Hermes\'s folder is refused before anything is deleted, and a repository inside it is read only', async () => {
    mkdirSync(join(repo, 'holder', 'home'), { recursive: true }); writeFileSync(join(repo, 'holder', 'home', 'k.txt'), 'key')
    writeFileSync(join(repo, 'plain.txt'), 'p')
    process.env.HERMES_HOME = join(repo, 'holder', 'home')
    await expect(discardAll(repo, 'untracked', ['holder/', 'plain.txt'])).rejects.toThrow(/holder\/: .*Hermes.*Nothing was discarded/s)
    await expect(discard(repo, 'holder/')).rejects.toThrow(/Hermes/)
    expect(text('plain.txt')).toBe('p'); expect(readFileSync(join(repo, 'holder', 'home', 'k.txt'), 'utf8')).toBe('key')
    delete process.env.HERMES_HOME
    const inside = join(dir, 'hermes-inside')
    mkdirSync(inside); execFileSync('git', ['init', '-q'], { cwd: inside }); writeFileSync(join(inside, 'x.txt'), 'x')
    process.env.HERMES_HOME = inside
    await expect(discardAll(inside, 'untracked', ['x.txt'])).rejects.toThrow(/Hermes/)
    expect(readFileSync(join(inside, 'x.txt'), 'utf8')).toBe('x')
    delete process.env.HERMES_HOME
    rmSync(join(repo, 'holder'), { recursive: true, force: true }); rmSync(join(repo, 'plain.txt'))
  })

  const gateway = (answer: unknown = { text: '  feat: x\n' }) => {
    const calls: Array<{ method: string; params: any }> = []
    return { calls, gw: { request: vi.fn(async (method: string, params?: Record<string, unknown>) => { calls.push({ method, params }); return answer }) } }
  }
  it('asks llm.oneshot with the commit_message template, the staged diff only, the last subjects and the open conversation', async () => {
    writeFileSync(join(repo, 'a.txt'), 'STAGED-LINE\n'); g('add', 'a.txt'); writeFileSync(join(repo, 'b.txt'), 'UNSTAGED-LINE\n')
    const { calls, gw } = gateway()
    expect(await commitMessage(repo, 'old text', 'live-1', gw)).toBe('feat: x')
    expect(calls).toHaveLength(1)
    const { method, params } = calls[0]
    expect(method).toBe('llm.oneshot')
    expect(params).toMatchObject({ template: 'commit_message', temperature: 0.8, session_id: 'live-1' })
    expect(Object.keys(params.variables).sort()).toEqual(['avoid', 'diff', 'recent_commits'])
    expect(params.variables).toMatchObject({ avoid: 'old text', recent_commits: 'first' })
    expect(params.variables.diff).toContain('+STAGED-LINE')
    expect(params.variables.diff).not.toContain('UNSTAGED-LINE')
    expect((await commitMessage(repo, 'y'.repeat(5000), null, gateway().gw), 'no id is sent without one').length).toBeGreaterThan(0)
    const two = gateway(); await commitMessage(repo, 'y'.repeat(5000), null, two.gw)
    expect(two.calls[0].params.variables.avoid).toHaveLength(1000)
    expect('session_id' in two.calls[0].params).toBe(false)
    g('reset', '-q'); g('checkout', '--', 'a.txt', 'b.txt')
  })
  it('cuts a large staged diff at 60 KB and says so, and asks nothing when nothing is staged or Hermes has no text', async () => {
    writeFileSync(join(repo, 'big.txt'), `${'0123456789abcdef'.repeat(8)}\n`.repeat(2000)); g('add', 'big.txt')
    const { calls, gw } = gateway()
    await commitMessage(repo, '', null, gw)
    const diff: string = calls[0].params.variables.diff
    expect(diff.length).toBeLessThan(60 * 1024 + 100)
    expect(diff).toMatch(/\\ diff cut at 60 KB: the rest is not shown\n$/)
    g('reset', '-q')
    const idle = gateway()
    await expect(commitMessage(repo, '', null, idle.gw)).rejects.toThrow(/Nothing is staged/)
    expect(idle.gw.request).not.toHaveBeenCalled()
    g('add', 'big.txt')
    await expect(commitMessage(repo, '', null, gateway({ text: '  ' }).gw)).rejects.toThrow(/no message/)
    await expect(commitMessage(repo, '', null, undefined)).rejects.toThrow(/not connected/)
    await expect(commitMessage(repo, '', null, { request: async () => { throw new Error('one-shot generation failed: no provider') } })).rejects.toThrow(/no provider/)
    g('reset', '-q')
  })
})

describe('revision 36, project: tree paths', () => {
  it('finds the holder, keeping the spelling of the folder that is shown', () => {
    expect(parentOf('C:\\p\\a\\b.txt', 'C:\\p')).toBe('C:\\p\\a')
    expect(parentOf('C:\\p\\b.txt', 'C:\\p')).toBe('C:\\p')
    expect(parentOf('C:\\b.txt', 'C:\\')).toBe('C:\\')
    expect(parentOf('/h/p/b.txt', '/h/P/')).toBe('/h/P/')
  })
  it('a path moves with the folder it was under, and only with that one', () => {
    expect(within('/a/b/c', '/a/b')).toBe(true)
    expect(within('/a/bc', '/a/b')).toBe(false)
    expect(remap('/a/b/c/d', '/a/b', '/a/x')).toBe('/a/x/c/d')
    expect(remap('/a/bc', '/a/b', '/a/x')).toBe('/a/bc')
    expect(remap('C:\\a\\b', 'C:\\a\\b', 'C:\\a\\x')).toBe('C:\\a\\x')
  })
  it('a drop is offered only where main could do it', () => {
    const root = 'C:\\p'
    expect(canMove('C:\\p\\a.txt', 'C:\\p\\d', root)).toBe(true)
    expect(canMove('C:\\p\\d\\a.txt', root, root)).toBe(true)
    expect(canMove('C:\\p\\a.txt', root, root)).toBe(false) // where it already is
    expect(canMove('C:\\p\\d\\a.txt', 'C:\\p\\d', root)).toBe(false)
    expect(canMove('C:\\p\\d', 'C:\\p\\d', root)).toBe(false) // into itself
    expect(canMove('C:\\p\\d', 'C:\\p\\d\\e\\f', root)).toBe(false) // into its own child
    expect(canMove('C:\\p\\d', 'C:\\p\\dd', root)).toBe(true) // a longer name is not a child
  })
  it('a file is renamed without its extension selected, a folder whole', () => {
    expect(renameEnd('notes.md', false)).toBe(5)
    expect(renameEnd('a.tar.gz', false)).toBe(5)
    expect(renameEnd('.env', false)).toBe(4)
    expect(renameEnd('Makefile', false)).toBe(8)
    expect(renameEnd('v1.2', true)).toBe(4)
  })
})

describe('revision 36, project: the wiring', () => {
  const main = read('src/main/project.ts')
  const tab = read('src/renderer/viewport/ProjectTab.tsx')
  it('every new channel is exposed by the preload, typed, and goes through the checked handle', () => {
    const preload = read('src/preload/index.ts')
    const exposed = preload.slice(preload.indexOf("exposeInMainWorld('project'"))
    for (const channel of ['project:discard-all', 'project:rename', 'project:move', 'project:trash', 'project:message']) {
      expect(main).toContain(`handle('${channel}'`)
      expect(exposed).toContain(`'${channel}'`)
    }
    const types = read('src/shared/types.ts')
    for (const name of ['discardAll', 'rename', 'move', 'trash', 'message']) expect(types).toMatch(new RegExp(`\\b${name}\\(root: string`))
  })
  it('the bin is Electron\'s, behind the guards; nothing here deletes for good, and the message goes through the gateway given to main', () => {
    expect(main).toMatch(/shell\.trashItem\(path\)/)
    expect(main).not.toMatch(/\b(unlink|rmSync|rm|rmdir)\(/)
    expect(main).toMatch(/registerProjectIpc\(ipcMain: Electron\.IpcMain, getWindow: \(\) => Electron\.BrowserWindow \| null, gateway\?: Gateway\)/)
    expect(main).toContain("gw.request('llm.oneshot'")
    expect(main).toMatch(/template: 'commit_message'/)
    expect(tab).not.toMatch(/window\.gw|gw\.request|llm\.oneshot/) // the window never sends the diff, nor reaches the method
  })
  it('the tab recycles and discards all only on a second click, renames inline, and drags with both payloads', () => {
    expect(tab).toMatch(/if \(two\.confirm\(`recycle:\$\{row\.path\}`\)\) recycle\(row\)/)
    expect(tab).toMatch(/if \(two\.confirm\(id\)\) void run\('', async \(\) => \{ const done = await window\.project\.discardAll/)
    expect(tab).toMatch(/if \(message\.trim\(\) && !two\.confirm\('write-message'\)\) return/)
    expect(tab).toMatch(/e\.key === 'F2' \|\| e\.key === 'Delete'/)
    expect(tab).toMatch(/setData\('text\/plain', referenceFor\(row\.path, row\.dir\)\)/)
    expect(tab).toMatch(/setData\(MOVE_TYPE, row\.path\)/)
    expect(tab).toMatch(/Recycle \{row\.name\}\?/)
    expect(tab).toMatch(/window\.project\.message\(root, message, useChat\.getState\(\)\.sessionId/)
    expect(tab).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|oklch\(|setInterval|setTimeout/)
  })
  it('a change is never optimistic: the folders it touched are read again whatever the answer', () => {
    expect(tab).toMatch(/try \{ await action\(\); then\?\.\(\) \} catch \(e\) \{ setNote\(\{ text: ipcMessage\(e\), bad: true \}\) \}\s+await Promise\.all\(\[\.\.\.new Set\(dirs\)\]\.map\(load\)\)/)
  })
  it('the drop target is told by degree in the stylesheet, with no colour literal', () => {
    const css = read('src/renderer/styles/base.css')
    expect(css).toMatch(/\.proj-row\[data-drop='true'\], \.proj-tree\[data-drop='true'\] \{ background: var\(--plate2\); \}/)
  })
})
