import type { WebviewTag } from 'electron'
import { driveExplorer } from '../explorer/explorerBridge'
import { countImported, type ImportedBookmark } from '../../shared/bookmarksHtml'
import { asWindowsPath, extension, isEditableTextFile, viewerFor } from '../../shared/canvasFiles'
import { type Caller, callerKey, closeRefusal, CREDENTIAL_FILE, kanbanRefusal, openRefusal, parseKey, pickTab, type PilotTab, PROTOCOL, refusal, scriptRefusal, tabLine, visibleInTag } from '../../shared/canvasPilot'
import { driveKanbanFromBridge, kanbanViewNote, readKanbanForBridge } from '../kanban/useKanbanStore'
import { formatFileForAgent } from '../../shared/fileObservation'
import { resolveSessionFiles } from '../../shared/sessionFiles'
import type { FarAction, RemoteTab } from '../../shared/popout'
import { isKnownPluginTabId, type PluginTabId } from '../plugins/registry'
import { liveStores } from '../chat/panes'
import { useChat } from '../chat/useChat'
import { useSessions } from '../sessions/useSessions'
import { ipcMessage } from '../ui/ipcMessage'
import { childrenOf, useBookmarks } from './bookmarks'
import { marksFor, type PageMarks } from './pageMarks'
import { clickScript, fillScript, hasTextScript, hideNumbersScript, insertScript, keyScript, lookScript, runPageCode, scrollScript, showNumbersScript, snapScript, TEXT_SCRIPT, typeFocusedScript } from './pageScripts'
import { agentAnnotateScript } from './picker'
import { knownSites } from './sites'
import { MAX_TEXT, tailText } from './terminalLogic'
import { terminalFor, terminalReady } from './terminalRegistry'
import { buffers, hermesOwned, savers, type Tab, tabProfile, tabTitle, useTabs } from './useTabs'
import { shownStatus, viewStateFor, webviewFor } from './webviews'

/**
 * Answers the tab bridge in the window, where the tabs and pages actually live. Hermes's commands (the `canvas` command,
 * see the `workstation-canvas` skill) arrive here over IPC; every action runs through the same store and the same
 * <webview> elements the user drives, so nothing about a tab can be true for Hermes and false on screen.
 *
 * The rules of who may do what are in `src/shared/canvasPilot.ts` and are enforced here, not left to the caller: a session
 * that is not the open conversation never changes what the user is looking at and works in its own tabs, and two sessions
 * never work in one tab at the same moment.
 *
 * A browser tab moved into a browser window of its own is still one of these tabs (revision 52). That window tells the
 * Workstation window what its tabs are; they are numbered and named here with the rest, the rules are applied here, and
 * the action is then carried out by the window that holds the page (`handleFarRequest` runs there, on the same <webview>
 * code). So there is one place that decides and one place per page that acts.
 */

type Request = { id: string; action: string; args?: Record<string, unknown> }
type Args = Record<string, unknown>

/** Who last changed a tab, and when: the tab is theirs for a minute. */
const pilots = new Map<string, { session: string; at: number }>()
const PILOT_HOLD_MS = 60_000

/** Reactive active-use state for any tab currently read or driven by any Hermes session (foreground, background, subagent, or popout).
 *  `mode: 'drive'` means an agent is actively controlling/mutating the page (shows click-intercepting Take Over shield in BrowserTab);
 *  `mode: 'read'` lights the robot tab badge and guards against Tab Sleeping without blocking user clicks (also used after `canvas show` for computer-use handoff).
 *  Kept in memory only; arms one single-shot expiry timer strictly while active entries exist (zero idle polling). */
export type AgentUseMode = 'read' | 'drive'
export interface AgentTabUse { session: string; mode: AgentUseMode; inFlight: number; until: number }
export const TAKEOVER_REFUSAL = 'The user took over this tab. Stop using this tab and wait for their next instruction.'
const TAKEOVER_HOLD_MS = 10 * 60_000
const agentUse = new Map<string, AgentTabUse>()
const takeovers = new Map<string, { session: string; at: number }>()
const agentUseListeners = new Set<() => void>()
let agentUseSnap: Readonly<Record<string, AgentTabUse>> = {}
let agentPruneTimer: ReturnType<typeof setTimeout> | null = null

function syncAgentUseSnapshot(now = Date.now()): void {
  if (agentPruneTimer) { clearTimeout(agentPruneTimer); agentPruneTimer = null }
  const next: Record<string, AgentTabUse> = {}
  let earliest = Infinity
  for (const [id, entry] of [...agentUse]) {
    if (entry.inFlight <= 0 && entry.until <= now) {
      agentUse.delete(id)
      continue
    }
    next[id] = { ...entry }
    if (entry.inFlight <= 0 && entry.until < earliest) earliest = entry.until
  }
  agentUseSnap = next
  if (earliest < Infinity) {
    agentPruneTimer = setTimeout(() => syncAgentUseSnapshot(), Math.max(25, earliest - now + 10))
  }
  for (const fn of agentUseListeners) fn()
}

function beginAgentUse(id: string, session: string, mode: AgentUseMode): void {
  const now = Date.now()
  const prev = agentUse.get(id)
  const keepDrive = prev && prev.session === session && prev.mode === 'drive' && (prev.inFlight > 0 || prev.until > now)
  agentUse.set(id, { session, mode: mode === 'drive' || keepDrive ? 'drive' : 'read', inFlight: (prev?.inFlight ?? 0) + 1, until: now + PILOT_HOLD_MS })
  syncAgentUseSnapshot(now)
}

function endAgentUse(id: string, session: string): void {
  const now = Date.now()
  const prev = agentUse.get(id)
  if (!prev) return
  agentUse.set(id, { session: prev.session || session, mode: prev.mode, inFlight: Math.max(0, prev.inFlight - 1), until: now + PILOT_HOLD_MS })
  syncAgentUseSnapshot(now)
}

function touchAgentUse(id: string, session: string, mode: AgentUseMode = 'read', resetMode = false): void {
  const now = Date.now()
  const prev = agentUse.get(id)
  const keepDrive = !resetMode && prev && prev.session === session && prev.mode === 'drive' && (prev.inFlight > 0 || prev.until > now)
  agentUse.set(id, { session, mode: mode === 'drive' || keepDrive ? 'drive' : mode, inFlight: prev?.inFlight ?? 0, until: now + PILOT_HOLD_MS })
  syncAgentUseSnapshot(now)
}

