import { app, safeStorage, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { MAX_CSV_BYTES, parseLoginCsv } from '../shared/loginCsv'
import { fillLoginScript, hostOf, loginMatches } from '../shared/loginFill'
import { pickOpen } from './picker'

/**
 * Saved logins for the browser tabs.
 *
 * Passwords are encrypted with the OS keystore (Electron safeStorage: DPAPI on Windows) and never leave main: a fill decrypts
 * one here and writes it straight into the guest page of the matching site. CSV imports are read, parsed, and encrypted here
 * too. The window, the tab bridge and the agent only ever see site, username and counts. Nothing here is logged.
 */

export interface PublicLogin { id: string; site: string; username: string; updated: string }
interface StoredLogin extends PublicLogin { blob: string }
interface StoredFile { version: 1; entries: StoredLogin[]; neverSave?: string[] }

export interface CsvImportSummary {
  canceled: boolean
  filename?: string
  format?: string
  added: number
  updated: number
  unchanged: number
  skipped: number
  total: number
}

export interface SecretCodec {
  available(): boolean
  encrypt(plain: string): string
  decrypt(blob: string): string
}

const defaultCodec: SecretCodec = {
  available: () => safeStorage.isEncryptionAvailable(),
  encrypt: plain => safeStorage.encryptString(plain).toString('base64'),
  decrypt: blob => safeStorage.decryptString(Buffer.from(blob, 'base64'))
}

const defaultFile = () => join(app.getPath('userData'), 'logins.json')

const normalizeSite = (raw: string): string => {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const parsed = hostOf(/^https?:/i.test(trimmed) ? trimmed : `https://${trimmed}`)
  return parsed || trimmed.toLowerCase().replace(/^https?:\/\//, '').split('/')[0].replace(/^www\./i, '')
}

// Read paths answer empty on any failure. Write paths (forWrite) refuse when the file exists but cannot be read, and set a corrupt file aside, so a failed read never turns into an overwrite that erases every saved login.
function readStore(target = defaultFile(), forWrite = false): { entries: StoredLogin[]; neverSave: string[] } {
  const empty = { entries: [] as StoredLogin[], neverSave: [] as string[] }
  let raw: string
  try { raw = readFileSync(target, 'utf8') } catch (e) {
    if (!forWrite || (e as NodeJS.ErrnoException).code === 'ENOENT') return empty
    throw new Error('logins.json could not be read, so nothing was changed. Try again in a moment.')
  }
  try {
    const parsed = JSON.parse(raw)
    const entries = Array.isArray(parsed?.entries)
      ? parsed.entries.filter((e: any) => typeof e?.id === 'string' && typeof e?.blob === 'string')
      : []
    const neverSave = Array.isArray(parsed?.neverSave)
      ? [...new Set<string>(parsed.neverSave.filter((s: unknown): s is string => typeof s === 'string' && s.trim().length > 0).map(normalizeSite).filter(Boolean))]
      : []
    return { entries, neverSave }
  } catch {
    if (!forWrite) return empty
    const aside = `${target}.corrupt-${Date.now()}`
    try { renameSync(target, aside) } catch { throw new Error('logins.json is damaged and could not be set aside, so nothing was changed.') }
    return empty
  }
}

function writeStore(data: { entries: StoredLogin[]; neverSave: string[] }, target = defaultFile()): void {
  mkdirSync(dirname(target), { recursive: true })
  const payload: StoredFile = { version: 1, entries: data.entries, ...(data.neverSave.length ? { neverSave: data.neverSave } : {}) }
  // Atomic temp+rename so a crash mid-write can never leave logins.json truncated (A10).
  const tmp = `${target}.${randomUUID()}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 })
    renameSync(tmp, target)
  } catch (error) {
    try { unlinkSync(tmp) } catch { /* ignore cleanup failure */ }
    throw error
  }
}

const publicOf = ({ id, site, username, updated }: StoredLogin): PublicLogin => ({ id, site, username, updated })

export function listLogins(target = defaultFile()): PublicLogin[] {
  return readStore(target).entries.map(publicOf).sort((a, b) => a.site.localeCompare(b.site) || a.username.localeCompare(b.username))
}

export function listNeverSave(target = defaultFile()): string[] {
  return readStore(target).neverSave.sort((a, b) => a.localeCompare(b))
}

export function isNeverSave(site: string, target = defaultFile()): boolean {
  const clean = normalizeSite(site)
  return Boolean(clean && readStore(target).neverSave.includes(clean))
}

export function addNeverSave(site: string, target = defaultFile()): string[] {
  const clean = normalizeSite(site)
  if (!clean) return listNeverSave(target)
  const store = readStore(target, true)
  if (!store.neverSave.includes(clean)) {
    store.neverSave = [...store.neverSave, clean].sort((a, b) => a.localeCompare(b))
    writeStore(store, target)
  }
  return store.neverSave
}

export function removeNeverSave(site: string, target = defaultFile()): string[] {
  const clean = normalizeSite(site)
  const store = readStore(target, true)
  const next = store.neverSave.filter(s => s !== clean)
  if (next.length !== store.neverSave.length) writeStore({ ...store, neverSave: next }, target)
  return next
}

export function saveLogin(
  input: { id?: unknown; site?: unknown; username?: unknown; password?: unknown },
  target = defaultFile(),
  codec: SecretCodec = defaultCodec
): PublicLogin {
  const site = normalizeSite(String(input.site ?? ''))
  const username = String(input.username ?? '').trim()
  const password = typeof input.password === 'string' ? input.password : ''
  if (!site || !username) throw new Error('a site and a username are required')
  if (!codec.available()) throw new Error('Windows encryption is not available, so the password was not saved')
  const store = readStore(target, true)
  const existing = typeof input.id === 'string'
    ? store.entries.find(e => e.id === input.id)
    : store.entries.find(e => normalizeSite(e.site) === site && e.username.toLowerCase() === username.toLowerCase())
  // A password is required to create; on edit an empty field keeps the stored one.
  if (!existing && !password) throw new Error('a password is required')
  const updated = new Date().toISOString()
  const blob = password ? codec.encrypt(password) : existing!.blob
  const entry: StoredLogin = { id: existing?.id ?? randomUUID(), site, username, updated, blob }
  const entries = existing ? store.entries.map(e => (e.id === entry.id ? entry : e)) : [...store.entries, entry]
  // Explicitly saving a login for a site removes it from the never-save list.
  const neverSave = store.neverSave.filter(s => s !== site)
  writeStore({ entries, neverSave }, target)
  return publicOf(entry)
}

export function removeLogin(id: string, target = defaultFile()): boolean {
  const store = readStore(target, true)
  const next = store.entries.filter(e => e.id !== id)
  if (next.length === store.entries.length) return false
  writeStore({ ...store, entries: next }, target)
  return true
}

/** Main-only classification of a verified sign-in attempt against the encrypted store. Never returns any password. */
export function classifyLoginCandidate(
  site: string,
  username: string,
  password: string,
  target = defaultFile(),
  codec: SecretCodec = defaultCodec
): { kind: 'unchanged' } | { kind: 'update'; id: string; username: string } | { kind: 'save' } {
  const cleanSite = normalizeSite(site)
  const cleanUser = username.trim()
  if (!cleanSite || !password || !codec.available()) return { kind: 'unchanged' }
  const { entries } = readStore(target)
  const sameSite = entries.filter(e => normalizeSite(e.site) === cleanSite)

  // Exact (site, username) match when username is known.
  if (cleanUser) {
    const existing = sameSite.find(e => e.username.toLowerCase() === cleanUser.toLowerCase())
    if (!existing) return { kind: 'save' }
    try {
      return codec.decrypt(existing.blob) === password
        ? { kind: 'unchanged' }
        : { kind: 'update', id: existing.id, username: existing.username }
    } catch {
      return { kind: 'update', id: existing.id, username: existing.username }
    }
  }

  // Password-only flow (e.g. site hid the email): avoid nagging if any saved account on this site already has this exact password.
  for (const existing of sameSite) {
    try {
      if (codec.decrypt(existing.blob) === password) return { kind: 'unchanged' }
    } catch { /* ignore unreadable entry */ }
  }
  if (sameSite.length === 1) return { kind: 'update', id: sameSite[0].id, username: sameSite[0].username }
  return { kind: 'save' }
}

/** Main-only CSV import: parses browser export text, upserts encrypted entries atomically, returns counts only. */
export function importLoginsFromCsvText(
  csvText: string,
  target = defaultFile(),
  codec: SecretCodec = defaultCodec
): Omit<CsvImportSummary, 'canceled' | 'filename'> {
  if (!codec.available()) throw new Error('Windows encryption is not available, so logins were not imported')
  const parsed = parseLoginCsv(csvText)
  const store = readStore(target, true)
  const byKey = new Map<string, StoredLogin>()
  for (const e of store.entries) {
    byKey.set(`${normalizeSite(e.site)}\0${e.username.toLowerCase()}`, e)
  }

  const now = new Date().toISOString()
  let added = 0
  let updated = 0
  let unchanged = 0
  const importedSites = new Set<string>()

  for (const row of parsed.entries) {
    const site = normalizeSite(row.site)
    const key = `${site}\0${row.username.toLowerCase()}`
    importedSites.add(site)
    const existing = byKey.get(key)
    if (existing) {
      let same = false
      try { same = codec.decrypt(existing.blob) === row.password } catch { same = false }
      if (same) {
        unchanged += 1
        continue
      }
      byKey.set(key, { ...existing, site, username: row.username, updated: now, blob: codec.encrypt(row.password) })
      updated += 1
    } else {
      byKey.set(key, { id: randomUUID(), site, username: row.username, updated: now, blob: codec.encrypt(row.password) })
      added += 1
    }
  }

  if (added > 0 || updated > 0) {
    const neverSave = store.neverSave.filter(s => !importedSites.has(s))
    writeStore({ entries: [...byKey.values()], neverSave }, target)
  }

  return { format: parsed.format, added, updated, unchanged, skipped: parsed.skipped, total: parsed.totalRows }
}

/** Opens a native CSV picker in main, reads and encrypts directly in main, and returns counts only (zero passwords cross IPC). */
export async function importLoginsCsvDialog(win: BrowserWindow | null): Promise<CsvImportSummary> {
  if (!win || win.isDestroyed()) return { canceled: true, added: 0, updated: 0, unchanged: 0, skipped: 0, total: 0 }
  const picked = await pickOpen(win, {
    title: 'Import browser passwords (CSV)',
    filters: [{ name: 'CSV files', extensions: ['csv'] }, { name: 'All files', extensions: ['*'] }],
    properties: ['openFile']
  })
  if (picked.canceled || !picked.filePaths[0]) {
    return { canceled: true, added: 0, updated: 0, unchanged: 0, skipped: 0, total: 0 }
  }
  const filePath = picked.filePaths[0]
  const size = statSync(filePath).size
  if (size > MAX_CSV_BYTES) throw new Error('That CSV file is larger than 10 MB.')
  const raw = readFileSync(filePath, 'utf8')
  const stats = importLoginsFromCsvText(raw)
  return { canceled: false, filename: basename(filePath), ...stats }
}

/** The one place a password is decrypted for a page: it goes from here into the page of the site it was saved for, and nowhere else.
 *  The page's own address decides, read at fill time: not what the window last recorded for the tab. */
export async function fillLogin(id: string, page: Electron.WebContents, target = defaultFile(), codec: SecretCodec = defaultCodec): Promise<{ site: string; username: string; user: boolean; passwords: number }> {
  const entry = readStore(target).entries.find(e => e.id === id)
  if (!entry) throw new Error('no such login')
  const url = page.getURL() // read once: the origin the script insists on is the one that was matched
  if (!loginMatches(entry.site, url)) throw new Error(`that login belongs to ${entry.site}, not this page`)
  if (!codec.available()) throw new Error('Windows encryption is not available')
  const result = await page.executeJavaScript(fillLoginScript(entry.username, codec.decrypt(entry.blob), new URL(url).origin))
  if (!result) throw new Error('the page changed before the login was filled')
  return { site: entry.site, username: entry.username, user: Boolean(result?.user), passwords: Number(result?.passwords) || 0 }
}
