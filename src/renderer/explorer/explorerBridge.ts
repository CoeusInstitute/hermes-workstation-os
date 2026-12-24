import { baseName, compileQuery, type FxChange, sizeText, tidyPath, typeLabel } from '../../shared/explorer'
import type { VoiceExplorerAction } from '../../shared/voiceControl'
import { bringUp } from '../ui/host'
import { activeTab, addTab, focusedPane, frontWindow, type FxTab, liveOf, openExplorer, patchLive, patchTab, patchWindow, setQuery, showExplorer, step, togglePanes, up, useExplorer, visible } from './useExplorer'

/** Hermes's hands and eyes in the file explorer: the line in the prompt that says what is open and selected, and the
 *  `canvas explorer` command. Hermes goes to folders, searches and selects in the visible window. It changes no file
 *  through here: it proposes, and the user applies. */

const shown = (tab: FxTab, hidden: boolean) => visible(liveOf(tab.id), tab, hidden)

/** One line for the prompt tag, or '' when no explorer is open. */
export function explorerLine(): string {
  // A file picker is named, so Hermes knows a click of its own is waiting for the user; it is never driven from here.
  const asking = useExplorer.getState().windows.find(x => x.pick)?.pick
  const picker = asking ? `file picker waiting for the user: ${asking.title}` : ''
  const w = frontWindow()
  if (!w) return picker.replace(/[\[\]\r\n]+/g, ' ').slice(0, 160)
  const tab = activeTab(focusedPane(w)), sel = [...liveOf(tab.id).sel]
  const bits = [tab.query ? `search "${tab.query.slice(0, 40)}"${tab.deep ? ' in all subfolders' : ''}` : '', sel.length ? `${sel.length} selected: ${sel.slice(0, 3).map(p => (tab.deep ? p : baseName(p))).join(', ')}${sel.length > 3 ? ', …' : ''}` : ''].filter(Boolean)
  return `file explorer ${tab.path || 'Home'}${bits.length ? ` (${bits.join('; ')})` : ''}${picker ? `; ${picker}` : ''}`.replace(/[\[\]\r\n]+/g, ' ').slice(0, 320)
}

/** Brings the explorer up for Hermes. A window that has just been driven does not take the keyboard (`Explorer.tsx`): the user
 *  may be typing, and their next Delete or Enter would land on files. */
const show = (path?: string, own = false) => { useExplorer.setState({ agentAt: Date.now() }); const agentWin = own ? openExplorer(path) : showExplorer(path); useExplorer.setState({ agentWin }) }

const settled = async (tabId: string, ms = 15_000): Promise<void> => {
  const end = Date.now() + ms
  while (Date.now() < end) { const l = liveOf(tabId); if (!l.busy && l.seq) return; await new Promise(r => setTimeout(r, 40)) }
}

function state(max = 60) {
  const w = frontWindow()
  const p = useExplorer.getState().proposal
  const proposal = p ? { state: p.state, changes: p.changes.length, ...(p.result ? { done: p.result.done.length, failed: p.result.failed } : {}) } : null
  if (!w) return { open: false, proposal }
  const tab = activeTab(focusedPane(w)), live = liveOf(tab.id), rows = shown(tab, w.hidden)
  return {
    open: true, path: tab.path || 'Home', view: tab.view, ...(tab.query ? { query: tab.query } : {}), ...(tab.deep ? { subfolders: true, looked_at: live.found?.scanned, complete: live.found?.done && !live.found.capped } : {}), ...(live.error ? { error: live.error } : {}),
    selected: [...live.sel], total: rows.length, items: rows.slice(0, max).map(e => ({ name: e.name, ...(tab.deep ? { path: e.path } : {}), type: typeLabel(e), ...(e.dir ? {} : { size: sizeText(e.size) }), modified: new Date(e.mtime).toISOString().slice(0, 16) })), proposal
  }
}

