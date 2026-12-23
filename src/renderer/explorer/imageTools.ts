import { applyPalette, GIFEncoder, quantize } from 'gifenc'

/** The quick picture edits of the explorer's preview: everything happens in the window, on a copy, and main writes the
 *  result as a new file. */

export const FORMATS = { png: 'PNG', jpg: 'JPEG', webp: 'WebP', gif: 'GIF', bmp: 'BMP', ico: 'Icon' } as const
export type ImageFormat = keyof typeof FORMATS
export interface ImageEdit { w: number; h: number; turn: 0 | 90 | 180 | 270; flip: boolean; invert: boolean; grey: boolean; format: ImageFormat; quality: number }

/** A part of the finished picture, in fractions of its width and height, so it holds at any zoom and any size it is saved in. */
export interface Crop { x: number; y: number; w: number; h: number }
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
/** The crop after one of its handles ('n', 'se', ... or 'move') was dragged. It keeps inside the picture and never turns inside out. */
export function dragCrop(c: Crop, handle: string, dx: number, dy: number, min = 0.004): Crop {
  if (handle === 'move') return { ...c, x: clamp(c.x + dx, 0, 1 - c.w), y: clamp(c.y + dy, 0, 1 - c.h) }
  let left = c.x, top = c.y, right = c.x + c.w, bottom = c.y + c.h
  if (handle.includes('w')) left = clamp(left + dx, 0, right - min)
  if (handle.includes('e')) right = clamp(right + dx, left + min, 1)
  if (handle.includes('n')) top = clamp(top + dy, 0, bottom - min)
  if (handle.includes('s')) bottom = clamp(bottom + dy, top + min, 1)
  return { x: left, y: top, w: right - left, h: bottom - top }
}
/** The same crop in whole pixels of a picture: at least one, and never past its edge. */
export function cropPixels(c: Crop, w: number, h: number): { x: number; y: number; w: number; h: number } {
  const x = clamp(Math.round(c.x * w), 0, w - 1), y = clamp(Math.round(c.y * h), 0, h - 1)
  return { x, y, w: clamp(Math.round((c.x + c.w) * w) - x, 1, w - x), h: clamp(Math.round((c.y + c.h) * h) - y, 1, h - y) }
}

/** The same look on screen, by CSS, before anything is made. */
export const previewStyle = (e: Pick<ImageEdit, 'turn' | 'flip' | 'invert' | 'grey'>): React.CSSProperties => ({
  filter: [e.grey ? 'grayscale(1)' : '', e.invert ? 'invert(1)' : ''].filter(Boolean).join(' ') || undefined,
  transform: [e.turn ? `rotate(${e.turn}deg)` : '', e.flip ? 'scaleX(-1)' : ''].filter(Boolean).join(' ') || undefined
})

/** Grey first, then inverted, as the CSS filter on screen does it. Transparency is left alone. */
export function recolour(data: Uint8ClampedArray, grey: boolean, invert: boolean): void {
  if (!grey && !invert) return
  for (let i = 0; i < data.length; i += 4) {
    if (grey) data[i] = data[i + 1] = data[i + 2] = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
    if (invert) { data[i] = 255 - data[i]; data[i + 1] = 255 - data[i + 1]; data[i + 2] = 255 - data[i + 2] }
  }
}

