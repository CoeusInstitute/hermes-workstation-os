import { describe, expect, it } from 'vitest'
import { childrenOf, flattenTree, isWithin, moveNode, type BookmarkNode } from '../src/renderer/viewport/bookmarks'

const n = (id: string, kind: 'folder' | 'link', parentId: string | null, order: number, extra: Partial<BookmarkNode> = {}): BookmarkNode => ({ id, kind, title: id, parentId, order, ...extra })

describe('bookmark tree', () => {
  const nodes: BookmarkNode[] = [
    n('a', 'folder', null, 0),
    n('b', 'link', 'a', 0, { url: 'https://a.example/' }),
    n('c', 'folder', 'a', 1),
    n('d', 'link', 'c', 0, { url: 'https://d.example/' }),
    n('e', 'link', null, 1, { url: 'https://e.example/' })
  ]

  it('lists children in order and flattens only open folders', () => {
    expect(childrenOf(nodes, 'a').map(x => x.id)).toEqual(['b', 'c'])
    expect(flattenTree(nodes).map(x => x.node.id)).toEqual(['a', 'b', 'c', 'd', 'e'])
    const closed = nodes.map(x => (x.id === 'a' ? { ...x, open: false } : x))
    expect(flattenTree(closed).map(x => x.node.id)).toEqual(['a', 'e'])
  })

  it('knows when one node sits inside another', () => {
    expect(isWithin(nodes, 'd', 'a')).toBe(true)
    expect(isWithin(nodes, 'c', 'c')).toBe(true)
    expect(isWithin(nodes, 'e', 'a')).toBe(false)
  })

  it('moves a link into a folder, before a chosen sibling', () => {
    const moved = moveNode(nodes, 'e', 'a', 'b')
    expect(childrenOf(moved, 'a').map(x => x.id)).toEqual(['e', 'b', 'c'])
    expect(moved.find(x => x.id === 'e')?.parentId).toBe('a')
  })

  it('refuses to drop a folder into its own subtree', () => {
    expect(moveNode(nodes, 'a', 'c')).toBe(nodes)
    expect(moveNode(nodes, 'c', 'c')).toBe(nodes)
  })

  it('moves a node back to the root', () => {
    const moved = moveNode(nodes, 'd', null)
    expect(moved.find(x => x.id === 'd')?.parentId).toBeNull()
    expect(childrenOf(moved, null).map(x => x.id)).toEqual(['a', 'e', 'd'])
  })
})
