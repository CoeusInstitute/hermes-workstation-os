import { AppWindow, ArrowUpDown, Check, ChevronLeft, ClipboardPaste, Columns3, Copy, CopyPlus, ExternalLink, FileArchive, FilePlus, Folder, FolderOpen, FolderPlus, ImagePlus, Info, LayoutGrid, List, ListChecks, MonitorCog, PackageOpen, PanelTop, Pencil, Pin, PinOff, RefreshCw, RotateCcw, Rows3, Scissors, Shapes, SquareTerminal, TextCursor, Trash2, Undo2, ZoomIn } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { ARCHIVES, baseName, type FxEntry, type FxMenuItem, parentOf, samePath } from '../../shared/explorer'
import { AskRow, ContextMenu, type MenuAt, MenuLine, MenuRow } from '../ui/ContextMenu'
import { bringHome } from '../ui/host'
import { useTwoClick } from '../ui/twoClick'
import { referenceFor } from '../viewport/projectLogic'
import { openFile, openTerminal } from '../viewport/useTabs'
import { forgetAsked } from './asked'
import { Glyph, ICONS, kindKey, pathKey, TONE, TONE_NAME } from './icons'
import { addTab, compressFiles, copyFiles, createHere, extractFiles, type FxPane, type FxTab, type FxWindow, go, load, openExplorer, openOutside, pasteFiles, patchLive, patchTab, patchWindow, said, setIcon, setSizes, SIZES, togglePin, transfer, trashFiles, undoLast, useExplorer } from './useExplorer'

/** The explorer's right-click menus. A row that ends in an arrow opens a page of the same menu, in the same place. */

export function Back({ label, onBack }: { label: string; onBack(): void }) {
  return <><button type="button" role="menuitem" className="menu-item !text-tx3" onClick={onBack}><ChevronLeft size={14} strokeWidth={1.5} className="shrink-0" /><span className="min-w-0 flex-1 truncate">{label}</span></button><MenuLine /></>
}

// ---- Windows' own menu ----

type Theirs = { token: string; items: FxMenuItem[] } | { error: string } | null
/** Asked for as soon as our own menu opens: the programs in it take about a second to answer. */
function useTheirs(paths: string[], on: boolean): Theirs {
  const [got, setGot] = useState<Theirs>(null)
  const key = paths.join('|')
  useEffect(() => {
    if (!on || !window.fx?.menu) return
    let live = true
    window.fx.menu(key.split('|')).then(m => { if (live) setGot(m) }, e => { if (live) setGot({ error: said(e) }) })
    return () => { live = false }
  }, [key, on])
  return got
}
const WIPES = /\b(shred|wipe|erase|permanent|delete)/i // rows of other programs that remove for good: they take a second click, like ours
function TheirRows({ got, trail, onTrail, onClose }: { got: Theirs; trail: number[]; onTrail(trail: number[]): void; onClose(): void }) {
  const two = useTwoClick()
  if (!got) return <p className="px-2.5 py-1.5 text-xs text-tx3" role="status">Asking Windows…</p>
  if ('error' in got) return <p className="px-2.5 py-1.5 text-xs text-tx3">{got.error}</p>
  let rows = got.items
  for (const i of trail) rows = rows[i]?.sub ?? []
  if (!rows.length) return <p className="px-2.5 py-1.5 text-xs text-tx3">Windows has nothing more for this.</p>
  const pick = (r: FxMenuItem) => { if (WIPES.test(r.label) && !two.confirm(String(r.id))) return; onClose(); void window.fx!.runMenu(got.token, r.id).catch(said.toast) }
  return <>{rows.map((r, i) => (r.line ? <MenuLine key={i} /> : <MenuRow key={i} label={two.armed === String(r.id) ? `Click again: ${r.label}` : r.label} danger={WIPES.test(r.label)} disabled={r.off} more={Boolean(r.sub)} onPick={() => (r.sub ? onTrail([...trail, i]) : pick(r))} />))}</>
}
const trailName = (got: Theirs, trail: number[]) => { let rows = got && 'items' in got ? got.items : [], name = 'More from Windows'; for (const i of trail) { name = rows[i]?.label ?? name; rows = rows[i]?.sub ?? [] } return name }

