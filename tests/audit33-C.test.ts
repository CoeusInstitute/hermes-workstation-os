import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scriptRefusal } from '../src/shared/canvasPilot'
import { loginMatches } from '../src/shared/loginFill'
import { bookmarkKey } from '../src/renderer/viewport/bookmarks'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')
const plan = (...args: string[]) => JSON.parse(execFileSync(process.execPath, ['cli/canvas.mjs', '--plan', ...args], { encoding: 'utf8' }))

describe('audit 33, lane C: canvas', () => {
  it('C1: a scripted page takes no login, and a page that took one takes no js, until it navigates', () => {
    expect(scriptRefusal('loginFill', { scripted: true })).toMatch(/reload the page first/)
    expect(scriptRefusal('js', { filled: true })).toMatch(/until the page navigates/)
    expect(scriptRefusal('loginFill', { filled: true })).toBeNull()
    expect(scriptRefusal('js', { scripted: true })).toBeNull()
    expect(scriptRefusal('js', undefined)).toBeNull()
    expect(scriptRefusal('loginFill', undefined)).toBeNull()
    const host = read('src/renderer/viewport/bridgeHost.ts')
    expect(host).toMatch(/did-navigate/)
    expect(host).toMatch(/scriptRefusal\('loginFill', marks\)/)
    expect(host).toMatch(/scriptRefusal\(action, marks\)/)
  })

  it('C8: a malformed X-Hermes-Session is a 400, not the open conversation', () => {
    expect(read('src/main/tabBridge.ts')).toMatch(/named !== undefined && !\/\^\[A-Za-z0-9\._:-\]\{1,200\}\$\/\.test\(String\(named\)\)\) return json\(res, 400/)
  })

  it('C16: the pictures of pages are deleted when the app quits', () => {
    expect(read('src/main/tabBridge.ts')).toMatch(/will-quit', \(\) => \{[\s\S]*?try \{ rmSync\(shotsDir\(\)/)
  })

  it('C10: a saved password is filled over https, or over http only on this machine', () => {
    expect(loginMatches('example.com', 'http://example.com/login')).toBe(false)
    expect(loginMatches('example.com', 'https://example.com/login')).toBe(true)
    expect(loginMatches('localhost', 'http://localhost:3000/')).toBe(true)
    expect(loginMatches('127.0.0.1', 'http://127.0.0.1:8790/')).toBe(true)
    expect(loginMatches('example.com', 'http://localhost:3000/')).toBe(false)
  })

  it('C5: free text keeps its dashes; -t before the command and the command\'s own options still work; -- ends options', () => {
    expect(plan('run', 'ls', '-t')).toEqual({ action: 'act', body: { action: 'run', command: 'ls -t' } })
    expect(plan('run', 'ls', '-h')).toEqual({ action: 'act', body: { action: 'run', command: 'ls -h' } })
    expect(plan('js', 'x', '--json', '--new')).toEqual({ action: 'act', body: { action: 'js', code: 'x --json --new' } })
    expect(plan('run', 'dir', '--wait', '9000')).toEqual({ action: 'act', body: { action: 'run', command: 'dir', wait_ms: 9000 } })
    expect(plan('fill', 'Search', 'a', '-t', '5', '--enter')).toEqual({ action: 'act', body: { action: 'fill', field: 'Search', text: 'a -t 5', enter: true } })
    expect(plan('-t', '4', 'run', 'ls')).toEqual({ action: 'act', body: { tab: '4', action: 'run', command: 'ls' } })
    expect(plan('run', '-t', '4', 'ls')).toEqual({ action: 'act', body: { tab: '4', action: 'run', command: 'ls' } })
    expect(plan('type', 'a', '--max', '3')).toEqual({ action: 'act', body: { action: 'type', text: 'a --max 3' } })
    expect(plan('run', '--', 'ls', '-t', '--wait')).toEqual({ action: 'act', body: { action: 'run', command: 'ls -t --wait' } })
  })

  it('C9: a bridge file left by a closed app is passed over for the one that answers', async () => {
    const roaming = mkdtempSync(join(tmpdir(), 'canvas-bridge-'))
    const live = createServer((req, res) => {
      const ok = req.headers.authorization === 'Bearer live-token'
      res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(!ok ? { ok: false, error: 'unauthorized' } : req.url === '/state' ? { ok: true, result: { protocol: 2, tabs: [{ line: 'LIVE-TAB' }], foreground: true } } : { ok: false }))
    })
    await new Promise<void>(done => live.listen(0, '127.0.0.1', done))
    const dead = createServer()
    await new Promise<void>(done => dead.listen(0, '127.0.0.1', done))
    const deadPort = (dead.address() as { port: number }).port
    await new Promise(done => dead.close(done)) // nothing listens there any more
    const put = (name: string, port: number, token: string, started: string) => {
      mkdirSync(join(roaming, name), { recursive: true })
      writeFileSync(join(roaming, name, 'tabs-bridge.json'), JSON.stringify({ url: `http://127.0.0.1:${port}`, token, started }))
    }
    put('hermes-workstation-os-dev', deadPort, 'dead-token', '2026-11-27T12:00:00Z') // the newest, but closed
    put('hermes-workstation-os', (live.address() as { port: number }).port, 'live-token', '2026-11-27T10:00:00Z')
    const run = (env: NodeJS.ProcessEnv) => new Promise<{ code: number | null; out: string }>(done => {
      execFile(process.execPath, ['cli/canvas.mjs', 'tabs'], { env: { ...process.env, APPDATA: roaming, HERMES_WORKSTATION_DATA_DIR: '', HERMES_CRON_SESSION: '', CANVAS_PROFILE: '', ...env } }, (error, stdout) => done({ code: error ? (error as { code?: number }).code ?? 1 : 0, out: stdout }))
    })
    try {
      expect((await run({ HERMES_WORKSTATION_DATA_DIR: join(roaming, 'hermes-workstation-os'), CANVAS_PROFILE: 'dev' })).out).toMatch(/LIVE-TAB/)
      expect((await run({ HERMES_WORKSTATION_DATA_DIR: 'relative-folder' })).code).toBe(3)
      expect((await run({ HERMES_WORKSTATION_DATA_DIR: join(roaming, 'other') })).code).toBe(3)
      put('hermes-workstation-dev', (live.address() as { port: number }).port, 'live-token', '2026-11-27T11:00:00Z')
      expect((await run({})).out).toMatch(/LIVE-TAB/)
      expect((await run({ CANVAS_PROFILE: 'dev' })).code).toBe(3) // only the closed one to try: exit code 3 stays
    } finally {
      live.close()
      rmSync(roaming, { recursive: true, force: true })
    }
  }, 20_000)

  it('C4, C18, C14: the address field leaves a typing field alone; a tab\'s own buttons do not activate it; a dead shell is not typed into', () => {
    expect(read('src/renderer/viewport/BrowserTab.tsx')).toMatch(/const typing = at instanceof HTMLElement && at !== input\.current[\s\S]{0,200}!typing\) input\.current\?\.focus\(\)/)
    expect(read('src/renderer/viewport/Viewport.tsx')).toMatch(/onKeyDown=\{e => \{ if \(e\.target === e\.currentTarget && /)
    const terminals = read('src/renderer/viewport/terminals.ts')
    expect(terminals).toMatch(/type\(text\) \{[^}]*if \(dead && !text\.includes\('\\r'\)\) throw new Error/)
    expect(terminals).not.toMatch(/send \{"action"/)
  })

  it('C6, C13: a hidden editor does not report what is shown; a read does not overwrite what was typed meanwhile', () => {
    const file = read('src/renderer/viewport/FileTab.tsx')
    expect(file).toMatch(/<TextFile [^>]*quiet=\{!source\}/)
    expect(file).toMatch(/if \(!hiddenRef\.current\) reportShown/)
    expect(file).toMatch(/const r = await window\.files\.read\(path\)[\s\S]{0,120}if \(!force && dirtyRef\.current\) return/)
    expect(file).toMatch(/void load\(true\)[\s\S]{0,160}Reload from disk/)
  })

  it('C3: artifact paths in Git Bash form are converted once, for the thumbnail, the file tab and Reveal, and a refused Reveal is caught', () => {
    const tab = read('src/renderer/viewport/ArtifactsTab.tsx')
    expect(tab).toMatch(/return asWindowsPath\(value\)/)
    expect(tab).toMatch(/artifacts\.thumb\(cleanPath\(artifact\.value\)\)/)
    expect(tab).toMatch(/files\.reveal\(cleanPath\(a\.value\)\)\.catch/)
  })

  it('C12, C19: a trailing slash is the same bookmark, saving never reloads the page, and a row is a button', () => {
    expect(bookmarkKey('https://a.com/x/')).toBe(bookmarkKey('https://a.com/x'))
    const dock = read('src/renderer/viewport/BrowserDock.tsx')
    expect(dock).toMatch(/const savePage = \(parentId: string \| null\) => \{ if \(page\.url\) onAddLink\(parentId\) \}/)
    expect(dock).not.toMatch(/onOpen\(page\.url\)/)
    expect(dock).toMatch(/role="button" tabIndex=\{0\}/)
    expect(read('src/renderer/viewport/bookmarks.ts')).toMatch(/bookmarkKey\(n\.url \?\? ''\) === bookmarkKey\(url\)/)
  })
})
