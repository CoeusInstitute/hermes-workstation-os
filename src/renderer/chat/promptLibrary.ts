import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

export interface SavedPrompt {
  id: string
  title: string
  text: string
  tags?: string[]
  pinned?: boolean
  createdAt: number
  updatedAt: number
  lastUsedAt?: number
  useCount: number
}

export type PromptInsertMode = 'append' | 'replace'

const MAX_PROMPTS = 300
const MAX_TITLE = 80
const MAX_TEXT = 24_000

const makeId = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `pr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)

/** Derives a crisp default title from the first meaningful line of a saved prompt. */
export function derivePromptTitle(text: string): string {
  for (const raw of text.split(/\r?\n/)) {
    const clean = raw.replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim()
    if (clean.length >= 2) return clean.length > 56 ? `${clean.slice(0, 55).trimEnd()}…` : clean
  }
  return 'Saved prompt'
}

/** Merges a saved prompt into the current composer draft cleanly according to `mode`. */
export function mergePromptIntoDraft(current: string, promptText: string, mode: PromptInsertMode): string {
  const incoming = promptText.trim()
  if (!incoming) return current
  if (mode === 'replace' || !current.trim()) return incoming
  const sep = /\s$/.test(current) ? '' : current.includes('\n') || incoming.includes('\n') ? '\n\n' : ' '
  return `${current}${sep}${incoming}`
}

export function filterAndSortPrompts(items: readonly SavedPrompt[], query: string): SavedPrompt[] {
  const q = query.trim().toLowerCase()
  const filtered = q
    ? items.filter(p =>
        p.title.toLowerCase().includes(q)
        || p.text.toLowerCase().includes(q)
        || (p.tags ?? []).some(t => t.toLowerCase().includes(q))
      )
    : [...items]
  return filtered.sort((a, b) =>
    Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))
    || (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0)
    || b.updatedAt - a.updatedAt
  )
}

interface PromptLibraryState {
  prompts: SavedPrompt[]
  insertMode: PromptInsertMode
  setInsertMode(mode: PromptInsertMode): void
  save(input: { id?: string; title?: string; text: string; tags?: string[]; pinned?: boolean }): SavedPrompt | null
  remove(id: string): void
  togglePin(id: string): void
  markUsed(id: string): void
}

export const usePromptLibrary = create<PromptLibraryState>()(
  persist(
    (set, get) => ({
      prompts: [],
      insertMode: 'append',
      setInsertMode: insertMode => set({ insertMode }),
      save: input => {
        const cleanText = input.text.trim().slice(0, MAX_TEXT)
        if (!cleanText) return null
        const cleanTitle = (input.title?.trim() || derivePromptTitle(cleanText)).slice(0, MAX_TITLE)
        const cleanTags = (input.tags ?? []).map(t => t.trim().toLowerCase()).filter(Boolean).slice(0, 8)
        const now = Date.now()
        const existing = input.id
          ? get().prompts.find(p => p.id === input.id)
          : get().prompts.find(p => p.text.trim() === cleanText)
        if (existing) {
          const updated: SavedPrompt = {
            ...existing,
            title: cleanTitle,
            text: cleanText,
            ...(input.tags !== undefined ? (cleanTags.length ? { tags: cleanTags } : { tags: undefined }) : {}),
            ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
            updatedAt: now
          }
          set(s => ({ prompts: s.prompts.map(p => (p.id === existing.id ? updated : p)) }))
          return updated
        }
        const created: SavedPrompt = {
          id: makeId(),
          title: cleanTitle,
          text: cleanText,
          ...(cleanTags.length ? { tags: cleanTags } : {}),
          ...(input.pinned ? { pinned: true } : {}),
          createdAt: now,
          updatedAt: now,
          useCount: 0
        }
        set(s => ({ prompts: [created, ...s.prompts].slice(0, MAX_PROMPTS) }))
        return created
      },
      remove: id => set(s => ({ prompts: s.prompts.filter(p => p.id !== id) })),
      togglePin: id => set(s => ({ prompts: s.prompts.map(p => (p.id === id ? { ...p, pinned: !p.pinned, updatedAt: Date.now() } : p)) })),
      markUsed: id => set(s => ({
        prompts: s.prompts.map(p => (p.id === id ? { ...p, lastUsedAt: Date.now(), useCount: (p.useCount ?? 0) + 1 } : p))
      }))
    }),
    {
      name: 'hermes-workstation:v1:prompt-library',
      storage: createJSONStorage(() => localStorage)
    }
  )
)