// ---- the icon of a file, a folder or a whole kind ----

export function IconPage({ e }: { e: Pick<FxEntry, 'dir' | 'path'> }) {
  const icons = useExplorer(s => s.icons)
  const own = icons[pathKey(e.path)], kind = icons[kindKey(e)]
  const [wide, setWide] = useState(!own && Boolean(kind)) // for all of its kind
  const key = wide ? kindKey(e) : pathKey(e.path), now = icons[key]
  const every = e.dir ? 'All folders' : kindKey(e) === '.' ? 'All without an ending' : `All ${kindKey(e)} files`
  const chip = (on: boolean) => `h-7 min-w-0 flex-1 truncate rounded px-2 text-xs ${on ? 'is-sel text-tx' : 'text-tx2 hover:bg-sf3'}`
  return (
    <div data-fx-icons>
      <div className="flex gap-1 px-1 pb-1.5" role="group" aria-label="Which ones"><button type="button" className={chip(!wide)} aria-pressed={!wide} onClick={() => setWide(false)}>Only this one</button><button type="button" className={chip(wide)} aria-pressed={wide} onClick={() => setWide(true)}>{every}</button></div>
      <div className="flex justify-between px-2 pb-1.5" role="group" aria-label="Colour">
        {(Object.keys(TONE) as Array<keyof typeof TONE>).map(t => <button key={t} type="button" aria-label={TONE_NAME[t]} title={TONE_NAME[t]} aria-pressed={(now?.tone ?? 'ac') === t} className={`flex h-6 w-6 items-center justify-center rounded-full ${TONE[t]} ${(now?.tone ?? 'ac') === t ? 'shadow-[inset_0_0_0_1.5px_currentColor]' : ''}`} onClick={() => setIcon(key, { ...(now?.name ? now : { name: e.dir ? 'folder' : 'file' }), tone: t, picture: undefined })}><span className="h-3 w-3 rounded-full bg-current" /></button>)}
      </div>
      <div className="grid grid-cols-7 gap-0.5 px-1">
        {Object.keys(ICONS).map(name => <button key={name} type="button" aria-label={`Icon ${name}`} aria-pressed={now?.name === name && !now.picture} className={`flex h-8 items-center justify-center rounded ${now?.name === name && !now.picture ? 'is-sel' : 'hover:bg-sf3'}`} onClick={() => setIcon(key, { name, tone: now?.tone ?? 'ac' })}><Glyph icon={{ name, tone: now?.tone ?? 'ac' }} size={16} /></button>)}
      </div>
      <MenuLine />
      <MenuRow icon={ImagePlus} label="Use a picture…" onPick={() => void window.files.pick?.(['png', 'jpg', 'jpeg', 'webp', 'ico', 'bmp']).then(([picture]) => { if (picture) setIcon(key, { picture, at: Date.now() }) }).catch(said.toast)} />
      {now ? <MenuRow icon={RotateCcw} label="Back to its own icon" onPick={() => setIcon(key, null)} /> : null}
    </div>
  )
}

// ---- text and icon size ----

export function SizeControls() {
  const sizes = useExplorer(s => s.sizes)
  const row = (label: string, which: 'text' | 'icon') => (
    <label className="flex items-center gap-2 px-2.5 py-1.5 text-xs text-tx2"><span className="w-9 shrink-0">{label}</span>
      <input type="range" min={SIZES[which].min} max={SIZES[which].max} step={1} value={sizes[which]} aria-label={`${label} size`} className="min-w-0 flex-1 accent-[var(--ac)]" onChange={e => setSizes({ [which]: Number(e.target.value) })} />
      <span className="num w-8 shrink-0 text-right text-tx3">{sizes[which]}</span>
    </label>
  )
  return <div data-fx-sizes>{row('Text', 'text')}{row('Icons', 'icon')}<MenuRow icon={RotateCcw} label="Usual size" hint="Ctrl+0" onPick={() => setSizes({ text: SIZES.text.usual, icon: SIZES.icon.usual })} /></div>
}