/** A 24-bit Windows bitmap: rows from the bottom up, each filled to four bytes. */
export function bmpBytes(data: Uint8ClampedArray, w: number, h: number): Uint8Array {
  const row = Math.ceil((w * 3) / 4) * 4
  const out = new Uint8Array(54 + row * h), head = new DataView(out.buffer)
  out.set([0x42, 0x4d]); head.setUint32(2, out.length, true); head.setUint32(10, 54, true); head.setUint32(14, 40, true)
  head.setInt32(18, w, true); head.setInt32(22, h, true); head.setUint16(26, 1, true); head.setUint16(28, 24, true); head.setUint32(34, row * h, true)
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const from = ((h - 1 - y) * w + x) * 4, to = 54 + y * row + x * 3
    out[to] = data[from + 2]; out[to + 1] = data[from + 1]; out[to + 2] = data[from]
  }
  return out
}
/** An icon file that holds one PNG, which Windows reads since Vista. */
export function icoBytes(png: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(22 + png.length), head = new DataView(out.buffer)
  head.setUint16(2, 1, true); head.setUint16(4, 1, true); out[6] = w % 256; out[7] = h % 256
  head.setUint16(10, 1, true); head.setUint16(12, 32, true); head.setUint32(14, png.length, true); head.setUint32(18, 22, true)
  out.set(png, 22)
  return out
}
export function gifBytes(data: Uint8ClampedArray, w: number, h: number): Uint8Array {
  let clear = false
  for (let i = 3; i < data.length && !clear; i += 4) clear = data[i] < 128
  const format = clear ? 'rgba4444' : 'rgb565'
  const palette = quantize(data, 256, { format, oneBitAlpha: clear })
  const gif = GIFEncoder()
  const hole = clear ? palette.findIndex(c => c[3] === 0) : -1
  gif.writeFrame(applyPalette(data, palette, format), w, h, { palette, ...(hole >= 0 ? { transparent: true, transparentIndex: hole } : {}) })
  gif.finish()
  return gif.bytes()
}

async function decode(bytes: Uint8Array, svg: boolean): Promise<CanvasImageSource> {
  if (!svg) return createImageBitmap(new Blob([bytes as BlobPart]))
  const image = new Image() // a drawing has no pixels of its own: it is drawn at the size asked for
  image.src = `data:image/svg+xml;base64,${btoa(Array.from(bytes, b => String.fromCharCode(b)).join(''))}`
  await image.decode()
  return image
}

/** The edited picture as a file's bytes. `w` and `h` are the size before it is turned; an icon is kept within 256. `crop` is a
 *  part of what is on screen: the picture as it is turned and mirrored. */
export async function renderImage(bytes: Uint8Array, svg: boolean, edit: ImageEdit, crop: Crop = { x: 0, y: 0, w: 1, h: 1 }): Promise<Uint8Array> {
  const source = await decode(bytes, svg)
  const fit = edit.format === 'ico' ? Math.min(1, 256 / Math.max(edit.w, edit.h)) : 1
  const w = Math.max(1, Math.round(edit.w * fit)), h = Math.max(1, Math.round(edit.h * fit))
  const side = edit.turn % 180 !== 0
  const canvas = new OffscreenCanvas(side ? h : w, side ? w : h)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('This picture is too large to edit here.')
  ctx.imageSmoothingQuality = 'high'
  ctx.translate(canvas.width / 2, canvas.height / 2)
  ctx.rotate((edit.turn * Math.PI) / 180)
  if (edit.flip) ctx.scale(-1, 1)
  ctx.drawImage(source, -w / 2, -h / 2, w, h)
  const part = cropPixels(crop, canvas.width, canvas.height)
  const picture = ctx.getImageData(part.x, part.y, part.w, part.h)
  recolour(picture.data, edit.grey, edit.invert)
  if (edit.format === 'gif') return gifBytes(picture.data, picture.width, picture.height)
  if (edit.format === 'jpg' || edit.format === 'bmp') { // no transparency in these: what is clear becomes white, not black
    for (let i = 0; i < picture.data.length; i += 4) { const a = picture.data[i + 3] / 255; for (let c = 0; c < 3; c += 1) picture.data[i + c] = picture.data[i + c] * a + 255 * (1 - a); picture.data[i + 3] = 255 }
    if (edit.format === 'bmp') return bmpBytes(picture.data, picture.width, picture.height)
  }
  canvas.width = part.w; canvas.height = part.h // empties it and puts its axes back
  ctx.putImageData(picture, 0, 0)
  const type = edit.format === 'jpg' ? 'image/jpeg' : edit.format === 'webp' ? 'image/webp' : 'image/png'
  const blob = await canvas.convertToBlob({ type, quality: edit.quality / 100 })
  const made = new Uint8Array(await blob.arrayBuffer())
  return edit.format === 'ico' ? icoBytes(made, canvas.width, canvas.height) : made
}
