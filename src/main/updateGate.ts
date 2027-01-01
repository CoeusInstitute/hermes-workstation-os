import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import type { UpdateGateState, UpdateWork } from '../shared/types'

/**
 * What stands between "Update Hermes" and Hermes's updater.
 *
 * Hermes does not update while it works: a turn, a sub-agent, a scheduled job, and also a background process that reports
 * back when it ends. Its updater waits for all of that for about half an hour, without saying what it waits for, and then
 * gives up. So this app asks Hermes first (`/api/hermes/update/active-work`, the list its own updater goes by), stays open
 * while something runs, and hands over at the first quiet moment.
 */

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '')

/** Hermes's answer as the window shows it. An answer that is not a list is an error, never "nothing is running". */
export function readActiveWork(raw: unknown): UpdateWork[] {
  const units = (raw as { active_work?: unknown } | null)?.active_work
  if (!Array.isArray(units)) throw new Error('Hermes did not say what it is working on')
  return units.map(unit => {
    const u = (unit && typeof unit === 'object' ? unit : {}) as Record<string, unknown>
    const title = text(u.title, 160)
    return {
      kind: text(u.kind, 30) || 'work',
      title: title.length === 80 ? `${title}…` : title, // Hermes cuts a goal or a command at 80 without saying so
      sessionId: text(u.session_id, 200) || null,
      tool: text(u.current_tool, 60) || null,
      elapsedS: typeof u.elapsed_s === 'number' && Number.isFinite(u.elapsed_s) ? Math.max(0, Math.round(u.elapsed_s)) : null,
      waitingForUser: u.waiting_for_user === true
    }
  })
}

export interface GateDeps {
  work(): Promise<UpdateWork[]>
  /** Starts Hermes's updater. A rejection means that nothing was started. */
  launch(): Promise<void>
  changed(state: UpdateGateState | null): void
  pollMs?: number
  countdownMs?: number
}

/** One update that waits for Hermes to be idle. It asks only while an update is waiting, never otherwise. */
export function createUpdateGate({ work, launch, changed, pollMs = 5_000, countdownMs = 10_000 }: GateDeps) {
  let state: UpdateGateState | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let run = 0 // a cancelled or finished run's late answers belong to nobody
  const set = (next: UpdateGateState | null) => { state = next; changed(next) }
  const end = () => { run += 1; clearTimeout(timer); set(null) }
  const later = (ms: number, step: () => Promise<void>) => { clearTimeout(timer); timer = setTimeout(() => void step(), ms) }

  const start = async (mine: number, since: number) => {
    set({ phase: 'starting', since, work: [] })
    try {
      await launch()
      if (mine !== run) return
      set({ phase: 'handed-over', since, work: [] })
      later(pollMs, () => watch(mine, since))
    } catch (error) {
      if (mine === run) end()
      throw error
    }
  }
  // Work that began in the last seconds: Hermes's updater waits for it now, and this window can still show what it is.
  const watch = async (mine: number, since: number): Promise<void> => {
    const now = await work().catch(() => [])
    if (mine !== run) return
    set({ phase: 'handed-over', since, work: now })
    later(pollMs, () => watch(mine, since))
  }
  const failed = (error: unknown) => { changed({ phase: 'failed', since: Date.now(), work: [], detail: String((error as Error)?.message ?? error) }) }
  const wait = async (mine: number, since: number, counted: boolean): Promise<void> => {
    let now: UpdateWork[] | null = null
    let detail: string | undefined
    try { now = await work() } catch (error) { detail = String((error as Error)?.message ?? error) }
    if (mine !== run) return
    if (now?.length === 0) {
      if (counted) return start(mine, since).catch(failed)
      set({ phase: 'countdown', since, work: [] })
      return later(countdownMs, () => wait(mine, since, true))
    }
    set({ phase: 'waiting', since, work: now ?? state?.work ?? [], ...(detail ? { detail } : {}) })
    later(pollMs, () => wait(mine, since, false))
  }

  return {
    state: () => state,
    end,
    /** Asks no more, but stays as it is: this app is closing for the update. */
    rest: () => { run += 1; clearTimeout(timer) },
    /** Starts at once when Hermes is idle, otherwise waits for it. Resolves to false once the updater runs; true while it waits, or when it was taken back. */
    async begin(): Promise<boolean> {
      if (state) throw new Error('an update is already waiting or starting')
      const mine = ++run
      const since = Date.now()
      set({ phase: 'waiting', since, work: [] })
      let now: UpdateWork[]
      try { now = await work() } catch (error) { if (mine !== run) return true; end(); throw error }
      if (mine !== run) return true
      if (now.length === 0) { await start(mine, since); return false }
      set({ phase: 'waiting', since, work: now })
      later(pollMs, () => wait(mine, since, false))
      return true
    },
    /** Starts without asking: the work was stopped first, or Hermes is not running. */
    async force(): Promise<void> {
      if (state) throw new Error('an update is already waiting or starting')
      await start(++run, Date.now())
    },
    /** Takes a waiting update back. Once the updater has started it is Hermes's, and this answers false. */
    cancel(): boolean {
      if (state?.phase !== 'waiting' && state?.phase !== 'countdown') return false
      end()
      return true
    }
  }
}

const RUN = /^=== hermes update started (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}) ===$/
/** Why the updater stopped, from Hermes's own update log: its hand-off reports only an exit code. Null when the log's last run
 *  is older than `since` or names no reason. */
export function updateFailureReason(log: string, since: number): string | null {
  const lines = log.split('\n').map(line => line.replace(/\r/g, '').trimEnd())
  const at = lines.map(line => RUN.test(line)).lastIndexOf(true)
  if (at < 0 || Date.parse(RUN.exec(lines[at])![1]) < since - 60_000) return null
  const reason = lines.slice(at + 1).filter(line => /^\s*✗ /.test(line)).pop()?.replace(/^\s*✗ /, '').trim()
  if (!reason) return null
  if (/gateway work is still active/i.test(reason)) return 'Hermes was not updated: it was still working when its updater stopped waiting. Nothing was changed. Update again and the Workstation waits for a quiet moment.'
  return `Hermes was not updated: ${reason.slice(0, 300)}`
}

/** The end of a log, opened, read and closed. */
export function tailSync(path: string, bytes = 64_000): string {
  const file = openSync(path, 'r')
  try {
    const { size } = fstatSync(file)
    const buffer = Buffer.alloc(Math.min(size, bytes))
    readSync(file, buffer, 0, buffer.length, size - buffer.length)
    return buffer.toString('utf8')
  } finally { closeSync(file) }
}
