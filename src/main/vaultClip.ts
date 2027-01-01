import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { serialQueue } from '../shared/serial'
import {
  buildClipAppendBlock, buildClipMarkdown, buildIndexEntry, classifyClipFolder, dateStamp,
  deriveClipTitle, formatIsoLocal, hostOfClipUrl, normalizeClipUrl, slugifyClipName,
  type VaultClipInput, type VaultClipResult
} from '../shared/vaultClip'
import { assertSafeLocalPath, isInsideHermesHome } from './files'

const INDEX_FILE = '00 Index.md'
const INDEX_HEADER = `---
title: "Notes Vault Index"
type: index
updated: ""
---

# Notes Vault Index

Auto-updated index of web clips, highlights, links, and excerpts captured from Hermes Workstation.

## Clips

`

const clipQueue = serialQueue()

export const defaultNotesVaultDir = (home: string = homedir()): string => {
  const override = process.env.HERMES_WORKSTATION_NOTES_VAULT?.trim()
  if (override) return override
  const oneDrive = join(home, 'OneDrive', 'Documents')
  // An existing vault at the OneDrive place is kept; a machine without OneDrive uses Documents.
  return join(existsSync(oneDrive) ? oneDrive : join(home, 'Documents'), 'Notes-Vault')
}

let customVaultDir: string | null = null

function assertSafeVaultDir(raw: string): string {
  const safe = assertSafeLocalPath(raw)
  if (/^[\\/]{2}/.test(safe)) throw new Error('UNC network paths are not allowed for Notes-Vault')
  const full = resolve(safe)
  if (isInsideHermesHome(full)) throw new Error('Notes-Vault cannot point inside Hermes-managed folders')
  return full
}

export function setNotesVaultDir(dir: string | null | undefined): string {
  const raw = (dir ?? '').trim()
  if (!raw) { customVaultDir = null; return defaultNotesVaultDir() }
  customVaultDir = assertSafeVaultDir(raw)
  return customVaultDir
}

export function getNotesVaultDir(): string {
  return customVaultDir ?? defaultNotesVaultDir()
}

