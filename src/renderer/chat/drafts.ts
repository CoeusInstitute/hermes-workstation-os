import { create } from 'zustand'

/** Key for a new conversation that has not sent its first message yet (including while `warm` is set). */
export const NEW_SESSION_DRAFT_KEY = '__new__'

/** Canonical draft key for a conversation: its real session id once sent, or NEW_SESSION_DRAFT_KEY while unsent/warm. */
export const draftKeyFor = (sessionId: string | null, warm: string | null): string =>
  sessionId && sessionId !== warm ? sessionId : NEW_SESSION_DRAFT_KEY

interface DraftStore {
  /** In-memory unsent composer text per conversation key (RAM only, never persisted to disk/localStorage). */
  drafts: Record<string, string>
  setDraft(key: string, text: string): void
  clearDraft(key: string): void
  /** Moves an unsent draft when a new/warm session graduates to a real session id mid-send. */
  migrateDraft(fromKey: string, toKey: string): void
}

export const useDrafts = create<DraftStore>(set => ({
  drafts: {},
  setDraft: (key, text) => set(state => {
    const current = state.drafts[key] ?? ''
    if (current === text) return state
    if (!text) {
      if (!(key in state.drafts)) return state
      const { [key]: _gone, ...drafts } = state.drafts
      return { drafts }
    }
    return { drafts: { ...state.drafts, [key]: text } }
  }),
  clearDraft: key => set(state => {
    if (!(key in state.drafts)) return state
    const { [key]: _gone, ...drafts } = state.drafts
    return { drafts }
  }),
  migrateDraft: (fromKey, toKey) => set(state => {
    if (fromKey === toKey) return state
    const text = state.drafts[fromKey]
    if (!text) return state
    const { [fromKey]: _moved, ...rest } = state.drafts
    // Preserve anything already typed under `toKey` if present.
    return { drafts: { ...rest, [toKey]: rest[toKey] ? rest[toKey] : text } }
  })
}))

/** Test helper: clears all in-memory composer drafts. */
export function resetDrafts(): void {
  useDrafts.setState({ drafts: {} })
}
