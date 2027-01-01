import { Contrast, Copy, Crop as CropIcon, ExternalLink, FlipHorizontal2, FolderOpen, Image as ImageIcon, Link2, Link2Off, PanelTop, RotateCw, Save, SunMoon, X } from 'lucide-react'
import { type MouseEvent, useEffect, useRef, useState } from 'react'
import { ATTR, baseName, type FxEntry, type FxSize, sizeText, sortEntries, typeLabel, unpack, viewerOf } from '../../shared/explorer'
import { mediaUrl } from '../../shared/canvasFiles'
import { AskRow, ContextMenu, menuAt, type MenuAt, MenuLine, MenuRow } from '../ui/ContextMenu'
import { bringHome, hostOf } from '../ui/host'
import { Stage } from '../ui/Stage'
import { TerminalSpinner } from '../ui/TerminalLoader'
import { ipcMessage } from '../ui/ipcMessage'
import { useTwoClick } from '../ui/twoClick'
import { FileTab } from '../viewport/FileTab'
import { referenceFor } from '../viewport/projectLogic'
import { openFile, savers, useTabs } from '../viewport/useTabs'
import { CropBox } from './CropBox'
import { when } from './ExplorerPane'
import { FolderArt } from './FolderArt'
import { EntryIcon } from './icons'
import { type Crop, cropPixels, FORMATS, type ImageEdit, type ImageFormat, previewStyle, renderImage } from './imageTools'
import { Thumb } from './Thumb'
import { activeTab, copyFiles, focusedPane, type FxWindow, load, openOutside, patchWindow, previewTab, toast } from './useExplorer'

/** The panel that slides out for the selected file: seen at once from Windows' thumbnail, then in the canvas's own viewer,
 *  where text, tables and Word files are edited and saved without opening a tab. Pictures have quick edits of their own. */

const ICON = { size: 14, strokeWidth: 1.5 } as const

