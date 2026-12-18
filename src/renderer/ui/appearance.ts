import { useSyncExternalStore } from 'react'

export type Mode = 'dark' | 'light'
export type Tone = 'warm' | 'cool'
export interface Appearance { mode: Mode; tone: Tone }

// Same key and shape as the pre-paint script in index.html.
const KEY = 'hermes-workstation:v1:appearance'
const listeners = new Set<() => void>()

const read = (): Appearance => {
  if (typeof document === 'undefined') return { mode: 'dark', tone: 'warm' }
  const el = document.documentElement
  return { mode: el.dataset.mode === 'light' ? 'light' : 'dark', tone: el.dataset.tone === 'cool' ? 'cool' : 'warm' }
}
let current = read()

export function setAppearance(next: Partial<Appearance>) {
  current = { ...current, ...next }
  const el = document.documentElement
  el.dataset.mode = current.mode
  el.dataset.tone = current.tone
  el.classList.toggle('dark', current.mode === 'dark')
  try { localStorage.setItem(KEY, JSON.stringify(current)) } catch { /* a blocked store only loses the preference; the window still changes */ }
  listeners.forEach(fn => fn())
}

// Another window of the app (the Workstation, or a browser window of its own) changed the appearance: this one follows. Writing the same
// value back raises no further event, so two windows cannot pass a change back and forth.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.key !== KEY || !event.newValue) return
    try { const v = JSON.parse(event.newValue); setAppearance({ mode: v?.mode === 'light' ? 'light' : 'dark', tone: v?.tone === 'cool' ? 'cool' : 'warm' }) } catch { /* not ours to read */ }
  })
}

const AUTOPREDICT_KEY = 'hermes-workstation:v1:composer-autopredict'
const autoListeners = new Set<() => void>()
const readAuto = (): boolean => {
  try { return localStorage.getItem(AUTOPREDICT_KEY) !== 'false' } catch { return true }
}
let autopredict = typeof localStorage === 'undefined' ? true : readAuto()

export function setComposerAutopredict(enabled: boolean) {
  autopredict = Boolean(enabled)
  try { localStorage.setItem(AUTOPREDICT_KEY, autopredict ? 'true' : 'false') } catch { /* ignore */ }
  autoListeners.forEach(fn => fn())
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.key !== AUTOPREDICT_KEY) return
    autopredict = event.newValue !== 'false'
    autoListeners.forEach(fn => fn())
  })
}

export const useComposerAutopredict = () =>
  useSyncExternalStore(fn => { autoListeners.add(fn); return () => autoListeners.delete(fn) }, () => autopredict)

export const useAppearance = () =>
  useSyncExternalStore(fn => { listeners.add(fn); return () => listeners.delete(fn) }, () => current)

/** A CSS colour (any syntax the browser knows, including oklch and color-mix) as #rrggbb, for canvas and WebGPU code. */
export function cssToHex(css: string): string {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return ''
  ctx.fillStyle = css
  ctx.fillRect(0, 0, 1, 1)
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
  return `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`
}

/** The current value of a design token as #rrggbb. */
export function tokenHex(name: string): string {
  const probe = document.createElement('span')
  probe.style.color = `var(${name})`
  document.body.appendChild(probe)
  const css = getComputedStyle(probe).color
  probe.remove()
  return cssToHex(css)
}
