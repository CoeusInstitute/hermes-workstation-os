import { Bookmark, BookMarked, Check, Pencil, Pin, Plus, Search, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Menu } from '../ui/Menu'
import { useTwoClick } from '../ui/twoClick'
import { filterAndSortPrompts, mergePromptIntoDraft, type SavedPrompt, usePromptLibrary } from './promptLibrary'
import { useHost } from '../ui/host'

interface Props {
  currentText: string
  onInsert(nextText: string): void
}

function PromptLibraryPanel({ currentText, onInsert, close }: Props & { close(): void }) {
  const prompts = usePromptLibrary(s => s.prompts)
  const insertMode = usePromptLibrary(s => s.insertMode)
  const setInsertMode = usePromptLibrary(s => s.setInsertMode)
  const save = usePromptLibrary(s => s.save)
  const remove = usePromptLibrary(s => s.remove)
  const togglePin = usePromptLibrary(s => s.togglePin)
  const markUsed = usePromptLibrary(s => s.markUsed)

  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<{ id?: string; title: string; text: string } | null>(null)
  const two = useTwoClick()
  const host = useHost()
  const visible = useMemo(() => filterAndSortPrompts(prompts, query), [prompts, query])

  // While editing a prompt inside the popover, Escape cancels the editor instead of dismissing the whole Menu.
  useEffect(() => {
    if (!editing) return
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        setEditing(null)
      }
    }
    host.addEventListener('keydown', onEsc, true)
    return () => host.removeEventListener('keydown', onEsc, true)
  }, [editing, host])

  const startNew = (seedText = '') => setEditing({ title: '', text: seedText })
  const startEdit = (item: SavedPrompt) => setEditing({ id: item.id, title: item.title, text: item.text })

  const commitEdit = () => {
    if (!editing || !editing.text.trim()) return
    save({ id: editing.id, title: editing.title, text: editing.text })
    setEditing(null)
  }

  const pick = (item: SavedPrompt) => {
    const next = mergePromptIntoDraft(currentText, item.text, insertMode)
    markUsed(item.id)
    onInsert(next)
    close()
  }

  const stopNavKeys = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Home' || e.key === 'End') e.stopPropagation()
  }

  if (editing) {
    return (
      <div className="space-y-2 p-2" data-prompt-library>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-tx">{editing.id ? 'Edit prompt' : 'Save new prompt'}</span>
          <button type="button" className="icon-btn !h-6 !w-6" aria-label="Cancel" onClick={() => setEditing(null)}>
            <X size={13} strokeWidth={1.5} />
          </button>
        </div>
        <input
          autoFocus
          className="input h-7 text-xs"
          placeholder="Prompt title (optional, auto-named from first line)"
          value={editing.title}
          onChange={e => setEditing({ ...editing, title: e.target.value })}
          onKeyDown={stopNavKeys}
        />
        <textarea
          rows={4}
          className="input resize-y text-xs"
          placeholder="Prompt text..."
          value={editing.text}
          onChange={e => setEditing({ ...editing, text: e.target.value })}
          onKeyDown={e => {
            stopNavKeys(e)
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commitEdit() }
          }}
        />
        <div className="flex items-center justify-end gap-1.5">
          <button type="button" className="btn btn-quiet !h-7 text-xs" onClick={() => setEditing(null)}>Cancel</button>
          <button type="button" className="btn btn-primary !h-7 text-xs" disabled={!editing.text.trim()} onClick={commitEdit}>
            <Check size={12} strokeWidth={1.7} />Save prompt
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-2 p-1" data-prompt-library>
      <div className="flex items-center gap-1.5">
        <div className="input flex h-8 min-w-0 flex-1 items-center gap-2 !py-0 px-2.5">
          <Search size={13} strokeWidth={1.5} className="shrink-0 text-tx2" />
          <input
            autoFocus
            aria-label="Search saved prompts"
            className="w-full bg-transparent text-xs text-tx outline-none placeholder:text-tx3"
            placeholder={prompts.length ? `Search ${prompts.length} saved prompt${prompts.length === 1 ? '' : 's'}` : 'Search Prompt Library'}
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={stopNavKeys}
          />
        </div>
        <button
          type="button"
          className="btn btn-secondary !h-8 shrink-0 px-2 text-xs"
          aria-label="New saved prompt"
          title="Create a new saved prompt"
          onClick={() => startNew(currentText.trim())}
        >
          <Plus size={13} strokeWidth={1.6} />New
        </button>
      </div>

      <div className="flex items-center justify-between gap-2 border-y border-ln/60 px-1 py-1.5 text-xs">
        <span className="text-tx2">Click inserts by:</span>
        <div className="segmented" role="group" aria-label="Prompt insert mode">
          <button
            type="button"
            aria-pressed={insertMode === 'append'}
            data-on={insertMode === 'append' ? '' : undefined}
            className="!px-2 !py-0.5 !text-xs"
            title="Append selected prompt to any text already written in the message box"
            onClick={() => setInsertMode('append')}
          >
            Append
          </button>
          <button
            type="button"
            aria-pressed={insertMode === 'replace'}
            data-on={insertMode === 'replace' ? '' : undefined}
            className="!px-2 !py-0.5 !text-xs"
            title="Replace the message box text with the selected prompt"
            onClick={() => setInsertMode('replace')}
          >
            Replace
          </button>
        </div>
      </div>

      {currentText.trim() ? (
        <button
          type="button"
          className="menu-item w-full !text-ac"
          onClick={() => startNew(currentText.trim())}
        >
          <Bookmark size={13} strokeWidth={1.6} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">Save current draft to library…</span>
        </button>
      ) : null}

      <div className="max-h-[300px] overflow-y-auto py-0.5">
        {visible.length === 0 ? (
          <div className="space-y-2 px-2 py-4 text-left text-xs">
            <p className="font-medium text-tx">{prompts.length ? 'No matching prompts.' : 'No saved prompts yet.'}</p>
            <p className="leading-relaxed text-tx2">
              {prompts.length
                ? 'Try a different search term or create a new prompt.'
                : 'Save reusable prompts here, or highlight text in the message box and right-click "Save prompt to library".'}
            </p>
            <button type="button" className="btn btn-secondary !h-7 text-xs" onClick={() => startNew(currentText.trim())}>
              <Plus size={12} strokeWidth={1.6} />New prompt
            </button>
          </div>
        ) : (
          visible.map(item => {
            const armed = two.armed === `del:${item.id}`
            return (
              <div key={item.id} className="group flex items-start gap-1 px-0.5">
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item min-w-0 flex-1 !h-auto flex-col !items-start gap-0.5 py-1.5 text-left"
                  title={item.text}
                  onClick={() => pick(item)}
                >
                  <div className="flex w-full items-center gap-1.5">
                    {item.pinned ? <Pin size={11} strokeWidth={1.7} className="shrink-0 text-ac" /> : null}
                    <span className="min-w-0 flex-1 truncate text-xs font-medium text-tx">{item.title}</span>
                  </div>
                  <span className="line-clamp-2 w-full whitespace-normal text-xs text-tx2">{item.text}</span>
                </button>
                <div className={`flex shrink-0 items-center gap-0.5 pt-1 transition-opacity ${armed ? 'opacity-100' : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'}`}>
                  <button type="button" className="icon-btn !h-6 !w-6" aria-label={item.pinned ? 'Unpin prompt' : 'Pin prompt'} title={item.pinned ? 'Unpin' : 'Pin to top'} onClick={() => togglePin(item.id)}>
                    <Pin size={12} strokeWidth={1.5} className={item.pinned ? 'text-ac' : ''} />
                  </button>
                  <button type="button" className="icon-btn !h-6 !w-6" aria-label="Edit prompt" title="Edit prompt" onClick={() => startEdit(item)}>
                    <Pencil size={12} strokeWidth={1.5} />
                  </button>
                  <button
                    type="button"
                    className={armed ? 'btn btn-danger !h-6 !px-1.5 text-xs' : 'icon-btn !h-6 !w-6 hover:!text-rk'}
                    aria-label={armed ? 'Confirm delete prompt' : 'Delete prompt'}
                    title={armed ? 'Click again to delete this prompt' : 'Delete prompt (click twice)'}
                    onClick={() => { if (two.confirm(`del:${item.id}`)) remove(item.id) }}
                  >
                    {armed ? <span>Delete?</span> : <Trash2 size={12} strokeWidth={1.5} />}
                  </button>
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

/** Composer Prompt Library popover button (replaces the idle Mic SVG beside Send).
 *  Mounts `PromptLibraryPanel` inside the open Menu so search/edit state resets cleanly on every close. */
export function PromptLibraryButton({ currentText, onInsert }: Props) {
  return (
    <Menu
      up
      align="right"
      width={380}
      title="Prompt Library"
      tip="Open saved prompts to paste or append into the message box. Select text in the message box and right-click to save a prompt."
      trigger="icon-btn shrink-0 text-tx2 hover:text-tx"
      label={<BookMarked size={15} strokeWidth={1.6} />}
    >
      {close => <PromptLibraryPanel currentText={currentText} onInsert={onInsert} close={close} />}
    </Menu>
  )
}
