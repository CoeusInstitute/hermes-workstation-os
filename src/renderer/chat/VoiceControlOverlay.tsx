/**
 * Floating glass HUD surfaces for Fast Left Alt Voice Control:
 * - Listening pill with live mic meter & locked target badge (Canvas tab, Popout window, Windows app, or Hermes Draft)
 * - Spoken Clarification card with clickable options & voice-reply hint
 * - Direct action confirmation pill with timing chip, Undo, and "Put in Query Box" escalation
 * - Fast Stateless Side-Answer card with Copy, Move to session, and New session controls
 */
import { AlertCircle, AudioLines, Check, Copy, CornerDownLeft, Loader2, Mic, MessageSquarePlus, RotateCcw, Sparkles, Volume2, X } from 'lucide-react'
import { useVoiceControl } from './voiceControlEngine'

export function VoiceControlOverlay() {
  const phase = useVoiceControl(s => s.phase)
  const level = useVoiceControl(s => s.level)
  const mode = useVoiceControl(s => s.prefs.mode)
  const clarifyReply = useVoiceControl(s => s.prefs.clarifyReply)
  const lockedTarget = useVoiceControl(s => s.lockedTarget)
  const resultCard = useVoiceControl(s => s.resultCard)
  const quickCard = useVoiceControl(s => s.quickCard)
  const clarification = useVoiceControl(s => s.clarification)

  const showLive = phase === 'listening' || phase === 'transcribing' || phase === 'resolving' || phase === 'executing' || phase === 'quick-answering'
  if (!showLive && !clarification && !resultCard && !quickCard) return null

  return (
    <div
      data-voice-control-overlay
      className="no-drag pointer-events-none fixed bottom-9 left-1/2 z-[95] flex w-[min(520px,calc(100vw-32px))] -translate-x-1/2 flex-col items-center gap-2"
    >
      {/* Active listening / transcribing / executing pill */}
      {showLive ? (
        <div
          role="status"
          aria-live="polite"
          data-voice-control-pill="live"
          className="glass-menu pointer-events-auto flex w-full items-center gap-3 rounded-[10px] border border-ac/45 px-3.5 py-2.5 shadow-pop"
        >
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-ac/15 text-ac">
            {phase === 'listening'
              ? <Mic size={15} strokeWidth={1.7} />
              : <Loader2 size={15} strokeWidth={1.7} className="animate-spin" />}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-tx">
                {phase === 'listening'
                  ? mode === 'observe' ? 'Observing Left Alt…' : 'Listening…'
                  : phase === 'transcribing'
                    ? 'Transcribing locally…'
                    : phase === 'resolving'
                      ? 'Working out what you meant…'
                    : phase === 'quick-answering'
                      ? 'Quick answer…'
                      : 'Running command…'}
              </span>
              {lockedTarget ? (
                <span className="set-chip max-w-[230px] truncate bg-sf3 text-tx2" title={lockedTarget.label}>
                  {lockedTarget.label}
                </span>
              ) : null}
            </div>
            {phase === 'listening' ? (
              <div className="mt-1.5 flex items-center gap-1.5">
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-sf3">
                  <div
                    className="h-full rounded-full bg-ac transition-[width] duration-75"
                    style={{ width: `${Math.max(8, Math.min(100, Math.round(level * 100)))}%` }}
                  />
                </div>
                <span className="text-xs text-tx3">Release Left Alt</span>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Spoken Clarification Card */}
      {clarification ? (
        <div
          role="region"
          aria-label="Voice clarification"
          data-voice-control-clarify
          className="glass-menu pointer-events-auto w-full rounded-[10px] border border-ac/50 px-3.5 py-3 shadow-pop"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <AudioLines size={15} strokeWidth={1.7} className="shrink-0 text-ac" />
              <span className="text-sm font-medium text-tx">{clarification.prompt}</span>
            </div>
            <button
              type="button"
              className="icon-btn !h-6 !w-6 shrink-0"
              aria-label="Cancel clarification"
              title="Cancel (Esc)"
              onClick={() => useVoiceControl.getState().dismissClarification()}
            >
              <X size={13} strokeWidth={1.6} />
            </button>
          </div>
          <p className="mt-1 truncate text-xs text-tx3" title={clarification.transcript}>
            &ldquo;{clarification.transcript}&rdquo;
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {clarification.options.map(opt => (
              <button
                key={opt.id}
                type="button"
                className="btn btn-primary !h-7 px-2.5 text-xs"
                onClick={() => void useVoiceControl.getState().chooseClarification(opt.id)}
              >
                {opt.label}
              </button>
            ))}
            <button
              type="button"
              className="btn btn-quiet !h-7 px-2 text-xs text-tx3"
              onClick={() => useVoiceControl.getState().dismissClarification()}
            >
              Cancel
            </button>
            <span className="ml-auto text-xs text-tx3">
              {!clarification.options.some(o => o.spokenMatches.length > 0)
                ? 'Click button to confirm'
                : clarifyReply === 'auto' ? 'Listening or hold Left Alt' : 'Hold Left Alt to answer'}
            </span>
          </div>
        </div>
      ) : null}

      {/* Fast Stateless Side-Answer Card (Zero New Session) */}
      {quickCard ? (
        <div
          role="region"
          aria-label="Quick voice answer"
          data-voice-control-quick
          className="glass-menu pointer-events-auto w-full rounded-[10px] border border-ac/50 px-3.5 py-3 shadow-pop"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <Sparkles size={14} strokeWidth={1.7} className="shrink-0 text-ac" />
              <span className="truncate text-xs font-medium text-tx2" title={quickCard.question}>
                {quickCard.question}
              </span>
              <span className="set-chip num shrink-0 bg-sf3 text-tx3">{quickCard.elapsedMs} ms</span>
              {quickCard.speaking ? <Volume2 size={13} strokeWidth={1.6} className="shrink-0 text-ac" /> : null}
            </div>
            <button
              type="button"
              className="icon-btn !h-6 !w-6 shrink-0"
              aria-label="Close quick answer"
              title="Dismiss (Esc)"
              onClick={() => useVoiceControl.getState().dismissQuick()}
            >
              <X size={13} strokeWidth={1.6} />
            </button>
          </div>
          <div className="mt-2 max-h-48 overflow-y-auto text-sm leading-5 text-tx">
            {quickCard.answer}
          </div>
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-ln/60 pt-2">
            <button
              type="button"
              className="btn btn-quiet !h-7 px-2 text-xs"
              onClick={() => {
                void window.shell.copy(quickCard.answer)
                window.dispatchEvent(new CustomEvent('hw:toast', { detail: 'Copied quick answer' }))
              }}
            >
              <Copy size={12} strokeWidth={1.6} /><span>Copy</span>
            </button>
            <button
              type="button"
              className="btn btn-quiet !h-7 px-2 text-xs"
              onClick={() => useVoiceControl.getState().promoteQuickToHermes(false)}
            >
              <CornerDownLeft size={12} strokeWidth={1.6} /><span>Move to session</span>
            </button>
            <button
              type="button"
              className="btn btn-quiet !h-7 px-2 text-xs"
              onClick={() => useVoiceControl.getState().promoteQuickToHermes(true)}
            >
              <MessageSquarePlus size={12} strokeWidth={1.6} /><span>New session</span>
            </button>
          </div>
        </div>
      ) : null}

      {/* Direct Action / Observe Confirmation Pill */}
      {resultCard && !showLive && !clarification ? (
        <div
          role="status"
          aria-live="polite"
          data-voice-control-result
          className={`glass-menu pointer-events-auto flex w-full items-center gap-2.5 rounded-[10px] border px-3 py-2 shadow-pop ${
            resultCard.kind === 'error' ? 'border-rk/50' : resultCard.kind === 'observe' ? 'border-ng/45' : 'border-ln2'
          }`}
        >
          <span
            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${
              resultCard.kind === 'error' ? 'bg-rk/15 text-rk' : resultCard.kind === 'observe' ? 'bg-ng/15 text-ng' : 'bg-ps/15 text-ps'
            }`}
          >
            {resultCard.kind === 'error' ? <AlertCircle size={13} strokeWidth={1.8} /> : <Check size={13} strokeWidth={1.8} />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-xs font-medium text-tx">{resultCard.summary}</span>
              <span className="set-chip num shrink-0 bg-sf3 text-tx3">{resultCard.lane}</span>
            </div>
            {resultCard.transcript ? (
              <p className="truncate text-xs text-tx3">&ldquo;{resultCard.transcript}&rdquo;</p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {resultCard.canUndo ? (
              <button
                type="button"
                className="btn btn-quiet !h-6 px-1.5 text-xs"
                title="Undo last voice action"
                onClick={() => {
                  useVoiceControl.getState().dismissResult()
                  void useVoiceControl.getState().undoLastAction()
                }}
              >
                <RotateCcw size={12} strokeWidth={1.6} /><span>Undo</span>
              </button>
            ) : null}
            {resultCard.canEscalate ? (
              <button
                type="button"
                className="btn btn-quiet !h-6 px-1.5 text-xs text-ac"
                title="Put your exact words into the session query box instead"
                onClick={() => useVoiceControl.getState().escalateResultToHermes(false)}
              >
                <CornerDownLeft size={12} strokeWidth={1.6} /><span>Query box</span>
              </button>
            ) : null}
            <button
              type="button"
              className="icon-btn !h-6 !w-6"
              aria-label="Dismiss notice"
              onClick={() => useVoiceControl.getState().dismissResult()}
            >
              <X size={12} strokeWidth={1.6} />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
