#!/usr/bin/env node
/**
 * Hermes Workstation OS Doctor — read-only diagnostic script.
 * Checks git hygiene, upstream Hermes sync/contract parity, loopback /api/* route coverage,
 * Electron/native dependencies, live dev ports, main.log health, packaged release freshness,
 * canvas CLI availability, and installed Workstation skills.
 *
 * Usage:
 *   node scripts/doctor.mjs [--repo <path>] [--json] [--verify]
 */
import { execFileSync, execSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import net from 'node:net'

const args = process.argv.slice(2)
const JSON_MODE = args.includes('--json')
const RUN_VERIFY = args.includes('--verify')
const repoFlagIdx = args.indexOf('--repo')
const REPO_ARG = repoFlagIdx >= 0 ? args[repoFlagIdx + 1] : null

function findRepoRoot() {
  const candidates = [
    REPO_ARG,
    process.env.HERMES_WORKSTATION_REPO,
    resolve(import.meta.dirname, '..'),
    process.cwd()
  ].filter(Boolean)
  for (const start of candidates) {
    let dir = resolve(start)
    for (let depth = 0; depth < 6; depth += 1) {
      const pkg = join(dir, 'package.json')
      if (existsSync(pkg) && JSON.parse(readFileSync(pkg, 'utf8')).name === 'hermes-workstation-os' && existsSync(join(dir, 'src', 'shared', 'used-contract.ts'))) {
        return dir
      }
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }
  throw new Error('Workstation OS repo not found. Pass --repo with the OS checkout path.')
}

const REPO = findRepoRoot()
const selectedConfig = (() => {
  try { return execSync('hermes config path', { encoding: 'utf8', stdio: ['ignore','pipe','pipe'], timeout: 20000 }).trim() } catch { return '' }
})()
const HERMES_HOME = selectedConfig ? dirname(selectedConfig) : (process.env.HERMES_HOME?.trim() ||
  join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'hermes'))
const installRoot = /[\\/]profiles[\\/][^\\/]+[\\/]?$/i.test(HERMES_HOME) ? resolve(HERMES_HOME, '../..') : HERMES_HOME
const HERMES_REPO = process.env.HERMES_WORKSTATION_CHECKOUT?.trim() || join(installRoot, 'hermes-agent')
const APPDATA = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')

const USER_DATA = process.env.HERMES_WORKSTATION_DATA_DIR?.trim() || join(APPDATA, 'hermes-workstation-os')
const DEV_DATA = join(APPDATA, 'hermes-workstation-os-dev')

const run = (cmd, cwd = REPO, timeout = 15000) => {
  try {
    return { ok: true, out: execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout }).trim() }
  } catch (e) {
    return { ok: false, out: (e.stdout || '').toString().trim(), err: (e.stderr || e.message || '').toString().trim() }
  }
}

const checkPort = port => new Promise(resolvePort => {
  const s = net.createConnection({ host: '127.0.0.1', port, timeout: 400 })
  s.once('connect', () => { s.destroy(); resolvePort(true) })
  s.once('error', () => { s.destroy(); resolvePort(false) })
  s.once('timeout', () => { s.destroy(); resolvePort(false) })
})

const walk = (dir, exts, out = []) => {
  if (!existsSync(dir)) return out
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name)
    if (ent.isDirectory()) {
      if (['node_modules', 'out', 'release', 'release-next', '.git', 'vendor'].includes(ent.name)) continue
      walk(p, exts, out)
    } else if (exts.some(e => ent.name.endsWith(e))) {
      out.push(p)
    }
  }
  return out
}

const readJson = p => {
  try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return null }
}

const stripComments = text => text
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')

const report = {
  timestamp: new Date().toISOString(),
  repoRoot: REPO,
  hermesHome: HERMES_HOME,
  userDataDir: USER_DATA,
  git: {},
  dependencies: {},
  upstream: {},
  contract: {},
  httpRoutes: {},
  desktopParity: {},
  runtime: {},
  skills: {},
  plugins: {},
  logs: {},
  verify: null,
  findings: []
}