function Picture({ e, onRatio, onDone, onSaved }: { e: FxEntry; onRatio(ratio: number): void; /** A crop was left, and with it what had the focus. */ onDone(): void; onSaved(): void }) {
  const svg = e.ext === 'svg'
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const [failed, setFailed] = useState(false)
  const [linked, setLinked] = useState(true)
  const [busy, setBusy] = useState(false)
  const [crop, setCrop] = useState<Crop | null>(null)
  const [edit, setEdit] = useState<ImageEdit>({ w: 0, h: 0, turn: 0, flip: false, invert: false, grey: false, format: 'png', quality: 88 })
  const change = (patch: Partial<ImageEdit>) => setEdit(old => ({ ...old, ...patch }))
  const look = previewStyle(edit)
  const own: ImageFormat = e.ext === 'jpeg' || e.ext === 'jfif' ? 'jpg' : e.ext in FORMATS ? (e.ext as ImageFormat) : 'png' // what it is saved as unless the user picks another
  const seen = (w: number, h: number) => { setSize({ w, h }); onRatio(w / h); change({ w, h, format: own }) }
  const side = (key: 'w' | 'h', raw: string) => {
    const value = Math.max(1, Math.min(16384, Math.round(Number(raw)) || 1))
    if (!size || !linked) { change({ [key]: value }); return }
    change(key === 'w' ? { w: value, h: Math.max(1, Math.round((value * size.h) / size.w)) } : { h: value, w: Math.max(1, Math.round((value * size.w) / size.h)) })
  }
  const leaveCrop = () => { setCrop(null); onDone() }
  const save = async (cropped = false) => {
    if (busy || (cropped && !crop)) return
    setBusy(true)
    try {
      const made = await renderImage(await window.fx!.bytes(e.path), svg, edit, cropped ? crop! : undefined)
      const path = await window.fx!.saveImage(e.path, edit.format === own && own === 'jpg' ? e.ext : edit.format, made, cropped)
      if (cropped) leaveCrop()
      toast(`Saved ${baseName(path)} (${sizeText(made.length)})`, true)
      onSaved()
    } catch (error) { toast(`The picture was not saved. ${ipcMessage(error)}`) } finally { setBusy(false) }
  }
  const toggle = (label: string, tip: string, Icon: typeof RotateCw, on: boolean, act: () => void) => <button type="button" className="icon-btn !h-7 !w-7" aria-label={label} title={tip} aria-pressed={on} onClick={act}><Icon {...ICON} /></button>
  if (failed) return <Hero e={e} note="This kind of picture is shown by Windows' thumbnail. It cannot be edited here." onRatio={onRatio} />
  const field = 'num h-7 w-[68px] rounded bg-well px-2 text-sm text-tx outline-none focus-visible:ring-1 focus-visible:ring-ln2'
  const side90 = edit.turn % 180 !== 0
  const made = side90 ? { w: edit.h, h: edit.w } : { w: edit.w, h: edit.h } // what a copy would measure
  const part = crop && made.w ? cropPixels(crop, made.w, made.h) : null
  return (
    <>
      <Stage size={size && (side90 ? { w: size.h, h: size.w } : size)} locked={Boolean(crop)}>
        {size && ['png', 'webp', 'gif', 'ico', 'svg', 'avif', 'apng'].includes(e.ext) ? <span aria-hidden="true" className="clear-check absolute inset-px" /> : null}
        <img src={`${mediaUrl(e.path)}?v=${Math.round(e.mtime)}`} alt={e.name} draggable={false} className="absolute left-1/2 top-1/2 max-w-none object-contain"
          style={{ ...look, width: size && side90 ? `${(size.w / size.h) * 100}%` : '100%', height: size && side90 ? `${(size.h / size.w) * 100}%` : '100%', transform: `translate(-50%, -50%) ${look.transform ?? ''}` }}
          onLoad={ev => seen(ev.currentTarget.naturalWidth || 512, ev.currentTarget.naturalHeight || 512)} onError={() => setFailed(true)} />
        {crop ? <CropBox crop={crop} pixels={made} onChange={setCrop} onSave={() => void save(true)} onCancel={leaveCrop} /> : null}
      </Stage>
      {part ? (
        <div className="flex shrink-0 items-center gap-2 border-t border-ln-soft p-3" data-fx-crop-bar>
          <span className="num min-w-0 flex-1 text-sm text-tx">{part.w} x {part.h}</span>
          <button type="button" className="btn btn-quiet" disabled={busy} onClick={leaveCrop}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={busy} title={`Saves the part as a new file beside this one, named ${e.name.slice(0, -e.ext.length - 1)}-cropped (Enter). The original is never changed.`} onClick={() => void save(true)}>{busy ? <TerminalSpinner size={14} /> : <CropIcon {...ICON} />}Crop and save</button>
        </div>
      ) : size ? (
        <div className="shrink-0 space-y-2.5 border-t border-ln-soft p-3" data-fx-image-tools>
          {/* The wrap falls between the two groups, never inside one: a single tool stood alone on a line. */}
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
            <div className="flex items-center gap-1.5">
            <span className="text-xs text-tx3">Size</span>
            <input type="number" className={field} aria-label="Width in pixels" value={edit.w} onChange={ev => side('w', ev.target.value)} />
            <button type="button" className="icon-btn !h-7 !w-6" aria-label="Keep proportions" title={linked ? 'Width and height change together' : 'Width and height change on their own'} aria-pressed={linked} onClick={() => setLinked(!linked)}>{linked ? <Link2 {...ICON} /> : <Link2Off {...ICON} />}</button>
            <input type="number" className={field} aria-label="Height in pixels" value={edit.h} onChange={ev => side('h', ev.target.value)} />
            {[25, 50, 100].map(p => <button key={p} type="button" className="btn btn-quiet num !px-2 text-xs" title={`Save it at ${p}% of its size`} onClick={() => change({ w: Math.max(1, Math.round((size.w * p) / 100)), h: Math.max(1, Math.round((size.h * p) / 100)) })}>{p}%</button>)}
            </div>
            <div className="flex items-center gap-0.5">
            {toggle('Crop', 'Crop, and save the part as a copy', CropIcon, false, () => setCrop({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 }))}
            {toggle('Rotate', 'Rotate a quarter turn to the right', RotateCw, edit.turn !== 0, () => change({ turn: ((edit.turn + 90) % 360) as ImageEdit['turn'] }))}
            {toggle('Mirror', 'Mirror left to right', FlipHorizontal2, edit.flip, () => change({ flip: !edit.flip }))}
            {toggle('Invert', 'Invert the colours', Contrast, edit.invert, () => change({ invert: !edit.invert }))}
            {toggle('Greyscale', 'Take the colour out', SunMoon, edit.grey, () => change({ grey: !edit.grey }))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex gap-0.5" role="group" aria-label="File type">{(Object.keys(FORMATS) as ImageFormat[]).map(f => <button key={f} type="button" className={`btn !px-2 text-xs ${edit.format === f ? '' : 'btn-quiet'}`} aria-pressed={edit.format === f} onClick={() => change({ format: f })}>{FORMATS[f]}</button>)}</div>
            {edit.format === 'jpg' || edit.format === 'webp' ? <label className="flex items-center gap-1.5 text-xs text-tx3">Quality<input type="range" min={30} max={100} value={edit.quality} className="w-20 accent-[var(--ac)]" onChange={ev => change({ quality: Number(ev.target.value) })} /><span className="num w-6 text-tx2">{edit.quality}</span></label> : null}
            <span className="flex-1" />
            <button type="button" className="btn btn-primary" disabled={busy} title="Saves a new file beside this one. The original is never changed." onClick={() => void save()}>{busy ? <TerminalSpinner size={14} /> : <Save {...ICON} />}Save a copy</button>
          </div>
          {e.ext === 'gif' ? <p className="text-xs text-tx3">An animated GIF is saved as its first picture.</p> : null}
        </div>
      ) : null}
    </>
  )
}

/** The large still picture: what shows first, and all there is for a kind no viewer knows. */
function Hero({ e, note, action, onRatio }: { e: FxEntry; note?: string; action?: React.ReactNode; onRatio?(ratio: number): void }) {
  const box = useRef<HTMLDivElement>(null)
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 bg-sunk p-5">
      <div ref={box} className="flex min-h-0 max-w-full items-center justify-center" onLoadCapture={ev => { const i = ev.target as HTMLImageElement; if (i.naturalHeight) onRatio?.(i.naturalWidth / i.naturalHeight) }}><Thumb e={e} px={512} icon={72} /></div>
      {note ? <p className="max-w-[300px] text-center text-sm text-tx3">{note}</p> : null}
      {action}
    </div>
  )
}

