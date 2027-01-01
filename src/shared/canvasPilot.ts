/**
 * The rules of piloting the canvas, shared by the window (which enforces them), the prompt tag (which tells Hermes what is
 * open) and the tests. Nothing here touches the DOM or the store.
 *
 * Who may do what:
 * - The conversation open in the window is in the foreground: it may bring tabs to the front and work in any tab.
 * - Any other Hermes session is in the background: it never changes what the user is looking at, and it works in tabs it
 *   opened itself (and in a mailbox, of which there is one per account).
 * - Two sessions never work in one tab at the same moment: a tab a session changed in the last minute is that session's.
 */

export const PROTOCOL = 2
export const LOCK_MS = 60_000

export interface PilotTab {
  /** `n` is the tab's number for as long as the window runs: given when the tab is first seen, never given to another
   *  tab after it closes, so a number Hermes was told still means the same tab several commands later. */
  id: string; n: number; kind: string; title: string; active: boolean
  url?: string; path?: string; account?: string; pluginId?: string; profile?: 'work' | 'personal'
  /** A text file with edits that have not been saved. */
  dirty?: boolean
  /** Compact live viewer state for a file tab (e.g. `slide 3/10` or `sheet Pricing`), omitted when none. */
  viewNote?: string
  /** The Hermes session that opened it; absent for a tab the user opened. */
  owner?: string
  /** A tab in a browser window of its own: the window's number; `front` when it is the tab that window shows. */
  window?: string
  front?: boolean
}

export interface Caller { session: string | null; foreground: boolean }

/** The tabs Hermes may read and drive with page/file/terminal actions. The graph, settings and workspace views are the window's own. */
export const drivable = (kind: string): boolean => kind === 'web' || kind === 'mail' || kind === 'file' || kind === 'terminal'
/** Tabs Hermes is told about in the prompt tag and `canvas tabs`. Settings is NEVER visible or reachable. */
export const visibleInTag = (kind: string): boolean =>
  kind === 'graph' || kind === 'artifacts' || kind === 'project' || kind === 'chat' || kind === 'capabilities' || kind === 'model-lab' || kind === 'kanban' || kind === 'plugin' || drivable(kind)

/** The name a session goes by in the lock table: a call that names no session is the open conversation. */
export const callerKey = (caller: Caller): string => caller.session ?? 'open'

/** Why this caller may not change this tab, or null when it may. Reading is never refused. */
export function refusal(tab: Pick<PilotTab, 'kind' | 'owner'>, caller: Caller, pilot: { session: string; at: number } | undefined, now: number): string | null {
  if (!drivable(tab.kind)) return `the ${tab.kind} tab is the window's own and cannot be driven`
  if (pilot && pilot.session !== callerKey(caller) && now - pilot.at < LOCK_MS) return 'another Hermes session is working in this tab right now; open a tab of your own (canvas open <address> --new) or try again in a minute'
  if (!caller.foreground && tab.kind !== 'mail' && tab.owner !== caller.session) return 'this tab belongs to the user or to another session; a session that is not the open conversation works in tabs it opened itself (canvas open <address>)'
  return null
}

/** View-control permission check for `canvas kanban ...` on the Kanban canvas tab (board switch, task focus, filter, refresh). */
export function kanbanRefusal(tab: Pick<PilotTab, 'kind' | 'owner'>, caller: Caller, pilot: { session: string; at: number } | undefined, now: number): string | null {
  if (tab.kind !== 'kanban') return `tab is ${tab.kind}, not the Kanban tab; open it first with canvas open kanban`
  if (pilot && pilot.session !== callerKey(caller) && now - pilot.at < LOCK_MS) return 'another Hermes session is using the Kanban tab right now; try again in a minute'
  if (!caller.foreground && tab.owner !== caller.session) return 'only the open conversation (or the session that opened the Kanban tab) may change what the Kanban view shows'
  return null
}

/** Whether a caller may close a tab. Null when allowed. Closing is not driving: a caller may close the window's own tabs it
 *  can open (Artifacts, Project, Capabilities, a plugin tab), and the open conversation closes any tab when the user asks. What
 *  stays: the graph; a conversation tab (its reply may be running and its field may hold a draft, so the user closes it); a
 *  tab another session is working in right now; and, for a session behind the window, every tab it did not open. */
