import { create } from 'zustand'
import type { CsvImportSummary, LoginOffer, PublicLogin } from '../../shared/types'
import { subscribeWindowFocus } from '../ui/windowFocus'

/** Saved logins, shared by every browser and mail tab so a save or CSV import in one dock shows in every other at once.
 *  Passwords never live here: the list holds site and username, fills ask main for the secret once, and save/update offers
 *  carry an opaque `offerId` while main keeps the submitted password in RAM until accepted or dismissed. */
interface LoginsState {
  items: PublicLogin[]
  neverSave: string[]
  error: string | null
  loaded: boolean
  importing: boolean
  lastImport: CsvImportSummary | null
  offers: Record<number, LoginOffer>
  passwordForms: Record<number, boolean>
  refresh(): Promise<void>
  save(input: { id?: string; site: string; username: string; password?: string }): Promise<PublicLogin>
  remove(id: string): Promise<void>
  importCsv(): Promise<CsvImportSummary | null>
  clearImportSummary(): void
  respondOffer(offerId: string, decision: 'accept' | 'dismiss' | 'never', username?: string): Promise<void>
  removeNeverSave(site: string): Promise<void>
  clearError(): void
}

const ipcMessage = (error: unknown) =>
  String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export const useLogins = create<LoginsState>((set, get) => ({
  items: [],
  neverSave: [],
  error: null,
  loaded: false,
  importing: false,
  lastImport: null,
  offers: {},
  passwordForms: {},
  refresh: async () => {
    try {
      const [items, neverSave] = await Promise.all([
        window.shell.logins.list(),
        window.shell.logins.neverList().catch(() => [] as string[])
      ])
      set({ items, neverSave, loaded: true, error: null })
    } catch (error) {
      set({ loaded: true, error: ipcMessage(error) })
    }
  },
  save: async input => {
    try {
      const saved = await window.shell.logins.save(input)
      await get().refresh()
      set({ error: null })
      return saved
    } catch (error) {
      set({ error: ipcMessage(error) })
      throw error
    }
  },
  remove: async id => {
    await window.shell.logins.remove(id).then(() => set({ error: null }), error => set({ error: ipcMessage(error) }))  // the store can refuse (a file it could not read)
    await get().refresh()
  },
  importCsv: async () => {
    if (get().importing) return null
    set({ importing: true, error: null })
    try {
      const summary = await window.shell.logins.importCsv()
      if (summary.canceled) {
        set({ importing: false })
        return summary
      }
      await get().refresh()
      set({ importing: false, lastImport: summary, error: null })
      return summary
    } catch (error) {
      set({ importing: false, error: ipcMessage(error) })
      return null
    }
  },
  clearImportSummary: () => set({ lastImport: null }),
  respondOffer: async (offerId, decision, username) => {
    try {
      const result = await window.shell.logins.respondOffer(offerId, decision, username)
      set(s => {
        const next = { ...s.offers }
        for (const [cid, offer] of Object.entries(next)) {
          if (offer.offerId === offerId) delete next[Number(cid)]
        }
        return { offers: next, error: null }
      })
      if (decision === 'accept' || decision === 'never') await get().refresh()
      if (result?.action === 'save' && result.login) {
        window.dispatchEvent(new CustomEvent('hw:toast', { detail: `Saved login for ${result.login.site}` }))
      } else if (result?.action === 'update' && result.login) {
        window.dispatchEvent(new CustomEvent('hw:toast', { detail: `Updated password for ${result.login.site}` }))
      } else if (result?.action === 'never' && result.site) {
        window.dispatchEvent(new CustomEvent('hw:toast', { detail: `Will not ask to save logins on ${result.site}` }))
      }
    } catch (error) {
      set({ error: ipcMessage(error) })
      window.dispatchEvent(new CustomEvent('hw:toast', { detail: `Login not saved: ${ipcMessage(error)}` }))  // the banner has no error line of its own
    }
  },
  removeNeverSave: async site => {
    try {
      const neverSave = await window.shell.logins.neverRemove(site)
      set({ neverSave })
    } catch (error) { set({ error: ipcMessage(error) }) }
  },
  clearError: () => set({ error: null })
}))

/** Mount once in App: receives password-free login save/update offers and password-form presence events from main. */
export function watchLoginEvents(): () => void {
  const offOffer = window.shell.logins.onOffer(offer => {
    useLogins.setState(s => ({ offers: { ...s.offers, [offer.contentsId]: offer } }))
  })
  const offCleared = window.shell.logins.onOfferCleared(({ offerId, contentsId }) => {
    useLogins.setState(s => {
      if (s.offers[contentsId]?.offerId !== offerId) return s
      const next = { ...s.offers }
      delete next[contentsId]
      return { offers: next }
    })
  })
  const offForm = window.shell.logins.onFormState(({ contentsId, hasPasswordForm }) => {
    useLogins.setState(s => {
      if (s.passwordForms[contentsId] === hasPasswordForm) return s
      return { passwordForms: { ...s.passwordForms, [contentsId]: hasPasswordForm } }
    })
  })
  // The saved logins are main's, one list for every window: coming back to a window rereads it, so a login saved in another window is offered here.
  const offFocus = subscribeWindowFocus(focused => { const s = useLogins.getState(); if (focused && s.loaded) void s.refresh() })
  return () => { offOffer(); offCleared(); offForm(); offFocus() }
}
