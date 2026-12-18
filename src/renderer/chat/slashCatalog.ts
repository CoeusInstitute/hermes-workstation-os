import { create } from 'zustand'
import { DEFAULT_SLASH_META, isRunnableSlash, type SlashCatalogMeta } from '../palette/paletteLogic'

export interface SlashItem { text: string; display: string; meta: string; kind?: string }

export interface SlashCatalog {
  pairs?: Array<[string, string]>
  commands?: SlashCatalogMeta
  canon?: Record<string, string>
  skills?: Record<string, { usage?: number; origin?: string }>
}

/** Matches native Desktop's 1-hour catalog cache TTL; gateway restart and skill/plugin changes invalidate immediately. */
export const SLASH_CATALOG_TTL_MS = 60 * 60_000
const BROWSE_SKILL_LIMIT = 30

const bareOf = (cmd: string) => cmd.trim().replace(/^\/+/, '')

// The `/` token ending at the caret: starts the message or follows whitespace, with no spaces or extra `/` inside.
// Paths like `src/foo`, `C:/Users` and `https://...` never match because `/` does not follow start-of-text or whitespace.
const SLASH_TOKEN_RE = /(^|\s)\/([^\s/]*)$/

export interface SlashToken { raw: string; query: string; start: number; end: number }

/** Returns the active `/...` token ending at `caret`, even when other text sits before or after it; null otherwise. */
export function slashToken(draft: string, caret: number): SlashToken | null {
  const pos = Math.max(0, Math.min(caret, draft.length))
  const hit = SLASH_TOKEN_RE.exec(draft.slice(0, pos))
  if (!hit) return null
  const query = hit[2]
  const start = pos - query.length - 1
  return { raw: `/${query}`, query, start, end: pos }
}

/** Replaces the active `/...` token at `caret` with the chosen command/skill while keeping surrounding text intact. */
export function insertSlash(draft: string, caret: number, cmd: string): { draft: string; caret: number } {
  const norm = `/${bareOf(cmd)}`
  const tok = slashToken(draft, caret)
  if (!tok) return { draft: `${norm} `, caret: norm.length + 1 }
  // Leading spaces before a start-of-message slash (e.g. moving to start, pressing Space, typing `/`) collapse cleanly.
  const rawBefore = draft.slice(0, tok.start)
  const before = rawBefore.trim() === '' ? '' : rawBefore
  const tail = draft.slice(tok.end)
  const hasSpace = tail.startsWith(' ')
  const nextDraft = before + norm + (hasSpace ? '' : ' ') + tail
  return { draft: nextDraft, caret: before.length + norm.length + 1 }
}

function matchScore(name: string, desc: string, q: string, alt: string, boundaryRe: RegExp): number {
  const n = name.toLowerCase()
  const nAlt = n.replace(/_/g, '-')
  if (n === q || nAlt === alt) return 1000
  if (n.startsWith(q) || nAlt.startsWith(alt)) return 800 - Math.min(n.length, 60)
  if (boundaryRe.test(nAlt)) return 600 - Math.min(n.length, 60)
  const at = nAlt.indexOf(alt)
  if (at >= 0) return 400 - Math.min(at, 60)
  if (desc.toLowerCase().includes(q)) return 200
  return 0
}