export function closeRefusal(tab: Pick<PilotTab, 'kind' | 'owner'>, caller: Caller, pilot: { session: string; at: number } | undefined, now: number): string | null {
  if (tab.kind === 'graph') return 'the graph tab cannot be closed'
  if (tab.kind === 'chat') return 'a conversation tab is closed by the user in the window, not by a caller'
  if (pilot && pilot.session !== callerKey(caller) && now - pilot.at < LOCK_MS) return 'another Hermes session is working in this tab right now; leave it open, or try again in a minute'
  if (!caller.foreground && tab.owner !== caller.session) return 'a session that is not the open conversation closes only tabs it opened'
  return null
}

/** What a page has been through since it last navigated, as far as the bridge knows: scripted by a caller (js, insert,
 *  annotate), or given a saved login. Script that ran on a page can keep listening, so the two never share one page:
 *  otherwise a caller could install a listener, have the login filled and read the password back. Null when allowed. */
export function scriptRefusal(action: string, page: { scripted?: boolean; filled?: boolean } | undefined): string | null {
  if (action === 'loginFill' && page?.scripted) return 'a script ran on this page since it loaded, so it could be listening for the password; reload the page first (canvas reload), then fill the login'
  if ((action === 'js' || action === 'insert' || action === 'annotate') && page?.filled) return `a saved login was filled on this page, so ${action} is refused here until the page navigates`
  return null
}

export const MAX_OPEN_TABS = 40
export const MAX_SESSION_TABS = 8
/** Why `canvas open` makes no more tabs, or null: 40 in all, and 8 for a session behind the window (a stuck loop of opens must not pile up pages). */
export function openRefusal(total: number, owned: number, caller: Caller): string | null {
  return total >= MAX_OPEN_TABS || (!caller.foreground && owned >= MAX_SESSION_TABS) ? 'too many tabs are open; close one first (canvas close <n>)' : null
}

/** Names that hold credentials: a file tab of one inside Hermes's own folders is not read out over the bridge. */
export const CREDENTIAL_FILE = /^(\.env.*|auth\.json|.*\.(pem|key)|credentials.*)$/i

/** Which tab a command means: a number from the list, an id, or nothing (the tab in view for the open conversation, the
 *  tab it last used for a session in the background). */
export function pickTab<T extends { id: string; n: number }>(tabs: T[], wanted: unknown, fallback: string | undefined): T {
  if (wanted !== undefined && wanted !== null && wanted !== '') {
    const text = String(wanted)
    const byNumber = /^\d{1,4}$/.test(text) ? tabs.find(t => t.n === Number(text)) : undefined
    const tab = byNumber ?? tabs.find(t => t.id === text)
    if (!tab) throw new Error(`no tab ${text}; canvas tabs lists them`)
    return tab
  }
  const tab = tabs.find(t => t.id === fallback)
  if (!tab) throw new Error('no tab to work in yet: open one (canvas open <address>) or name one by its number (canvas tabs)')
  return tab
}

