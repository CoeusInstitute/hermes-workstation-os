import { create } from 'zustand'
import { followOtherWindows } from '../ui/crossWindow'
import { createJSONStorage, persist } from 'zustand/middleware'
import type { ImportedBookmark } from '../../shared/bookmarksHtml'

/** A bookmark is a link or a folder; folders hold links and other folders. One tree per window, kept in localStorage. */
export interface BookmarkNode {
  id: string
  kind: 'folder' | 'link'
  title: string
  url?: string
  parentId: string | null
  order: number
  /** Folders start open; links ignore it. */
  open?: boolean
}

/** Two addresses that differ only by a trailing slash are one bookmark: compare through this, never raw. */
export const bookmarkKey = (url: string): string => url.replace(/\/+$/, '')

const byOrder = (a: BookmarkNode, b: BookmarkNode) => a.order - b.order || a.title.localeCompare(b.title)

export const childrenOf = (nodes: BookmarkNode[], parentId: string | null): BookmarkNode[] =>
  nodes.filter(n => n.parentId === parentId).sort(byOrder)

/** Depth-first order as the tree shows it. A closed folder hides its children. */
export function flattenTree(nodes: BookmarkNode[]): Array<{ node: BookmarkNode; depth: number }> {
  const out: Array<{ node: BookmarkNode; depth: number }> = []
  const walk = (parentId: string | null, depth: number) => {
    for (const node of childrenOf(nodes, parentId)) {
      out.push({ node, depth })
      if (node.kind === 'folder' && node.open !== false) walk(node.id, depth + 1)
    }
  }
  walk(null, 0)
  return out
}

/** True when `id` is `ancestor` or sits anywhere below it; a folder may not be dropped into its own subtree. */
export function isWithin(nodes: BookmarkNode[], id: string, ancestorId: string): boolean {
  let current: BookmarkNode | undefined = nodes.find(n => n.id === id)
  const seen = new Set<string>()
  while (current && !seen.has(current.id)) {
    if (current.id === ancestorId) return true
    seen.add(current.id)
    current = current.parentId ? nodes.find(n => n.id === current!.parentId) : undefined
  }
  return false
}

/** Drops `id` into `parentId`, before `beforeId` when given. Returns the same list when the move is impossible. */
export function moveNode(nodes: BookmarkNode[], id: string, parentId: string | null, beforeId: string | null = null): BookmarkNode[] {
  const node = nodes.find(n => n.id === id)
  if (!node || id === parentId) return nodes
  if (parentId && isWithin(nodes, parentId, id)) return nodes // into itself or below itself
  const siblings = childrenOf(nodes, parentId).filter(n => n.id !== id)
  const at = beforeId ? Math.max(0, siblings.findIndex(n => n.id === beforeId)) : siblings.length
  const ordered = [...siblings.slice(0, at), { ...node, parentId }, ...siblings.slice(at)].map((n, index) => ({ ...n, parentId, order: index }))
  const touched = new Map(ordered.map(n => [n.id, n]))
  return nodes.map(n => touched.get(n.id) ?? n)
}

interface BookmarkState {
  nodes: BookmarkNode[]
  addFolder(parentId: string | null, title?: string): string
  /** Adds a page as a link; returns false when that URL is already saved somewhere. */
  addLink(parentId: string | null, title: string, url: string): boolean
  rename(id: string, title: string): void
  remove(id: string): void
  move(id: string, parentId: string | null, beforeId?: string | null): void
  toggleOpen(id: string): void
  /** What another browser exported (main read the file): `replace` makes it the whole list, `add` puts it in a new folder named Imported. */
  importAll(items: readonly ImportedBookmark[], mode: 'replace' | 'add'): void
}

const nextOrder = (nodes: BookmarkNode[], parentId: string | null) => childrenOf(nodes, parentId).length
const ID = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2))

/** An imported list (parents by place in the list, file order) as nodes under `rootId`. Folders come in closed: a few hundred
 *  bookmarks would otherwise open as one long list in the drawer. */
