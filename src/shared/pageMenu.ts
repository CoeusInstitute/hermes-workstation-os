/** The right-click menu of a canvas browser page (rev 51). Pure: main forwards what the click was on, this decides which rows the window draws.
 *  A row carries an action id only; what the action acts on (addresses, the word, the selection) is what main recorded for that page. */

export interface PageMenuPayload {
  x: number
  y: number
  contentsId: number
  linkURL: string
  linkText: string
  srcURL: string
  mediaType: string
  selectionText: string
  isEditable: boolean
  misspelledWord: string
  suggestions: string[]
  editFlags: { canCut: boolean; canCopy: boolean; canPaste: boolean; canSelectAll: boolean; canDelete?: boolean }
  canGoBack: boolean
  canGoForward: boolean
}

export interface PageMenuItem { id: string; label: string; hint?: string; disabled?: boolean }

export const SPELL_SUGGESTIONS = 6
export const SEARCH_QUERY_MAX = 200
const SEARCH_LABEL_MAX = 40

export const isWebUrl = (url: unknown): url is string => typeof url === 'string' && /^https?:\/\//i.test(url)

/** The address a "search the web" row opens: the same engine as the address field of a browser tab. */
export const searchUrl = (selection: string): string => `https://duckduckgo.com/?q=${encodeURIComponent(selection.trim().replace(/\s+/g, ' ').slice(0, SEARCH_QUERY_MAX))}`

export function pageMenuModel(p: PageMenuPayload): PageMenuItem[][] {
  const sections: PageMenuItem[][] = []
  const media = p.mediaType === 'video' || p.mediaType === 'audio' ? p.mediaType : null
  const hasSrc = isWebUrl(p.srcURL)
  const selection = p.selectionText.trim()

  if (p.isEditable && p.misspelledWord) {
    sections.push([
      ...p.suggestions.slice(0, SPELL_SUGGESTIONS).map((word, i) => ({ id: `spell-replace:${i}`, label: word })),
      { id: 'spell-learn', label: `Add \u201c${p.misspelledWord}\u201d to the dictionary` }
    ])
  }
  if (isWebUrl(p.linkURL)) {
    sections.push([
      { id: 'link-open', label: 'Open link in new tab' },
      { id: 'link-open-window', label: 'Open link in new window' },
      { id: 'link-copy', label: 'Copy link address' },
      ...(p.linkText.trim() ? [{ id: 'link-copy-text', label: 'Copy link text' }] : []),
      { id: 'link-clip', label: 'Add link to Notes-Vault' },
      { id: 'link-save', label: 'Save link as...' }
    ])
  }
  if (p.mediaType === 'image') {
    sections.push([
      ...(hasSrc ? [{ id: 'image-open', label: 'Open image in new tab' }, { id: 'image-save', label: 'Save image as...' }] : []),
      { id: 'image-copy', label: 'Copy image' },
      ...(hasSrc ? [{ id: 'image-copy-address', label: 'Copy image address' }] : [])
    ])
  }
  if (media && hasSrc) {
    sections.push([
      { id: 'media-open', label: `Open ${media} in new tab` },
      { id: 'media-save', label: `Save ${media} as...` },
      { id: 'media-copy-address', label: `Copy ${media} address` }
    ])
  }
  if (selection && !p.isEditable) {
    const shown = selection.replace(/\s+/g, ' ')
    sections.push([
      { id: 'selection-copy', label: 'Copy', hint: 'Ctrl+C' },
      { id: 'selection-search', label: `Search the web for \u201c${shown.length > SEARCH_LABEL_MAX ? `${shown.slice(0, SEARCH_LABEL_MAX)}\u2026` : shown}\u201d` },
      { id: 'selection-clip', label: 'Add to Notes-Vault' }
    ])
  }
  if (p.isEditable) {
    const f = p.editFlags
    sections.push([
      { id: 'edit-cut', label: 'Cut', hint: 'Ctrl+X', disabled: !f.canCut },
      { id: 'edit-copy', label: 'Copy', hint: 'Ctrl+C', disabled: !f.canCopy },
      { id: 'edit-paste', label: 'Paste', hint: 'Ctrl+V', disabled: !f.canPaste },
      ...(f.canDelete ? [{ id: 'edit-delete', label: 'Delete', hint: 'Del' }] : []),
      { id: 'edit-select-all', label: 'Select all', hint: 'Ctrl+A', disabled: !f.canSelectAll }
    ])
  }
  if (sections.length === 0) { // spelling only comes with the editable section, so any section above means the click was on something
    sections.push([
      { id: 'page-back', label: 'Back', disabled: !p.canGoBack },
      { id: 'page-forward', label: 'Forward', disabled: !p.canGoForward },
      { id: 'page-reload', label: 'Reload' },
      { id: 'page-copy-url', label: 'Copy page address' },
      { id: 'page-clip', label: 'Add page to Notes-Vault' }
    ])
  }
  // One row, in every page menu: about what was clicked, else the page. What may not be copied (a password) is not asked about.
  const about = selection && (!p.isEditable || p.editFlags.canCopy) ? 'selection' : isWebUrl(p.linkURL) ? 'link' : p.mediaType === 'image' && hasSrc ? 'image' : 'page'
  sections.push([{ id: `${about}-ask`, label: 'Ask in chat' }])
  return sections
}
