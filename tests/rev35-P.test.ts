import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { drivable, refusal, tabLine, visibleInTag, workstationTag } from '../src/shared/canvasPilot'
import {
  changeGroups, diffLines, flatten, formatSize, isDim, joinPath, type Listing, pushRoot, readRoots, referenceFor, splitDiff, tailPath, treeKey
} from '../src/renderer/viewport/projectLogic'
import { forgetTurnBases, turnBase, watchTurns } from '../src/renderer/viewport/projectTurn'
import { openProject, tabTitle, useTabs } from '../src/renderer/viewport/useTabs'
import { commit, discard, insideRoot, listDir, parseNameStatus, parseStatus, push, readChanges, sortEntries, stage, unstage, untrackedDiff } from '../src/main/project'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')
const plan = (...args: string[]) => JSON.parse(execFileSync(process.execPath, ['cli/canvas.mjs', '--plan', ...args], { encoding: 'utf8' }))
const NUL = '\0'

let haveGit = true
try { execFileSync('git', ['--version']) } catch { haveGit = false }

describe('revision 35, project: git status is read as git wrote it', () => {
  it('reads the branch line, a renamed file, a path with spaces, an untracked folder and a conflict', () => {
    const text = [
      '# branch.oid 1111111111111111111111111111111111111111', '# branch.head feature/x', '# branch.upstream origin/feature/x', '# branch.ab +2 -1',
      '1 .M N... 100644 100644 100644 aaaa bbbb src/a b.ts',
      '2 R. N... 100644 100644 100644 aaaa bbbb R100 new name.ts', 'old name.ts',
      '1 A. N... 000000 100644 100644 0000 cccc added.txt',
      'u UU N... 100644 100644 100644 100644 a b c conflicted file.txt',
      '? new dir/', '? plain.txt', ''
    ].join(NUL)
    const s = parseStatus(text)
    expect(s).toMatchObject({ branch: 'feature/x', detached: false, upstream: 'origin/feature/x', ahead: 2, behind: 1, oid: '1111111111111111111111111111111111111111' })
    expect(s.entries).toEqual([
      { x: '.', y: 'M', path: 'src/a b.ts' },
      { x: 'R', y: '.', path: 'new name.ts', from: 'old name.ts' },
      { x: 'A', y: '.', path: 'added.txt' },
      { x: 'U', y: 'U', path: 'conflicted file.txt', conflict: true },
      { x: '?', y: '?', path: 'new dir/' },
      { x: '?', y: '?', path: 'plain.txt' }
    ])
  })

  it('a detached head has no branch, and a repository without a commit has no head', () => {
    const s = parseStatus(['# branch.oid (initial)', '# branch.head (detached)', ''].join(NUL))
    expect(s).toMatchObject({ branch: null, detached: true, oid: null, upstream: null, ahead: 0, behind: 0 })
  })

  it('reads name-status output with a rename that carries both names', () => {
    expect(parseNameStatus(['M', 'a b.txt', 'R100', 'old.txt', 'new.txt', 'D', 'gone.txt', ''].join(NUL))).toEqual([
      { x: 'M', y: '.', path: 'a b.txt' }, { x: 'R', y: '.', path: 'new.txt', from: 'old.txt' }, { x: 'D', y: '.', path: 'gone.txt' }
    ])
  })
})

