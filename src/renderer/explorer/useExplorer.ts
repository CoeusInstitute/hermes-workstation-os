import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { ATTR, baseName, compileQuery, type FxChecked, type FxConflict, type FxEntry, type FxFound, type FxPlaces, type FxProgress, type FxResult, type FxSort, NOT_A_FOLDER, parentOf, samePath, sortEntries, tidyPath, unpack } from '../../shared/explorer'
import type { FloatPlace } from '../../shared/float'
import type { Frame } from '../ui/frame'
import { raiseFloat } from '../ui/host'
import { ipcMessage } from '../ui/ipcMessage'
import { dropIndex, savers, useTabs } from '../viewport/useTabs'

/** The file explorer's windows and what each of their tabs shows. Layouts, workspaces, pins and saved searches are kept in
 *  localStorage; listings and selections are not. Hermes reads and drives this same store (`explorerBridge.ts`). */

export type FxView = 'details' | 'grid' | 'columns'
export interface FxTab { id: string; path: string; view: FxView; by: FxSort; desc: boolean; query: string; /** Everything below the folder, not only what lies in it. */ deep: boolean }
export interface FxPane { id: string; tabs: FxTab[]; active: string }
export interface FxLayout { panes: FxPane[]; focus: string; side: boolean; preview: boolean; tile: number; compact: boolean; hidden: boolean; /** Widths the user dragged. None: the sidebar's usual one, and a preview sized to its file. */ sideW?: number; previewW?: number }
export interface FxWindow extends FxLayout { id: string; frame: Frame; /** Where its own window stands, when it has one (`ui/floatWindow.tsx`). */ place?: FloatPlace | null; workspace: string | null }
export interface FxWorkspace { id: string; name: string; layout: FxLayout }
export interface FxSmart { id: string; name: string; path: string; query: string }

/** What a tab has loaded. `path` is the folder the entries are from: it follows the tab's own path once they have arrived. */
export interface FxLive {
  path: string; entries: FxEntry[]; busy: boolean; error: string; stamp: number; seq: string
  found: Omit<FxFound, 'names' | 'size' | 'mtime' | 'attr'> | null
  sel: ReadonlySet<string>; cur: string | null; anchor: string | null
  back: string[]; fwd: string[]; rename: string | null
}
export interface FxAsking { kind: 'copy' | 'move'; paths: string[]; dir: string; conflicts: string[] }
export interface FxProposal { id: string; why: string; changes: FxChecked[]; state: 'waiting' | 'applying' | 'applied' | 'declined'; result?: FxResult }

const id = () => crypto.randomUUID()
const NONE: ReadonlySet<string> = new Set()
const EMPTY: FxLive = { path: '', entries: [], busy: false, error: '', stamp: 0, seq: '', found: null, sel: NONE, cur: null, anchor: null, back: [], fwd: [], rename: null }
export const MAX_WINDOWS = 6
export const previewTab = (windowId: string) => `fx:${windowId}` // the id its preview's viewer keeps edits under

const newTab = (path = '', from?: FxTab): FxTab => ({ id: id(), path, view: from?.view ?? 'details', by: from?.by ?? 'name', desc: from?.desc ?? false, query: '', deep: false })
const newPane = (path = '', from?: FxTab): FxPane => { const tab = newTab(path, from); return { id: id(), tabs: [tab], active: tab.id } }
const newLayout = (): FxLayout => { const pane = newPane(); return { panes: [pane], focus: pane.id, side: true, preview: true, tile: 144, compact: true, hidden: false } }
/** A stored layout with ids of its own, so one workspace can be open in two windows. */
export function freshLayout(l: FxLayout): FxLayout {
  const panes = l.panes.map(p => { const tabs = p.tabs.map(t => ({ ...t, id: id() })); return { id: id(), tabs, active: tabs[Math.max(0, p.tabs.findIndex(t => t.id === p.active))].id } })
  return { panes, focus: panes[Math.max(0, l.panes.findIndex(p => p.id === l.focus))].id, side: l.side, preview: l.preview, tile: l.tile, compact: l.compact, hidden: l.hidden, sideW: l.sideW, previewW: l.previewW }
}
const layoutOf = ({ panes, focus, side, preview, tile, compact, hidden, sideW, previewW }: FxLayout): FxLayout => ({ panes, focus, side, preview, tile, compact, hidden, sideW, previewW })

