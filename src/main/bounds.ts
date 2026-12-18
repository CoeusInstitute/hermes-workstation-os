export interface Rect { x: number; y: number; width: number; height: number }
export interface SavedWindow { bounds: Rect; maximized: boolean }

const MIN_VISIBLE = 120

/** The saved window rectangle, but only if enough of it is still on a connected display (a monitor may have been unplugged or rearranged). */
export function pickBounds(saved: unknown, displays: Rect[]): SavedWindow | null {
  const s = saved as Partial<SavedWindow> | null
  const b = s?.bounds
  if (!b || ![b.x, b.y, b.width, b.height].every(n => typeof n === 'number' && Number.isFinite(n)) || b.width < 400 || b.height < 300) return null
  const visible = displays.some(d => {
    const w = Math.min(b.x + b.width, d.x + d.width) - Math.max(b.x, d.x)
    const h = Math.min(b.y + b.height, d.y + d.height) - Math.max(b.y, d.y)
    return w >= MIN_VISIBLE && h >= MIN_VISIBLE
  })
  return visible ? { bounds: { x: b.x, y: b.y, width: b.width, height: b.height }, maximized: Boolean(s?.maximized) } : null
}
