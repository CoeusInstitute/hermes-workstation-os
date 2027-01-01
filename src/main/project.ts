import { execFile } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { lstat, readdir, rename as moveFile, stat } from 'node:fs/promises'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ProjectChange, ProjectChanges, ProjectEntry, ProjectList, ProjectScope } from '../shared/types'
import { assertSafeLocalPath, hermesHomes, isInsideHermesHome } from './files'

/** The Project tab's service (Desktop does the same in its own Electron main: `git-review-ops.ts`). Git runs with fixed
 *  arguments through `execFile`, never a shell; the window supplies only a folder, a scope, a commit's text (on stdin) and
 *  repo-relative paths that git itself lists as changed and that stay inside the repository. */

const LIST_CAP = 2000
const DIFF_CAP = 400 * 1024
// Hermes's commit_message template reads at most 12,000 characters of it (agent/oneshot.py), so this is the most worth sending.
const MESSAGE_DIFF_CAP = 60 * 1024
// Literal pathspecs: a file called `a*b` or `:(top)x` is that file, not a pattern. No fsmonitor hook and no external diff
// driver: a repository's own config must not run a program for a look at its status.
const GIT = ['--literal-pathspecs', '-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false']
const SCOPES = new Set<ProjectScope>(['uncommitted', 'lastTurn', 'branch'])
const SHA = /^[0-9a-f]{7,64}$/i

interface Ran { code: number; stdout: string; stderr: string }

/** Every absolute PATH folder's copy of `name`, in PATH order. A relative entry is skipped: it means the folder the child starts in. */
export const toolFiles = (name: string, pathEnv: string = process.env.PATH ?? ''): string[] =>
  pathEnv.split(delimiter).map(d => d.replace(/^"|"$/g, '')).filter(d => d && isAbsolute(d)).map(d => join(d, process.platform === 'win32' ? `${name}.exe` : name)).filter(f => existsSync(f))
const sameDir = (a: string, b: string): boolean => (process.platform === 'win32' ? real(a).toLowerCase() === real(b).toLowerCase() : real(a) === real(b))
/** The first of `files` that does not sit in the repository folder, which a repository could fill with its own `git.exe`. */
export const pickTool = (files: string[], cwd: string): string | null => files.find(f => !sameDir(dirname(f), cwd)) ?? null
const toolCache = new Map<string, string[]>()
/** On Windows a bare command name is looked for in the child's working folder first (the repository): run a path found by walking PATH instead. */
function toolFor(name: string, cwd: string): string | null {
  let files = toolCache.get(name)
  if (!files?.length) toolCache.set(name, files = toolFiles(name))
  return pickTool(files, cwd)
}

