import { tmpdir } from 'node:os'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { execSync } from 'node:child_process'
import { hermesCheckout } from '../src/main/attach'
import { isAllowedMethod, MAIN_METHODS, NEWER_THAN_RELEASE, USED_EVENTS, USED_METHODS } from '../src/shared/used-contract'

const names = (list: unknown[]) => list.map(x => (typeof x === 'string' ? x : (x as { name: string }).name))

function load(path: string) {
  const doc = JSON.parse(readFileSync(path, 'utf8'))
  return {
    methods: new Set([...names(doc.methods), ...names(doc['x-canonical-methods'])]),
    events: new Set(names(doc['x-notifications']))
  }
}

const file = 'gateway-contract.openrpc.json'
const vendored = fileURLToPath(new URL(`../vendor/hermes-shared/src/${file}`, import.meta.url))
const hermesHome = (() => {
  if (process.env.HERMES_HOME?.trim()) return process.env.HERMES_HOME.trim()
  try { return dirname(execSync('hermes config path', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 }).trim()) }
  catch { return join(process.env.LOCALAPPDATA ?? '', 'hermes') }
})()
const live = join(hermesCheckout(hermesHome), 'apps', 'shared', 'src', file)

// The client shipped here may be newer than the user's Hermes: what has a fallback may be missing there, never in the shipped client.
const needed = (path: string, name: string) => path === vendored || !(NEWER_THAN_RELEASE as readonly string[]).includes(name)

describe.each([['vendored', vendored], ['live Hermes checkout', live]])('%s contract', (_label, path) => {
  it.skipIf(path === live && !existsSync(path))('still has every method the shell calls', () => {
    expect([...USED_METHODS, ...MAIN_METHODS].filter(m => needed(path, m) && !load(path).methods.has(m))).toEqual([])
  })
  it.skipIf(path === live && !existsSync(path))('still has every event the shell reads', () => {
    expect(USED_EVENTS.filter(e => needed(path, e) && !load(path).events.has(e))).toEqual([])
  })
})

describe('the window and the command runner', () => {
  it('cannot call a main-only method', () => {
    for (const method of MAIN_METHODS) expect(isAllowedMethod(method)).toBe(false)
  })
})

it('keeps public fixtures synthetic and the bundled doctor aligned', () => {
  for (const name of ['basic', 'tools', 'clarify']) {
    const text = readFileSync(`fixtures/turn-${name}.jsonl`, 'utf8')
    expect(text).not.toMatch(/local-[a-f\d]{32,}|"(?:instance_id|profile_id|session_id|submission_id|authority_epoch|system_prompt|cwd|t)"\s*:/i)
    for (const line of text.trim().split('\n')) expect(JSON.parse(line).dir).toBe('event')
  }
  expect(readFileSync('scripts/doctor.mjs', 'utf8')).toBe(readFileSync('skills/hermes-workstation-doctor/scripts/doctor.mjs', 'utf8'))
})

