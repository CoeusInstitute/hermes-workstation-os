// @vitest-environment jsdom
import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CREDENTIAL_FILE, openRefusal, scriptRefusal } from '../src/shared/canvasPilot'
import { clickScript, evalScript, lookScript } from '../src/renderer/viewport/pageScripts'
import { commit, commitMessage, pickTool, push, readChanges, stage, toolFiles, unstage } from '../src/main/project'

let haveGit = true
try { execFileSync('git', ['--version']) } catch { haveGit = false }
const dir = mkdtempSync(join(tmpdir(), 'hw-audit48d2-'))
const fresh = (name: string) => { const p = join(dir, name); mkdirSync(p, { recursive: true }); return p }
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const exe = process.platform === 'win32' ? 'hwtool.exe' : 'hwtool'

describe('audit 48, lane D2: D21 git and gh are never the repository folder\'s own', () => {
  it('the PATH walk skips relative entries and the repository folder, and takes the next copy', () => {
    const repo = fresh('d21-repo'); const real = fresh('d21-real')
    writeFileSync(join(repo, exe), 'x'); writeFileSync(join(real, exe), 'x')
    const files = toolFiles('hwtool', ['.', repo, real].join(delimiter))
    expect(files).toEqual([join(repo, exe), join(real, exe)]) // the relative entry is not a candidate
    expect(pickTool(files, repo)).toBe(join(real, exe))
    expect(pickTool(files, real)).toBe(join(repo, exe)) // a folder that is not the child's own is a PATH entry like any other
    expect(pickTool([join(repo, exe)], repo)).toBeNull() // nothing else: the caller keeps its "not found" text
  })
  it.skipIf(!haveGit || process.platform !== 'win32')('a git.exe planted in the repository is not run (Windows searches the child\'s folder first)', async () => {
    const repo = fresh('d21-planted')
    execFileSync('git', ['init', '-q'], { cwd: repo })
    writeFileSync(join(repo, 'git.exe'), 'not a program')
    const out = await readChanges(repo, 'uncommitted', null)
    expect(out).toMatchObject({ repo: true })
  })
})