const addFinding = (sev, area, message, detail = null) => {
  report.findings.push({ sev, area, message, ...(detail ? { detail } : {}) })
}

const requestedHome = process.env.HERMES_HOME?.trim()
if (requestedHome && selectedConfig && resolve(requestedHome).toLowerCase() !== resolve(HERMES_HOME).toLowerCase()) {
  addFinding('P0', 'profile', 'HERMES_HOME differs from the CLI profile. Stop and select the correct profile.')
}
if (!/^[a-z]:[\\/]/i.test(USER_DATA)) throw new Error('Expected an absolute local OS data directory')

// 1. Git & packaged release freshness
const wsBranch = run('git rev-parse --abbrev-ref HEAD')
const wsHead = run('git rev-parse --short=10 HEAD')
const wsStatus = run('git status --short')
const wsLastSrcCommit = run('git log -1 --format=%ct -- src cli package.json vendor')
const asarPath = join(REPO, 'release', 'win-unpacked', 'resources', 'app.asar')
const asarMtime = existsSync(asarPath) ? Math.floor(statSync(asarPath).mtimeMs / 1000) : null
const lastSrcTs = wsLastSrcCommit.ok && wsLastSrcCommit.out ? Number(wsLastSrcCommit.out) : null
const releaseStale = Boolean(asarMtime && lastSrcTs && asarMtime < lastSrcTs)

report.git = {
  branch: wsBranch.out || 'unknown',
  head: wsHead.out || 'unknown',
  dirtyFiles: wsStatus.out ? wsStatus.out.split(/\r?\n/).filter(Boolean) : [],
  packagedExists: existsSync(asarPath),
  packagedAt: asarMtime ? new Date(asarMtime * 1000).toISOString() : null,
  lastSrcCommitAt: lastSrcTs ? new Date(lastSrcTs * 1000).toISOString() : null,
  releaseStale
}

if (report.git.branch !== 'main' && report.git.branch !== 'unknown') {
  addFinding('P3', 'git', `Repo is on branch "${report.git.branch}", not "main". Fine for a contribution; an install should follow "main".`)
}
if (!report.git.packagedExists) {
  addFinding('P1', 'release', 'Packaged app (release/win-unpacked/resources/app.asar) is not built yet — run npm run release')
} else if (releaseStale) {
  addFinding('P0', 'release', 'Packaged app.asar is older than the latest src/cli/vendor commit (unreleased changes)')
}

// 2. Dependencies (Electron binary + node-pty native prebuild)
const electronExe = join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe')
const ptyNode = join(REPO, 'node_modules', 'node-pty', 'prebuilds', 'win32-x64', 'pty.node')
report.dependencies = {
  nodeVersion: process.version,
  electronBinaryReady: existsSync(electronExe),
  nodePtyReady: existsSync(ptyNode)
}
if (!report.dependencies.electronBinaryReady) {
  addFinding('P0', 'dependencies', 'Electron binary missing at node_modules/electron/dist/electron.exe (run: node node_modules/electron/install.js)')
}
if (!report.dependencies.nodePtyReady) {
  addFinding('P0', 'dependencies', 'node-pty win32-x64 prebuild missing (run scripts/setup.ps1 -InstallDeps)')
}

// 3. Upstream Hermes sync status
const syncMetaPath = join(REPO, 'vendor', 'hermes-shared', 'UPSTREAM.json')
const syncMeta = readJson(syncMetaPath)
const liveHead = existsSync(HERMES_REPO) ? run('git rev-parse HEAD', HERMES_REPO) : { ok: false, out: '' }
const vendoredFull = syncMeta?.sha || null
const liveFull = liveHead.out || null
const vendoredSha = vendoredFull ? vendoredFull.slice(0, 10) : null
const liveSha = liveFull ? liveFull.slice(0, 10) : null
const shaMatch = Boolean(vendoredFull && liveFull && (vendoredFull.startsWith(liveFull) || liveFull.startsWith(vendoredFull)))

