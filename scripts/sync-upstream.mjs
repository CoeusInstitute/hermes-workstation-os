#!/usr/bin/env node
// Copies Hermes's own gateway client (MIT) into vendor/ and records the commit it came from.
// Usage: npm run sync   (prints SYNC OK <sha> <file count>)
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { installation } from './installation.mjs'
import { join } from 'node:path'

const { checkout } = installation()
const src = join(checkout, 'apps', 'shared', 'src')
if (!existsSync(src)) { console.error(`SYNC FAIL: ${src} not found`); process.exit(1) }

const dest = join(import.meta.dirname, '..', 'vendor', 'hermes-shared')
// An official Hermes release is often older than the client shipped here. Copying it would take the client back, so nothing is touched.
const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
const shipped = existsSync(join(dest, 'UPSTREAM.json')) ? JSON.parse(readFileSync(join(dest, 'UPSTREAM.json'), 'utf8')) : null
if (shipped?.sha && !process.argv.includes('--allow-older')) {
  let contains = true
  try { git('merge-base', '--is-ancestor', shipped.sha, 'HEAD') } catch { contains = false }
  if (!contains && Number(git('log', '-1', '--format=%ct', 'HEAD')) * 1000 < Date.parse(shipped.syncedAt)) {
    console.error(`SYNC SKIPPED: this Hermes is older than the shipped client (${shipped.sha.slice(0, 10)}). The client was kept.`)
    process.exit(1)
  }
}
rmSync(dest, { recursive: true, force: true })
cpSync(src, join(dest, 'src'), {
  recursive: true,
  filter: path => !/\.test(-d)?\.tsx?$/.test(path) && !path.endsWith('.vectors.json')
})
cpSync(join(checkout, 'LICENSE'), join(dest, 'LICENSE'))

// Upstream compiles with its own TypeScript settings. Silence type errors inside the copy; exported types still flow.
let count = 0
const walk = dir => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) { walk(path); continue }
    count += 1
    if (/\.tsx?$/.test(name)) writeFileSync(path, `// @ts-nocheck\n${readFileSync(path, 'utf8')}`)
  }
}
walk(join(dest, 'src'))

const sha = execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
writeFileSync(join(dest, 'UPSTREAM.json'), `${JSON.stringify({ sha, syncedAt: new Date().toISOString() }, null, 2)}\n`)
console.log(`SYNC OK ${sha.slice(0, 10)} ${count} files`)
