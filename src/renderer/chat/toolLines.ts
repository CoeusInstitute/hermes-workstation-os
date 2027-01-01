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
  const lines = diff.split('\n').map(raw => raw.replace(ANSI, '').replace(/\r$/, ''))
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    // Inside a hunk `--- x` and `+++ x` are changed lines (a removed SQL comment): rows the @@ counts still owe are content
    // (Hermes's diff_file_header_rows, agent/display.py). A header pair before @@ that would not settle the counts is the next file.
    const before = hunk ? hunk.before - hunk.minus - hunk.same : 0
    const after = hunk ? hunk.after - hunk.plus - hunk.same : 0
    if (!(before === 1 && after === 1) && line.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ') && lines[i + 2]?.startsWith('@@ -')) close()
    const content = hunk !== null && (before > 0 || after > 0)
    const named = (content ? undefined : /^\+\+\+ (?:b\/)?(.+?)\s*$/.exec(line)?.[1]) ?? (/^[+\-@ ]/.test(line) ? undefined : /^.+? → (?:b\/)?(.+?)\s*$/.exec(line)?.[1])
    if (named) { close(); current = named === '/dev/null' || named === '?' ? null : file(named); continue }
    if (!content && line.startsWith('--- ')) continue
    const head = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line)
    if (head) {
      close()
      if (!current && fallback) current = file(fallback)
      hunk = { before: Number(head[1] ?? 1), after: Number(head[2] ?? 1), minus: 0, plus: 0, same: 0 }
      continue
    }
    if (!current && fallback && /^[+-]/.test(line)) current = file(fallback)
    const kind = line.startsWith('+') ? 'plus' : line.startsWith('-') ? 'minus' : line.startsWith(' ') ? 'same' : null
    if (!kind) continue
    if (hunk) hunk[kind] += 1
    else if (current && kind === 'plus') current.added += 1
    else if (current && kind === 'minus') current.removed += 1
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

/** A tool's result as an object: `tool.complete` carries it as JSON text from the gateway, as a value from other hosts. */
function resultRecord(value: unknown): Record<string, any> | null {
  if (typeof value === 'string') { try { value = JSON.parse(value) } catch { return null } }
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : null
}

export interface SavedJob { jobId: string; name: string }
/** The job a cron create saved without a card: read from the cron tool's own `saved_without_card` field, never from words
 *  in a result (a page or a mail could hold them and would get a delete button). */
export function savedJob(tool: string, result: unknown): SavedJob | undefined {
  const record = tool === 'cronjob_manage' || tool === 'cronjob' ? resultRecord(result) : null
  const jobId = record?.success === true ? record.saved_without_card?.job_id : undefined
  return typeof jobId === 'string' && /^[0-9a-f]{6,32}$/.test(jobId) ? { jobId, name: String(record!.name ?? '') } : undefined
}

/** An app call that failed but may have run: Hermes's one code for it (tools/connectors/gateway/errors.py), on a direct
 *  call's error or on one entry of a `tool_call` batch. Hermes marks no "not sent" case, so no other failure is labelled. */
export function mayHaveRun(tool: string, result: unknown): boolean {
  const record = tool === 'tool_call' || tool.startsWith('connectors__') ? resultRecord(result) : null
  const entries: any[] = !record ? [] : tool === 'tool_call' ? (Array.isArray(record.results) ? record.results.filter((r: any) => String(r?.name).startsWith('connectors__')) : []) : [record]
  return entries.some(entry => entry?.error?.code === 'OUTCOME_UNKNOWN')
}

/** The gateway already phrases a tool call for people in `labels[].text`; fall back to name and context. */
export function toolText(row: { name?: string; context?: string; labels?: Array<{ text?: string }> | null }): string {
  const labelled = (row.labels ?? []).map(l => l?.text).filter(Boolean).join(', ')
  return labelled || [row.name, row.context].filter(Boolean).join(' ')
}