describe('revision 35, project: the diff is cut into files and counted by addDiff only', () => {
  const diff = [
    'diff --git a/src/a b.ts b/src/a b.ts', 'index 1..2 100644', '--- a/src/a b.ts', '+++ b/src/a b.ts\t', '@@ -1,2 +1,3 @@', ' keep', '-old', '+new', '+more',
    'diff --git a/old.txt b/new.txt', 'similarity index 100%', 'rename from old.txt', 'rename to new.txt',
    'diff --git a/img.png b/img.png', 'Binary files a/img.png and b/img.png differ', ''
  ].join('\n')
  it('splits by file, names a renamed file by its new name', () => {
    expect([...splitDiff(diff).keys()]).toEqual(['src/a b.ts', 'new.txt', 'img.png'])
  })
  it('rows carry the counts of their own diff, none for a rename, a binary file or an untracked one', () => {
    const entries = [
      { x: '.', y: 'M', path: 'src/a b.ts' }, { x: 'R', y: '.', path: 'new.txt', from: 'old.txt' }, { x: '.', y: 'M', path: 'img.png' }, { x: '?', y: '?', path: 'dir/' }
    ]
    const groups = changeGroups(entries, 'uncommitted', diff.replace(/img[\s\S]*$/, ''), diff)
    expect(groups.map(g => [g.id, g.rows.map(r => r.name)])).toEqual([['staged', ['new.txt']], ['changes', ['img.png', 'a b.ts']], ['untracked', ['dir/']]])
    const changes = groups[1].rows
    expect(changes[1]).toMatchObject({ added: 2, removed: 1, where: 'src', letter: 'M' })
    expect(changes[0]).toMatchObject({ added: null, binary: true })
    expect(groups[0].rows[0]).toMatchObject({ added: null, from: 'old.txt', letter: 'R' })
    expect(groups[2].rows[0]).toMatchObject({ added: null, letter: 'U' })
  })
  it('the other two scopes are one read-only group, and a conflict is a Changes row with its own letter', () => {
    expect(changeGroups([{ x: 'M', y: '.', path: 'a.ts' }, { x: '?', y: '?', path: 'n.ts' }], 'lastTurn', '', '')).toMatchObject([{ id: 'scope', title: 'Last turn', rows: [{ letter: 'M' }, { letter: 'U' }] }])
    expect(changeGroups([{ x: 'U', y: 'U', path: 'c.ts', conflict: true }], 'uncommitted', '', '')).toMatchObject([{ id: 'changes', rows: [{ letter: '!', conflict: true }] }])
  })
  it('a diff to draw drops the file header, keeps the hunks and says how many lines it left out', () => {
    const lines = diffLines([...diff.split('\n').slice(0, 9), ...Array.from({ length: 1600 }, () => '+x')].join('\n'))
    expect(lines.lines[0]).toEqual({ kind: 'hunk', text: '@@ -1,2 +1,3 @@' })
    expect(lines.lines.slice(1, 4).map(l => l.kind)).toEqual(['ctx', 'del', 'add'])
    expect(lines.lines).toHaveLength(1500)
    expect(lines.more).toBeGreaterThan(0)
  })
})

