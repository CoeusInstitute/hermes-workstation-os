export interface DiffStat { added: number; removed: number }
export interface ChangedFile extends DiffStat { path: string; name: string }

const ANSI = /\x1b\[[0-9;]*m/g
export const sameFile = (path: string): string => path.replace(/\\/g, '/').toLowerCase()
export const fileEntry = (path: string): ChangedFile => ({ path, name: path.split(/[\\/]/).pop() || path, added: 0, removed: 0 })

/** Adds what one diff says to the files so far: the one reader of diffs in this window. Two shapes arrive: a plain unified
 *  diff (a stored tool result), and the diff as Hermes renders it for a live turn, where every line is wrapped in colour
 *  codes and a file is announced as "a/path → b/path" instead of the "+++" line. A diff without any file line belongs to
 *  `fallback`, the file the call names. */
export function addDiff(files: Map<string, ChangedFile>, diff: string, fallback?: string): void {
  const file = (path: string) => {
    const key = sameFile(path)
    if (!files.has(key)) files.set(key, fileEntry(path))
    return files.get(key)!
  }
  let current: ChangedFile | null = null
  // One hunk: the sizes its header states and the lines counted in its body.
  let hunk: { before: number; after: number; minus: number; plus: number; same: number } | null = null
  const close = () => {
    if (hunk && current) {
      current.removed += hunk.minus
      // A file with no line break at its end gets its changed last line as "-old+new" on ONE line, so the added line is
      // not seen. When the body accounts for everything the header says was there before, the header's "after" size is
      // trusted for what was added. A body Hermes cut short does not account for it, and is counted as it stands.
      current.added += hunk.minus + hunk.same === hunk.before ? Math.max(hunk.plus, hunk.after - hunk.same) : hunk.plus
    }
    hunk = null
  }
  for (const raw of diff.split('\n')) {
    const line = raw.replace(ANSI, '').replace(/\r$/, '')
    const named = /^\+\+\+ (?:b\/)?(.+?)\s*$/.exec(line)?.[1] ?? (/^[+\-@ ]/.test(line) ? undefined : /^.+? → (?:b\/)?(.+?)\s*$/.exec(line)?.[1])
    if (named) { close(); current = named === '/dev/null' || named === '?' ? null : file(named); continue }
    if (line.startsWith('--- ')) continue
    const head = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line)
    if (head) {
      close()
      if (!current && fallback) current = file(fallback)
      hunk = { before: Number(head[1] ?? 1), after: Number(head[2] ?? 1), minus: 0, plus: 0, same: 0 }
      continue
    }
    if (!current && fallback && /^[+-]/.test(line)) current = file(fallback)
    if (!current) continue
    const kind = line.startsWith('+') ? 'plus' : line.startsWith('-') ? 'minus' : line.startsWith(' ') ? 'same' : null
    if (!kind) continue
    if (hunk) hunk[kind] += 1
    else if (kind === 'plus') current.added += 1
    else if (kind === 'minus') current.removed += 1
  }
  close()
}

/** Counts changed lines in a diff, over every file in it. */
export function diffStat(diff?: string | null): DiffStat | null {
  if (!diff) return null
  const files = new Map<string, ChangedFile>()
  addDiff(files, diff, '?')
  const added = [...files.values()].reduce((sum, file) => sum + file.added, 0)
  const removed = [...files.values()].reduce((sum, file) => sum + file.removed, 0)
  return added || removed ? { added, removed } : null
}

/** The gateway already phrases a tool call for people in `labels[].text`; fall back to name and context. */
export function toolText(row: { name?: string; context?: string; labels?: Array<{ text?: string }> | null }): string {
  const labelled = (row.labels ?? []).map(l => l?.text).filter(Boolean).join(', ')
  return labelled || [row.name, row.context].filter(Boolean).join(' ')
}
