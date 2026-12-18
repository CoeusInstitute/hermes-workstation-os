import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { discoverVaultSources, parseEnvVaults } from '../src/main/graph/sources'

describe('dynamic Obsidian vault discovery', () => {
  const dirs: string[] = []
  const temp = () => {
    const d = mkdtempSync(join(tmpdir(), 'hw-vaults-'))
    dirs.push(d)
    return d
  }

  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
  })

  it('parses explicit JSON and semicolon-delimited HERMES_WORKSTATION_VAULTS overrides', () => {
    const jsonList = parseEnvVaults(JSON.stringify([{ id: 'work', label: 'Work Notes', root: 'C:/Vaults/Work' }]))
    expect(jsonList).toEqual([{ id: 'work', label: 'Work Notes', root: 'C:/Vaults/Work' }])

    const semi = parseEnvVaults('Research=C:/Vaults/Research;C:/Vaults/Personal')
    expect(semi).toEqual([
      { id: 'research', label: 'Research', root: 'C:/Vaults/Research' },
      { id: 'personal', label: 'Personal', root: 'C:/Vaults/Personal' }
    ])
  })

  it('reads %APPDATA%/obsidian/obsidian.json and skips missing directories cleanly', () => {
    const root = temp()
    const appData = join(root, 'AppData')
    const v1 = join(root, 'Notes')
    const v2 = join(root, 'Engineering')
    const missing = join(root, 'Gone')
    mkdirSync(join(appData, 'obsidian'), { recursive: true })
    mkdirSync(v1)
    mkdirSync(v2)
    writeFileSync(
      join(appData, 'obsidian', 'obsidian.json'),
      JSON.stringify({ vaults: { a: { path: v1 }, b: { path: missing }, c: { path: v2 } } }),
      'utf8'
    )

    for (const override of ['[]', '[broken', 'relative', '']) {
      expect(discoverVaultSources({ APPDATA: appData, HERMES_WORKSTATION_VAULTS: override, OBSIDIAN_VAULT_PATH: v1 })).toEqual([])
    }
    const discovered = discoverVaultSources({ APPDATA: appData })
    expect(discovered).toEqual([
      { id: 'notes', label: 'Notes', root: v1 },
      { id: 'engineering', label: 'Engineering', root: v2 }
    ])
  })

  it('returns an empty list cleanly when Obsidian is not installed', () => {
    const root = temp()
    expect(discoverVaultSources({ APPDATA: root })).toEqual([])
  })
})
