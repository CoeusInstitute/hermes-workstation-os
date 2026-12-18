import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { isRunnable } from '../src/shared/canvasFiles'
import { closeRefusal, LOCK_MS } from '../src/shared/canvasPilot'
import { changeGroups } from '../src/renderer/viewport/projectLogic'
import { isInsideHermesHome, readForEdit, writeEdited } from '../src/main/files'
import { discardAll, readChanges, renameEntry } from '../src/main/project'

// Lets one test make `git diff` fail while `git status` still works (a real repository cannot be broken that narrowly).
const flags = vi.hoisted(() => ({ failDiff: false }))
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const execFile = ((cmd: string, args: string[], opts: unknown, cb: (...a: unknown[]) => void) => {
    if (flags.failDiff && /(^|[\\/])git(\.exe)?$/i.test(cmd) && args.includes('diff')) {
      queueMicrotask(() => cb(Object.assign(new Error('boom'), { code: 128 }), '', 'fatal: simulated diff failure'))
      return { stdin: { end() {} } }
    }
    return actual.execFile(cmd, args, opts as never, cb as never)
  }) as typeof actual.execFile
  return { ...actual, default: { ...actual, execFile }, execFile }
})

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')
let haveGit = true
try { execFileSync('git', ['--version']) } catch { haveGit = false }

const dir = mkdtempSync(join(tmpdir(), 'hw-audit36e-'))
const home = process.env.HERMES_HOME
afterAll(() => rmSync(dir, { recursive: true, force: true }))
afterEach(() => { flags.failDiff = false; if (home === undefined) delete process.env.HERMES_HOME; else process.env.HERMES_HOME = home })
const put = (path: string, text = 'x') => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text) }
const fresh = (name: string) => { const p = join(dir, name); mkdirSync(p, { recursive: true }); return p }