let commitsBehind = 0
let relevantCommits = []
// An official release is often older than the client shipped here. The app falls back where it has to, and syncing would take the client back.
const liveTime = liveFull ? Number(run('git log -1 --format=%ct HEAD', HERMES_REPO).out) * 1000 : 0
const liveOlder = Boolean(vendoredFull && liveFull && !shaMatch && liveTime && liveTime < Date.parse(syncMeta?.syncedAt ?? '') &&
  !run(`git merge-base --is-ancestor ${vendoredFull} HEAD`, HERMES_REPO).ok)
if (liveOlder) {
  addFinding('P3', 'upstream', `This Hermes (${liveSha}) is older than the shipped client (${vendoredSha}). Keep the client as it is and do not run sync.`)
} else if (vendoredFull && liveFull && !shaMatch) {
  const count = run(`git rev-list --count ${vendoredFull}..HEAD`, HERMES_REPO)
  commitsBehind = count.ok ? Number(count.out) || 0 : -1
  const logRes = run(
    `git log --oneline -n 30 ${vendoredFull}..HEAD -- apps/shared apps/desktop gateway tui_gateway hermes_cli/web_routers tools`,
    HERMES_REPO
  )
  relevantCommits = logRes.ok && logRes.out ? logRes.out.split(/\r?\n/).filter(Boolean) : []
  addFinding('P1', 'upstream', `Vendored hermes-shared (${vendoredSha}) is ${commitsBehind} commits behind live Hermes (${liveSha})`, { relevantCommits })
}

report.upstream = {
  hermesRepoExists: existsSync(HERMES_REPO),
  vendoredSha,
  syncedAt: syncMeta?.syncedAt || null,
  liveSha,
  liveOlder,
  commitsBehind,
  relevantCommits
}

// 4. OpenRPC contract audit (used-contract.ts vs vendored & live schema)
const usedPath = join(REPO, 'src', 'shared', 'used-contract.ts')
const usedSrc = existsSync(usedPath) ? readFileSync(usedPath, 'utf8') : ''
const extractSet = name => {
  const m = usedSrc.match(new RegExp(`export const ${name}[^=]*=\\s*\\[([\\s\\S]*?)\\]`))
  if (!m) return []
  return [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1])
}
const usedMethods = [...new Set([...extractSet('USED_METHODS'), ...extractSet('MAIN_METHODS')])]
const usedEvents = extractSet('USED_EVENTS')

const vendoredSchema =
  readJson(join(REPO, 'vendor', 'hermes-shared', 'src', 'gateway-contract.openrpc.json')) ||
  readJson(join(REPO, 'vendor', 'hermes-shared', 'src', 'contract', 'gateway-openrpc.json'))
const liveSchema =
  readJson(join(HERMES_REPO, 'apps', 'shared', 'src', 'gateway-contract.openrpc.json')) ||
  readJson(join(HERMES_REPO, 'apps', 'shared', 'src', 'contract', 'gateway-openrpc.json'))

const extractNames = list => (Array.isArray(list) ? list.map(x => (typeof x === 'string' ? x : x?.name)).filter(Boolean) : [])
const schemaMethods = s => new Set([...extractNames(s?.methods), ...extractNames(s?.['x-canonical-methods'])])
const schemaEvents = s => {
  const names = new Set(extractNames(s?.['x-notifications']))
  const props = s?.components?.schemas?.GatewayEvent?.oneOf || []
  for (const item of props) {
    const t = item?.properties?.type?.const || item?.properties?.type?.enum?.[0]
    if (t) names.add(t)
  }
  const enumList = s?.components?.schemas?.GatewayEventType?.enum || []
  for (const e of enumList) names.add(e)
  return names
}

