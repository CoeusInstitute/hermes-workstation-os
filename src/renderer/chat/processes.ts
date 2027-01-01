// Background processes of one conversation (`terminal(background=true)`), as `process.list` answers them
// (gateway/session_ancillary.py `process_snapshot`). Desktop's status stack shows the same list.

export interface Proc {
  id: string
  command: string
  running: boolean
  /** Ended because someone stopped it: not a failure. */
  stopped: boolean
  exitCode: number | null
  /** Milliseconds; null when Hermes did not say. */
  startedAt: number | null
  exitedAt: number | null
  /** The latest line it printed. */
  line: string
}

/** How long a finished row stays: a failure long enough to be read after looking away. */
export const DONE_LINGER_MS = 30_000
export const FAILED_LINGER_MS = 300_000

/** What Hermes's own shell prints around a command it moved to the background: the folder and exit codes, between two marks. */
export const SHELL_MARK = /__HERMES_(CWD|PIPE)_([A-Za-z0-9]+)__.*?__HERMES_\1_\2__/g
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b./g
/** The last line with anything on it. A progress bar redraws with `\r`, so that ends a line too. Hermes runs a command in a
 *  login shell, which says `logout` after an `exit`: that is the shell's word, not the command's (seen live). */
export function lastLine(output: string): string {
  const lines = output.replace(ANSI, '').replace(SHELL_MARK, '').split(/[\r\n]+/).map(line => line.trim()).filter(Boolean)
  if (lines.length > 1 && lines.at(-1) === 'logout') lines.pop()
  return lines.at(-1) ?? ''
}

/** What a command runs, in plain short form: its first line that does something, without the `cd …&&` and `export …;` in front. */
export function shortCommand(command: string): string {
  const lines = command.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'))
  const setup = /^(?:(?:cd|export)\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;)\s*)+/
  const runs = lines.map(line => line.replace(setup, '')).find(line => line && !/^(?:cd|export|set)\b[^;&|]*$/.test(line))
  return runs ?? lines[0] ?? 'background process'
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** The rows of a `process.list` answer, oldest first (Hermes lists the finished ones after the running ones, which would move a
 *  row when it ends); anything else is no rows (a peer that has no such method answers `{}`). */
export function parseProcesses(raw: unknown): Proc[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((p: any): Proc[] => {
    if (typeof p?.session_id !== 'string' || !p.session_id) return []
    const started = num(p.started_epoch), exited = num(p.exited_at), running = p.status !== 'exited'
    return [{
      id: p.session_id, command: typeof p.command === 'string' ? p.command : '', running,
      stopped: !running && p.completion_reason === 'killed', exitCode: num(p.exit_code),
      startedAt: started === null ? null : started * 1000, exitedAt: exited === null ? null : exited * 1000,
      line: lastLine(typeof p.output_tail === 'string' ? p.output_tail : '')
    }]
  }).sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
}

export const failed = (p: Proc): boolean => !p.running && !p.stopped && Boolean(p.exitCode)

/** What the strip draws: everything running, and what ended recently. */
export const shownProcesses = (list: Proc[], now: number): Proc[] =>
  list.filter(p => p.running || (p.exitedAt !== null && now - p.exitedAt < (failed(p) ? FAILED_LINGER_MS : DONE_LINGER_MS)))