describe('revision 35, project: the file tree', () => {
  const entry = (name: string, dir = false) => ({ name, dir, size: 10, mtimeMs: 1 })
  const root = 'C:\\proj'
  const list = (...names: Array<[string, boolean?]>): Listing => ({ entries: names.map(([n, d]) => entry(n, d)), total: names.length, capped: false })
  const listings: Record<string, Listing> = {
    [root]: list(['src', true], ['.git', true], ['node_modules', true], ['readme.md']),
    [joinPath(root, 'src')]: list(['deep', true], ['main.ts'])
  }
  it('folders come first and names read in order (file2 before file10), a listing cut at the cap keeps the folders', () => {
    expect(sortEntries([entry('b.txt'), entry('file10'), entry('zdir', true), entry('file2'), entry('Adir', true)]).map(e => e.name)).toEqual(['Adir', 'zdir', 'b.txt', 'file2', 'file10'])
  })
  it('one level per open folder; dot-folders and node_modules are shown but greyed', () => {
    const rows = flatten(root, listings, new Set([joinPath(root, 'src')]), '')
    expect(rows.map(r => `${r.depth}${r.name}`)).toEqual(['0src', '1deep', '1main.ts', '0.git', '0node_modules', '0readme.md'])
    expect(rows.filter(r => r.dim).map(r => r.name)).toEqual(['.git', 'node_modules'])
    expect(isDim('.env')).toBe(true)
    expect(isDim('src')).toBe(false)
  })
  it('an open folder that is not loaded yet says so, a capped listing says how many are missing', () => {
    const rows = flatten(root, { [root]: { ...list(['a', true]), capped: true, total: 2500, entries: Array.from({ length: 2000 }, (_, i) => entry(i ? `f${i}` : 'a', i === 0)) } }, new Set([joinPath(root, 'a')]), '')
    expect(rows[1]).toMatchObject({ kind: 'note', text: 'Loading' })
    expect(rows[rows.length - 1].text).toContain('500 more entries')
  })
  it('the filter narrows the loaded rows and keeps the folders on the way to a match, open', () => {
    const rows = flatten(root, listings, new Set(), 'MAIN')
    expect(rows.map(r => [r.name, r.open])).toEqual([['src', true], ['main.ts', false]])
    expect(flatten(root, listings, new Set(), 'nothing')).toEqual([])
  })
  it('arrows move, Right opens a folder and steps into it, Left closes or goes up, Enter opens a file', () => {
    const src = joinPath(root, 'src')
    const closed = flatten(root, listings, new Set(), '')
    expect(treeKey(closed, null, 'ArrowDown')).toEqual({ cursor: src })
    expect(treeKey(closed, src, 'ArrowRight')).toEqual({ open: src })
    expect(treeKey(closed, src, 'Enter')).toEqual({ open: src })
    const opened = flatten(root, listings, new Set([src]), '')
    expect(treeKey(opened, src, 'ArrowRight')).toEqual({ cursor: joinPath(src, 'deep') })
    expect(treeKey(opened, joinPath(src, 'main.ts'), 'ArrowLeft')).toEqual({ cursor: src })
    expect(treeKey(opened, src, 'ArrowLeft')).toEqual({ close: src })
    expect(treeKey(opened, joinPath(src, 'main.ts'), 'Enter')).toEqual({ file: joinPath(src, 'main.ts') })
    expect(treeKey(opened, joinPath(root, 'readme.md'), 'ArrowDown')).toBeNull()
    expect(treeKey(opened, null, 'End')).toEqual({ cursor: joinPath(root, 'readme.md') })
  })
})

describe('revision 35, project: small helpers', () => {
  it('Add to chat writes the reference text Hermes expands, quoted when the path has a space', () => {
    expect(referenceFor('C:\\proj\\a.ts', false)).toBe('@file:C:\\proj\\a.ts ')
    expect(referenceFor('C:\\my proj\\a.ts', false)).toBe('@file:`C:\\my proj\\a.ts` ')
    expect(referenceFor('C:\\my proj\\src', true)).toBe('@folder:`C:\\my proj\\src` ')
  })
  it('the recent folders are the last five, newest first, each once whatever its spelling', () => {
    let list: string[] = []
    for (const dir of ['C:\\a', 'C:\\b', 'C:\\c', 'C:\\d', 'C:\\e', 'C:\\f']) list = pushRoot(list, dir)
    expect(list).toEqual(['C:\\f', 'C:\\e', 'C:\\d', 'C:\\c', 'C:\\b'])
    expect(pushRoot(list, 'c:/C/')).toEqual(['c:/C/', 'C:\\f', 'C:\\e', 'C:\\d', 'C:\\b'])
    expect(pushRoot(['C:\\a', 'C:\\b'], 'c:\\B\\')).toEqual(['c:\\B\\', 'C:\\a'])
    expect(readRoots('not json')).toEqual([])
    expect(readRoots('[1,"C:\\\\x",""]')).toEqual(['C:\\x'])
  })
  it('sizes and a long path are short', () => {
    expect([formatSize(12), formatSize(2048), formatSize(5 * 1024 * 1024), formatSize(1500 * 1024)]).toEqual(['12 B', '2.0 KB', '5.0 MB', '1.5 MB'])
    expect(tailPath('C:\\Users\\user\\Documents\\work\\project\\src\\deep', 30)).toBe('…\\work\\project\\src\\deep')
    expect(tailPath('C:\\short', 30)).toBe('C:\\short')
  })
})

