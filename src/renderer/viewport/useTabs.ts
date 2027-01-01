import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import type { CapSection } from '../plugins/CapabilitiesTab'
import { type PluginTabId, pluginTabById } from '../plugins/registry'
import { useSettings } from '../settings/useSettings'
import { normalizeProfile, type BrowserProfile } from '../../shared/browserProfiles'
import { persistableFavicon, rememberHostFavicon } from '../../shared/favicon'
import { isSlot } from '../../shared/popout'
import { raiseFloat } from '../ui/host'
import { invalidatePreview } from '../ui/previewCache'
import { type LoadoutItem, webTabKey } from './loadouts'
import { MAIL } from './mail'

/** The slot of the browser window this page runs in (`?popout=3`, revision 51), or null in the Workstation window. A browser
 *  window keeps its tabs under a key of its own, so it never reads or overwrites the canvas's tabs. */
const windowQuery = typeof location === 'undefined' ? null : new URLSearchParams(location.search)
export const POPOUT_SLOT: string | null = (() => { const slot = windowQuery?.get('popout'); return isSlot(slot) ? slot : null })()
const TABS_KEY = POPOUT_SLOT ? `hermes-workstation:v1:popout-tabs:${POPOUT_SLOT}` : 'hermes-workstation:v1:tabs'
// A new browser window starts from the tab it was opened for, not from what an earlier window left under this slot.
if (POPOUT_SLOT && windowQuery?.get('fresh') === '1') { try { localStorage.removeItem(TABS_KEY) } catch { /* a blocked store only keeps the old tabs */ } }

export type MailAccount = 'outlook' | 'gmail' | 'gmail-work'
export type Tab =
  | { id: string; kind: 'graph' }
  | { id: string; kind: 'file'; path: string }
  | { id: string; kind: 'web'; url: string; title?: string; favicon?: string; profile?: BrowserProfile; keepAwake?: boolean }
  | { id: string; kind: 'mail'; account: MailAccount; url?: string; title?: string; favicon?: string; profile?: BrowserProfile; keepAwake?: boolean }
  /** Hermes settings. One at most, and never part of what the agent is told or can drive (see `isAgentTab`). */
  | { id: string; kind: 'settings' }
  /** Artifacts browser across recent sessions (images, files, links). */
  | { id: string; kind: 'artifacts' }
  /** Project: the open conversation's folder, its files and the git working tree. Never part of what the agent can drive. */
  | { id: string; kind: 'project' }
  /** A conversation open beside the one in the right column, with a store of its own. Named in the prompt tag, never driven or read by a session. */
  | { id: string; kind: 'chat'; sessionId: string }
  /** Capabilities manager (skills, plugins, MCP connectors, toolsets). */
  | { id: string; kind: 'capabilities'; section?: CapSection }
  /** Model Lab & Prompt Arena (stateless OpenRouter side-by-side comparison + workload telemetry). */
  | { id: string; kind: 'model-lab' }
  /** Multi-agent Kanban workbench (boards, tasks, dispatcher queue, workers, diagnostics). */
  | { id: string; kind: 'kanban' }
  /** Installed Hermes plugin canvas tab (built-in or manifest-discovered). */
  | { id: string; kind: 'plugin'; pluginId: PluginTabId }
  /** A Windows PowerShell on a real console. `n` tells several apart in the tab strip. The shell itself is not saved: a
   *  restored tab starts a new one when it is first shown. */
  | { id: string; kind: 'terminal'; n: number; cwd?: string }

