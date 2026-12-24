import { AppWindow, Download, FolderOpen, Save, Upload } from 'lucide-react'
import { Component, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { baseName, type FxEntry, sizeText, tidyPath } from '../../shared/explorer'
import { badName, type PickAnswer, retype, withEnding } from '../../shared/picker'
import { GlassSelect } from '../ui/GlassSelect'
import { Modal } from '../ui/Modal'
import { ARM_MS, useTwoClick } from '../ui/twoClick'
import { Sidebar } from './Explorer'
import { ExplorerPane } from './ExplorerPane'
import { activeTab, closeExplorer, focusedPane, type FxWindow, go, liveOf, openPicker, patchWindow, toast, useExplorer } from './useExplorer'

/** The file picker: the Workstation's own explorer in a dialog, where Windows would open its Open or Save window (`main/picker.ts`). */

const ICON = { size: 14, strokeWidth: 1.5 } as const
const join = (dir: string, name: string) => `${dir.replace(/[\\/]+$/, '')}\\${name}`

function FilePicker({ w }: { w: FxWindow }) {
  const ask = w.pick!
  const pane = focusedPane(w), tab = activeTab(pane)
  const live = useExplorer(s => s.live[tab.id]) ?? liveOf(tab.id)
  const [name, setName] = useState(ask.name)
  const [kind, setKind] = useState(0)
  const [said, setSaid] = useState('')
  const [busy, setBusy] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const two = useTwoClick() // replacing a file takes a second click, and not a double one
  const shownAt = useRef(Date.now())
  const save = ask.mode === 'save', folders = ask.mode === 'folder'
  const all = ask.filters.some(f => f.extensions.includes('*'))
  const kinds = !ask.filters.length || all ? ask.filters : [...ask.filters, { name: 'All files', extensions: ['*'] }]
  const filter = kinds[kind]
  const picked = live.entries.filter(e => live.sel.has(e.path))
  const files = picked.filter(e => !e.dir)
  const folder = picked.length === 1 && picked[0].dir ? picked[0] : null

  // Said once it is on screen: without this, main opens Windows' own window instead.
  useEffect(() => { window.files.pickShown(ask.id) }, [ask.id])
  useEffect(() => { patchWindow(w.id, { only: folders ? [] : filter && !filter.extensions.includes('*') ? filter.extensions : undefined }) }, [kind]) // eslint-disable-line react-hooks/exhaustive-deps
  // The keys go to the file list, or to the name when the user is saving.
  useEffect(() => { if (!save && !ask.quiet) { const at = setTimeout(() => body.current?.querySelector<HTMLElement>('[data-fx-list]')?.focus({ preventScroll: true }), 60); return () => clearTimeout(at) } }, [save])
  useEffect(() => { if (save && files.length === 1) setName(files[0].name) }, [files[0]?.path]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setSaid('') }, [tab.path, name])
  const typedPath = save && tab.path && name.trim() ? join(tab.path, withEnding(name.trim(), filter)) : ''
  const replacing = typedPath !== '' && two.armed === typedPath // the user was told it is there already

  const answer = async (value: PickAnswer) => {
    setBusy(true)
    try {
      const reply = await window.files.pickDone(ask.id, value)
      if ('error' in reply) { setSaid(reply.error); return }
      if ('replace' in reply) { if (value && 'paths' in value) two.confirm(value.paths[0]); return } // armed: the next click replaces
      if (value && 'paths' in value && tab.path) useExplorer.setState({ lastPick: tab.path })
      closeExplorer(w.id)
    } catch (e) { toast(String((e as Error).message ?? e)) } finally { setBusy(false) }
  }
  const choose = (clicked?: FxEntry) => {
    if (busy || Date.now() - shownAt.current < ARM_MS) return // a key already on its way when it appeared chooses nothing
    if (folders) { const dir = folder?.path ?? tab.path; if (dir) void answer({ paths: [dir] }); else setSaid('Open a folder first'); return }
    if (save) {
      const typed = (clicked?.name ?? name).trim()
      if (!typed) { if (folder) go(tab.id, folder.path); return }
      if (/^[a-z]:[\\/]|[\\/]$/i.test(typed)) { go(tab.id, tidyPath(typed)); setName(ask.name); return } // a folder typed into the name
      const bad = badName(typed)
      if (bad || !tab.path) { setSaid(bad || 'Open a folder first'); return }
      const path = join(tab.path, withEnding(typed, filter))
      const again = two.armed === path
      if (again && !two.confirm(path)) return
      void answer({ paths: [path], replace: again })
      return
    }
    const chosen = clicked && !live.sel.has(clicked.path) ? [clicked] : ask.multi ? files : [files.find(f => f.path === (clicked?.path ?? live.cur)) ?? files[0]].filter(Boolean)
    if (chosen.length) void answer({ paths: chosen.map(f => f.path) })
    else if (folder) go(tab.id, folder.path)
  }

  const label = folders ? 'Select folder' : save ? (replacing ? 'Replace' : 'Save') : ask.site ? 'Upload' : 'Open'
  const ready = folders ? Boolean(folder || tab.path) : save ? Boolean(name.trim() || folder) : Boolean(files.length || folder)
  const Icon = folders ? FolderOpen : save ? (ask.site ? Download : Save) : ask.site ? Upload : FolderOpen
  return (
    <Modal title={ask.title} subtitle={ask.site ? (save ? `From ${ask.site}` : `The files you choose are handed to ${ask.site}`) : tab.path ? baseName(tab.path) : 'Home'} icon={<Icon {...ICON} />}
      widthClass="w-[min(940px,94vw)]" scrimClass="fixed inset-0 z-[116]" away={ask.away ? { w: 940, h: 640, gx: 470, gy: 22 } : undefined} quiet={ask.quiet} onClose={() => void answer(null)} dataAttr={{ 'data-fx-pick': ask.mode }}
      footer={<>
        <button type="button" className="btn btn-quiet mr-auto" title="Use Windows' own window this time, for a network share, a phone or another place this explorer does not list" onClick={() => void answer({ windows: true })}><AppWindow {...ICON} />Windows dialog</button>
        {said || replacing ? <span role="alert" className="min-w-0 truncate text-xs text-rk" title={said}>{said || `${baseName(typedPath)} is there already`}</span> : null}
        <button type="button" className="btn btn-secondary" onClick={() => void answer(null)}>Cancel</button>
        <button type="button" className={`btn ${replacing ? 'btn-danger' : 'btn-primary'}`} disabled={!ready || busy} data-fx-choose onClick={() => choose()}>{label}{!save && !folders && files.length > 1 ? ` ${files.length}` : ''}</button>
      </>}>
      <div ref={body} className="pick-body flex min-h-0 flex-col">
        <div className="flex min-h-0 flex-1">
          {w.side ? <Sidebar w={w} width={180} /> : null}
          <div className="flex min-w-0 flex-1"><ExplorerPane w={w} pane={pane} only onChoose={choose} /></div>
        </div>
        <div className="flex shrink-0 items-center gap-3 border-t border-ln px-3 py-2 text-xs text-tx3">
          {save ? (
            <label className="flex min-w-0 flex-1 items-center gap-2"><span className="shrink-0">File name</span>
              <input autoFocus={!ask.quiet} value={name} aria-label="File name" spellCheck={false} className="h-8 min-w-0 flex-1 rounded bg-well px-2 text-sm text-tx outline-none focus-visible:ring-1 focus-visible:ring-ln2"
                onFocus={e => { const dot = e.target.value.lastIndexOf('.'); e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length) }}
                onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat) choose() } }} />
            </label>
          ) : (
            <span className="min-w-0 flex-1 truncate">{folders ? folder?.path ?? tab.path : files.length ? `${files.length === 1 ? files[0].name : `${files.length} files`} (${sizeText(files.reduce((a, f) => a + f.size, 0))})` : ask.multi ? 'Ctrl or Shift and click to choose several' : 'Choose a file'}</span>
          )}
          {kinds.length > 1 ? <div className="w-56 shrink-0"><GlassSelect label="File type" value={String(kind)} options={kinds.map((f, i) => ({ value: String(i), label: f.name }))} onChange={v => { const i = Number(v); setKind(i); if (save) setName(n => retype(n, kinds[i], kinds)) }} /></div> : null}
        </div>
      </div>
    </Modal>
  )
}

/** A picker that cannot be drawn hands its question to Windows, so nothing waits on a dialog that is not there. */
class Fallback extends Component<{ w: FxWindow; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch() { const { w } = this.props; void window.files.pickDone(w.pick!.id, { windows: true }).catch(() => {}); closeExplorer(w.id) }
  render() { return this.state.failed ? null : this.props.children }
}

export function FilePickers() {
  const all = useExplorer(s => s.windows)
  const picks = useMemo(() => all.filter(w => w.pick), [all])
  // One at a time, the one that has waited longest first (new ones are added in front): a second never takes over what the user is typing.
  const now = picks.at(-1)
  useEffect(() => { for (const w of picks.slice(0, -1)) window.files.pickShown(w.pick!.id) }, [picks])
  useEffect(() => {
    const offs = [
      window.files?.onPick?.(openPicker),
      window.files?.onPickWithdrawn?.(id => { const w = useExplorer.getState().windows.find(x => x.pick?.id === id); if (w) closeExplorer(w.id) }),
      window.files?.onPickNote?.(toast)
    ]
    return () => { for (const off of offs) off?.() }
  }, [])
  return now ? <Fallback key={now.id} w={now}><FilePicker w={now} /></Fallback> : null
}