function clearAgentUse(id: string): void {
  takeovers.delete(id)
  if (!agentUse.delete(id)) return
  syncAgentUseSnapshot()
}

async function withAgentUse<T>(id: string, session: string, track: boolean, mode: AgentUseMode, fn: () => Promise<T>): Promise<T> {
  if (!track) return fn()
  beginAgentUse(id, session, mode)
  try { return await fn() } finally { endAgentUse(id, session) }
}

function takeoverRefusal(id: string, key: string, now = Date.now()): string | null {
  const entry = takeovers.get(id)
  if (!entry) return null
  if (now - entry.at >= TAKEOVER_HOLD_MS) { takeovers.delete(id); return null }
  return entry.session === '*' || entry.session === key ? TAKEOVER_REFUSAL : null
}

/** Called when the user clicks "Take over" on an agent-controlled tab: drops the shield/badge immediately and refuses that session's remaining bridge calls on this tab until its turn finishes or the user sends a new message. */
export function takeOverTab(id: string): void {
  const session = agentUse.get(id)?.session || pilots.get(id)?.session || '*'
  takeovers.set(id, { session, at: Date.now() })
  pilots.delete(id)
  agentUse.delete(id)
  syncAgentUseSnapshot()
}

/** Releases active-use robot badges and per-turn takeover locks for a session whose turn just completed. */
export function releaseSessionAgentUse(sessionId: string): void {
  if (!sessionId) return
  for (const [id, entry] of [...takeovers]) {
    if (entry.session === sessionId) takeovers.delete(id)
  }
  let changed = false
  for (const [id, entry] of [...agentUse]) {
    if (entry.session === sessionId && entry.inFlight <= 0) {
      agentUse.delete(id)
      changed = true
    }
  }
  if (changed) syncAgentUseSnapshot()
}

/** Clears takeover locks for a session when the user starts a brand-new turn (e.g. after resolving MFA/CAPTCHA themselves). */
export function clearSessionTakeovers(sessionId: string): void {
  if (!sessionId) return
  const isOpen = sessionId === useChat.getState().sessionId
  for (const [id, entry] of [...takeovers]) {
    if (entry.session === sessionId || (isOpen && (entry.session === 'foreground' || entry.session === '*'))) {
      takeovers.delete(id)
    }
  }
}

/** Resets in-memory active agent tab badges, pilot claims, and takeover locks (for clean unit tests). */
export function resetAgentUse(): void {
  if (agentPruneTimer) { clearTimeout(agentPruneTimer); agentPruneTimer = null }
  pilots.clear()
  agentUse.clear()
  takeovers.clear()
  agentUseSnap = {}
  for (const fn of agentUseListeners) fn()
}

export const subscribeAgentUse = (listener: () => void): (() => void) => {
  agentUseListeners.add(listener)
  return () => { agentUseListeners.delete(listener) }
}
export const getAgentUseSnapshot = (): Readonly<Record<string, AgentTabUse>> => agentUseSnap

// Drop active-use badges immediately when a tab is closed from the UI strip.
useTabs.subscribe(state => {
  if (agentUse.size === 0) return
  const live = new Set(state.tabs.map(t => t.id))
  for (const far of farTabs()) live.add(far.id)
  let changed = false
  for (const id of [...agentUse.keys()]) {
    if (!live.has(id)) { agentUse.delete(id); changed = true }
  }
  if (changed) syncAgentUseSnapshot()
})

/** True while a Hermes session holds an active pilot claim or active read/drive badge on this tab (so Tab Sleeping never unloads it mid-command). */
export function isTabPiloted(id: string, now = Date.now()): boolean {
  const claim = pilots.get(id)
  if (claim && now - claim.at < PILOT_HOLD_MS) return true
  const active = agentUse.get(id)
  return Boolean(active && (active.inFlight > 0 || now < active.until))
}
/** The tab each session last opened or worked in: what a command without a tab means for a session in the background. */
const lastTab = new Map<string, string>()

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** Each open tab's stable number (rev 73): open tabs keep their number while open, hidden settings tabs never take a number,
 *  and closed tabs free their number immediately so newly opened tabs reuse the lowest free integer instead of climbing forever. */
const numbers = new Map<string, number>()
/** Brief hold for a tab moving between the Workstation canvas and a popout browser window so its number never drops mid-transfer. */
const movingTabs = new Map<string, number>()
export function holdMovedTab(id: string, ms = 4000): void {
  movingTabs.set(id, Date.now() + ms)
}
function syncNumbers(): void {
  const now = Date.now()
  for (const [id, until] of movingTabs) if (until <= now) movingTabs.delete(id)
  const live = [...useTabs.getState().tabs.filter(tab => tab.kind !== 'settings'), ...farTabs()]
  const liveIds = new Set(live.map(tab => tab.id))
  for (const existing of [...numbers.keys()]) {
    if (!liveIds.has(existing) && !movingTabs.has(existing)) numbers.delete(existing)
  }
  const used = new Set(numbers.values())
  for (const known of live) {
    if (numbers.has(known.id)) continue
    let n = 1
    while (used.has(n)) n++
    numbers.set(known.id, n)
    used.add(n)
  }
}
function numberOf(id: string): number {
  syncNumbers()
  return numbers.get(id) ?? 0
}

/** A tab in a browser window of its own, with the window's slot. */
type FarTab = RemoteTab & { slot: string }
let remote: Record<string, RemoteTab[]> = {}
const remoteListeners = new Set<() => void>()
/** What the browser windows said their tabs are (main keeps the latest and sends every change). */
export function setRemoteTabs(bySlot: Record<string, RemoteTab[]> | null | undefined): void {
  remote = bySlot && typeof bySlot === 'object' ? bySlot : {}
  for (const fn of remoteListeners) fn()
}
export const subscribeRemoteTabs = (listener: () => void): (() => void) => {
  remoteListeners.add(listener)
  return () => { remoteListeners.delete(listener) }
}
export const remoteWindowCount = (): number => Object.values(remote).filter(list => Array.isArray(list) && list.length > 0).length
/** A tab on its way between windows is for a moment in both lists: the one in this window counts. */
function farTabs(): FarTab[] {
  // Each id once: a tab of this window first, then the first browser window that reports it (two windows never share a tab).
  const seen = new Set(useTabs.getState().tabs.map(tab => tab.id))
  const out: FarTab[] = []
  for (const [slot, tabs] of Object.entries(remote)) for (const tab of Array.isArray(tabs) ? tabs : []) if (!seen.has(tab.id)) { seen.add(tab.id); out.push({ ...tab, slot }) }
  return out
}
const farPilot = (far: FarTab): PilotTab => ({
  id: far.id, n: numberOf(far.id), kind: far.kind, title: far.title ?? '', active: false, window: far.slot,
  ...(far.active ? { front: true } : {}),
  ...(far.url ? { url: far.url } : {}),
  ...(far.path ? { path: far.path } : {}),
  ...(far.viewNote ? { viewNote: far.viewNote } : {}),
  ...(far.dirty ? { dirty: true } : {}),
  ...(far.account ? { account: far.account } : {}),
  ...(far.owner ? { owner: far.owner } : {}),
  ...(far.profile === 'personal' ? { profile: far.profile } : {})
})