export function importedNodes(items: readonly ImportedBookmark[], rootId: string | null, id: () => string = ID): BookmarkNode[] {
  const ids = items.map(() => id())
  const next = new Map<string | null, number>()
  return items.map((item, at) => {
    const parentId = item.parent >= 0 && item.parent < at && items[item.parent].kind === 'folder' ? ids[item.parent] : rootId
    const order = next.get(parentId) ?? 0
    next.set(parentId, order + 1)
    return item.kind === 'folder'
      ? { id: ids[at], kind: 'folder' as const, title: item.title, parentId, order, open: false }
      : { id: ids[at], kind: 'link' as const, title: item.title, url: item.url, parentId, order }
  })
}

const LEGACY_KEY = 'hermes-workstation:v1:bookmarks'

/** The first version kept a flat list of links; it becomes a tree of root links, once. */
function migrated(): BookmarkNode[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LEGACY_KEY) ?? '{}')?.state?.items
    if (!Array.isArray(raw)) return []
    localStorage.removeItem(LEGACY_KEY)
    return raw.filter((b: any) => typeof b?.url === 'string').map((b: any, index: number) => ({ id: ID(), kind: 'link' as const, title: String(b.title ?? b.url), url: String(b.url), parentId: null, order: index }))
  } catch { return [] }
}

export const useBookmarks = create<BookmarkState>()(
  persist(
    (set, get) => ({
      nodes: [],
      addFolder: (parentId, title = 'New folder') => {
        const id = ID()
        set(s => ({ nodes: [...s.nodes, { id, kind: 'folder', title, parentId, order: nextOrder(s.nodes, parentId), open: true }] }))
        return id
      },
      addLink: (parentId, title, url) => {
        const exists = get().nodes.some(n => n.kind === 'link' && bookmarkKey(n.url ?? '') === bookmarkKey(url))
        if (exists) return false
        set(s => ({ nodes: [...s.nodes, { id: ID(), kind: 'link', title: title || url, url, parentId, order: nextOrder(s.nodes, parentId) }] }))
        return true
      },
      rename: (id, title) => { const clean = title.trim(); if (clean) set(s => ({ nodes: s.nodes.map(n => (n.id === id ? { ...n, title: clean } : n)) })) },
      remove: id => set(s => ({ nodes: s.nodes.filter(n => n.id !== id && !isWithin(s.nodes, n.id, id)) })),
      // A folder opens when something is dropped into it, so the result is visible.
      move: (id, parentId, beforeId = null) => set(s => {
        const nodes = moveNode(s.nodes, id, parentId, beforeId)
        return { nodes: parentId ? nodes.map(n => (n.id === parentId && n.kind === 'folder' ? { ...n, open: true } : n)) : nodes }
      }),
      toggleOpen: id => set(s => ({ nodes: s.nodes.map(n => (n.id === id ? { ...n, open: n.open === false } : n)) })),
      importAll: (items, mode) => set(s => {
        if (mode === 'replace') return { nodes: importedNodes(items, null) }
        const folder: BookmarkNode = { id: ID(), kind: 'folder', title: 'Imported', parentId: null, order: nextOrder(s.nodes, null), open: false }
        return { nodes: [...s.nodes, folder, ...importedNodes(items, folder.id)] }
      })
    }),
    {
      name: 'hermes-workstation:v2:bookmarks',
      storage: createJSONStorage(() => localStorage),
      // On first run the v2 store is empty and the v1 list, if any, is carried over.
      merge: (saved, current) => {
        const s = saved as Partial<BookmarkState> | undefined
        if (s && Array.isArray(s.nodes) && s.nodes.length > 0) return { ...current, nodes: s.nodes }
        const seed = migrated()
        // A stored empty list is a list: another window removed the last bookmark, and keeping this window's copy would bring it back.
        return seed.length ? { ...current, nodes: seed } : s && Array.isArray(s.nodes) ? { ...current, nodes: [] } : current
      }
    }
  )
)
followOtherWindows(useBookmarks)