const GRAPH: Tab = { id: 'graph', kind: 'graph' }
/** The name of a tab's own window (`TabFloat.tsx`), in the letters such a name may have. */
export const floatName = (id: string): string => `tab:${id.replace(/[^\w-]/g, '-').slice(0, 48)}`
/** The tab that comes into view when this one goes: the nearest before it that is in the strip. */
const beside = (tabs: Tab[], id: string, out: Record<string, boolean>): string => tabs.slice(0, tabs.findIndex(t => t.id === id)).filter(t => !out[t.id]).at(-1)?.id ?? GRAPH.id
/** Tabs closed in this window, newest last, for Reopen closed tab. Not terminals and conversations: a shell is over, and a conversation is in the list. */
const shut: Tab[] = []
export const hasClosed = (): boolean => shut.length > 0
/** A tab that left for another window was moved, not closed. */
export const notClosed = (id: string): void => { const at = shut.findIndex(t => t.id === id); if (at >= 0) shut.splice(at, 1) }
export function reopenClosed(): void {
  const tab = shut.pop()
  if (!tab) return
  const s = useTabs.getState()
  if (tab.kind === 'web') { const id = s.openWeb(tab.url, false, true, undefined, tab.profile); s.patchTab(id, { title: tab.title, favicon: tab.favicon }) }
  else if (tab.kind === 'mail') s.openMail(tab.account)
  else if (tab.kind === 'file') s.openFile(tab.path)
  else if (tab.kind === 'plugin') s.openPlugin(tab.pluginId)
  else if (tab.kind === 'capabilities') s.openCapabilities(tab.section)
  else if (tab.kind === 'settings') s.openSettings()
  else if (tab.kind === 'artifacts') s.openArtifacts()
  else if (tab.kind === 'project') s.openProject()
  else if (tab.kind === 'model-lab') s.openModelLab()
  else if (tab.kind === 'kanban') s.openKanban()
}

/** The tabs Hermes is told about and may drive over the tab bridge: pages, files and terminals. The graph, settings and
 *  workspace views are the window's own; settings in particular must stay completely out of the agent's reach. */
export const isAgentTab = (tab: { kind: string }): boolean => tab.kind === 'web' || tab.kind === 'mail' || tab.kind === 'file' || tab.kind === 'terminal'
const same = (a: string, b: string) => a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase()

/** The path a `file:` address names (percent-decoded; a UNC host kept), or null when it is not one or is malformed. */
export function fileUrlPath(url: string): string | null {
  if (!/^file:/i.test(url.trim())) return null
  try {
    const u = new URL(url.trim())
    const path = decodeURIComponent(u.pathname).replace(/^\/(?=[a-z]:)/i, '')
    return u.host && u.host !== 'localhost' ? `//${u.host}${path}` : path
  } catch { return null }
}

