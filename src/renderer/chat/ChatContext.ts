import { createContext, useContext } from 'react'
import { type ChatStore, useChat } from './useChat'

/** The conversation a component draws. The right column's own is the default; a pane of the canvas provides its own store. */
const ChatContext = createContext<ChatStore>(useChat)
export const ChatProvider = ChatContext.Provider
/** Read once at the top of a component that draws a conversation: `const useChat = useChatStore()` shadows the import. */
export const useChatStore = (): ChatStore => useContext(ChatContext)

// The message field that last had focus is where `hw:compose` (the palette, the Project tab's Add to chat) and the Stream Deck go.
let composing: ChatStore = useChat
const focusListeners = new Set<() => void>()
const notifyFocus = () => { for (const fn of focusListeners) fn() }
export const focusedCompose = (): ChatStore => composing
export const onFocusCompose = (fn: () => void): (() => void) => { focusListeners.add(fn); return () => { focusListeners.delete(fn) } }
export const focusCompose = (store: ChatStore): void => { if (composing !== store) { composing = store; notifyFocus() } }
export const composesInto = (store: ChatStore): boolean => composing === store
/** A pane went away or out of sight: the right column's field is the default again. */
export const releaseCompose = (store: ChatStore): void => { if (composing === store) { composing = useChat; notifyFocus() } }