/** `foreground`: the call is from the open conversation. Only that one moves what is in view. */
export async function driveExplorer(op: string, args: Record<string, unknown>, foreground: boolean): Promise<unknown> {
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const max = Math.min(500, Math.max(1, Number(args.max) || 60))
  if (op === 'state') return state(max)
  if (!foreground) throw new Error('only the conversation open in the window drives the explorer; read it with canvas explorer state, and use your own tools for files')
  useExplorer.setState({ agentAt: Date.now(), agentWin: args.new === true ? '' : frontWindow()?.id ?? '' })
  if (op === 'open') {
    const path = tidyPath(text(args.path)) || undefined // none given: the window comes up as it is
    if (path) await window.fx!.stamp(path) // a folder that is not there is said here, and nothing on screen moves
    show(path, args.new === true)
    await settled(activeTab(focusedPane(frontWindow()!)).id)
    return state(max)
  }
  if (op === 'search') {
    const query = text(args.query)
    compileQuery(query) // throws in words
    const root = tidyPath(text(args.path))
    if (root) await window.fx!.stamp(root)
    show(root || undefined)
    const tab = activeTab(focusedPane(frontWindow()!))
    if (!tab.path) throw new Error('say where to search: canvas explorer search <query> --in <folder>')
    if (root) await settled(tab.id)
    setQuery(tab.id, query, true)
    await new Promise(r => setTimeout(r, 280)) // the field waits this long for more typing
    await settled(tab.id)
    return state(max)
  }
  const w = frontWindow()
  if (op === 'select') {
    if (!w) throw new Error('no explorer is open; canvas explorer open <folder> first')
    const tab = activeTab(focusedPane(w)), rows = shown(tab, w.hidden)
    const names = (Array.isArray(args.names) ? args.names : []).map(n => tidyPath(String(n)).toLowerCase())
    const hits = rows.filter(e => names.includes(e.name.toLowerCase()) || names.includes(e.path.toLowerCase()))
    if (!hits.length) throw new Error('none of these is in the list on screen; canvas explorer state shows it')
    patchLive(tab.id, { sel: new Set(hits.map(e => e.path)), cur: hits[0].path, anchor: hits[0].path })
    return state(max)
  }
  if (op === 'propose') {
    const free = () => { if (['waiting', 'applying'].includes(useExplorer.getState().proposal?.state ?? '')) throw new Error('a proposal is already waiting for the user or being applied; canvas explorer state says when it is done') }
    free()
    const changes = await window.fx!.check(args.changes as FxChange[])
    free() // another may have come in while this one was checked
    if (changes.every(c => c.problem)) throw new Error(`none of these can be done. The first: ${changes[0].problem}`)
    if (!w) show()
    useExplorer.setState({ proposal: { id: crypto.randomUUID(), why: text(args.why).slice(0, 300), changes, state: 'waiting' } })
    return { waiting: true, sound: changes.filter(c => !c.problem).length, left_out: changes.filter(c => c.problem).map(c => ({ from: c.from, to: c.to, why: c.problem })) }
  }
  throw new Error('explorer takes: state, open, search, select or propose')
}

/** Handles voice explorer actions and returns a plain-language summary. */
export function voiceExplorer(action: VoiceExplorerAction, query = ''): string {
  if (action === 'new-window') { const front = frontWindow(); bringUp(`fx:${openExplorer(front && activeTab(focusedPane(front)).path)}`); return 'Opened a new explorer window' }
  showExplorer()
  const w = frontWindow()!, pane = focusedPane(w), tab = activeTab(pane)
  bringUp(`fx:${w.id}`)
  switch (action) {
    case 'search':
      if (!tab.path) throw new Error('Open a folder first, then search it.')
      compileQuery(query) // throws in words
      setQuery(tab.id, query, true)
      return `Searching ${baseName(tab.path)} for "${query}"`
    case 'up': up(tab.id); return 'Up one folder'
    case 'back': step(tab.id, 'back'); return 'Back'
    case 'forward': step(tab.id, 'fwd'); return 'Forward'
    case 'new-tab': addTab(pane.id, tab.path); return 'New folder tab'
    case 'details': case 'grid': case 'columns': patchTab(tab.id, { view: action }); return `Showing ${action === 'grid' ? 'thumbnails' : action}`
    case 'show-preview': case 'hide-preview': patchWindow(w.id, { preview: action === 'show-preview' }); return action === 'show-preview' ? 'Showing the preview' : 'Hid the preview'
    case 'two-panes': case 'one-pane': if ((w.panes.length > 1) !== (action === 'two-panes')) togglePanes(w.id); return action === 'two-panes' ? 'Two panes' : 'One pane'
  }
}
