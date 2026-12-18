import { hostOf, isPublicMultiTenant } from './loginFill'

/**
 * Pure RFC-4180 CSV parser for browser and password-manager login exports.
 *
 * Supports Chrome, Microsoft Edge, Brave, Opera, Vivaldi, Firefox, Safari/Apple Passwords,
 * Bitwarden, 1Password, KeePass, and Dashlane exports. Runs exclusively in main so exported
 * plaintext passwords never cross IPC into the renderer.
 */

export const MAX_CSV_BYTES = 10 * 1024 * 1024
export const MAX_CSV_ROWS = 10_000

export interface CsvLoginEntry {
  site: string
  username: string
  password: string
}

export interface CsvParseResult {
  entries: CsvLoginEntry[]
  skipped: number
  totalRows: number
  format: string
}

const URL_HEADERS = ['url', 'login_uri', 'website', 'origin', 'formactionorigin', 'site', 'domain', 'web address', 'hostname', 'address']
const USER_HEADERS = ['username', 'login_username', 'user', 'email', 'login', 'account', 'user name', 'userid', 'login_user']
const PASS_HEADERS = ['password', 'login_password', 'pass', 'pwd', 'secret']

/** RFC-4180 CSV tokenizer handling UTF-8 BOM, CRLF/LF, quoted commas, escaped `""`, and embedded newlines. */
export function parseCsvRows(raw: string): string[][] {
  const text = raw.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
      continue
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1
      row.push(field)
      field = ''
      if (row.some(cell => cell.trim() !== '')) rows.push(row)
      row = []
      if (rows.length > MAX_CSV_ROWS + 1) break
    } else {
      field += ch
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    if (row.some(cell => cell.trim() !== '')) rows.push(row)
  }
  return rows
}

function normalizeImportSite(raw: string): string {
  const value = raw.trim()
  if (!value) return ''
  // Ignore non-web schemes such as android://, chrome://, moz-extension://, file://.
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^https?:/i.test(value)) return ''
  const withScheme = /^https?:/i.test(value) ? value : `https://${value}`
  try {
    const u = new URL(withScheme)
    const host = hostOf(u.href)
    if (!host) return ''
    if (u.protocol === 'http:' && host !== 'localhost' && host !== '127.0.0.1') {
      // Many browser exports store `http://example.com` for sites now served over HTTPS; keep the host so loginMatches allows HTTPS.
    }
    if (isPublicMultiTenant(host)) return ''
    if (!host.includes('.') && host !== 'localhost') return ''
    return host
  } catch {
    return ''
  }
}

function findColumn(headers: string[], candidates: readonly string[]): number {
  for (const name of candidates) {
    const idx = headers.indexOf(name)
    if (idx >= 0) return idx
  }
  return -1
}

function detectFormat(headers: string[]): string {
  if (headers.includes('login_uri') && headers.includes('login_password')) return 'Bitwarden'
  if (headers.includes('httprealm') || headers.includes('timepasswordchanged')) return 'Firefox'
  if (headers.includes('otpauth') && headers.includes('title')) return 'Safari'
  if (headers.includes('name') && headers.includes('url') && headers.includes('username') && headers.includes('password')) return 'Chrome / Edge'
  return 'CSV'
}

export function parseLoginCsv(raw: string): CsvParseResult {
  const rows = parseCsvRows(raw)
  if (rows.length < 2) {
    throw new Error('The CSV file has no login rows to import.')
  }
  const headers = rows[0].map(h => h.trim().toLowerCase())
  const urlCol = findColumn(headers, URL_HEADERS)
  const userCol = findColumn(headers, USER_HEADERS)
  const passCol = findColumn(headers, PASS_HEADERS)
  if (urlCol < 0 || userCol < 0 || passCol < 0) {
    throw new Error('Could not find URL, username, and password columns. Export passwords as CSV from Chrome, Edge, Firefox, Safari, or Bitwarden.')
  }

  const format = detectFormat(headers)
  const dedup = new Map<string, CsvLoginEntry>()
  let skipped = 0
  const dataRows = rows.slice(1, MAX_CSV_ROWS + 1)

  for (const r of dataRows) {
    const rawUrl = (r[urlCol] ?? '').trim()
    const username = (r[userCol] ?? '').trim()
    const password = r[passCol] ?? ''
    // Bitwarden can list multiple URIs separated by newline or comma inside `login_uri`; use the first valid web URL.
    const candidates = rawUrl.split(/[\r\n,]+/).map(s => s.trim()).filter(Boolean)
    const site = candidates.map(normalizeImportSite).find(Boolean) ?? ''
    if (!site || !username || !password) {
      skipped += 1
      continue
    }
    const key = `${site.toLowerCase()}\0${username.toLowerCase()}`
    dedup.set(key, { site, username, password })
  }

  return { entries: [...dedup.values()], skipped, totalRows: dataRows.length, format }
}
