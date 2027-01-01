import { EventEmitter } from 'node:events'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

const elec = vi.hoisted(() => ({
  forks: [] as Array<{ killed: boolean; postMessage: (msg: any) => void; on: (e: string, f: (...a: any[]) => void) => void }>,
  app: { on: vi.fn(), getPath: () => '', isPackaged: false, quit: vi.fn() },
  dialog: { showMessageBox: vi.fn() },
  nativeImage: { createFromBitmap: vi.fn() },
  shell: { openPath: vi.fn(), readShortcutLink: vi.fn(), trashItem: vi.fn() },
  utilityProcess: { fork: vi.fn() }
}))
vi.mock('electron', () => elec)

import { parseMarkerVerdict } from '../src/main/ops'
import { defaultNotesVaultDir } from '../src/main/vaultClip'
import { pickSpellCheckerLanguage } from '../src/main/spellLanguage'
import { allowLeave, noteLink, pageHasUnsaved, watchLeaveQuestion } from '../src/main/leaveQuestion'
import { registerExplorerIpc } from '../src/main/explorer'
import { backupArchive } from '../src/main/hermesApi'

const readSrc = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')

describe('rev 136 browser package: main process and security fixes', () => {
  afterEach(() => { vi.useRealTimers(); elec.forks.length = 0; vi.restoreAllMocks() })

  it('D1: picks the first preferred system language Chromium has a spell checker for', () => {
    expect(pickSpellCheckerLanguage(['en-US', 'de', 'fr'], ['fr-CA', 'de-DE'], 'en-US')).toBe('fr')
    expect(pickSpellCheckerLanguage(['en-US', 'de'], ['de-DE'], 'en-US')).toBe('de')
    expect(pickSpellCheckerLanguage(['en-US'], ['es-ES'], 'es-MX')).toBe('en-US')
    expect(pickSpellCheckerLanguage([], ['en-US'], 'en-US')).toBeNull()
  })

  it('D2: reads the updater marker verdict named held', () => {
    expect(parseMarkerVerdict('held\n')).toEqual({ status: 'held' })
    expect(parseMarkerVerdict('live 42')).toEqual({ status: 'live', pid: 42 })
    expect(readSrc('src/main/ops.ts')).toContain("verdict.status === 'held'")
  })

  it('A12: a backup copy reads only a zip directly in the backups folder of Hermes', async () => {
    const home = mkdtempSync(join(tmpdir(), 'hw-rev136-backup-')), root = join(home, 'backups')
    try {
      mkdirSync(join(root, 'deep'), { recursive: true })
      for (const file of [join(root, 'a.zip'), join(root, 'state.db'), join(root, 'deep', 'b.zip'), join(home, '.env'), join(home, 'c.zip')]) writeFileSync(file, 'x')
      expect(await backupArchive(join(root, 'a.zip'), root)).toMatch(/a\.zip$/)
      for (const bad of [join(root, 'state.db'), join(root, 'deep', 'b.zip'), join(root, '..', '.env'), join(root, '..', 'c.zip')]) await expect(backupArchive(bad, root)).rejects.toThrow('not a Hermes backup')
      for (const gone of [join(root, 'later.zip'), '', null, 7]) await expect(backupArchive(gone, root)).rejects.toThrow('not there yet')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('D3: Notes-Vault uses an existing OneDrive place, else Documents', () => {
    const home = mkdtempSync(join(tmpdir(), 'hw-rev136-vault-'))
    try {
      expect(defaultNotesVaultDir(home)).toBe(join(home, 'Documents', 'Notes-Vault'))
      mkdirSync(join(home, 'OneDrive', 'Documents'), { recursive: true })
      expect(defaultNotesVaultDir(home)).toBe(join(home, 'OneDrive', 'Documents', 'Notes-Vault'))
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('D4 and the Windows path hardening: git is English; tasklist/taskkill use System32 paths', () => {
    expect(readSrc('src/main/project.ts')).toContain("LANGUAGE: 'C'")
    expect(readSrc('src/main/ops.ts')).toContain("GIT_TERMINAL_PROMPT: '0', LANGUAGE: 'C'")
    const ops = readSrc('src/main/ops.ts')
    expect(ops).toContain("win32.join(SYSTEM32, 'tasklist.exe')")
    expect(ops).toContain("win32.join(SYSTEM32, 'taskkill.exe')")
  })

  it('F3: the canvas command ignores a bridge file that is not loopback and uses the loopback one', async () => {
    const roaming = mkdtempSync(join(tmpdir(), 'hw-rev136-canvas-'))
    let hit = 0
    const server = createServer((req, res) => {
      hit += 1
      const ok = req.headers.authorization === 'Bearer good'
      res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(!ok ? { ok: false, error: 'unauthorized' } : { ok: true, result: { protocol: 2, tabs: [{ line: 'LIVE-TAB' }], foreground: true } }))
    })
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    const port = (server.address() as { port: number }).port
    const put = (name: string, url: string) => {
      mkdirSync(join(roaming, name), { recursive: true })
      writeFileSync(join(roaming, name, 'tabs-bridge.json'), JSON.stringify({ url, token: 'good', pid: process.pid, started: new Date().toISOString() }))
    }
    const canvas = () => new Promise<{ code: number; out: string }>(done => {
      execFile(process.execPath, ['cli/canvas.mjs', 'tabs'], { env: { ...process.env, APPDATA: roaming, CANVAS_PROFILE: 'dev', HERMES_SESSION_ID: '' } }, (error, stdout) => done({ code: error ? (error as { code?: number }).code ?? 1 : 0, out: stdout }))
    })
    try {
      put('hermes-workstation-os-dev', `http://localhost:${port}`) // same machine by name, but not the loopback address rule
      const bad = await canvas()
      expect(bad.code).toBe(3)
      expect(hit).toBe(0)
      put('hermes-workstation-os-dev', `http://127.0.0.1:${port}`)
      const good = await canvas()
      expect(good.code).toBe(0)
      expect(good.out).toMatch(/LIVE-TAB/)
    } finally {
      server.close()
      rmSync(roaming, { recursive: true, force: true })
    }
  }, 20_000)

  it('F4: fx:size times out, replaces the helper, and the next fx:list reaches a fresh one', async () => {
    const win = { webContents: {}, isDestroyed: () => false }
    const handlers = new Map<string, (...args: any[]) => any>()
    const ipcMain = { handle: (channel: string, fn: any) => handlers.set(channel, fn), on: vi.fn() }
    elec.utilityProcess.fork.mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), {
        killed: false,
        kill() { this.killed = true },
        postMessage(msg: any) {
          if (msg.op === 'list') {
            child.emit('message', { id: msg.id, result: { names: '', size: new Float64Array(), mtime: new Float64Array(), attr: new Uint32Array() } })
          }
          // size never answers
        }
      })
      elec.forks.push(child as never)
      return child
    })
    registerExplorerIpc(ipcMain as never, () => win as never)
    const event = { sender: win.webContents }
    vi.useFakeTimers()
    const size = handlers.get('fx:size')!(event, 'job-1', 'C:\\temp')
    const rejected = size.then(() => null, (error: Error) => error)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await rejected).toBeInstanceOf(Error)
    expect(elec.forks[0].killed).toBe(true)
    const listed = await handlers.get('fx:list')!(event, 'C:\\temp')
    expect(listed).toMatchObject({ names: '' })
    expect(elec.forks.length).toBe(2)
  })

  it('H2: keeps a page that refuses to leave, says where its link leads, and lets the answered navigation go', () => {
    vi.useFakeTimers()
    try {
      const guest = Object.assign(new EventEmitter(), { id: 7 }) as any
      const asked: Array<{ contentsId: number; url: string }> = []
      watchLeaveQuestion(guest, q => asked.push(q))
      const unload = () => { const event = { preventDefault: vi.fn() }; guest.emit('will-prevent-unload', event); return event.preventDefault.mock.calls.length === 1 }
      // The page it stands on is no target: only the link that was pressed is.
      guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'https://b.example/here' })
      noteLink(guest, 'https://b.example/next')
      expect(unload()).toBe(false)
      expect(asked.at(-1)).toEqual({ contentsId: 7, url: 'https://b.example/next' })
      allowLeave(guest)
      expect(unload()).toBe(true)
      expect(asked).toHaveLength(1)
      // Nothing was pressed, the press is old, or it is no web address: the target is not known.
      expect(unload()).toBe(false)
      expect(asked.at(-1)?.url).toBe('')
      noteLink(guest, 'https://b.example/old'); vi.advanceTimersByTime(6000); unload()
      expect(asked.at(-1)?.url).toBe('')
      noteLink(guest, 'file:///C:/x'); unload()
      expect(asked.at(-1)?.url).toBe('')
      // Then the next press by hand goes through, for longer, and once.
      allowLeave(guest, true); vi.advanceTimersByTime(10_000)
      expect(unload()).toBe(true)
      expect(unload()).toBe(false)
      allowLeave(guest); vi.advanceTimersByTime(3000)
      expect(unload()).toBe(false)
    } finally { vi.useRealTimers() }
    expect(readSrc('src/renderer/viewport/Viewport.tsx')).toContain('window.shell.pageUnsaved')
    // A page Hermes only read is the person's: they are asked.
    expect(readSrc('src/renderer/viewport/BrowserTab.tsx')).toContain("getAgentUseSnapshot()[id]?.mode === 'drive'")
  })

  it('H2: a page that does not answer the unsaved question is let go', async () => {
    const guest = {
      isDestroyed: () => false,
      isCrashed: () => false,
      mainFrame: { framesInSubtree: [{ executeJavaScript: () => new Promise(() => {}) }] }
    } as any
    vi.useFakeTimers()
    const pending = pageHasUnsaved(guest, 1000)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await pending).toBe(false)
    const yes = { ...guest, mainFrame: { framesInSubtree: [{ executeJavaScript: async () => true }] } }
    expect(await pageHasUnsaved(yes)).toBe(true)
  })
})