// ---- a file, a folder, or several ----

export function EntryMenu({ at, w, pane, tab, e, held, onOpenPick, onClose }: { at: MenuAt; w: FxWindow; pane: FxPane; tab: FxTab; e: FxEntry; /** What it was opened on. */ held: FxEntry[]; onOpenPick?(): void; onClose(): void }) {
  const [page, setPage] = useState<'main' | 'theirs' | 'icon'>('main')
  const [trail, setTrail] = useState<number[]>([])
  const two = useTwoClick()
  const pinned = useExplorer(s => s.pins.some(p => samePath(p, e.path)))
  const paths = useMemo(() => held.map(x => x.path), [held]), many = held.length > 1, key = paths.join('|'), pick = Boolean(w.pick)
  const got = useTheirs(paths, !pick)
  const act = (fn: () => unknown) => () => { onClose(); void fn() }
  const packed = held.every(x => !x.dir && ARCHIVES.has(x.ext))
  let rows: ReactNode
  if (page === 'theirs') rows = <><Back label={trailName(got, trail)} onBack={() => (trail.length ? setTrail(trail.slice(0, -1)) : setPage('main'))} /><TheirRows got={got} trail={trail} onTrail={setTrail} onClose={onClose} /></>
  else if (page === 'icon') rows = <><Back label="Change icon" onBack={() => setPage('main')} /><IconPage e={e} /></>
  else rows = (
    <>
      {many ? null : e.dir ? (
        <><MenuRow icon={FolderOpen} label="Open" hint="Enter" onPick={act(() => go(tab.id, e.path))} /><MenuRow icon={PanelTop} label="Open in new tab" onPick={act(() => addTab(pane.id, e.path))} />{pick ? null : <MenuRow icon={AppWindow} label="Open in new window" onPick={act(() => openExplorer(e.path))} />}</>
      ) : (
        <>{pick ? <MenuRow icon={Check} label="Choose" hint="Enter" onPick={act(() => onOpenPick?.())} /> : <MenuRow icon={PanelTop} label="Open in canvas" hint="Enter" onPick={act(() => { openFile(e.path); bringHome() })} />}<MenuRow icon={ExternalLink} label="Open in its own app" onPick={act(() => openOutside(e.path))} /><MenuRow icon={ExternalLink} label="Open with…" onPick={act(() => window.fx!.openWith(e.path))} /></>
      )}
      {many && !pick && held.every(x => !x.dir) ? <MenuRow icon={PanelTop} label={`Open ${Math.min(10, held.length)} in canvas`} onPick={act(() => { for (const x of held.slice(0, 10)) openFile(x.path); bringHome() })} /> : null}
      <AskRow text={held.map(x => referenceFor(x.path, x.dir)).join('')} onClose={onClose} />
      {packed ? (
        <>
          <MenuLine />
          <MenuRow icon={PackageOpen} label={many ? `Extract all ${held.length} here` : 'Extract all here'} onPick={act(() => extractFiles(paths))} />
          <MenuRow icon={PackageOpen} label="Extract all to…" onPick={act(async () => { const dir = await window.files.pickDirectory?.(); if (dir) await extractFiles(paths, dir) })} />
        </>
      ) : null}
      <MenuLine />
      <MenuRow icon={Scissors} label="Cut" hint="Ctrl+X" onPick={act(() => copyFiles(paths, true))} />
      <MenuRow icon={Copy} label="Copy" hint="Ctrl+C" onPick={act(() => copyFiles(paths, false))} />
      {!many && e.dir ? <MenuRow icon={ClipboardPaste} label="Paste into folder" onPick={act(() => pasteFiles(e.path))} /> : null}
      {tab.deep ? null : <MenuRow icon={CopyPlus} label="Duplicate" onPick={act(() => transfer('copy', paths, parentOf(e.path)))} />}
      <MenuRow icon={Copy} label={many ? 'Copy paths' : 'Copy path'} onPick={act(() => window.shell.copy(paths.join('\n')))} />
      <MenuRow icon={TextCursor} label={many ? 'Copy names' : 'Copy name'} onPick={act(() => window.shell.copy(held.map(x => x.name).join('\n')))} />
      <MenuLine />
      {many ? null : <MenuRow icon={Pencil} label="Rename" hint="F2" onPick={act(() => patchLive(tab.id, { rename: e.path }))} />}
      <MenuRow icon={FileArchive} label="Compress to zip" onPick={act(() => compressFiles(paths))} />
      {many ? null : <MenuRow icon={Shapes} label="Change icon" more onPick={() => setPage('icon')} />}
      {!many && e.dir ? <MenuRow icon={pinned ? PinOff : Pin} label={pinned ? 'Unpin' : 'Pin to sidebar'} onPick={act(() => togglePin(e.path))} /> : null}
      {!many && !pick ? <MenuRow icon={SquareTerminal} label="Terminal here" onPick={act(() => { void openTerminal(e.dir ? e.path : parentOf(e.path)); bringHome() })} /> : null}
      {tab.deep && !many ? <MenuRow icon={FolderOpen} label="Go to its folder" onPick={act(() => go(tab.id, e.path.slice(0, -e.name.length), e.path))} /> : null}
      {many ? null : <MenuRow icon={FolderOpen} label="Show in Windows Explorer" onPick={act(() => window.files.revealInWindows(e.path))} />}
      {pick ? null : <MenuRow icon={MonitorCog} label="More from Windows" more onPick={() => setPage('theirs')} />}
      <MenuRow icon={Info} label="Properties" onPick={act(() => window.fx!.properties(paths).catch(said.toast))} />
      <MenuLine />
      <MenuRow icon={Trash2} danger label={two.armed === key ? `Click again to recycle ${many ? held.length : 'it'}` : many ? `Move ${held.length} to Recycle Bin` : 'Move to Recycle Bin'} hint="Del" onPick={() => { if (two.confirm(key)) { onClose(); void trashFiles(paths) } }} />
    </>
  )
  return <ContextMenu at={at} label={e.name} onClose={onClose}>{rows}</ContextMenu>
}

