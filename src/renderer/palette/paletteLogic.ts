import verdicts from '../../../vendor/hermes-shared/src/slash-exec-verdicts.json'

/** Everything the command palette can offer, ranked as one list. Pure: the components supply the items and the actions. */
export type PaletteKind = 'session' | 'note' | 'skill' | 'command' | 'action'

export interface PaletteEntry { id: string; kind: PaletteKind; title: string; detail?: string }

const lower = (s: string | undefined) => (s ?? '').toLowerCase()

/** How well `query` matches a title: a whole-word prefix beats a substring, which beats letters in order. 0 means no match.
 *  A match in the detail (a session's model, a note's folder) scores lower than any match in the title. */
export function score(query: string, title: string, detail = ''): number {
  const q = lower(query).trim()
  if (!q) return 1
  const t = lower(title)
  const d = lower(detail)
  if (t === q) return 1000
  if (t.startsWith(q)) return 800 - Math.min(t.length, 60)
  const wordStart = new RegExp(`(^|[^a-z0-9])${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(t)
  if (wordStart) return 600 - Math.min(t.length, 60)
  const at = t.indexOf(q)
  if (at >= 0) return 400 - Math.min(at, 60)
  // Letters in order, never far apart (a chat title typed from memory).
  let i = 0
  for (const ch of t) { if (ch === q[i]) i += 1; if (i === q.length) return 200 }
  if (d.includes(q)) return 120
  return 0
}

/** Matching entries, best first. Ties keep the order they came in, so the components decide grouping priority. */
export function rank<T extends PaletteEntry>(items: T[], query: string, limit = 40): T[] {
  const q = query.trim()
  if (!q) return items.slice(0, limit)
  return items
    .map((item, index) => ({ item, index, s: score(q, item.title, item.detail) }))
    .filter(x => x.s > 0)
    .sort((a, b) => b.s - a.s || a.index - b.index)
    .slice(0, limit)
    .map(x => x.item)
}

/** One heading per kind, in this order, skipping empty groups. */
const ORDER: Array<{ kind: PaletteKind; label: string }> = [
  { kind: 'action', label: 'Actions' },
  { kind: 'session', label: 'Sessions' },
  { kind: 'note', label: 'Notes' },
  { kind: 'skill', label: 'Skills' },
  { kind: 'command', label: 'Commands' }
]

export function sections(items: PaletteEntry[]): Array<{ label: string; items: PaletteEntry[] }> {
  return ORDER.map(({ kind, label }) => ({ label, items: items.filter(i => i.kind === kind) })).filter(s => s.items.length > 0)
}

/** A command or skill chosen in the palette lands in the message field rather than being sent: it is reviewable first. */
export const composerText = (kind: PaletteKind, title: string) => (kind === 'command' || kind === 'skill' ? (title.startsWith('/') ? `${title} ` : `/${title} `) : '')

export type SlashCatalogMeta = Record<string, { slash_exec?: boolean | null }>

/** Build-synced baseline verdicts from Hermes (`slash-exec-verdicts.json`) so slash completion never blocks on a cold `commands.catalog` RPC. */
export const DEFAULT_SLASH_META: SlashCatalogMeta = Object.fromEntries(
  Object.entries(verdicts).map(([k, v]) => [k, { slash_exec: Boolean(v) }])
)

const normSlash = (cmd: string) => cmd.trim().replace(/^\/+/, '').toLowerCase().replace(/_/g, '-')

/** True when a registry command can run here: either Workstation handles it locally (`ownNames`) or the gateway's catalog did not mark `slash_exec: false`. Skills and unknown/plugin commands pass through. */
export function isRunnableSlash(cmd: string, commands: SlashCatalogMeta | undefined, ownNames: ReadonlySet<string>): boolean {
  const bare = normSlash(cmd)
  if (!bare) return false
  if (ownNames.has(bare)) return true
  if (!commands) return true
  const exact = commands[cmd] ?? commands[`/${bare}`] ?? commands[bare]
  if (exact) return exact.slash_exec !== false
  for (const [k, meta] of Object.entries(commands)) {
    if (normSlash(k) === bare) return meta?.slash_exec !== false
  }
  return true
}

/** Filters `commands.catalog` pairs to commands that actually execute in this window. */
export function filterRunnableCommands(
  pairs: ReadonlyArray<[string, string]> | undefined,
  commands: SlashCatalogMeta | undefined,
  ownNames: ReadonlySet<string>
): Array<{ cmd: string; hint: string }> {
  return (pairs ?? []).filter(([cmd]) => isRunnableSlash(cmd, commands, ownNames)).map(([cmd, hint]) => ({ cmd, hint }))
}

const WORKFLOW_LEARN_RE = /^\/learn the browser workflow recorded in (?:"[^"]+"|\S+) \(follow the workflow-record:replay-recording skill(?:; for Workstation use workstation-canvas references\/recordings.md and canvas instead of browser tools)?\)\s*/

/** What the message field holds after something is put in it: annotations (`append`) go after the draft, a palette command goes before it, and an unsent draft is never lost. Re-recording a browser workflow replaces a prior unsent workflow `/learn` prefix while keeping any extra instructions behind it. */
export const composeInto = (current: string, next: string, append: boolean): string => {
  if (!current.trim()) return next
  if (append) return `${current.trimEnd()}\n\n${next}`
  const rest = WORKFLOW_LEARN_RE.test(next) && WORKFLOW_LEARN_RE.test(current) ? current.replace(WORKFLOW_LEARN_RE, '') : current
  return rest.trim() ? `${next.trimEnd()} ${rest.trimStart()}` : next
}
