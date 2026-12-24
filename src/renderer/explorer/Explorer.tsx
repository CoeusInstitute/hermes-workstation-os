import { AppWindow, ArrowDown, ArrowUp, Bot, Check, ChevronLeft, Columns2, Download, Files, FileText, Film, Folder, FolderSearch, GripHorizontal, HardDrive, Home as HomeIcon, Image, Layers, Monitor, Music, PanelRight, type LucideIcon, X } from 'lucide-react'
import { type CSSProperties, type DragEvent, memo, type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { baseName, type FxChecked, type FxDrive, parentOf, previewWidth, samePath, viewerOf } from '../../shared/explorer'
import { askAbout } from '../../shared/askText'
import { AskRow, ContextMenu, menuAt, type MenuAt, MenuRow } from '../ui/ContextMenu'
import { useChat } from '../chat/useChat'
import { EdgeBar } from '../ui/DragBar'
import { FloatButtons, useFloat } from '../ui/floatWindow'
import { clampFrame, type Frame, holdPages, TOP_LEAST } from '../ui/frame'
import { everyDocument, inEveryWindow, useHost } from '../ui/host'
import { Menu } from '../ui/Menu'
import { Modal } from '../ui/Modal'
import { TerminalSpinner } from '../ui/TerminalLoader'
import { useTwoClick } from '../ui/twoClick'
import { useTabs } from '../viewport/useTabs'
import { ExplorerPane, useDrop } from './ExplorerPane'
import { ExplorerPreview } from './ExplorerPreview'
import { Glyph, pathKey } from './icons'
import { DriveFacts, PlaceMenu } from './Places'
import { activeTab, answerProposal, closeExplorer, focusedPane, type FxWindow, go, liveOf, loadPlaces, movePin, moveSearch, openExplorer, openSearch, openWorkspace, patchWindow, placeName, plain, previewTab, raise, refreshShown, removeSearch, removeWorkspace, saveWorkspace, showExplorer, togglePanes, transfer, useExplorer } from './useExplorer'

/** The explorer's floating windows, as Rapid Response floats: over the canvas, moved by the title bar, sized at any edge, and out into a
 *  window of their own for another screen (`ui/floatWindow.tsx`), which they then fill. */

const MIN = { w: 460, h: 320 }
const PREVIEW_LEAST = 300
const LIST_LEAST = 260 // beside a preview in a window of its own, which does not grow by it
const ICON = { size: 14, strokeWidth: 1.5 } as const

const SHORTCUT = 'application/x-hw-shortcut' // a shortcut being moved in the sidebar; files that are dragged come as Files
/** `move`: this one can be dragged to another place among its own kind. */
interface PlaceProps { icon: React.ReactNode; name: string; path: string; here: boolean; onOpen(): void; onMenu?(e: React.MouseEvent): void; hint?: React.ReactNode; tip?: boolean; move?: { kind: string; id: string; to(over: string, after: boolean): void } }
function Place({ icon, name, path, here, onOpen, onMenu, hint, tip = true, move }: PlaceProps) {
  const { over, drop } = useDrop(path)
  const [slot, setSlot] = useState<'above' | 'below' | null>(null)
  const { text, icon: big } = useExplorer(s => s.sizes)
  const mine = (e: DragEvent) => Boolean(move && e.dataTransfer.types.includes(`${SHORTCUT}-${move.kind}`))
  const below = (e: DragEvent) => { const b = e.currentTarget.getBoundingClientRect(); return e.clientY > b.y + b.height / 2 }
  return (
    <button type="button" data-fx-place={path || name} style={{ height: Math.max(28, big + 8, Math.round(text * 1.5) + 8), fontSize: text, '--fx-side': `${big - 1}px` } as CSSProperties} className={`relative flex w-full items-center gap-2 rounded px-2 text-left [&>svg]:h-[var(--fx-side)] [&>svg]:w-[var(--fx-side)] ${over ? 'bg-ac/25 text-tx' : here ? 'is-sel text-tx' : 'text-tx2 hover:bg-sf3 hover:text-tx'}`} title={tip ? path || name : undefined} onClick={onOpen} onContextMenu={onMenu} {...drop}
      draggable={Boolean(move)} onDragStart={move ? e => { e.dataTransfer.setData(`${SHORTCUT}-${move.kind}`, move.id); e.dataTransfer.effectAllowed = 'move' } : undefined}
      onDragOver={e => { if (!mine(e)) { drop.onDragOver?.(e); return } e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setSlot(below(e) ? 'below' : 'above') }}
      onDragLeave={() => { setSlot(null); drop.onDragLeave?.() }}
      onDrop={e => { setSlot(null); if (!mine(e)) { drop.onDrop?.(e); return } e.preventDefault(); const id = e.dataTransfer.getData(`${SHORTCUT}-${move!.kind}`); if (id !== move!.id) move!.to(id, below(e)) }}>
      {icon}<span className="min-w-0 flex-1 truncate">{name}</span>{hint}
      {slot ? <span aria-hidden="true" className={`pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-ac ${slot === 'above' ? '-top-px' : '-bottom-px'}`} /> : null}
    </button>
  )
}

const KNOWN: Record<string, LucideIcon> = { Desktop: Monitor, Downloads: Download, Documents: FileText, Pictures: Image, Videos: Film, Music }
const SIDE = { usual: 196, least: 150, most: 380 }

/** A drive: its free space as a bar, and all about it once the pointer rests on it. */
function DrivePlace({ d, ...place }: { d: FxDrive } & Omit<PlaceProps, 'icon' | 'name' | 'path' | 'hint' | 'tip'>) {
  const host = useHost()
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const timer = useRef(0)
  const hide = () => { window.clearTimeout(timer.current); setAt(null) }
  const show = (el: HTMLElement) => { const b = el.getBoundingClientRect(); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => { loadPlaces(); setAt({ x: b.right + 8, y: Math.min(b.y - 4, host.innerHeight - 200) }) }, 260) }
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return (
    <div onMouseEnter={e => show(e.currentTarget)} onMouseLeave={hide} onMouseDown={hide} onFocus={e => { if (e.target.matches(':focus-visible')) show(e.currentTarget) }} onBlur={hide}>
      <Place {...place} icon={<HardDrive {...ICON} className="shrink-0 text-tx3" />} name={placeName(d.root)} path={d.root} tip={false}
        hint={d.total ? <span className="h-1 w-8 shrink-0 overflow-hidden rounded-full bg-sf4"><span className={`block h-full ${d.free / d.total < 0.08 ? 'bg-rk' : 'bg-n1'}`} style={{ width: `${(1 - d.free / d.total) * 100}%` }} /></span> : null} />
      {at ? createPortal(<div role="tooltip" data-fx-drive-card className="glass-menu pointer-events-none fixed z-[110] w-60 rounded-lg p-3" style={{ left: at.x, top: at.y }}><DriveFacts drive={d} /></div>, host.document.body) : null}
    </div>
  )
}

