import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import type { HostContextMenuPayload } from '../shared/types'
import { isWebUrl, pageMenuModel, type PageMenuPayload, searchUrl, SPELL_SUGGESTIONS } from '../shared/pageMenu'

/**
 * The right-click menu of a canvas browser page (rev 51), main's half.
 *
 * Trust: the window draws the menu and names an action id; everything the action acts on (addresses, link text, the word, the
 * selection, the point of the click) is what MAIN recorded when the page reported the click, never a value the window sends.
 * An action runs only when the menu main recorded for that page
 * contains it (and is enabled), and only for a page that is a `<webview>` guest of the app window.
 */

const MAX_URL = 8192
const MAX_TEXT = 500
const MAX_SELECTION = 200 // what search and the menu label can use; Copy takes the real selection from the page itself

/** What main recorded for the last right-click in each guest page, by contents id. It is exactly what the window was sent. */
const recorded = new Map<number, PageMenuPayload>()
const recordedProfile = new Map<number, 'work' | 'personal'>()
/** The selection as Chromium reported it with the click, longer than the menu needs: "Ask in chat" takes it from here, so a frame's text is whole and no page can answer with another. */
const recordedSelection = new Map<number, string>()

export const forgetPageMenu = (contentsId: number): void => { recorded.delete(contentsId); recordedProfile.delete(contentsId); recordedSelection.delete(contentsId) }
export const clearPageMenus = (): void => { recorded.clear(); recordedProfile.clear(); recordedSelection.clear() }

const url = (raw: unknown) => (isWebUrl(raw) && raw.length <= MAX_URL ? raw : '')
const text = (raw: unknown, max: number) => (typeof raw === 'string' ? raw.slice(0, max) : '')

type Params = Pick<Electron.ContextMenuParams, 'x' | 'y' | 'linkURL' | 'linkText' | 'srcURL' | 'mediaType' | 'selectionText' | 'isEditable' | 'misspelledWord' | 'dictionarySuggestions'> & {
  editFlags: Pick<Electron.EditFlags, 'canCut' | 'canCopy' | 'canPaste' | 'canSelectAll'> & { canDelete?: boolean }
}

/** What the window's own text menu (`SpellMenu`) is told about a right-click in the window or in a file's page. `canCopy` is Chromium's own
 *  answer, false for a password although its dots count as selected: the menu then offers no web search and no note. */
export function hostMenuPayload(params: Pick<Params, 'x' | 'y' | 'selectionText' | 'isEditable' | 'misspelledWord' | 'dictionarySuggestions' | 'editFlags'>): HostContextMenuPayload {
  const hasSpell = Boolean(params.isEditable && params.misspelledWord), f = params.editFlags
  return {
    x: params.x,
    y: params.y,
    word: hasSpell ? params.misspelledWord : '',
    suggestions: hasSpell ? params.dictionarySuggestions.slice(0, 6) : [],
    selectionText: params.selectionText ?? '',
    isEditable: Boolean(params.isEditable),
    editFlags: { canCut: Boolean(f?.canCut), canCopy: Boolean(f?.canCopy), canPaste: Boolean(f?.canPaste), canDelete: Boolean(f?.canDelete), canSelectAll: Boolean(f?.canSelectAll) }
  }
}

type PageMenuPresenter = (host: Pick<WebContents, 'send'>, contents: Pick<WebContents, 'id' | 'navigationHistory'>, payload: PageMenuPayload) => void
let presenter: PageMenuPresenter | null = null
/** Registers a non-focus-stealing popup presenter in live Electron main (keeps Node tests sending `page:menu` directly). */
export const setPageMenuPresenter = (fn: PageMenuPresenter | null): void => { presenter = fn }