function FolderFacts({ e }: { e: FxEntry }) {
  const [sum, setSum] = useState<FxSize | null>(null)
  const [inside, setInside] = useState<FxEntry[]>([])
  useEffect(() => {
    setSum(null); setInside([])
    const job = crypto.randomUUID()
    let on = true
    void window.fx!.list(e.path).then(p => { if (on) setInside(sortEntries(unpack(e.path, p).filter(x => !(x.attr & (ATTR.hidden | ATTR.system))), 'name', false)) }, () => {})
    const timer = setTimeout(() => void window.fx!.size(job, e.path).then(s => { if (on) setSum(s) }, () => {}), 250) // passing over a folder with the arrow keys counts nothing
    return () => { on = false; clearTimeout(timer); window.fx!.stopSearch(job) }
  }, [e.path])
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center gap-3 bg-sunk p-4">
      <FolderArt e={e} w={230} h={170} />
      {sum ? <p className="num text-center text-sm text-tx2"><span className="block text-lg text-tx">{sizeText(sum.bytes)}</span>{sum.files.toLocaleString()} {sum.files === 1 ? 'file' : 'files'}{sum.folders ? ` in ${sum.folders.toLocaleString()} ${sum.folders === 1 ? 'folder' : 'folders'}` : ''}{sum.denied ? `, ${sum.denied} locked` : ''}</p> : <p className="flex items-center gap-2 text-sm text-tx3"><TerminalSpinner size={14} />Adding it up</p>}
      <ul aria-label={`Inside ${e.name}`} className="min-h-0 w-full flex-1 overflow-y-auto rounded bg-sf p-1.5">
        {inside.slice(0, 100).map(x => <li key={x.path} className="flex h-6 items-center gap-2 px-1.5 text-sm text-tx2"><EntryIcon e={x} size={13} /><span className="min-w-0 flex-1 truncate">{x.name}</span>{x.dir ? null : <span className="num shrink-0 text-xs text-tx3">{sizeText(x.size)}</span>}</li>)}
        {inside.length > 100 ? <li className="num px-1.5 py-1 text-xs text-tx3">and {(inside.length - 100).toLocaleString()} more</li> : null}
      </ul>
    </div>
  )
}