function run(tool: string, cwd: string, args: string[], opts: { input?: string; timeout?: number } = {}): Promise<Ran> {
  return new Promise(done => {
    const command = toolFor(tool, cwd)
    if (!command) return done({ code: -1, stdout: '', stderr: tool === 'git' ? 'Git was not found on this computer.' : 'The GitHub CLI (gh) was not found. Install it and run gh auth login.' })
    const child = execFile(command, tool === 'git' ? [...GIT, ...args] : args, {
      cwd, windowsHide: true, timeout: opts.timeout ?? 30_000, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8',
      // No terminal to ask for a password in: a push that wants one fails with a message instead of hanging.
      // English git messages are matched for the `none` flag below, whatever the Windows display language.
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LANGUAGE: 'C' }
    }, (error, stdout, stderr) => {
      const e = error as unknown as { code?: string | number; killed?: boolean } | null
      if (e?.code === 'ENOENT') return done({ code: -1, stdout: '', stderr: tool === 'git' ? 'Git was not found on this computer.' : 'The GitHub CLI (gh) was not found. Install it and run gh auth login.' })
      if (e?.killed) return done({ code: -1, stdout: String(stdout ?? ''), stderr: 'It took too long and was stopped.' })
      done({ code: !e ? 0 : typeof e.code === 'number' ? e.code : -1, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
    child.stdin?.end(opts.input ?? '')
  })
}
const git = (cwd: string, args: string[], opts?: Parameters<typeof run>[3]) => run('git', cwd, args, opts)
/** Git's own words for a failure, short enough to show. */
const tidy = (r: Ran): string => (r.stderr.trim() || r.stdout.trim() || 'git failed').split('\n').filter(line => !/^warning: /.test(line)).join('\n').slice(-500)
const need = (r: Ran): Ran => { if (r.code !== 0) throw new Error(tidy(r)); return r }

/** `git status --porcelain=v2 --branch -z`: the branch line facts and one entry per changed path. Paths are the repository's. */
export function parseStatus(text: string): { branch: string | null; detached: boolean; oid: string | null; upstream: string | null; ahead: number; behind: number; entries: ProjectChange[] } {
  const out = { branch: null as string | null, detached: false, oid: null as string | null, upstream: null as string | null, ahead: 0, behind: 0, entries: [] as ProjectChange[] }
  const parts = text.split('\0')
  // The path is the last field and may hold spaces: split off the first n-1 fields only.
  const fields = (record: string, n: number): string[] => { const f: string[] = []; let rest = record; for (let i = 1; i < n; i += 1) { const k = rest.indexOf(' '); f.push(rest.slice(0, k)); rest = rest.slice(k + 1) } f.push(rest); return f }
  for (let i = 0; i < parts.length; i += 1) {
    const rec = parts[i]
    if (!rec) continue
    if (rec.startsWith('# ')) {
      const [key, ...rest] = rec.slice(2).split(' ')
      const value = rest.join(' ')
      if (key === 'branch.head') { out.detached = value === '(detached)'; out.branch = out.detached ? null : value }
      else if (key === 'branch.oid') out.oid = value === '(initial)' ? null : value
      else if (key === 'branch.upstream') out.upstream = value
      else if (key === 'branch.ab') { const hit = /^\+(\d+) -(\d+)$/.exec(value); if (hit) { out.ahead = Number(hit[1]); out.behind = Number(hit[2]) } }
    } else if (rec[0] === '?') out.entries.push({ x: '?', y: '?', path: rec.slice(2) })
    else if (rec[0] === '1') { const f = fields(rec, 9); out.entries.push({ x: f[1][0], y: f[1][1], path: f[8] }) }
    else if (rec[0] === '2') { const f = fields(rec, 10); i += 1; out.entries.push({ x: f[1][0], y: f[1][1], path: f[9], from: parts[i] }) }
    else if (rec[0] === 'u') { const f = fields(rec, 11); out.entries.push({ x: f[1][0], y: f[1][1], path: f[10], conflict: true }) }
  }
  return out
}

/** `git diff --name-status -z -M`: one entry per path, a rename with its old name. Only the letter is known, so it is `x`. */
export function parseNameStatus(text: string): ProjectChange[] {
  const t = text.split('\0')
  const out: ProjectChange[] = []
  for (let i = 0; i < t.length;) {
    const code = t[i++]
    if (!code) continue
    if (code[0] === 'R' || code[0] === 'C') { const from = t[i++]; out.push({ x: code[0], y: '.', path: t[i++], from }) }
    else out.push({ x: code[0], y: '.', path: t[i++] })
  }
  return out.filter(e => e.path)
}

const capDiff = (text: string, cap = DIFF_CAP): { text: string; cut: boolean } => {
  if (text.length <= cap) return { text, cut: false }
  const head = text.slice(0, cap)
  return { text: `${head.slice(0, head.lastIndexOf('\n') + 1)}\\ diff cut at ${cap / 1024} KB: the rest is not shown\n`, cut: true }
}

/** Folders first, then names in the order people read them (file2 before file10). The listing is cut at LIST_CAP after this, so the cut keeps folders. */
export function sortEntries<T extends { name: string; dir: boolean }>(entries: T[]): T[] {
  const collate = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  return [...entries].sort((a, b) => (a.dir === b.dir ? collate.compare(a.name, b.name) || (a.name < b.name ? -1 : 1) : a.dir ? -1 : 1))
}

/** One level of a folder: never a walk. A link to a folder counts as a folder. `total` is the real count when `capped`. */
export async function listDir(raw: unknown): Promise<ProjectList> {
  const dir = assertSafeLocalPath(raw)
  const found = await Promise.all((await readdir(dir, { withFileTypes: true })).map(async d => ({
    name: d.name, dir: d.isDirectory() || (d.isSymbolicLink() && (await stat(resolve(dir, d.name)).then(s => s.isDirectory(), () => false)))
  })))
  const sorted = sortEntries(found).slice(0, LIST_CAP)
  const entries: ProjectEntry[] = []
  for (let i = 0; i < sorted.length; i += 64) {
    entries.push(...await Promise.all(sorted.slice(i, i + 64).map(async e => {
      const s = await stat(resolve(dir, e.name)).catch(() => null)
      return { name: e.name, dir: e.dir, size: s && !e.dir ? s.size : 0, mtimeMs: s?.mtimeMs ?? 0 }
    })))
  }
  return { entries, total: found.length, capped: found.length > LIST_CAP }
}

const outside = (rel: string): boolean => rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)

/** A repo-relative path as an absolute one, only when it stays inside `root` by name and by real location: `..`, another
 *  drive and a junction or link that leads out are refused. A path that does not exist (a deleted file) is judged by its
 *  nearest folder that does. Throws. */
export function insideRoot(root: string, rel: unknown): string {
  if (typeof rel !== 'string' || !rel || rel.includes('\0')) throw new Error('That path is not valid')
  const base = resolve(root)
  const full = resolve(base, rel)
  if (full === base || outside(relative(base, full))) throw new Error('That path is outside the project folder')
  let probe = full
  for (;;) {
    try { if (outside(relative(realpathSync.native(base), realpathSync.native(probe)))) throw new Error('That path leads outside the project folder'); break } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(probe) === probe) throw e
      probe = dirname(probe)
    }
  }
  return full
}