// ---- the empty part of a folder ----

const SORTS = { name: 'Name', mtime: 'Date modified', type: 'Type', size: 'Size' } as const
export function FolderMenu({ at, w, tab, all, onClose }: { at: MenuAt; w: FxWindow; tab: FxTab; /** Every path shown, for Select all. */ all(): string[]; onClose(): void }) {
  const [page, setPage] = useState<'main' | 'view' | 'sort' | 'theirs'>('main')
  const [trail, setTrail] = useState<number[]>([])
  const pinned = useExplorer(s => s.pins.some(p => samePath(p, tab.path)))
  const pick = Boolean(w.pick), here = useMemo(() => [tab.path], [tab.path])
  const got = useTheirs(here, !pick && page === 'theirs')
  const act = (fn: () => unknown) => () => { onClose(); void fn() }
  let rows: ReactNode
  if (page === 'theirs') rows = <><Back label={trailName(got, trail)} onBack={() => (trail.length ? setTrail(trail.slice(0, -1)) : setPage('main'))} /><TheirRows got={got} trail={trail} onTrail={setTrail} onClose={onClose} /></>
  else if (page === 'sort') rows = <><Back label="Sort by" onBack={() => setPage('main')} />{(Object.keys(SORTS) as Array<keyof typeof SORTS>).map(by => <MenuRow key={by} label={SORTS[by]} current={tab.by === by} onPick={act(() => patchTab(tab.id, { by, desc: by === 'mtime' || by === 'size' }))} />)}<MenuLine /><MenuRow label="Ascending" current={!tab.desc} onPick={act(() => patchTab(tab.id, { desc: false }))} /><MenuRow label="Descending" current={tab.desc} onPick={act(() => patchTab(tab.id, { desc: true }))} /></>
  else if (page === 'view') rows = (
    <>
      <Back label="View" onBack={() => setPage('main')} />
      <MenuRow icon={List} label="Details" current={tab.view === 'details'} onPick={act(() => patchTab(tab.id, { view: 'details' }))} />
      <MenuRow icon={LayoutGrid} label="Thumbnails" current={tab.view === 'grid'} onPick={act(() => patchTab(tab.id, { view: 'grid' }))} />
      {tab.deep ? null : <MenuRow icon={Columns3} label="Columns" current={tab.view === 'columns'} onPick={act(() => patchTab(tab.id, { view: 'columns' }))} />}
      <MenuLine />
      <MenuRow icon={Rows3} label="Comfortable rows" current={!w.compact} onPick={act(() => patchWindow(w.id, { compact: !w.compact }))} />
      <MenuRow icon={Folder} label="Show hidden files" current={w.hidden} onPick={act(() => { patchLive(tab.id, { sel: new Set(), cur: null }); patchWindow(w.id, { hidden: !w.hidden }) })} />
      <MenuLine />
      <SizeControls />
    </>
  )
  else rows = (
    <>
      <AskRow text={referenceFor(tab.path, true)} onClose={onClose} />
      <MenuLine />
      <MenuRow icon={FolderPlus} label="New folder" hint="Ctrl+Shift+N" onPick={act(() => createHere(tab.id, 'folder'))} />
      <MenuRow icon={FilePlus} label="New text file" onPick={act(() => createHere(tab.id, 'file'))} />
      <MenuRow icon={ClipboardPaste} label="Paste" hint="Ctrl+V" onPick={act(() => pasteFiles(tab.path))} />
      <MenuRow icon={Undo2} label="Undo" hint="Ctrl+Z" onPick={act(undoLast)} />
      {w.pick && !w.pick.multi ? null : <MenuRow icon={ListChecks} label="Select all" hint="Ctrl+A" onPick={act(() => patchLive(tab.id, { sel: new Set(all()) }))} />}
      <MenuLine />
      <MenuRow icon={ZoomIn} label="View and size" more onPick={() => setPage('view')} />
      <MenuRow icon={ArrowUpDown} label="Sort by" hint={SORTS[tab.by]} more onPick={() => setPage('sort')} />
      <MenuRow icon={RefreshCw} label="Refresh" hint="F5" onPick={act(() => { forgetAsked(); return load(tab.id, true) })} />
      <MenuLine />
      <MenuRow icon={pinned ? PinOff : Pin} label={pinned ? 'Unpin this folder' : 'Pin this folder'} onPick={act(() => togglePin(tab.path))} />
      {pick ? null : <MenuRow icon={SquareTerminal} label="Terminal here" onPick={act(() => { void openTerminal(tab.path); bringHome() })} />}
      <MenuRow icon={Copy} label="Copy path" onPick={act(() => window.shell.copy(tab.path))} />
      <MenuRow icon={FolderOpen} label="Show in Windows Explorer" onPick={act(() => window.files.revealInWindows(tab.path))} />
      {pick ? null : <MenuRow icon={MonitorCog} label="More from Windows" more onPick={() => setPage('theirs')} />}
      <MenuRow icon={Info} label="Properties" onPick={act(() => window.fx!.properties([tab.path]).catch(said.toast))} />
    </>
  )
  return <ContextMenu at={at} label={baseName(tab.path)} onClose={onClose}>{rows}</ContextMenu>
}
