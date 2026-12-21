import { create } from 'zustand'

/** Key for a new conversation that has not sent its first message yet (including while `warm` is set). */
export const NEW_SESSION_DRAFT_KEY = '__new__'

/** Canonical draft key for a conversation: its real session id once sent, or NEW_SESSION_DRAFT_KEY while unsent/warm. */
export const draftKeyFor = (sessionId: string | null, warm: string | null): string =>
  sessionId && sessionId !== warm ? sessionId : NEW_SESSION_DRAFT_KEY

export interface DraftSnapshot {
  text: string
  caret: number
}

export interface DraftEditOptions {
  /** Caret position BEFORE this change (used as the restored caret when undoing back to the previous text). */
  prevCaret?: number
  /** When true, always start a distinct undo checkpoint (paste, spell-check, prompt library, dictation, slash/mention, hw:compose). */
  discrete?: boolean
  /** Override timestamp for deterministic tests. */
  now?: number
}

type EditKind = 'insert' | 'delete' | 'other'

interface DraftHistory {
  undo: DraftSnapshot[]
  redo: DraftSnapshot[]
  lastAt: number
  lastKind: EditKind
}

const MAX_UNDO_STEPS = 100
const COALESCE_MS = 650

const classifyEdit = (prev: string, next: string, discrete?: boolean): EditKind => {
  if (discrete) return 'other'
  const diff = next.length - prev.length
  if (diff === 1) return 'insert'
  if (diff === -1) return 'delete'
  return 'other'
}

/** True when a single-char edit crosses a word/line boundary and should open a fresh undo step. */
const crossesWordBoundary = (prev: string, next: string, kind: EditKind): boolean => {
  if (kind === 'insert') {
    const added = next[next.length - 1]
    if (added === '\n') return true
    const before = prev[prev.length - 1]
    // Starting a new word right after trailing whitespace gives clean word-by-word Ctrl+Z steps.
    if (before && /\s/.test(before) && added && !/\s/.test(added)) return true
  }
  return false
}

const EMPTY_HISTORY: DraftHistory = { undo: [], redo: [], lastAt: 0, lastKind: 'other' }

interface DraftStore {
  /** In-memory unsent composer text per conversation key (RAM only, never persisted to disk/localStorage). */
  drafts: Record<string, string>
  /** In-memory per-conversation undo/redo stacks (RAM only; kept even when text is temporarily emptied via Backspace so Ctrl+Z rescues it). */
  history: Record<string, DraftHistory>
  setDraft(key: string, text: string, opts?: DraftEditOptions): void
  undoDraft(key: string, currentCaret?: number): DraftSnapshot | null
  redoDraft(key: string, currentCaret?: number): DraftSnapshot | null
  clearDraft(key: string): void
  /** Moves an unsent draft and its undo history when a new/warm session graduates to a real session id mid-send. */
  migrateDraft(fromKey: string, toKey: string): void
}

export const useDrafts = create<DraftStore>((set, get) => ({
  drafts: {},
  history: {},
  setDraft: (key, text, opts) => set(state => {
    const current = state.drafts[key] ?? ''
    if (current === text) return state
    const now = opts?.now ?? Date.now()
    const kind = classifyEdit(current, text, opts?.discrete)
    const existing = state.history[key] ?? EMPTY_HISTORY
    const shouldPush =
      existing.undo.length === 0 ||
      opts?.discrete === true ||
      kind === 'other' ||
      kind !== existing.lastKind ||
      now - existing.lastAt > COALESCE_MS ||
      crossesWordBoundary(current, text, kind)
    const prevCaret = Math.max(0, Math.min(opts?.prevCaret ?? current.length, current.length))
    const nextUndo = shouldPush
      ? [...existing.undo, { text: current, caret: prevCaret }].slice(-MAX_UNDO_STEPS)
      : existing.undo
    const nextHistory: Record<string, DraftHistory> = {
      ...state.history,
      [key]: { undo: nextUndo, redo: [], lastAt: now, lastKind: kind }
    }
    if (!text) {
      if (!(key in state.drafts)) return { history: nextHistory }
      const { [key]: _gone, ...drafts } = state.drafts
      return { drafts, history: nextHistory }
    }
    return { drafts: { ...state.drafts, [key]: text }, history: nextHistory }
  }),
  undoDraft: (key, currentCaret) => {
    const state = get()
    const hist = state.history[key]
    if (!hist || hist.undo.length === 0) return null
    const current = state.drafts[key] ?? ''
    const target = hist.undo[hist.undo.length - 1]
    const nextUndo = hist.undo.slice(0, -1)
    const clampedCaret = Math.max(0, Math.min(currentCaret ?? current.length, current.length))
    const nextRedo = [...hist.redo, { text: current, caret: clampedCaret }].slice(-MAX_UNDO_STEPS)
    const nextDrafts = { ...state.drafts }
    if (target.text) nextDrafts[key] = target.text
    else delete nextDrafts[key]
    set({
      drafts: nextDrafts,
      history: {
        ...state.history,
        [key]: { undo: nextUndo, redo: nextRedo, lastAt: 0, lastKind: 'other' }
      }
    })
    return target
  },
  redoDraft: (key, currentCaret) => {
    const state = get()
    const hist = state.history[key]
    if (!hist || hist.redo.length === 0) return null
    const current = state.drafts[key] ?? ''
    const target = hist.redo[hist.redo.length - 1]
    const nextRedo = hist.redo.slice(0, -1)
    const clampedCaret = Math.max(0, Math.min(currentCaret ?? current.length, current.length))
    const nextUndo = [...hist.undo, { text: current, caret: clampedCaret }].slice(-MAX_UNDO_STEPS)
    const nextDrafts = { ...state.drafts }
    if (target.text) nextDrafts[key] = target.text
    else delete nextDrafts[key]
    set({
      drafts: nextDrafts,
      history: {
        ...state.history,
        [key]: { undo: nextUndo, redo: nextRedo, lastAt: 0, lastKind: 'other' }
      }
    })
    return target
  },
  clearDraft: key => set(state => {
    if (!(key in state.drafts) && !(key in state.history)) return state
    const { [key]: _gone, ...drafts } = state.drafts
    const { [key]: _goneHist, ...history } = state.history
    return { drafts, history }
  }),
  migrateDraft: (fromKey, toKey) => set(state => {
    if (fromKey === toKey) return state
    const text = state.drafts[fromKey]
    const hist = state.history[fromKey]
    if (!text && !hist) return state
    const { [fromKey]: _moved, ...restDrafts } = state.drafts
    const { [fromKey]: _movedHist, ...restHist } = state.history
    // Preserve anything already typed under `toKey` if present.
    return {
      drafts: text ? { ...restDrafts, [toKey]: restDrafts[toKey] ? restDrafts[toKey] : text } : restDrafts,
      history: hist && !restDrafts[toKey] ? { ...restHist, [toKey]: hist } : restHist
    }
  })
}))

/** Test helper: clears all in-memory composer drafts and undo histories. */
export function resetDrafts(): void {
  useDrafts.setState({ drafts: {}, history: {} })
}
