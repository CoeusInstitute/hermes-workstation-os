import { create } from 'zustand'

const KEY = 'hermes-workstation:v1:status-collapsed'

/** Whether the context and orb panel is folded away; a preference, kept across runs. */
interface StatusPanelState { collapsed: boolean; toggle(): void }
export const useStatusPanel = create<StatusPanelState>(set => ({
  collapsed: typeof localStorage !== 'undefined' && localStorage.getItem(KEY) === '1',
  toggle: () => set(s => {
    const collapsed = !s.collapsed
    try { localStorage.setItem(KEY, collapsed ? '1' : '0') } catch { /* a blocked store only loses the preference */ }
    return { collapsed }
  })
}))
