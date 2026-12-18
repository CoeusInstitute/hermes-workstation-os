import { create } from 'zustand'
import type { SettingField } from '../../shared/settings'
import { ipcMessage } from '../ui/ipcMessage'

/** What one setting's last write is doing. A write takes about five seconds (Hermes starts a process for it), so the row
 *  says so; an error stays until that setting is edited again. */
export type WriteState = { state: 'saving' } | { state: 'saved' } | { state: 'error'; text: string }

interface SettingsState {
  /** Hermes's settings as stored, read again from main on every load: nothing is kept between loads. */
  fields: SettingField[]
  loaded: boolean
  loading: boolean
  /** Why the list could not be read at all. */
  error: string | null
  /** A partial read: the values are shown, but the schema or the defaults did not load. */
  note: string | null
  writes: Record<string, WriteState>
  /** The page the Settings tab shows: a group id, 'keys', 'all', or one of the window's own pages. A row can send you elsewhere. */
  page: string
  subpage: string
  setPage(page: string, subpage?: string): void
  setSubpage(subpage: string): void
  load(force?: boolean): Promise<void>
  set(key: string, value: unknown): Promise<void>
  reset(key: string): Promise<void>
}

export const useSettings = create<SettingsState>((set, get) => {
  const settle = (key: string, state: WriteState) => set(s => ({ writes: { ...s.writes, [key]: state } }))
  // The list main returns after a write is what Hermes stored, so the row shows the truth, not what was typed.
  const write = async (key: string, run: () => Promise<{ fields: SettingField[]; note?: string }>) => {
    settle(key, { state: 'saving' })
    try {
      const out = await run()
      set({ fields: out.fields, note: out.note ?? null })
      settle(key, { state: 'saved' })
      setTimeout(() => { if (get().writes[key]?.state === 'saved') set(s => { const { [key]: _done, ...rest } = s.writes; return { writes: rest } }) }, 2500)
    } catch (error) {
      settle(key, { state: 'error', text: ipcMessage(error) })
    }
  }
  return {
    fields: [], loaded: false, loading: false, error: null, note: null, writes: {}, page: 'model', subpage: 'main',
    setPage: (page, subpage) => set({ page, ...(subpage !== undefined ? { subpage } : {}) }),
    setSubpage: subpage => set({ subpage }),
    load: async (force = false) => {
      set({ loading: true, error: null })
      try {
        const out = await window.settings.load(force)
        set({ fields: out.fields, note: out.note ?? null, loaded: true, loading: false })
      } catch (error) {
        set({ loading: false, error: ipcMessage(error) })
      }
    },
    set: (key, value) => write(key, () => window.settings.set(key, value)),
    reset: key => write(key, () => window.settings.reset(key))
  }
})
