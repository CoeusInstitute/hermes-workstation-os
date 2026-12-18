/** Where a floating window stands: kept between runs, and always brought back to where its title bar can be reached. */
export interface Frame { x: number; y: number; w: number; h: number }

export const MIN_W = 380
export const MIN_H = 320

/** The frame to open at, from the one saved (if any) and the size of the app window: never larger than the app window
 *  allows, never with its title bar off screen. Without a saved frame it opens centred, a little above the middle. */
export function placeFrame(saved: Partial<Frame> | null, view: { width: number; height: number }): Frame {
  const num = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)
  const w = Math.round(Math.max(MIN_W, Math.min(num(saved?.w, 720), view.width - 24)))
  const h = Math.round(Math.max(MIN_H, Math.min(num(saved?.h, Math.round(view.height * 0.72)), view.height - 24)))
  return { ...clampFrame({ x: num(saved?.x, (view.width - w) / 2), y: num(saved?.y, view.height * 0.08), w, h }, view) }
}

/** Keeps at least 120 px of the title bar inside the app window sideways, and the whole bar inside it top and bottom. */
export function clampFrame(frame: Frame, view: { width: number; height: number }): Frame {
  return { ...frame, x: Math.round(Math.max(120 - frame.w, Math.min(frame.x, view.width - 120))), y: Math.round(Math.max(0, Math.min(frame.y, view.height - 44))) }
}

export function readFrame(key: string): Partial<Frame> | null {
  try { const value = JSON.parse(localStorage.getItem(key) || 'null'); return value && typeof value === 'object' ? value : null } catch { return null }
}
export function saveFrame(key: string, frame: Frame): void {
  try { localStorage.setItem(key, JSON.stringify(frame)) } catch { /* a blocked store only loses the preference */ }
}