describe('revision 35, project: Last turn compares with HEAD as the turn began', () => {
  beforeEach(() => forgetTurnBases())
  const make = () => {
    let listener: (s: any, p: any) => void = () => {}
    return { chat: { subscribe: (fn: typeof listener) => { listener = fn; return () => {} } }, fire: (s: any, p: any) => listener(s, p) }
  }
  const state = (busy: boolean, sessionId: string | null = 's1') => ({ sessionId, turn: { busy } })
  it('notes HEAD when the turn in the open conversation starts, and never when the conversation just changed', async () => {
    const { chat, fire } = make()
    const head = vi.fn(async (cwd: string) => (cwd.endsWith('app') ? 'abc1234' : null))
    watchTurns(chat, id => (id === 's1' ? 'C:\\work\\app' : undefined), head)
    fire(state(true, 's2'), state(false, 's1')) // another conversation opened, already running
    fire(state(false), state(true)) // a turn ended
    expect(head).not.toHaveBeenCalled()
    fire(state(true), state(false))
    await Promise.resolve()
    expect(head).toHaveBeenCalledWith('C:\\work\\app')
    expect(turnBase('c:/work/app/')).toBe('abc1234')
    expect(turnBase('C:\\work\\other')).toBeUndefined()
    expect(turnBase(null)).toBeUndefined()
  })
  it('a folder without a repository leaves no baseline, and only the eight newest folders are kept', async () => {
    const { chat, fire } = make()
    let n = 0
    watchTurns(chat, () => `C:\\w${n}`, async cwd => (cwd.endsWith('w3') ? null : `sha${cwd.slice(-1)}1111`))
    for (n = 0; n < 11; n += 1) { fire(state(true), state(false)); await Promise.resolve(); await Promise.resolve() }
    expect(turnBase('C:\\w3')).toBeUndefined()
    expect(turnBase('C:\\w0')).toBeUndefined()
    expect(turnBase('C:\\w10')).toBeDefined()
  })
})

describe('revision 35, project: a path must stay inside the folder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw-rev35-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'root')
  const outside = join(dir, 'outside')
  mkdirSync(join(root, 'sub'), { recursive: true })
  mkdirSync(outside)
  writeFileSync(join(root, 'sub', 'a.txt'), 'a')
  writeFileSync(join(outside, 'secret.txt'), 's')

  it('accepts a file and a file that is gone, in the folder', () => {
    expect(insideRoot(root, 'sub/a.txt')).toBe(join(root, 'sub', 'a.txt'))
    expect(insideRoot(root, 'sub/deleted.txt')).toBe(join(root, 'sub', 'deleted.txt'))
  })
  it('refuses .., the folder itself, an absolute path, a path on another drive and a bad value', () => {
    for (const bad of ['../outside/secret.txt', 'sub/../../outside/secret.txt', '.', '', outside, join(outside, 'secret.txt'), null, 7]) expect(() => insideRoot(root, bad as never)).toThrow()
    if (process.platform === 'win32') expect(() => insideRoot(root, root.startsWith('C:') ? 'D:\\x.txt' : 'C:\\x.txt')).toThrow()
    expect(() => insideRoot(root, 'a\0b')).toThrow()
  })
  it('refuses a junction (or link) that leads out of the folder, for a file and for one that is not there yet', () => {
    try { symlinkSync(outside, join(root, 'link'), 'junction') } catch { return } // no right to make links: nothing to prove here
    expect(() => insideRoot(root, 'link/secret.txt')).toThrow(/outside/)
    expect(() => insideRoot(root, 'link/new.txt')).toThrow(/outside/)
    expect(() => insideRoot(root, 'link')).toThrow(/outside/)
  })
  it('lists one level, folders first, and says how many there are when it stops at 2000', async () => {
    const many = join(dir, 'many')
    mkdirSync(join(many, 'zzz-folder'), { recursive: true })
    for (let i = 0; i < 2010; i += 1) writeFileSync(join(many, `f${String(i).padStart(4, '0')}.txt`), 'x')
    const out = await listDir(many)
    expect(out).toMatchObject({ total: 2011, capped: true })
    expect(out.entries).toHaveLength(2000)
    expect(out.entries[0]).toMatchObject({ name: 'zzz-folder', dir: true })
    expect(out.entries[1]).toMatchObject({ name: 'f0000.txt', dir: false, size: 1 })
    await expect(listDir('relative/path')).rejects.toThrow(/absolute/)
    await expect(listDir('\\\\server\\share')).rejects.toThrow(/absolute/)
  })
})