interface FxStore {
  windows: FxWindow[] // the last one is in front
  live: Record<string, FxLive>
  places: FxPlaces | null
  workspaces: FxWorkspace[]
  pins: string[] // the sidebar's shortcuts in user order; Desktop, Downloads and the rest are ordinary pins the user can remove
  seeded: boolean // those first ones have been put there
  smart: FxSmart[]
  last: FxLayout | null
  lastFrame: Frame | null
  lastPlace: FloatPlace | null // a window of its own opens as one again
  jobs: Record<string, FxProgress>
  asking: FxAsking | null
  proposal: FxProposal | null
  agentAt: number // when Hermes last acted here
  agentWin: string // the window it acts in, until its turn is over
}
export const useExplorer = create<FxStore>()(persist((): FxStore => ({
  windows: [], live: {}, places: null, workspaces: [], pins: [], seeded: false, smart: [], last: null, lastFrame: null, lastPlace: null, jobs: {}, asking: null, proposal: null, agentAt: 0, agentWin: ''
}), {
  name: 'hermes-workstation:v1:explorer', version: 1, storage: createJSONStorage(() => localStorage),
  partialize: s => ({ workspaces: s.workspaces, pins: s.pins, seeded: s.seeded, smart: s.smart, last: s.last, lastFrame: s.lastFrame, lastPlace: s.lastPlace }) as FxStore
}))
const { getState: get, setState: set } = useExplorer

const words = (error: unknown) => ipcMessage(error).replace(/^Error: /, '')
export const toast = (text: string, undo = false) => window.dispatchEvent(new CustomEvent('hw:toast', { detail: undo ? { text, actionLabel: 'Undo', onAction: () => void undoLast() } : text }))

// ---- finding and changing one window, pane or tab ----

export const frontWindow = (): FxWindow | undefined => get().windows.at(-1)
export const focusedPane = (w: FxWindow): FxPane => w.panes.find(p => p.id === w.focus) ?? w.panes[0]
export const activeTab = (p: FxPane): FxTab => p.tabs.find(t => t.id === p.active) ?? p.tabs[0]
export const liveOf = (tabId: string): FxLive => get().live[tabId] ?? EMPTY
const allTabs = () => get().windows.flatMap(w => w.panes.flatMap(p => p.tabs))
const tabById = (tabId: string) => allTabs().find(t => t.id === tabId)

export const patchWindow = (windowId: string, patch: Partial<FxWindow>) => set(s => ({ windows: s.windows.map(w => (w.id === windowId ? { ...w, ...patch } : w)) }))
const patchPane = (paneId: string, change: (p: FxPane) => FxPane) => set(s => ({ windows: s.windows.map(w => (w.panes.some(p => p.id === paneId) ? { ...w, panes: w.panes.map(p => (p.id === paneId ? change(p) : p)) } : w)) }))
export const patchTab = (tabId: string, patch: Partial<FxTab>) => set(s => ({ windows: s.windows.map(w => (w.panes.some(p => p.tabs.some(t => t.id === tabId)) ? { ...w, panes: w.panes.map(p => ({ ...p, tabs: p.tabs.map(t => (t.id === tabId ? { ...t, ...patch } : t)) })) } : w)) }))
export const patchLive = (tabId: string, patch: Partial<FxLive>) => set(s => ({ live: { ...s.live, [tabId]: { ...(s.live[tabId] ?? EMPTY), ...patch } } }))

// ---- windows ----

let wired = false
function wire(): void {
  if (wired || !window.fx) return
  wired = true
  window.fx.onFound(onFound)
  window.fx.onProgress(p => set(s => (s.jobs[p.id] ? { jobs: { ...s.jobs, [p.id]: p } } : s)))
  // What is on screen is kept: as the layout of the next window, and in the workspace a window is showing.
  let timer: ReturnType<typeof setTimeout> | undefined
  useExplorer.subscribe((s, before) => {
    if (s.windows === before.windows || !s.windows.length) return
    clearTimeout(timer)
    timer = setTimeout(() => set(now => {
      const front = now.windows.at(-1)
      if (!front) return now
      return { last: layoutOf(front), lastFrame: front.frame, lastPlace: front.place ?? null, workspaces: now.workspaces.map(ws => { const w = [...now.windows].reverse().find(x => x.workspace === ws.id); return w ? { ...ws, layout: layoutOf(w) } : ws }) }
    }), 400)
  })
}
export const loadPlaces = () => void window.fx?.places().then(places => set(s => (s.seeded ? { places } : { places, seeded: true, pins: [...s.pins, ...places.home.map(h => h.path).filter(p => !s.pins.some(q => samePath(p, q)))] }))).catch(e => toast(words(e)))

