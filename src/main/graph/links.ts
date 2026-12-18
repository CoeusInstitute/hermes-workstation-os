const WIKILINK = /!?\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g
const OBSIDIAN_URI = /obsidian:\/\/open\?([^\s)\]>"]+)/g

export interface ParsedLinks { wiki: string[]; uris: Array<{ vault: string; file: string }> }

/** Links inside fenced code are examples, not links. */
export function parseLinks(text: string): ParsedLinks {
  const body = text.replace(/```[\s\S]*?```/g, '')
  const wiki = [...body.matchAll(WIKILINK)].map(m => m[1].trim())
  const uris = [...body.matchAll(OBSIDIAN_URI)].flatMap(m => {
    const q = new URLSearchParams(m[1].replace(/&amp;/g, '&'))
    const vault = q.get('vault')
    const file = q.get('file')
    return vault && file ? [{ vault, file }] : []
  })
  return { wiki, uris }
}

type Note = { id: string; rel: string }
// shortcut: an index is built once per notes array and never rebuilt, so the array must not change after its first lookup.
const indexes = new WeakMap<Note[], { exact: Map<string, string>; byName: Map<string, Note> }>()

function indexOf(notes: Note[]) {
  let index = indexes.get(notes)
  if (index) return index
  index = { exact: new Map(), byName: new Map() }
  for (const n of notes) {
    const path = n.rel.replace(/\.md$/i, '').toLowerCase()
    if (!index.exact.has(path)) index.exact.set(path, n.id)
    const name = path.split('/').pop()!
    const best = index.byName.get(name)
    if (!best || n.rel.length - best.rel.length < 0 || (n.rel.length === best.rel.length && n.rel.localeCompare(best.rel) < 0)) index.byName.set(name, n)
  }
  indexes.set(notes, index)
  return index
}

/** Obsidian resolves a link by path when one is given, else by file name, preferring the shortest path. */
export function resolveTarget(target: string, notes: Note[]): string | null {
  const wanted = target.replace(/\.md$/i, '').toLowerCase()
  const index = indexOf(notes)
  return index.exact.get(wanted) ?? index.byName.get(wanted.split('/').pop()!)?.id ?? null
}