const vMethods = schemaMethods(vendoredSchema)
const lMethods = schemaMethods(liveSchema)
const vEvents = schemaEvents(vendoredSchema)
const lEvents = schemaEvents(liveSchema)

const missingInVendored = usedMethods.filter(m => !vMethods.has(m))
const withFallback = new Set(extractSet('NEWER_THAN_RELEASE'))
const notYetInLive = liveSchema ? [...withFallback].filter(n => !lMethods.has(n) && !lEvents.has(n)) : []
const missingInLive = liveSchema ? usedMethods.filter(m => !lMethods.has(m) && !withFallback.has(m)) : []
const newLiveMethods = liveSchema && !liveOlder ? [...lMethods].filter(m => !vMethods.has(m)) : []
const missingEventsLive = liveSchema ? usedEvents.filter(e => !lEvents.has(e) && !withFallback.has(e)) : []
const newLiveEvents = liveSchema && lEvents.size && !liveOlder ? [...lEvents].filter(e => !vEvents.has(e)) : []

if (!usedMethods.length || !usedEvents.length) addFinding('P0', 'contract', 'Cannot read method and event lists from used-contract.ts')
const missingEventsVendored = usedEvents.filter(e => !vEvents.has(e))
if (missingEventsVendored.length) addFinding('P0', 'contract', `Missing vendored events: ${missingEventsVendored.join(', ')}`)
if (!liveSchema) addFinding('P1', 'contract', 'No readable local source schema. Live equivalence unverified. Test the running gateway.')
report.contract = {
  liveSchemaAvailable: Boolean(liveSchema), missingEventsVendored,
  usedMethodsCount: usedMethods.length,
  usedEventsCount: usedEvents.length,
  vendoredMethodsCount: vMethods.size,
  liveMethodsCount: lMethods.size,
  missingInVendored,
  missingInLive,
  notYetInLive,
  newLiveMethods,
  missingEventsLive,
  newLiveEvents
}

if (missingInVendored.length) addFinding('P0', 'contract', `Used methods missing from vendored OpenRPC: ${missingInVendored.join(', ')}`)
if (missingInLive.length) addFinding('P0', 'contract', `Used methods REMOVED/RENAMED in live Hermes OpenRPC: ${missingInLive.join(', ')}`)
if (missingEventsLive.length) addFinding('P0', 'contract', `Used events missing in live Hermes OpenRPC: ${missingEventsLive.join(', ')}`)
if (notYetInLive.length) addFinding('P3', 'contract', `Not in this Hermes yet, the app uses its fallback: ${notYetInLive.join(', ')}`)
if (newLiveMethods.length) addFinding('P1', 'contract', `New upstream OpenRPC methods available: ${newLiveMethods.join(', ')}`)
if (newLiveEvents.length) addFinding('P3', 'contract', `New upstream OpenRPC events since the vendored snapshot: ${newLiveEvents.slice(0, 10).join(', ')}`)
// Hermes loads AGENTS.md as a context file and cuts it past this size, so rules at the end would silently vanish.
const agentsChars = existsSync(join(REPO, 'AGENTS.md')) ? readFileSync(join(REPO, 'AGENTS.md'), 'utf8').length : 0
report.agentsMdChars = agentsChars
if (agentsChars >= 20000) addFinding('P2', 'docs', `AGENTS.md is ${agentsChars} characters (keep it under 20,000)`)