interface TabsState {
  tabs: Tab[]
  active: string
  dirty: Record<string, boolean> // unsaved file tabs; never persisted
  /** File tabs opened behind the tab in view (a file Hermes delivered while a page was in use) and not looked at yet. */
  fresh: Record<string, boolean>
  /** How often a file tab was asked for again: each time, its viewer reads the file again (it may have been rewritten). */
  rev: Record<string, number>
  /** The Hermes session that opened a tab over the tab bridge, by tab id. A tab without an entry belongs to the user. Never persisted. */
  owner: Record<string, string>
  /** Tabs to load although they have not been shown: a tab Hermes opened behind the one in view still has to have a page. */
  warm: Record<string, boolean>
  /** Tabs that stand in a window of their own (`TabFloat.tsx`): still tabs of this canvas, but not in its strip. Never persisted: after a restart they are back in it. */
  out: Record<string, boolean>
  setOut(id: string, on: boolean): void
  /** Opens a file in the canvas, or goes back to its tab. `quiet` leaves the tab in view where it is. `id` preserves a tab's id across popout windows. */
  openFile(path: string, quiet?: boolean, id?: string): string
  /** `quiet` opens behind the tab in view (marked new, and loaded). `always` opens another tab even if the address is open. `profile` selects Work vs Personal partition. Returns the tab's id. */
  /** `id`: the id a tab arrives with from another window of the app (it keeps its number for Hermes); ignored when a tab here already has it. */
  openWeb(url: string, quiet?: boolean, always?: boolean, id?: string, profile?: BrowserProfile): string
  openMail(account: MailAccount, quiet?: boolean, id?: string): string
  openSettings(page?: string, subpage?: string): void
  openArtifacts(quiet?: boolean): string
  openProject(quiet?: boolean): string
  /** The tab of the conversation `sessionId`, made if it has none; `quiet` leaves the tab in view where it is. */
  openChat(sessionId: string, quiet?: boolean): string
  /** The conversation a chat tab shows changed (a branch made in it). */
  setChatSession(id: string, sessionId: string): void
  openCapabilities(section?: CapSection, quiet?: boolean): string
  openModelLab(quiet?: boolean): string
  openKanban(quiet?: boolean): string
  openPlugin(pluginId: PluginTabId, quiet?: boolean): string
  openTerminal(quiet?: boolean, cwd?: string): string
  /** Opens every missing tab from a saved loadout in one update (lazy-loaded like restored tabs), places loadout tabs in their exact saved canvas rail order (1..N after Graph) while preserving extra open tabs after them, and activates the saved active tab or first opened tab. */
  applyLoadout(items: readonly LoadoutItem[], activeIndex?: number): { opened: number; existing: number; firstId: string | null }
  /** Records which Hermes session opened a tab. */
  own(id: string, session: string): void
  /** Has a tab load without being shown. */
  warmUp(id: string): void
  /** Releases the background warm hold on slept tabs so they can unmount until clicked or driven again. */
  coolDown(ids: readonly string[]): void
  /** Text files that changed on disk: their tabs read them again, unless a tab holds edits that have not been saved. */
  refresh(paths: string[]): void
  patchTab(id: string, patch: { url?: string; title?: string; favicon?: string; profile?: BrowserProfile; keepAwake?: boolean }): void
  close(id: string): void
  /** Inserts a browser tab transferred from another Workstation or popout window at `insertAt` (or the end), preserving its id, title, icon, profile and Hermes owner. */
  receiveTab(tab: import('../../shared/popout').PopoutTab, insertAt?: number): string
  /** Puts a tab at `toIndex` (its index after the move). The graph tab stays first: it cannot be moved and no tab goes before it. */
  move(id: string, toIndex: number): void
  activate(id: string): void
  setDirty(id: string, dirty: boolean): void
}

