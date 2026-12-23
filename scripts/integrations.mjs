// Installed metadata and the live CLI answer different questions. Neither proves a tab works.
import { execSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { load } from 'js-yaml'

const required = ['workflow-record', 'hermes-memory-ui', 'hermes-memory-wiki', 'hermes-security', 'obsidian-memory']
const skills = ['workstation-canvas', 'hermes-workstation-doctor', 'hermes-workstation-shell', 'rapid-response', 'kanban']
const read = p => readFileSync(p, 'utf8')
const cli = cmd => execSync(cmd, { encoding: 'utf8', windowsHide: true, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }).trim()

// Bundled files that are missing or different in the installed copy (relative paths).
function differing(bundled, installed) {
  const different = []
  for (const f of readdirSync(bundled, { recursive: true, withFileTypes: true })) {
    if (!f.isFile() || f.name.endsWith('.pyc') || f.name.endsWith('.tmp')) continue
    const source = join(f.parentPath, f.name)
    const rel = source.slice(bundled.length + 1)
    const target = join(installed, rel)
    if (!existsSync(target) || !statSync(target).isFile() || !readFileSync(source).equals(readFileSync(target))) different.push(rel)
  }
  return different
}

export function inspect(root, home, rows) {
  const specs = load(read(join(root, 'hermes-pack.yaml')))?.plugins
  if (!Array.isArray(rows) || !Array.isArray(specs) || specs.length !== required.length ||
      required.some(n => specs.filter(s => s?.name === n && typeof s.repo === 'string' && s.repo.trim() && typeof s.ref === 'string' && /^[a-f0-9]{40}$/.test(s.ref)).length !== 1)) {
    throw new Error('Unexpected Hermes plugin inventory or incomplete pack')
  }
  // Hermes's own install record, kept outside every plugin folder. A receipt file inside a plugin folder is
  // written by whoever published that plugin, so it proves nothing about where the code came from.
  let records = {}
  try { records = JSON.parse(read(join(home, 'plugins', '.install-metadata.json'))) ?? {} } catch { /* no record: nothing is verified */ }
  const sha40 = v => typeof v === 'string' && /^[a-f0-9]{40}$/i.test(v)
  const plugins = specs.map(({ name, ref, repo }) => {
    const aliases = name === 'hermes-memory-wiki' ? ['memory-wiki', name] : [name]
    const found = rows.filter(r => aliases.includes(r.name))
    const dirs = aliases.map(n => join(home, 'plugins', n)).filter(existsSync)
    let state = 'missing'
    if (dirs.length || found.length) {
      state = 'unverified'
      const record = dirs.length === 1 ? records[basename(dirs[0])] : undefined
      const from = [record?.catalog?.repo, record?.source].find(v => typeof v === 'string' && v.trim())
      const at = [record?.revision, record?.catalog?.sha].find(sha40)
      const source = from?.trim().replace(/^https:\/\/github\.com\//i, '').replace(/\/+$/, '').replace(/\.git$/i, '')
      const pin = !source || !at || !existsSync(join(dirs[0], 'plugin.yaml')) ? null
        : source.toLowerCase() !== repo.toLowerCase() ? 'source-mismatch' : at.toLowerCase() === ref ? 'at-pin' : 'different-ref'
      if (dirs.length > 1 || found.length > 1) state = 'duplicate'
      else if (found[0]?.removed) state = 'removed'
      else if (found.length && found[0].status !== 'enabled') state = pin === 'at-pin' ? 'disabled-at-pin' : 'disabled'
      else if (found.length && pin) state = pin === 'at-pin' ? 'enabled-at-pin' : pin
    }
    // installedAs is the name Hermes lists it under, which `hermes plugins enable` takes.
    return { name, ref, state, ...(found.length === 1 ? { installedAs: found[0].name } : {}) }
  })
  const skillFiles = {}
  const skillsDir = join(home, 'skills')
  // Hermes names a skill by its frontmatter `name:` and falls back to the folder name, so both count as taken.
  const declared = dir => {
    try { return load(/^---\r?\n([\s\S]*?)\r?\n---/.exec(read(join(dir, 'SKILL.md')))?.[1] ?? '')?.name } catch { return undefined }
  }
  const hubs = existsSync(skillsDir) ? readdirSync(skillsDir, { recursive: true, withFileTypes: true })
    .filter(f => f.isFile() && f.name.toLowerCase() === 'skill.md').map(f => {
      const dir = resolve(f.parentPath)
      return { dir: dir.toLowerCase(), names: [basename(dir), declared(dir)].filter(n => typeof n === 'string').map(n => n.toLowerCase()) }
    }) : []
  const elsewhere = (name, installed) => hubs.some(h => h.dir !== resolve(installed).toLowerCase() && h.names.includes(name.toLowerCase()))
  for (const name of skills) {
    const bundled = join(root, 'skills', name)
    const installed = join(home, 'skills', 'workstation', name)
    if (!existsSync(join(bundled, 'SKILL.md'))) throw new Error(`Missing bundled ${name}`)
    skillFiles[name] = [...(elsewhere(name, installed) ? ['duplicate skill in another category'] : []), ...differing(bundled, installed)]
  }
  // Optional pieces are never required and never a failure. This is state for the installing agent to report.
  const harnessSkills = {}
  const harnessRoot = join(root, 'harness-skills')
  for (const d of existsSync(harnessRoot) ? readdirSync(harnessRoot, { withFileTypes: true }) : []) {
    if (!d.isDirectory() || !existsSync(join(harnessRoot, d.name, 'SKILL.md'))) continue
    const installed = join(home, 'skills', 'harness', d.name)
    const other = elsewhere(d.name, installed)
    harnessSkills[d.name] = !existsSync(join(installed, 'SKILL.md')) ? (other ? 'user-copy-elsewhere' : 'absent')
      : differing(join(harnessRoot, d.name), installed).length ? 'installed-differs' : other ? 'installed-and-duplicate' : 'installed'
  }
  const companionSource = join(root, 'plugins', 'workstation-companion')
  const companionDir = join(home, 'plugins', 'workstation-companion')
  const companion = !existsSync(join(companionDir, 'plugin.yaml')) ? 'absent'
    : existsSync(companionSource) && differing(companionSource, companionDir).length ? 'installed-differs'
      : rows.find(r => r.name === 'workstation-companion')?.status === 'enabled' ? 'enabled' : 'installed-disabled'
  return { plugins, skillFiles, optional: { harnessSkills, companion } }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const home = resolve(process.argv[2])
    const config = cli('hermes config path')
    if (resolve(config).toLowerCase() !== join(home, 'config.yaml').toLowerCase()) throw new Error('profile mismatch')
    console.log(JSON.stringify(inspect(resolve(import.meta.dirname, '..'), home, JSON.parse(cli('hermes plugins list --json')))))
  } catch {
    console.error('Cannot reconcile. Check the selected home against hermes config path, npm ci, the pack, installed receipts and hermes plugins list --json.')
    process.exitCode = 1
  }
}
