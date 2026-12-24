import { AppWindow, ArrowDown, ArrowUp, Copy, FolderOpen, Info, PanelTop, Pin, PinOff, Shapes, SquareTerminal } from 'lucide-react'
import { useState } from 'react'
import { type FxDrive, samePath, sizeText } from '../../shared/explorer'
import { AskRow, ContextMenu, type MenuAt, MenuLine, MenuRow } from '../ui/ContextMenu'
import { bringHome } from '../ui/host'
import { referenceFor } from '../viewport/projectLogic'
import { openTerminal } from '../viewport/useTabs'
import { Back, IconPage } from './EntryMenu'
import { addTab, movePin, openExplorer, said, togglePin, useExplorer } from './useExplorer'

/** What a folder or a drive offers wherever it is a shortcut: in the sidebar and on Home. */
export function PlaceMenu({ at, name, path, paneId, onClose }: { at: MenuAt; name: string; path: string; paneId: string; onClose(): void }) {
  const pins = useExplorer(s => s.pins)
  const picking = useExplorer(s => s.windows.some(w => w.pick && w.panes.some(p => p.id === paneId))) // a window or a terminal would open behind the picker
  const slot = pins.findIndex(p => samePath(p, path))
  const act = (fn: () => void) => () => { onClose(); fn() }
  const [icon, setIconPage] = useState(false)
  if (icon) return <ContextMenu at={at} label={name} onClose={onClose}><Back label="Change icon" onBack={() => setIconPage(false)} /><IconPage e={{ dir: true, path }} /></ContextMenu>
  return (
    <ContextMenu at={at} label={name} onClose={onClose}>
      <MenuRow icon={PanelTop} label="Open in new tab" onPick={act(() => addTab(paneId, path))} />
      {picking ? null : <><MenuRow icon={AppWindow} label="Open in new window" onPick={act(() => void openExplorer(path))} />
      <MenuRow icon={SquareTerminal} label="Terminal here" onPick={act(() => { void openTerminal(path); bringHome() })} /></>}
      <AskRow text={referenceFor(path, true)} onClose={onClose} />
      <MenuRow icon={Copy} label="Copy path" onPick={act(() => void window.shell.copy(path))} />
      <MenuRow icon={FolderOpen} label="Show in Windows Explorer" onPick={act(() => void window.files.revealInWindows(path))} />
      <MenuLine />
      {slot > 0 ? <MenuRow icon={ArrowUp} label="Move up" onPick={act(() => movePin(path, pins[slot - 1], false))} /> : null}
      {slot >= 0 && slot < pins.length - 1 ? <MenuRow icon={ArrowDown} label="Move down" onPick={act(() => movePin(path, pins[slot + 1], true))} /> : null}
      <MenuRow icon={slot >= 0 ? PinOff : Pin} label={slot >= 0 ? 'Unpin from sidebar' : 'Pin to sidebar'} onPick={act(() => togglePin(path))} />
      <MenuRow icon={Shapes} label="Change icon" more onPick={() => setIconPage(true)} />
      <MenuRow icon={Info} label="Properties" onPick={act(() => void window.fx!.properties([path]).catch(said.toast))} />
    </ContextMenu>
  )
}

/** What a drive is and how full it is, beside the pointer. */
export function DriveFacts({ drive: d }: { drive: FxDrive }) {
  const used = d.total - d.free, part = d.total ? used / d.total : 0, full = part > 0.92
  const line = (name: string, value: string) => <div className="flex justify-between gap-4"><dt className="text-tx3">{name}</dt><dd className="num text-tx">{value}</dd></div>
  return (
    <>
      <p className="text-sm font-medium text-tx">{d.label} ({d.root.slice(0, 2)})</p>
      <p className="text-xs text-tx2">{[d.disk || 'Drive', d.fs].filter(Boolean).join(', ')}</p>
      {d.model ? <p className="text-xs text-tx3">{d.model}</p> : null}
      {d.total ? (
        <>
          <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-ln2"><div className={`h-full ${full ? 'bg-rk' : 'bg-ac'}`} style={{ width: `${part * 100}%` }} /></div>
          <dl className="mt-2 space-y-0.5 text-xs">{line('Used', `${sizeText(used)} (${Math.round(part * 100)}%)`)}{line('Free', sizeText(d.free))}{line('Size', sizeText(d.total))}</dl>
          {full ? <p className="mt-1.5 text-xs text-rk">Almost full</p> : null}
        </>
      ) : <p className="mt-1.5 text-xs text-tx3">Its space is not read, so a drive that is offline holds nothing up.</p>}
    </>
  )
}