const clean = (value: string, max: number) => { const text = value.replace(/[\[\]\r\n]+/g, ' ').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max - 1)}…` : text }
/** Keeps short file paths verbatim and middle-truncates long paths so the filename and extension (.pptx, .xlsx, .mp4) stay visible. */
const cleanPath = (value: string, max: number) => {
  const text = value.replace(/[\[\]\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (text.length <= max) return text
  const sep = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
  const tail = sep >= 0 ? text.slice(sep) : text.slice(-Math.floor(max / 2))
  if (tail.length >= max - 6) return `${text.slice(0, 5)}…${tail.slice(-(max - 6))}`
  const headLen = Math.max(6, max - tail.length - 1)
  return `${text.slice(0, headLen)}…${tail}`
}
/** An address without its query and fragment: those can carry tokens, and they are not needed to know what is open. */
export const bareAddress = (url: string): string => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? clean(u.host + (u.pathname === '/' ? '' : u.pathname), 70) : clean(url.split(/[?#]/)[0], 70) } catch { return clean(url, 70) } }

/** One tab as one line, the same in the prompt tag and in `canvas tabs`. */
export function tabLine(tab: PilotTab): string {
  const notes = [tab.active ? 'in view' : '', tab.viewNote ? clean(tab.viewNote, 36) : '', tab.profile === 'personal' ? 'personal' : '', tab.window ? `in browser window ${tab.window}${tab.front ? ', shown there' : ''}` : '', tab.dirty ? 'unsaved edits' : '', tab.owner ? 'opened by Hermes' : ''].filter(Boolean)
  const what = tab.kind === 'file' ? `file ${cleanPath(tab.path ?? '', 120)}`
    : tab.kind === 'web' ? `web ${bareAddress(tab.url ?? '')}${tab.title ? ` "${clean(tab.title, 50)}"` : ''}`
    : tab.kind === 'mail' ? `mail ${tab.account ?? ''}${tab.title ? ` "${clean(tab.title, 50)}"` : ''}`
    : tab.kind === 'terminal' ? `terminal ${clean(tab.title, 30)}`
    : tab.kind === 'plugin' ? `plugin ${clean(tab.pluginId ?? tab.title, 40)}${tab.title ? ` "${clean(tab.title, 40)}"` : ''}`
    : tab.kind
  return `${tab.n} ${what}${notes.length ? ` (${notes.join(', ')})` : ''}`
}

const MAX_TABS = 14
const MAX_SITES = 12

/** Compact per-prompt router: identify Workstation, load task guidance on demand, and report bounded tab/site state.
 *  Keep the active named tab within the cap; Settings is never named. This snapshot does not grant foreground authority. */
export function workstationTag(tabs: PilotTab[], sites: string[], explorer = ''): string {
  const named = tabs.filter(t => visibleInTag(t.kind))
  const active = tabs.find(t => t.active)
  const view = active && visibleInTag(active.kind) ? `tab ${active.n}` : 'a private tab'
  const included = named.slice(0, MAX_TABS)
  // "This page" must remain identifiable even when the active tab is beyond the summary cap.
  if (active && visibleInTag(active.kind) && !included.includes(active)) included[included.length - 1] = active
  const lines = included.map(tabLine)
  if (named.length > MAX_TABS) lines.push(`and ${named.length - MAX_TABS} more (canvas tabs)`)
  if (explorer) lines.push(`${explorer} (canvas explorer)`)
  const used = sites.slice(0, MAX_SITES).map(site => clean(site, 40))
  return `\n\n[workstation-ui: surface=hermes-workstation (NOT native Hermes Desktop). Visible or signed-in work: use \`canvas\`; load workstation-canvas for tab controls, comments and recordings. Not desktop_ui. Bulk research: web tools. In view: ${view}.\n${lines.join('\n')}${used.length ? `\nsites used in this browser: ${used.join(', ')}${sites.length > MAX_SITES ? ', more with canvas sites' : ''}` : ''}]`
}

const TAG_TEST = /\[(?:workstation-ui|Recent voice action):[^\]]*\]/
const ATTACHED_CONTEXT_MARKER = /(?:^|\n)--- Attached Context ---\s*\n/
// How each block and warning agent/context_references.py appends opens, up to the reference it is about. A header over
// anything else is the user's own text (native Desktop's rule, lib/chat-messages/hydration.ts).
const CONTEXT_FOOTER = /(?:^|\n)--- (?:Attached Context ---\s*\n(?:📄|🧾|📎|📁|🌐|📌) (\S.*?)(?: \(| — )|Context Warnings ---\s*\n- (\S.*?): )/gu
const CONTEXT_HEADER_REF_RE = /^(?:(?:#{1,6}|[^\w\s@`]+)\s+)?(@(?:file|folder|url|image|tool|terminal):(?:"[^"\n]+"|'[^'\n]+'|`[^`\n]+`|\S+))/gm

/** True when a prompt already carries a hidden `[workstation-ui: ...]` tag. */
export const hasWorkstationTag = (text: string | undefined): boolean => /\[workstation-ui:[^\]]*\]/.test(text ?? '')

/** The prompt without its workstation / voice-receipt tags, for display. Strips tags whether they sit at the end or before gateway-appended `@file:` / `--- Attached Context ---` / turn-note blocks. */
export function stripWorkstationTag(text: string | undefined): string {
  const raw = text ?? ''
  if (!TAG_TEST.test(raw)) return raw
  return raw
    .replace(/\n*\[(?:workstation-ui|Recent voice action):[^\]]*\][ \t]*(?=\n|$)/g, '\n\n')
    .replace(/\n*\[(?:workstation-ui|Recent voice action):[^\]]*\][ \t]*/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '')
}

const insideFence = (text: string): boolean => {
  let open = ''
  for (const line of text.split('\n')) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (mark && !open) open = mark
    else if (mark && mark.startsWith(open) && line.trim() === mark) open = ''
  }
  return open !== ''
}

