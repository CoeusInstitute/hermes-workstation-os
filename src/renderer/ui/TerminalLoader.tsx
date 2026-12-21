import { Orb } from '../context/Orb'

/**
 * System-wide Workstation loading and processing indicators built from Workstation's own design motifs:
 * live Thinking Orbs, rotating conic-gradient perimeter border, structured dot-matrix surface, and
 * a calm harmonic constellation rail. Zero literal colours; pauses automatically when unfocused or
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

const CONSTELLATION_NODES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const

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

/** Full-width Workstation orbital telemetry loader with a live Thinking Orb, rotating conic border, and harmonic constellation rail. */
export function TerminalLoader({
  label,
  detail,
  tone = 'accent',
  loop,
  className = ''
}: {
  label: string
  detail?: string
  tone?: LoaderTone
  loop?: string
  className?: string
}) {
  const orbLoop = loop ?? inferLoaderOrb(label, tone)
  return (
    <div
      role="status"
      aria-live="polite"
      data-term-loader
      data-tone={TONE_ATTR[tone]}
      className={`hw-loader ${className}`}
    >
      <div className="relative z-[1] flex items-center gap-2.5">
        <span className="hw-loader-orb" aria-hidden="true">
          <Orb loop={orbLoop} size={24} speed={1} tone={ORB_TONE[tone]} />
        </span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium tracking-[0.01em] text-tx">
          {label}
        </span>
        {detail ? (
          <span className="hw-loader-detail num shrink-0 text-xs text-tx2">
            {detail}
          </span>
        ) : null}
      </div>
      <div className="hw-loader-rail relative z-[1]" aria-hidden="true">
        <svg viewBox="0 0 240 12" preserveAspectRatio="none" className="hw-loader-wave">
          <line x1="0" y1="6" x2="240" y2="6" className="hw-loader-axis" />
          <g className="hw-loader-strand hw-loader-strand-a">
            <path d="M -120 6 Q -90 1.5 -60 6 T 0 6 T 60 6 T 120 6 T 180 6 T 240 6 T 300 6 T 360 6" />
          </g>
          <g className="hw-loader-strand hw-loader-strand-b">
            <path d="M -120 6 Q -90 10.5 -60 6 T 0 6 T 60 6 T 120 6 T 180 6 T 240 6 T 300 6 T 360 6" />
          </g>
        </svg>
        <div className="hw-loader-nodes">
          {CONSTELLATION_NODES.map(n => (
            <span key={n} style={{ animationDelay: `${(n * 0.16).toFixed(2)}s` }} />
          ))}
        </div>
      </div>
    </div>
  )
}