/** A right-click in a browser tab: keeps what main needs for the actions and tells the window (or zero-blur popup) to draw the menu at the pointer. */
export function recordPageMenu(win: { webContents: Pick<WebContents, 'send'> }, contents: Pick<WebContents, 'id' | 'navigationHistory'>, params: Params, profile?: 'work' | 'personal'): void {
  const payload: PageMenuPayload = {
    x: params.x,
    y: params.y,
    contentsId: contents.id,
    linkURL: url(params.linkURL),
    linkText: text(params.linkText, MAX_TEXT),
    srcURL: url(params.srcURL),
    mediaType: params.mediaType,
    selectionText: text(params.selectionText, MAX_SELECTION),
    isEditable: params.isEditable === true,
    misspelledWord: params.isEditable ? text(params.misspelledWord, 100) : '',
    suggestions: (params.dictionarySuggestions ?? []).slice(0, SPELL_SUGGESTIONS).map(w => text(w, 100)),
    editFlags: {
      canCut: !!params.editFlags?.canCut,
      canCopy: !!params.editFlags?.canCopy,
      canPaste: !!params.editFlags?.canPaste,
      canSelectAll: !!params.editFlags?.canSelectAll,
      ...(params.editFlags?.canDelete ? { canDelete: true } : {})
    },
    canGoBack: contents.navigationHistory.canGoBack(),
    canGoForward: contents.navigationHistory.canGoForward()
  }
  recorded.set(contents.id, payload)
  recordedSelection.set(contents.id, text(params.selectionText, 8000))
  if (profile === 'personal') recordedProfile.set(contents.id, 'personal')
  else recordedProfile.delete(contents.id)
  if (presenter) presenter(win.webContents, contents, payload)
  else win.webContents.send('page:menu', payload)
}

export type PageMenuAskKind = 'selection' | 'link' | 'image' | 'page'

interface Ctx {
  contents: WebContents
  rec: PageMenuPayload
  index: number
  open(address: string): void
  openWindow(address: string): unknown
  write(value: string): void
  learnWord(target: WebContents, word: string): unknown
  clip(kind: 'selection' | 'link' | 'page'): unknown
  ask(kind: PageMenuAskKind): unknown
}

// The fixed list of actions. A window-sent id that is not a key here is refused.
const ACTIONS: Record<string, (c: Ctx) => unknown> = {
  'spell-replace': c => c.contents.replaceMisspelling(c.rec.suggestions[c.index]),
  'spell-learn': c => c.learnWord(c.contents, c.rec.misspelledWord),
  'link-open': c => c.open(c.rec.linkURL),
  'link-open-window': c => c.openWindow(c.rec.linkURL),
  'link-copy': c => c.write(c.rec.linkURL),
  'link-copy-text': c => c.write(c.rec.linkText.trim()),
  'link-clip': c => c.clip('link'),
  'link-save': c => c.contents.downloadURL(c.rec.linkURL),
  'image-open': c => c.open(c.rec.srcURL),
  'image-save': c => c.contents.downloadURL(c.rec.srcURL),
  // The point the page reported for the click, as it came: for a <webview> guest both the click's point and copyImageAt are in
  // the app window's coordinates (measured 2026-11-30: the page's own coordinates copied nothing, these copied the image).
  'image-copy': c => c.contents.copyImageAt(Math.round(c.rec.x), Math.round(c.rec.y)),
  'image-copy-address': c => c.write(c.rec.srcURL),
  'media-open': c => c.open(c.rec.srcURL),
  'media-save': c => c.contents.downloadURL(c.rec.srcURL),
  'media-copy-address': c => c.write(c.rec.srcURL),
  'selection-copy': c => c.contents.copy(),
  'selection-clip': c => c.clip('selection'),
  'selection-search': c => c.open(searchUrl(c.rec.selectionText)),
  'edit-cut': c => c.contents.cut(),
  'edit-copy': c => c.contents.copy(),
  'edit-paste': c => c.contents.paste(),
  'edit-delete': c => c.contents.delete(),
  'edit-select-all': c => c.contents.selectAll(),
  'page-back': c => c.contents.navigationHistory.goBack(),
  'page-forward': c => c.contents.navigationHistory.goForward(),
  'page-reload': c => c.contents.reload(),
  'page-copy-url': c => c.write(c.contents.getURL()),
  'page-clip': c => c.clip('page'),
  'selection-ask': c => c.ask('selection'),
  'link-ask': c => c.ask('link'),
  'image-ask': c => c.ask('image'),
  'page-ask': c => c.ask('page')
}

