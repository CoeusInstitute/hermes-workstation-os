/** The Workstation window and a browser window of its own share one localStorage. A persisted store re-reads its key when another
 *  window writes it, so a bookmark saved in one window is in the other, and neither writes a stale copy over the other's change. */
export function followOtherWindows(store: { persist: { getOptions(): { name?: string }; rehydrate(): unknown } }): void {
  if (typeof window === 'undefined') return
  window.addEventListener('storage', event => { if (event.key === store.persist.getOptions().name) void store.persist.rehydrate() })
}