type Repo = { top: string } | { error: string; none: boolean }

async function repoOf(raw: unknown): Promise<Repo> {
  const root = assertSafeLocalPath(raw)
  if (!(await stat(root).then(s => s.isDirectory(), () => false))) return { error: 'This folder is not there.', none: false }
  const r = await git(root, ['rev-parse', '--show-toplevel'])
  if (r.code !== 0) return { error: tidy(r), none: /not a git repository/i.test(r.stderr) }
  return { top: resolve(r.stdout.trim()) }
}
async function repoOrThrow(raw: unknown): Promise<string> {
  const repo = await repoOf(raw)
  if ('error' in repo) throw new Error(repo.error)
  return repo.top
}
/** Nothing in Hermes's own folder is staged, discarded or committed from here (AGENTS.md hard rule 1). */
const writable = (top: string): void => { if (isInsideHermesHome(top)) throw new Error("This folder is inside Hermes's own folder: its files are changed by Hermes only") }
/** Staging, committing and pushing also refuse a repository that holds Hermes's folder (`add -A` would take its keys). Discard keeps its per-file guards. */
const shareable = (top: string): void => { writable(top); if (holdsHome(top)) throw new Error("Hermes's own folder is inside this repository: stage and commit from a terminal, not here") }

async function branchBase(top: string): Promise<string | null> {
  for (const ref of ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']) {
    const r = await git(top, ['merge-base', 'HEAD', ref])
    if (r.code === 0 && SHA.test(r.stdout.trim())) return r.stdout.trim()
  }
  return null
}

const DIFF = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M']

