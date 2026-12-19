import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

export interface TurnPin {
  key: string
  rowId?: number
  index: number
  role: 'user' | 'assistant'
  excerpt: string
  pinnedAt: number
}

const MAX_PINS_PER_SESSION = 40
const MAX_SESSIONS = 120

export const pinKeyForRow = (rowId: number | undefined, index: number): string =>
  typeof rowId === 'number' && Number.isFinite(rowId) ? `id:${rowId}` : `idx:${index}`

export function excerptForPin(text: string | undefined): string {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim()
  if (!clean) return 'Pinned turn'
  return clean.length > 110 ? `${clean.slice(0, 109).trimEnd()}…` : clean
}

interface TurnPinsState {
  bySession: Record<string, TurnPin[]>
  toggle(sessionId: string, pin: Omit<TurnPin, 'pinnedAt'>): boolean
  remove(sessionId: string, key: string): void
  clearSession(sessionId: string): void
}

export const useTurnPins = create<TurnPinsState>()(
  persist(
    (set, get) => ({
      bySession: {},
      toggle: (sessionId, pin) => {
        if (!sessionId) return false
        const current = get().bySession[sessionId] ?? []
        const exists = current.some(p => p.key === pin.key)
        if (exists) {
          const next = current.filter(p => p.key !== pin.key)
          set(s => {
            const copy = { ...s.bySession }
            if (next.length) copy[sessionId] = next
            else delete copy[sessionId]
            return { bySession: copy }
          })
          return false
        }
        const added: TurnPin = { ...pin, pinnedAt: Date.now() }
        const nextList = [...current, added].slice(-MAX_PINS_PER_SESSION)
        set(s => {
          const copy = { ...s.bySession, [sessionId]: nextList }
          const keys = Object.keys(copy)
          if (keys.length > MAX_SESSIONS) {
            for (const old of keys.slice(0, keys.length - MAX_SESSIONS)) delete copy[old]
          }
          return { bySession: copy }
        })
        return true
      },
      remove: (sessionId, key) => set(s => {
        const list = (s.bySession[sessionId] ?? []).filter(p => p.key !== key)
        const copy = { ...s.bySession }
        if (list.length) copy[sessionId] = list
        else delete copy[sessionId]
        return { bySession: copy }
      }),
      clearSession: sessionId => set(s => {
        if (!(sessionId in s.bySession)) return s
        const copy = { ...s.bySession }
        delete copy[sessionId]
        return { bySession: copy }
      })
    }),
    {
      name: 'hermes-workstation:v1:turn-pins',
      storage: createJSONStorage(() => localStorage)
    }
  )
)