export function Sidebar({ w, width }: { w: FxWindow; width: number }) {
  const places = useExplorer(s => s.places), pins = useExplorer(s => s.pins), smart = useExplorer(s => s.smart)
  const [menu, setMenu] = useState<{ at: MenuAt; path?: string; search?: string } | null>(null)
  const two = useTwoClick()
  const tab = activeTab(focusedPane(w))
  const to = (path: string) => go(tab.id, path)
  const here = (path: string) => samePath(tab.path, path) && !tab.deep
  const head = (text: string) => <h3 className="px-2 pb-1 pt-3 text-xs text-tx3">{text}</h3>
  const quiet = 'shrink-0 text-tx3'
  const slot = smart.findIndex(x => x.id === menu?.search)
  const icons = useExplorer(s => s.icons)
  const iconOf = (path: string) => { const own = icons[pathKey(path)]; if (own) return <Glyph icon={own} size={14} />; const Icon = places?.drives.some(d => samePath(d.root, path)) ? HardDrive : (places?.home.some(h => samePath(h.path, path)) && KNOWN[placeName(path)]) || Folder; return <Icon {...ICON} className={quiet} /> }
  return (
    <nav aria-label="Places" style={{ width }} className="flex shrink-0 flex-col bg-sb">
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        <Place icon={<HomeIcon {...ICON} className={quiet} />} name="Home" path="" here={here('')} onOpen={() => to('')} />
        {pins.length ? head('Pinned') : null}
        {pins.map(path => <Place key={path} icon={iconOf(path)} name={placeName(path)} path={path} here={here(path)} onOpen={() => to(path)} onMenu={e => setMenu({ at: menuAt(e), path })} move={{ kind: 'pin', id: path, to: (from, after) => movePin(from, path, after) }} />)}
        {smart.length ? head('Saved searches') : null}
        {smart.map(s => <Place key={s.id} icon={<FolderSearch {...ICON} className={quiet} />} name={s.name} path="" here={tab.deep && tab.query === s.query && samePath(tab.path, s.path)} onOpen={() => openSearch(tab.id, s)} onMenu={e => setMenu({ at: menuAt(e), search: s.id })} move={{ kind: 'search', id: s.id, to: (from, after) => moveSearch(from, s.id, after) }} />)}
        {head('Drives')}
        {places?.drives.map(d => <DrivePlace key={d.root} d={d} here={here(d.root)} onOpen={() => to(d.root)} onMenu={e => setMenu({ at: menuAt(e), path: d.root })} />)}
      </div>
      <button type="button" className="flex h-7 shrink-0 items-center gap-1.5 border-t border-ln-soft px-3 text-xs text-tx3 hover:text-tx" onClick={() => patchWindow(w.id, { side: false })}><ChevronLeft size={12} />Hide sidebar</button>
      {menu?.path ? <PlaceMenu at={menu.at} path={menu.path} name={placeName(menu.path)} paneId={w.focus} onClose={() => setMenu(null)} /> : null}
      {menu?.search ? <ContextMenu at={menu.at} label="Saved search" onClose={() => setMenu(null)}>
        <AskRow text={() => { const s = smart.find(x => x.id === menu.search); return askAbout(`the files "${s?.query}" finds in ${s?.path}`) }} onClose={() => setMenu(null)} />
        {slot > 0 ? <MenuRow icon={ArrowUp} label="Move up" onPick={() => { setMenu(null); moveSearch(menu.search!, smart[slot - 1].id, false) }} /> : null}
        {slot >= 0 && slot < smart.length - 1 ? <MenuRow icon={ArrowDown} label="Move down" onPick={() => { setMenu(null); moveSearch(menu.search!, smart[slot + 1].id, true) }} /> : null}
        <MenuRow icon={X} label={two.armed === menu.search ? 'Click again to remove' : 'Remove search'} onPick={() => { if (two.confirm(menu.search!)) { setMenu(null); removeSearch(menu.search!) } }} />
      </ContextMenu> : null}
    </nav>
  )
}