// 5. Loopback HTTP /api/* route audit
const mainFiles = walk(join(REPO, 'src', 'main'), ['.ts'])
const calledApi = new Set()
for (const f of mainFiles) {
  const txt = stripComments(readFileSync(f, 'utf8'))
  for (const m of txt.matchAll(/['"`](\/api\/[a-zA-Z0-9_/${}-]+?)['"`]/g)) {
    calledApi.add(m[1].replace(/\$\{[^}]+\}/g, '{param}').split('?')[0])
  }
}

const upstreamApi = new Set()
if (existsSync(HERMES_REPO)) {
  const pyDirs = [join(HERMES_REPO, 'gateway'), join(HERMES_REPO, 'tui_gateway'), join(HERMES_REPO, 'hermes_cli')]
  for (const d of pyDirs) {
    for (const f of walk(d, ['.py'])) {
      const txt = readFileSync(f, 'utf8')
      for (const m of txt.matchAll(/["'](\/api\/[a-zA-Z0-9_/{}:-]+?)["']/g)) {
        upstreamApi.add(m[1].replace(/\{[^}]+\}/g, '{param}'))
      }
    }
  }
}

const unmatchedApi = upstreamApi.size ? [...calledApi].filter(r => {
  // Served by the optional `peerlink-control` plugin, not by Hermes itself.
  if (upstreamApi.has(r) || r.startsWith('/api/peerlink/')) return false
  const prefix = r.split('{param}')[0]
  return ![...upstreamApi].some(u => u.startsWith(prefix) || r.startsWith(u.split('{param}')[0]))
}) : []

if (!upstreamApi.size) addFinding('P1', 'http-routes', 'No source routes available for comparison')
report.httpRoutes = {
  calledCount: calledApi.size,
  upstreamCount: upstreamApi.size,
  unmatchedCalled: unmatchedApi
}
if (unmatchedApi.length) {
  addFinding('P1', 'http-routes', `Workstation calls /api/* routes not matched in Hermes Python backend: ${unmatchedApi.join(', ')}`)
}

// 6. Desktop parity scan (punt strings)
const rendererFiles = walk(join(REPO, 'src', 'renderer'), ['.ts', '.tsx'])
const puntHits = []
for (const f of rendererFiles) {
  const lines = readFileSync(f, 'utf8').split(/\r?\n/)
  lines.forEach((line, idx) => {
    if (/open.*Hermes Desktop|use.*Hermes Desktop|native Desktop.*instead/i.test(line) && !/^\s*(\/\/|\*)/.test(line)) {
      puntHits.push({ file: f.replace(REPO, '').replace(/^[\\/]/, ''), line: idx + 1, text: line.trim().slice(0, 120) })
    }
  })
}
report.desktopParity = { puntStringHits: puntHits }
if (puntHits.length) addFinding('P2', 'parity', `Review ${puntHits.length} Desktop references (includes intentional fallback controls)`, puntHits)

// 7. Runtime & live environment health
const port9333 = await checkPort(9333)
const port9229 = await checkPort(9229)
const pkgBridge = readJson(join(USER_DATA, 'tabs-bridge.json'))
const devBridge = readJson(join(DEV_DATA, 'tabs-bridge.json'))
const canvasCli = run('node cli/canvas.mjs --help')
const canvasGlobal = run('where canvas')
const hermesCli = run('hermes --version')

const bridgePort = Number(/^http:\/\/127\.0\.0\.1:(\d+)\/?$/.exec(pkgBridge?.url ?? '')?.[1])
const bridgeAlive = bridgePort > 0 && bridgePort <= 65535 && await checkPort(bridgePort)
if (!bridgeAlive) addFinding('P2', 'canvas', 'OS packaged bridge not listening. Launch the intended build before live checks.')

report.runtime = {
  hermesCliVersion: hermesCli.ok ? hermesCli.out.split(/\r?\n/)[0] : null,
  devPort9333Open: port9333,
  devPort9229Open: port9229,
  packagedBridgePresent: Boolean(pkgBridge),
  packagedBridgePort: bridgePort || null,
  packagedBridgeAlive: bridgeAlive,
  devBridgePresent: Boolean(devBridge),
  canvasCliOk: canvasCli.ok,
  canvasOnPath: canvasGlobal.ok ? canvasGlobal.out.split(/\r?\n/)[0] : null
}

if (!report.runtime.hermesCliVersion) {
  addFinding('P0', 'runtime', 'hermes CLI is not on PATH — install Hermes Agent and verify `hermes --version`')
}
if (port9333 || port9229) {
  addFinding('P0', 'runtime', `Dev debug port(s) left open (9333=${port9333}, 9229=${port9229}). Run scripts/dev-restart.ps1 -Stop`)
}
if (!canvasCli.ok) addFinding('P0', 'canvas', 'cli/canvas.mjs --help failed', canvasCli.err)
if (!report.runtime.canvasOnPath) {
  addFinding('P2', 'canvas', '`canvas` launcher is not on PATH — run scripts/setup.ps1 -InstallCli')
}

// 8. Check all bundled files, not just a same-named skill or plugin directory.
const expectedSkills = ['workstation-canvas', 'hermes-workstation-doctor', 'hermes-workstation-shell', 'rapid-response', 'kanban']
try {
  const inventory = JSON.parse(execFileSync(process.execPath, [join(REPO, 'scripts', 'integrations.mjs'), HERMES_HOME],
    { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 70000 }))
  report.skillDifferences = inventory.skillFiles
  for (const name of expectedSkills) {
    const diffs = inventory.skillFiles[name]
    report.skills[name] = !diffs.length
    if (diffs.length) addFinding('P2', 'skills', `${name}: ${diffs.length} file(s) missing, different or shadowed. Reconcile without overwriting edits.`, diffs)
  }
  report.pluginStates = inventory.plugins
  report.optional = inventory.optional // harness skills and companion plugin: state only, never a finding
  for (const { name, state, installedAs } of inventory.plugins) {
    report.plugins[name] = state === 'enabled-at-pin'
    if (state === 'disabled-at-pin') addFinding('P3', 'plugins', `${name}: installed at its pin, not enabled. The user enables it when no agent turn is running: hermes plugins enable ${installedAs}`)
    else if (!report.plugins[name]) addFinding('P2', 'plugins', `${name}: ${state}. See AGENT_INSTALL.md.`)
  }
} catch {
  addFinding('P0', 'inventory', 'Cannot verify profile, plugin pack or skill files. Check hermes config path and run scripts/integrations.mjs with the selected home.')
}
const missingFiles = run('git ls-files --deleted')
if (!missingFiles.ok) addFinding('P1', 'inventory', 'Tracked file check unavailable. Compare against a fresh clone.')
else if (missingFiles.out) addFinding('P0', 'inventory', 'Tracked files missing. Review git ls-files --deleted before restoring.', missingFiles.out.split(/\r?\n/))
const cliPath = join(REPO, 'cli', 'canvas.mjs')
const shippedCli = join(REPO, 'release', 'win-unpacked', 'resources', 'cli', 'canvas.mjs')
if (report.git.packagedExists && (!existsSync(shippedCli) || !existsSync(cliPath) || !readFileSync(shippedCli).equals(readFileSync(cliPath)))) {
  addFinding('P0', 'canvas', 'The packaged CLI is missing or differs from source. Rebuild before testing.')
}

// 9. main.log inspection
const mainLogPath = join(USER_DATA, 'main.log')
if (existsSync(mainLogPath)) {
  const lines = readFileSync(mainLogPath, 'utf8').trim().split(/\r?\n/).filter(Boolean)
  const tail = lines.slice(-200)
  const recentErrors = tail.filter(l => /uncaughtException|unhandledRejection|401|ECONNREFUSED|EPERM|render-process-gone|crash|Error:/i.test(l))
  report.logs = { mainLogExists: true, totalLines: lines.length, recentErrorCount: recentErrors.length, recentErrors: [] }
  if (recentErrors.length) addFinding('P2', 'logs', `${recentErrors.length} recent error line(s) in userData/main.log; inspect locally`)
} else {
  report.logs = { mainLogExists: false, totalLines: 0, recentErrorCount: 0, recentErrors: [] }
}

// 10. Optional npm run verify
if (RUN_VERIFY) {
  try {
    const out = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'verify'], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 240000 })
    report.verify = { ok: true, summary: out.trim().split(/\r?\n/).slice(-8).join('\n') }
  } catch (e) {
    report.verify = { ok: false, error: ((e.stdout || '') + '\n' + (e.stderr || e.message || '')).trim().slice(-1500) }
    addFinding('P0', 'verify', 'npm run verify FAILED')
  }
}

