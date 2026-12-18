#!/usr/bin/env node
// Copies Hermes's own help for its settings into vendor/hermes-help/help.json, so the Settings tab can explain every
// setting in Hermes's words. Read-only toward Hermes. Run by `npm run sync` (prints HELP OK ...).
//   from the Python side (scripts/dump-hermes-help.py): the comments on each config key, every known environment
//     variable, and the model providers with the variables that hold their keys;
//   from native Desktop's source: its labels and descriptions for settings, its provider cards, its names for the
//     background tasks, and which settings it shows on each page.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { installation } from './installation.mjs'
import { join } from 'node:path'

const { home, checkout } = installation()

function findHermesPython() {
  const toolsDir = join(home, 'tools')
  if (existsSync(toolsDir)) {
    const dirs = readdirSync(toolsDir).filter(d => d.startsWith('python-')).sort().reverse()
    for (const d of dirs) {
      const py = join(toolsDir, d, 'python.exe')
      if (existsSync(py)) return { py, pm: true }
    }
  }
  const venvPy = [join(checkout, 'venv', 'Scripts', 'python.exe'), join(checkout, 'venv', 'bin', 'python')].find(existsSync)
  return venvPy ? { py: venvPy, pm: false } : null
}

const foundPy = findHermesPython()
if (!foundPy) { console.error(`HELP FAIL: Hermes Python interpreter not found under ${join(home, 'tools')} or ${join(checkout, 'venv')}`); process.exit(1) }

const env = { ...process.env }
if (foundPy.pm) env.PYTHONPATH = checkout
else delete env.PYTHONPATH // avoid shadowing legacy venv packages
const dumped = JSON.parse(execFileSync(foundPy.py, [join(import.meta.dirname, 'dump-hermes-help.py'), checkout], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 }))

const desktop = join(checkout, 'apps', 'desktop', 'src')
const read = path => readFileSync(join(desktop, path), 'utf8')

/** The object or array literal that follows `marker`, as a value. The text is plain data from Hermes's own checkout. */
function literalAfter(text, marker) {
  const at = text.indexOf(marker)
  if (at < 0) throw new Error(`marker not found: ${marker}`)
  let i = text.indexOf('=', at + marker.length) + 1 // start past the type annotation: `ProviderPrefix[] = [` has a bracket of its own
  while (text[i] !== '{' && text[i] !== '[') i += 1
  const open = text[i], close = open === '{' ? '}' : ']'
  let depth = 0, quote = null
  for (let j = i; j < text.length; j += 1) {
    const ch = text[j]
    if (quote) { if (ch === '\\') j += 1; else if (ch === quote) quote = null; continue }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue }
    if (ch === open) depth += 1
    else if (ch === close && --depth === 0) return new Function(`return (${text.slice(i, j + 1)})`)()
  }
  throw new Error(`unbalanced literal after: ${marker}`)
}

/** Nested copy ({ display: { personality: '...' } }) as dotted keys. */
const flat = (node, prefix = '', out = {}) => {
  for (const [key, value] of Object.entries(node)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (typeof value === 'string') out[path] = value
    else if (value && typeof value === 'object') flat(value, path, out)
  }
  return out
}

const constants = read('app/settings/constants.ts')
const sections = Object.fromEntries([...constants.slice(constants.indexOf('export const SECTIONS')).matchAll(/id: '([a-z_]+)',[\s\S]*?keys: \[([\s\S]*?)\]/g)]
  .map(m => [m[1], [...m[2].matchAll(/'([^']+)'/g)].map(k => k[1])]))

const help = {
  from: execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  // Native Desktop's own words, keyed the way it keys them (camelCase path): model.contextLength style keys are looked up with `nativeKey`.
  labels: flat(literalAfter(constants, 'export const FIELD_LABELS')),
  descriptions: flat(literalAfter(constants, 'export const FIELD_DESCRIPTIONS')),
  sections,
  providerGroups: literalAfter(constants, 'export const PROVIDER_GROUPS'),
  tasks: literalAfter(read('i18n/en_aux_tasks.ts'), 'export '),
  comments: dumped.comments,
  env: Object.fromEntries(Object.entries(dumped.env).filter(([, info]) => info.category !== 'messaging')),
  providers: dumped.providers
}

const dest = join(import.meta.dirname, '..', 'vendor', 'hermes-help')
mkdirSync(dest, { recursive: true })
writeFileSync(join(dest, 'help.json'), `${JSON.stringify(help, null, 1)}\n`)
console.log(`HELP OK ${help.from.slice(0, 10)}: ${Object.keys(help.labels).length} labels, ${Object.keys(help.descriptions).length} descriptions, ${Object.keys(help.comments).length} source comments, ${Object.keys(help.env).length} variables, ${help.providers.length} providers, ${Object.keys(help.tasks).length} tasks, ${Object.keys(help.sections).length} native pages`)