/** Opens an explorer window, at a folder when one is named, else as the last one was left. Answers its id. */
export function openExplorer(path?: string, select?: string): string {
  wire()
  const { windows, last, lastFrame, lastPlace } = get()
  if (windows.length >= MAX_WINDOWS) { toast(`${MAX_WINDOWS} explorer windows are open already.`); const front = windows.at(-1)!; if (path !== undefined) go(activeTab(focusedPane(front)).id, path, select); return front.id }
  const layout = last ? freshLayout(last) : newLayout()
  const step = windows.length * 28
  const w = lastFrame?.w ?? Math.min(1080, window.innerWidth - 80), h = lastFrame?.h ?? Math.min(680, window.innerHeight - 120)
  const frame = { w, h, x: (lastFrame?.x ?? Math.round((window.innerWidth - w) / 2)) + step, y: (lastFrame?.y ?? Math.round((window.innerHeight - h) / 3)) + step }
  const made: FxWindow = { ...layout, id: id(), frame, place: lastPlace && { ...lastPlace, x: lastPlace.x + step, y: lastPlace.y + step }, workspace: null }
  set({ windows: [...windows, made] })
  loadPlaces()
  for (const pane of made.panes) { const tab = activeTab(pane); if (pane.id === made.focus && path !== undefined) go(tab.id, path, select); else void load(tab.id) }
  return made.id
}
/** Ctrl+Shift+E: the front window comes up, or one opens. */
export function showExplorer(path?: string, select?: string): string {
  const front = frontWindow()
  if (!front) return openExplorer(path, select)
  if (path !== undefined) go(activeTab(focusedPane(front)).id, path, select)
  raiseFloat(`fx:${front.id}`, Date.now() - get().agentAt < 2000)
  return front.id
}
export function closeExplorer(windowId: string): boolean {
  if (useTabs.getState().dirty[previewTab(windowId)]) { toast('The file in the preview has edits that are not saved. Save or discard them first.'); return false }
  for (const tab of get().windows.find(w => w.id === windowId)?.panes.flatMap(p => p.tabs) ?? []) forget(tab.id)
  set(s => ({ windows: s.windows.filter(w => w.id !== windowId) }))
  if (!get().windows.length && !Object.keys(get().jobs).length) window.fx?.idle()
  return true
}
export const raise = (windowId: string) => { if (get().windows.at(-1)?.id !== windowId) set(s => ({ windows: [...s.windows.filter(w => w.id !== windowId), ...s.windows.filter(w => w.id === windowId)] })) }

function forget(tabId: string): void {
  const live = get().live[tabId]
  if (live?.busy && live.seq) window.fx?.stopSearch(live.seq)
  set(s => { const { [tabId]: _gone, ...rest } = s.live; return { live: rest } })
}

// ---- workspaces ----

const putLayout = (windowId: string, layout: FxLayout, workspace: string | null) => {
  for (const tab of get().windows.find(w => w.id === windowId)?.panes.flatMap(p => p.tabs) ?? []) forget(tab.id)
  const fresh = freshLayout(layout)
  patchWindow(windowId, { ...fresh, workspace })
  for (const pane of fresh.panes) void load(activeTab(pane).id)
}
export function saveWorkspace(windowId: string, name: string): void {
  const w = get().windows.find(x => x.id === windowId)
  if (!w || !name.trim()) return
  const ws: FxWorkspace = { id: id(), name: name.trim().slice(0, 60), layout: layoutOf(w) }
  set(s => ({ workspaces: [...s.workspaces, ws] }))
  patchWindow(windowId, { workspace: ws.id })
}
export function openWorkspace(windowId: string, workspaceId: string | null): void {
  const w = get().windows.find(x => x.id === windowId)
  if (!w || w.workspace === workspaceId) return
  // What this window shows now belongs to the workspace it leaves.
  set(s => ({ workspaces: s.workspaces.map(ws => (ws.id === w.workspace ? { ...ws, layout: layoutOf(w) } : ws)) }))
  const next = get().workspaces.find(ws => ws.id === workspaceId)
  if (next) putLayout(windowId, next.layout, next.id); else patchWindow(windowId, { workspace: null })
}
export const removeWorkspace = (workspaceId: string) => set(s => ({ workspaces: s.workspaces.filter(ws => ws.id !== workspaceId), windows: s.windows.map(w => (w.workspace === workspaceId ? { ...w, workspace: null } : w)) }))

