/** A popup of the Workstation window in a window of its own: where it stands on the screens, in Windows' own (scaled) pixels. */
export interface FloatPlace { x: number; y: number; w: number; h: number; max?: boolean }
export type FloatVerb = 'show' | 'show-quiet' | 'raise' | 'raise-quiet' | 'minimize' | 'maximize' | 'close'
/** What main tells the page about such a window. `close`: its close button or Alt+F4 was used; the page decides. `gone`: it is no longer there. */
export interface FloatEvent { name: string; type: 'place' | 'focus' | 'blur' | 'close' | 'gone'; place?: FloatPlace }
export interface FloatPort {
  act(name: string, verb: FloatVerb): void
  onEvent(listener: (event: FloatEvent) => void): () => void
  /** A canvas key (zoom, Escape) pressed inside a page such a window shows. Never on `viewportKeys`: it is not the canvas's. */
  onShortcut(listener: (key: string) => void): () => void
}

declare global { interface Window { /** Missing in tests and in an older preload: popups then stay in the window. */ floats?: FloatPort } }

/** What the page asks for when it opens one, sent as `window.open`'s feature string: a size, and one of three places.
 *  `x`,`y`: where it stood last. `gx`,`gy`: under the pointer, held at this point of it. `dx`,`dy`: at this point of the Workstation window. */
export interface FloatSpec { w: number; h: number; minw?: number; minh?: number; x?: number; y?: number; max?: number; gx?: number; gy?: number; dx?: number; dy?: number }
export const writeSpec = (s: FloatSpec): string => Object.entries(s).filter(([, v]) => Number.isFinite(v)).map(([k, v]) => `${k}=${Math.round(v as number)}`).join(',')
export function readSpec(features: string): FloatSpec {
  const s: Record<string, number> = {}
  for (const part of features.split(',')) { const m = /^(w|h|minw|minh|x|y|max|gx|gy|dx|dy)=(-?\d{1,6})$/.exec(part.trim()); if (m) s[m[1]] = Number(m[2]) }
  return { ...s, w: Math.max(200, s.w || 720), h: Math.max(120, s.h || 540) }
}

interface Area { x: number; y: number; width: number; height: number }
/** The place it opens at: whole on the screen it is meant for. A place on a screen that is gone counts as none: it opens over the Workstation. */
export function placeFloat(s: FloatSpec, screens: Area[], pointer: { x: number; y: number }, owner: Area): Area {
  const on = (p: { x: number; y: number }) => screens.find(a => p.x >= a.x && p.x < a.x + a.width && p.y >= a.y && p.y < a.y + a.height)
  const middle = { x: owner.x + owner.width / 2, y: owner.y + owner.height / 2 }
  const stood = s.x !== undefined && s.y !== undefined ? { x: s.x, y: s.y } : null
  const stoodOn = stood && on({ x: stood.x + s.w / 2, y: stood.y + 20 })
  const area = stoodOn || (s.gx !== undefined ? on(pointer) : undefined) || on(middle) || screens[0]
  const at = stoodOn ? stood! : s.gx !== undefined ? { x: pointer.x - s.gx, y: pointer.y - (s.gy ?? 0) } : s.dx !== undefined ? { x: owner.x + s.dx, y: owner.y + (s.dy ?? 0) } : { x: middle.x - s.w / 2, y: middle.y - s.h / 2 }
  const width = Math.min(s.w, area.width), height = Math.min(s.h, area.height)
  return { x: Math.round(Math.max(area.x, Math.min(at.x, area.x + area.width - width))), y: Math.round(Math.max(area.y, Math.min(at.y, area.y + area.height - height))), width, height }
}
