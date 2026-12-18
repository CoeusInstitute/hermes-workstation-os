import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isRunnable } from '../src/shared/canvasFiles'
import { MAIN_METHODS, USED_METHODS } from '../src/shared/used-contract'
import { mcpAddBody, safePluginSuffix } from '../src/main/hermesApi'
import { safeApiPath } from '../src/main/hermesHttp'
import { isInsideHermesHome } from '../src/main/files'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')
const note = (id: string) => `/notes/${encodeURIComponent(id)}?vault=v`

describe('audit 33 lane A: main process and shared guards', () => {
  it('A1: an Obsidian note id with a backslash or a percent opens, traversal does not', () => {
    for (const id of ['a\\b.md', '100% done.md']) {
      expect(safePluginSuffix(note(id), 'obsidian-memory')).toBe(note(id))
      expect(safeApiPath(`/api/plugins/obsidian-memory${note(id)}`)).toContain('/notes/')
    }
    for (const id of ['..\\..\\x', 'a/../b']) {
      expect(() => safePluginSuffix(note(id), 'obsidian-memory')).toThrow(/traversal/)
      expect(() => safeApiPath(`/api/plugins/obsidian-memory${note(id)}`)).toThrow(/traversal/)
    }
    expect(() => safePluginSuffix('/notes/a\\b', 'obsidian-memory')).toThrow(/traversal/) // a raw backslash stays refused
    expect(() => safePluginSuffix('/subjects/a%5Cb', 'memory-wiki')).toThrow(/traversal/) // only the note route is loosened
    expect(() => safeApiPath('/api/skills/a%5Cb')).toThrow(/traversal/)
    expect(() => safeApiPath('/api/env/reveal')).toThrow(/disallowed/)
  })

  it('E10/A4: mcp-add and auto-update forward only their own fields, and removed MCP catalog install is absent', () => {
    expect(mcpAddBody({ name: 'n', url: 'u', auth: 'none', bearer_token: 't', env: { A: '1' }, profile: 'p', args: ['x'] })).toEqual({ name: 'n', url: 'u', auth: 'none', bearer_token: 't', args: ['x'] })
    expect(mcpAddBody({ name: 'n', command: 'c', args: ['x', 1] })).toEqual({ name: 'n', command: 'c' })
    const api = read('src/main/hermesApi.ts')
    expect(api).not.toMatch(/cap:mcp-catalog-install/)
    expect(api).toMatch(/body: \{ enabled: \(\(body \?\? \{\}\) as \{ enabled\?: unknown \}\)\.enabled === true \}/)
  })

  it('D3/C2/A18: oauth cancel path, artifacts listing, dead plugins:text', () => {
    const api = read('src/main/hermesApi.ts')
    expect(api).toMatch(/oauth\/sessions\/\$\{safeSegment\(sessionId\)\}`, \{ method: 'DELETE', timeoutMs: 15_000 \}\)\n/)
    expect(api).toMatch(/offset=0&order=recent&min_messages=1/)
    expect(api).not.toMatch(/plugins:text|isAbsolute/)
    expect(read('src/preload/index.ts')).not.toMatch(/plugins:text/)
    expect(read('src/main/index.ts')).not.toMatch(/isAbsolute/)
  })

  it('E18/A17: catalog art follows no redirect, is capped in size, and is cached a day', () => {
    const idx = read('src/main/index.ts')
    // Electron's net.fetch answers an empty `res.url`, so a check of the final address refused every picture: no redirect is followed instead.
    expect(idx).toMatch(/redirect: 'error'/)
    expect(idx).not.toMatch(/catalogImageUrl\(res\.url\)/)
    expect(idx).toMatch(/MAX_ART = 4 \* 1024 \* 1024/)
    expect(idx).toMatch(/'cache-control': 'max-age=86400'/)
  })

  it('A3/A9: a ticket write cannot throw uncaught, and a refused connection restarts the service once', () => {
    const http = read('src/main/hermesHttp.ts')
    expect(http).toMatch(/child\.stdin\?\.on\('error'/)
    expect(http).toMatch(/!stdin\?\.writable/)
    expect(http).toMatch(/clearTimeout\(timer\)/)
    // Past the ticket only a read or a refused connection is retried (and never a timeout): a change that may have reached Hermes is never sent twice.
    expect(http).toMatch(/attempt === 0 && !timedOut && \(!sent \|\| refused \|\| method === 'GET'\)/)
  })

  it('A5: terminals end with the page, and a replaced shell stays silent', () => {
    const term = read('src/main/terminal.ts')
    expect(term).toMatch(/export const killAllTerminals/)
    expect(term).toMatch(/if \(live\.get\(id\) === pty\) send\('term:data'/)
    expect(read('src/main/index.ts')).toMatch(/did-start-navigation[\s\S]{0,180}killAllTerminals\(\)/)
  })

  it('A7: a junction into the Hermes home still counts as inside it', () => {
    const base = mkdtempSync(join(tmpdir(), 'hw-a7-'))
    const home = join(base, 'home')
    const link = join(base, 'link')
    mkdirSync(home)
    writeFileSync(join(home, 'config.yaml'), 'x')
    symlinkSync(home, link, 'junction')
    const before = process.env.HERMES_HOME
    process.env.HERMES_HOME = home
    try {
      expect(isInsideHermesHome(join(link, 'config.yaml'))).toBe(true)
      expect(isInsideHermesHome(join(base, 'other.txt'))).toBe(false)
    } finally {
      if (before === undefined) delete process.env.HERMES_HOME
      else process.env.HERMES_HOME = before
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('A14/C17/A10/A11: drop guard, sender checks, one updater, held toasts', () => {
    const idx = read('src/main/index.ts')
    expect(idx).toMatch(/try \{ safe = assertSafeLocalPath\(path\) \} catch \{ continue \}/)
    // Since revision 51 the inspector answers any app window (the Workstation or a browser window of its own), and only for a page of the window that asked.
    expect(idx).toMatch(/'webview:devtools', \(event, id: unknown\) => \{\n  fromAppWindow\(event\)\n  const contents = guestPage\(id, event\.sender\)/)
    expect(idx).toMatch(/'clipboard:write', async \(event, text: unknown\) => \{ fromAppWindow\(event\)/) // an app window (revision 51), never a guest page
    expect(idx).toMatch(/toasts\.add\(toast\)/)
    const ops = read('src/main/ops.ts')
    expect(ops).toMatch(/if \(updating\) throw/)
  })

  it('A13: runtime.describe is a main-only method', () => {
    expect(MAIN_METHODS).toContain('runtime.describe')
    expect(USED_METHODS).not.toContain('runtime.describe' as never)
    expect(USED_METHODS).not.toContain('session.info' as never)
  })

  it('C7/A8: launcher types are never opened externally', () => {
    for (const name of ['a.pif', 'a.scf', 'a.inf', 'a.application', 'a.appref-ms', 'a.rdp', 'a.jnlp', 'a.xll', 'a.ws', 'a.wsc', 'a.sct', 'a.msp', 'a.mst', 'a.gadget', 'a.psm1', 'a.ps1xml', 'a.psc1', 'a.xlam', 'a.ppam', 'a.sldm', 'a.ppsm', 'a.accde', 'a.mde', 'a.diagcab', 'a.theme', 'a.library-ms', 'a.search-ms', 'a.settingcontent-ms', 'a.iqy', 'a.slk', 'a.appx']) {
      expect(isRunnable(`C:\\x\\${name}`), name).toBe(true)
    }
    expect(isRunnable('C:\\x\\notes-v2.md')).toBe(false)
  })
})

describe('A12: openrouter remembers a failure for 60 s', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('calls the network once while offline', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('offline'))
    vi.stubGlobal('fetch', fetchMock)
    const { modelCatalog } = await import('../src/main/openrouter')
    const first = await modelCatalog()
    const second = await modelCatalog()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(first.error).toBe('offline')
    expect(second.error).toBe('offline')
  })
})