export const useTabs = create<TabsState>()(
  persist(
    (set, get) => {
      // Opened quietly a tab stays behind the one in view: it is marked new and loaded all the same.
      const add = (tab: Tab, quiet = false): string => {
        set(s => ({ tabs: [...s.tabs, tab], active: quiet ? s.active : tab.id, ...(quiet ? { fresh: { ...s.fresh, [tab.id]: true }, warm: { ...s.warm, [tab.id]: true } } : {}) }))
        return tab.id
      }
      // The id a tab brought from another window of the app, unless a tab here has it already.
      const arriving = (id: string | undefined): string => (id && !get().tabs.some(t => t.id === id) ? id : crypto.randomUUID())
      const show = (id: string, quiet: boolean): string => { if (!quiet) get().activate(id); else get().warmUp(id); return id }
      return {
        tabs: [GRAPH],
        active: GRAPH.id,
        dirty: {},
        fresh: {},
        rev: {},
        owner: {},
        warm: {},
        out: {},
        setOut: (id, on) => set(s => {
          if (Boolean(s.out[id]) === on) return s
          const { [id]: _was, ...rest } = s.out, out = on ? { ...rest, [id]: true } : rest
          return { out, active: on && s.active === id ? beside(s.tabs, id, out) : s.active }
        }),
        own: (id, session) => set(s => ({ owner: { ...s.owner, [id]: session } })),
        warmUp: id => set(s => (s.warm[id] ? s : { warm: { ...s.warm, [id]: true } })),
        coolDown: ids => set(s => {
          let next: Record<string, boolean> | null = null
          for (const id of ids) {
            if (!s.warm[id]) continue
            next ??= { ...s.warm }
            delete next[id]
          }
          return next ? { warm: next } : s
        }),
        refresh: paths => {
          for (const p of paths) invalidatePreview(p)
          set(s => {
            const hit = s.tabs.filter(t => t.kind === 'file' && !s.dirty[t.id] && paths.some(path => same(path, t.path)))
            return hit.length ? { rev: { ...s.rev, ...Object.fromEntries(hit.map(t => [t.id, (s.rev[t.id] ?? 0) + 1])) } } : s
          })
        },
        openFile: (path, quiet = false, incomingId) => {
          // A file link/download opened inside a popout window (no transferred tab id) still opens in the Workstation's canvas.
          if (POPOUT_SLOT && !incomingId) { void window.shell.popout.dock({ kind: 'file', path }).catch(() => {}); return '' }
          const found = get().tabs.find(t => t.kind === 'file' && same(t.path, path))
          const id = found?.id ?? arriving(incomingId)
          set(s => ({
            tabs: found ? s.tabs : [...s.tabs, { id, kind: 'file', path }],
            active: quiet ? s.active : id,
            rev: found ? { ...s.rev, [id]: (s.rev[id] ?? 0) + 1 } : s.rev,
            // Opened behind the tab in view it is marked new; brought up, by any route, it no longer is.
            fresh: quiet ? (s.active !== id ? { ...s.fresh, [id]: true } : s.fresh) : s.fresh[id] ? { ...s.fresh, [id]: false } : s.fresh
          }))
          return id
        },
        openWeb: (url, quiet = false, always = false, id, profile) => {
          const prof = normalizeProfile(profile)
          const found = url === 'about:blank' || always ? undefined : get().tabs.find(t => t.kind === 'web' && t.url === url && normalizeProfile(t.profile) === prof)
          return found ? show(found.id, quiet) : add({ id: arriving(id), kind: 'web', url, ...(prof === 'personal' ? { profile: prof } : {}) }, quiet)
        },
        // One tab per mailbox: opening Outlook twice would mean two sign-in states.
        openMail: (account, quiet = false, id) => {
          const found = get().tabs.find(t => t.kind === 'mail' && t.account === account)
          const prof = MAIL[account]?.profile
          return found ? show(found.id, quiet) : add({ id: arriving(id), kind: 'mail', account, ...(prof === 'personal' ? { profile: prof } : {}) }, quiet)
        },
        openSettings: (page?: string, subpage?: string) => {
          if (page) useSettings.getState().setPage(page, subpage)
          const found = get().tabs.find(t => t.kind === 'settings')
          if (found) get().activate(found.id)
          else add({ id: 'settings', kind: 'settings' })
        },
        openArtifacts: (quiet = false) => {
          const found = get().tabs.find(t => t.kind === 'artifacts')
          return found ? show(found.id, quiet) : add({ id: 'artifacts', kind: 'artifacts' }, quiet)
        },
        openProject: (quiet = false) => {
          const found = get().tabs.find(t => t.kind === 'project')
          return found ? show(found.id, quiet) : add({ id: 'project', kind: 'project' }, quiet)
        },
        openChat: (sessionId, quiet = false) => {
          const found = get().tabs.find(t => t.kind === 'chat' && t.sessionId === sessionId)
          return found ? show(found.id, quiet) : add({ id: crypto.randomUUID(), kind: 'chat', sessionId }, quiet)
        },
        setChatSession: (id, sessionId) => set(s => ({ tabs: s.tabs.map(t => (t.id === id && t.kind === 'chat' ? { ...t, sessionId } : t)) })),
        openCapabilities: (section, quiet = false) => {
          const found = get().tabs.find(t => t.kind === 'capabilities')
          if (found) {
            if (section && found.section !== section) {
              set(s => ({ tabs: s.tabs.map(t => (t.id === found.id && t.kind === 'capabilities' ? { ...t, section } : t)) }))
            }
            return show(found.id, quiet)
          }
          return add({ id: 'capabilities', kind: 'capabilities', ...(section ? { section } : {}) }, quiet)
        },
        openModelLab: (quiet = false) => {
          const found = get().tabs.find(t => t.kind === 'model-lab')
          return found ? show(found.id, quiet) : add({ id: 'model-lab', kind: 'model-lab' }, quiet)
        },
        openKanban: (quiet = false) => {
          const found = get().tabs.find(t => t.kind === 'kanban')
          return found ? show(found.id, quiet) : add({ id: 'kanban', kind: 'kanban' }, quiet)
        },
        openPlugin: (pluginId, quiet = false) => {
          const id = `plugin:${pluginId}`
          const found = get().tabs.find(t => t.id === id)
          return found ? show(found.id, quiet) : add({ id, kind: 'plugin', pluginId }, quiet)
        },
        // Every terminal is a new shell; the number is one past the highest in use, so a closed tab's number can come back.
        openTerminal: (quiet = false, cwd) => add({ id: crypto.randomUUID(), kind: 'terminal', ...(cwd ? { cwd } : {}), n: 1 + Math.max(0, ...get().tabs.map(t => (t.kind === 'terminal' ? t.n : 0))) }, quiet),
        applyLoadout: (items, activeIndex) => {
          const cur = get().tabs
          const pool = [...cur]
          let opened = 0
          let existing = 0
          let firstOpenedId: string | null = null
          let firstMatchedId: string | null = null
          let reusedTerminals = 0
          const openTerminals = cur.filter(t => t.kind === 'terminal')
          const orderedLoadout: Tab[] = []
          const usedIds = new Set<string>()

          for (const item of items) {
            let found: Tab | undefined
            if (item.kind === 'web') {
              const key = webTabKey(item.url)
              const prof = normalizeProfile(item.profile)
              found = pool.find(t => !usedIds.has(t.id) && t.kind === 'web' && webTabKey(t.url) === key && normalizeProfile(t.profile) === prof)
            } else if (item.kind === 'mail') {
              found = pool.find(t => !usedIds.has(t.id) && t.kind === 'mail' && t.account === item.account)
            } else if (item.kind === 'file') {
              found = pool.find(t => !usedIds.has(t.id) && t.kind === 'file' && same(t.path, item.path))
            } else if (item.kind === 'artifacts') {
              found = pool.find(t => !usedIds.has(t.id) && t.kind === 'artifacts')
            } else if (item.kind === 'project') {
              found = pool.find(t => !usedIds.has(t.id) && t.kind === 'project')
            } else if (item.kind === 'capabilities') {
              found = pool.find(t => !usedIds.has(t.id) && t.kind === 'capabilities')
            } else if (item.kind === 'model-lab') {
              found = pool.find(t => !usedIds.has(t.id) && t.kind === 'model-lab')
            } else if (item.kind === 'kanban') {
              found = pool.find(t => !usedIds.has(t.id) && t.kind === 'kanban')
            } else if (item.kind === 'plugin') {
              found = pool.find(t => !usedIds.has(t.id) && t.kind === 'plugin' && t.pluginId === item.pluginId)
            } else if (item.kind === 'terminal') {
              if (reusedTerminals < openTerminals.length) {
                found = openTerminals[reusedTerminals]
                reusedTerminals += 1
              }
            }

            if (found) {
              existing += 1
              usedIds.add(found.id)
              orderedLoadout.push(found)
              if (!firstMatchedId) firstMatchedId = found.id
              continue
            }

            let created: Tab
            if (item.kind === 'web') {
              created = { id: crypto.randomUUID(), kind: 'web', url: item.url, ...(item.label ? { title: item.label } : {}), ...(item.profile === 'personal' ? { profile: item.profile } : {}) }
            } else if (item.kind === 'mail') {
              const prof = MAIL[item.account]?.profile
              created = { id: crypto.randomUUID(), kind: 'mail', account: item.account, ...(prof === 'personal' ? { profile: prof } : {}) }
            } else if (item.kind === 'file') {
              created = { id: crypto.randomUUID(), kind: 'file', path: item.path }
            } else if (item.kind === 'artifacts') {
              created = { id: 'artifacts', kind: 'artifacts' }
            } else if (item.kind === 'project') {
              created = { id: 'project', kind: 'project' }
            } else if (item.kind === 'capabilities') {
              created = { id: 'capabilities', kind: 'capabilities', ...(item.section ? { section: item.section } : {}) }
            } else if (item.kind === 'model-lab') {
              created = { id: 'model-lab', kind: 'model-lab' }
            } else if (item.kind === 'kanban') {
              created = { id: 'kanban', kind: 'kanban' }
            } else if (item.kind === 'plugin') {
              created = { id: `plugin:${item.pluginId}`, kind: 'plugin', pluginId: item.pluginId }
            } else if (item.kind === 'terminal') {
              const n = 1 + Math.max(0, ...pool.map(t => (t.kind === 'terminal' ? t.n : 0)), ...orderedLoadout.map(t => (t.kind === 'terminal' ? t.n : 0)))
              created = { id: crypto.randomUUID(), kind: 'terminal', n }
            } else continue // a kind this build does not know (a stored loadout from elsewhere) is never a shell
            usedIds.add(created.id)
            orderedLoadout.push(created)
            opened += 1
            if (!firstOpenedId) firstOpenedId = created.id
          }

          // Place loadout tabs in their exact saved canvas rail order right after Graph (1..N), preserving any extra open tabs after them.
          const graph = cur[0]?.kind === 'graph' ? [cur[0]] : []
          const extras = cur.filter(t => t.kind !== 'graph' && !usedIds.has(t.id))
          const next = [...graph, ...orderedLoadout, ...extras]
          const savedTarget = typeof activeIndex === 'number' && Number.isInteger(activeIndex) && activeIndex >= 0 && activeIndex < orderedLoadout.length
            ? orderedLoadout[activeIndex].id
            : null
          const targetId = savedTarget ?? firstOpenedId ?? firstMatchedId
          if (orderedLoadout.length > 0 || targetId) {
            set(s => ({
              tabs: next,
              active: targetId ?? s.active,
              fresh: targetId && s.fresh[targetId] ? { ...s.fresh, [targetId]: false } : s.fresh
            }))
          }
          return { opened, existing, firstId: targetId }
        },
        patchTab: (id, patch) => set(s => ({ tabs: s.tabs.map(t => (t.id === id && (t.kind === 'web' || t.kind === 'mail') ? { ...t, ...patch } : t)) })),
        close: id =>
          set(s => {
            const index = s.tabs.findIndex(t => t.id === id)
            if (index < 1) return s // the graph tab is first and permanent
            const { [id]: _gone, ...dirty } = s.dirty
            const { [id]: _owner, ...owner } = s.owner
            const { [id]: _warm, ...warm } = s.warm
            const { [id]: _out, ...out } = s.out
            const tab = s.tabs[index]
            if (tab.kind !== 'terminal' && tab.kind !== 'chat') { shut.push(tab); if (shut.length > 25) shut.shift() }
            return { tabs: s.tabs.filter(t => t.id !== id), dirty, owner, warm, out, active: s.active === id ? beside(s.tabs, id, s.out) : s.active }
          }),
        receiveTab: (tab, insertAt) => {
          const state = get()
          const id = tab.kind === 'web'
            ? state.openWeb(tab.url, false, true, tab.id, tab.profile)
            : tab.kind === 'mail'
              ? state.openMail(tab.account, false, tab.id)
              : state.openFile(tab.path, false, tab.id ?? crypto.randomUUID())
          if (tab.kind !== 'file' && (tab.title || tab.favicon || (tab.kind === 'mail' && tab.url))) {
            get().patchTab(id, {
              ...(tab.kind === 'mail' && tab.url ? { url: tab.url } : {}),
              ...(tab.title ? { title: tab.title } : {}),
              ...(tab.favicon ? { favicon: tab.favicon } : {})
            })
          }
          if (tab.owner) get().own(id, tab.owner)
          if (typeof insertAt === 'number' && Number.isInteger(insertAt)) {
            get().move(id, Math.max(1, Math.min(get().tabs.length - 1, insertAt)))
          }
          get().activate(id)
          return id
        },
        move: (id, toIndex) =>
          set(s => {
            const from = s.tabs.findIndex(t => t.id === id)
            const to = Math.max(1, Math.min(s.tabs.length - 1, Math.trunc(toIndex)))
            if (from < 1 || !Number.isFinite(to) || to === from) return s
            const tabs = [...s.tabs]
            tabs.splice(to, 0, tabs.splice(from, 1)[0])
            return { tabs }
          }),
        // One in a window of its own comes up there, without the keyboard: Hermes may be the one asking.
        activate: id => get().out[id] ? void raiseFloat(floatName(id), true) : set(s => (s.tabs.some(t => t.id === id) ? { active: id, fresh: s.fresh[id] ? { ...s.fresh, [id]: false } : s.fresh } : s)),
        setDirty: (id, dirty) => set(s => (!!s.dirty[id] === dirty ? s : { dirty: { ...s.dirty, [id]: dirty } }))
      }
    },
    {
      name: TABS_KEY,
      storage: createJSONStorage(() => localStorage),
      // Paths and URLs only: no titles, no unsaved text. A page tab keeps its icon's address (never an inline image), browser profile, and keep-awake pin, so it shows before the page loads.
      partialize: s => ({ tabs: s.tabs.map(t => { const favicon = t.kind === 'web' || t.kind === 'mail' ? persistableFavicon(t.favicon, t.url) : undefined; const keepAwake = (t.kind === 'web' || t.kind === 'mail') && typeof t.keepAwake === 'boolean' ? { keepAwake: t.keepAwake } : {}; return t.kind === 'web' ? { id: t.id, kind: t.kind, url: t.url, ...(favicon ? { favicon } : {}), ...(t.profile === 'personal' ? { profile: t.profile } : {}), ...keepAwake } : t.kind === 'mail' ? { id: t.id, kind: t.kind, account: t.account, ...(favicon ? { favicon } : {}), ...keepAwake } : t }), active: s.active }),
      merge: (saved, current) => {
        const s = saved as Partial<TabsState> | undefined
        const ok = Array.isArray(s?.tabs) && s.tabs[0]?.kind === 'graph' && s.tabs.some(t => t.id === s.active)
        return ok ? { ...current, tabs: s!.tabs!, active: s!.active! } : current
      }
    }
  )
)