function Workspaces({ w }: { w: FxWindow }) {
  const list = useExplorer(s => s.workspaces)
  const [name, setName] = useState('')
  const two = useTwoClick()
  const now = list.find(x => x.id === w.workspace)
  return (
    <Menu title="Workspaces" tip="A workspace remembers its folders, tabs, panes and views, and brings them back when you return to it" align="left" width={270} trigger="btn btn-quiet !h-7 max-w-[200px] !px-2" icon={<Layers {...ICON} className="shrink-0" />} label={<span className="truncate">{now?.name ?? 'Workspaces'}</span>}>
      {close => (
        <>
          {list.map(ws => (
            <div key={ws.id} className="flex items-center gap-1">
              <button type="button" role="menuitem" className="menu-item min-w-0 flex-1" aria-current={ws.id === w.workspace || undefined} onClick={() => { close(); openWorkspace(w.id, ws.id) }}><Layers {...ICON} className="shrink-0 text-tx3" /><span className="truncate">{ws.name}</span></button>
              <button type="button" className={`icon-btn !h-7 ${two.armed === ws.id ? '!w-auto px-1.5 text-xs !text-rk' : '!w-7'}`} aria-label={`Remove ${ws.name}`} title="Remove this workspace (takes a second click). Files are not touched." onClick={() => { if (two.confirm(ws.id)) removeWorkspace(ws.id) }}>{two.armed === ws.id ? 'Remove?' : <X size={12} />}</button>
            </div>
          ))}
          {now ? <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); openWorkspace(w.id, null) }}>Leave workspace</button> : null}
          {list.length ? <div className="divider my-1" /> : <p className="px-2.5 py-1.5 text-xs text-tx3">Name what this window shows now, such as a client or a project. It keeps itself up to date.</p>}
          <form className="flex gap-1.5 p-1" onSubmit={e => { e.preventDefault(); if (name.trim()) { saveWorkspace(w.id, name); setName(''); close() } }}>
            <input value={name} aria-label="Name of the new workspace" placeholder="New workspace" className="h-7 min-w-0 flex-1 rounded bg-well px-2 text-sm text-tx outline-none focus-visible:ring-1 focus-visible:ring-ln2" onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key !== 'Escape') e.stopPropagation() }} />
            <button type="submit" className="btn !h-7" disabled={!name.trim()}>Save</button>
          </form>
        </>
      )}
    </Menu>
  )
}

