import { useCallback, useEffect, useState } from 'react'
import ThinkingOrbsPill from '../vendor/ThinkingOrbsPill'
import { tokenHex, useAppearance } from '../ui/appearance'
import { useHost } from '../ui/host'

/** One thinking orb at an exact pixel size, drawn in the current appearance's ink. */
export function Orb({ loop, size, speed = 1, opacity = 1, tone = 'normal' }: { loop: string; size: number; speed?: number; opacity?: number; tone?: 'normal' | 'alert' | 'info' }) {
  const appearance = useAppearance()
  const host = useHost()
  const [ink, setInk] = useState({ dot: '', accent: '' })
  // Rev 85: Canvas 2D orbs run at a steady 30 fps with cached layout bounds (~288 KB) while visible on screen.
  // Pause only when the window is hidden/minimized, off-screen, or reduced-motion.
  const [pageVisible, setPageVisible] = useState(() => typeof document === 'undefined' || !document.hidden)
  const [failed, setFailed] = useState(false)
  const [box, setBox] = useState<HTMLElement | null>(null)
  const [visible, setVisible] = useState(true)
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches))
  const onError = useCallback(() => setFailed(true), [])
  useEffect(() => {
    const mq = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : null
    if (!mq) return
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches)
    mq.addEventListener?.('change', onChange)
    return () => mq.removeEventListener?.('change', onChange)
  }, [])
  // The component takes hex colours only, so the tokens are resolved here and again whenever the appearance changes.
  useEffect(() => {
    const dotToken = tone === 'alert' ? '--rk' : tone === 'info' ? '--g-new' : '--tx2'
    setInk({ dot: tokenHex(dotToken), accent: tokenHex(tone === 'alert' ? '--rk' : tone === 'info' ? '--g-new' : '--ac') })
  }, [appearance.mode, appearance.tone, tone])
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onVis = () => setPageVisible(!document.hidden)
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])
  // A collapsed column, a clipped box or a hidden tab pane is not intersecting; the vendored loop would still draw frames there.
  useEffect(() => {
    if (!box || typeof host.IntersectionObserver === 'undefined') return
    const io = new host.IntersectionObserver(entries => setVisible(entries[entries.length - 1].intersectionRatio > 0), { threshold: [0, 0.01] })
    io.observe(box)
    return () => io.disconnect()
  }, [box, host])
  // When minimized/hidden, off-screen, reduced-motion, or Canvas 2D fails, render a resting disc with no rAF loop.
  if (!ink.dot || !pageVisible || !visible || reduced || failed) return <span ref={setBox} className="orb orb-still" aria-hidden="true" style={{ width: size, height: size, opacity, ['--orb-ink' as string]: tone === 'alert' ? 'var(--rk)' : tone === 'info' ? 'var(--g-new)' : 'var(--tx2)' }} />
  return (
    <span ref={setBox} className="orb" aria-hidden="true" style={{ width: size, height: size, opacity, ['--orb' as string]: `${size}px` }}>
      <ThinkingOrbsPill style={loop} showsPill={false} showsLabel={false} speed={speed} scheme="dark" prefer2D maxFps={speed <= 0.35 ? 15 : 30}
        dotColor={ink.dot} dotColorLight={ink.dot} accent={ink.accent} containerStyle={{ minHeight: 0, width: size, height: size }} onError={onError} />
    </span>
  )
}
