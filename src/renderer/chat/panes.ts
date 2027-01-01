import type { GwEvent } from '../../shared/types'
import { pruneTabs } from '../sessions/openTabs'
import type { SessionRow } from '../sessions/groupSessions'
import { useSessions } from '../sessions/useSessions'
import { fileUrlPath, type Tab, useTabs } from '../viewport/useTabs'
import { releaseCompose } from './ChatContext'
import { LIST_LIMIT } from './queue'
import { heldElsewhere } from './remoteFile'
import { cleanUserPrompt } from './transcriptLogic'
import { type ChatStore, createChat, useChat } from './useChat'

/**
 * Conversations beside the one in the right column: each is a `chat` tab of the canvas with a conversation store of its own
 * (`createChat('pane')`), made when its pane is first drawn and let go when its tab closes. A session is open in one place at a
 * time (right column, pane, or the watch list in `sessions/watch.ts`), and its gateway subscription is handed over, never detached.
 */
type ChatTab = Extract<Tab, { kind: 'chat' }>
const stores = new Map<string, ChatStore>() // chat tab id -> its store
const storeListeners = new Set<() => void>()
const notifyStores = () => { for (const fn of storeListeners) fn() }
/** Subscribe to pane store creation/release without polling every gateway token event. */
export const onPaneStoresChange = (fn: () => void): (() => void) => {
  storeListeners.add(fn)
  return () => { storeListeners.delete(fn) }
}
/** Panes opened by a click in this window run: their message field takes the focus when first drawn (a restored one does not). */
export const justOpened = new Set<string>()

export const paneStore = (tabId: string): ChatStore => {
  let store = stores.get(tabId)
  if (!store) {
    store = createChat('pane', child => useTabs.getState().setChatSession(tabId, child))
    stores.set(tabId, store)
    notifyStores()
  }
  return store
}
/** The right column's store and every pane's: what a gateway event, a reconnect or the window closing must reach. */
export const liveStores = (): ChatStore[] => [useChat, ...stores.values()]
export const chatTabFor = (sessionId: string | null): ChatTab | undefined => (sessionId ? useTabs.getState().tabs.find((t): t is ChatTab => t.kind === 'chat' && t.sessionId === sessionId) : undefined)
export const sessionTitle = (rows: SessionRow[], id: string): string => { const row = rows.find(r => r.session_id === id); return cleanUserPrompt(row?.title || row?.preview) || 'Untitled' }

/** Tabs opened via `preview.open` mapped to the session that opened them, so `preview.close` only closes that session's own previews. */
const previewOwners = new Map<string, string>()
const samePath = (a: string, b: string) => a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase()
const previewFilePath = (target: string): string | null => fileUrlPath(target) ?? (/^[A-Za-z]:[\\/]/.test(target) ? target : null)

/** A page or file a session asked to show (`preview.open`). `quiet`: behind the tab in view. */
export function openPreview(url: string, quiet = false, sessionId = ''): void {
  const target = url.trim()
  if (!target) return
  const tabs = useTabs.getState()
  const path = previewFilePath(target)
  // A malformed `file:` URL must never fall through to `<webview>` (trust boundary: bypasses `files.ts` UNC guard).
  if (/^file:/i.test(target) && !path) return
  if (path) {
    if (heldElsewhere(path)) return
    const existed = tabs.tabs.some(t => t.kind === 'file' && samePath(t.path, path))
    tabs.openFile(path, quiet)
    if (!existed) {
      const hit = useTabs.getState().tabs.find(t => t.kind === 'file' && samePath(t.path, path))
      if (hit) previewOwners.set(hit.id, sessionId)
    }
    return
  }
  const existed = tabs.tabs.some(t => t.kind === 'web' && t.url === target)
  const id = tabs.openWeb(target, quiet)
  if (id && !existed) previewOwners.set(id, sessionId)
}

/** Closes preview tab(s) opened by `sessionId` via `preview.open` (`preview.close`): matching `url`, or all of that session's previews when `url` is empty. Dirty file tabs are never closed. */
export function closePreview(url = '', sessionId = ''): void {
  const target = url.trim()
  const path = target ? previewFilePath(target) : null
  if (target && /^file:/i.test(target) && !path) return
  const state = useTabs.getState()
  for (const id of [...previewOwners.keys()]) if (!state.tabs.some(t => t.id === id)) previewOwners.delete(id)
  const victims = state.tabs.filter(t => {
    if (previewOwners.get(t.id) !== sessionId || state.dirty[t.id]) return false
    if (!target) return true
    return path ? t.kind === 'file' && samePath(t.path, path) : t.kind === 'web' && t.url === target
  })
  for (const tab of victims) {
    previewOwners.delete(tab.id)
    useTabs.getState().close(tab.id)
  }
}