describe('audit 36, lane E', () => {
  it('E1: the login mark is set before main fills, and taken back only when the fill throws', () => {
    const host = read('src/renderer/viewport/bridgeHost.ts')
    const fill = host.slice(host.indexOf('async function loginFill('), host.indexOf('const FAR = ')) // its own function since revision 52: a browser window of its own runs it too
    expect(fill.indexOf('marks.filled = true')).toBeGreaterThan(0)
    expect(fill.indexOf('marks.filled = true')).toBeLessThan(fill.indexOf('logins.fill('))
    expect(fill).toMatch(/catch \(e\) \{ marks\.filled = had; throw e \}/)
  })

  it.skipIf(!haveGit)('E2: Discard all discards only the paths the window showed, and nothing when git lists others now', async () => {
    const repo = fresh('discard')
    const g = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
    g('init', '-q'); g('config', 'user.email', 't@example.com'); g('config', 'user.name', 'T'); g('config', 'core.autocrlf', 'false')
    put(join(repo, 'a.txt'), 'one\n'); g('add', '-A'); g('commit', '-q', '-m', 'first')
    put(join(repo, 'new1.txt'), 'n1')
    put(join(repo, 'new2.txt'), 'n2') // written after the list was read
    await expect(discardAll(repo, 'untracked', ['new1.txt'])).rejects.toThrow(/list changed since it was read.*Nothing was discarded/)
    await expect(discardAll(repo, 'untracked', undefined)).rejects.toThrow(/list changed/)
    await expect(discardAll(repo, 'untracked', ['new1.txt', 'invented.txt'])).rejects.toThrow(/list changed/)
    expect(existsSync(join(repo, 'new1.txt')) && existsSync(join(repo, 'new2.txt'))).toBe(true)
    expect(await discardAll(repo, 'untracked', ['new2.txt', 'new1.txt'])).toBe(2)
    expect(existsSync(join(repo, 'new1.txt')) || existsSync(join(repo, 'new2.txt'))).toBe(false)
    // The Changes group too: a second file edited after the list was read is kept.
    put(join(repo, 'a.txt'), 'edit\n'); put(join(repo, 'b.txt'), 'one\n'); g('add', 'b.txt'); g('commit', '-q', '-m', 'second'); put(join(repo, 'b.txt'), 'late\n')
    await expect(discardAll(repo, 'changes', ['a.txt'])).rejects.toThrow(/list changed/)
    expect(readFileSync(join(repo, 'b.txt'), 'utf8')).toBe('late\n')
  })

  it('E3: shell scripts and the launchers of other installed interpreters are never opened in their own app', () => {
    for (const ext of ['sh', 'bash', 'zsh', 'ksh', 'fish', 'command', 'pyz', 'pyc', 'ahk']) expect(isRunnable(`C:\\x\\run.${ext}`), ext).toBe(true)
    for (const ext of ['pyw', 'wsf', 'hta', 'scr', 'cpl', 'msc', 'reg', 'lnk', 'url', 'jar']) expect(isRunnable(`C:\\x\\run.${ext}`), ext).toBe(true) // already listed
    expect(isRunnable('C:\\x\\notes.md')).toBe(false)
    // Main and the window decide with the same list.
    expect(read('src/main/files-ipc.ts')).toMatch(/if \(isRunnable\(target\)\) throw/)
    expect(read('src/renderer/viewport/FileTab.tsx').match(/isRunnable\(path\) \? null/g)).toHaveLength(2)
  })

  it('E4: a file deleted while it holds edits is a conflict, and a forced save recreates it', async () => {
    const file = join(fresh('e4'), 'gone.txt')
    put(file, 'one\n')
    await readForEdit(file)
    unlinkSync(file)
    await expect(writeEdited(file, 'mine\n')).rejects.toMatchObject({ code: 'CHANGED_ON_DISK' })
    expect(existsSync(file)).toBe(false)
    await writeEdited(file, 'mine\n', true)
    expect(readFileSync(file, 'utf8')).toBe('mine\n')
  })

  it('E4: Hermes\'s home stays read-only even for a forced save', async () => {
    const root = fresh('e4-home'); process.env.HERMES_HOME = root
    const file = join(root, 'config.yaml'); put(file, 'a: 1\n')
    expect((await readForEdit(file)).readOnly).toBe(true)
    await expect(writeEdited(file, 'a: 2\n', true)).rejects.toThrow(/read-only/)
    expect(readFileSync(file, 'utf8')).toBe('a: 1\n')
  })

  it('E5: a caller never closes a conversation tab or a tab another session is working in; what it may open it may still close', () => {
    const open = { session: null, foreground: true }, behind = { session: 's-2', foreground: false }
    const now = 1_000_000
    // Before: only the graph was kept, so the open conversation could close a conversation tab and a tab in use.
    expect(closeRefusal({ kind: 'chat' }, open, undefined, now)).toMatch(/closed by the user/)
    expect(closeRefusal({ kind: 'web' }, open, { session: 's-2', at: now - 5_000 }, now)).toMatch(/working in this tab right now/)
    expect(closeRefusal({ kind: 'graph' }, open, undefined, now)).toMatch(/cannot be closed/)
    // Positive controls: closing is not driving. The window's own tabs a caller can open, it can close; a lock that ran out, or its own, is no lock.
    for (const kind of ['web', 'mail', 'file', 'terminal', 'artifacts', 'project', 'capabilities', 'plugin']) expect(closeRefusal({ kind }, open, undefined, now)).toBeNull()
    expect(closeRefusal({ kind: 'web' }, open, { session: 's-2', at: now - LOCK_MS - 1 }, now)).toBeNull()
    expect(closeRefusal({ kind: 'web', owner: 's-2' }, behind, { session: 's-2', at: now - 5_000 }, now)).toBeNull()
    expect(closeRefusal({ kind: 'project', owner: 's-2' }, behind, undefined, now)).toBeNull()
    // A session behind the window closes only what it opened.
    expect(closeRefusal({ kind: 'web' }, behind, undefined, now)).toMatch(/closes only tabs it opened/)
    expect(closeRefusal({ kind: 'web', owner: 's-3' }, behind, undefined, now)).toMatch(/closes only tabs it opened/)
    // The bridge asks that one rule, before it closes anything.
    const host = read('src/renderer/viewport/bridgeHost.ts')
    const close = host.slice(host.indexOf("case 'close'"), host.indexOf("case 'activate'"))
    expect(close.indexOf('closeRefusal(')).toBeGreaterThan(0)
    expect(close.indexOf('closeRefusal(')).toBeLessThan(close.indexOf('state.close('))
    expect(close).toMatch(/pilots\.get\(tab\.id\)/)
  })

  it('E6: a late answer for a folder is dropped when a newer read of it was started', () => {
    const tab = read('src/renderer/viewport/ProjectTab.tsx')
    expect(tab).toMatch(/asked\.current\.set\(dir, mine\)/)
    expect(tab).toMatch(/if \(fresh\(\)\) setListings/)
  })

  it('E2: the Project tab reads again when a turn ends in any conversation, and sends the paths it showed', () => {
    const tab = read('src/renderer/viewport/ProjectTab.tsx')
    expect(tab).toMatch(/liveStores\(\)\.map\(s => s\.subscribe/)
    expect(tab).toMatch(/window\.project\.discardAll\(root, group, paths\)/)
    expect(read('src/preload/index.ts')).toMatch(/discardAll: \(root: string, group: string, shown: string\[\]\) => ipcRenderer\.invoke\('project:discard-all', root, group, shown\)/)
  })

  it('A2: a file that does not survive the line-ending round trip opens read-only with the reason, and is never saved', async () => {
    const root = fresh('a2')
    const python = join(root, 'py.txt'); put(python, 'a\r\r\nb\r\n') // what text mode writes on Windows
    const stray = join(root, 'stray.txt'); put(stray, 'a\r\nb\nc\r\r\nd\n')
    const plain = join(root, 'plain.txt'); put(plain, 'a\r\nb\r\n')
    for (const file of [python, stray]) {
      const r = await readForEdit(file)
      expect(r.readOnly).toBe(true)
      expect(r.why).toMatch(/mixes line endings in a way the editor cannot write back unchanged/)
      await expect(writeEdited(file, r.text + 'more\n', true)).rejects.toThrow(/not opened/)
    }
    expect(readFileSync(python, 'utf8')).toBe('a\r\r\nb\r\n')
    const ok = await readForEdit(plain)
    expect(ok.readOnly).toBeUndefined()
    await writeEdited(plain, 'a\nb\nc\n')
    expect(readFileSync(plain, 'utf8')).toBe('a\r\nb\r\nc\r\n')
    // An earlier good read of the same path does not leave a save open once the file turns bad.
    await readForEdit(plain); writeFileSync(plain, 'x\r\r\ny\r\n')
    expect((await readForEdit(plain)).readOnly).toBe(true)
    await expect(writeEdited(plain, 'z\n', true)).rejects.toThrow(/not opened/)
  })

  it.skipIf(!haveGit)('A3: a git diff that fails is said in `note`, not shown as a list with empty diffs', async () => {
    const repo = fresh('a3')
    const g = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
    g('init', '-q'); g('config', 'user.email', 't@example.com'); g('config', 'user.name', 'T'); g('config', 'core.autocrlf', 'false')
    put(join(repo, 'a.txt'), 'one\n'); g('add', '-A'); g('commit', '-q', '-m', 'first'); put(join(repo, 'a.txt'), 'two\n')
    const ok = await readChanges(repo, 'uncommitted', undefined)
    expect(ok.repo && ok.note).toBe('')
    flags.failDiff = true
    const bad = await readChanges(repo, 'uncommitted', undefined)
    expect(bad.repo && bad.entries.map(e => e.path)).toEqual(['a.txt'])
    expect(bad.repo && bad.note).toMatch(/could not be read.*simulated diff failure/)
    // The note is drawn with a list too, not only with an empty one.
    expect(read('src/renderer/viewport/ProjectTab.tsx')).toMatch(/repo\?\.note && groups\.length \?/)
  })

  it('A5: under a named profile the Hermes root is protected too, and a sibling folder is not', async () => {
    const base = fresh('a5')
    const root = join(base, 'hermes'); const profile = join(root, 'profiles', 'work')
    put(join(profile, 'config.yaml')); put(join(root, 'config.yaml')); put(join(root, '.env')); put(join(root, 'hermes-agent', 'run.py'))
    put(join(base, 'hermes2', 'notes.txt')); put(join(base, 'other', 'notes.txt'))
    process.env.HERMES_HOME = profile
    for (const p of [join(profile, 'config.yaml'), join(root, 'config.yaml'), join(root, '.env'), join(root, 'hermes-agent', 'run.py'), root]) expect(isInsideHermesHome(p), p).toBe(true)
    for (const p of [join(base, 'hermes2', 'notes.txt'), join(base, 'other', 'notes.txt'), base]) expect(isInsideHermesHome(p), p).toBe(false)
    // The project service shares the guard: nothing in the root is renamed, an ordinary sibling is.
    await expect(renameEntry(base, join(root, 'hermes-agent', 'run.py'), 'x.py')).rejects.toThrow(/Hermes/)
    await renameEntry(base, join(base, 'other', 'notes.txt'), 'renamed.txt')
    expect(existsSync(join(base, 'other', 'renamed.txt'))).toBe(true)
    // The write guard of the editor too.
    await readForEdit(join(root, '.env'))
    await expect(writeEdited(join(root, '.env'), 'k=v\n', true)).rejects.toThrow(/read-only/)
  })

  it('S-2: a scope with no rows draws no group heading, so the note or the sentence shows', () => {
    expect(changeGroups([], 'lastTurn', '', '')).toEqual([])
    expect(changeGroups([], 'branch', '', '')).toEqual([])
    expect(changeGroups([{ x: 'M', y: '.', path: 'a.txt' }], 'branch', '', '').map(g => [g.title, g.rows.length])).toEqual([['Branch', 1]])
  })
})