const EDGES = [['n', 'inset-x-2 top-0 h-1.5 cursor-ns-resize'], ['s', 'inset-x-2 bottom-0 h-1.5 cursor-ns-resize'], ['w', 'inset-y-2 left-0 w-1.5 cursor-ew-resize'], ['e', 'inset-y-2 right-0 w-1.5 cursor-ew-resize'], ['nw', 'left-0 top-0 h-3 w-3 cursor-nwse-resize'], ['ne', 'right-0 top-0 h-3 w-3 cursor-nesw-resize'], ['sw', 'bottom-0 left-0 h-3 w-3 cursor-nesw-resize'], ['se', 'bottom-0 right-0 h-3 w-3 cursor-nwse-resize']] as const

const ExplorerWindow = memo(function ExplorerWindow({ w, z, front }: { w: FxWindow; z: number; front: boolean }) {
  const tab = activeTab(focusedPane(w))
  const live = useExplorer(s => s.live[tab.id]) ?? liveOf(tab.id)
  const jobs = useExplorer(s => s.jobs), agentAt = useExplorer(s => s.agentAt), driven = useExplorer(s => s.agentWin === w.id), working = useChat(s => s.turn.busy), proposal = useExplorer(s => s.proposal)
  const [ratios, setRatios] = useState<Record<string, number>>({})
  const [frame, setFrame] = useState<Frame>(w.frame)
  const [, tick] = useState(0)
  const drag = useRef<{ x: number; y: number; from: Frame; edge: string } | null>(null)
  // Dragged widths: `split` is where the drag of a bar began, and the window as a whole keeps its size meanwhile.
  const [previewW, setPreviewW] = useState(w.previewW), [sideW, setSideW] = useState(w.sideW ?? SIDE.usual)
  const split = useRef<{ panel: number; list: number; side: number; x: number; to: Partial<FxWindow> } | null>(null)
  useEffect(() => { setPreviewW(w.previewW); setSideW(w.sideW ?? SIDE.usual) }, [w.previewW, w.sideW])
  const box = useRef<HTMLDivElement>(null)
  const float = useFloat({ name: `fx:${w.id}`, title: `${tab.path ? placeName(tab.path) : 'Home'} - Explorer`, open: true, min: { w: LIST_LEAST + PREVIEW_LEAST, h: MIN.h }, place: w.place, onPlace: place => patchWindow(w.id, { place }), onClose: () => void closeExplorer(w.id), onFocus: () => raise(w.id), quiet: () => Date.now() - useExplorer.getState().agentAt < 2000 })
  const { host, isOut } = float
  useEffect(() => setFrame(w.frame), [w.frame])
  useEffect(() => { const on = () => tick(n => n + 1); host.addEventListener('resize', on); return () => host.removeEventListener('resize', on) }, [host])
  useEffect(() => { if (Date.now() - useExplorer.getState().agentAt > 2000) box.current?.querySelector<HTMLElement>('[data-fx-list]')?.focus({ preventScroll: true }) }, []) // the keys work from the first moment, except when Hermes opened it: the user may be typing
  useEffect(() => () => { if (drag.current) holdPages(false) }, [])
  // The robot stays for as long as the turn that drives this window runs, and a moment after it.
  useEffect(() => { if (!driven || working) return; const timer = setTimeout(() => useExplorer.setState({ agentWin: '' }), 8000); return () => clearTimeout(timer) }, [driven, working, agentAt])

  const view = { width: host.innerWidth, height: host.innerHeight }
  const picked = live.sel.size ? live.entries.filter(e => live.sel.has(e.path)) : []
  const cur = picked.find(e => e.path === live.cur) ?? picked[0] ?? null
  // The panel slides out of the side: the window grows by it, so the list keeps its width, and gives way only at the screen's edge.
  // Unsaved edits keep it out, whatever is opened, closed or selected meanwhile: taking it away would throw them away.
  const dirty = useTabs(s => Boolean(s.dirty[previewTab(w.id)]))
  const out = dirty || (w.preview && Boolean(cur) && Boolean(tab.path))
  // A window of its own does not grow by the preview: too narrow for all three, the sidebar gives way, not the file names.
  const lists = LIST_LEAST * w.panes.length
  const side = w.side && (!isOut || !out || view.width >= lists + PREVIEW_LEAST + sideW)
  const rim = isOut ? 0 : 24, least = isOut ? lists + (side ? sideW : 0) : MIN.w
  const h = isOut ? view.height : Math.min(Math.max(MIN.h, frame.h), view.height - 24)
  const wide = useRef(0)
  if (cur && !dirty) wide.current = previewWidth(cur.dir ? 'other' : picked.length > 1 ? 'docx' : viewerOf(cur), ratios[cur.path] ?? null, h, view.width - rim - least)
  const panel = out ? Math.min(Math.max(PREVIEW_LEAST, previewW ?? wide.current), view.width - rim - least) : 0
  const listW = isOut ? view.width - panel : Math.min(Math.max(MIN.w, frame.w), view.width - 24 - panel)
  const width = listW + panel
  const at = clampFrame({ ...frame, w: width, h }, view)
  const x = panel ? Math.max(12, Math.min(at.x, view.width - 12 - width)) : at.x

  const grab = (edge: string) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || (edge === 'move' && (e.target as HTMLElement).closest('button, input'))) return
    drag.current = { x: e.clientX, y: e.clientY, from: { x, y: at.y, w: listW, h }, edge }
    e.currentTarget.setPointerCapture(e.pointerId)
    holdPages(true)
  }
  const move = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x, dy = e.clientY - d.y, f = { ...d.from }
    if (d.edge === 'move') { f.x += dx; f.y += dy } else {
      if (d.edge.includes('e')) f.w = Math.max(MIN.w, d.from.w + dx)
      if (d.edge.includes('s')) f.h = Math.max(MIN.h, d.from.h + dy)
      if (d.edge.includes('w')) { f.w = Math.max(MIN.w, d.from.w - dx); f.x = d.from.x + d.from.w - f.w }
      if (d.edge.includes('n')) { f.h = Math.max(MIN.h, d.from.h - dy); f.y = Math.max(TOP_LEAST, d.from.y + d.from.h - f.h) }
    }
    setFrame(f)
    if (d.edge === 'move') float.dragged(e)
  }
  const drop = (e: ReactPointerEvent<HTMLElement>) => { const d = drag.current; if (d) { drag.current = null; holdPages(false); if (d.edge === 'move' && float.dropped(e, { x: d.x - d.from.x, y: d.y - d.from.y })) return; patchWindow(w.id, { frame: clampFrame({ ...frame, w: listW, h }, view) }) } }
  const handlers = { onPointerMove: move, onPointerUp: drop, onPointerCancel: drop }
  const start = () => { split.current = { panel, list: listW, side: sideW, x, to: {} } }
  const keep = (patch?: Partial<FxWindow>) => { const to = patch ?? split.current?.to; split.current = null; if (to) patchWindow(w.id, to) }
  const slide = (dx: number) => { const s = split.current; if (!s) return; const next = Math.min(Math.max(PREVIEW_LEAST, s.panel - dx), s.panel + s.list - least); const f = { x: s.x, y: at.y, w: s.panel + s.list - next, h }; s.to = isOut ? { previewW: next } : { previewW: next, frame: f }; setPreviewW(next); if (!isOut) setFrame(f) }
  const slideSide = (dx: number) => { const s = split.current; if (!s) return; const next = Math.min(SIDE.most, Math.max(SIDE.least, s.side + dx)); s.to = { sideW: next }; setSideW(next) }
  const button = (label: string, tip: string, Icon: typeof X, on: boolean | undefined, act: () => void) => <button type="button" className="icon-btn !h-7 !w-7" aria-label={label} title={tip} aria-pressed={on} onClick={act}><Icon {...ICON} /></button>
  const waiting = front && proposal && proposal.state !== 'declined' && proposal.state !== 'applied'
  return float.wrap(
    <div ref={box} role="dialog" aria-label={`Explorer, ${tab.path || 'Home'}`} data-fx-window={w.id} data-modal-tone={front ? 'accent' : undefined} className="modal-card no-drag fixed flex flex-col outline-none transition-[width,left] duration-150 ease-out motion-reduce:transition-none"
      style={{ left: x, top: at.y, width, height: h, zIndex: z, ...(drag.current || split.current ? { transition: 'none' } : {}) }} onPointerDownCapture={() => raise(w.id)}>
      <div className="modal-head shrink-0 cursor-move !gap-2 !px-3 !py-1.5" title="Drag to move, also out to another screen" onPointerDown={grab('move')} {...handlers} data-fx-grab>
        <GripHorizontal size={14} strokeWidth={1.5} className="modal-grip shrink-0" aria-hidden="true" />
        <span className="shrink-0 text-sm font-semibold text-tx">Explorer</span>
        <Workspaces w={w} />
        {driven ? <span role="status" data-fx-agent className="flex shrink-0 items-center gap-1.5 text-xs text-act" title="Hermes is driving this window"><Bot size={15} strokeWidth={1.7} className="canvas-tab-bot-active" />Hermes</span> : null}
        <span className="min-w-0 flex-1" />
        {button('New explorer window', 'Open another explorer window (Ctrl+N)', AppWindow, undefined, () => void openExplorer(tab.path))}
        {button('Two panes', w.panes.length > 1 ? 'Back to one pane' : 'Two panes side by side, to move and compare files', Columns2, w.panes.length > 1, () => togglePanes(w.id))}
        {button('Preview', 'Slide out a preview of the selected file (Space)', PanelRight, w.preview, () => patchWindow(w.id, { preview: !w.preview }))}
        <FloatButtons />
        <button type="button" className="icon-btn icon-btn-close !h-7 !w-7" aria-label="Close explorer" title="Close this window" onClick={() => closeExplorer(w.id)}><X {...ICON} /></button>
      </div>
      {waiting ? <Proposal /> : null}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 shrink-0" style={{ width: listW - 2 }}>
          {side ? <Sidebar w={w} width={sideW} /> : null}
          {side ? <EdgeBar label="Resize the sidebar" title="Drag to resize. Double-click for the usual width." onStart={start} onDrag={slideSide} onEnd={() => keep()} onReset={() => keep({ sideW: undefined })} /> : null}
          <div className="flex min-w-0 flex-1 divide-x divide-ln">{w.panes.map(p => <ExplorerPane key={p.id} w={w} pane={p} only={w.panes.length === 1} />)}</div>
        </div>
        {out ? <EdgeBar label="Resize the preview" title="Drag to resize. Double-click to size it to the file again." onStart={start} onDrag={slide} onEnd={() => keep()} onReset={() => keep({ previewW: undefined })}
          grip={dirty ? undefined : { points: 'right', hidden: false, label: 'Hide the preview', title: 'Hide the preview (Space)', onToggle: () => patchWindow(w.id, { preview: false }) }} /> : null}
        {out ? <ExplorerPreview w={w} moving={float.moving} e={cur} picked={picked} width={panel - 3} sized={Boolean(previewW) || Boolean(cur && ratios[cur.path])} onRatio={(path, r) => setRatios(old => (old[path] === r ? old : { ...(Object.keys(old).length > 400 ? {} : old), [path]: r }))} /> : null}
      </div>
      {front && Object.values(jobs).map(j => (
        <div key={j.id} className="flex h-8 shrink-0 items-center gap-2.5 border-t border-ln bg-sf px-3 text-xs text-tx2" role="status"><TerminalSpinner size={14} /><span className="shrink-0">{j.label}</span><span className="num shrink-0 text-tx3">{Math.min(j.done + 1, j.total)} of {j.total}</span><span className="min-w-0 flex-1 truncate text-tx3">{j.name}</span><StopJob id={j.id} /></div>
      ))}
      {front ? <Conflicts /> : null}
      {isOut ? null : EDGES.map(([edge, cls]) => <div key={edge} className={`absolute z-10 ${cls}`} data-fx-edge={edge} onPointerDown={grab(edge)} {...handlers} />)}
    </div>
  )
})

