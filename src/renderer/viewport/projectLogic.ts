import type { ProjectChange, ProjectEntry, ProjectScope } from '../../shared/types'
import { insertReference } from '../chat/mentions'
import { diffStat } from '../chat/toolLines'

/** Pure logic of the Project tab (no DOM, no store): the file tree, the changes list, the diff text, the recent folders. */

// ---- files ----

export interface Listing { entries: ProjectEntry[]; total: number; capped: boolean; error?: string }
export interface TreeRow {
  kind: 'entry' | 'note'; path: string; name: string; dir: boolean; depth: number; size: number; mtimeMs: number
  /** Dot-folders, dot-files and `node_modules` are shown, but greyed. */
  dim: boolean; open: boolean; /** The text of a `note` row. */ text?: string
}

export const isDim = (name: string): boolean => name.startsWith('.') || name === 'node_modules'
export const joinPath = (dir: string, name: string): string => `${dir.replace(/[\\/]+$/, '')}${dir.includes('\\') ? '\\' : '/'}${name}`
const norm = (path: string): string => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

/** The rows on screen: the root's listing, then below each open folder its own, one level per folder that was loaded.
 *  A filter keeps the loaded rows whose name holds the text, and the folders on the way to one (shown open). */
export function flatten(root: string, listings: Readonly<Record<string, Listing>>, open: ReadonlySet<string>, filter: string): TreeRow[] {
  const f = filter.trim().toLowerCase()
  const rows: TreeRow[] = []
  const hits = (dir: string): boolean => (listings[dir]?.entries ?? []).some(e => e.name.toLowerCase().includes(f) || (e.dir && hits(joinPath(dir, e.name))))
  const note = (dir: string, depth: number, text: string) => rows.push({ kind: 'note', path: `${dir}\0${text}`, name: '', dir: false, depth, size: 0, mtimeMs: 0, dim: true, open: false, text })
  const walk = (dir: string, depth: number) => {
    const listing = listings[dir]
    if (!listing) return
    for (const e of listing.entries) {
      const path = joinPath(dir, e.name)
      const self = !f || e.name.toLowerCase().includes(f)
      const below = Boolean(f) && e.dir && hits(path)
      if (!self && !below) continue
      const isOpen = e.dir && (open.has(path) || below)
      rows.push({ kind: 'entry', path, name: e.name, dir: e.dir, depth, size: e.size, mtimeMs: e.mtimeMs, dim: isDim(e.name), open: isOpen })
      if (isOpen) { if (listings[path]) walk(path, depth + 1); else note(path, depth + 1, 'Loading') }
    }
    if (listing.error) note(dir, depth, `Could not read this folder: ${listing.error}`)
    else if (listing.capped && !f) note(dir, depth, `${listing.total - listing.entries.length} more entries are not listed (${listing.entries.length} of ${listing.total} shown)`)
  }
  walk(root, 0)
  return rows
}

export type TreeKey = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'Enter' | 'Home' | 'End'