describe('audit 48, lane D2: D20 a repository that holds Hermes\'s folder is not staged, committed or pushed from here', () => {
  const before = process.env.HERMES_HOME
  afterEach(() => { if (before === undefined) delete process.env.HERMES_HOME; else process.env.HERMES_HOME = before })
  it.skipIf(!haveGit)('stage (all and one path), unstage, commit, push and the commit message are refused, and it shows as locked', async () => {
    const repo = fresh('d20-repo')
    const g = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
    g('init', '-q')
    mkdirSync(join(repo, 'AppData', 'hermes'), { recursive: true })
    writeFileSync(join(repo, 'AppData', 'hermes', '.env'), 'KEY=secret\n'); writeFileSync(join(repo, 'note.txt'), 'n')
    process.env.HERMES_HOME = join(repo, 'AppData', 'hermes')
    expect(await readChanges(repo, 'uncommitted', null)).toMatchObject({ repo: true, locked: true })
    const gw = { request: vi.fn(async () => ({ text: 'x' })) }
    await expect(stage(repo, null)).rejects.toThrow(/Hermes's own folder is inside this repository/)
    await expect(stage(repo, 'AppData/')).rejects.toThrow(/Hermes/)
    await expect(stage(repo, 'note.txt')).rejects.toThrow(/Hermes/)
    await expect(unstage(repo, null)).rejects.toThrow(/Hermes/)
    await expect(commit(repo, 'm')).rejects.toThrow(/Hermes/)
    await expect(push(repo)).rejects.toThrow(/Hermes/)
    await expect(commitMessage(repo, '', null, gw)).rejects.toThrow(/Hermes/)
    expect(gw.request).not.toHaveBeenCalled()
    expect(g('status', '--porcelain')).not.toMatch(/^A /m) // nothing was staged
    // Positive control: with Hermes's folder elsewhere the same repository stages.
    process.env.HERMES_HOME = join(dir, 'elsewhere')
    expect(await readChanges(repo, 'uncommitted', null)).toMatchObject({ locked: false })
    await stage(repo, 'note.txt')
    expect(g('status', '--porcelain')).toMatch(/^A {2}note\.txt/m)
  })
})

describe('audit 48, lane D2: D1 and H26 secret fields in page scripts', () => {
  const run = (script: string) => (0, eval)(script)
  const secrets = { pw: 'hunter2-PW', card: '4111111111111111', toggled: 'saved-login-PW', masked: 'masked-VALUE' }
  const textOf = (r: unknown) => JSON.stringify(r)
  beforeEach(() => {
    document.body.innerHTML = `
      <input id="a" type="password" name="p1" value="${secrets.pw}">
      <input id="b" type="text" autocomplete="cc-number" name="n1" value="${secrets.card}">
      <input id="c" type="text" name="loginfield" data-hw-secret="1" value="${secrets.toggled}">
      <input id="d" type="text" name="user_pwd" value="${secrets.pw}-2">
      <input id="masked" type="text" name="m" value="${secrets.masked}">
      <input id="e" type="text" name="email" placeholder="Email" value="alice@example.com">`
    // jsdom has no layout: every element gets a box so `visible` lets it through; one field is masked by CSS.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width: 10, height: 10, top: 0, bottom: 10, left: 0, right: 10, x: 0, y: 0, toJSON: () => ({}) } as DOMRect)
    const real = window.getComputedStyle.bind(window)
    globalThis.getComputedStyle = ((el: Element) => { const own = real(el); return { visibility: own.visibility, display: own.display, webkitTextSecurity: el.id === 'masked' ? 'disc' : 'none' } }) as unknown as typeof getComputedStyle
  })
  afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = '' })

  it('look never returns a secret value (password, card, the filled field after a show-password toggle, a name that says pwd, CSS-masked text) and returns an ordinary one', () => {
    const out = textOf(run(lookScript()))
    for (const secret of [secrets.pw, secrets.card, secrets.toggled, `${secrets.pw}-2`, secrets.masked]) expect(out).not.toContain(secret)
    expect(out).toContain('alice@example.com') // positive control
    expect(out).toContain('[redacted]')
  })
  it('the name of a field is never its value, even for the field that names itself by its value', () => {
    document.body.innerHTML = `<input type="text" data-hw-secret="1" value="${secrets.toggled}"><input type="button" value="Go">`
    const out = textOf(run(lookScript()))
    expect(out).not.toContain(secrets.toggled)
    expect(out).toContain('"Go"') // a button's value is still its name
    expect(textOf(run(clickScript({ text: secrets.toggled })))).toContain('nothing on the page matches')
  })
  it('js is refused whenever a secret field holds a value, and still runs on pages with empty secret fields', async () => {
    const blocked = await run(evalScript('JSON.stringify([...document.querySelectorAll("input")].map(i => i.value))'))
    expect(blocked).toMatchObject({ done: false })
    expect(blocked.why).toMatch(/refused/i)
    // Clearing all secret fields allows js to run normally and return non-secret inputs.
    for (const id of ['a', 'b', 'c', 'd', 'masked']) (document.getElementById(id) as HTMLInputElement).value = ''
    const seen = await run(evalScript('JSON.stringify([...document.querySelectorAll("input")].map(i => i.value))'))
    expect(JSON.parse(seen.value)).toEqual(['', '', '', '', '', 'alice@example.com'])
    const failed = await run(evalScript('throw new Error("boom")'))
    expect(failed).toMatchObject({ done: false })
  })
})

describe('audit 48, lane D2: D4 insert and annotate are refused on a page that took a saved login', () => {
  it('names the action, only after a fill; a scripted page still takes insert and annotate', () => {
    for (const action of ['js', 'insert', 'annotate']) expect(scriptRefusal(action, { filled: true })).toMatch(new RegExp(`${action} is refused here until the page navigates`))
    for (const action of ['look', 'click', 'fill', 'insert', 'annotate']) expect(scriptRefusal(action, { scripted: true })).toBeNull()
    expect(scriptRefusal('click', { filled: true })).toBeNull()
    expect(scriptRefusal('loginFill', { scripted: true })).toMatch(/reload the page first/)
  })
})

