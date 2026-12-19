import { useEffect, useState } from 'react'
import * as THREE from 'three'

const VAULT_SLOTS = [
  { key: 'vault1', token: '--g-vault-1' },
  { key: 'vault2', token: '--g-vault-2' },
  { key: 'vault3', token: '--g-vault-3' },
  { key: 'vault4', token: '--g-vault-4' }
] as const

/** Legend vocabulary: built-in sources plus deterministic palette slots for dynamically discovered vaults. */
export const SOURCE_UI: Record<string, { label: string; token: string }> = {
  vault1: { label: 'Vault 1', token: '--g-vault-1' },
  vault2: { label: 'Vault 2', token: '--g-vault-2' },
  vault3: { label: 'Vault 3', token: '--g-vault-3' },
  vault4: { label: 'Vault 4', token: '--g-vault-4' },
  notes: { label: 'Notes', token: '--g-extra' },
  skills: { label: 'Skills', token: '--g-skill' },
  memory: { label: 'Memory', token: '--g-memory' },
  honcho: { label: 'Honcho', token: '--g-honcho' },
  core: { label: 'Core', token: '--tx' }
}

// A vault keeps the slot its name hashes to unless another vault holds it; then it takes the next free one,
// so up to four vaults never share a colour. Held for the life of the window, so legend and globe agree.
const held = new Map<string, number>()
const slotIndex = (key: string): number => {
  const known = held.get(key)
  if (known !== undefined) return known
  let h = 0
  for (let i = 0; i < key.length; i += 1) h = (h * 31 + key.charCodeAt(i)) >>> 0
  let slot = h % VAULT_SLOTS.length
  const used = new Set(held.values())
  for (let i = 0; i < VAULT_SLOTS.length && used.has(slot); i += 1) slot = (slot + 1) % VAULT_SLOTS.length
  held.set(key, slot)
  return slot
}

const formatLabel = (key: string): string =>
  key.split(/[-_]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ') || key

export const sourceUi = (key: string) =>
  SOURCE_UI[key] ?? { label: formatLabel(key), token: VAULT_SLOTS[slotIndex(key)].token }

export const colorForSource = (palette: Palette, key: string): THREE.Color =>
  palette[key] ?? palette[VAULT_SLOTS[slotIndex(key)].key] ?? palette.vault1

let probe: CanvasRenderingContext2D | null = null

/** getComputedStyle returns oklch() or color-mix() strings that THREE.Color cannot parse; a 1x1 canvas converts any CSS colour to sRGB bytes. */
export function cssToColor(css: string): THREE.Color {
  probe ??= Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })!
  probe.clearRect(0, 0, 1, 1)
  probe.fillStyle = css
  probe.fillRect(0, 0, 1, 1)
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data
  return new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace)
}

export type Palette = Record<string, THREE.Color> & {
  edge: THREE.Color; active: THREE.Color; fresh: THREE.Color
  activePath: THREE.Color; freshPath: THREE.Color; fog: THREE.Color
  warn: THREE.Color; alert: THREE.Color; accent: THREE.Color
}

export function readPalette(): Palette {
  // A token may itself be an expression, so let the browser resolve it as the colour of a hidden element.
  const el = document.body.appendChild(document.createElement('span'))
  const read = (token: string) => { el.style.color = `var(${token})`; return cssToColor(getComputedStyle(el).color) }
  const out: Record<string, THREE.Color> = {
    edge: read('--g-edge'), active: read('--g-active'), fresh: read('--g-new'),
    activePath: read('--g-active-path'), freshPath: read('--g-new-path'),
    fog: read('--sunk'), extra: read('--g-extra'),
    warn: read('--ng'), alert: read('--rk'), accent: read('--ac')
  }
  for (const [key, { token }] of Object.entries(SOURCE_UI)) out[key] = read(token)
  el.remove()
  return out as Palette
}

/** The palette, re-read whenever the appearance (mode or tone) changes. */
export function usePalette(): Palette {
  const [palette, setPalette] = useState(readPalette)
  useEffect(() => {
    const observer = new MutationObserver(() => setPalette(readPalette()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-mode', 'data-tone', 'class'] })
    return () => observer.disconnect()
  }, [])
  return palette
}