// ---- panes and tabs ----

const closed: string[] = [] // folders of closed tabs, newest last
export function addTab(paneId: string, path = '', front = true): void {
  const pane = get().windows.flatMap(w => w.panes).find(p => p.id === paneId)
  if (!pane) return
  const tab = newTab(path, activeTab(pane))
  patchPane(paneId, p => ({ ...p, tabs: [...p.tabs, tab], active: front ? tab.id : p.active }))
  void load(tab.id)
}
export function closeTab(windowId: string, paneId: string, tabId: string): void {
  const w = get().windows.find(x => x.id === windowId), pane = w?.panes.find(p => p.id === paneId), at = pane?.tabs.findIndex(t => t.id === tabId) ?? -1
  if (!w || !pane || at < 0) return
  closed.push(pane.tabs[at].path)
  if (pane.tabs.length > 1) {
    const tabs = pane.tabs.filter(t => t.id !== tabId)
    const active = pane.active === tabId ? tabs[Math.min(at, tabs.length - 1)].id : pane.active
    patchPane(paneId, p => ({ ...p, tabs, active }))
    forget(tabId)
    if (!get().live[active]) void load(active)
  } else if (w.panes.length > 1) { const panes = w.panes.filter(p => p.id !== paneId); patchWindow(windowId, { panes, focus: panes[0].id }); forget(tabId) }
  else closeExplorer(windowId)
}
export const reopenTab = (paneId: string) => { const path = closed.pop(); if (path !== undefined) addTab(paneId, path) }
export function showTab(paneId: string, tabId: string): void {
  patchPane(paneId, p => ({ ...p, active: tabId }))
  if (get().live[tabId]) void refresh(tabId); else void load(tabId)
}
export function togglePanes(windowId: string): void {
  const w = get().windows.find(x => x.id === windowId)
  if (!w) return
  if (w.panes.length > 1) { const keep = focusedPane(w); for (const t of w.panes.filter(p => p !== keep).flatMap(p => p.tabs)) forget(t.id); patchWindow(windowId, { panes: [keep], focus: keep.id }); return }
  const from = activeTab(w.panes[0]), pane = newPane(from.path, from)
  patchWindow(windowId, { panes: [...w.panes, pane] })
  void load(pane.active)
}

// ---- loading ----

/** Where each folder was left, so going back finds the same rows selected. */
const spots = new Map<string, { cur: string | null; sel: ReadonlySet<string> }>()
const spot = (tabId: string, path: string) => `${tabId}|${path.toLowerCase()}`