describe.skipIf(!haveGit)('revision 35, project: the working tree through real git', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw-rev35-git-'))
  afterAll(() => { delete process.env.HERMES_HOME; rmSync(dir, { recursive: true, force: true }) })
  const repo = join(dir, 'repo')
  const g = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  const result = async (scope: 'uncommitted' | 'lastTurn' | 'branch' = 'uncommitted', base?: string) => {
    const out = await readChanges(repo, scope, base)
    if (!out.repo) throw new Error(`not a repo: ${out.error}`)
    return out
  }
  mkdirSync(repo)
  g('init', '-q')
  g('config', 'user.email', 'test@example.com'); g('config', 'user.name', 'Test'); g('config', 'core.autocrlf', 'false')
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  g('add', '-A'); g('commit', '-q', '-m', 'first')
  const first = g('rev-parse', 'HEAD').trim()
  writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n')
  writeFileSync(join(repo, 'b c.txt'), 'x\ny\n')
  mkdirSync(join(repo, 'new dir'))
  writeFileSync(join(repo, 'new dir', 'f.txt'), 'f\n')
  g('add', 'b c.txt')

  it('a folder that is not a repository is said so quietly, a missing one is not mistaken for one', async () => {
    expect(await readChanges(dir, 'uncommitted', undefined)).toMatchObject({ repo: false, none: true })
    expect(await readChanges(join(dir, 'nowhere'), 'uncommitted', undefined)).toMatchObject({ repo: false, none: false })
  })
  it('reads staged, changed and untracked files with the counts of their own diffs', async () => {
    const out = await result()
    expect(out).toMatchObject({ branch: expect.any(String), detached: false, ahead: 0, behind: 0, locked: false, cut: false })
    const groups = changeGroups(out.entries, 'uncommitted', out.staged, out.changes)
    expect(groups.map(x => [x.id, x.rows.map(r => `${r.letter} ${r.path} +${r.added} -${r.removed}`)])).toEqual([
      ['staged', ['A b c.txt +2 -0']], ['changes', ['M a.txt +1 -0']], ['untracked', ['U new dir/ +null -null']]
    ])
  })
  it('the all-added diff of an untracked file, and nothing for a folder; a staged folder lists its files', async () => {
    writeFileSync(join(repo, 'plain.txt'), 'p\n')
    const one = await untrackedDiff(repo, 'plain.txt')
    expect(one.text).toContain('+p')
    expect(one.note).toBe('')
    expect(await untrackedDiff(repo, 'new dir/')).toMatchObject({ text: '', note: expect.stringMatching(/new folder/) })
    await expect(untrackedDiff(repo, 'a.txt')).rejects.toThrow(/tracked/)
    await stage(repo, 'new dir/')
    expect((await result()).entries.find(e => e.path === 'new dir/f.txt')).toMatchObject({ x: 'A' })
    await unstage(repo, 'new dir/f.txt')
    expect((await result()).entries.find(e => e.path === 'new dir/')).toMatchObject({ x: '?' })
    rmSync(join(repo, 'plain.txt'))
  })
  it('only a path git lists as changed is touched, and never one outside the repository', async () => {
    await expect(stage(repo, '../x.txt')).rejects.toThrow(/outside/)
    await expect(stage(repo, 'not-listed.txt')).rejects.toThrow(/no longer lists/)
    await expect(discard(repo, '*.txt')).rejects.toThrow(/no longer lists/) // a pattern is a file name, never a pattern
    await expect(stage(repo, 7 as never)).rejects.toThrow()
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('one\ntwo\n')
  })
  it('stages, unstages and discards one file; a file that is only staged is never discarded', async () => {
    await stage(repo, 'a.txt')
    expect((await result()).entries.find(e => e.path === 'a.txt')).toMatchObject({ x: 'M', y: '.' })
    await expect(discard(repo, 'a.txt')).rejects.toThrow(/only staged/)
    await unstage(repo, 'a.txt')
    expect((await result()).entries.find(e => e.path === 'a.txt')).toMatchObject({ x: '.', y: 'M' })
    await discard(repo, 'a.txt')
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('one\n')
    await discard(repo, 'new dir/') // a new folder is deleted
    expect(existsSync(join(repo, 'new dir'))).toBe(false)
    await expect(discard(repo, 'b c.txt')).rejects.toThrow(/only staged/)
  })
  it('a commit message goes in on stdin: quotes, a dollar and a command substitution stay text, and an empty one is refused', async () => {
    const message = 'fix "quotes" $(echo pwned) `x` && rm -rf\n\nbody line'
    await expect(commit(repo, '   ')).rejects.toThrow(/message/)
    await commit(repo, message)
    expect(g('log', '-1', '--format=%B').trim()).toBe(message)
    await expect(commit(repo, 'again')).rejects.toThrow(/Nothing is staged/)
  })
  it('Last turn compares with the commit it was given, Branch with the base branch, and a bad base is no base', async () => {
    writeFileSync(join(repo, 'later.txt'), 'l\n')
    const out = await result('lastTurn', first)
    expect(out.entries.map(e => `${e.x} ${e.path}`).sort()).toEqual(['A b c.txt', 'U later.txt'.replace('U', '?')].sort())
    expect(out.changes).toContain('+y')
    expect((await result('lastTurn', undefined)).note).toMatch(/No turn has started/)
    expect((await result('lastTurn', '--output=/x')).note).toMatch(/No turn has started/) // never an option
    expect((await result('lastTurn', 'nothexnothex')).entries).toEqual([])
    expect(await result('branch')).toMatchObject({ entries: [], changes: '' })
  })
  it('nothing in Hermes\'s own folder is staged, discarded or committed from here', async () => {
    const home = join(dir, 'hermes-home')
    const inside = join(home, 'proj')
    mkdirSync(inside, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: inside })
    writeFileSync(join(inside, 'x.txt'), 'x')
    process.env.HERMES_HOME = home
    const out = await readChanges(inside, 'uncommitted', undefined)
    expect(out).toMatchObject({ repo: true, locked: true })
    await expect(stage(inside, 'x.txt')).rejects.toThrow(/Hermes/)
    await expect(stage(inside, null)).rejects.toThrow(/Hermes/)
    await expect(discard(inside, 'x.txt')).rejects.toThrow(/Hermes/)
    await expect(commit(inside, 'm')).rejects.toThrow(/Hermes/)
    await expect(push(inside)).rejects.toThrow(/Hermes/)
    expect(readFileSync(join(inside, 'x.txt'), 'utf8')).toBe('x')
    delete process.env.HERMES_HOME
  })
})