/** The folder that holds `path`; the folder shown (`root`) when that is it, so its own spelling is kept. */
export function parentOf(path: string, root: string): string {
  const parent = path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')))
  return !parent || norm(parent) === norm(root) ? root : parent
}
/** `path` is `dir` or lies under it. */
export const within = (path: string, dir: string): boolean => path === dir || (path.startsWith(dir) && /[\\/]/.test(path[dir.length] ?? ''))
/** Where `path` is after `from` became `to`: itself, or what lies under it, or unchanged. */
export const remap = (path: string, from: string, to: string): string => (within(path, from) ? to + path.slice(from.length) : path)
/** Whether a row may be dropped into `dir`: not into the folder it is in, itself or its own child (main checks again). */
export const canMove = (from: string, dir: string, root: string): boolean => norm(parentOf(from, root)) !== norm(dir) && !within(norm(dir), norm(from))
/** How much of a name is selected when it is renamed: a file's name without its extension, a folder's all of it. */
export const renameEnd = (name: string, dir: boolean): number => (dir || name.lastIndexOf('.') <= 0 ? name.length : name.lastIndexOf('.'))
/** What a key does at the row with the cursor: move the cursor, open or close a folder, or open a file. Null when it does nothing. */
export function treeKey(rows: TreeRow[], cursor: string | null, key: TreeKey): { cursor?: string; open?: string; close?: string; file?: string } | null {
  const list = rows.filter(r => r.kind === 'entry')
  if (!list.length) return null
  const at = list.findIndex(r => r.path === cursor)
  const row = list[at]
  const go = (i: number) => { const to = list[Math.max(0, Math.min(list.length - 1, i))]; return to && to.path !== cursor ? { cursor: to.path } : null }
  if (key === 'Home') return go(0)
  if (key === 'End') return go(list.length - 1)
  if (!row) return go(0)
  if (key === 'ArrowDown') return go(at + 1)
  if (key === 'ArrowUp') return go(at - 1)
  if (key === 'Enter') return row.dir ? (row.open ? { close: row.path } : { open: row.path }) : { file: row.path }
  if (key === 'ArrowRight') return row.dir ? (row.open ? go(at + 1) : { open: row.path }) : null
  // Left: close an open folder, else go to the folder that holds this row.
  if (row.dir && row.open) return { close: row.path }
  for (let i = at - 1; i >= 0; i -= 1) if (list[i].depth < row.depth) return { cursor: list[i].path }
  return null
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let n = bytes / 1024
  let i = 0
  while (n >= 1000 && i < units.length - 1) { n /= 1024; i += 1 }
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`
}

/** Today's files by their time, the rest by their date. */
export function formatTime(ms: number, now = Date.now()): string {
  if (!ms) return ''
  const d = new Date(ms)
  const n = new Date(now)
  if (d.toDateString() === n.toDateString()) return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(d)
  return new Intl.DateTimeFormat(undefined, d.getFullYear() === n.getFullYear() ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' }).format(d)
}

/** The tail of a path that fits `max` characters, with what was cut said by an ellipsis. */
export function tailPath(path: string, max = 56): string {
  if (path.length <= max) return path
  const parts = path.split(/[\\/]/)
  const sep = path.includes('\\') ? '\\' : '/'
  let out = parts.pop() ?? ''
  while (parts.length && (parts[parts.length - 1].length + sep.length + out.length) < max - 1) out = `${parts.pop()}${sep}${out}`
  return `…${sep}${out}`
}

/** What goes into the message field for a file or folder, as Hermes expands it (`@file:` and `@folder:`, quoted when the path has spaces). */
export const referenceFor = (path: string, dir: boolean): string => insertReference('', 0, `@${dir ? 'folder' : 'file'}:${path}`).draft

// ---- recent folders ----

export const MAX_ROOTS = 5
export function readRoots(raw: string | null): string[] {
  try {
    const list: unknown = JSON.parse(raw ?? '[]')
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, MAX_ROOTS) : []
  } catch { return [] }
}
/** The folder as the newest of the list, once. */
export const pushRoot = (list: string[], root: string): string[] => [root, ...list.filter(x => norm(x) !== norm(root))].slice(0, MAX_ROOTS)

// ---- changes ----

export interface ChangeRow {
  key: string; group: ChangeGroup['id']; path: string; name: string; where: string; letter: string; from?: string
  /** Null when the diff has no line counts: an untracked file, a binary one, a pure rename. */
  added: number | null; removed: number | null; binary: boolean; conflict: boolean
  /** This file's own part of the diff, when there is one (not for an untracked file). */
  section?: string
}
export interface ChangeGroup { id: 'staged' | 'changes' | 'untracked' | 'scope'; title: string; rows: ChangeRow[] }

/** A diff cut into its files, by path. The path is the new name (`rename to`, else `+++ b/`, else `--- a/`). */
export function splitDiff(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const part of text.split(/^(?=diff --git )/m)) {
    if (!part.startsWith('diff --git ')) continue
    const path = /^rename to (.+)$/m.exec(part)?.[1] ?? /^\+\+\+ b\/(.+?)\t?$/m.exec(part)?.[1] ?? /^--- a\/(.+?)\t?$/m.exec(part)?.[1]
      ?? /^diff --git a\/(.+) b\/\1$/m.exec(part)?.[1]
    if (path) out.set(path.replace(/\r$/, ''), part)
  }
  return out
}

const WORDS: Record<string, string> = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed', U: 'Untracked', '!': 'Conflict' }
export const letterWord = (letter: string): string => WORDS[letter] ?? letter

const byPath = (a: ChangeRow, b: ChangeRow) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)

/** The entries git listed, as groups of dense rows. Uncommitted work is Staged, Changes and Untracked; the other two scopes
 *  are one read-only group. Line counts are only ever read from the diff text by `diffStat` (`addDiff` in the transcript's
 *  `toolLines.ts`): never counted a second way here. */
export function changeGroups(entries: ProjectChange[], scope: ProjectScope, staged: string, changes: string): ChangeGroup[] {
  const sections = { staged: splitDiff(staged), changes: splitDiff(changes) }
  const row = (e: ProjectChange, group: ChangeGroup['id'], letter: string): ChangeRow => {
    const section = group === 'staged' ? sections.staged.get(e.path) : group === 'untracked' ? undefined : sections.changes.get(e.path)
    const stat = section ? diffStat(section) : null
    const clean = e.path.replace(/\/$/, '')
    const at = clean.lastIndexOf('/')
    return {
      key: `${group}:${e.path}`, group, path: e.path, name: `${clean.slice(at + 1)}${e.path.endsWith('/') ? '/' : ''}`, where: at < 0 ? '' : clean.slice(0, at),
      letter, ...(e.from ? { from: e.from } : {}), added: stat ? stat.added : null, removed: stat ? stat.removed : null,
      binary: Boolean(section && /^(Binary files |GIT binary patch)/m.test(section)), conflict: Boolean(e.conflict), ...(section ? { section } : {})
    }
  }
  if (scope !== 'uncommitted') return [{ id: 'scope' as const, title: scope === 'branch' ? 'Branch' : 'Last turn', rows: entries.map(e => row(e, 'scope', e.x === '?' ? 'U' : e.x)).sort(byPath) }].filter(g => g.rows.length)
  const groups: ChangeGroup[] = [
    { id: 'staged', title: 'Staged', rows: entries.filter(e => !e.conflict && e.x !== '.' && e.x !== '?').map(e => row(e, 'staged', e.x)).sort(byPath) },
    { id: 'changes', title: 'Changes', rows: entries.filter(e => e.conflict || (e.y !== '.' && e.y !== '?')).map(e => row(e, 'changes', e.conflict ? '!' : e.y)).sort(byPath) },
    { id: 'untracked', title: 'Untracked', rows: entries.filter(e => e.x === '?').map(e => row(e, 'untracked', 'U')).sort(byPath) }
  ]
  return groups.filter(g => g.rows.length)
}

export interface DiffLine { kind: 'add' | 'del' | 'hunk' | 'ctx'; text: string }
const MAX_LINES = 1500
/** A file's diff as lines to draw: the file header lines are left out (the row says which file), hunk headers are kept. */
export function diffLines(section: string): { lines: DiffLine[]; more: number } {
  const lines: DiffLine[] = []
  let more = 0
  let body = false
  for (const raw of section.split('\n')) {
    const text = raw.replace(/\r$/, '')
    if (text.startsWith('@@')) { body = true }
    else if (!body) continue
    if (lines.length >= MAX_LINES) { more += 1; continue }
    lines.push({ kind: text.startsWith('@@') ? 'hunk' : text.startsWith('+') ? 'add' : text.startsWith('-') ? 'del' : 'ctx', text })
  }
  if (lines.length && !lines[lines.length - 1].text) lines.pop()
  return { lines, more }
}