export async function load(tabId: string, keep = false, select?: string): Promise<void> {
  const tab = tabById(tabId)
  if (!tab || !window.fx) return
  const before = liveOf(tabId)
  if (before.busy && before.found) window.fx.stopSearch(before.seq)
  const seq = id()
  if (!tab.path) { patchLive(tabId, { ...EMPTY, back: before.back, fwd: before.fwd, seq }); loadPlaces(); return }
  let bad = ''
  try { compileQuery(tab.query) } catch (e) { bad = (e as Error).message }
  if (tab.deep) {
    patchLive(tabId, { seq, path: tab.path, busy: !bad, error: '', entries: keep ? before.entries : [], found: { scanned: 0, denied: 0, skipped: 0, capped: false, done: Boolean(bad) }, ...(keep ? {} : { sel: NONE, cur: null, anchor: null }) })
    if (bad) return
    fresh.add(seq)
    try { await window.fx.search(seq, tab.path, tab.query, false) } catch (e) { if (liveOf(tabId).seq === seq) patchLive(tabId, { busy: false, error: words(e) }) }
    return
  }
  // The rows on screen stay until the new ones are here: a folder arrives in a few milliseconds, and a blank in between would flicker.
  patchLive(tabId, { seq, busy: true })
  try {
    const [packed, stamp] = await Promise.all([window.fx.list(tab.path), window.fx.stamp(tab.path).catch(() => 0)])
    const now = liveOf(tabId)
    if (now.seq !== seq) return
    const entries = unpack(tab.path, packed)
    const held = keep ? { cur: now.cur, sel: now.sel } : select ? { cur: select, sel: new Set([select]) } : spots.get(spot(tabId, tab.path)) ?? { cur: null, sel: NONE }
    const here = new Map(entries.map(e => [e.path.toLowerCase(), e.path]))
    const sel = new Set([...held.sel].flatMap(p => here.get(p.toLowerCase()) ?? []))
    const cur = held.cur ? here.get(held.cur.toLowerCase()) ?? null : null
    patchLive(tabId, { path: tab.path, entries, busy: false, error: '', found: null, stamp, sel, cur, anchor: keep ? now.anchor : cur })
  } catch (e) {
    if (liveOf(tabId).seq !== seq) return
    if (words(e) === NOT_A_FOLDER) { go(tabId, parentOf(tab.path), tab.path, 'keep'); return }
    patchLive(tabId, { path: tab.path, entries: [], busy: false, error: words(e), found: null, sel: NONE, cur: null })
  }
}
const fresh = new Set<string>() // searches whose first results have not come yet: they take the place of what was there
function onFound(seq: string, part: FxFound): void {
  const hit = Object.entries(get().live).find(([, l]) => l.seq === seq)
  if (!hit) { window.fx?.stopSearch(seq); fresh.delete(seq); return }
  const [tabId, live] = hit
  const more = unpack(live.path, part)
  const { scanned, denied, skipped, capped, done } = part
  const entries = fresh.delete(seq) ? more : more.length ? live.entries.concat(more) : live.entries
  patchLive(tabId, { entries, busy: !done, found: { scanned, denied, skipped, capped, done } })
}

/** Reads a folder again only when Windows says something in it was added, removed or renamed. */
export async function refresh(tabId: string): Promise<void> {
  const tab = tabById(tabId), live = liveOf(tabId)
  if (!tab?.path || tab.deep || live.busy || live.rename) return
  const stamp = await window.fx!.stamp(tab.path).catch(() => -1)
  if (stamp !== liveOf(tabId).stamp) await load(tabId, true)
}
export const refreshShown = () => { for (const w of get().windows) for (const p of w.panes) void refresh(activeTab(p).id) }
const reloadShown = () => { for (const w of get().windows) for (const p of w.panes) { const t = activeTab(p); if (t.path) void load(t.id, true) } }

/** Goes to a folder. A path that is a file opens its folder with the file selected. */
export function go(tabId: string, raw: string, select?: string, history: 'add' | 'keep' = 'add'): void {
  const tab = tabById(tabId)
  if (!tab) return
  const path = raw ? tidyPath(raw) : ''
  const live = liveOf(tabId)
  spots.set(spot(tabId, tab.path), { cur: live.cur, sel: live.sel })
  if (spots.size > 500) spots.delete(spots.keys().next().value!)
  if (history === 'add' && !samePath(path, tab.path)) patchLive(tabId, { back: [...live.back, tab.path].slice(-100), fwd: [] })
  patchTab(tabId, { path, query: '', deep: false })
  patchLive(tabId, { rename: null })
  void load(tabId, false, select)
}
export function step(tabId: string, way: 'back' | 'fwd'): void {
  const live = liveOf(tabId), tab = tabById(tabId), other = way === 'back' ? 'fwd' : 'back'
  const to = live[way].at(-1)
  if (!tab || to === undefined) return
  patchLive(tabId, { [way]: live[way].slice(0, -1), [other]: [...live[other], tab.path] })
  go(tabId, to, undefined, 'keep')
}
export const up = (tabId: string) => { const tab = tabById(tabId); if (tab?.path) go(tabId, parentOf(tab.path), tab.path) }

let typing: ReturnType<typeof setTimeout> | undefined
/** The search field. Within the folder it only narrows what is loaded; below it, the disk is read once typing pauses. */
export function setQuery(tabId: string, query: string, deep = tabById(tabId)?.deep ?? false): void {
  const was = tabById(tabId)?.deep
  patchTab(tabId, { query, deep })
  patchLive(tabId, { sel: NONE, cur: null, anchor: null }) // what the search hides must not stay selected: an action would reach files no one sees
  clearTimeout(typing)
  if (deep) typing = setTimeout(() => void load(tabId), was ? 220 : 0)
  else if (was) void load(tabId)
}