it('distinguishes absent, partial, disabled, mismatched and enabled integrations', async () => {
  const script = '../scripts/integrations.mjs'
  const { inspect } = await import(script)
  const dir = mkdtempSync(join(tmpdir(), 'install layout '))
  try {
    const home = join(dir, 'profiles', 'example')
    const target = join(home, 'skills', 'workstation')
    cpSync('skills', target, { recursive: true })
    const state = (rows: unknown[]) => inspect(process.cwd(), home, rows)
    const missing = state([])
    expect(Object.values(missing.skillFiles)).toEqual([[], [], [], [], []])
    expect(missing.plugins.map((s: {state: string}) => s.state)).toEqual(Array(5).fill('missing'))
    rmSync(join(target, 'workstation-canvas', 'references', 'pages.md'))
    expect(state([]).skillFiles['workstation-canvas']).toEqual([join('references', 'pages.md')])
    const wiki = join(home, 'plugins', 'memory-wiki')
    mkdirSync(wiki, { recursive: true })
    writeFileSync(join(wiki, 'plugin.yaml'), 'name: memory-wiki')
    const check = (status: string) => state([{ name: 'memory-wiki', status }]).plugins.find((s: {name: string}) => s.name === 'hermes-memory-wiki')
    expect(check('disabled').state).toBe('disabled')
    expect(check('enabled').state).toBe('unverified')
    const pin = check('enabled').ref
    // A receipt inside the plugin's own folder is written by its publisher: it never counts as proof.
    writeFileSync(join(wiki, '.hermes-catalog.json'), JSON.stringify({ repo: 'https://github.com/NousResearch/hermes-official-plugins', sha: pin }))
    expect(check('enabled').state).toBe('unverified')
    // Hermes's own install record, outside the plugin folder, is the evidence.
    const metadata = join(home, 'plugins', '.install-metadata.json')
    const record = (repo: string, sha: string) => writeFileSync(metadata, JSON.stringify({ 'memory-wiki': { catalog: { name: 'hermes-memory-wiki', repo, sha }, revision: sha } }))
    record('https://github.com/NousResearch/hermes-official-plugins', '0'.repeat(40))
    expect(check('enabled').state).toBe('different-ref')
    record('https://github.com/NousResearch/hermes-official-plugins', pin)
    expect(check('enabled')).toMatchObject({ state: 'enabled-at-pin', installedAs: 'memory-wiki' })
    expect(check('disabled').state).toBe('disabled-at-pin')
    for (const broken of ['{', 'null', '{}', '{"memory-wiki":{}}']) {
      writeFileSync(metadata, broken)
      expect(check('enabled').state).toBe('unverified')
      expect(check('disabled').state).toBe('disabled')
    }
    record('another/source', pin)
    expect(check('enabled').state).toBe('source-mismatch')
    record('NousResearch/hermes-official-plugins.git/', pin)
    expect(check('enabled').state).toBe('enabled-at-pin')
    expect(state([{ name: 'memory-wiki', removed: true }]).plugins[2].state).toBe('removed')
    expect(state([{ name: 'memory-wiki' }, { name: 'hermes-memory-wiki' }]).plugins[2].state).toBe('duplicate')
    cpSync('skills/workstation-canvas', join(home, 'skills', 'local', 'tools', 'workstation-canvas'), { recursive: true })
    expect(state([]).skillFiles['workstation-canvas']).toContain('duplicate skill in another category')
    writeFileSync(join(target, 'hermes-workstation-doctor', 'SKILL.md'), 'modified')
    expect(state([]).skillFiles['hermes-workstation-doctor']).toEqual(['SKILL.md'])
    // Optional pieces report state only: absent is normal, a same-named user skill is never counted as ours.
    const harness = readdirSync('harness-skills', { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name)
    expect(harness.length).toBeGreaterThan(0)
    expect(missing.optional).toEqual({ harnessSkills: Object.fromEntries(harness.map((n: string) => [n, 'absent'])), companion: 'absent' })
    mkdirSync(join(home, 'skills', 'mine', harness[0]), { recursive: true })
    writeFileSync(join(home, 'skills', 'mine', harness[0], 'SKILL.md'), 'user copy')
    expect(state([]).optional.harnessSkills[harness[0]]).toBe('user-copy-elsewhere')
    rmSync(join(home, 'skills', 'mine'), { recursive: true })
    // A skill is named by its frontmatter, not its folder: the user's skill owns the name wherever it sits.
    mkdirSync(join(home, 'skills', 'mine', 'pitfalls'), { recursive: true })
    writeFileSync(join(home, 'skills', 'mine', 'pitfalls', 'SKILL.md'), `---\nname: ${harness[0]}\n---\nuser copy`)
    expect(state([]).optional.harnessSkills[harness[0]]).toBe('user-copy-elsewhere')
    rmSync(join(home, 'skills', 'mine'), { recursive: true })
    cpSync('harness-skills', join(home, 'skills', 'harness'), { recursive: true })
    expect(new Set(Object.values(state([]).optional.harnessSkills))).toEqual(new Set(['installed']))
    writeFileSync(join(home, 'skills', 'harness', harness[0], 'SKILL.md'), 'local edit')
    expect(state([]).optional.harnessSkills[harness[0]]).toBe('installed-differs')
    cpSync('plugins/workstation-companion', join(home, 'plugins', 'workstation-companion'), { recursive: true })
    expect(state([]).optional.companion).toBe('installed-disabled')
    expect(state([{ name: 'workstation-companion', status: 'enabled' }]).optional.companion).toBe('enabled')
    writeFileSync(join(home, 'plugins', 'workstation-companion', 'plugin.yaml'), 'name: other')
    expect(state([]).optional.companion).toBe('installed-differs')
    const locator = '../scripts/installation.mjs'
    const { installation } = await import(locator)
    const config = join(home, 'config.yaml')
    expect(installation(config, {})).toMatchObject({ home: dir, profile: home, checkout: join(dir, 'hermes-agent') })
    expect(installation(config, { HERMES_WORKSTATION_CHECKOUT: ` ${home} ` }).checkout).toBe(home)
    expect(() => installation(config, { HERMES_HOME: dir })).toThrow(/disagree/)
    expect(() => installation('relative/config.yaml', {})).toThrow(/Invalid/)
    expect(() => state(null as never)).toThrow(/Unexpected/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}, 60_000) // real file copies and compares of every bundled skill: a busy or slow disk needs more than the default