/** Every gateway event goes to every live store; each ignores the sessions that are not its own. What a pane's session shows is never put in view. */
export function deliverEvent(ev: GwEvent): void {
  for (const store of liveStores()) store.getState().onEvent(ev)
  if (ev.type === 'preview.open' && typeof ev.payload?.url === 'string' && ev.session_id && ev.session_id !== useChat.getState().sessionId && chatTabFor(ev.session_id)) openPreview(ev.payload.url, true, ev.session_id)
  if (ev.type === 'preview.close' && ev.session_id && ev.session_id !== useChat.getState().sessionId && chatTabFor(ev.session_id)) closePreview(typeof ev.payload?.url === 'string' ? ev.payload.url : '', ev.session_id)
}

/** The sidebar (or a tab strip, a notification) asked for `selected`. When it is open beside, that canvas tab is shown instead and
 *  the right column stays where it was. True when it did. */
export function routeSelection(selected: string | null): boolean {
  const beside = chatTabFor(selected)
  if (!beside) return false
  useTabs.getState().activate(beside.id)
  const back = useChat.getState().sessionId
  if (!chatTabFor(back)) useSessions.getState().select(back) // (a right column that also sits beside would loop: it cannot, one place at a time)
  return true
}

/** Opens the conversation beside the right column. One open there moves: the right column goes to a new conversation (a running turn is handed to the watch list and from there to the pane). */
export function openBeside(id: string): void {
  const found = chatTabFor(id)
  if (found) { useTabs.getState().activate(found.id); return }
  const main = useChat.getState()
  if (main.warm === id) return // not a conversation yet: nothing to show beside
  if (main.sessionId === id) { useSessions.getState().select(null); void useChat.getState().open(null) } // let go first: one place at a time
  const tab = useTabs.getState().openChat(id)
  justOpened.add(tab)
  void paneStore(tab).getState().open(id)
}

/** The pane's conversation goes to the right column and the right column's to the pane. With nothing in the right column the conversation moves there and the tab closes. */
export function swapWithRight(tabId: string): void {
  const tab = useTabs.getState().tabs.find((t): t is ChatTab => t.kind === 'chat' && t.id === tabId)
  if (!tab) return
  const mine = useChat.getState().sessionId
  const sessions = useSessions.getState()
  if (!mine || mine === useChat.getState().warm) useTabs.getState().close(tabId) // the tab's store lets go of its session (to the watch list while it runs)
  else {
    sessions.select(null); void useChat.getState().open(null) // the right column lets go first
    useTabs.getState().setChatSession(tabId, mine)
    void paneStore(tabId).getState().open(mine) // the pane lets go of its own and takes the right column's
  }
  sessions.select(tab.sessionId); void useChat.getState().open(tab.sessionId)
}

/** A closed tab's store is let go: its running turn is handed to the watch list, an idle session's subscription is detached. */
function release(tabId: string): void {
  const store = stores.get(tabId)
  if (!store) return
  stores.delete(tabId)
  notifyStores()
  releaseCompose(store)
  void store.getState().open(null)
}

/** Wires the canvas tabs to the stores: a closed tab lets its store go, and a session the list no longer holds closes its tab quietly. */
export function watchPanes(): () => void {
  let known: ReadonlySet<string> | null = null
  const prune = (state: ReturnType<typeof useSessions.getState>) => {
    if (state.loading || state.error) return
    // A truncated list (or one at its cap) may merely lack an older conversation: it proves nothing is gone, so a tab parked on one stays.
    if (state.truncated || state.rows.length >= LIST_LIMIT) { known = new Set([...(known ?? []), ...state.rows.map(r => r.session_id)]); return }
    const chats = useTabs.getState().tabs.filter((t): t is ChatTab => t.kind === 'chat')
    const keep = pruneTabs(chats.map(t => t.sessionId), new Set(state.rows.map(r => r.session_id)), known)
    for (const tab of chats) if (!keep.includes(tab.sessionId)) useTabs.getState().close(tab.id)
    known = new Set([...(known ?? []), ...state.rows.map(r => r.session_id)])
  }
  const offTabs = useTabs.subscribe(state => { for (const id of [...stores.keys()]) if (!state.tabs.some(t => t.id === id)) release(id) })
  const offRows = useSessions.subscribe((state, before) => { if (state.rows !== before.rows) prune(state) })
  prune(useSessions.getState())
  return () => { offTabs(); offRows() }
}
