import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { hermesHome } from './attach'

const MAX_BYTES = 5 * 1024 * 1024
/** A file's line endings as it was read: one for the whole file, or each line's own when the file mixes them. */
export type Eol = '\n' | '\r\n' | { lines: string[]; ends: string[]; main: '\n' | '\r\n' }
interface OpenedMeta { mtimeMs: number; eol: Eol; bom: boolean }
const opened = new Map<string, OpenedMeta>() // normalized path -> mtimeMs + original line endings and byte order mark

/** The text as the editor gets it (every line break a plain \n) and what is needed to write the breaks back as they were. */
export function splitEol(text: string): { text: string; eol: Eol } {
  const crlf = (text.match(/\r\n/g) ?? []).length
  if (!crlf) return { text, eol: '\n' }
  const plain = text.replace(/\r\n/g, '\n')
  const lf = (text.match(/\n/g) ?? []).length - crlf
  if (!lf) return { text: plain, eol: '\r\n' }
  return { text: plain, eol: { lines: plain.split('\n'), ends: text.match(/\r?\n/g) ?? [], main: crlf >= lf ? '\r\n' : '\n' } }
}

/** The edited text with the file's own line endings. In a file that mixes them every line that is still there keeps
 *  its own (lines are matched to the original ones in order), and a new or changed line takes the commoner one, so
 *  saving never rewrites a line that was not touched.
 *  shortcut: an edit that leaves more than 2,000,000 line pairs to compare between its first and last changed line
 *  gives that stretch the commoner ending; raise the limit or use a linear diff if such a file turns up. */
export function joinEol(text: string, eol: Eol): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  if (typeof eol === 'string') return lines.join(eol)
  const m = lines.length - 1
  const n = eol.ends.length
  const ends: string[] = new Array(m).fill(eol.main)
  let head = 0
  while (head < m && head < n && lines[head] === eol.lines[head]) { ends[head] = eol.ends[head]; head += 1 }
  let tail = 0
  while (m - tail - 1 >= head && n - tail - 1 >= head && lines[m - tail - 1] === eol.lines[n - tail - 1]) { ends[m - tail - 1] = eol.ends[n - tail - 1]; tail += 1 }
  // Between the first and the last change: the longest run of lines both versions share, in order.
  const a = lines.slice(head, m - tail)
  const b = eol.lines.slice(head, n - tail)
  if (a.length && b.length && a.length * b.length <= 2_000_000) {
    const width = b.length + 1
    const run = new Uint32Array((a.length + 1) * width)
    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) {
        run[i * width + j] = a[i] === b[j] ? run[(i + 1) * width + j + 1] + 1 : Math.max(run[(i + 1) * width + j], run[i * width + j + 1])
      }
    }
    for (let i = 0, j = 0; i < a.length && j < b.length;) {
      if (a[i] === b[j]) { ends[head + i] = eol.ends[head + j]; i += 1; j += 1 }
      else if (run[(i + 1) * width + j] >= run[i * width + j + 1]) i += 1
      else j += 1
    }
  }
  return lines.map((line, i) => line + (ends[i] ?? '')).join('')
}

const keyFor = (path: string): string => (process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path))

/** Shared local-path trust boundary (A8): rejects relative paths and UNC/network shares with either `\\` or `//` before AND after resolve(). */
export function assertSafeLocalPath(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('Only absolute local paths can be opened')
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('\0')) throw new Error('Only absolute local paths can be opened')
  if (/^[\\/]{2}/.test(trimmed) || !isAbsolute(trimmed)) throw new Error('Only absolute local paths can be opened')
  const full = resolve(trimmed)
  if (/^[\\/]{2}/.test(full)) throw new Error('Only absolute local paths can be opened')
  return full
}

/** Every folder that counts as Hermes's own: the active home, the Hermes root above it when the home is a named profile
 *  (`<root>\profiles\<name>` holds hermes-agent, the default config.yaml and .env), and %LOCALAPPDATA%\hermes. */
export function hermesHomes(): string[] {
  const home = hermesHome()
  const root = /^(.+)[\\/]profiles[\\/][^\\/]+[\\/]*$/i.exec(home)?.[1]
  return [home, ...(root ? [root] : []), ...(process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'hermes')] : [])]
}

