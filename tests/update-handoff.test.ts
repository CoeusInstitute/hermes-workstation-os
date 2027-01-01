import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { dial, endpoint } from '../src/main/attach'
import { desktopPids, registerOpsIpc, resolvePostUpdateState } from '../src/main/ops'

const el = vi.hoisted(() => ({ dir: '', quit: vi.fn(), commands: [] as string[], tasks: '', child: null as any, http: vi.fn() }))
vi.mock('electron', () => ({ app: { isPackaged: true, quit: el.quit, getPath: () => el.dir } }))
vi.mock('../src/main/hermesHttp', () => ({ hermesFetchJson: el.http, stopTickets: vi.fn() }))
vi.mock('node:child_process', async real => ({
  ...(await real() as object),
  exec: (command: string, _o: unknown, cb: (e: null, out: object) => void) => {
    el.commands.push(command)
    if (command.includes('taskkill.exe')) el.tasks = CLI
    cb(null, { stdout: command.includes('tasklist.exe') ? el.tasks : '{}' })
  },
  execFile: (_f: string, _a: string[], _o: unknown, cb: (e: null, out: object) => void) => cb(null, { stdout: 'absent' }),
  spawn: () => { el.child = Object.assign(new EventEmitter(), { unref: () => {} }); setImmediate(() => el.child.emit('spawn')); return el.child }
}))

// As Windows printed them on 2026-12-29: both names match the filter, only the first is native Desktop.
const DESKTOP = '"Hermes.exe","10676","Console","1","163,984 K"\r\n"Hermes.exe","28032","Console","1","166,420 K"\r\n'
const CLI = '"hermes.exe","4242","Console","1","9,100 K"\r\n'
const sender = {}
const SYSTEM32 = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
let gateway: EventEmitter
let sent: string[]
let up: boolean
const register = () => {
  const handlers: Record<string, (...args: any[]) => any> = {}
  gateway = new EventEmitter(); sent = []
  registerOpsIpc({ handle: (k: string, fn: any) => { handlers[k] = fn } } as never, () => ({ webContents: Object.assign(sender, { send: (k: string) => sent.push(k) }), isDestroyed: () => false }) as never, gateway)
  return handlers
}
const start = (h: ReturnType<typeof register>, more = {}) => h['update:start']({ sender }, { closeDesktop: false, target: 'main', rollback: false, ...more })
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

beforeEach(() => {
  el.dir = mkdtempSync(join(tmpdir(), 'hw-handoff-')); mkdirSync(join(el.dir, 'hermes-agent', 'scripts', 'desktop-update'), { recursive: true })
  writeFileSync(join(el.dir, 'hermes-agent', 'scripts', 'desktop-update', 'windows.ps1'), '')
  endpoint.home = el.dir; endpoint.codeSha = 'aaaa'; up = true
  el.commands.length = 0; el.tasks = CLI; el.quit.mockClear()
  el.http.mockImplementation(async (path: string) => { if (path.includes('/gateway/stop')) up = false; return path.includes('active-work') ? { active_work: [] } : { update_available: true, can_apply: true, branch: 'main' } })
  vi.stubGlobal('fetch', async () => { if (!up) throw new TypeError('fetch failed'); return { ok: true } })
})
afterEach(() => { vi.unstubAllGlobals(); endpoint.home = null; endpoint.codeSha = null; dial.held = false; rmSync(el.dir, { recursive: true, force: true }) })

it('tells native Desktop from the hermes command line', () => {
  expect(desktopPids(DESKTOP + CLI)).toEqual(['10676', '28032'])
  expect(desktopPids(CLI)).toEqual([])
  expect(desktopPids('INFO: No tasks are running which match the specified criteria.')).toEqual([])
})

it('updates while only its own ticket service runs, and ends nothing', async () => {
  const h = register()
  expect(await start(h)).toEqual({ reopens: true, waiting: false })
  expect(el.commands.filter(c => c.includes('taskkill.exe'))).toEqual([])
})

it('closes native Desktop by its processes, never by name', async () => {
  el.tasks = DESKTOP + CLI
  await expect(start(register())).rejects.toThrow(/Desktop is open/)
  await start(register(), { closeDesktop: true })
  expect(el.commands.filter(c => c.includes('taskkill.exe'))).toEqual([`${join(SYSTEM32, 'taskkill.exe')} /PID 10676 /PID 28032 /T /F`])
})

it('a dropped socket does not close the window while Hermes answers; a gateway that is gone does', async () => {
  await start(register())
  gateway.emit('event', { type: 'gateway.reconnecting' })
  await wait(700)
  expect(el.quit).not.toHaveBeenCalled()
  up = false
  await wait(700)
  expect(el.quit).toHaveBeenCalledTimes(1)
})

it('an updater that ends without a result is a failure, said once', async () => {
  const h = register()
  await start(h)
  expect(h['ops:post-update']({ sender })).toBeNull()
  el.child.emit('exit', 1)
  expect(sent).toContain('update:ended')
  expect(h['ops:post-update']({ sender })).toMatchObject({ kind: 'failed', message: expect.stringContaining('without a result') })
  expect(h['ops:post-update']({ sender })?.kind).not.toBe('failed')
})

it('another window\'s updater that still runs keeps its marker', async () => {
  const h = register()
  await start(h); el.child.emit('exit', 1)
  const lock = join(el.dir, '.hermes-update-in-progress')
  writeFileSync(lock, `${process.pid}\n1\n`)
  expect(h['ops:post-update']({ sender })).toBeNull()
  rmSync(lock)
  expect(h['ops:post-update']({ sender })?.kind).toBe('failed')
})

it('stopping the work holds the reconnect, and an updater that dies at once leaves the window open', async () => {
  const h = register()
  await start(h, { stopWork: true })
  expect(el.http.mock.calls.some(([path]) => path === '/api/gateway/stop?interrupt=true')).toBe(true)
  expect(dial.held).toBe(true)
  el.child.emit('exit', 1)
  expect(dial.held).toBe(false)
  await wait(1700)
  expect(el.quit).not.toHaveBeenCalled()
  expect(el.commands.some(c => c.startsWith('hermes gateway attach --json --start'))).toBe(true)
})

it('a build that already differed from Hermes proves no update', () => {
  const marker = { triggeredAt: Date.now(), fromSha: 'bbbb', clientSha: 'aaaa', target: 'main', rollback: false, runDoctor: true }
  expect(resolvePostUpdateState({ marker, result: null, gatewaySha: 'bbbb', clientSha: 'aaaa' })?.kind).toBe('drift')
  expect(resolvePostUpdateState({ marker, result: null, gatewaySha: 'cccc', clientSha: 'aaaa' })?.kind).toBe('updated')
})