async function atomicWrite(targetPath: string, content: string): Promise<void> {
  const tmp = `${targetPath}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, content, 'utf8')
    await rename(tmp, targetPath)
  } catch (err) {
    await unlink(tmp).catch(() => {})
    throw err
  }
}

async function ensureVaultStructure(vaultDir: string, now: Date): Promise<string> {
  await mkdir(vaultDir, { recursive: true })
  const realVault = await realpath(vaultDir)
  if (/^[\\/]{2}/.test(realVault) || isInsideHermesHome(realVault)) {
    throw new Error('Notes-Vault resolved to a protected or network location')
  }
  const obsDir = join(realVault, '.obsidian')
  await mkdir(obsDir, { recursive: true })
  const appJson = join(obsDir, 'app.json')
  try {
    await stat(appJson)
  } catch {
    await writeFile(appJson, JSON.stringify({ readableLineLength: true }, null, 2) + '\n', 'utf8')
  }
  const indexPath = join(realVault, INDEX_FILE)
  try {
    await stat(indexPath)
  } catch {
    await atomicWrite(indexPath, INDEX_HEADER.replace('updated: ""', `updated: "${formatIsoLocal(now)}"`))
  }
  return realVault
}

function replaceFrontmatterUpdated(raw: string, iso: string): string {
  const fmMatch = /^(---\r?\n[\s\S]*?\r?\n---)/.exec(raw)
  if (!fmMatch) return raw
  const fm = fmMatch[1].replace(/^updated:.*$/m, `updated: "${iso}"`)
  return fm + raw.slice(fmMatch[1].length)
}

/** Finds an existing note inside `folderDir` whose YAML frontmatter carries the same normalized `source_key`. */
async function findExistingBySourceKey(folderDir: string, normUrl: string): Promise<string | null> {
  if (!normUrl) return null
  let names: string[]
  try { names = await readdir(folderDir) } catch { return null }
  const needle = `source_key: "${normUrl}"`
  for (const name of names) {
    if (!name.toLowerCase().endsWith('.md')) continue
    const full = join(folderDir, name)
    try {
      const text = await readFile(full, 'utf8')
      const head = text.slice(0, 8192)
      const fmEnd = head.indexOf('\n---', 3)
      const fm = fmEnd > 0 ? head.slice(0, fmEnd + 4) : head.slice(0, 2048)
      if (fm.split(/\r?\n/).some(line => line.trim() === needle)) return full
    } catch { /* skip unreadable */ }
  }
  return null
}

async function uniqueFilePath(folderDir: string, baseName: string): Promise<string> {
  let candidate = join(folderDir, `${baseName}.md`)
  for (let i = 2; i < 100; i += 1) {
    try {
      await stat(candidate)
      candidate = join(folderDir, `${baseName} (${i}).md`)
    } catch {
      return candidate
    }
  }
  return join(folderDir, `${baseName}-${Date.now()}.md`)
}

async function appendIndexEntry(vaultDir: string, entryLine: string, now: Date): Promise<void> {
  const indexPath = join(vaultDir, INDEX_FILE)
  let raw = ''
  try { raw = await readFile(indexPath, 'utf8') } catch { raw = INDEX_HEADER }
  const iso = formatIsoLocal(now)
  const refreshed = replaceFrontmatterUpdated(raw, iso)
  const targetMatch = /\[\[([^|\]]+)/.exec(entryLine)
  const target = targetMatch?.[1]
  if (target && (refreshed.includes(`[[${target}|`) || refreshed.includes(`[[${target}]]`))) {
    await atomicWrite(indexPath, refreshed)
    return
  }
  const markerMatch = /## Clips\r?\n/.exec(refreshed)
  let next: string
  if (markerMatch && markerMatch.index !== undefined) {
    const insertAt = markerMatch.index + markerMatch[0].length
    const before = refreshed.slice(0, insertAt)
    const after = refreshed.slice(insertAt).replace(/^(?:\r?\n)+/, '')
    next = `${before}\n${entryLine}\n${after}`
  } else {
    next = `${refreshed.trimEnd()}\n\n${entryLine}\n`
  }
  await atomicWrite(indexPath, next)
}

/** Writes a web highlight, link, page, or chat excerpt into Notes-Vault atomically and keeps 00 Index.md in sync. */
export async function saveClipToNotesVault(
  input: VaultClipInput,
  vaultDirOverride?: string
): Promise<VaultClipResult> {
  return clipQueue(async () => {
    const vaultDir = vaultDirOverride ? assertSafeVaultDir(vaultDirOverride) : assertSafeVaultDir(getNotesVaultDir())
    const primaryUrl = (input.kind === 'link' ? input.linkUrl : input.url) || input.url || input.linkUrl || ''
    const normUrl = normalizeClipUrl(primaryUrl)
    const cleanText = (input.text ?? '').trim()
    if (!normUrl && !cleanText) {
      return { ok: false, path: '', relativePath: '', vaultDir, folder: '', title: '', appended: false, error: 'Nothing to clip.' }
    }
    const now = input.capturedAt ?? new Date()
    const folder = classifyClipFolder(input)
    const title = deriveClipTitle(input)

    const realVault = await ensureVaultStructure(vaultDir, now)
    const folderDir = resolve(realVault, folder)
    if (relative(realVault, folderDir).startsWith('..')) {
      throw new Error('Invalid clip folder path')
    }
    await mkdir(folderDir, { recursive: true })
    const realFolder = await realpath(folderDir)
    if (relative(realVault, realFolder).startsWith('..') || isInsideHermesHome(realFolder)) {
      throw new Error('Clip folder resolved outside Notes-Vault')
    }

    const existingPath = await findExistingBySourceKey(realFolder, normUrl)
    let filePath: string
    let appended = false

    if (existingPath) {
      const existing = await readFile(existingPath, 'utf8')
      const iso = formatIsoLocal(now)
      const updated = replaceFrontmatterUpdated(existing, iso)
      const next = `${updated.trimEnd()}\n${buildClipAppendBlock(input, now)}`
      await atomicWrite(existingPath, next)
      filePath = existingPath
      appended = true
    } else {
      const base = `${dateStamp(now)} - ${slugifyClipName(title)}`
      filePath = await uniqueFilePath(realFolder, base)
      const md = buildClipMarkdown(input, { title, folder, now })
      await atomicWrite(filePath, md)
    }

    const relPath = relative(realVault, filePath).replace(/\\/g, '/')
    const entry = buildIndexEntry({
      date: dateStamp(now),
      relativePath: relPath,
      title,
      folder,
      host: hostOfClipUrl(primaryUrl)
    })
    await appendIndexEntry(realVault, entry, now)

    return {
      ok: true,
      path: filePath,
      relativePath: relPath,
      vaultDir: realVault,
      folder,
      title,
      appended
    }
  })
}
