import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FILE_KINDS, type FileTypesState } from '../shared/fileTypes'

/**
 * The Workstation in Windows' "Open with" list and in Settings, Default apps. It is only offered: which program opens a kind of file is
 * kept by Windows and can be chosen by the user alone, there. Everything is written for this user (HKCU), so nothing needs administrator rights.
 */
const REG = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe')
const NAME = 'Hermes Workstation', HOME = 'Software\\HermesWorkstation', CLASSES = 'HKEY_CURRENT_USER\\Software\\Classes'
export const progId = (kind: string): string => `HermesWorkstation.${kind}`
const quote = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

/** The registry file that offers the program at `exe`, or takes the offer back. */
export function regFile(exe: string, on: boolean): string {
  const out = ['Windows Registry Editor Version 5.00', ''], app = `${CLASSES}\\Applications\\${exe.slice(exe.lastIndexOf('\\') + 1)}`
  const key = (path: string, values: Record<string, string> = {}) => out.push(`[${path}]`, ...Object.entries(values).map(([k, v]) => `${k ? quote(k) : '@'}=${quote(v)}`), '')
  const drop = (path: string) => out.push(`[-${path}]`, '')
  const command = `"${exe}" "%1"`, exts = FILE_KINDS.flatMap(k => k.exts.map(ext => ({ ext, id: progId(k.id) })))
  // Taken away first, so what an older version offered and this one does not is gone.
  drop(app); drop(`HKEY_CURRENT_USER\\${HOME}\\Capabilities`)
  for (const k of FILE_KINDS) drop(`${CLASSES}\\${progId(k.id)}`)
  if (!on) {
    for (const { ext, id } of exts) out.push(`[${CLASSES}\\.${ext}\\OpenWithProgids]`, `${quote(id)}=-`, '')
    out.push('[HKEY_CURRENT_USER\\Software\\RegisteredApplications]', `${quote(NAME)}=-`, '')
    return out.join('\r\n')
  }
  key(app, { FriendlyAppName: NAME })
  key(`${app}\\shell\\open\\command`, { '': command })
  key(`${app}\\SupportedTypes`, Object.fromEntries(exts.map(({ ext }) => [`.${ext}`, ''])))
  for (const k of FILE_KINDS) {
    key(`${CLASSES}\\${progId(k.id)}`, { '': k.name, AppUserModelID: 'institute.coeus.hermes-workstation-os' })
    key(`${CLASSES}\\${progId(k.id)}\\DefaultIcon`, { '': `${exe},0` })
    key(`${CLASSES}\\${progId(k.id)}\\shell\\open\\command`, { '': command })
  }
  for (const { ext, id } of exts) key(`${CLASSES}\\.${ext}\\OpenWithProgids`, { [id]: '' })
  key(`HKEY_CURRENT_USER\\${HOME}\\Capabilities`, { ApplicationName: NAME, ApplicationDescription: 'Opens pages, documents, pictures, sound and text in the Workstation\'s canvas.', ApplicationIcon: `${exe},0` })
  key(`HKEY_CURRENT_USER\\${HOME}\\Capabilities\\FileAssociations`, Object.fromEntries(exts.map(({ ext, id }) => [`.${ext}`, id])))
  key('HKEY_CURRENT_USER\\Software\\RegisteredApplications', { [NAME]: `${HOME}\\Capabilities` })
  return out.join('\r\n')
}

const reg = (...args: string[]) => new Promise<string>((done, fail) => { execFile(REG, args, { windowsHide: true, timeout: 15_000, maxBuffer: 4 << 20 }, (error, stdout) => (error ? fail(error) : done(stdout))) })
const read = (path: string, name: string) => reg('query', path, ...(name ? ['/v', name] : ['/ve'])).then(out => /REG_SZ\s+(.*?)\r?\n/.exec(out)?.[1] ?? '', () => '')

async function write(exe: string, on: boolean): Promise<void> {
  const file = join(tmpdir(), `hw-file-types-${process.pid}.reg`)
  await writeFile(file, `\ufeff${regFile(exe, on)}`, 'utf16le')
  try { await reg('import', file) } finally { await unlink(file).catch(() => {}) }
  // Explorer keeps what it read until it is told.
  try {
    const koffi = (await import('koffi')).default
    koffi.load('shell32.dll').func('void __stdcall SHChangeNotify(int32_t, uint32_t, void *, void *)')(0x08000000, 0, null, null)
  } catch { /* it reads them again at the next sign-in */ }
}

const REFUSED = 'HKCU\\Software\\HermesWorkstation'
export async function fileTypes(exe: string, packaged: boolean): Promise<FileTypesState> {
  const on = Boolean(await read('HKCU\\Software\\RegisteredApplications', NAME))
  const own = new Set(FILE_KINDS.map(k => progId(k.id).toLowerCase())), app = `applications\\${exe.slice(exe.lastIndexOf('\\') + 1)}`.toLowerCase()
  const mine = await Promise.all(FILE_KINDS.flatMap(k => k.exts).map(async ext => {
    const id = (await read(`HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.${ext}\\UserChoice`, 'ProgId')).toLowerCase()
    return own.has(id) || id === app ? [ext] : []
  }))
  return { can: packaged, on, mine: mine.flat() }
}
export async function setFileTypes(exe: string, on: boolean): Promise<void> {
  await write(exe, on)
  await reg('add', REFUSED, '/v', 'Offer', '/t', 'REG_SZ', '/d', on ? 'yes' : 'no', '/f')
}
/** At the start of the packaged app: offered once the user has switched it on, and written again when the app moved or the list of kinds changed. */
export async function offerFileTypes(exe: string): Promise<void> {
  // Public build: nothing is written to the registry until the user switches it on in Settings.
  if (await read(REFUSED, 'Offer') !== 'yes') return
  const mark = `${FILE_KINDS.map(k => k.exts.join(',')).join(';')}|${exe}`
  if (await read(REFUSED, 'Offered') === mark) return
  await setFileTypes(exe, true)
  await reg('add', REFUSED, '/v', 'Offered', '/t', 'REG_SZ', '/d', mark, '/f')
}

/** The files and folders among a program's arguments: what Windows hands over when one is opened with the Workstation. Local ones that exist. */
export function handedOver(argv: readonly string[]): Array<{ path: string; dir: boolean }> {
  return argv.slice(1).filter(a => /^[A-Za-z]:[\\/]/.test(a) && !a.includes('\0')).slice(0, 20).flatMap(path => {
    try { const s = statSync(path); return s.isFile() || s.isDirectory() ? [{ path, dir: s.isDirectory() }] : [] } catch { return [] }
  })
}