/** A file that is being copied is finished first: Windows' copy cannot be broken off inside one. */
function StopJob({ id }: { id: string }) {
  const [asked, setAsked] = useState(false)
  return <button type="button" className="btn btn-quiet !h-6 !px-2 text-xs" disabled={asked} title="Stops after the file that is being copied now" onClick={() => { setAsked(true); window.fx!.stopTransfer(id) }}>{asked ? 'Stopping after this file' : 'Stop'}</button>
}

/** What Hermes wants to change, line by line. Nothing happens until Apply is pressed, and only what is listed. */
const VERB: Record<FxChecked['kind'], string> = { move: 'Move', copy: 'Copy', trash: 'Recycle', folder: 'New folder' }
function Proposal() {
  const p = useExplorer(s => s.proposal)
  const two = useTwoClick()
  if (!p) return null
  const bins = p.changes.filter(c => c.kind === 'trash' && !c.problem).length
  const sound = p.changes.filter(c => !c.problem).length, held = p.changes.length - sound
  const rename = (c: FxChecked) => c.kind === 'move' && c.from && c.to && samePath(parentOf(c.from), parentOf(c.to))
  return (
    <section aria-label="Changes Hermes proposes" data-fx-proposal className="flex max-h-[45%] shrink-0 flex-col border-b border-ln bg-sf">
      <div className="flex items-center gap-3 px-3 py-2">
        <Bot size={16} strokeWidth={1.5} className="shrink-0 text-ac" />
        <p className="min-w-0 flex-1 text-sm text-tx">{p.why || 'Hermes proposes these changes.'}<span className="num ml-2 text-xs text-tx3">{sound} {sound === 1 ? 'change' : 'changes'}{held ? `, ${held} cannot be done` : ''}</span></p>
        <button type="button" className="btn btn-quiet" disabled={p.state === 'applying'} onClick={() => void answerProposal(false)}>Decline</button>
        <button type="button" className="btn btn-primary" disabled={!sound || p.state === 'applying'} title={bins ? 'Some of these go to the Recycle Bin, so this takes a second click' : undefined} onClick={() => { if (!bins || two.confirm(p.id)) void answerProposal(true) }}>{p.state === 'applying' ? <TerminalSpinner size={14} /> : <Check {...ICON} />}{two.armed === p.id ? `Apply and recycle ${bins}?` : `Apply ${sound}`}</button>
      </div>
      <ol className="min-h-0 overflow-y-auto px-3 pb-2">
        {p.changes.map((c, i) => (
          <li key={i} className="grid grid-cols-[84px_1fr] gap-x-2 border-t border-ln-soft py-1.5 text-xs">
            <span className={c.kind === 'trash' ? 'text-rk' : 'text-tx2'}>{rename(c) ? 'Rename' : VERB[c.kind]}</span>
            <span className="min-w-0 break-all text-tx">{c.from ? <span className="block">{c.from}{c.dir ? <span className="text-tx3"> (folder and all in it)</span> : null}</span> : null}{c.to ? <span className="block text-tx2">{c.from ? 'to ' : ''}{rename(c) ? baseName(c.to) : c.to}</span> : null}{c.problem ? <span className="block text-ng">Left out: {c.problem}</span> : null}</span>
          </li>
        ))}
      </ol>
    </section>
  )
}

