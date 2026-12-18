import type { WebviewTag } from 'electron'
import { scriptRefusal } from '../../shared/canvasPilot'

/**
 * Shared C1 trust boundary per tab: a page that the tab bridge scripted never takes a saved login,
 * and a page that took a saved login never takes bridge scripting until `did-navigate` replaces the document.
 * Kept DOM-free so Node tests importing `BrowserTab` never pull terminal/appearance modules.
 */
export interface PageMarks {
  view: WebviewTag
  scripted?: boolean
  filled?: boolean
}

const pageMarks = new WeakMap<WebviewTag, PageMarks>()

export function marksFor(_tabId: string, view: WebviewTag): PageMarks {
  const have = pageMarks.get(view)
  if (have) return have
  const fresh: PageMarks = { view }
  pageMarks.set(view, fresh)
  const gone = () => {
    view.removeEventListener('did-navigate', gone)
    if (pageMarks.get(view) === fresh) pageMarks.delete(view)
  }
  view.addEventListener('did-navigate', gone)
  return fresh
}

export async function guardLoginFill<T>(tabId: string, view: WebviewTag, run: () => Promise<T>): Promise<T> {
  const marks = marksFor(tabId, view)
  const why = scriptRefusal('loginFill', marks)
  if (why) throw new Error(why)
  const had = marks.filled
  marks.filled = true
  try { return await run() } catch (e) { marks.filled = had; throw e }
}
