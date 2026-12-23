import { Orb } from '../context/Orb'

/**
 * System-wide Workstation loading and processing indicators built from Workstation's own design motifs:
 * live Thinking Orbs, rotating conic-gradient perimeter border, structured dot-matrix surface, and
 * a calm two-strand wave bar. Zero literal colours; pauses automatically when unfocused or
 * when `prefers-reduced-motion` is enabled.
 */
export type LoaderTone = 'accent' | 'danger' | 'info'

const TONE_ATTR: Record<LoaderTone, string> = {
  accent: 'accent',
  danger: 'danger',
  info: 'info'
}

const ORB_TONE: Record<LoaderTone, 'normal' | 'alert' | 'info'> = {
  accent: 'normal',
  danger: 'alert',
  info: 'info'
}

/** Picks a context-matched Thinking Orb pattern from the status label and tone. */
export function inferLoaderOrb(label: string, tone: LoaderTone): string {
  if (tone === 'danger') return 'funnel'
  if (/reason|think/i.test(label)) return 'converge'
  if (/stream|generat/i.test(label)) return 'wave'
  if (/graph|map|vault|telemetry/i.test(label)) return 'grid'
  if (/sync|restor|captur|flush|updat|sav/i.test(label)) return 'tide'
  if (/evaluat|judg|analy/i.test(label)) return 'crystal'
  if (/check|audit|scan|read|load|spell/i.test(label)) return 'nest'
  return 'vortex'
}

/** Compact live Thinking Orb spinner for inline button and status-row busy states. */
export function TerminalSpinner({
  tone = 'accent',
  loop,
  size = 18,
  className = ''
}: {
  tone?: LoaderTone
  loop?: string
  size?: number
  className?: string
}) {
  const orbLoop = loop ?? (tone === 'danger' ? 'funnel' : tone === 'info' ? 'tide' : 'vortex')
  return (
    <span
      className={`hw-orb-spin ${className}`}
      data-term-spinner
      data-tone={TONE_ATTR[tone]}
      aria-hidden="true"
    >
      <Orb loop={orbLoop} size={size} speed={1} tone={ORB_TONE[tone]} />
    </span>
  )
}

/**
 * Full-width one-row loader: Thinking Orb, wave bar, pill. The pill holds the live metric; with none, it says what is happening
 * (and then `label` is not repeated anywhere else on screen).
 */
export function TerminalLoader({
  label,
  metric,
  tone = 'accent',
  loop,
  className = ''
}: {
  label: string
  metric?: string
  tone?: LoaderTone
  loop?: string
  className?: string
}) {
  const orbLoop = loop ?? inferLoaderOrb(label, tone)
  return (
    <div
      role="status"
      aria-live="polite"
      title={label}
      data-term-loader
      data-tone={TONE_ATTR[tone]}
      className={`hw-loader ${className}`}
    >
      <span className="hw-loader-orb relative z-[1]" aria-hidden="true">
        <Orb loop={orbLoop} size={36} speed={1} tone={ORB_TONE[tone]} />
      </span>
      <div className="hw-loader-rail z-[1]" aria-hidden="true">
        <svg viewBox="0 0 240 12" preserveAspectRatio="none" className="hw-loader-wave">
          <g className="hw-loader-strand hw-loader-strand-a">
            <path d="M -120 6 Q -90 -3 -60 6 T 0 6 T 60 6 T 120 6 T 180 6 T 240 6 T 300 6 T 360 6" />
          </g>
          <g className="hw-loader-strand hw-loader-strand-b">
            <path d="M -120 6 Q -90 15 -60 6 T 0 6 T 60 6 T 120 6 T 180 6 T 240 6 T 300 6 T 360 6" />
          </g>
        </svg>
      </div>
      {metric ? <span className="sr-only">{label}</span> : null}
      <span className="hw-loader-pill num relative z-[1]">{metric ?? label}</span>
    </div>
  )
}