function Conflicts() {
  const asking = useExplorer(s => s.asking)
  if (!asking) return null
  const { kind, paths, dir, conflicts } = asking
  const close = () => useExplorer.setState({ asking: null })
  const answer = (how: 'replace' | 'both' | 'skip') => void transfer(kind, paths, dir, how)
  const one = conflicts.length === 1
  return (
    <Modal title={one ? `${baseName(dir)} already has "${baseName(conflicts[0])}"` : `${baseName(dir)} already has ${conflicts.length} of these`} subtitle={`${kind === 'copy' ? 'Copying' : 'Moving'} ${paths.length === 1 ? '1 item' : `${paths.length} items`}. Nothing has been changed yet.`} icon={<Files {...ICON} />} scrimClass="fixed inset-0 z-[118]" onClose={close} dataAttr={{ 'data-fx-conflicts': true }}
      footer={<><button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>{paths.length > conflicts.length ? <button type="button" className="btn btn-secondary" onClick={() => answer('skip')}>Skip {one ? 'it' : 'these'}</button> : null}<button type="button" className="btn btn-danger" onClick={() => answer('replace')}>Replace</button><button type="button" className="btn btn-primary" onClick={() => answer('both')}>Keep both</button></>}>
      {one ? null : <ul className="mb-3 max-h-40 list-disc overflow-y-auto pl-4">{conflicts.slice(0, 50).map(c => <li key={c} className="break-all">{baseName(c)}</li>)}</ul>}
      <p>Replace sends what is there now to the Recycle Bin. Keep both adds "Copy" to the new name.</p>
    </Modal>
  )
}

export function ExplorerWindows() {
  const all = useExplorer(s => s.windows)
  const windows = plain(all) // a file picker is drawn by `FilePickers`
  const open = all.length > 0
  // Ctrl+Shift+E, from anywhere in the window and in those of the popups. No watcher holds a folder open: what is on screen asks for its folder's date.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.ctrlKey && e.shiftKey && !e.altKey && !e.repeat && e.key.toLowerCase() === 'e') { e.preventDefault(); showExplorer() } }
    return inEveryWindow(host => { host.addEventListener('keydown', onKey); return () => host.removeEventListener('keydown', onKey) })
  }, [])
  useEffect(() => {
    if (!open) return
    const look = () => { if (everyDocument().some(d => d.hasFocus())) refreshShown() }
    const timer = setInterval(look, 2000)
    const off = inEveryWindow(host => { host.addEventListener('focus', refreshShown); return () => host.removeEventListener('focus', refreshShown) })
    return () => { clearInterval(timer); off() }
  }, [open])
  return <>{windows.map((w, i) => <ExplorerWindow key={w.id} w={w} z={80 + i} front={i === windows.length - 1} />)}{windows.length ? null : <Conflicts />}</>
}