const CLIPBOARD_ACTIONS = new Set([
  'link-copy', 'link-copy-text', 'image-copy', 'image-copy-address', 'media-copy-address',
  'selection-copy', 'edit-cut', 'edit-copy', 'page-copy-url'
])

export interface PageMenuClipRequest {
  kind: 'selection' | 'link' | 'page'
  contents: WebContents
  host: WebContents
  selectionFallback: string
  linkURL: string
  linkText: string
  profile: 'work' | 'personal'
}

export interface PageMenuDeps {
  clipboard: { writeText(text: string): unknown }
  learnWord: (target: WebContents, word: string) => unknown
  openWindow?: (address: string, profile?: 'work' | 'personal') => unknown
  onClipboard?: () => void
  onClip?: (req: PageMenuClipRequest) => unknown
  /** "Ask in chat": what was recorded for the click, for the Workstation's message field. */
  onAsk?: (kind: PageMenuAskKind, contents: WebContents, rec: PageMenuPayload) => unknown
}

/** Runs one validated action recorded for `contents`. Used by both `page:menu-action` IPC and the zero-blur popup window. */
export function executePageMenuAction(host: WebContents, contents: WebContents, actionId: unknown, deps: PageMenuDeps): boolean {
  const [name, arg] = typeof actionId === 'string' ? actionId.split(':') : []
  if (!name || !Object.hasOwn(ACTIONS, name)) throw new Error('unknown page menu action')
  const rec = recorded.get(contents.id)
  // Only what the menu main recorded for this page offers (and enables) may run.
  if (!rec || !pageMenuModel(rec).flat().some(item => item.id === actionId && !item.disabled)) return false
  const isPersonal = recordedProfile.get(contents.id) === 'personal'
  const openWin = deps.openWindow ?? (() => false)
  const ok = ACTIONS[name]({
    contents,
    rec,
    index: Number(arg),
    // `always`: the menu says "new tab", so an address that is already open still gets a tab of its own.
    open: address => host.send('browser:open-tab', { url: address, from: contents.id, background: false, always: true, ...(isPersonal ? { profile: 'personal' } : {}) }),
    openWindow: address => (isPersonal ? openWin(address, 'personal') : openWin(address)),
    write: value => { void deps.clipboard.writeText(value) },
    learnWord: deps.learnWord,
    ask: kind => deps.onAsk?.(kind, contents, { ...rec, selectionText: recordedSelection.get(contents.id) ?? rec.selectionText }) ?? false,
    clip: kind => (deps.onClip
      ? deps.onClip({
          kind,
          contents,
          host,
          selectionFallback: kind === 'selection' ? rec.selectionText : '',
          linkURL: rec.linkURL,
          linkText: rec.linkText,
          profile: isPersonal ? 'personal' : 'work'
        })
      : false)
  }) !== false
  if (ok && CLIPBOARD_ACTIONS.has(name)) deps.onClipboard?.()
  return ok
}

/** `page:menu-action` (contentsId, actionId). Refuses any sender but an app window (the Workstation window or a browser window of its
 *  own), any page that is not a guest of the window that asked, and any unknown action. A new tab opens in the window that asked. */
export function registerPageMenuIpc(
  ipcMain: Pick<IpcMain, 'handle'>,
  isHost: (sender: WebContents) => boolean,
  guestPage: (contentsId: unknown, host: WebContents) => WebContents,
  clipboard: { writeText(text: string): unknown },
  learnWord: (target: WebContents, word: string) => unknown,
  /** Opens an address in a browser window of its own; false when no more can be opened. */
  openWindow: (address: string, profile?: 'work' | 'personal') => unknown = () => false,
  onClipboard?: () => void,
  onClip?: (req: PageMenuClipRequest) => unknown,
  onAsk?: PageMenuDeps['onAsk']
): void {
  ipcMain.handle('page:menu-action', (event: IpcMainInvokeEvent, contentsId: unknown, actionId: unknown) => {
    const host = event.sender
    if (!isHost(host)) throw new Error('the page menu is for a workstation window only')
    const contents = guestPage(contentsId, host)
    return executePageMenuAction(host, contents, actionId, { clipboard, learnWord, openWindow, onClipboard, onClip, onAsk })
  })
}