/** Instant local filtering & ranking of the cached `commands.catalog` payload so typing `/` never waits on a disk-scanning RPC. */
export function buildSlashItems(
  catalog: SlashCatalog | null,
  rawText: string,
  ownNames: ReadonlySet<string>,
  limit = 40
): SlashItem[] {
  if (!catalog || !rawText.startsWith('/')) return []
  const q = bareOf(rawText).toLowerCase()
  const browsing = q.length === 0
  const metaMap = catalog.commands ?? DEFAULT_SLASH_META
  const skillsMap = catalog.skills ?? {}
  const seen = new Set<string>()
  const descByKey = new Map<string, string>()

  type Candidate = SlashItem & { usage: number; order: number; alias?: boolean }
  const commands: Candidate[] = []
  const skills: Candidate[] = []
  let order = 0

  for (const pair of catalog.pairs ?? []) {
    if (!Array.isArray(pair) || typeof pair[0] !== 'string') continue
    const bare = bareOf(pair[0])
    if (!bare) continue
    const key = `/${bare}`
    const lower = bare.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    const desc = typeof pair[1] === 'string' ? pair[1] : ''
    descByKey.set(key.toLowerCase(), desc)
    const skillInfo = skillsMap[key] ?? skillsMap[bare] ?? skillsMap[key.toLowerCase()]
    const isSkill = Boolean(skillInfo)
    if (!isSkill && !isRunnableSlash(key, metaMap, ownNames)) continue
    const row: Candidate = {
      text: bare,
      display: key,
      meta: desc,
      kind: isSkill ? 'skill' : 'command',
      usage: typeof skillInfo?.usage === 'number' ? skillInfo.usage : 0,
      order: order++
    }
    if (isSkill) {
      if (browsing && skillInfo?.origin === 'bundled' && row.usage === 0) continue
      skills.push(row)
    } else {
      commands.push(row)
    }
  }

  // While searching, also include runnable aliases (e.g. /reset, /compress, /s, /q) from `canon` so typing an alias finds it immediately.
  if (!browsing && catalog.canon) {
    for (const [aliasKey, targetKey] of Object.entries(catalog.canon)) {
      const bare = bareOf(aliasKey)
      const lower = bare.toLowerCase()
      if (!bare || seen.has(lower)) continue
      const key = `/${bare}`
      const target = String(targetKey ?? '')
      const allowed = ownNames.has(lower) || (isRunnableSlash(key, metaMap, ownNames) && (!target || isRunnableSlash(target, metaMap, ownNames)))
      if (!allowed) continue
      seen.add(lower)
      const targetDesc = descByKey.get(target.toLowerCase()) ?? ''
      commands.push({
        text: bare,
        display: key,
        meta: targetDesc || `Alias for ${target}`,
        kind: 'command',
        usage: 0,
        order: order++,
        alias: true
      })
    }
  }

  if (browsing) {
    // Keep every runnable command plus up to 30 top-used skills (matching gateway `_rank_slash_completions`): a flat 40-row cap hides all skills on a full install.
    skills.sort((a, b) => b.usage - a.usage || a.text.localeCompare(b.text))
    return [...commands, ...skills.slice(0, BROWSE_SKILL_LIMIT)].map(({ text, display, meta, kind }) => ({ text, display, meta, kind }))
  }

  const alt = q.replace(/_/g, '-')
  const boundaryRe = new RegExp(`(?:^|[-_:/])${alt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)

  return [...commands, ...skills]
    .map(item => ({ item, s: matchScore(item.text, item.meta, q, alt, boundaryRe) }))
    .filter(x => x.s > 0)
    .sort((a, b) => {
      if (b.s !== a.s) return b.s - a.s
      if (Boolean(a.item.alias) !== Boolean(b.item.alias)) return a.item.alias ? 1 : -1
      if (a.item.kind !== b.item.kind) return a.item.kind === 'command' ? -1 : 1
      if (b.item.usage !== a.item.usage) return b.item.usage - a.item.usage
      return a.item.order - b.item.order
    })
    .slice(0, limit)
    .map(({ item: { text, display, meta, kind } }) => ({ text, display, meta, kind }))
}

interface SessionEntry { catalog: SlashCatalog; loadedAt: number }

interface SlashCatalogStore {
  catalog: SlashCatalog | null
  sessionCatalogs: Record<string, SessionEntry>
  loading: boolean
  loadedAt: number
  lastFailedAt: number
  ensure(sessionId?: string | null): Promise<SlashCatalog | null>
  refresh(): Promise<SlashCatalog | null>
  invalidate(): void
}

let inflight: Promise<SlashCatalog | null> | null = null
const sessionInflight = new Map<string, Promise<SlashCatalog | null>>()
let catalogGen = 0

const parseCatalog = (res: SlashCatalog | null | undefined): SlashCatalog => ({
  pairs: Array.isArray(res?.pairs) ? res.pairs : [],
  commands: res?.commands,
  canon: res?.canon,
  skills: res?.skills
})

/** Shared pre-warmed slash command catalog so every Composer (right column + panes) opens `/` in 0 ms without blocking on `session.create` or disk scans, while still picking up per-session project-local skills. */
export const useSlashCatalog = create<SlashCatalogStore>((set, get) => {
  const fetchGlobal = (): Promise<SlashCatalog | null> => {
    if (typeof window === 'undefined' || typeof window.gw?.request !== 'function') return Promise.resolve(null)
    const gen = ++catalogGen
    set({ loading: true })
    const job = window.gw.request<SlashCatalog>('commands.catalog', {})
      .then(res => {
        if (gen !== catalogGen) return get().catalog
        const catalog = parseCatalog(res)
        set({ catalog, loading: false, loadedAt: Date.now(), lastFailedAt: 0 })
        return catalog
      })
      .catch(() => {
        if (gen === catalogGen) set({ loading: false, lastFailedAt: Date.now() })
        return null
      })
      .finally(() => { if (inflight === job) inflight = null })
    inflight = job
    return job
  }

  const sessionFailedAt = new Map<string, number>()
  const fetchSession = (sessionId: string): Promise<SlashCatalog | null> => {
    if (typeof window === 'undefined' || typeof window.gw?.request !== 'function') return Promise.resolve(null)
    const existing = sessionInflight.get(sessionId)
    if (existing) return existing
    const failedAt = sessionFailedAt.get(sessionId)
    if (failedAt && Date.now() - failedAt < 30_000) return Promise.resolve(null)
    const gen = catalogGen
    const job = window.gw.request<SlashCatalog>('commands.catalog', { session_id: sessionId })
      .then(res => {
        if (gen !== catalogGen) return get().sessionCatalogs[sessionId]?.catalog ?? null
        sessionFailedAt.delete(sessionId)
        const catalog = parseCatalog(res)
        set(s => {
          const entries = Object.entries(s.sessionCatalogs)
          const trimmed = entries.length >= 20 ? Object.fromEntries(entries.slice(-19)) : s.sessionCatalogs
          return { sessionCatalogs: { ...trimmed, [sessionId]: { catalog, loadedAt: Date.now() } } }
        })
        return catalog
      })
      .catch(() => { sessionFailedAt.set(sessionId, Date.now()); return null })
      .finally(() => { if (sessionInflight.get(sessionId) === job) sessionInflight.delete(sessionId) })
    sessionInflight.set(sessionId, job)
    return job
  }

  return {
    catalog: null,
    sessionCatalogs: {},
    loading: false,
    loadedAt: 0,
    lastFailedAt: 0,
    ensure: (sessionId?: string | null) => {
      const now = Date.now()
      const state = get()
      const globalFresh = Boolean(state.catalog && now - state.loadedAt < SLASH_CATALOG_TTL_MS)
      const globalJob = globalFresh ? Promise.resolve(state.catalog) : (inflight ?? fetchGlobal())
      if (sessionId) {
        const entry = state.sessionCatalogs[sessionId]
        const sessionFresh = Boolean(entry && now - entry.loadedAt < SLASH_CATALOG_TTL_MS)
        if (!sessionFresh) void fetchSession(sessionId)
      }
      return globalJob
    },
    refresh: () => {
      sessionInflight.clear()
      set({ sessionCatalogs: {} })
      return fetchGlobal()
    },
    invalidate: () => {
      const active = Boolean(get().catalog || inflight)
      catalogGen += 1
      inflight = null
      sessionInflight.clear()
      set({ loadedAt: 0, sessionCatalogs: {} })
      if (active) void fetchGlobal()
    }
  }
})

/** Test helper: resets module-level inflight/gen trackers alongside store state. */
export interface LoadedSlash {
  kind: 'skill' | 'command'
  name: string
  command: string
  description: string
  start: number
  end: number
}

const SLASH_WORD_RE = /(^|[\s])(\/[A-Za-z0-9][A-Za-z0-9_.:-]*)(?=$|[\s])/g

/** Finds every recognized `/skill` or `/command` token currently in `text` (leading or whitespace-separated),
 *  matched against the loaded gateway catalog (`pairs`, `skills`, `canon`, `commands`) and Workstation's own local commands.
 *  Unrecognized tokens (typos, file paths like `/c/Users/...`) are ignored so only genuinely armed skills/commands light up. */
export function detectLoadedSlashes(text: string, catalog: SlashCatalog | null, ownNames?: ReadonlySet<string>): LoadedSlash[] {
  if (!text || !text.includes('/')) return []
  const byName = new Map<string, { kind: 'skill' | 'command'; name: string; description: string }>()
  if (catalog) {
    const metaMap = catalog.commands ?? DEFAULT_SLASH_META
    const skillsMap = catalog.skills ?? {}
    const descByKey = new Map<string, string>()
    for (const pair of catalog.pairs ?? []) {
      if (!Array.isArray(pair) || typeof pair[0] !== 'string') continue
      const bare = bareOf(pair[0])
      if (!bare) continue
      const key = `/${bare}`
      const lower = bare.toLowerCase()
      const desc = typeof pair[1] === 'string' ? pair[1] : ''
      descByKey.set(key.toLowerCase(), desc)
      const isSkill = Boolean(skillsMap[key] ?? skillsMap[bare] ?? skillsMap[key.toLowerCase()])
      if (!isSkill && !isRunnableSlash(key, metaMap, ownNames ?? new Set())) continue
      byName.set(lower, { kind: isSkill ? 'skill' : 'command', name: bare, description: desc })
    }
    for (const rawKey of Object.keys(skillsMap)) {
      const bare = bareOf(rawKey)
      if (!bare) continue
      const lower = bare.toLowerCase()
      if (!byName.has(lower)) byName.set(lower, { kind: 'skill', name: bare, description: descByKey.get(`/${lower}`) ?? '' })
    }
    for (const [aliasKey, targetKey] of Object.entries(catalog.canon ?? {})) {
      const bare = bareOf(aliasKey)
      const lower = bare.toLowerCase()
      if (!bare || byName.has(lower)) continue
      const key = `/${bare}`
      const target = String(targetKey ?? '')
      const allowed = Boolean(ownNames?.has(lower)) || (isRunnableSlash(key, metaMap, ownNames ?? new Set()) && (!target || isRunnableSlash(target, metaMap, ownNames ?? new Set())))
      if (!allowed) continue
      byName.set(lower, { kind: 'command', name: bare, description: descByKey.get(target.toLowerCase()) ?? '' })
    }
  }
  if (ownNames) {
    for (const raw of ownNames) {
      const key = raw.toLowerCase()
      if (!byName.has(key)) byName.set(key, { kind: 'command', name: raw, description: '' })
    }
  }
  if (byName.size === 0) return []
  const out: LoadedSlash[] = []
  const seen = new Set<string>()
  SLASH_WORD_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = SLASH_WORD_RE.exec(text)) !== null) {
    const token = m[2]
    const rawName = token.slice(1)
    const entry = byName.get(rawName.toLowerCase())
    if (!entry) continue
    const start = (m.index ?? 0) + m[1].length
    const end = start + token.length
    const key = `${entry.kind}:${entry.name.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ kind: entry.kind, name: entry.name, command: `/${entry.name}`, description: entry.description, start, end })
  }
  return out
}