describe('audit 48, lane D2: D3 the bridge cap on tabs, and A16 credentials files', () => {
  it('40 tabs in all, 8 for a session behind the window; below the caps nothing is refused', () => {
    const open = { session: null, foreground: true }; const behind = { session: 's-1', foreground: false }
    expect(openRefusal(39, 0, open)).toBeNull()
    expect(openRefusal(40, 0, open)).toMatch(/close one first/)
    expect(openRefusal(20, 7, behind)).toBeNull()
    expect(openRefusal(20, 8, behind)).toMatch(/close one first/)
    expect(openRefusal(20, 8, open)).toBeNull() // the open conversation is not held to the per-session cap
  })
  it('the credential file names', () => {
    for (const name of ['.env', '.env.local', 'auth.json', 'server.pem', 'id.KEY', 'credentials', 'credentials.json']) expect(CREDENTIAL_FILE.test(name), name).toBe(true)
    for (const name of ['config.yaml', 'env.txt', 'keys.md', 'monkey.txt', 'notes.json']) expect(CREDENTIAL_FILE.test(name), name).toBe(false)
  })
  it('the host\'s open() and read() go through them (the host cannot be loaded without the whole window)', () => {
    const host = readFileSync(join(__dirname, '..', 'src/renderer/viewport/bridgeHost.ts'), 'utf8')
    expect(host).toMatch(/const tooMany = openRefusal\(before, [^\n]*\)\r?\n\s*if \(tooMany\) throw new Error\(tooMany\)\r?\n\s*let id: string/)
    expect(host).toMatch(/CREDENTIAL_FILE\.test\(tab\.path[^\n]*dirty\[tab\.id\]/)
    expect(host).toMatch(/if \(inside\) throw new Error\('this file holds credentials/)
  })
})

describe('audit 48, lane D2: D6 the canvas command sends its token only to the bridge', () => {
  const roaming = mkdtempSync(join(tmpdir(), 'hw-audit48d2-canvas-'))
  afterAll(() => rmSync(roaming, { recursive: true, force: true }))
  const seen: Array<{ port: string; auth?: string }> = []
  const servers: Array<ReturnType<typeof createServer>> = []
  const listen = async (answer: (auth: string | undefined) => [number, unknown]) => {
    const server = createServer((req, res) => {
      const [status, body] = answer(req.headers.authorization)
      seen.push({ port: String(server.address() && (server.address() as { port: number }).port), auth: req.headers.authorization })
      res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body))
    })
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    servers.push(server)
    return (server.address() as { port: number }).port
  }
  afterAll(() => { for (const s of servers) s.close() })
  const put = (name: string, port: number, token: string, extra: Record<string, unknown>) => {
    mkdirSync(join(roaming, name), { recursive: true })
    writeFileSync(join(roaming, name, 'tabs-bridge.json'), JSON.stringify({ url: `http://127.0.0.1:${port}`, token, started: '2026-11-29T10:00:00Z', ...extra }))
  }
  const canvas = (profile: string) => new Promise<{ code: number; out: string }>(done => {
    execFile(process.execPath, ['cli/canvas.mjs', 'tabs'], { env: { ...process.env, APPDATA: roaming, HERMES_WORKSTATION_DATA_DIR: '', CANVAS_PROFILE: profile, HERMES_SESSION_ID: '' } }, (error, stdout) => done({ code: error ? (error as { code?: number }).code ?? 1 : 0, out: stdout }))
  })
  const bridge = (auth?: string): [number, unknown] => auth === 'Bearer good-token' ? [200, { ok: true, result: { protocol: 2, tabs: [{ line: 'LIVE-TAB' }], foreground: true } }] : [401, { ok: false, error: 'unauthorized' }]

  it('a dead pid is passed over without a request, and a stranger that is not the bridge never sees the token', async () => {
    const stranger = await listen(() => [200, { hello: 'not the bridge' }])
    const deadPid = execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }) // exited: its pid is dead
    put('hermes-workstation-os-dev', stranger, 'good-token', { pid: process.pid })
    expect((await canvas('dev')).code).toBe(3)
    expect(seen.filter(s => s.auth)).toEqual([]) // asked without the token, and refused it
    const live = await listen(bridge)
    put('hermes-workstation-os-dev', live, 'good-token', { pid: Number(deadPid) })
    seen.length = 0
    expect((await canvas('dev')).code).toBe(3)
    expect(seen).toEqual([]) // a dead pid: not one request, token or not
    put('hermes-workstation-os-dev', live, 'good-token', { pid: process.pid })
    expect((await canvas('dev')).out).toMatch(/LIVE-TAB/) // positive control
  }, 30_000)
})