describe('revision 35, project: the tab is wired as Artifacts is, and no Hermes session can drive it', () => {
  beforeEach(() => useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {}, fresh: {}, rev: {} }))
  it('opens one tab, named Project, and a second open goes back to it', () => {
    openProject(); openProject()
    const { tabs, active } = useTabs.getState()
    expect(tabs.filter(t => t.kind === 'project')).toHaveLength(1)
    expect(active).toBe('project')
    expect(tabs.map(tabTitle)).toEqual(['Graph', 'Project'])
  })
  it('the canvas command opens it, the prompt tag names it, and it is shown but never driven', () => {
    expect(plan('open', 'project')).toEqual({ action: 'open', body: { kind: 'project' } })
    expect(plan('open', 'project', '--bg')).toEqual({ action: 'open', body: { kind: 'project', background: true } })
    expect(visibleInTag('project')).toBe(true)
    expect(drivable('project')).toBe(false)
    const tag = workstationTag([{ id: 'project', n: 2, kind: 'project', title: 'Project', active: true }], [])
    expect(tag).toContain('2 project (in view)')
    expect(tag).toContain('load workstation-canvas')
    expect(tabLine({ id: 'project', n: 2, kind: 'project', title: 'Project', active: false })).toBe('2 project')
    for (const foreground of [true, false]) expect(refusal({ kind: 'project', owner: undefined }, { session: 's', foreground }, undefined, 0)).toMatch(/cannot be driven/)
  })
  it('the bridge opens and reads it like Artifacts, and the window draws it', () => {
    const host = read('src/renderer/viewport/bridgeHost.ts')
    expect(host).toMatch(/kind === 'project'\) \{\s*id = state\.openProject\(quiet\)/)
    expect(host).toMatch(/tab\.kind === 'artifacts' \|\| tab\.kind === 'project'/)
    const view = read('src/renderer/viewport/Viewport.tsx')
    expect(view).toMatch(/tab\.kind === 'project' \? \(mounted\(tab\.id\) \? <ProjectTab active=\{tab\.id === active\} \/>/)
    expect(view).toMatch(/openProject, 'files, changes'/)
    expect(read('cli/canvas.mjs')).toMatch(/low === 'project'\) return \{ kind: 'project'/)
  })
})

