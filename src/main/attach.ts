import { exec } from 'node:child_process'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { BACKEND_BOOT_WAIT_TIMEOUT_MS } from '@hermes/shared/desktop-wait-budgets'

const run = promisify(exec)

export const REQUIRED_CAPABILITIES = ['session-transcript-v1', 'session-list-picker-v1', 'event-replay-v1', 'session-client-v1']

export interface Grant { url: string; protocols: string[]; profile_id: string; instance_id: string }

/** Where the gateway that last answered serves plain HTTP (its public schema and defaults), and the Hermes commit it runs. */
export const endpoint: { apiOrigin: string | null; codeSha: string | null; home: string | null; instanceId: string | null } = { apiOrigin: null, codeSha: null, home: null, instanceId: null }

/** Default Hermes home directory across Windows and POSIX environments. */
export const defaultHermesHome = (): string =>
  process.env.HERMES_HOME || (process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'hermes')
    : join(homedir(), '.hermes'))

/** Active Hermes home directory: prefers the gateway's reported home so profile switches propagate everywhere. */
export const hermesHome = (): string => endpoint.home || defaultHermesHome()

// A named profile owns state, not a second copy of the runtime and source tree.
export function installRoot(home: string): string {
  return /[\\/]profiles[\\/][^\\/]+[\\/]?$/i.test(home) ? resolve(home, '../..') : home
}

export const hermesCheckout = (home: string): string =>
  process.env.HERMES_WORKSTATION_CHECKOUT?.trim() || join(installRoot(home), 'hermes-agent')

export function parseAttach(stdout: string): Grant {
  let out
  try { out = JSON.parse(stdout) } catch { throw new Error('hermes gateway attach returned invalid JSON') }
  if (typeof out?.url !== 'string' || !Array.isArray(out?.protocols) || !out?.endpoint) {
    throw new Error('hermes gateway attach returned no grant')
  }
  // Loopback only: this origin is later fetched without credentials, so it must never be somewhere else.
  const origin = typeof out.endpoint.api_origin === 'string' && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(out.endpoint.api_origin) ? out.endpoint.api_origin : null
  Object.assign(endpoint, { apiOrigin: origin, codeSha: out.endpoint.code_sha ?? null, home: out.endpoint.profile_id ?? null, instanceId: out.endpoint.instance_id ?? null })
  return { url: out.url, protocols: out.protocols, profile_id: out.endpoint.profile_id, instance_id: out.endpoint.instance_id }
}

/** The gateway this window may start outlives it and runs cron jobs and tools: it must not inherit Electron's or the build's variables. */
export function cleanEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const out = { ...env }
  for (const key of Object.keys(out)) if (/^(ELECTRON_|npm_|VITE_)/i.test(key) || ['NODE_OPTIONS', 'NODE_ENV', 'INIT_CWD'].includes(key)) delete out[key]
  return out
}

/** Command line and exec timeout for `hermes gateway attach`. Cold-starting (`--start`/`--recover`) passes Hermes's shared 180 s boot deadline and gives `exec` 15 s of headroom past it. */
export function attachCommand(start: boolean, recover: boolean): { command: string; timeout: number } {
  const flag = start ? ' --start' : recover ? ' --recover' : ''
  const boot = start || recover
  const deadline = boot ? ` --timeout ${Math.round(BACKEND_BOOT_WAIT_TIMEOUT_MS / 1000)}` : ''
  return {
    command: `hermes gateway attach --json${flag}${deadline}`,
    timeout: boot ? BACKEND_BOOT_WAIT_TIMEOUT_MS + 15_000 : 90_000
  }
}

/** Set while this app has stopped the gateway for an update: a reconnect that recovers it would start the old one again under the updater. */
export const dial = { held: false }

/** Called by the gateway client for the first dial and again for every reconnect (tickets are single-use, 30 s). */
export async function attach(start: boolean, recover: boolean): Promise<Grant> {
  if (dial.held) throw new Error('update_paused')
  const { command, timeout } = attachCommand(start, recover)
  // Constant command line, no user input. `hermes` is hermes.cmd on Windows, so a shell is required.
  try {
    const { stdout } = await run(command, { windowsHide: true, timeout, env: cleanEnv(process.env) })
    return parseAttach(stdout)
  } catch (error) {
    const msg = String((error as { stderr?: string; message?: string })?.stderr ?? (error as Error)?.message ?? error)
    if (/is not recognized|ENOENT|not found/i.test(msg)) {
      throw new Error('Hermes CLI was not found on PATH. Install Hermes Agent, make sure "hermes --version" works in a normal (non-admin) terminal, then reconnect.')
    }
    throw error
  }
}

export function missingCapabilities(described: { capabilities?: string[]; session_create?: { sources?: string[] } }): string[] {
  const have = new Set(described.capabilities ?? [])
  const missing = REQUIRED_CAPABILITIES.filter(name => !have.has(name))
  if (!described.session_create?.sources?.includes('gui')) missing.push('source:gui')
  return missing
}