// `quiet` only when it is exactly true: used as a callback (a forEach, an event), a stray second argument must not mean quiet.
export const openFile = (path: string, quiet?: boolean) => useTabs.getState().openFile(path, quiet === true)
// One argument only, on purpose: used as callbacks, and a stray second argument must not mean quiet.
export const openWeb = (url: string, profile?: BrowserProfile) => useTabs.getState().openWeb(url, false, false, undefined, profile)
export const openMail = (account: MailAccount) => useTabs.getState().openMail(account)
export const openSettings = (page?: string, subpage?: string) => useTabs.getState().openSettings(page, subpage)
export const openArtifacts = () => useTabs.getState().openArtifacts()
export const openProject = () => useTabs.getState().openProject()
export const openCapabilities = (section?: CapSection) => useTabs.getState().openCapabilities(section)
export const openModelLab = () => useTabs.getState().openModelLab()
export const openKanban = () => useTabs.getState().openKanban()
export const openPlugin = (pluginId: PluginTabId) => useTabs.getState().openPlugin(pluginId)
export const openTerminal = (cwd?: string) => useTabs.getState().openTerminal(false, cwd)
export const applyLoadout = (items: readonly LoadoutItem[], activeIndex?: number) => useTabs.getState().applyLoadout(items, activeIndex)
export const close = (id: string) => useTabs.getState().close(id)
export const activate = (id: string) => useTabs.getState().activate(id)