/** Where the gateway's footer of a stored prompt starts. The user can quote the headers: a real footer follows the reference
 *  it expands, outside code. Older rows lost those references, so otherwise the first footer outside code counts. */
function contextFooterStart(text: string): number | undefined {
  const footers = Array.from(text.matchAll(CONTEXT_FOOTER), m => {
    const before = text.slice(0, m.index)
    const ref = m[1] ?? m[2]
    return { at: m.index, code: insideFence(before), own: before.includes(ref) || (ref.startsWith('git ') && /@(?:diff|staged|git:)/.test(before)) || ref.startsWith('@ context injection ') }
  })
  return (footers.find(f => f.own && !f.code) ?? footers.find(f => !f.code) ?? footers.find(f => f.own))?.at
}

/** Strip gateway-injected `--- Attached Context ---` and `--- Context Warnings ---` blocks from stored user messages (parity with native Desktop's hydration.ts), keeping any header `@file:`/`@folder:` ref not already in the prose. */
export function stripAttachedContext(text: string | undefined): string {
  const raw = text ?? ''
  const start = contextFooterStart(raw)
  const visible = raw.slice(0, start).trimEnd()
  const footer = start === undefined ? '' : raw.slice(start)
  const marker = ATTACHED_CONTEXT_MARKER.exec(footer)
  if (!marker) return visible
  const attached = footer.slice(marker.index + marker[0].length)
  // Strip fenced code blocks inside attached content before scanning header lines (`📄 @file:...`, `### @file:...`, or standalone `@file:...`), so tokens quoted inside an attached file's body are never hoisted.
  const outsideFences = attached.replace(/```[\s\S]*?```/g, '')
  const refs = [...new Set(Array.from(outsideFences.matchAll(CONTEXT_HEADER_REF_RE)).map(m => m[1]))]
  const missing = refs.filter(ref => !visible.includes(ref))
  return [visible, missing.join('\n')].filter(Boolean).join('\n\n') || visible
}

/** Display text of a user message: removes both the hidden workstation tag and any gateway-expanded attached-context boilerplate. */
export const cleanUserPrompt = (text: string | undefined): string => stripAttachedContext(stripWorkstationTag(text))

/** Attach non-image `@file:`/`@folder:` refs BEFORE any trailing `[workstation-ui: ...]` tag so the hidden tag always stays at the end of the client prompt. */
export function appendRefsBeforeTag(text: string, refs: string[]): string {
  if (refs.length === 0) return text
  const m = /\n*\[workstation-ui:[^\]]*\]\s*$/.exec(text)
  if (!m) return [text, '', ...refs].join('\n')
  const head = text.slice(0, m.index)
  const tag = text.slice(m.index)
  return `${[head, '', ...refs].join('\n')}${tag}`
}

const KEY_NAMES: Record<string, string> = { enter: 'Enter', return: 'Enter', tab: 'Tab', escape: 'Escape', esc: 'Escape', backspace: 'Backspace', delete: 'Delete', space: 'Space', up: 'Up', down: 'Down', left: 'Left', right: 'Right', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown' }
const MODIFIERS: Record<string, 'control' | 'shift' | 'alt'> = { ctrl: 'control', control: 'control', shift: 'shift', alt: 'alt' }

/** "Ctrl+Shift+A", "Enter", "F5" as the key code and modifiers Electron's input events take. */
export function parseKey(combo: string): { keyCode: string; modifiers: Array<'control' | 'shift' | 'alt'> } {
  const parts = combo.split('+').map(part => part.trim()).filter(Boolean)
  const key = parts.pop() ?? ''
  const modifiers = parts.map(part => { const m = MODIFIERS[part.toLowerCase()]; if (!m) throw new Error(`unknown modifier ${part}; use Ctrl, Shift or Alt`); return m })
  const keyCode = KEY_NAMES[key.toLowerCase()] ?? (/^f\d{1,2}$/i.test(key) ? key.toUpperCase() : key.length === 1 ? key.toUpperCase() : '')
  if (!keyCode) throw new Error(`unknown key ${key || combo}; use a letter, a digit, F1 to F12, or one of ${Object.values(KEY_NAMES).filter((v, i, a) => a.indexOf(v) === i).join(', ')}`)
  return { keyCode, modifiers }
}