describe('revision 35, project: main reaches the window only, and the window reaches only what main lists', () => {
  const main = read('src/main/project.ts')
  const channels = [...main.matchAll(/handle\('(project:[a-z-]+)'/g)].map(m => m[1]).sort()
  it('every channel the preload exposes is registered, behind the window check, and nothing else is', () => {
    const preload = read('src/preload/index.ts')
    const exposed = [...preload.slice(preload.indexOf("exposeInMainWorld('project'")).matchAll(/'(project:[a-z-]+)'/g)].map(m => m[1]).sort()
    expect(channels).toHaveLength(15) // rev 36 added discard-all, rename, move, trash and message
    expect(exposed).toEqual(channels)
    expect(main).toMatch(/e\.sender !== win\.webContents\) throw/)
    expect(main).not.toMatch(/ipcMain\.handle\('project/) // every channel goes through the checked `handle`
    expect(read('src/main/index.ts')).toMatch(/registerProjectIpc\(ipcMain, \(\) => win/) // rev 36: main may also hand it the gateway
  })
  it('git runs by execFile with fixed arguments: no shell, the message on stdin, literal pathspecs', () => {
    expect(main).toMatch(/execFile\(command/)
    expect(main).not.toMatch(/execSync|shell: true|spawn\(|(?<![.\w])exec\(/) // a RegExp's `.exec(` is fine, a bare exec( is not
    expect(main).toMatch(/\['commit', '-F', '-'\], \{ input:/)
    expect(main).toContain("'--literal-pathspecs'")
    expect(main).toMatch(/GIT_TERMINAL_PROMPT: '0'/)
    expect(main).toContain('isInsideHermesHome')
    expect(main).toContain('assertSafeLocalPath')
  })
  it('the tab calls no gateway method, discards only on a second click, and takes its colours from the tokens', () => {
    const tab = read('src/renderer/viewport/ProjectTab.tsx')
    expect(tab).not.toMatch(/window\.gw|gw\.request/)
    expect(tab).toMatch(/useTwoClick/)
    expect(tab).toMatch(/if \(two\.confirm\(`discard:\$\{r\.key\}`\)\)/)
    expect(tab).toMatch(/dispatchEvent\(new CustomEvent\('hw:compose', \{ detail: referenceFor/)
    expect(tab).toContain('window.files.pickDirectory')
    expect(tab).toContain('hermes-workstation:v1:project-roots')
    expect(tab).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|oklch\(|setInterval|setTimeout/)
  })
})