/** Resolves the effective browser profile for a web or mail tab (defaults to `work`; `gmail` mail defaults to `personal`). */
export const tabProfile = (tab: Extract<Tab, { kind: 'web' | 'mail' }>): BrowserProfile =>
  tab.profile ? normalizeProfile(tab.profile) : tab.kind === 'mail' ? (MAIL[tab.account]?.profile ?? 'work') : 'work'

/** A file tab registers how to save itself, so closing from the tab strip can offer "Save and close". */
export const savers = new Map<string, () => Promise<boolean>>()
/** A text file tab registers how to read what its editor holds, edits that have not been saved included. */
export const buffers = new Map<string, () => string | null>()
/** Whether a file tab's file is one of Hermes's own (read-only here), as its tab learned when it read it. The bridge asks this
 *  instead of reading the file again: a second read would move the editor's baseline for its save-conflict check. */
export const hermesOwned = new Map<string, boolean>()

export const tabTitle = (tab: Tab): string => {
  if (tab.kind === 'graph') return 'Graph'
  if (tab.kind === 'settings') return 'Settings'
  if (tab.kind === 'artifacts') return 'Artifacts'
  if (tab.kind === 'project') return 'Project'
  if (tab.kind === 'chat') return 'Conversation' // the strip shows the session's own title (`ChatTabLabel`); the bridge and the tag never name it
  if (tab.kind === 'capabilities') return 'Capabilities'
  if (tab.kind === 'model-lab') return 'Model Lab'
  if (tab.kind === 'kanban') return 'Kanban'
  if (tab.kind === 'plugin') return pluginTabById(tab.pluginId)?.title ?? tab.pluginId
  if (tab.kind === 'terminal') return tab.n > 1 ? `PowerShell ${tab.n}` : 'PowerShell'
  if (tab.kind === 'file') return tab.path.split(/[\\/]/).pop() || tab.path
  if (tab.kind === 'mail') return tab.title || MAIL[tab.account]?.label || 'Mail'
  if (tab.title) return tab.title
  try { return new URL(tab.url).host || 'New tab' } catch { return 'New tab' }
}