type Numbered = { id: string; n: number; tab: Tab; far?: undefined } | { id: string; n: number; far: FarTab; tab?: undefined }
const numbered = (): Numbered[] => [
  ...useTabs.getState().tabs.filter(tab => tab.kind !== 'settings').map(tab => ({ id: tab.id, n: numberOf(tab.id), tab })),
  ...farTabs().map(far => ({ id: far.id, n: numberOf(far.id), far }))
]
/** A tab of this window, by number or id. Tabs in browser windows of their own are answered before this is reached (`askFar`). */
function ownTab(wanted: unknown, fallback: string | undefined): Tab {
  const picked = pickTab(numbered(), wanted, fallback)
  if (!picked.tab) throw new Error('that tab is in a browser window of its own')
  return picked.tab
}

/** The tabs as Hermes is told of them: numbered, with what each holds and whose it is. */
export function pilotTabs(): PilotTab[] {
  const state = useTabs.getState()
  return [...ownPilotTabs(state), ...farTabs().map(farPilot)]
}
function ownPilotTabs(state = useTabs.getState()): PilotTab[] {
  return state.tabs.map(t => {
    const viewNote = t.kind === 'file' ? viewStateFor(t.id)?.note : t.kind === 'kanban' ? kanbanViewNote() : undefined
    return {
      id: t.id, n: numberOf(t.id), kind: t.kind, title: tabTitle(t), active: t.id === state.active,
      ...(t.kind === 'file' ? { path: t.path } : {}),
      ...(viewNote ? { viewNote } : {}),
      ...(t.kind === 'web' ? { url: t.url, ...(tabProfile(t) === 'personal' ? { profile: 'personal' as const } : {}) } : {}),
      ...(t.kind === 'mail' ? { account: t.account, ...(t.url ? { url: t.url } : {}), ...(tabProfile(t) === 'personal' ? { profile: 'personal' as const } : {}) } : {}),
      ...(t.kind === 'plugin' ? { pluginId: t.pluginId } : {}),
      ...(state.dirty[t.id] ? { dirty: true } : {}),
      ...(state.owner[t.id] ? { owner: state.owner[t.id] } : {})
    }
  })
}

function callerOf(args: Args): Caller {
  const session = text(args.session) || null
  return { session, foreground: !session || session === useChat.getState().sessionId }
}

const info = (tab: Tab, caller: Caller) => {
  const pilot = ownPilotTabs().find(t => t.id === tab.id)!
  // `line` is the tab as the prompt tag words it, so the command prints exactly what Hermes was told. The settings tab has none.
  return { ...pilot, ...(tab.kind === 'file' ? { viewer: viewerFor(tab.path) } : {}), ...(pilot.owner ? { mine: pilot.owner === caller.session } : {}), ...(visibleInTag(tab.kind) ? { line: tabLine(pilot) } : {}) }
}

/** The tab a command means, and for a change the check that this caller may make it. A change claims the tab for a minute. */
function target(args: Args, caller: Caller, change: boolean, track = true): Tab {
  const state = useTabs.getState()
  const key = callerKey(caller)
  const tab = ownTab(args.id ?? args.tab, caller.foreground ? state.active : lastTab.get(key))
  if (track) {
    const took = takeoverRefusal(tab.id, key)
    if (took) throw new Error(took)
  }
  if (change && track) {
    const why = refusal({ kind: tab.kind, owner: state.owner[tab.id] }, caller, pilots.get(tab.id), Date.now())
    if (why) throw new Error(why)
    pilots.set(tab.id, { session: key, at: Date.now() })
  }
  lastTab.set(key, tab.id)
  return tab
}

/** A file tab that shows a web page file: a page like any other, so it can be read and acted on. */
const isPageFile = (tab: Tab) => tab.kind === 'file' && viewerFor(tab.path) === 'page'
const isPage = (tab: Tab) => tab.kind === 'web' || tab.kind === 'mail' || isPageFile(tab)

/** Per tab, what happened to the page in it since it last navigated (see `scriptRefusal`). Tied to the <webview> element, and
 *  dropped at `did-navigate`: a new document has no listener of the old one's. */
function marksOf(tab: Tab, view: WebviewTag): PageMarks {
  return marksFor(tab.id, view)
}

/** The page of a tab, loaded if it has to be: a tab that was never shown is loaded behind the one in view. */
async function pageOf(tab: Tab): Promise<WebviewTag> {
  useTabs.getState().warmUp(tab.id)
  for (let waited = 0; waited < 10_000; waited += 100) {
    const view = webviewFor(tab.id)
    // Before its first `dom-ready` a <webview> throws on every call; asking for its address is the cheapest way to know.
    if (view) { try { view.getURL(); return view } catch { /* not ready yet */ } }
    await sleep(100)
  }
  throw new Error('the page of this tab did not load within 10 s')
}

