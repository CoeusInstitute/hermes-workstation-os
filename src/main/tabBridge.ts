import { app, BrowserWindow, ipcMain, session as electronSession } from 'electron'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { BROWSER_PARTITIONS, profileOfPartition } from '../shared/browserProfiles'
import { readBookmarksFile } from './bookmarksImport'
import { whileDriving } from './picker'

/**
 * A small local control channel for the window's tabs, for Hermes itself.
 *
 * The renderer owns the tabs and the pages; this server only carries commands to it, so the agent drives exactly what the
 * window shows. It listens on 127.0.0.1 with a random port and a bearer token written to a file in the app's profile folder;
 * nothing is exposed to the network, and no file path or page text is logged here.
 *
 * Actions: state, open, close, activate, read, act, sites, logins, loginFill, bookmarks. Hermes uses them through the `canvas` command
 * (see the `workstation-canvas` skill). A caller names its Hermes session in the `X-Hermes-Session` header; the window
 * decides from it whether the call comes from the conversation the user has open (see `src/shared/canvasPilot.ts`).
 * A terminal tab is one of the tabs: `act` types into the PowerShell on screen, so this token can run commands as the user.
 * That is the reach Hermes's own terminal tool already has; it is also why the token file is private and the server
 * answers on loopback only.
 */

interface Envelope { id: string; action: string; args?: Record<string, unknown> }
type Result = { ok: true; result: unknown } | { ok: false; error: string }

let server: Server | null = null
let token = ''
let bridgeFile = ''
const pending = new Map<string, { resolve(value: Result): void; timer: ReturnType<typeof setTimeout> }>()

export function tabBridgeTarget(): { url: string; token: string; file: string } | null {
  if (!server) return null
  const address = server.address()
  if (!address || typeof address === 'string') return null
  return { url: `http://127.0.0.1:${address.port}`, token, file: bridgeFile }
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(text) })
  res.end(text)
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > 64 * 1024) { reject(new Error('request body too large')); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (!raw) return resolve({})
      try { resolve(JSON.parse(raw)) } catch { reject(new Error('body is not JSON')) }
    })
    req.on('error', reject)
  })
}

function run(getWindow: () => BrowserWindow | null, action: string, args: Record<string, unknown>): Promise<Result> {
  const win = getWindow()
  if (!win || win.isDestroyed()) return Promise.resolve({ ok: false, error: 'the workstation window is not open' })
  const id = randomBytes(8).toString('hex')
  return new Promise(resolve => {
    const timer = setTimeout(() => { pending.delete(id); resolve({ ok: false, error: `the window did not answer ${action} in 20 s` }) }, 20_000)
    pending.set(id, { resolve, timer })
    win.webContents.send('bridge:request', { id, action, args } satisfies Envelope)
  })
}

/** What a caller sent, as the window gets it. Bookmarks come from a file main reads itself: a caller names the file and
 *  never hands over entries of its own, so only http and https links read by the one parser reach the window. */
export function bridgeArgs(action: string, sent: Record<string, unknown>): Record<string, unknown> {
  if (action !== 'bookmarks') return sent
  const { items: _items, path, ...rest } = sent
  if (path === undefined) return rest
  if (typeof path !== 'string' || !/^[A-Za-z]:[\\/]/.test(path)) throw new Error('bookmarks import needs the full path of the HTML file a browser exported')
  return { ...rest, items: readBookmarksFile(path).items }
}

const shotsDir = () => join(app.getPath('temp'), app.isPackaged ? 'hermes-workstation-os-shots' : 'hermes-workstation-os-dev-shots')

/** What only main can add to an answer: a picture is written to a file (Hermes gets a path, never megabytes of text), and
 *  each site is marked with whether the canvas's browser holds cookies for it, the nearest thing to "signed in" that can
 *  be known without reading a page. */
