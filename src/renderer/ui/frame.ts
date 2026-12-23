import type { FloatPlace } from '../../shared/float'

/** Where a floating window stands: kept between runs, and always brought back to where its title bar can be reached. */
export interface Frame { x: number; y: number; w: number; h: number }

export const MIN_W = 380
/** Windows draws its own border over the first pixels of a window without a title bar: a popup pushed up against the top keeps its edge below them. */
export const TOP_LEAST = 2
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
  return { ...frame, x: Math.round(Math.max(120 - frame.w, Math.min(frame.x, view.width - 120))), y: Math.round(Math.max(TOP_LEAST, Math.min(frame.y, view.height - 44))) }
}

export function readFrame(key: string): Partial<Frame> | null {
  try { const value = JSON.parse(localStorage.getItem(key) || 'null'); return value && typeof value === 'object' ? value : null } catch { return null }
}
export function saveFrame(key: string, frame: Frame): void {
  try { localStorage.setItem(key, JSON.stringify(frame)) } catch { /* a blocked store only loses the preference */ }
}

/** How far the edge of a popup in a window of its own stands in from the page's, in CSS pixels. Windows' border lies over the page's top
 *  (one screen pixel, two from 150 %), and on a scaled screen the page can end a fraction of a pixel past the window, right and below. */
export const rim = (scale: number): { top: number; far: number } => ({ top: Math.round(scale) / scale, far: scale % 1 ? 1 / scale : 0 })

/** The place of a popup's own window (`floatWindow.tsx`), beside its frame; null while it stands in the Workstation window. */
export const readPlace = (key: string): FloatPlace | null => { const p = readFrame(`${key}:screen`) as FloatPlace | null; return p && [p.x, p.y, p.w, p.h].every(Number.isFinite) ? p : null }
export function savePlace(key: string, place: FloatPlace | null): void {
  try { if (place) localStorage.setItem(`${key}:screen`, JSON.stringify(place)); else localStorage.removeItem(`${key}:screen`) } catch { /* a blocked store only loses the preference */ }
}

/** While something is dragged, the pages in `<webview>`s let the pointer through (`base.css`): one that the pointer runs over
 *  would otherwise take the moves, and the drag would stop there. */
export const holdPages = (on: boolean): void => { document.documentElement.toggleAttribute('data-dragging', on) }