/** Hard rule 1 (A17): files inside Hermes's home directory may be inspected read-only, never overwritten by the editor. */
export function isInsideHermesHome(path: string): boolean {
  // Walk up to the nearest existing ancestor when the leaf does not exist yet so a directory junction into Hermes home cannot bypass write protection.
  const real = (p: string): string => {
    try { return realpathSync.native(p) } catch { /* climb to nearest existing ancestor */ }
    const tail: string[] = []
    let cur = resolve(p)
    for (;;) {
      const parent = dirname(cur)
      if (parent === cur) return p
      tail.unshift(cur.slice(parent.length).replace(/^[\\/]+/, ''))
      cur = parent
      try { return join(realpathSync.native(cur), ...tail) } catch { /* continue climbing */ }
    }
  }
  const target = keyFor(real(path))
  return hermesHomes().some(h => {
    const home = keyFor(real(h)).replace(/[\\/]+$/, '')
    return target === home || target.startsWith(`${home}\\`) || target.startsWith(`${home}/`)
  })
}

/** Sniffs the first 4 KB for NUL bytes so unknown-extension binaries route to NoViewer instead of garbled UTF-8. */
export function looksBinary(buf: Buffer): boolean {
  const len = Math.min(buf.length, 4096)
  for (let i = 0; i < len; i += 1) if (buf[i] === 0) return true
  return false
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true })

export async function readForEdit(path: string): Promise<{ text: string; mtimeMs: number; readOnly?: boolean; why?: string }> {
  const full = assertSafeLocalPath(path)
  const real = await realpath(full)
  if (/^[\\/]{2}/.test(real)) throw new Error('Only absolute local paths can be opened')
  const info = await stat(real)
  if (!info.isFile()) throw new Error('Not a file')
  if (info.size > MAX_BYTES) throw new Error(`File is larger than 5 MB (${info.size} bytes)`)
  const raw = await readFile(real)
  if (looksBinary(raw)) throw new Error('This file looks like binary data, not plain text.')
  let text: string
  try {
    text = strictUtf8.decode(raw)
  } catch {
    throw new Error('This file is not valid UTF-8 text and cannot be edited here without corrupting its encoding.')
  }
  // The decoder drops a byte order mark, and some readers of a CSV or a .ps1 need it back: remember it for the save.
  const bom = raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf
  const split = splitEol(text)
  const readOnly = isInsideHermesHome(real)
  // A file that does not come back byte for byte (`\r\r\n` from a text-mode write, a stray `\r`) is never saved by the editor.
  const why = joinEol(split.text, split.eol) === text ? '' : 'This file mixes line endings in a way the editor cannot write back unchanged, so it is read-only here. Change it with Hermes or another editor.'
  if (!readOnly && !why) opened.set(keyFor(full), { mtimeMs: info.mtimeMs, eol: split.eol, bom })
  else opened.delete(keyFor(full)) // an earlier read of the same file must not leave a save open
  return { text: split.text, mtimeMs: info.mtimeMs, ...(readOnly || why ? { readOnly: true } : {}), ...(why && !readOnly ? { why } : {}) }
}

/** Writes only a file this window read (never under Hermes's home), with the line endings and byte order mark it had, checking disk mtime.
 *  `base` is the mtime the calling editor itself loaded: the last read of the file may have been another viewer's, of a newer version. */
export async function writeEdited(path: string, text: string, force = false, base?: number): Promise<{ mtimeMs: number }> {
  const full = assertSafeLocalPath(path)
  if (isInsideHermesHome(full)) throw new Error('Hermes-managed files are read-only in this editor. Change them through Settings or Hermes itself.')
  const key = keyFor(full)
  const known = opened.get(key)
  if (known === undefined) throw new Error('This file was not opened in this window')
  // Resolve existing symlinks so writes never follow a link onto a UNC share or clobber the symlink itself.
  let dest = full
  const current = await realpath(full).then(
    async r => {
      if (/^[\\/]{2}/.test(r)) throw new Error('Only absolute local paths can be opened')
      if (isInsideHermesHome(r)) throw new Error('Hermes-managed files are read-only in this editor. Change them through Settings or Hermes itself.')
      dest = r
      return (await stat(r)).mtimeMs
    },
    (e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e }
  )
  if (!force && current !== (base ?? known.mtimeMs)) throw Object.assign(new Error('The file changed on disk'), { code: 'CHANGED_ON_DISK' })
  const body = joinEol(text, known.eol)
  const temp = join(dirname(dest), `.${randomUUID()}.tmp`)
  try {
    await writeFile(temp, (known.bom ? '\uFEFF' : '') + body, 'utf8')
    await rename(temp, dest)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
  const mtimeMs = (await stat(dest)).mtimeMs
  opened.set(key, { mtimeMs, eol: splitEol(body).eol, bom: known.bom })
  return { mtimeMs }
}