async function finish(action: string, reply: Result): Promise<Result> {
  if (!reply.ok || !reply.result || typeof reply.result !== 'object') return reply
  const result = reply.result as Record<string, unknown>
  const writeShotPng = (png: string): string => {
    const dir = shotsDir()
    mkdirSync(dir, { recursive: true })
    for (const old of readdirSync(dir).filter(name => name.endsWith('.png')).sort().slice(0, -19)) { try { unlinkSync(join(dir, old)) } catch { /* in use: left for next time */ } }
    const file = join(dir, `canvas-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(2).toString('hex')}.png`)
    writeFileSync(file, Buffer.from(png.replace(/^data:image\/png;base64,/, ''), 'base64'))
    return file
  }
  if (action === 'act' && typeof result.png === 'string') {
    const { png, ...rest } = result
    return { ok: true, result: { ...rest, shot: writeShotPng(png) } }
  }
  if (action === 'batch' && Array.isArray(result.results)) {
    const mapped = result.results.map(item => {
      if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).png === 'string') {
        const { png, ...rest } = item as Record<string, unknown>
        return { ...rest, shot: writeShotPng(String(png)) }
      }
      return item
    })
    return { ok: true, result: { ...result, results: mapped } }
  }
  if (action === 'sites' && Array.isArray(result.sites)) {
    const hostsByProfile = new Map<'work' | 'personal', Set<string>>()
    for (const partition of BROWSER_PARTITIONS) {
      const prof = profileOfPartition(partition)
      if (!prof) continue
      const cookies = await electronSession.fromPartition(partition).cookies.get({}).catch(() => [])
      hostsByProfile.set(prof, new Set(cookies.map(cookie => String(cookie.domain ?? '').replace(/^\./, '').replace(/^www\./, ''))))
    }
    const heldIn = (host: string) => (['work', 'personal'] as const).filter(prof =>
      [...(hostsByProfile.get(prof) ?? [])].some(domain => domain && (host === domain || host.endsWith(`.${domain}`)))
    )
    return {
      ok: true,
      result: {
        ...result,
        sites: (result.sites as Array<{ host: string }>).map(site => {
          const profiles = heldIn(site.host)
          return { ...site, cookies: profiles.length > 0, ...(profiles.length > 0 ? { profiles } : {}) }
        })
      }
    }
  }
  return reply
}

export function startTabBridge(getWindow: () => BrowserWindow | null): void {
  if (server) return
  token = randomBytes(24).toString('hex')
  ipcMain.on('bridge:reply', (event, id: string, result: Result) => {
    if (event.sender !== getWindow()?.webContents) return // only the app window answers a bridge request
    const slot = pending.get(String(id))
    if (!slot) return
    clearTimeout(slot.timer)
    pending.delete(String(id))
    slot.resolve(result)
  })

  server = createServer(async (req, res) => {
    const given = Buffer.from(String(req.headers.authorization ?? ''))
    const wanted = Buffer.from(`Bearer ${token}`)
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return json(res, 401, { ok: false, error: 'unauthorized' })
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    // Who is asking. Only the shape of an id is accepted; the window compares it with the conversation that is open.
    // A header that is there but malformed is refused: left out, it would count as the open conversation's own call.
    const named = req.headers['x-hermes-session']
    if (named !== undefined && !/^[A-Za-z0-9._:-]{1,200}$/.test(String(named))) return json(res, 400, { ok: false, error: 'X-Hermes-Session is not a session id' })
    const session = named === undefined ? {} : { session: String(named) }
    if (req.method === 'GET' && url.pathname === '/state') return json(res, 200, await run(getWindow, 'state', session))
    const action = url.pathname.replace(/^\/+/, '')
    if (req.method !== 'POST' || !['state', 'open', 'close', 'activate', 'read', 'act', 'batch', 'sites', 'logins', 'loginFill', 'bookmarks', 'files', 'kanban', 'explorer'].includes(action)) {
      return json(res, 404, { ok: false, error: 'unknown endpoint; use GET /state or POST /open, /close, /activate, /read, /act, /batch, /sites, /bookmarks, /files, /kanban, /explorer' })
    }
    try {
      const reply = run(getWindow, action, { ...bridgeArgs(action, await body(req)), ...session })
      json(res, 200, await finish(action, await (action === 'act' || action === 'batch' ? whileDriving(reply) : reply)))
    } catch (error) {
      json(res, 400, { ok: false, error: String((error as Error).message ?? error) })
    }
  })
  server.listen(0, '127.0.0.1', () => {
    // The file path is decided before reading the address back: a target read this early carries an empty path.
    bridgeFile = join(app.getPath('userData'), 'tabs-bridge.json')
    const target = tabBridgeTarget()
    if (!target) return
    try {
      mkdirSync(app.getPath('userData'), { recursive: true })
      // 0o600: the token is a capability, not a preference.
      writeFileSync(target.file, JSON.stringify({ url: target.url, token: target.token, pid: process.pid, started: new Date().toISOString() }), { mode: 0o600 })
    } catch { /* without the file the agent cannot find the port; the app still works */ }
  })
  // A closed app must not leave a dead port and token behind for the agent to try. Only this process's own file is removed.
  // Pictures of signed-in pages are not kept after the app closes either.
  app.on('will-quit', () => {
    for (const [id, slot] of pending) {
      clearTimeout(slot.timer)
      pending.delete(id)
      slot.resolve({ ok: false, error: 'the workstation window closed' })
    }
    try { server?.close() } catch { /* already closed */ }
    server = null
    try { rmSync(shotsDir(), { recursive: true, force: true }) } catch { /* in use: left to the system's temp cleanup */ }
    try { if (bridgeFile && JSON.parse(readFileSync(bridgeFile, 'utf8')).pid === process.pid) unlinkSync(bridgeFile) } catch { /* nothing to remove */ }
  })
}
