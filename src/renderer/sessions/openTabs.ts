import { create } from 'zustand'

/** The conversations kept open as tabs, in order. A view preference only: the conversations themselves come from the gateway. */
export const OPEN_TABS_KEY = 'hermes-workstation:v1:open-sessions'
export const MAX_TABS = 12

/** A stored value that is damaged (not JSON, not a list, a non-string inside) gives what can be kept of it, at worst none. */
export function parseOpen(raw: string | null): string[] {
  try {
    const list: unknown = JSON.parse(raw ?? '[]')
    if (!Array.isArray(list)) return []
    return [...new Set(list.filter((id): id is string => typeof id === 'string' && id !== ''))].slice(-MAX_TABS)
  } catch { return [] }
}

/** Opens a tab for `id` at the end unless it has one. Over the cap the oldest tab that is not `active` gives way. */
export function addTab(ids: string[], id: string, active: string | null = id): string[] {
  if (ids.includes(id)) return ids
  const next = [...ids, id]
  if (next.length > MAX_TABS) next.splice(next.findIndex(t => t !== active && t !== id), 1)
  return next
}

/** Closes a tab (never the session). `open` is what to show afterwards: the same one when an inactive tab closed, else the
 *  right neighbour, else the left, else null (a new conversation). */
export function closeTab(ids: string[], id: string, active: string | null): { ids: string[]; open: string | null } {
  const at = ids.indexOf(id)
  if (at < 0) return { ids, open: active }
  const rest = ids.filter(t => t !== id)
  return { ids: rest, open: id === active ? rest[at] ?? rest[at - 1] ?? null : active }
}

/** Closes every saved tab except `keepId` (never the sessions themselves). */
export function closeOtherTabs(ids: string[], keepId: string | null): { ids: string[]; open: string | null } {
  if (keepId === null) return { ids: [], open: null }
  if (!ids.includes(keepId)) return { ids, open: keepId }
  return { ids: [keepId], open: keepId }
}

/** Closes every saved tab to the right of `anchorId` (never the sessions themselves). */
export function closeTabsToRight(ids: string[], anchorId: string, active: string | null): { ids: string[]; open: string | null } {
  const at = ids.indexOf(anchorId)
  if (at < 0 || at === ids.length - 1) return { ids, open: active }
  const rest = ids.slice(0, at + 1)
  return { ids: rest, open: active !== null && !rest.includes(active) ? anchorId : active }
}

/** Drops the tabs of sessions the list no longer holds. Only a session the list once held (`known`) counts as gone, so a
 *  conversation made a moment ago or found by search is not dropped for not being listed yet; `known` null is the first
 *  list after launch, where everything restored but unlisted is gone. */
export const pruneTabs = (ids: string[], listed: ReadonlySet<string>, known: ReadonlySet<string> | null): string[] => {
  const next = ids.filter(id => listed.has(id) || (known !== null && !known.has(id)))
  return next.length === ids.length ? ids : next
}

/** The tab after (+1) or before (-1) `current`, wrapping. `null` stands for the new-conversation tab. */
export function stepTab(order: Array<string | null>, current: string | null, dir: 1 | -1): string | null {
  const at = order.indexOf(current)
  if (!order.length) return current
  return at < 0 ? order[dir > 0 ? 0 : order.length - 1] : order[(at + dir + order.length) % order.length]
}

const read = (): string[] => { try { return parseOpen(localStorage.getItem(OPEN_TABS_KEY)) } catch { return [] } }

export const useOpenTabs = create<{ ids: string[]; set(ids: string[], persist?: boolean): void }>(set => ({
  ids: read(),
  set: (ids, persist = true) => set(state => {
    if (ids === state.ids) return state
    if (persist) {
      try { localStorage.setItem(OPEN_TABS_KEY, JSON.stringify(ids)) } catch { /* a blocked store only loses the preference */ }
    }
    return { ids }
  })
}))
