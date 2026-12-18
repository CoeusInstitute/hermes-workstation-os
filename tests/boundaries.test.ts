import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const src = fileURLToPath(new URL('../src', import.meta.url))
const walk = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name)
  return statSync(path).isDirectory() ? walk(path) : /\.(ts|tsx)$/.test(name) ? [path] : []
})
const relative = (path: string) => path.slice(src.length + 1).replace(/\\/g, '/')

describe('what this app reads and may call (docs/PLAN.md section 4.7)', () => {
  const files = walk(src)

  it('opens Hermes\'s .env file in exactly one place: the Honcho reader', () => {
    // The file holds every credential. API keys and env vars are now read masked through Hermes's local HTTP /api/env
    // endpoint, leaving only the approved HONCHO_API_KEY reader for the globe.
    const readers = files.filter(file => /['"]\.env['"]/.test(readFileSync(file, 'utf8'))).map(relative).sort()
    expect(readers).toEqual(['main/graph/honcho.ts'])
  })

  it('reaches Hermes\'s command runner from the settings service only', () => {
    // `cli.exec` runs any Hermes command. It is called in one file, behind the key check, and nowhere in the window.
    const callers = files.filter(file => /['"]cli\.exec['"]/.test(readFileSync(file, 'utf8'))).map(relative).sort()
    expect(callers).toEqual(['main/settings.ts', 'shared/used-contract.ts'])
  })

  it('never passes the flags that widen a Hermes command', () => {
    for (const file of files.filter(f => !f.includes(`${join('renderer', 'vendor')}`))) {
      const code = readFileSync(file, 'utf8').split(/\r?\n/).filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n')
      expect(code.includes("'--force'") || code.includes('"--force"'), `${relative(file)} passes --force`).toBe(false)
      expect(code.includes("'--raw'") || code.includes('"--raw"'), `${relative(file)} passes --raw`).toBe(false)
    }
  })

  it('keeps no watcher or open handle on a Hermes file', () => {
    const watchers = files.filter(file => /\b(fs\.watch|watchFile|chokidar|createReadStream)\b/.test(readFileSync(file, 'utf8'))).map(relative)
    expect(watchers).toEqual([])
  })
})