/** The rows a tab shows, in their order. */
export function visible(live: FxLive, tab: FxTab, hidden: boolean): FxEntry[] {
  let test: ReturnType<typeof compileQuery> = null
  if (!tab.deep) try { test = compileQuery(tab.query) } catch { test = null }
  return sortEntries(live.entries.filter(e => (hidden || !(e.attr & (ATTR.hidden | ATTR.system))) && (!test || test(e))), tab.by, tab.desc)
}

// ---- selection ----

export function pick(tabId: string, path: string, how: 'one' | 'toggle' | 'range', rows: FxEntry[]): void {
  const live = liveOf(tabId)
  if (how === 'toggle') { const sel = new Set(live.sel); if (!sel.delete(path)) sel.add(path); patchLive(tabId, { sel, cur: path, anchor: path }); return }
  if (how === 'range') {
    const at = (p: string | null) => rows.findIndex(e => e.path === p)
    const a = Math.max(0, at(live.anchor)), b = at(path)
    patchLive(tabId, { sel: new Set(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map(e => e.path)), cur: path, anchor: live.anchor ?? path })
    return
  }
  patchLive(tabId, { sel: new Set([path]), cur: path, anchor: path })
}

// ---- changing files: every route (menu, keys, drag, paste) ends here ----

const n = (count: number, name: string) => (count === 1 ? name : `${count} items`)
function report(result: FxResult, done: string): void {
  if (result.failed.length) toast(`${baseName(result.failed[0].path)}: ${result.failed[0].why}${result.failed.length > 1 ? ` (and ${result.failed.length - 1} more)` : ''}`)
  else if (result.stopped) toast(`Stopped. ${result.done.length ? `${n(result.done.length, '1 item')} done before that.` : 'Nothing was changed.'}`, result.done.length > 0)
  else if (result.done.length) toast(done, true)
}
function endJob(job: string): void {
  set(s => { const { [job]: _done, ...jobs } = s.jobs; return { jobs } })
  if (!get().windows.length && !Object.keys(get().jobs).length) window.fx?.idle()
}
export async function transfer(kind: 'copy' | 'move', paths: string[], dir: string, conflict: FxConflict = 'ask'): Promise<void> {
  if (!paths.length || !dir || !window.fx) return
  const job = id()
  set(s => ({ jobs: { ...s.jobs, [job]: { id: job, label: kind === 'copy' ? 'Copying' : 'Moving', done: 0, total: paths.length, name: baseName(paths[0]) } }, asking: null }))
  try {
    const result = await window.fx.transfer(job, kind, paths, dir, conflict)
    if (result.conflicts.length) set({ asking: { kind, paths, dir, conflicts: result.conflicts } })
    else report(result, `${kind === 'copy' ? 'Copied' : 'Moved'} ${n(result.done.length, baseName(result.done[0]?.to ?? ''))} to ${baseName(dir)}`)
  } catch (e) { toast(words(e)) } finally { endJob(job); reloadShown() }
}
export async function copyFiles(paths: string[], cut: boolean): Promise<void> {
  if (paths.length) await window.fx!.copy(paths, cut).then(() => toast(`${cut ? 'Cut' : 'Copied'} ${n(paths.length, baseName(paths[0]))}`), e => toast(words(e)))
}
export async function pasteFiles(dir: string): Promise<void> {
  const held = await window.fx!.clipboard().catch(e => { toast(words(e)); return null })
  if (!held) return
  if (!held.paths.length) { toast('There are no files on the clipboard.'); return }
  await transfer(held.cut ? 'move' : 'copy', held.paths, dir)
}
export async function trashFiles(paths: string[]): Promise<void> {
  if (!paths.length) return
  try {
    const result = await window.fx!.trash(paths)
    if (result.failed.length) report(result, ''); else toast(`${n(paths.length, baseName(paths[0]))} moved to the Recycle Bin`)
  } catch (e) { toast(words(e)) }
  reloadShown()
}
export async function renameFile(tabId: string, path: string, name: string): Promise<void> {
  patchLive(tabId, { rename: null })
  if (!name || name === baseName(path)) return
  try { const to = await window.fx!.rename(path, name); if (liveOf(tabId).cur === path) patchLive(tabId, { sel: new Set([to]), cur: to }) } catch (e) { toast(words(e)) } // the user may have selected something else meanwhile
  const tab = tabById(tabId)
  await load(tabId, true)
  if (tab?.deep) return
  reloadShown()
}
/** Makes a folder or an empty text file and lets its name be typed at once. */
export async function createHere(tabId: string, kind: 'folder' | 'file'): Promise<void> {
  const tab = tabById(tabId)
  if (!tab?.path) return
  try {
    const path = await window.fx!.create(tab.path, kind, kind === 'folder' ? 'New folder' : 'New file.txt')
    if (tab.query || tab.deep) patchTab(tabId, { query: '', deep: false })
    await load(tabId, false, path)
    patchLive(tabId, { rename: path })
  } catch (e) { toast(words(e)) }
}
export async function undoLast(): Promise<void> {
  await window.fx!.undo().then(text => toast(text), e => toast(words(e)))
  reloadShown()
}
export const openOutside = (path: string) => void window.fx!.open(path).catch(e => toast(words(e)))
export function togglePin(path: string): void {
  const before = get().pins, slot = before.findIndex(p => samePath(p, path))
  if (slot < 0) { set({ pins: [...before, path] }); return }
  set({ pins: before.filter((_, i) => i !== slot) })
  window.dispatchEvent(new CustomEvent('hw:toast', { detail: { text: `${placeName(path)} unpinned. The folder is untouched.`, actionLabel: 'Undo', onAction: () => set(s => (s.pins.some(p => samePath(p, path)) ? s : { pins: [...s.pins.slice(0, slot), before[slot], ...s.pins.slice(slot)] })) } }))
}
/** One entry of a list put before or after another. */
export function moved<T>(list: T[], from: number, over: number, after: boolean): T[] {
  if (from < 0 || over < 0) return list
  const out = [...list], [one] = out.splice(from, 1)
  out.splice(dropIndex(from, over, after), 0, one)
  return out
}
export const movePin = (path: string, over: string, after: boolean) => set(s => { const at = (p: string) => s.pins.findIndex(x => samePath(x, p)); return { pins: moved(s.pins, at(path), at(over), after) } })
export const moveSearch = (smartId: string, over: string, after: boolean) => set(s => { const at = (x: string) => s.smart.findIndex(q => q.id === x); return { smart: moved(s.smart, at(smartId), at(over), after) } })
/** What a shortcut is called: a drive by its label, the user's folders by Windows' names for them. */
export function placeName(path: string): string {
  const { places } = get(), drive = places?.drives.find(d => samePath(d.root, path))
  return drive ? `${drive.label} (${drive.root.slice(0, 2)})` : places?.home.find(h => samePath(h.path, path))?.name ?? baseName(path)
}
export const saveSearch = (tab: FxTab, name: string) => set(s => ({ smart: [...s.smart, { id: id(), name: name.trim().slice(0, 60), path: tab.path, query: tab.query }] }))
export const removeSearch = (smartId: string) => set(s => ({ smart: s.smart.filter(x => x.id !== smartId) }))
export function openSearch(tabId: string, smart: FxSmart): void {
  go(tabId, smart.path)
  patchTab(tabId, { query: smart.query, deep: true, by: 'mtime', desc: true })
  void load(tabId)
}

// ---- what Hermes proposes ----

export async function answerProposal(yes: boolean): Promise<void> {
  const p = get().proposal
  if (!p || p.state !== 'waiting') return
  if (!yes) { set({ proposal: { ...p, state: 'declined' } }); return }
  const sound = p.changes.filter(c => !c.problem), job = id()
  set(s => ({ proposal: { ...p, state: 'applying' }, jobs: { ...s.jobs, [job]: { id: job, label: 'Applying changes', done: 0, total: sound.length, name: '' } } }))
  try {
    const result = await window.fx!.apply(job, sound.map(({ kind, from, to }) => ({ kind, from, to })))
    set({ proposal: { ...p, state: 'applied', result } })
    report(result, `Hermes's ${n(result.done.length, 'change')} done`)
  } catch (e) { set({ proposal: { ...p, state: 'waiting' } }); toast(words(e)) } finally { endJob(job) }
  reloadShown()
}

/** Saves what is edited in a window's preview, or answers true when nothing is. */
export const savePreview = async (windowId: string): Promise<boolean> => (useTabs.getState().dirty[previewTab(windowId)] ? Boolean(await savers.get(previewTab(windowId))?.()) : true)
