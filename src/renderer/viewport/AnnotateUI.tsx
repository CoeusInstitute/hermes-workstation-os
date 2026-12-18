import { ArrowUp, Check, Copy, MessageSquarePlus, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { type AnnotatePin, type AnnotatePinDraft, formatIdentityLine, placeAnnotateCard } from '../../shared/annotate'
import { HoverPreview } from '../ui/HoverPreview'
import { Menu } from '../ui/Menu'
import { useTwoClick } from '../ui/twoClick'
import type { WebviewAnnotateState } from './useAnnotate'

const ICON = { size: 13, strokeWidth: 1.5 } as const

/**
 * Toolbar controls for unified Inspect & Annotate:
 * - Toggle button (`Annotate` / `Annotating`)
 * - When pins exist: a glass review menu (`ui/Menu`) showing each pin's crop, selector, note & delete action,
 *   plus the primary `Add N comment(s)` button to hand the batch straight to the chat Composer.
 */
export function AnnotateControls({
  annotate,
  disabled,
  compact = false
}: {
  annotate: WebviewAnnotateState
  disabled: boolean
  compact?: boolean
}) {
  const { annotating, flushing, pins, toggle, removePin, clearAll, flushPins } = annotate
  const count = pins.length
  const two = useTwoClick()

  return (
    <div className="flex shrink-0 items-center gap-1" data-annotate-controls>
      <button
        type="button"
        disabled={disabled}
        aria-pressed={annotating}
        aria-label={annotating ? 'Stop annotating' : 'Inspect and annotate page'}
        title={annotating ? 'Stop annotating this page (Esc)' : disabled ? 'There is no loaded page to annotate yet: open one, or wait for it to load' : 'Pick an element or drag an area of this page to comment on it'}
        onClick={toggle}
        className={`btn !h-7 text-xs ${annotating ? '!bg-ac !text-aci' : 'btn-quiet'}`}
      >
        <MessageSquarePlus size={14} strokeWidth={1.5} />
        {compact ? (annotating ? 'Stop' : 'Annotate') : annotating ? 'Annotating' : 'Annotate'}
      </button>

      {count > 0 ? (
        <>
          <Menu
            align="right"
            width={360}
            title="Review the comments you have queued, or remove one"
            icon={<span className="num text-xs">{count}</span>}
          >
            {close => (
              <div className="max-h-80 overflow-y-auto">
                <div className="flex items-center justify-between px-2 py-1">
                  <span className="label">{count === 1 ? '1 queued pin' : `${count} queued pins`}</span>
                  <button
                    type="button"
                    className={`btn btn-quiet !h-6 text-xs ${two.armed === 'clear-all' ? '!text-rk' : 'text-tx3 hover:text-rk'}`}
                    title={two.armed === 'clear-all' ? 'Click again to clear every queued comment' : 'Remove all queued comments (takes a second click)'}
                    onClick={() => { if (two.confirm('clear-all')) { close(); void clearAll() } }}
                  >
                    <Trash2 size={12} strokeWidth={1.5} />{two.armed === 'clear-all' ? 'Confirm clear' : 'Clear all'}
                  </button>
                </div>
                <div className="divider my-1" />
                {pins.map(pin => <PinMenuRow key={pin.id} pin={pin} armed={two.armed === pin.id} onRemove={() => { if (two.confirm(pin.id)) void removePin(pin.id) }} />)}
              </div>
            )}
          </Menu>

          <button
            type="button"
            disabled={flushing}
            data-annotate-flush
            className="btn btn-primary !h-7 text-xs"
            title="Put the queued comments in the message field, with their screenshots attached. Nothing is sent."
            onClick={() => void flushPins()}
          >
            <ArrowUp size={13} strokeWidth={1.75} />
            {flushing ? 'Adding…' : count === 1 ? 'Add 1 comment' : `Add ${count} comments`}
          </button>
        </>
      ) : null}
    </div>
  )
}

function PinMenuRow({ pin, armed, onRemove }: { pin: AnnotatePin; armed: boolean; onRemove(): void }) {
  const target = pin.identity
    ? formatIdentityLine(pin.identity)
    : `Area (${Math.round(pin.rect.width)}×${Math.round(pin.rect.height)})`
  return (
    <div className="flex items-start gap-2 rounded px-2 py-1.5 hover:bg-tx/[0.06]">
      <span className="num mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ac text-xs font-semibold text-aci">
        {pin.number}
      </span>
      {pin.imageDataUrl ? (
        <HoverPreview
          image={pin.imageDataUrl}
          title={`Comment ${pin.number} · ${target}`}
          detail={pin.note || pin.identity?.selector || 'Cropped page preview'}
          className="shrink-0"
        >
          <img src={pin.imageDataUrl} alt="" className="h-10 w-14 shrink-0 rounded-sm bg-sunk object-cover" />
        </HoverPreview>
      ) : null}
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-medium text-tx">{target}</p>
        {pin.identity?.selector ? (
          <p className="num truncate text-xs text-tx3" title={pin.identity.selector}>{pin.identity.selector}</p>
        ) : null}
        {pin.note ? <p className="mt-0.5 truncate text-xs text-tx2">{pin.note}</p> : null}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {pin.identity?.selector ? (
          <button
            type="button"
            className="icon-btn !h-6 !w-6"
            aria-label={`Copy selector for pin ${pin.number}`}
            title="Copy this element's CSS selector"
            onClick={() => void window.shell.copy(pin.identity!.selector)}
          >
            <Copy size={12} strokeWidth={1.5} />
          </button>
        ) : null}
        <button
          type="button"
          className={`icon-btn !h-6 ${armed ? 'w-auto px-1.5 text-xs text-rk' : '!w-6 hover:text-rk'}`}
          aria-label={`Remove pin ${pin.number}`}
          title={armed ? 'Click again to remove this comment' : 'Remove this comment from the queue (takes a second click)'}
          onClick={onRemove}
        >
          {armed ? 'Remove?' : <Trash2 size={12} strokeWidth={1.5} />}
        </button>
      </div>
    </div>
  )
}

/**
 * Floating glass Inspect & Comment card anchored beside the selected element or dragged area.
 * Shows live DOM target info (tag, text, dimensions, copyable CSS selector) plus an optional note input:
 * - Enter: pin to stack (continue annotating)
 * - Ctrl+Enter: pin & immediately add batch to the chat Composer
 * - Escape: cancel draft
 */
export function AnnotateCard({
  draft,
  number,
  note,
  paneSize,
  onChange,
  onSave,
  onCancel
}: {
  draft: AnnotatePinDraft
  number: number
  note: string
  paneSize: { width: number; height: number }
  onChange(value: string): void
  onSave(andFlush?: boolean): void
  onCancel(): void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [copied, setCopied] = useState(false)

  // A new pick while the card is open is a new target: take the keyboard again (a scroll only moves the rect).
  useEffect(() => { inputRef.current?.focus() }, [number, draft.identity, draft.imageDataUrl])
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1200)
    return () => window.clearTimeout(timer)
  }, [copied])

  const pos = placeAnnotateCard(paneSize.width || 800, paneSize.height || 600, draft.rect)
  const targetLabel = draft.identity
    ? formatIdentityLine(draft.identity)
    : `Area ${Math.round(draft.rect.width)}×${Math.round(draft.rect.height)}`
  const dims = `${Math.round(draft.rect.width)}×${Math.round(draft.rect.height)}`

  return (
    <form
      aria-label={`Comment ${number}`}
      data-annotate-card="true"
      data-annotate-number={number}
      className="glass-menu no-drag absolute z-30 flex w-[min(19.5rem,calc(100%-1.5rem))] flex-col gap-1.5 rounded-lg p-2.5"
      style={{ left: pos.left, top: pos.top }}
      onSubmit={event => { event.preventDefault(); onSave(false) }}
    >
      <div className="flex items-center gap-1.5">
        <span className="num flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ac text-xs font-semibold text-aci">
          {number}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-tx" title={targetLabel}>
          {targetLabel}
        </span>
        <span className="num shrink-0 text-xs text-tx3">{dims}</span>
        {draft.identity?.selector ? (
          <button
            type="button"
            className="icon-btn !h-5 !w-5 shrink-0"
            aria-label="Copy CSS selector"
            title="Copy this element's CSS selector"
            onClick={() => { void window.shell.copy(draft.identity!.selector); setCopied(true) }}
          >
            {copied ? <Check size={11} strokeWidth={1.75} className="text-ps" /> : <Copy size={11} strokeWidth={1.5} />}
          </button>
        ) : null}
        <button
          type="button"
          className="icon-btn !h-5 !w-5 shrink-0"
          aria-label="Cancel comment"
          title="Discard this comment without saving it (Esc)"
          onClick={onCancel}
        >
          <X size={12} strokeWidth={1.5} />
        </button>
      </div>

      {draft.identity?.selector ? (
        <p className="num truncate text-xs text-tx2" title={draft.identity.selector}>{draft.identity.selector}</p>
      ) : null}

      <div className="flex items-center gap-1">
        <input
          ref={inputRef}
          type="text"
          autoComplete="off"
          aria-label="Add a note"
          className="input h-7 min-w-0 flex-1 py-0 text-xs"
          placeholder="Add a note (optional)…"
          value={note}
          onChange={event => onChange(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel() }
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); onSave(true) }
          }}
        />
        <button
          type="submit"
          className="btn !h-7 shrink-0 px-2 text-xs"
          title="Save this comment and keep annotating (Enter)"
        >
          <Check {...ICON} />Pin
        </button>
        <button
          type="button"
          className="btn btn-primary !h-7 shrink-0 px-2 text-xs"
          aria-label="Save pin and add to chat"
          title="Save this comment and put all queued comments in the message field. Nothing is sent. (Ctrl+Enter)"
          onClick={() => onSave(true)}
        >
          <ArrowUp {...ICON} />
        </button>
      </div>
    </form>
  )
}