/** Where a page stands after something was done to it: waits out a navigation the action started, without a blind 250 ms penalty when staying in place. */
async function settle(view: WebviewTag, tab: Tab): Promise<{ url: string; title: string; loading: boolean }> {
  const beforeUrl = (() => { try { return view.getURL() } catch { return '' } })()
  await sleep(60)
  const navStarted = view.isLoading() || (() => { try { return view.getURL() !== beforeUrl } catch { return false } })()
  if (navStarted) {
    for (let waited = 0; waited < 6_000 && view.isLoading(); waited += 120) await sleep(120)
  }
  return { url: view.getURL().split(/[?#]/)[0], title: view.getTitle() || tabTitle(tab), loading: view.isLoading() }
}

const squeeze = (value: string) => value.replace(/\n{3,}/g, '\n\n').trim()
function slice(value: string, args: Args) {
  const from = Math.max(0, Number(args.from) || 0)
  const max = Math.min(MAX_TEXT, Math.max(200, Number(args.max) || MAX_TEXT))
  return { text: value.slice(from, from + max), truncated: value.length > from + max, ...(value.length > from + max ? { next: from + max } : {}), length: value.length }
}

async function read(args: Args, caller: Caller, track = true): Promise<unknown> {
  const tab = target(args, caller, false, track)
  return withAgentUse(tab.id, callerKey(caller), track && tab.kind !== 'graph' && tab.kind !== 'settings', 'read', async () => {
    const base = { tab: tab.id, n: numberOf(tab.id), kind: tab.kind }
    if (tab.kind === 'file') {
      const viewer = viewerFor(tab.path)
      const active = () => tab.id === useTabs.getState().active
      // `shown` is the viewer's own word on what is on screen. A file opened a moment ago is still loading: give it three seconds.
      for (let waited = 0; waited < 3000 && !shownStatus(tab.id) && active(); waited += 100) await sleep(100)
      const isDirty = Boolean(useTabs.getState().dirty[tab.id])
      const checkCred = CREDENTIAL_FILE.test(tab.path.split(/[\\/]/).pop() ?? '') && !useTabs.getState().dirty[tab.id]
      const view = viewStateFor(tab.id)
      let body = ''
      let rawBuffer = viewer === 'text'
      let extra: Record<string, unknown> = {}

      if (viewer === 'text') {
        // A credentials file inside Hermes's folders opens read-only in the tab and is never dirty; main says it is inside (readOnly, no `why`).
        if (checkCred) {
          const inside = hermesOwned.get(tab.id) ?? await window.files.read(tab.path).then(r => Boolean(r.readOnly && !r.why))
          if (inside) throw new Error('this file holds credentials and is not shown over the bridge')
        }
        body = buffers.get(tab.id)?.() ?? String((await window.files.read(tab.path)).text ?? '')
      } else if (isPageFile(tab)) {
        if (checkCred) {
          const inside = hermesOwned.get(tab.id) ?? await window.files.preview?.(tab.path, 'preview').then(p => Boolean(p.hermesOwned)).catch(() => false)
          if (inside) throw new Error('this file holds credentials and is not shown over the bridge')
        }
        body = String(await (await pageOf(tab)).executeJavaScript(TEXT_SCRIPT).catch(() => ''))
      } else if ((viewer === 'sheet' || viewer === 'docx') && isDirty && buffers.get(tab.id)) {
        rawBuffer = true
        body = buffers.get(tab.id)?.() ?? ''
      } else if (window.files?.preview) {
        const mode = viewer === 'slides' || viewer === 'sheet' || viewer === 'docx' || viewer === 'archive' ? 'full' : 'preview'
        const preview = await window.files.preview(tab.path, mode).catch(() => null)
        if (checkCred && (hermesOwned.get(tab.id) || preview?.hermesOwned)) {
          throw new Error('this file holds credentials and is not shown over the bridge')
        }
        body = formatFileForAgent(tab.path, viewer, preview, view)
        if (preview?.kind === 'pptx') {
          extra = {
            ...(view?.activeSlide ? { activeSlide: view.activeSlide } : {}),
            totalSlides: preview.totalSlides ?? preview.slides?.length ?? 0
          }
        } else if (preview?.kind === 'xlsx') {
          extra = {
            ...(view?.activeSheet ? { activeSheet: view.activeSheet } : preview.sheetName ? { activeSheet: preview.sheetName } : {}),
            ...(preview.sheetNames?.length ? { sheetNames: preview.sheetNames } : {})
          }
        }
      } else if (checkCred) {
        const inside = hermesOwned.get(tab.id) ?? await window.files.read(tab.path).then(r => Boolean(r.readOnly && !r.why)).catch(() => false)
        if (inside) throw new Error('this file holds credentials and is not shown over the bridge')
      }
      return {
        ...base,
        path: tab.path,
        viewer,
        ...extra,
        shown: shownStatus(tab.id) ?? (active() ? 'not shown yet' : 'open behind the tab in view; not on screen'),
        ...(isDirty ? { dirty: true } : {}),
        ...slice(rawBuffer ? body : squeeze(body), args)
      }
    }
    if (tab.kind === 'web' || tab.kind === 'mail') {
      const view = await pageOf(tab)
      const body = String(await view.executeJavaScript(TEXT_SCRIPT).catch(() => ''))
      return { ...base, url: view.getURL().split(/[?#]/)[0], title: view.getTitle(), ...slice(squeeze(body), args) }
    }
    if (tab.kind === 'terminal') {
      // The end of the screen and scrollback, not the start: the newest lines are what a reader of a terminal wants.
      const tail = tailText((await terminalReady(tab.id)).text())
      return { ...base, text: tail.text, truncated: tail.truncated }
    }
    if (tab.kind === 'kanban') {
      const summary = await readKanbanForBridge()
      return { ...base, title: 'Kanban', ...slice(summary, args) }
    }
    if (tab.kind === 'model-lab') {
      const { dir, runs } = await window.modelLab.runs()
      return { ...base, text: `The Model Lab tab is open in the canvas. It has ${runs.length} saved comparison(s). Read ${dir}\\SUMMARY.md first (results by Hermes route), then results.csv and runs\\<run_id>.json in the same folder.`, truncated: false }
    }
    // Deliberately closed to the bridge: no text out of the settings tab, and nothing in it can be driven.
    return {
      ...base,
      text: tab.kind === 'settings'
        ? 'The settings tab is not readable or operable over the tab bridge. Settings are changed by the user in the window.'
        : tab.kind === 'artifacts' || tab.kind === 'project' || tab.kind === 'chat' || tab.kind === 'capabilities' || tab.kind === 'plugin'
          ? `The ${tabTitle(tab)} tab is open in the canvas.`
          : 'The graph tab has no text.',
      truncated: false
    }
  })
}

/** A terminal takes what a keyboard gives it: a command line followed by Enter (`run`), or raw keys (`type`). Both go
 *  through the terminal on screen, so the user sees every character Hermes types. */
async function actInTerminal(id: string, action: string, args: Args): Promise<unknown> {
  useTabs.getState().warmUp(id)
  const terminal = await terminalReady(id)
  if (action === 'run') {
    const command = text(args.command)
    if (!command.trim()) throw new Error('run needs a command')
    // The bridge gives every request 20 s, so a run answers before that, finished or not.
    const wait = Number(args.wait_ms)
    return terminal.run(command, Math.min(18_000, Math.max(500, Number.isFinite(wait) ? wait : 10_000)))
  }
  if (action === 'type') {
    if (!text(args.text)) throw new Error('type needs text')
    return terminal.type(text(args.text))
  }
  throw new Error('a terminal takes run (command, wait_ms) or type (text)')
}

const where = (args: Args) => ({ ...(text(args.ref) ? { ref: text(args.ref) } : {}), ...(text(args.selector) ? { selector: text(args.selector) } : {}), ...(text(args.text) ? { text: text(args.text) } : {}) })

async function act(args: Args, caller: Caller, track = true): Promise<unknown> {
  const action = text(args.action)
  // Looking, snapping and waiting change nothing: they need no claim on the tab.
  const quiet = quietAct(action)
  const tab = target(args, caller, !quiet, track)
  return withAgentUse(tab.id, callerKey(caller), track, quiet ? 'read' : 'drive', async () => {
    if (tab.kind === 'terminal') return actInTerminal(tab.id, action, args)
    if (action === 'save') {
      const canSave = tab.kind === 'file' && (isEditableTextFile(tab.path) || viewerFor(tab.path) === 'sheet' || viewerFor(tab.path) === 'docx')
      if (!canSave) throw new Error('only an editable file tab (text, CSV/TSV, XLSX, or DOCX) can be saved')
      if (!useTabs.getState().dirty[tab.id]) return { saved: true, note: 'nothing to save' }
      const saved = await savers.get(tab.id)?.()
      if (!saved) throw new Error('the file was not saved in full: it changed on disk since it was opened, it could not be written, or it was edited while it was being written. The user decides in the tab.')
      return { saved: true }
    }
    if (!isPage(tab)) throw new Error('this tab takes no page actions; a text file is edited on disk with your own file tools and read back here')
    const view = await pageOf(tab)
    if (action === 'js' || action === 'insert' || action === 'annotate') {
      const marks = marksOf(tab, view)
      const why = scriptRefusal(action, marks)
      if (why) throw new Error(why)
      marks.scripted = true
    }
    // As a user gesture: without one Chromium treats what a click starts as the page acting by itself, which blocks popups
    // and leaves the new page out of the back and forward history.
    const run = (script: string) => view.executeJavaScript(script, true)
    const after = async (result: Record<string, unknown>) => (result.done === false ? result : { ...result, ...(await settle(view, tab)) })
    switch (action) {
      case 'look': return run(lookScript(Math.min(300, Math.max(10, Number(args.max) || 120)), { ...(text(args.filter) ? { filter: text(args.filter) } : {}), ...(args.inViewOnly === true ? { inViewOnly: true } : {}) }))
      case 'snap': {
        const snap = await run(snapScript(Math.min(120, Math.max(5, Number(args.max) || 35)), Math.min(8000, Math.max(200, Number(args.textLimit) || 2000))))
        const prof = tab.kind === 'web' || tab.kind === 'mail' ? tabProfile(tab) : undefined
        return { ...snap, ...(prof ? { profile: prof } : {}) }
      }
      case 'click': return after(await run(clickScript(where(args))))
      case 'fill': return after(await run(fillScript({ ...(text(args.ref) ? { ref: text(args.ref) } : {}), ...(text(args.selector) ? { selector: text(args.selector) } : {}), ...(text(args.field) ? { text: text(args.field) } : {}) }, text(args.text), args.enter === true)))
      case 'scroll': return run(scrollScript(text(args.to) || String(args.pixels ?? '')))
      case 'numbers-show': {
        await run(lookScript(80, { inViewOnly: true }))
        return run(showNumbersScript(48))
      }
      case 'numbers-hide': return run(hideNumbersScript())
      case 'type-focused': return run(typeFocusedScript(text(args.text)))
      case 'key': {
        // The key is made in the page, never sent through the keyboard: real key events reach a page only while it holds the
        // keyboard, and the keyboard belongs to the user (they may be typing the next message, or be in another program).
        // shortcut: a page that accepts only trusted key events does not hear these; use `js`, or computer use, for such a page.
        const { keyCode, modifiers } = parseKey(text(args.key))
        await run(keyScript(keyCode, modifiers))
        return after({ done: true, pressed: text(args.key) })
      }
      case 'insert': {
        if (!text(args.text)) throw new Error('insert needs text')
        // Put in at the caret by the page itself, for the same reason a key is.
        const typed = await run(insertScript(text(args.text)))
        return typed.done === false ? typed : { done: true, inserted: text(args.text).length }
      }
      case 'go': {
        const url = text(args.url)
        if (tab.kind === 'file') throw new Error('a file tab stays on its file; open the address in a tab (canvas open <address>)')
        if (!/^https?:\/\//i.test(url)) throw new Error('go needs an http or https address')
        view.loadURL(url).catch(() => {}) // a redirect or a stop rejects; where the page ended up is reported below
        return after({ done: true })
      }
      case 'back': if (!view.canGoBack()) return { done: false, why: 'there is no page to go back to' }; view.goBack(); return after({ done: true })
      case 'forward': if (!view.canGoForward()) return { done: false, why: 'there is no page to go forward to' }; view.goForward(); return after({ done: true })
      case 'reload': view.reload(); return after({ done: true })
      case 'wait': {
        const wanted = text(args.text)
        const limit = Math.min(15_000, Math.max(500, Number(args.ms) || 8_000))
        for (let waited = 0; waited < limit; waited += 250) {
          if (wanted ? await run(hasTextScript(wanted)).catch(() => false) : !view.isLoading()) return { done: true, waited, ...(await settle(view, tab)) }
          await sleep(250)
        }
        return { done: false, why: wanted ? `"${wanted}" did not appear in ${limit} ms` : `the page was still loading after ${limit} ms` }
      }
      case 'js': return after(await runPageCode(run, text(args.code)))
      case 'annotate': {
        const op = text(args.op) || 'add'
        if (op !== 'add' && op !== 'hold' && op !== 'remove' && op !== 'clear') {
          throw new Error('annotate takes add, hold, remove or clear')
        }
        return run(agentAnnotateScript(op, where(args), text(args.label)))
      }
      case 'shot': {
        // A picture needs pixels: a tab behind the one in view is not painted.
        if (tab.id !== useTabs.getState().active) throw new Error('only the tab in view can be pictured; read it as text (canvas read), or bring it to the front first (canvas show)')
        const image = await view.capturePage()
        const size = image.getSize()
        if (!size.width || !size.height) throw new Error('the page gave no picture (it is not painted yet)')
        return { png: image.toDataURL(), width: size.width, height: size.height }
      }
      default: throw new Error('unknown action; a page takes look, click, fill, key, insert, scroll, go, back, forward, reload, wait, js, annotate and shot')
    }
  })
}

function open(args: Args, caller: Caller, track = true): unknown {
  const kind = text(args.kind)
  const state = useTabs.getState()
  // Behind the tab in view when asked, and always for a session that is not the open conversation.
  const quiet = args.background === true || !caller.foreground
  const mine = (t: Tab) => state.owner[t.id] === (caller.session ?? '')
  const before = state.tabs.length
  const tooMany = openRefusal(before, state.tabs.filter(t => state.owner[t.id] === caller.session).length, caller)
  if (tooMany) throw new Error(tooMany)
  let id: string
  const requestedProfile = args.profile === 'personal' ? 'personal' : args.profile === 'work' ? 'work' : undefined
  if (kind === 'mail') id = state.openMail(args.account === 'gmail-work' ? 'gmail-work' : args.account === 'gmail' ? 'gmail' : 'outlook', quiet)
  else if (kind === 'web' && text(args.url)) {
    const url = text(args.url)
    if (url !== 'about:blank' && !/^https?:\/\//i.test(url)) throw new Error('open needs an http or https address')
    // In the background a session gets a tab of its own, so it never works in a page the user or another session is using.
    const wantProf = requestedProfile ?? 'work'
    const own = !caller.foreground ? state.tabs.find(t => t.kind === 'web' && t.url === url && tabProfile(t) === wantProf && mine(t)) : undefined
    if (own) { state.warmUp(own.id); id = own.id } else id = state.openWeb(url, quiet, args.new === true || !caller.foreground, undefined, requestedProfile)
  } else if (kind === 'file' && text(args.path)) {
    // Opening a file that is already open goes back to its tab and has it read the file again.
    const path = asWindowsPath(text(args.path))
    const same = (a: string) => a.replace(/\\/g, '/').toLowerCase() === path.replace(/\\/g, '/').toLowerCase()
    state.openFile(path, quiet)
    id = useTabs.getState().tabs.find(t => t.kind === 'file' && same(t.path))!.id
    if (quiet) state.warmUp(id)
  } else if (kind === 'terminal') {
    // The terminal already open is reused, so its working directory and history carry on; a session in the background
    // reuses only one it opened. `new: true` asks for another.
    const found = args.new === true ? undefined : state.tabs.find(t => t.kind === 'terminal' && (caller.foreground || mine(t)))
    if (found) { if (quiet) state.warmUp(found.id); else state.activate(found.id); id = found.id }
    else id = state.openTerminal(quiet)
  } else if (kind === 'artifacts') {
    id = state.openArtifacts(quiet)
  } else if (kind === 'project') {
    id = state.openProject(quiet)
  } else if (kind === 'capabilities') {
    const sec = text(args.section)
    const valid = sec === 'skills' || sec === 'plugins' || sec === 'connectors' || sec === 'toolsets' ? sec : undefined
    id = state.openCapabilities(valid, quiet)
  } else if (kind === 'model-lab') {
    id = state.openModelLab(quiet)
  } else if (kind === 'kanban') {
    id = state.openKanban(quiet)
  } else if (kind === 'plugin') {
    const pid = text(args.pluginId)
    if (!isKnownPluginTabId(pid)) throw new Error(`unknown plugin tab id: ${pid}`)
    id = state.openPlugin(pid as PluginTabId, quiet)
  } else if (kind === 'graph') {
    if (!quiet) state.activate('graph')
    id = 'graph'
  } else throw new Error('open needs kind mail with account, web with url, file with path, terminal, artifacts, project, capabilities, model-lab, kanban, plugin or graph')
  const made = useTabs.getState().tabs.length > before
  if (made && caller.session) useTabs.getState().own(id, caller.session)
  if (track && id !== 'graph') touchAgentUse(id, callerKey(caller))
  lastTab.set(callerKey(caller), id)
  const tab = useTabs.getState().tabs.find(t => t.id === id)!
  return { ...info(tab, caller), opened: made, ...(quiet ? { behind: true } : {}) }
}

async function loginFill(args: Args, caller: Caller, track = true): Promise<unknown> {
  const tab = target(args, caller, true, track)
  if (tab.kind !== 'web' && tab.kind !== 'mail') throw new Error('only web and mail tabs take a login')
  return withAgentUse(tab.id, callerKey(caller), track, 'drive', async () => {
    // Main decrypts, checks the page's own host and fills; neither this window nor the agent ever holds the password.
    const view = await pageOf(tab)
    const marks = marksOf(tab, view)
    const why = scriptRefusal('loginFill', marks)
    if (why) throw new Error(why)
    // Marked before main fills, not after: a `js` served meanwhile must already be refused. Taken back only if the fill threw.
    const had = marks.filled
    marks.filled = true
    try { return await window.shell.logins.fill(text(args.login), view.getWebContentsId()) } catch (e) { marks.filled = had; throw e }
  })
}

const FAR = ['read', 'act', 'loginFill', 'close', 'activate']
/** Actions that change nothing on a page: they need no claim on the tab. */
const quietAct = (action: string) => ['look', 'snap', 'wait', 'shot'].includes(action)

/** A tab in a browser window of its own: who may do what is decided here, exactly as for a tab of this window; the window
 *  that holds the page then does it, and its answer comes back with the tab's number as Hermes knows it. */
async function askFar(picked: { n: number; far: FarTab }, action: string, args: Args, caller: Caller, track = true): Promise<unknown> {
  const { far } = picked
  const key = callerKey(caller)
  if (track) {
    const took = takeoverRefusal(far.id, key)
    if (took) throw new Error(took)
  }
  const tab = { kind: far.kind, owner: far.owner }
  if (action === 'activate' && !caller.foreground) throw new Error('only the conversation open in the window brings a tab to the front; yours is marked for the user in the tab strip')
  const why = action === 'close' ? closeRefusal(tab, caller, pilots.get(far.id), Date.now())
    : action === 'loginFill' || (action === 'act' && !quietAct(text(args.action))) ? refusal(tab, caller, pilots.get(far.id), Date.now())
    : null
  if (why) throw new Error(why)
  const isDrive = action === 'loginFill' || (action === 'act' && !quietAct(text(args.action)))
  if (isDrive) pilots.set(far.id, { session: key, at: Date.now() })
  lastTab.set(key, far.id)
  const { session: _session, tab: _tab, ...rest } = args
  let result: unknown
  const runFar = async () => {
    try { result = await window.shell.popout.ask(far.slot, { action: action as FarAction, args: { ...rest, id: far.id } }) } catch (error) {
      // That window's own words, without Electron's prefix. A window whose last tab was closed closes with it, and may be gone before it answers: the tab is closed all the same.
      const why = ipcMessage(error)
      if (why === TAKEOVER_REFUSAL) {
        takeovers.set(far.id, { session: key, at: Date.now() })
        pilots.delete(far.id)
        agentUse.delete(far.id)
        syncAgentUseSnapshot()
        throw new Error(why)
      }
      if (!(action === 'close' && /closed before it answered|is not open|no longer open/.test(why))) throw new Error(why)
    }
  }
  await withAgentUse(far.id, key, track && action !== 'close', isDrive ? 'drive' : 'read', runFar)
  if (action === 'close') { pilots.delete(far.id); clearAgentUse(far.id); return { closed: far.id } }
  if (action === 'activate') {
    if (track) touchAgentUse(far.id, key, 'read', true)
    const pilot = { ...farPilot(far), front: true }
    return { ...pilot, line: tabLine(pilot) }
  } // it is the tab that window shows now; the window's own report follows
  return result && typeof result === 'object' && !Array.isArray(result) ? { ...result, n: picked.n, window: far.slot } : result
}

export async function handleBridgeRequest(request: Request): Promise<unknown> {
  const args = request.args ?? {}
  const caller = callerOf(args)
  // Direct Left Alt user voice reflexes (`runDirectCanvas`) are the user's own clicks, not an agent session piloting a tab.
  const track = !request.id.startsWith('direct-')
  const state = useTabs.getState()
  if (FAR.includes(request.action)) {
    // Close and show need a tab named; the rest fall back to the tab in view (or the one this session last used).
    const named = request.action === 'close' || request.action === 'activate'
    const picked = pickTab(numbered(), args.id ?? args.tab, named ? undefined : caller.foreground ? state.active : lastTab.get(callerKey(caller)))
    if (picked.far) return askFar(picked, request.action, args, caller, track)
  }
  switch (request.action) {
    case 'state': {
      const visible = state.tabs.filter(t => t.kind !== 'settings')
      const activeSafe = state.tabs.find(t => t.id === state.active)?.kind === 'settings' ? null : state.active
      const far = farTabs().map(farPilot).map(pilot => ({ ...pilot, ...(pilot.owner ? { mine: pilot.owner === caller.session } : {}), line: tabLine(pilot) }))
      return { protocol: PROTOCOL, active: activeSafe, foreground: caller.foreground, tabs: [...visible.map(t => info(t, caller)), ...far], current: caller.foreground ? activeSafe : lastTab.get(callerKey(caller)) ?? null }
    }
    case 'open': {
      const board = text(args.kind) === 'kanban' ? text(args.board) : ''
      // Opening with a board named switches what an open Kanban tab shows, so it answers to the same rule as `canvas kanban board`.
      const shown = board ? state.tabs.find(t => t.kind === 'kanban') : undefined
      const why = shown ? kanbanRefusal({ kind: shown.kind, owner: state.owner[shown.id] }, caller, pilots.get(shown.id), Date.now()) : null
      if (why) throw new Error(why)
      // The board first: a name that does not exist must not leave a tab behind.
      if (board) await driveKanbanFromBridge('board', { slug: board })
      return open(args, caller, track)
    }
    case 'close': {
      const tab = ownTab(args.id ?? args.tab, undefined)
      if (track) {
        const took = takeoverRefusal(tab.id, callerKey(caller))
        if (took) throw new Error(took)
      }
      // Who may close what is one rule (`closeRefusal`): never a conversation tab, never a tab another session is working in right now.
      const why = closeRefusal({ kind: tab.kind, owner: state.owner[tab.id] }, caller, pilots.get(tab.id), Date.now())
      if (why) throw new Error(why)
      if (state.dirty[tab.id]) throw new Error('this file has edits that are not saved; save it first (canvas save) or leave it open')
      if (tab.kind === 'terminal' && terminalFor(tab.id)?.busy()) throw new Error('a command is still running in this terminal; stop it first or leave the tab open')
      state.close(tab.id)
      pilots.delete(tab.id)
      clearAgentUse(tab.id)
      return { closed: tab.id }
    }
    case 'activate': {
      const tab = ownTab(args.id ?? args.tab, undefined)
      if (track) {
        const took = takeoverRefusal(tab.id, callerKey(caller))
        if (took) throw new Error(took)
      }
      // What the user is looking at is changed only for the conversation the user has open.
      if (!caller.foreground) throw new Error('only the conversation open in the window brings a tab to the front; yours is marked for the user in the tab strip')
      state.activate(tab.id)
      if (track && tab.kind !== 'graph') touchAgentUse(tab.id, callerKey(caller), 'read', true)
      lastTab.set(callerKey(caller), tab.id)
      return info(tab, caller)
    }
    case 'read': return read(args, caller, track)
    case 'kanban': {
      const op = text(args.op)
      if (!op) throw new Error('kanban needs an op: board, focus, filter, refresh or new')
      let ktab: Tab | undefined = state.tabs.find(t => t.kind === 'kanban')
      if (!ktab) {
        if (!caller.foreground) throw new Error('open the Kanban tab first with canvas open kanban')
        const id = state.openKanban(false)
        if (caller.session) useTabs.getState().own(id, caller.session)
        ktab = useTabs.getState().tabs.find(t => t.id === id)
      }
      if (!ktab) throw new Error('could not locate Kanban tab')
      const why = kanbanRefusal({ kind: ktab.kind, owner: useTabs.getState().owner[ktab.id] }, caller, pilots.get(ktab.id), Date.now())
      if (why) throw new Error(why)
      pilots.set(ktab.id, { session: callerKey(caller), at: Date.now() })
      const message = await withAgentUse(ktab.id, callerKey(caller), track, 'drive', () => driveKanbanFromBridge(op, args))
      lastTab.set(callerKey(caller), ktab.id)
      return { ok: true, op, message, tab: numberOf(ktab.id) }
    }
    case 'explorer': return driveExplorer(text(args.op) || 'state', args, caller.foreground)
    case 'sites': return { sites: knownSites().slice(0, 80), logins: await window.shell.logins.list() }
    case 'logins': return window.shell.logins.list()
    case 'loginFill': return loginFill(args, caller, track)
    case 'act': return act(args, caller, track)
    case 'batch': {
      const rawSteps = Array.isArray(args.steps) ? args.steps : []
      const steps = rawSteps.slice(0, 8)
      const results: unknown[] = []
      let allOk = true
      for (const raw of steps) {
        const step = raw && typeof raw === 'object' ? raw as Args : {}
        const stepArgs: Args = {
          ...step,
          ...(args.tab !== undefined && step.tab === undefined ? { tab: args.tab } : {}),
          ...(args.id !== undefined && step.id === undefined ? { id: args.id } : {})
        }
        const farPicked = pickTab(numbered(), stepArgs.id ?? stepArgs.tab, caller.foreground ? state.active : lastTab.get(callerKey(caller)))
        const out = farPicked.far ? await askFar(farPicked, 'act', stepArgs, caller, track) : await act(stepArgs, caller, track)
        results.push(out)
        if (out && typeof out === 'object' && (out as { done?: unknown }).done === false) {
          allOk = false
          break
        }
      }
      return { done: allOk, count: results.length, results }
    }
    case 'bookmarks': {
      const held = () => { const nodes = useBookmarks.getState().nodes; return { links: nodes.filter(n => n.kind === 'link').length, folders: nodes.filter(n => n.kind === 'folder').length } }
      // The whole tree, addresses with their queries included, is for the conversation the user has open; any other session gets the counts and the top level.
      const listed = () => { const nodes = useBookmarks.getState().nodes; return { ...held(), top: childrenOf(nodes, null).map(n => (n.kind === 'folder' ? `${n.title}/` : n.title)), ...(caller.foreground ? { nodes } : {}) } }
      if (!Array.isArray(args.items)) return listed()
      // The user's bookmarks change only for the conversation the user has open, and only in the way that was named.
      if (!caller.foreground) throw new Error('only the conversation open in the window changes the bookmarks')
      if (args.mode !== 'replace' && args.mode !== 'add') throw new Error('say how: replace (the file becomes the whole bookmark list) or add (they go in a folder named Imported)')
      const items = args.items as ImportedBookmark[]
      const before = held()
      useBookmarks.getState().importAll(items, args.mode)
      return { imported: countImported(items), mode: args.mode, before, ...listed() }
    }
    case 'files': {
      // Only the caller's own open conversation (right column or a split canvas chat pane) may read its session files panel.
      const ownStore = caller.foreground
        ? useChat
        : liveStores().find(store => store.getState().sessionId === caller.session)
      if (!ownStore) throw new Error('this session is not open in the Workstation window; only an open conversation can read its session files panel')
      const chatState = ownStore.getState()
      const sid = chatState.sessionId
      const cwd = sid ? useSessions.getState().rows.find(r => r.session_id === sid)?.cwd : undefined
      const summary = resolveSessionFiles(chatState.storedFiles, chatState.rows, { cwd, liveSteps: chatState.turn.steps })
      const pub = (list: typeof summary.uploaded) => list.map(f => ({
        name: f.name,
        path: f.path,
        ext: extension(f.path),
        viewer: viewerFor(f.path),
        ...(f.timestamp ? { timestamp: f.timestamp } : {})
      }))
      return { sessionId: sid, uploaded: pub(summary.uploaded), generated: pub(summary.generated) }
    }
    default: throw new Error(`unknown action ${request.action}`)
  }
}

/** Snapshot of all numbered Canvas & Popout tabs for deterministic voice command target matching. */
export function getTabCandidates(): Array<{ index: number; id: string; kind: string; title: string; url: string; profile?: 'work' | 'personal'; slot?: string | null; active?: boolean }> {
  syncNumbers()
  const state = useTabs.getState()
  const local = state.tabs
    .filter(t => t.kind !== 'settings')
    .map(t => ({
      index: numberOf(t.id),
      id: t.id,
      kind: t.kind,
      title: tabTitle(t),
      url: t.kind === 'web' || t.kind === 'mail' ? (t.url ?? '') : '',
      profile: t.kind === 'web' || t.kind === 'mail' ? tabProfile(t) : undefined,
      slot: null as string | null,
      active: t.id === state.active
    }))
  const far = farTabs().map(t => ({
    index: numberOf(t.id),
    id: t.id,
    kind: t.kind,
    title: t.title || t.url || t.account || 'Browser tab',
    url: t.url ?? '',
    profile: (t.profile === 'personal' ? 'personal' : 'work') as 'work' | 'personal',
    slot: t.slot,
    active: Boolean(t.active)
  }))
  return [...local, ...far].sort((a, b) => a.index - b.index)
}

/** Runs a Canvas bridge operation directly inside the Workstation renderer (zero CLI subprocess startup). */
export function runDirectCanvas(action: string, args: Record<string, unknown> = {}): Promise<unknown> {
  return handleBridgeRequest({ id: `direct-${Date.now()}`, action, args })
}

/** In a popout window of its own: what the Workstation window asks of one of this window's tabs. Who may was decided
 *  there (the claims and the open conversation live in that window); what a page or file has been through is checked here,
 *  where the tab is. Only a browser or file tab of this window, named by its id. */
export async function handleFarRequest(request: Request): Promise<unknown> {
  const args = request.args ?? {}
  const state = useTabs.getState()
  const tab = state.tabs.find(t => t.id === args.id && (t.kind === 'web' || t.kind === 'mail' || t.kind === 'file'))
  if (!tab) throw new Error('that tab is no longer open in its browser window')
  const took = takeoverRefusal(tab.id, 'open')
  if (took) {
    // Hand enforcement back to the Workstation main window (which owns session turn lifecycle) once notified.
    takeovers.delete(tab.id)
    throw new Error(took)
  }
  const caller: Caller = { session: null, foreground: true }
  switch (request.action) {
    case 'read': return read(args, caller, true)
    case 'act': return act(args, caller, true)
    case 'loginFill': return loginFill(args, caller, true)
    case 'close':
      if (state.dirty[tab.id]) throw new Error('this file has edits that are not saved; save it first (canvas save) or leave it open')
      state.close(tab.id)
      clearAgentUse(tab.id)
      return { closed: tab.id }
    case 'activate': state.activate(tab.id); touchAgentUse(tab.id, callerKey(caller), 'read', true); return { shown: tab.id }
    default: throw new Error(`a browser window does not take ${request.action}`)
  }
}
