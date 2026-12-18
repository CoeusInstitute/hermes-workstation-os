/** One row of the `@` list: `text` is what goes into the message. `kind` says what it names. */
export interface AtItem { text: string; display: string; kind: 'file' | 'folder' | 'other'; meta: string }

/** `complete.path`'s `items`, as the list shows them. The directive hints (`@file:`, `@diff`, ...) and agent names are `other`. */
export function atItems(items: unknown): AtItem[] {
  if (!Array.isArray(items)) return []
  return items.flatMap((item): AtItem[] => {
    const text = typeof item?.text === 'string' ? item.text : ''
    if (!text) return []
    const meta = typeof item.meta === 'string' ? item.meta : ''
    const kind = /^@file:./.test(text) ? 'file' : /^@folder:./.test(text) || meta === 'dir' ? 'folder' : 'other'
    return [{ text, display: typeof item.display === 'string' ? item.display : text, kind, meta }]
  })
}

// The `@` being typed: it starts the message or follows a space, and runs to the caret (Desktop's AT_TRIGGER_RE).
const TOKEN = /(^|\s)@([^\s@]*)$/

/** Where a file or folder reference points, without its own name: what tells two entries of the same name apart. */
export function atWhere(item: Pick<AtItem, 'text' | 'display'>): string {
  const hit = /^@(?:file|folder):(.+)$/.exec(item.text)
  if (!hit) return ''
  const path = hit[1].replace(/^[`"']|[`"']$/g, '')
  const name = item.display.replace(/^@(?:file|folder):/, '')
  return path.endsWith(name) ? path.slice(0, path.length - name.length).replace(/\/$/, '') : path
}

/** The text after the `@` that ends at the caret, and where that `@` is; null when the caret is not in one. */
export function atToken(draft: string, caret: number): { query: string; start: number } | null {
  const hit = TOKEN.exec(draft.slice(0, caret))
  return hit ? { query: hit[2], start: caret - hit[2].length - 1 } : null
}

// Hermes reads a reference value up to the next space, so a value with a space or a bracket is quoted as `formatRefValue` does in Desktop.
const quoted = (value: string): string => (/[\s()[\]{}<>"'`]/.test(value) ? ['`', '"', "'"].map(q => (value.includes(q) ? '' : `${q}${value}${q}`)).find(Boolean) ?? value : value)

/** Puts a chosen `item.text` where the `@` token before the caret was, or at the caret when there is none. Hermes expands
 *  `@file:` and `@folder:` references in the prompt itself, so nothing is attached. `done` is false when the reference
 *  needs more typed (`@file:` alone, or a folder to look into): no space is added and the list should open again. */
export function insertReference(draft: string, caret: number, text: string): { draft: string; caret: number; done: boolean } {
  const token = atToken(draft, caret)
  const start = token?.start ?? caret
  const [, kind, value] = /^@([a-z]+):(.+)$/.exec(text) ?? []
  const ref = kind ? `@${kind}:${quoted(value)}` : text
  const done = !/[:/]$/.test(ref)
  const lead = !token && start > 0 && !/\s/.test(draft[start - 1]) ? ' ' : ''
  const tail = draft.slice(caret)
  const gap = done && !/^\s/.test(tail) ? ' ' : ''
  const head = draft.slice(0, start) + lead + ref + gap
  return { draft: head + tail, caret: head.length, done }
}