/** Removes one loaded `/skill` or `/command` token from `text`, tidying adjacent spaces while leaving the rest of the draft intact. */
export function removeLoadedSlash(text: string, hit: Pick<LoadedSlash, 'start' | 'end'>): string {
  const before = text.slice(0, hit.start)
  const after = text.slice(hit.end)
  if (!before.trim()) return after.replace(/^[ \t]+/, '')
  if (!after.trim()) return before.replace(/[ \t]+$/, '')
  return `${before.replace(/[ \t]+$/, '')} ${after.replace(/^[ \t]+/, '')}`
}

/** Splits a user message that begins with a `/command` or `/skill` token into `{ command, rest }` for chip rendering. */
export function splitLeadingSlash(text: string): { command: string; name: string; rest: string } | null {
  const m = /^(\/([A-Za-z0-9][A-Za-z0-9_.:-]*))(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!m) return null
  // Ignore obvious POSIX paths like `/usr/local` or `/c/Users` where a second slash immediately follows.
  if (m[3]?.startsWith('/')) return null
  return { command: m[1], name: m[2], rest: m[3] ?? '' }
}

export function resetSlashCatalog(): void {
  inflight = null
  sessionInflight.clear()
  catalogGen += 1
  useSlashCatalog.setState({ catalog: null, sessionCatalogs: {}, loading: false, loadedAt: 0, lastFailedAt: 0 })
}