if (JSON_MODE) {
  console.log(JSON.stringify(report, null, 2))
} else {
  console.log(`=== Hermes Workstation OS Doctor (${report.timestamp}) ===`)
  console.log(`Repo:      ${REPO}`)
  console.log(`Git:       ${report.git.branch} @ ${report.git.head} | dirty=${report.git.dirtyFiles.length} | packaged=${report.git.packagedExists ? (report.git.releaseStale ? 'STALE' : 'FRESH') : 'MISSING'}`)
  console.log(`Deps:      Node ${report.dependencies.nodeVersion} | Electron=${report.dependencies.electronBinaryReady ? 'OK' : 'MISSING'} | node-pty=${report.dependencies.nodePtyReady ? 'OK' : 'MISSING'}`)
  console.log(`Upstream:  vendored=${report.upstream.vendoredSha ?? 'none'} | live=${report.upstream.liveSha ?? 'n/a'} | behind=${report.upstream.commitsBehind}`)
  console.log(`Contract:  used=${report.contract.usedMethodsCount}m/${report.contract.usedEventsCount}e | missingLive=${report.contract.missingInLive.length} | newLive=${report.contract.newLiveMethods.length}`)
  console.log(`HTTP /api: called=${report.httpRoutes.calledCount} | upstream=${report.httpRoutes.upstreamCount} | unmatched=${report.httpRoutes.unmatchedCalled.length}`)
  console.log(`Runtime:   hermes=${report.runtime.hermesCliVersion ?? 'MISSING'} | bridge=${report.runtime.packagedBridgeAlive ? `ALIVE:${report.runtime.packagedBridgePort}` : 'offline'} | canvasPath=${report.runtime.canvasOnPath ? 'OK' : 'MISSING'} | devPorts=9333:${report.runtime.devPort9333Open},9229:${report.runtime.devPort9229Open}`)
  console.log(`Skills:    ${expectedSkills.map(n => `${n}=${report.skills[n] === undefined ? 'unverified' : report.skills[n] ? 'OK' : 'DIFF'}`).join(' | ')}`)
  console.log(`Plugins:   ${report.pluginStates?.map(s => `${s.name}=${s.state}`).join(' | ') ?? 'unverified'}`)
  if (report.optional) console.log(`Optional:  companion=${report.optional.companion} | harness skills: ${Object.entries(report.optional.harnessSkills).map(([n, s]) => `${n}=${s}`).join(' | ') || 'none bundled'}`)
  console.log(`Logs:      main.log lines=${report.logs.totalLines} | recentErrors=${report.logs.recentErrorCount}`)
  if (report.verify) console.log(`Verify:    ${report.verify.ok ? 'PASS' : 'FAIL'}`)
  console.log('')
  const tiers = ['P0', 'P1', 'P2', 'P3'].map(s => `${s}=${report.findings.filter(f => f.sev === s).length}`).join(' ')
  console.log(`OVERALL:   ${report.findings.some(f => f.sev === 'P0' || f.sev === 'P1') ? 'ACTION NEEDED' : 'HEALTHY'} (${tiers})`)
  if (!report.findings.length) {
    console.log('FINDINGS: None — all checks clean.')
  } else {
    console.log(`FINDINGS (${report.findings.length}):`)
    for (const f of report.findings) {
      console.log(`  [${f.sev}] (${f.area}) ${f.message}`)
    }
  }
}

process.exit(report.findings.some(f => f.sev === 'P0') ? 1 : 0)
