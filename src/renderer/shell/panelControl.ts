import { create } from 'zustand'

interface PanelControlState {
  leftCollapsed: boolean
  rightCollapsed: boolean
  toggleLeft: () => void
  toggleRight: () => void
  expandRight: () => void
  sync(leftCollapsed: boolean, rightCollapsed: boolean): void
  bind(toggleLeft: () => void, toggleRight: () => void, expandRight?: () => void): void
}

const noop = () => {}

/** Bridges AppShell's column resize handles with StatusBar's optional panel toggles without duplicating refs. */
export const usePanelControl = create<PanelControlState>(set => ({
  leftCollapsed: false,
  rightCollapsed: false,
  toggleLeft: noop,
  toggleRight: noop,
  expandRight: noop,
  sync: (leftCollapsed, rightCollapsed) => set(s => (s.leftCollapsed === leftCollapsed && s.rightCollapsed === rightCollapsed ? s : { leftCollapsed, rightCollapsed })),
  bind: (toggleLeft, toggleRight, expandRight = noop) => set({ toggleLeft, toggleRight, expandRight })
}))