export async function readChanges(raw: unknown, scope: unknown, baseIn: unknown): Promise<ProjectChanges> {
  const repo = await repoOf(raw)
  if ('error' in repo) return { repo: false, error: repo.error, none: repo.none }
  const top = repo.top
  const which: ProjectScope = SCOPES.has(scope as ProjectScope) ? scope as ProjectScope : 'uncommitted'
  const st = await git(top, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal'])
  if (st.code !== 0) return { repo: false, error: tidy(st), none: false }
  const p = parseStatus(st.stdout)
  let entries = p.entries
  let staged = ''
  let changes = ''
  let note = ''
  if (which === 'uncommitted') {
    const [a, b] = await Promise.all([git(top, [...DIFF, '--cached', '--']), git(top, ['-c', 'diff.autoRefreshIndex=false', ...DIFF, '--'])] /* a refresh would take index.lock while the agent commits */)
    staged = a.stdout; changes = b.stdout
    if (a.code !== 0 || b.code !== 0) note = `The line changes could not be read: ${tidy(a.code !== 0 ? a : b)}`
  } else {
    const base = which === 'branch' ? await branchBase(top) : typeof baseIn === 'string' && SHA.test(baseIn) ? baseIn : null
    entries = []
    if (!base) note = which === 'branch' ? 'No main, master or origin branch was found to compare this branch with.' : 'No turn has started in this conversation since the window opened, so there is nothing to compare with.'
    else {
      const range = which === 'branch' ? `${base}...HEAD` : base
      const [names, d] = await Promise.all([git(top, ['diff', '--name-status', '-z', '-M', range, '--']), git(top, [...DIFF, range, '--'])])
      if (names.code !== 0) note = tidy(names)
      else if (d.code !== 0) note = `The line changes could not be read: ${tidy(d)}`
      entries = parseNameStatus(names.stdout)
      changes = d.stdout
      // A file made since the turn began is not in any commit yet.
      if (which === 'lastTurn') entries.push(...p.entries.filter(e => e.x === '?'))
    }
  }
  const a = capDiff(staged)
  const b = capDiff(changes)
  return {
    repo: true, root: top, branch: p.branch, detached: p.detached, upstream: p.upstream, ahead: p.ahead, behind: p.behind, head: p.oid,
    entries: entries.slice(0, LIST_CAP), more: Math.max(0, entries.length - LIST_CAP), staged: a.text, changes: b.text, cut: a.cut || b.cut, note,
    locked: isInsideHermesHome(top) || holdsHome(top)
  }
}

/** A path git lists as changed right now, so a stale or invented path from the window changes nothing. */
async function listed(top: string, rel: unknown): Promise<{ entry: ProjectChange; full: string }> {
  const full = insideRoot(top, rel)
  const entry = parseStatus(need(await git(top, ['status', '--porcelain=v2', '-z', '--untracked-files=normal'])).stdout).entries.find(e => e.path === rel)
  if (!entry) throw new Error('Git no longer lists that file as changed. Refresh the list.')
  if (isInsideHermesHome(full)) throw new Error("This file is inside Hermes's own folder")
  return { entry, full }
}

/** The all-added diff of one untracked file, which `git diff` does not give. */
export async function untrackedDiff(raw: unknown, rel: unknown): Promise<{ text: string; cut: boolean; note: string }> {
  const top = await repoOrThrow(raw)
  const { entry } = await listed(top, rel)
  if (entry.x !== '?') throw new Error('That file is tracked')
  if (entry.path.endsWith('/')) return { text: '', cut: false, note: 'A new folder. Stage it to see its files one by one.' }
  const r = await git(top, ['diff', '--no-index', '--no-color', '--', '/dev/null', entry.path])
  if (r.code > 1) throw new Error(tidy(r))
  return { ...capDiff(r.stdout), note: '' }
}

export async function stage(raw: unknown, rel: unknown): Promise<void> {
  const top = await repoOrThrow(raw)
  shareable(top)
  if (rel === null) { need(await git(top, ['add', '-A'])); return }
  const { entry } = await listed(top, rel)
  vet(top, entry)
  need(await git(top, ['add', '-A', '--', entry.path]))
}

export async function unstage(raw: unknown, rel: unknown): Promise<void> {
  const top = await repoOrThrow(raw)
  shareable(top)
  if (rel === null) { need(await git(top, ['reset', '-q'])); return }
  const { entry } = await listed(top, rel)
  vet(top, entry)
  need(await git(top, ['reset', '-q', '--', entry.path]))
}

const real = (p: string): string => { try { return realpathSync.native(p) } catch { return resolve(p) } }
/** Hermes's own folder is this path or lies inside it (a repository in the home folder lists AppData/ as new). */
const holdsHome = (full: string): boolean => hermesHomes().some(h => !outside(relative(real(full), real(h))))
const HOLDS = "Hermes's own folder is inside this one: it is not deleted from here"

/** The guards one path passes before it is destroyed, every time: inside the repository, not in Hermes's folder, and not a
 *  folder that holds it (an untracked folder is deleted whole). */
function vet(top: string, entry: ProjectChange): string {
  const full = insideRoot(top, entry.path)
  if (isInsideHermesHome(full)) throw new Error("This file is inside Hermes's own folder")
  if (holdsHome(full)) throw new Error(HOLDS)
  return full
}

async function discardEntry(top: string, entry: ProjectChange): Promise<void> {
  vet(top, entry)
  if (entry.x === '?') need(await git(top, ['clean', '-f', '-d', '--', entry.path]))
  else if (entry.y !== '.') need(await git(top, ['checkout', '--', entry.path]))
  else throw new Error('Nothing to discard: this file is only staged. Unstage it first.')
}

/** Destroys work, on purpose and only on a click that took two: a new file is deleted, a changed file goes back to what is
 *  staged (to the last commit when nothing is staged for it). A file that is only staged is not touched: unstage it first. */
export async function discard(raw: unknown, rel: unknown): Promise<void> {
  const top = await repoOrThrow(raw)
  writable(top)
  await discardEntry(top, (await listed(top, rel)).entry)
}

/** Discard for every path of one group in the list (Changes or Untracked), each through the guards of `discard`, but only
 *  when `shown` (the paths the window showed) is exactly what git lists now. Staged is
 *  never in either (a staged-only file is not touched, a staged-and-changed one only loses its unstaged part), and a
 *  conflicted file is left for the file. All guards run before anything is deleted; then it stops at the first failure and
 *  says which. Answers how many were discarded. */
export async function discardAll(raw: unknown, group: unknown, shown: unknown): Promise<number> {
  const top = await repoOrThrow(raw)
  writable(top)
  if (group !== 'changes' && group !== 'untracked') throw new Error('Nothing to discard')
  const all = parseStatus(need(await git(top, ['status', '--porcelain=v2', '-z', '--untracked-files=normal'])).stdout).entries
  const mine = (group === 'untracked' ? all.filter(e => e.x === '?') : all.filter(e => !e.conflict && e.x !== '?' && e.y !== '.')).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  // Only what the window showed: files written since it read the list are not deleted unseen.
  const seen = new Set(Array.isArray(shown) ? shown : [])
  if (!Array.isArray(shown) || shown.length !== mine.length || mine.some(e => !seen.has(e.path))) throw new Error('The list changed since it was read. Refresh and look again. Nothing was discarded.')
  for (const e of mine) { try { vet(top, e) } catch (err) { throw new Error(`${e.path}: ${(err as Error).message}. Nothing was discarded.`) } }
  let done = 0
  for (const e of mine) {
    try { await discardEntry(top, e) } catch (err) { throw new Error(`Stopped at ${e.path}: ${(err as Error).message} (${done} of ${mine.length} discarded)`) }
    done += 1
  }
  return done
}

export async function commit(raw: unknown, message: unknown): Promise<string> {
  const top = await repoOrThrow(raw)
  shareable(top)
  if (typeof message !== 'string' || !message.trim() || message.length > 100_000) throw new Error('Write a commit message first')
  const entries = parseStatus(need(await git(top, ['status', '--porcelain=v2', '-z', '--untracked-files=no'])).stdout).entries
  if (!entries.some(e => e.x !== '.' && e.x !== '?')) throw new Error('Nothing is staged')
  // The message goes in on stdin: it is never part of a command line.
  const r = need(await git(top, ['commit', '-F', '-'], { input: `${message.trim()}\n`, timeout: 120_000 }))
  return r.stdout.split('\n').find(line => line.trim()) ?? 'Committed'
}

async function pushBranch(top: string): Promise<string> {
  const p = parseStatus(need(await git(top, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=no'])).stdout)
  // The name comes from git itself, and still must not read as an option.
  if (!p.branch || !/^[\w][\w./@+-]*$/.test(p.branch)) throw new Error('Push needs a branch: this checkout is detached')
  const r = need(await git(top, p.upstream ? ['push'] : ['push', '-u', 'origin', p.branch], { timeout: 120_000 }))
  return (r.stderr || r.stdout).trim().split('\n').pop() ?? 'Pushed'
}
export async function push(raw: unknown): Promise<string> {
  const top = await repoOrThrow(raw)
  shareable(top)
  return pushBranch(top)
}

/** Desktop's own way: `gh pr view` finds this branch's pull request, `gh pr create --fill` pushes and makes one from the commits. */
export async function pullRequest(raw: unknown, create: boolean): Promise<{ url: string | null }> {
  const top = await repoOrThrow(raw)
  const view = await run('gh', top, ['pr', 'view', '--json', 'url'], { timeout: 30_000 })
  if (view.code === -1) throw new Error(tidy(view))
  if (view.code === 0) { try { const url = String(JSON.parse(view.stdout).url ?? ''); if (/^https:\/\//.test(url)) return { url } } catch { /* fall through: no usable answer is no pull request */ } }
  if (!create) return { url: null }
  shareable(top)
  await pushBranch(top)
  const made = need(await run('gh', top, ['pr', 'create', '--fill'], { timeout: 120_000 }))
  const url = made.stdout.trim().split('\n').filter(Boolean).pop() ?? ''
  return { url: /^https:\/\//.test(url) ? url : null }
}

// ---- the file browser: rename, move, Recycle Bin (Desktop's `hermes:fs:rename` and `hermes:fs:trash`, with the guards of this file) ----

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i
/** A new name is one path segment that is legal on Windows too. Throws with the reason in words. */
export function checkName(name: unknown): string {
  if (typeof name !== 'string' || !name) throw new Error('Type a name')
  if (name.length > 255) throw new Error('That name is too long')
  if (name === '.' || name === '..' || /[\\/:*?"<>|\0-\x1f]/.test(name)) throw new Error('A name cannot hold / \\ : * ? " < > | or be . or ..')
  if (name !== name.trim() || name.endsWith('.')) throw new Error('A name cannot start or end with a space, or end with a dot')
  if (RESERVED.test(name)) throw new Error('Windows keeps that name for itself')
  return name
}

async function rootOf(raw: unknown): Promise<string> {
  const root = assertSafeLocalPath(raw)
  if (!(await stat(root).then(s => s.isDirectory(), () => false))) throw new Error('This folder is not there.')
  return root
}
const exists = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false)
/** Nothing is renamed, moved or recycled in Hermes's own folder, nor a folder that holds it (AGENTS.md hard rule 1). */
export function guardHome(full: string): void {
  if (isInsideHermesHome(full)) throw new Error("This is inside Hermes's own folder: its files are changed by Hermes only")
  if (holdsHome(full)) throw new Error("Hermes's own folder is inside this one: it is not changed from here")
}
/** An entry of the folder (a path under `root`, relative or absolute) that is really there, never the folder itself. */
async function entryOf(root: string, rel: unknown): Promise<string> {
  const full = insideRoot(root, rel)
  if (!(await exists(full))) throw new Error('That is not there any more. Refresh the list.')
  guardHome(full)
  return full
}

/** Gives an entry another name in its own folder. Never overwrites: a name that is taken is refused, except that a
 *  change of letter case only is the same file on Windows. shortcut: the check and the rename are two steps, so a file made
 *  in between by another program could be replaced; a one-user folder does not need a lock, a shared one would. */
export async function renameEntry(rawRoot: unknown, rel: unknown, newName: unknown): Promise<void> {
  const root = await rootOf(rawRoot)
  const name = checkName(newName)
  const src = await entryOf(root, rel)
  const dst = join(dirname(src), name)
  if (dst === src) return
  insideRoot(root, dst); guardHome(dst)
  if (await exists(dst) && real(dst) !== real(src)) throw new Error(`"${name}" already exists here`)
  await moveFile(src, dst)
}

/** Moves an entry into a folder of the project (or the project folder itself), keeping its name. Never overwrites, never
 *  puts a folder into itself or its own child. */
export async function moveEntry(rawRoot: unknown, rel: unknown, toDir: unknown): Promise<void> {
  const root = await rootOf(rawRoot)
  const src = await entryOf(root, rel)
  const dir = typeof toDir === 'string' && resolve(root, toDir) === resolve(root) ? resolve(root) : insideRoot(root, toDir)
  if (!(await stat(dir).then(s => s.isDirectory(), () => false))) throw new Error('That is not a folder')
  if (!outside(relative(real(src), real(dir)))) throw new Error('A folder cannot go into itself')
  if (dirname(src) === dir) throw new Error('It is already in that folder')
  const dst = join(dir, basename(src))
  guardHome(dst)
  if (await exists(dst)) throw new Error(`"${basename(src)}" already exists in that folder`)
  await moveFile(src, dst)
}

/** Sends an entry to the Recycle Bin through `bin` (Electron's `shell.trashItem`): it can be put back, nothing is deleted for good. */
export async function trashEntry(rawRoot: unknown, rel: unknown, bin: (path: string) => Promise<void>): Promise<void> {
  await bin(await entryOf(await rootOf(rawRoot), rel))
}

// ---- a commit message written by Hermes's model ----

interface Gateway { request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown> }

/** Desktop's own way (`generateCommitMessage` in its review store): the gateway method `llm.oneshot` with the registered
 *  `commit_message` template, the staged diff and the last ten subjects. Main builds the diff; the window supplies only the
 *  text now in the box (so a second press gives another wording) and the open conversation's id (whose model it borrows). */
export async function commitMessage(raw: unknown, previous: unknown, sessionId: unknown, gw: Gateway | undefined): Promise<string> {
  if (!gw) throw new Error('Hermes is not connected yet')
  const top = await repoOrThrow(raw)
  shareable(top)
  const diff = capDiff(need(await git(top, [...DIFF, '--cached', '--'])).stdout, MESSAGE_DIFF_CAP)
  if (!diff.text.trim()) throw new Error('Nothing is staged: stage a file first.')
  const recent = (await git(top, ['log', '-n', '10', '--pretty=format:%s'])).stdout.trim()
  const out = await gw.request('llm.oneshot', {
    template: 'commit_message', temperature: 0.8, variables: { avoid: typeof previous === 'string' ? previous.slice(0, 1000) : '', diff: diff.text, recent_commits: recent },
    ...(typeof sessionId === 'string' && sessionId ? { session_id: sessionId } : {})
  }) as { text?: string } | null
  const text = String(out?.text ?? '').trim()
  if (!text) throw new Error('Hermes returned no message. Try again.')
  return text
}

export async function headOf(raw: unknown): Promise<string | null> {
  const repo = await repoOf(raw)
  if ('error' in repo) return null
  const r = await git(repo.top, ['rev-parse', 'HEAD'])
  return r.code === 0 && SHA.test(r.stdout.trim()) ? r.stdout.trim() : null
}

export function registerProjectIpc(ipcMain: Electron.IpcMain, getWindow: () => Electron.BrowserWindow | null, gateway?: Gateway): void {
  // Same gate as the file actions: the app window only. No Hermes session can reach these.
  const handle = (channel: string, fn: (...args: any[]) => unknown) => ipcMain.handle(channel, (e, ...args) => {
    const win = getWindow()
    if (!win || win.isDestroyed() || e.sender !== win.webContents) throw new Error('project actions are for the workstation window only')
    return fn(...args)
  })
  handle('project:list', listDir)
  handle('project:status', readChanges)
  handle('project:head', headOf)
  handle('project:untracked-diff', untrackedDiff)
  handle('project:stage', stage)
  handle('project:unstage', unstage)
  handle('project:discard', discard)
  handle('project:discard-all', discardAll)
  handle('project:rename', renameEntry)
  handle('project:move', moveEntry)
  handle('project:trash', (root, rel) => trashEntry(root, rel, async path => { const { shell } = await import('electron'); await shell.trashItem(path) }))
  handle('project:message', (root, previous, sessionId) => commitMessage(root, previous, sessionId, gateway))
  handle('project:commit', commit)
  handle('project:push', push)
  handle('project:pr', pullRequest)
}