/** Where a dragged tab ends up (its index once taken out of the strip) when dropped on the left or right half of tab `over`. */
export const dropIndex = (from: number, over: number, after: boolean): number => { const slot = over + (after ? 1 : 0); return slot > from ? slot - 1 : slot }

// The icon address last seen for each site (newest last, 300 at most): a tab whose page has not loaded yet (restored, opened behind, from a loadout) shows its site's icon.
const KNOWN_FAVICONS = 'hermes-workstation:v1:favicons'
let known: Record<string, string> | null = null
const knownFavicons = (): Record<string, string> => {
  if (!known) {
    try {
      const saved = JSON.parse(localStorage.getItem(KNOWN_FAVICONS) ?? '{}') as unknown
      known = saved && typeof saved === 'object' && !Array.isArray(saved) ? Object.fromEntries(Object.entries(saved).filter(([, v]) => persistableFavicon(v))) as Record<string, string> : {}
    } catch { known = {} }
  }
  return known
}
export const knownFavicon = (host: string): string | undefined => (host ? Object.hasOwn(knownFavicons(), host) ? knownFavicons()[host] : undefined : undefined)
export function rememberFavicon(host: string, favicon: string): void {
  known = null // read the stored map again first: another window of the app may have added hosts since
  const next = rememberHostFavicon(knownFavicons(), host, favicon)
  if (next === known) return
  known = next
  try { localStorage.setItem(KNOWN_FAVICONS, JSON.stringify(next)) } catch { /* private mode or full: the map stays in memory */ }
}
