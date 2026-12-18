/**
 * A browser's bookmark export read into a list (revision 52). Edge, Chrome, Brave, Firefox and Safari all write the same
 * "Netscape bookmark file": one `<DT><H3>` per folder, followed by a `<DL>` that holds what is in it, and one `<DT><A HREF>`
 * per link. Shared by main (which reads the file, so no window ever holds its text) and the tests.
 *
 * - The list is in file order. `parent` is the place in the list of the folder an entry sits in, -1 for the top level.
 * - What the other browser showed on its bookmarks bar becomes the top level here: the Workstation's bar shows the top level.
 * - Only http and https links are kept (a `javascript:` or `edge:` bookmark is not a page the canvas opens).
 * - The icons in the file are left out: a tab's icon comes from its site.
 */
export interface ImportedBookmark { kind: 'folder' | 'link'; title: string; url?: string; parent: number }

/** More than a person keeps. Reading stops here, and main refuses a file that reaches it rather than import a part of it. */
export const MAX_IMPORTED = 5000
const MAX_TITLE = 300
const MAX_URL = 8192
const MAX_TEXT_SPAN = 2000

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
/** A title as text: tags dropped, character references read, white space folded. */
const plain = (raw: string): string => raw
  .replace(/<[^>]*>/g, '')
  .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, code: string) => {
    if (code[0] !== '#') return ENTITY[code.toLowerCase()] ?? whole
    const point = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : whole
  })
  .replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE)

const attribute = (attributes: string, name: string): string | undefined => new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i').exec(attributes)?.[1]

/** The address of a link as a tab may open it, or null. The file writes `&` both bare and as `&amp;`. */
function address(raw: string | undefined): string | null {
  if (!raw || raw.length > MAX_URL) return null
  const text = raw.replace(/&amp;/gi, '&').trim()
  try { return ['http:', 'https:'].includes(new URL(text).protocol) ? text : null } catch { return null }
}

const BAR = -2 // on the stack of open lists: the other browser's bar, whose entries go to the top level
const ROOT = -1 // the file's outermost list, or a list that belongs to no folder

/** True for the file a browser exports: it says so in its first lines. A saved web page has links too and is not one. */
export const isBookmarkExport = (html: string): boolean => /NETSCAPE-Bookmark-file/i.test(html.slice(0, 4096))

export function parseBookmarksHtml(html: string): ImportedBookmark[] {
  const out: ImportedBookmark[] = []
  // The lists that are open, innermost last: each is the folder it belongs to (its place in `out`), BAR or ROOT.
  const open: number[] = []
  // A folder's name is followed by its list. Until that list opens, the folder holds nothing: an exporter that writes a
  // folder without a list must not take the entries after it.
  let named: number | null = null
  const parent = () => { const top = open[open.length - 1]; return top === undefined || top < 0 ? -1 : top }
  // The file is walked once, tag by tag: a folder's name, a link, the start of a list or its end; the rest (the header, <DT>,
  // <p>) carries nothing. Nothing is searched for twice, so a file with tags that never close costs no more than a good one.
  const tag = /<(H3|A)\b|<DL\b|<\/DL>/gi
  // Where a name or a link text stops: at its own end tag, or at the next folder, link or list when the end tag is missing.
  const stop = /<\/(?:H3|A)>|<(?:H3|A|DL)\b|<\/DL>/i
  for (let hit = tag.exec(html); hit && out.length < MAX_IMPORTED; hit = tag.exec(html)) {
    if (!hit[1]) {
      if (hit[0].startsWith('</')) open.pop() // an end without a start finds nothing open
      else open.push(named ?? ROOT)
      named = null
      continue
    }
    const gt = html.indexOf('>', tag.lastIndex)
    if (gt < 0) break // the tag never ends: nothing after it can be read
    const attributes = html.slice(tag.lastIndex, gt)
    // A name or a link text is short. Past this window it is taken as missing, and reading goes on right after the tag.
    const after = html.slice(gt + 1, gt + 1 + MAX_TEXT_SPAN)
    const end = stop.exec(after)
    const text = end ? plain(after.slice(0, end.index)) : ''
    const ownEnd = end !== null && /^<\/(?:H3|A)>$/i.test(end[0])
    tag.lastIndex = gt + 1 + (end ? end.index + (ownEnd ? end[0].length : 0) : 0) // its own end tag is passed over; a folder, link or list is read next
    if (hit[1].toUpperCase() === 'H3') {
      // The first bar folder met at the top is the bar; another one (a merged export) is a folder like any other.
      if (/\bPERSONAL_TOOLBAR_FOLDER\s*=\s*"true"/i.test(attributes) && !open.includes(BAR) && parent() === -1) { named = BAR; continue }
      out.push({ kind: 'folder', title: text || 'Folder', parent: parent() })
      named = out.length - 1
    } else {
      named = null
      const url = address(attribute(attributes, 'HREF'))
      if (url) out.push({ kind: 'link', title: text || url, url, parent: parent() })
    }
  }
  return out
}

/** How many links and folders a list holds, for the line that says what was read. */
export const countImported = (items: readonly ImportedBookmark[]): { links: number; folders: number } => ({
  links: items.filter(item => item.kind === 'link').length,
  folders: items.filter(item => item.kind === 'folder').length
})
