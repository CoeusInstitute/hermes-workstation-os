import { app, type BrowserWindow, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import { exec, execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { promisify } from 'node:util'
import upstream from '../../vendor/hermes-shared/UPSTREAM.json'
import { UPDATE_CHANNELS, type HermesUpdateInfo, type OpId, type PostUpdateNotice, type UpdateChannel, type UpdateTarget } from '../shared/types'
import { attach, cleanEnv, dial, endpoint, hermesCheckout, hermesHome } from './attach'
import * as hermesHttp from './hermesHttp'
import { opsPulse } from './opsPulse'
import { profileName } from './streamdeck'
import { createUpdateGate, readActiveWork, tailSync, updateFailureReason } from './updateGate'
import { checkWorkstationUpdate } from './workstationUpdate'

/**
 * Maintenance and backend controls: what native Desktop keeps in its Command Center and its gateway popover.
 *
 * Every operation is one of Hermes's own commands, run as its own process (never inside the gateway, which some of them
 * restart) from a fixed list: the window names an operation, it never supplies a command line. Native Desktop reaches the
 * same commands through the dashboard's /api/ops routes, which need a ticket this app does not hold; the commands below are
 * the ones those routes spawn (hermes_cli/web_routers/ops.py and actions.py).
 */

export const OP_IDS: readonly OpId[] = ['doctor', 'audit', 'backup', 'update-check', 'update-plan', 'restart']

const run = promisify(exec)
const runFile = promisify(execFile)
const hermesFetchJson = hermesHttp.hermesFetchJson
const home = () => endpoint.home || hermesHome()
const userDataDir = () => (typeof app.getPath === 'function' ? app.getPath('userData') : '')
const postUpdateMarkerPath = () => {
  const dir = userDataDir()
  return dir ? join(dir, 'post-update-doctor.json') : ''
}
const POST_UPDATE_MAX_AGE_MS = 24 * 60 * 60 * 1000

const WINDOWS_HANDOFF_LAUNCHER = Buffer.from(
  `
$handoff = ConvertFrom-Json -InputObject $env:HERMES_UPDATE_HANDOFF -ErrorAction Stop
Remove-Item Env:HERMES_UPDATE_HANDOFF
Set-Location -LiteralPath $handoff.cwd -ErrorAction Stop
[Environment]::CurrentDirectory = $handoff.cwd
$scriptArgs = @{}
foreach ($entry in $handoff.parameters.PSObject.Properties) { $scriptArgs[$entry.Name] = $entry.Value }
& $handoff.script @scriptArgs
exit $LASTEXITCODE
`,
  'utf16le'
).toString('base64')

export interface PostUpdateMarker {
  triggeredAt: number
  fromSha: string | null
  clientSha: string | null
  target: string
  rollback: boolean
  runDoctor: boolean
}

export interface HandoffResultFile {
  ok?: boolean
  exit_code?: number
  manual?: boolean
  message?: string
  warnings?: string[]
  finished_at?: number
}

/** Parses `windows.ps1 -MarkerOp reclaim` single-line output. */
export function parseMarkerVerdict(stdout: string): { status: 'absent' | 'reclaimed' | 'held' | 'live' | 'busy' | 'unknown'; pid?: number } {
  const line = stdout.trim().split(/\r?\n/).pop()?.trim() ?? ''
  if (line === 'absent') return { status: 'absent' }
  if (line === 'reclaimed') return { status: 'reclaimed' }
  if (line === 'held') return { status: 'held' }
  if (line === 'busy') return { status: 'busy' }
  const live = /^live\s+(\d+)$/.exec(line)
  if (live) return { status: 'live', pid: Number(live[1]) }
  return { status: 'unknown' }
}

/** Resolves what Workstation should surface (and whether to trigger `/hermes-workstation-doctor`) on boot/reconnect. */
export function resolvePostUpdateState(input: {
  marker: PostUpdateMarker | null
  result: HandoffResultFile | null
  gatewaySha: string | null
  clientSha: string | null
  now?: number
}): PostUpdateNotice | null {
  const now = input.now ?? Date.now()
  const { marker, result, gatewaySha, clientSha } = input
  if (marker && Number.isFinite(marker.triggeredAt) && now - marker.triggeredAt <= POST_UPDATE_MAX_AGE_MS) {
    const warnings = Array.isArray(result?.warnings) ? result.warnings.map(String).filter(Boolean) : []
    if (result && result.ok === false) {
      return {
        kind: 'failed',
        message: typeof result.message === 'string' && result.message.trim() ? result.message.trim() : 'Hermes update failed. Open logs/desktop-update-handoff.log for details.',
        warnings,
        fromSha: marker.fromSha,
        toSha: gatewaySha,
        clientSha,
        target: marker.target,
        runDoctor: false
      }
    }
    const moved = Boolean(gatewaySha && marker.fromSha && gatewaySha !== marker.fromSha)
    const drifted = Boolean(gatewaySha && clientSha && gatewaySha !== clientSha)
    if (result?.manual) {
      return {
        kind: 'manual',
        message: typeof result.message === 'string' && result.message.trim() ? result.message.trim() : 'Hermes updated with follow-up items to review.',
        warnings,
        fromSha: marker.fromSha,
        toSha: gatewaySha,
        clientSha,
        target: marker.target,
        runDoctor: marker.runDoctor !== false && (moved || drifted || result.ok === true)
      }
    }
    // Without a result only a gateway that moved proves an update; one that differs from this build may have done so before.
    if (result?.ok === true || moved) {
      return {
        kind: 'updated',
        message: typeof result?.message === 'string' && result.message.trim() ? result.message.trim() : undefined,
        warnings,
        fromSha: marker.fromSha,
        toSha: gatewaySha,
        clientSha,
        target: marker.target,
        runDoctor: marker.runDoctor !== false
      }
    }
  }
  if (gatewaySha && clientSha && gatewaySha !== clientSha) {
    return {
      kind: 'drift',
      fromSha: clientSha,
      toSha: gatewaySha,
      clientSha,
      runDoctor: false
    }
  }
  return null
}

/** Builds native Desktop's safe System32 hidden-console wrapper for `windows.ps1` (no cmd.exe quoting hazards, no console flash, catches early exit codes before Workstation quits). */
export function wrapUpdateHandoff(hermesHome: string, target: string | null, reopen: string | null, env: NodeJS.ProcessEnv): {
  command: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  scriptPath: string
} {
  const root = join(hermesHome, 'hermes-agent')
  const scriptPath = join(root, 'scripts', 'desktop-update', 'windows.ps1')
  const parameters: Record<string, string> = { InstallRoot: root }
  if (target) {
    const [flag, val] = targetArgs(target, true)
    parameters[flag.replace(/^-/, '')] = val
  }
  if (reopen && /\.exe$/i.test(reopen) && !/["&|<>^%\r\n]/.test(reopen)) {
    parameters.RelaunchExe = reopen
  }
  const system32 = win32.join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32')
  const childEnv: NodeJS.ProcessEnv = { ...env }
  for (const key of Object.keys(childEnv)) {
    if (key.toUpperCase() === 'HERMES_UPDATE_HANDOFF') delete childEnv[key]
  }
  childEnv.HERMES_UPDATE_HANDOFF = JSON.stringify({ script: scriptPath, parameters, cwd: hermesHome })
  return {
    command: win32.join(system32, 'cmd.exe'),
    cwd: system32,
    env: childEnv,
    scriptPath,
    args: [
      '/d', '/s', '/c',
      String.raw`.\WindowsPowerShell\v1.0\powershell.exe`,
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-EncodedCommand', WINDOWS_HANDOFF_LAUNCHER
    ]
  }
}

/** The arguments of an operation. A backup goes where native Desktop puts it, `<home>\backups`, under a dated name; Hermes
 *  itself then keeps the newest three there. A restart interrupts live work (the window asks first) and starts the
 *  replacement in the background, as this install has no gateway service. */
export function opArgs(id: OpId, hermesHome: string, stamp: string, target?: UpdateTarget): string[] {
  switch (id) {
    case 'doctor': return ['doctor']
    case 'audit': return ['security', 'audit']
    case 'backup': return ['backup', '-o', join(hermesHome, 'backups', `hermes-backup-${stamp}.zip`)]
    case 'update-plan': return ['update', '--plan']
    case 'update-check': return ['update', '--check', ...(target ? targetArgs(target, false) : [])]
    case 'restart': return ['gateway', 'restart', '--interrupt', '--detach']
  }
}

export const isChannel = (value: unknown): value is UpdateChannel => UPDATE_CHANNELS.some(c => c === value)
// These refs cross both cmd.exe and PowerShell. Only offer simple, exact origin heads, never a typed ref or refspec.
const safeHead = (name: string) => /^[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,159}$/.test(name) && !name.includes('..') && !name.includes('//') && !name.endsWith('/')
export function originHeads(output: string): string[] {
  return output.split(/\r?\n/).flatMap(line => {
    const head = /^[0-9a-f]{40,64}\trefs\/heads\/(.+)$/.exec(line)?.[1]
    return head && head !== 'main' && safeHead(head) ? [head] : []
  })
}
function targetArgs(target: string, handoff: boolean): string[] {
  if (isChannel(target)) return [handoff ? '-Channel' : '--channel', target]
  if (target.startsWith('branch:') && safeHead(target.slice(7))) return [handoff ? '-Branch' : '--branch', target.slice(7)]
  throw new Error('Unknown update target')
}

/** One command line for the shell (`hermes` is hermes.cmd on Windows, so a shell is required). Only a path can need quotes. */
export const commandLine = (args: string[]): string => ['hermes', ...args.map(arg => (/[\s&|<>^"]/.test(arg) ? `"${arg.replace(/"/g, '')}"` : arg))].join(' ')

/** A scheduled job's id as Hermes writes it (hex). Checked before anything else, so the window can name a job but never put
 *  text on a command line. */
export const isJobId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{6,64}$/i.test(id)
/** Hermes's route to run (`trigger`, answered when the job has ended) or stop (`cancel`) a scheduled job, as native Desktop calls it.
 *  Hermes fires the job from the gateway process, sharing the scheduler's claim, but without the live platform adapters (the
 *  same limit `hermes cron run` had, and native Desktop has). Every /api/cron/jobs call
 *  needs `?profile=` named for the gateway's own home, or Hermes answers 403 profile_scope_mismatch. */
export const cronJobPath = (jobId: string, action: 'trigger' | 'cancel' | 'runs' | '', hermesHome: string, extra = ''): string => {
  if (!isJobId(jobId)) throw new Error('that is not a job id')
  return `/api/cron/jobs/${jobId}${action ? `/${action}` : ''}?profile=${encodeURIComponent(profileName(hermesHome))}${extra}`
}
/** The settings of a job the window may write, as the dashboard's PUT/POST name them. Nothing else crosses (no `enabled`, `no_agent`,
 *  bookkeeping): an edit sends only the fields that changed, so every other field of the job stays as Hermes holds it. */
const CRON_TEXT = ['name', 'prompt', 'schedule', 'deliver', 'script', 'workdir', 'timezone'] as const
const CRON_CLEARABLE = ['script', 'workdir', 'timezone', 'model', 'provider'] as const
export function cronFields(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('a job is a set of fields')
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    if ((CRON_TEXT as readonly string[]).includes(key) || key === 'model' || key === 'provider') {
      // script, workdir, timezone, model and provider are cleared with null; the rest are text.
      if (typeof value === 'string' || (value === null && (CRON_CLEARABLE as readonly string[]).includes(key))) out[key] = value
      else throw new Error(`${key} must be text`)
    } else if (key === 'skills') {
      if (Array.isArray(value) && value.every(item => typeof item === 'string')) out[key] = value
      else throw new Error('skills must be a list of names')
    } else if (key === 'repeat') {
      if (value === null || (typeof value === 'number' && Number.isInteger(value) && value > 0)) out[key] = value
      else throw new Error('repeat must be a number of runs above zero, or null')
    } else if (key === 'context_from') {
      if (value === null || (Array.isArray(value) && value.every(item => typeof item === 'string'))) out[key] = value
      else throw new Error('context_from must be a list of job names, or null')
    } else if (key === 'catch_up') {
      if (value === null || typeof value === 'boolean') out[key] = value
      else throw new Error('catch_up must be true, false or null')
    } else throw new Error(`${key} cannot be set from here`)
  }
  return out
}
/** What a job row shows of a run: a session (`source: cron`, its id opens it) or an output record (no session: script-only, gated, harvested). */
const bounded = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '')
export const cronRunRow = (row: Record<string, unknown>) => ({
  id: String(row.id ?? ''), source: String(row.source ?? ''), title: bounded(row.title, 500), preview: bounded(row.preview, 200),
  at: Number(row.last_active ?? row.started_at ?? 0) || 0
})
/** One job as the edit form needs it. `schedule` is the cron expression (or Hermes's own text for an interval or a one-shot). */
export function cronEditable(job: Record<string, any>) {
  const schedule = job.schedule
  const repeatRaw = job.repeat && typeof job.repeat === 'object' ? job.repeat.times : job.repeat
  const repeat = typeof repeatRaw === 'number' && Number.isInteger(repeatRaw) && repeatRaw > 0 ? repeatRaw
    : typeof repeatRaw === 'string' && /^\d+$/.test(repeatRaw) && Number(repeatRaw) > 0 ? Number(repeatRaw) : null
  const contextRaw = job.context_from
  const context_from = Array.isArray(contextRaw) ? contextRaw.map(String).filter(Boolean)
    : typeof contextRaw === 'string' ? contextRaw.split(',').map(item => item.trim()).filter(Boolean) : []
  return {
    id: String(job.id ?? ''), name: String(job.name ?? ''), prompt: String(job.prompt ?? ''), deliver: String(job.deliver ?? 'local'),
    schedule: typeof schedule === 'string' ? schedule : String(schedule?.expr ?? schedule?.display ?? job.schedule_display ?? ''),
    skills: Array.isArray(job.skills) ? job.skills.map(String) : [], script: String(job.script ?? ''), workdir: String(job.workdir ?? ''),
    timezone: String(job.timezone ?? ''), catch_up: typeof job.catch_up === 'boolean' ? job.catch_up : null, no_agent: job.no_agent === true,
    model: typeof job.model === 'string' ? job.model : '', provider: typeof job.provider === 'string' ? job.provider : '',
    repeat, context_from
  }
}
const CRON_RUN_MS = 24 * 60 * 60 * 1000 // the trigger call waits for the whole job, as Desktop's does

export const stampOf = (now: Date): string => {
  const two = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
}

// Colour codes and carriage returns mean nothing in a log panel.
export const cleanLine = (line: string): string => line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '').trimEnd()

/** What `hermes update --check` said, for the update row: nothing to do, something to install, or failed. */
export function readUpdateCheck(lines: string[], code?: number | null): { upToDate: boolean; channel: string | null; failed?: boolean; rollback?: boolean } {
  const text = lines.join('\n')
  const channel = /Update channel:\s*([A-Za-z0-9._-]+)/.exec(text)?.[1] ?? null
  if (code !== undefined && code !== 0) return { upToDate: false, channel, failed: true }
  // `main` says "Already up to date"; a release channel (stable, canary) says one of the others (hermes_cli/update_cmd_check.py).
  if (/checkout is newer than the selected release/i.test(text)) return { upToDate: false, channel, rollback: true }
  const upToDate = /already up to date|up to date with the latest release|no newer release|holding at this build/i.test(text)
  if (!upToDate && !/update available|selected release available|\d+ new commits? available/i.test(text)) return { upToDate, channel, failed: true }
  return { upToDate, channel }
}

/** The hand-off Hermes itself ships for a Windows update (the script native Desktop's Update button launches), as the
 *  arguments of the `cmd start` wrapper it must be started through: a bare hidden PowerShell dies before `-File` runs.
 *  `reopen` is the program the script starts when the update is over (its `-RelaunchExe`, which native Desktop uses for
 *  itself): this app's own executable, so the window that closed for the update comes back by itself. */
export function updateHandoffArgs(hermesHome: string, channel: string | null, reopen: string | null = null): string[] {
  const root = hermesCheckout(hermesHome)
  return ['/d', '/s', '/c', 'start', '', '/b', 'powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'desktop-update', 'windows.ps1'),
    '-InstallRoot', root, ...(channel ? targetArgs(channel, true) : []),
    ...(reopen && /\.exe$/i.test(reopen) && !/["&|<>^%\r\n]/.test(reopen) ? ['-RelaunchExe', reopen] : [])]
}

// The gateway's own log lines, without the per-line prefix that would fill the popover: "2026-11-17 07:47:35,729 INFO gateway.run: ".
const LOG_PREFIX = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})[,.]\d+\s+(?:INFO|WARNING|ERROR|DEBUG)\s+\S+:\s*/
const LOG_NOISE = /\bws (?:accepted|closed|response sent|ping|pong)\b|housekeeping|capability_check|Press Ctrl\+C/i
export function activityLines(text: string, keep = 12): string[] {
  return text.split(/\r?\n/).filter(line => LOG_PREFIX.test(line) && !LOG_NOISE.test(line)).slice(-keep)
    .map(line => line.replace(LOG_PREFIX, (_m, _day: string, time: string) => `${time}  `).slice(0, 220))
}

async function tail(path: string, bytes = 48_000): Promise<string> {
  const file = await open(path, 'r') // opened, read and closed: no handle is kept on a Hermes file
  try {
    const { size } = await file.stat()
    const length = Math.min(size, bytes)
    const buffer = Buffer.alloc(length)
    await file.read(buffer, 0, length, size - length)
    return buffer.toString('utf8')
  } finally {
    await file.close()
  }
}

const SYSTEM32 = win32.join(process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows', 'System32')

/** Native Desktop's processes in `tasklist` CSV. Windows compares names without case, so the filter also lists Hermes's command line,
 *  `hermes.exe`: this app's own ticket service, and any `hermes` in a terminal. Only the capital H is Desktop. */
export const desktopPids = (csv: string): string[] => [...csv.matchAll(/^"Hermes\.exe","(\d+)"/gm)].map(m => m[1])
const desktopNow = async (): Promise<string[]> => {
  try { return desktopPids((await run(`${win32.join(SYSTEM32, 'tasklist.exe')} /FI "IMAGENAME eq Hermes.exe" /FO CSV /NH`, { windowsHide: true, timeout: 10_000 })).stdout) } catch { return [] }
}
export const desktopRunning = async (): Promise<boolean> => (await desktopNow()).length > 0

interface Run { id: OpId; target?: UpdateTarget; lines: string[]; running: boolean; code: number | null; startedAt: number; archive?: string; child?: ChildProcess }
const MAX_LINES = 3000

export function registerOpsIpc(ipcMain: IpcMain, getWindow: () => BrowserWindow | null, gateway: unknown): void {
  let current: Run | null = null
  const fromWindow = (event: IpcMainInvokeEvent) => { const win = getWindow(); if (!win || win.isDestroyed() || event.sender !== win.webContents) throw new Error('maintenance is run from the workstation window only') }
  const send = (channel: string, value: unknown) => { const win = getWindow(); if (win && !win.isDestroyed()) win.webContents.send(channel, value) }
  const snapshot = () => (current ? {
    id: current.id, target: current.target, lines: current.lines, running: current.running, code: current.code, startedAt: current.startedAt, archive: current.archive ?? null,
    ...(current.id === 'update-check' && !current.running ? { update: readUpdateCheck(current.lines, current.code) } : {})
  } : null)

  ipcMain.handle('ops:state', event => { fromWindow(event); return snapshot() })
  ipcMain.handle('ops:workstation-update-check', event => { fromWindow(event); return checkWorkstationUpdate() })

  let heads: string[] = []
  let saving = false
  let updating = false
  // A gateway that is down runs nothing, and a Hermes too old to be asked keeps its own updater's wait: neither may block an update.
  const gatewayDown = () => fetch(`${endpoint.apiOrigin}/api/status`, { signal: AbortSignal.timeout(3_000) }).then(() => false, error => (error as Error)?.name !== 'TimeoutError')
  let endedHere = false // an updater started here ended while this window was open
  /** Hermes's own marker names the updater that runs, also one that an earlier window of this app started. */
  const updaterAlive = () => {
    try { const pid = parseInt(readFileSync(join(home(), '.hermes-update-in-progress'), 'utf8'), 10); return pid > 0 && process.kill(pid, 0) } catch { return false }
  }
  const activeWork = async () => {
    try { return readActiveWork(await hermesFetchJson('/api/hermes/update/active-work', { timeoutMs: 15_000 })) }
    catch (error) { if (/^404:/.test(String((error as Error)?.message)) || await gatewayDown()) return []; throw error }
  }
  const targetOf = (value: unknown): UpdateTarget => {
    if (isChannel(value)) return value
    if (typeof value === 'string' && value.startsWith('branch:') && heads.includes(value.slice(7))) return value as UpdateTarget
    throw new Error('Choose a channel or reload the list of origin branches')
  }
  ipcMain.handle('ops:update-branches', async event => {
    fromWindow(event)
    const { stdout } = await run('git ls-remote --heads origin', { cwd: hermesCheckout(home()), windowsHide: true, timeout: 30_000,
      maxBuffer: 4_000_000, env: { ...cleanEnv(process.env), GIT_TERMINAL_PROMPT: '0', LANGUAGE: 'C' } }).catch(() => { throw new Error('Could not list origin branches') })
    heads = originHeads(stdout)
    return heads
  })
  ipcMain.handle('ops:save-channel', async (event, channel: unknown) => {
    fromWindow(event)
    if (!isChannel(channel)) throw new Error('Unknown Hermes channel')
    if (saving || updating || current?.running) throw new Error('another operation is still running')
    saving = true
    try {
      return await hermesFetchJson('/api/hermes/update/channel', { method: 'POST', body: { channel }, timeoutMs: 60_000 })
    } finally { saving = false }
  })

  // One operation at a time: each is a Hermes process of its own, and two of them (a backup during a restart) must not overlap.
  ipcMain.handle('ops:run', (event, id: unknown, selection?: unknown) => {
    fromWindow(event)
    if (!OP_IDS.includes(id as OpId)) throw new Error('unknown operation')
    if (saving || updating || current?.running) throw new Error('another operation is still running')
    const target = id === 'update-check' && selection !== undefined ? targetOf(selection) : undefined
    const args = opArgs(id as OpId, home(), stampOf(new Date()), target)
    const started: Run = { target, id: id as OpId, lines: [], running: true, code: null, startedAt: Date.now(), ...(id === 'backup' ? { archive: args[2] } : {}) }
    current = started
    const push = (line: string) => {
      const clean = cleanLine(line)
      started.lines.push(clean)
      if (started.lines.length > MAX_LINES) started.lines.splice(0, started.lines.length - MAX_LINES)
      send('ops:line', { id: started.id, line: clean })
    }
    push(`> ${commandLine(args)}`)
    // Hermes prints UTF-8 (box drawing, check marks); say so, or a piped Python falls back to the console code page.
    const child = spawn(commandLine(args), { shell: true, windowsHide: true, cwd: home(), env: { ...cleanEnv(process.env), PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', NO_COLOR: '1' } })
    started.child = child
    let rest = ''
    const feed = (chunk: string) => { const parts = (rest + chunk).split('\n'); rest = parts.pop() ?? ''; parts.forEach(push) }
    for (const out of [child.stdout, child.stderr]) out?.setEncoding('utf8') // a character can arrive in two reads
    child.stdout?.on('data', feed)
    child.stderr?.on('data', feed)
    const finish = (code: number | null, note?: string) => {
      if (!started.running) return
      if (rest) { push(rest); rest = '' }
      if (note) push(note)
      started.running = false
      started.code = code
      started.child = undefined
      send('ops:done', snapshot())
    }
    child.on('error', error => finish(-1, `Could not start: ${error.message}`))
    child.on('close', code => finish(code))
    return snapshot()
  })

  // Stops the running operation and what it started (the shell's child is the Python process that does the work).
  ipcMain.handle('ops:stop', async event => {
    fromWindow(event)
    const pid = current?.running ? current.child?.pid : undefined
    if (!pid) return false
    await run(`${win32.join(SYSTEM32, 'taskkill.exe')} /PID ${pid} /T /F`, { windowsHide: true, timeout: 15_000 }).catch(() => {})
    return true
  })

  // Run a scheduled job now, or stop its run, through Hermes's HTTP API as native Desktop does: Hermes fires the job from the
  // gateway process and answers when it has ended, so the call is never awaited here and a closed window leaves the job running.
  // The id must be one the gateway lists. How it ended is read from Hermes's own record of the job, which the panel reloads.
  const cronRuns = new Set<string>()
  ipcMain.handle('cron:running', event => { fromWindow(event); return [...cronRuns] })
  ipcMain.handle('cron:run', async (event, jobId: unknown) => {
    fromWindow(event)
    if (!isJobId(jobId)) throw new Error('that is not a job id')
    if (cronRuns.has(jobId)) throw new Error('this job is already running')
    const listed = await (gateway as { request(method: string, params: Record<string, unknown>): Promise<{ jobs?: Array<{ job_id?: string }> }> }).request('cron.manage', { action: 'list', include_disabled: true })
    if (!listed?.jobs?.some(job => job.job_id === jobId)) throw new Error('Hermes does not list that job')
    cronRuns.add(jobId)
    const done = (code: number | null, error?: string) => { if (!cronRuns.delete(jobId)) return; send('cron:done', { jobId, code, ...(error ? { error } : {}) }) }
    hermesFetchJson(cronJobPath(jobId, 'trigger', home()), { method: 'POST', timeoutMs: CRON_RUN_MS }).then(() => done(0), (error: unknown) => done(1, String((error as Error)?.message ?? error)))
    return true
  })
  // Which jobs Hermes itself is running now, whoever started them (the scheduler, native Desktop, this window). Its `cron.manage`
  // list carries no such mark; the HTTP list does (`live_execution`). A failed read is "none known", never an error in the panel.
  ipcMain.handle('cron:live', async event => {
    fromWindow(event)
    const rows = await hermesFetchJson<Array<{ id?: unknown; live_execution?: unknown }>>(`/api/cron/jobs?profile=${encodeURIComponent(profileName(home()))}`, { timeoutMs: 15_000 }).catch(() => [])
    return Array.isArray(rows) ? rows.filter(row => row?.live_execution && isJobId(row.id)).map(row => row.id as string) : []
  })
  // Edit, create and read a job through the dashboard routes native Desktop uses (`PUT {updates}`, `POST`, `GET`), and its run history
  // (`/runs`: sessions plus the output of runs that have none). Fields are checked by `cronFields`; the gateway checks the rest.
  ipcMain.handle('cron:job', async (event, jobId: unknown) => {
    fromWindow(event)
    return cronEditable(await hermesFetchJson<Record<string, unknown>>(cronJobPath(jobId as string, '', home()), { timeoutMs: 15_000 }))
  })
  ipcMain.handle('cron:update', async (event, jobId: unknown, updates: unknown) => {
    fromWindow(event)
    const fields = cronFields(updates)
    if (!Object.keys(fields).length) throw new Error('nothing to change')
    return cronEditable(await hermesFetchJson<Record<string, unknown>>(cronJobPath(jobId as string, '', home()), { method: 'PUT', body: { updates: fields }, timeoutMs: 30_000 }))
  })
  ipcMain.handle('cron:create', async (event, job: unknown) => {
    fromWindow(event)
    const fields = cronFields(job)
    if (typeof fields.schedule !== 'string' || !fields.schedule.trim()) throw new Error('a job needs a schedule')
    const made = await hermesFetchJson<Record<string, unknown>>(`/api/cron/jobs?profile=${encodeURIComponent(profileName(home()))}`, { method: 'POST', body: { deliver: 'local', ...fields }, timeoutMs: 30_000 })
    return cronEditable(made)
  })
  // Undo of a job Hermes saved without a card, as native Desktop's control does it: `undo_session` tells that chat at its next turn.
  ipcMain.handle('cron:undo', async (event, jobId: unknown, sessionId: unknown) => {
    fromWindow(event)
    if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_.:-]{1,200}$/.test(sessionId)) throw new Error('that is not a conversation')
    await hermesFetchJson(cronJobPath(jobId as string, '', home(), `&undo_session=${encodeURIComponent(sessionId)}`), { method: 'DELETE', timeoutMs: 30_000 })
      .catch((error: unknown) => { if (!/^404:/.test(String((error as Error)?.message))) throw error }) // already gone is what Undo asks
    return true
  })
  ipcMain.handle('cron:runs', async (event, jobId: unknown) => {
    fromWindow(event)
    const out = await hermesFetchJson<{ runs?: unknown }>(cronJobPath(jobId as string, 'runs', home(), '&limit=5'), { timeoutMs: 15_000 })
    return Array.isArray(out?.runs) ? out.runs.map(row => cronRunRow(row as Record<string, unknown>)) : []
  })
  ipcMain.handle('cron:targets', async event => {
    fromWindow(event)
    const out = await hermesFetchJson<{ targets?: Array<{ id?: unknown; name?: unknown; home_target_set?: unknown }> }>(`/api/cron/delivery-targets?profile=${encodeURIComponent(profileName(home()))}`, { timeoutMs: 15_000 })
    return (out?.targets ?? []).filter(t => typeof t?.id === 'string').map(t => ({ id: t.id as string, name: String(t.name ?? t.id), ready: t.home_target_set !== false }))
  })
  ipcMain.handle('cron:cancel', async (event, jobId: unknown) => {
    fromWindow(event)
    return (await hermesFetchJson<{ cancelled?: boolean }>(cronJobPath(jobId as string, 'cancel', home()), { method: 'POST', timeoutMs: 30_000 }))?.cancelled === true
  })
  // Templates: Hermes's own catalog and its instantiate route. A gateway too old for the catalog answers 404: no templates, no error.
  ipcMain.handle('cron:blueprints', async event => {
    fromWindow(event)
    try {
      const out = await hermesFetchJson<{ blueprints?: Array<Record<string, any>> }>(`/api/cron/blueprints?profile=${encodeURIComponent(profileName(home()))}`, { timeoutMs: 15_000 })
      return (Array.isArray(out?.blueprints) ? out.blueprints : []).filter(b => b && typeof b.key === 'string').map(b => ({
        key: b.key as string, title: String(b.title ?? b.key), description: String(b.description ?? ''),
        fields: (Array.isArray(b.fields) ? b.fields : []).filter((f: any) => f && typeof f.name === 'string').map((f: any) => ({
          name: f.name as string, type: String(f.type ?? 'text'), label: String(f.label ?? f.name),
          default: typeof f.default === 'string' || typeof f.default === 'number' || typeof f.default === 'boolean' ? f.default : null,
          options: Array.isArray(f.options) ? f.options.map(String) : [], optional: f.optional === true, help: typeof f.help === 'string' ? f.help : ''
        }))
      }))
    } catch (error) {
      if (/^404:/.test(String((error as Error)?.message ?? error))) return []
      throw error
    }
  })
  ipcMain.handle('cron:blueprint-create', async (event, input: unknown) => {
    fromWindow(event)
    const body = (input ?? {}) as { blueprint?: unknown; values?: unknown }
    if (typeof body.blueprint !== 'string' || !/^[A-Za-z0-9_.:-]{1,120}$/.test(body.blueprint)) throw new Error('that is not a template')
    if (!body.values || typeof body.values !== 'object' || Array.isArray(body.values)) throw new Error('template values must be text')
    const values: Record<string, string> = {}
    for (const [key, value] of Object.entries(body.values as Record<string, unknown>)) {
      if (!/^[a-z0-9_]{1,40}$/i.test(key) || typeof value !== 'string' || value.length > 4000) throw new Error('template values must be text')
      values[key] = value
    }
    const made = await hermesFetchJson<Record<string, unknown>>(`/api/cron/blueprints/instantiate?profile=${encodeURIComponent(profileName(home()))}`, { method: 'POST', body: { blueprint: body.blueprint, values }, timeoutMs: 30_000 })
    return cronEditable(made)
  })

  // Start works while the gateway is stopped, when its HTTP API is gone: main's own `gateway attach --start`, the call that starts
  // the gateway for this window at launch. One at a time.
  let starting: Promise<{ ok: true }> | null = null
  ipcMain.handle('ops:gateway-start', event => {
    fromWindow(event)
    return (starting ??= attach(true, false).then(() => { opsPulse.invalidate('backend:status'); return { ok: true as const } }).finally(() => { starting = null }))
  })

  // The gateway's own account of itself (coalesced through opsPulse for 5 s so Backend popover & Status Bar never duplicate probes;
  // unreachable snapshots are never cached so recovery after gateway start/reconnect is immediate).
  ipcMain.handle('backend:status', async (event, force?: unknown) => {
    fromWindow(event)
    return opsPulse.read('backend:status', 5_000, async () => {
      const logPath = join(home(), 'logs', 'gateway.log')
      const [status, log, desktop] = await Promise.all([
        endpoint.apiOrigin ? fetch(`${endpoint.apiOrigin}/api/status`, { signal: AbortSignal.timeout(8_000) }).then(r => (r.ok ? r.json() : null)).catch(() => null) : null,
        tail(logPath).then(text => activityLines(text)).catch(() => [] as string[]),
        desktopRunning()
      ])
      const s = (status ?? {}) as Record<string, any>
      return {
        reachable: status !== null, version: s.version ?? null, sha: endpoint.codeSha, state: s.gateway_state ?? null, overall: s.overall ?? null,
        activeSessions: s.active_sessions ?? null, since: s.memory?.boot_id ?? null, canUpdate: s.can_update_hermes === true,
        components: Object.fromEntries(Object.entries(s.components ?? {}).map(([name, value]) => [name, String((value as any)?.status ?? '')])),
        platforms: Object.entries(s.gateway_platforms ?? {}).map(([name, value]) => ({ name, state: String((value as any)?.state ?? ''), attention: (value as any)?.needs_attention === true })),
        diskUsedPercent: typeof s.disk?.used_percent === 'number' ? s.disk.used_percent : null,
        log, logPath, desktopRunning: desktop
      }
    }, force === true, val => val.reachable)
  })
  ipcMain.handle('ops:pulse', event => { fromWindow(event); return opsPulse.snapshot() })

  // An open socket can still be wedged. Closing it sends the client down its ordinary reconnect path, as its own heartbeat
  // does; nothing in the gateway is touched and no turn is interrupted.
  // shortcut: reaches the vendored client's private socket, because it offers no public reconnect; if `npm run sync` ever
  // renames the field this quietly does nothing, and the button should then call whatever the client offers instead.
  ipcMain.handle('backend:reconnect', event => {
    fromWindow(event)
    opsPulse.invalidate('backend:status')
    const socket = (gateway as { ws?: { close(): void } | null }).ws
    if (!socket) return false
    try { socket.close() } catch { return false }
    return true
  })

  // Consume-once post-update check: surfaces failure/manual results from Workstation-started updates (never stealing
  // native Desktop's result file when no Workstation marker exists) and reports upstream gateway drift for `/hermes-workstation-doctor`.
  ipcMain.handle('ops:post-update', event => {
    fromWindow(event)
    if (updating || updaterAlive()) return null // the updater still runs: the marker is for its end
    const silent = endedHere
    endedHere = false
    let marker: PostUpdateMarker | null = null
    const mPath = postUpdateMarkerPath()
    if (mPath && existsSync(mPath)) {
      try { marker = JSON.parse(readFileSync(mPath, 'utf8')) as PostUpdateMarker } catch { marker = null }
      try { unlinkSync(mPath) } catch { /* ignore */ }
    }
    let result: HandoffResultFile | null = null
    if (marker) {
      const rPath = join(home(), '.hermes-update-result.json')
      if (existsSync(rPath)) {
        try {
          const parsed = JSON.parse(readFileSync(rPath, 'utf8')) as HandoffResultFile
          const finishedMs = typeof parsed?.finished_at === 'number' ? parsed.finished_at * 1000 : NaN
          if (!Number.isFinite(finishedMs) || finishedMs >= marker.triggeredAt - 10_000) {
            result = parsed
            // The hand-off knows only an exit code; Hermes's update log has the reason.
            if (parsed.ok === false) {
              try { result = { ...parsed, message: updateFailureReason(tailSync(join(home(), 'logs', 'update.log')), marker.triggeredAt) ?? parsed.message } } catch { /* its own message stays */ }
            }
            try { unlinkSync(rPath) } catch { /* ignore */ }
          }
        } catch { /* keep unparseable result untouched for inspection */ }
      }
    }
    const notice = resolvePostUpdateState({
      marker,
      result,
      gatewaySha: endpoint.codeSha,
      clientSha: typeof upstream?.sha === 'string' ? upstream.sha : null
    })
    if (silent && marker && !result && notice?.kind !== 'updated') return { kind: 'failed', message: 'The Hermes updater ended without a result. Its log is logs/desktop-update-handoff.log.', fromSha: marker.fromSha, toSha: endpoint.codeSha, clientSha: marker.clientSha, target: marker.target, runDoctor: false }
    return notice
  })

  // Updating is Hermes's own Windows hand-off, the one native Desktop's Update button starts: it updates the checkout,
  // rebuilds native Desktop and restarts the gateway, showing its own progress window. It refuses to touch anything while
  // Hermes works, so this app first asks what runs and waits for it here, where it can be seen (`updateGate.ts`).
  // Native Desktop must not be running (the rebuild replaces its files), so it is closed first when the user agreed to that.
  let pending: (() => Promise<void>) | null = null
  const gate = createUpdateGate({
    work: activeWork,
    launch: () => pending!(),
    changed: state => { if (state === null || state.phase === 'failed') { updating = false; pending = null } send('update:gate-changed', state) }
  })
  ipcMain.handle('update:work', event => { fromWindow(event); return activeWork() })
  ipcMain.handle('update:gate', event => { fromWindow(event); return gate.state() })
  ipcMain.handle('update:cancel', event => { fromWindow(event); return gate.cancel() })
  ipcMain.handle('update:start', async (event, options: unknown) => {
    fromWindow(event)
    if (updating) throw new Error('the update is already waiting or starting')
    updating = true
    try {
      const { closeDesktop, target, rollback, runDoctor, stopWork } = (options ?? {}) as { closeDesktop?: boolean; target?: unknown; rollback?: boolean; runDoctor?: boolean; stopWork?: boolean }
      const selected = await checkedTarget(target, rollback === true)
      if (closeDesktop !== true && await desktopRunning()) throw new Error('Hermes Desktop is open. It has to be closed for the update.')
      pending = () => launchUpdater(selected, { closeDesktop: closeDesktop === true, rollback: rollback === true, runDoctor: runDoctor !== false, stopWork: stopWork === true })
      const waiting = stopWork === true ? (await gate.force(), false) : await gate.begin()
      return { reopens: app.isPackaged, waiting }
    } catch (error) { updating = false; pending = null; throw error }
  })
  const checkedTarget = async (target: unknown, rollback: boolean): Promise<UpdateTarget> => {
    if (saving || current?.running) throw new Error('another operation is still running')
    const selected = targetOf(target)
    const last = snapshot()
    if (last?.id === 'update-check' && last.target === selected) {
      if (!last.update || last.update.failed || last.update.upToDate || Boolean(last.update.rollback) !== rollback || (isChannel(selected) && last.update.channel !== selected)) throw new Error('Check the selected target again before updating')
    } else {
      const info = await hermesFetchJson<HermesUpdateInfo>('/api/hermes/update/check?force=false')
      if (!isChannel(selected) || Boolean(info.rollback_to) !== rollback || (info.channel || info.branch) !== selected || !info.update_available || !info.can_apply) throw new Error('Check the selected target before updating')
    }
    return selected
  }
  const until = async (done: () => Promise<boolean>, ms: number): Promise<boolean> => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 500))) if (await done()) return true
    return done()
  }
  const launchUpdater = async (selected: UpdateTarget, { closeDesktop, rollback, runDoctor, stopWork }: { closeDesktop: boolean; rollback: boolean; runDoctor: boolean; stopWork: boolean }) => {
    // Only the packaged app can be opened again by its path; the development copy is electron.exe with arguments.
    const env = cleanEnv(process.env)
    const wrapped = wrapUpdateHandoff(home(), selected, app.isPackaged ? process.execPath : null, env)
    if (!existsSync(wrapped.scriptPath)) throw new Error('Hermes does not ship its Windows update script in this install; update from native Desktop')
    // Pre-flight marker check: refuse cleanly before closing Desktop or quitting Workstation when another update owns the marker.
    const psExe = win32.join(wrapped.cwd, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const preflight = await runFile(psExe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', wrapped.scriptPath, '-MarkerOp', 'reclaim', '-InstallRoot', join(home(), 'hermes-agent')], {
      windowsHide: true, timeout: 10_000, env
    }).catch(() => null)
    if (preflight?.stdout) {
      const verdict = parseMarkerVerdict(preflight.stdout)
      if (verdict.status === 'live') throw new Error(`Another Hermes update is already running (pid ${verdict.pid}). Wait for it to finish before starting another.`)
      if (verdict.status === 'held') throw new Error('Another Hermes update is using this install right now. Wait for it to finish before starting another.')
      if (verdict.status === 'busy') throw new Error('Another Hermes update is acquiring the update lock right now. Wait a moment and try again.')
    }
    const desktop = await desktopNow()
    if (desktop.length) {
      if (!closeDesktop) throw new Error('Hermes Desktop is open. It has to be closed for the update.')
      await run(`${win32.join(SYSTEM32, 'taskkill.exe')} ${desktop.map(pid => `/PID ${pid}`).join(' ')} /T /F`, { windowsHide: true, timeout: 20_000 }).catch(() => {}) // it closes to the tray, so a polite close would only hide it
      if (!await until(async () => !await desktopRunning(), 10_000)) throw new Error('Hermes Desktop did not close; nothing was changed')
    }
    // The user chose to stop the work: the gateway is stopped as Settings, Gateway does it, so the updater finds nothing to wait for.
    // This window's reconnect must not start it again meanwhile; the updater does, at its end.
    if (stopWork) {
      dial.held = true
      try {
        await hermesFetchJson('/api/gateway/stop?interrupt=true', { method: 'POST', body: {}, timeoutMs: 30_000 })
        if (!await until(gatewayDown, 90_000)) throw new Error('Hermes did not stop its work in time, so the update was not started. Nothing was installed.')
      } catch (error) { dial.held = false; throw error }
    }
    try { await handOver(wrapped, selected, { rollback, runDoctor, stopWork }) }
    catch (error) { if (stopWork) { dial.held = false; void attach(true, false).catch(() => {}) } throw error } // the stopped gateway comes back
  }
  const handOver = async (wrapped: ReturnType<typeof wrapUpdateHandoff>, selected: UpdateTarget, { rollback, runDoctor, stopWork }: { rollback: boolean; runDoctor: boolean; stopWork: boolean }) => {
    const mPath = postUpdateMarkerPath()
    const child = spawn(wrapped.command, wrapped.args, { detached: false, windowsHide: true, stdio: 'ignore', cwd: wrapped.cwd, env: wrapped.env })
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', code => reject(new Error(code === 2
        ? 'Another Hermes update is already running. Nothing was changed.'
        : `Windows updater exited before starting (code ${code ?? 'unknown'})`)))
      child.once('spawn', () => { child.unref(); setTimeout(resolve, 1500) })
    })
    if (mPath) {
      const marker: PostUpdateMarker = { triggeredAt: Date.now(), fromSha: endpoint.codeSha, clientSha: typeof upstream?.sha === 'string' ? upstream.sha : null, target: selected, rollback, runDoctor }
      try { writeFileSync(mPath, JSON.stringify(marker), 'utf8') } catch { /* non-fatal */ }
    }
    // This window closes when Hermes stops for the update, not before: until then nothing was touched, and an updater that gives up
    // leaves the window open to say why. After that it would sit on a dead connection and an old client. The updater runs on
    // without it, shows its own progress, and starts this app again at the end.
    const client = gateway as Partial<Pick<NodeJS.EventEmitter, 'on' | 'off'>>
    const close = () => { release(); gate.rest(); hermesHttp.stopTickets(); app.quit() }
    // A dropped socket alone proves nothing (Reconnect, a sleep, a blip): only a gateway that no longer answers has stopped.
    let checking = false
    let over = false
    const onEvent = (event: { type?: string }) => {
      if (checking || (event.type !== 'gateway.reconnecting' && event.type !== 'gateway.start_timeout')) return
      checking = true
      void until(async () => over || await gatewayDown(), 60_000).then(down => { checking = false; if (down && !over) close() })
    }
    const release = () => client.off?.('event', onEvent)
    const soon = stopWork ? setTimeout(close, 1500) : undefined
    child.once('exit', code => {
      over = true; clearTimeout(soon); release(); dial.held = false; gate.end()
      if (stopWork && code !== 0) void attach(true, false).catch(() => {}) // the stopped gateway comes back
      endedHere = true; send('update:ended', null)
    })
    if (!stopWork) client.on?.('event', onEvent)
  }
}