const COPIES = new Set(['png', 'apng', 'jpg', 'jpeg', 'jfif', 'ico']) // the pictures Electron can read for the clipboard

export function ExplorerPreview({ w, moving = false, e, picked, width, sized, onRatio }: { w: FxWindow; /** On its way into another window: a PDF's page cannot go along and is drawn again there. */ moving?: boolean; e: FxEntry | null; picked: FxEntry[]; width: number; /** Its proportions are known, so the panel has its width. */ sized: boolean; onRatio(path: string, ratio: number): void }) {
  const key = previewTab(w.id)
  const dirty = useTabs(s => Boolean(s.dirty[key]))
  // Unsaved edits hold the panel on their file, whatever is selected meanwhile.
  const [held, setHeld] = useState<FxEntry | null>(null)
  const shown = dirty && held ? held : e
  const [settled, setSettled] = useState('')
  const [fetching, setFetching] = useState('')
  const two = useTwoClick()
  const [menu, setMenu] = useState<{ at: MenuAt; e: FxEntry } | null>(null)
  const panel = useRef<HTMLElement>(null)
  const at = shown ? `${shown.path}|${shown.mtime}` : ''
  useEffect(() => { if (!dirty) setHeld(e) }, [e, dirty])
  // Arrow keys pass over files faster than viewers load: the viewer comes when the selection rests.
  const viewer = shown ? viewerOf(shown) : 'other'
  // A PDF is fitted once, to the width it finds: it waits a moment for the thumbnail that sets the panel's width, else it opens tiny.
  const rest = viewer === 'pdf' && !sized ? 1500 : 140
  useEffect(() => { if (settled === at) return; const timer = setTimeout(() => setSettled(at), rest); return () => clearTimeout(timer) }, [at, settled, rest])
  const cloud = Boolean(shown && shown.attr & ATTR.cloud && fetching !== shown.path)
  const many = !dirty && picked.length > 1
  useEffect(() => setMenu(null), [at])
  // Selected text and fields have the window's own text menu (`SpellMenu`), which main opens: this one keeps out of its way.
  const openMenu = (ev: MouseEvent) => {
    const text = hostOf(panel.current).getSelection()
    // On the selected text itself: text selected elsewhere in the panel leaves this menu alone, or neither would come.
    const onText = Boolean(text && !text.isCollapsed && [...text.getRangeAt(0).getClientRects()].some(r => ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom))
    if (!shown || many || onText || (ev.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) return
    setMenu({ at: menuAt(ev), e: shown })
  }
  // What had the focus is gone with the crop: the arrow keys and Space work in the list again.
  const toList = () => { const doc = hostOf(panel.current).document, now = doc.activeElement; if (now === doc.body || panel.current?.contains(now)) panel.current?.closest('[data-fx-window]')?.querySelectorAll<HTMLElement>('[data-fx-pane]')[w.panes.findIndex(p => p.id === w.focus)]?.querySelector<HTMLElement>('[data-fx-list]')?.focus({ preventScroll: true }) }
  const act = (fn: (e: FxEntry) => void) => () => { const m = menu; setMenu(null); if (m) fn(m.e) }
  return (
    <aside ref={panel} data-fx-preview data-source-file={shown && !shown.dir && !many ? shown.path : undefined} aria-label="Preview" style={{ width }} className="flex h-full shrink-0 flex-col overflow-hidden bg-sb" onContextMenu={openMenu}>
      <header className="flex h-8 shrink-0 items-center gap-2 border-b border-ln-soft px-3">
        {shown && !many ? <EntryIcon e={shown} size={14} /> : null}
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-tx" title={shown?.path}>{many ? `${picked.length} selected` : shown?.name ?? 'Preview'}</span>
        {shown && !shown.dir && !many ? <button type="button" className="icon-btn !h-6 !w-6" aria-label="Open in canvas" title="Open the whole file in a canvas tab" onClick={() => { openFile(shown.path); bringHome() }}><PanelTop size={13} strokeWidth={1.5} /></button> : null}
        <button type="button" className="icon-btn !h-6 !w-6" aria-label="Close the preview" title="Close the preview (Space)" disabled={dirty} onClick={() => patchWindow(w.id, { preview: false })}><X size={13} strokeWidth={1.5} /></button>
      </header>
      {dirty && held ? <div className="flex shrink-0 items-center gap-2 border-b border-ln-soft bg-ng/10 px-3 py-1.5 text-sm text-tx2"><span className="min-w-0 flex-1 truncate">Unsaved edits{e && e.path !== held.path ? ` in ${held.name}` : ''}</span><button type="button" className="btn !h-6 !px-2 text-xs" onClick={() => void savers.get(key)?.()}>Save</button><button type="button" className="btn btn-quiet !h-6 !px-2 text-xs" title="Lose these edits (takes a second click)" onClick={() => { if (two.confirm('discard')) { useTabs.getState().setDirty(key, false); setHeld(null); setSettled('') } }}>{two.armed === 'discard' ? 'Lose them?' : 'Discard'}</button></div> : null}
      {many ? (
        <div className="grid min-h-0 flex-1 content-start gap-2 overflow-y-auto bg-sunk p-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))' }}>{picked.slice(0, 60).map(p => <div key={p.path} className="flex h-24 items-center justify-center overflow-hidden rounded-sm bg-sf p-1.5" title={p.name}>{p.dir ? <FolderArt e={p} w={96} h={80} /> : <Thumb e={p} px={96} icon={44} w={96} h={84} />}</div>)}</div>
      ) : !shown ? <p className="m-auto px-6 text-center text-sm text-tx3">Select a file to see it here.</p>
        : shown.dir ? <FolderFacts key={shown.path} e={shown} />
        : cloud ? <Hero e={shown} note="This file is only in the cloud. Showing it downloads it." action={<button type="button" className="btn" onClick={() => setFetching(shown.path)}>Download and show</button>} />
        : viewer === 'image' ? <Picture key={at} e={shown} onRatio={r => onRatio(shown.path, r)} onDone={toList} onSaved={() => void load(activeTab(focusedPane(w)).id, true)} />
        : viewer === 'other' || settled !== at || (moving && viewer === 'pdf') ? <Hero e={shown} onRatio={r => onRatio(shown.path, r)} />
        : <div className="fx-viewer flex min-h-0 flex-1 flex-col"><FileTab key={at} tab={{ id: key, kind: 'file', path: shown.path }} quick /></div>}
      <dl className="grid shrink-0 grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 border-t border-ln-soft px-3 py-2 text-xs">
        {many ? <><dt className="text-tx3">Total</dt><dd className="num text-tx2">{sizeText(picked.reduce((a, p) => a + p.size, 0))} in {picked.filter(p => !p.dir).length} files</dd></> : shown ? (
          <>
            <dt className="text-tx3">Type</dt><dd className="truncate text-tx2">{typeLabel(shown)}{shown.dir ? '' : <span className="num">, {sizeText(shown.size)}</span>}</dd>
            <dt className="text-tx3">Modified</dt><dd className="num truncate text-tx2">{when(shown.mtime)}</dd>
          </>
        ) : null}
      </dl>
      {menu ? (
        <ContextMenu at={menu.at} label={menu.e.name} onClose={() => setMenu(null)}>
          <MenuRow icon={Copy} label={menu.e.dir ? 'Copy folder' : 'Copy file'} onPick={act(e => void copyFiles([e.path], false))} />
          {!menu.e.dir && COPIES.has(menu.e.ext) ? <MenuRow icon={ImageIcon} label="Copy picture" onPick={act(e => void window.files.copyImage(e.path).then(() => toast('Picture copied'), error => toast(ipcMessage(error))))} /> : null}
          <MenuRow icon={Copy} label="Copy path" onPick={act(e => void window.shell.copy(e.path))} />
          <AskRow text={referenceFor(menu.e.path, menu.e.dir)} onClose={() => setMenu(null)} />
          <MenuLine />
          {menu.e.dir ? null : <><MenuRow icon={PanelTop} label="Open in canvas" onPick={act(e => { openFile(e.path); bringHome() })} /><MenuRow icon={ExternalLink} label="Open in its own app" onPick={act(e => openOutside(e.path))} /></>}
          <MenuRow icon={FolderOpen} label="Show in Windows Explorer" onPick={act(e => void window.files.revealInWindows(e.path))} />
        </ContextMenu>
      ) : null}
    </aside>
  )
}
