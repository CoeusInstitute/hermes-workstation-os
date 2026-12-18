import { readFileSync, realpathSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { type ImportedBookmark, isBookmarkExport, MAX_IMPORTED, parseBookmarksHtml } from '../shared/bookmarksHtml'
import { assertSafeLocalPath } from './files'

/** Another browser's bookmark export, read and parsed here (revision 52): a window gets the list of titles and addresses,
 *  never the file's text. Used by the drawer's Import button (a file the user picks) and by the tab bridge (a file Hermes names). */
export interface BookmarkImport { canceled: boolean; filename?: string; items: ImportedBookmark[] }

const MAX_BYTES = 32 * 1024 * 1024 // an export carries every icon inline; a few megabytes is ordinary

export function readBookmarksFile(path: string): BookmarkImport {
  let text: string
  try {
    const safe = assertSafeLocalPath(path)
    const real = realpathSync(safe)
    if (/^[\\/]{2}/.test(real)) throw new Error('unc')
    const info = statSync(real)
    if (!info.isFile()) throw new Error('not-file')
    if (info.size > MAX_BYTES) throw new Error('large')
    text = readFileSync(real, 'utf8')
  } catch (error) {
    const msg = (error as Error).message
    if (msg === 'large') throw new Error('That bookmarks file is larger than 32 MB.')
    if (msg === 'unc') throw new Error('Only local bookmark export files can be imported.')
    throw new Error(`That file could not be read (${(error as NodeJS.ErrnoException).code ?? 'unknown reason'}).`)
  }
  // A saved web page has links too: only the file a browser exports is taken, so a wrong pick never becomes the user's bookmarks.
  const items = isBookmarkExport(text) ? parseBookmarksHtml(text) : []
  if (!items.some(item => item.kind === 'link')) throw new Error('No bookmarks were found in that file. It has to be the HTML file a browser exports (Edge: Favorites, the three dots, Export favorites).')
  // Never a part of a file: with Replace the rest would be gone without a word.
  if (items.length >= MAX_IMPORTED) throw new Error(`That file holds more than ${MAX_IMPORTED} bookmarks and folders, which is more than is imported at once. Nothing was imported.`)
  return { canceled: false, filename: basename(path), items }
}
