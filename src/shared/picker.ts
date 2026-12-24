/** A file or folder asked of the user in the Workstation's own explorer, instead of Windows' Open and Save windows. */

export interface PickFilter { name: string; extensions: string[] } // lower case, no dot; '*' is everything
export interface PickAsk {
  id: string
  mode: 'open' | 'save' | 'folder'
  multi: boolean
  title: string
  /** Where to start; '' is where the user last picked, and then `fallback` (Downloads). */
  dir: string
  fallback: string
  name: string // save: the file name offered
  filters: PickFilter[]
  site: string // the site the files go to, '' when the Workstation itself asks
  away: boolean // asked from another window than the Workstation's: the picker comes up in a window of its own
  quiet: boolean // asked by a page the user is not at: it must not take the keyboard
}
/** `windows`: the user wants Windows' own window for this one. null: cancelled. */
export type PickAnswer = { paths: string[]; replace?: boolean } | { windows: true } | null
export type PickReply = { ok: true } | { error: string } | { replace: true }

export const matches = (name: string, extensions: string[]): boolean => extensions.some(x => x === '*' || name.toLowerCase().endsWith(`.${x}`))

/** As Windows' Save window does: a name typed without an ending gets the chosen kind's. */
export const withEnding = (name: string, filter?: PickFilter): string =>
  filter && filter.extensions[0] !== '*' && !/\.[A-Za-z0-9]{1,8}$/.test(name) ? `${name}.${filter.extensions[0]}` : name

/** Choosing another file type renames the ending, as Windows' Save window does; a name with no listed ending is left alone. */
export function retype(name: string, to: PickFilter | undefined, all: PickFilter[]): string {
  if (!to || to.extensions[0] === '*') return name
  const ends = (x: string) => name.toLowerCase().endsWith(`.${x}`)
  if (to.extensions.some(ends)) return name
  const old = all.flatMap(f => f.extensions).filter(x => x !== '*' && ends(x)).sort((a, b) => b.length - a.length)[0]
  return old ? `${name.slice(0, -old.length)}${to.extensions[0]}` : name
}

export function badName(name: string): string {
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f<>:"/\\|?*]/.test(name)) return 'A file name cannot contain \\ / : * ? " < > |'
  if (/[ .]$/.test(name)) return 'A file name cannot end in a space or a dot'
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name)) return 'Windows keeps that name for itself'
  return ''
}

const KINDS: Record<string, string> = {
  'image/*': 'png jpg jpeg gif webp bmp svg avif heic tif tiff ico', 'video/*': 'mp4 mov webm mkv avi m4v wmv', 'audio/*': 'mp3 wav m4a flac ogg aac wma opus',
  'text/*': 'txt csv md html htm css js json xml log', 'text/plain': 'txt', 'text/csv': 'csv', 'text/html': 'html htm', 'text/markdown': 'md', 'text/calendar': 'ics', 'text/vcard': 'vcf',
  'application/pdf': 'pdf', 'application/json': 'json', 'application/zip': 'zip', 'application/x-zip-compressed': 'zip', 'application/xml': 'xml',
  'application/msword': 'doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'image/png': 'png', 'image/jpeg': 'jpg jpeg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/heic': 'heic',
  'video/mp4': 'mp4 m4v', 'video/quicktime': 'mov', 'video/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/mp4': 'm4a'
}
/** The `accept` of an upload field. One kind that is not known means no filter at all: hiding the file the user wants is worse than showing more. */
export function acceptFilters(accept: string): PickFilter[] {
  const found: string[] = []
  for (const part of accept.toLowerCase().split(',').map(p => p.trim()).filter(Boolean)) {
    const ext = /^\.([a-z0-9.+_-]{1,20})$/.exec(part)?.[1] ?? KINDS[part]
    if (!ext) return []
    found.push(...ext.split(' '))
  }
  return found.length ? [{ name: 'Accepted files', extensions: [...new Set(found)] }] : []
}
