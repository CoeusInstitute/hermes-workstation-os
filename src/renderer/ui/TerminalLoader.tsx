/**
 * Futuristic terminal-style loading indicators matching Workstation graphite + brass/cool tokens.
 * Zero literal colours; respects `prefers-reduced-motion` and unfocused pause (`:root[data-focus='false']`).
 */
export type LoaderTone = 'accent' | 'danger' | 'info'

const TONE_ATTR: Record<LoaderTone, string> = {
  accent: 'accent',
  danger: 'danger',
  info: 'info'
}

/** Compact 4-bar futuristic equalizer for inline button / status-line busy states. */
export function TerminalSpinner({ tone = 'accent', className = '' }: { tone?: LoaderTone; className?: string }) {
  return (
    <span className={`term-eq ${className}`} data-term-spinner data-tone={TONE_ATTR[tone]} aria-hidden="true">
      <span /><span /><span /><span />
    </span>
  )
}

/** Full-width futuristic terminal telemetry strip for slow async actions inside modals and drawers. */
export function TerminalLoader({
  label,
  detail,
  tone = 'accent',
  className = ''
}: {
  label: string
  detail?: string
  tone?: LoaderTone
  className?: string
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-term-loader
      data-tone={TONE_ATTR[tone]}
      className={`term-loader ${className}`}
    >
      <div className="flex items-center gap-2.5">
        <TerminalSpinner tone={tone} />
        <span className="num min-w-0 flex-1 truncate text-xs font-medium tracking-[0.04em] text-tx">
          <span className="term-prompt mr-1.5" aria-hidden="true">&gt;</span>
          {label}
          <span className="term-cursor" aria-hidden="true" />
        </span>
        {detail ? <span className="num shrink-0 text-xs text-tx3">{detail}</span> : null}
      </div>
      <div className="term-scan-track" aria-hidden="true">
        <div className="term-scan-rail" />
      </div>
    </div>
  )
}
