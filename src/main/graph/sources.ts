import { existsSync, readFileSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { hermesHome } from '../attach'
import { getNotesVaultDir } from '../vaultClip'
import type { ScanSource } from './scan'

const slug = (text: string): string =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'vault'

/**
 * Parses explicit vault entries from `HERMES_WORKSTATION_VAULTS`.
 * Accepts either a JSON array `[{"id":"work","label":"Work","root":"C:/Vaults/Work"}]`
 * or semicolon-separated `Label=C:/Path;C:/OtherVault` entries.
 */
export function parseEnvVaults(raw: string | undefined): ScanSource[] {
  const trimmed = raw?.trim()
  if (!trimmed) return []
  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed)
      if (!Array.isArray(arr)) return []
      return arr.flatMap((entry: unknown): ScanSource[] => {
        if (!entry || typeof entry !== 'object') return []
        const r = entry as Record<string, unknown>
        const root = typeof r.root === 'string' ? r.root.trim() : typeof r.path === 'string' ? r.path.trim() : ''
        if (!root || !isAbsolute(root)) return []
        const label = typeof r.label === 'string' && r.label.trim() ? r.label.trim() : basename(root)
        const id = typeof r.id === 'string' && r.id.trim() ? slug(r.id) : slug(label)
        return [{ id, label, root }]
      })
    } catch {
      return []
    }
  }
  const out: ScanSource[] = []
  for (const part of trimmed.split(';').map(s => s.trim()).filter(Boolean)) {
    const eq = part.indexOf('=')
    const hasLabel = eq > 1 && !/^[A-Za-z]:/.test(part.slice(0, eq))
    const label = hasLabel ? part.slice(0, eq).trim() : ''
    const root = (hasLabel ? part.slice(eq + 1) : part).trim()
    if (!root || !isAbsolute(root)) continue
    const finalLabel = label || basename(root)
    out.push({ id: slug(finalLabel), label: finalLabel, root })
  }
  return out
}

/**
 * Auto-discovers local Obsidian vaults for the 3D Knowledge Globe without hardcoded user paths:
 * 1. `HERMES_WORKSTATION_VAULTS` (explicit override for custom folders or isolated profiles).
 * 2. Obsidian's own Windows registry at `%APPDATA%/obsidian/obsidian.json`.
 * 3. `OBSIDIAN_VAULT_PATH` (if set and not already included).
 * 4. The active Notes-Vault clip folder once created on disk (default `Documents/Notes-Vault`).
 *
 * Returns an empty list cleanly when Obsidian is not installed; the globe still maps
 * Hermes skills, native memory (`MEMORY.md` / `USER.md`), and Honcho conclusions.
 */
export function discoverVaultSources(env: Record<string, string | undefined> = process.env): ScanSource[] {
  const explicit = parseEnvVaults(env.HERMES_WORKSTATION_VAULTS)
  // An empty or invalid explicit list must never broaden the scan to other vaults.
  if (env.HERMES_WORKSTATION_VAULTS !== undefined) return explicit

  const found: ScanSource[] = []
  const seenRoots = new Set<string>()
  const seenIds = new Set<string>()
  const push = (root: string, rawLabel?: string, fixedId?: string) => {
    const norm = root.replace(/[\\/]+$/, '')
    const key = norm.toLowerCase()
    if (!norm || seenRoots.has(key) || !existsSync(norm)) return
    seenRoots.add(key)
    const label = (rawLabel?.trim() || basename(norm)).trim()
    const baseId = fixedId ? slug(fixedId) : slug(label)
    let id = baseId
    let n = 2
    while (seenIds.has(id)) { id = `${baseId}-${n}`; n += 1 }
    seenIds.add(id)
    found.push({ id, label, root: norm })
  }

  const appData = env.APPDATA
  if (appData) {
    const obsidianJson = join(appData, 'obsidian', 'obsidian.json')
    try {
      const parsed = JSON.parse(readFileSync(obsidianJson, 'utf8')) as { vaults?: Record<string, { path?: string }> }
      const vaults = parsed?.vaults && typeof parsed.vaults === 'object' ? Object.values(parsed.vaults) : []
      for (const v of vaults) {
        if (typeof v?.path === 'string' && v.path.trim()) push(v.path.trim())
      }
    } catch {
      /* Obsidian not installed or config unreadable */
    }
  }

  const envVault = env.OBSIDIAN_VAULT_PATH?.trim()
  if (envVault && isAbsolute(envVault)) push(envVault)

  // Include the user's clipped Notes-Vault automatically once it exists on disk (only when scanning live defaults).
  if (env === process.env) {
    const notesDir = getNotesVaultDir()
    if (notesDir && isAbsolute(notesDir)) push(notesDir, 'Notes', 'notes')
  }

  return found
}

export const memoryDir = () => join(hermesHome(), 'memories')
export const skillsDir = () => join(hermesHome(), 'skills')
export const auditReport = () => join(hermesHome(), 'scripts', 'memory_audit', 'last_report.json')
