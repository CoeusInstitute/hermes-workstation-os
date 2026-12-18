/**
 * DPR-safe bitmap crop capture for a `<webview>` guest page.
 *
 * Electron's `capturePage(rect)` can return empty images or DPI-shifted crops on Windows guest webviews.
 * Capture the full visible guest viewport once, map the CSS-pixel rect into bitmap coordinates using the
 * guest's viewport size, and crop in bitmap space. Fails closed on destroyed guests or empty bitmaps.
 */

export interface CaptureRect {
  x: number
  y: number
  width: number
  height: number
}

export interface CaptureViewport {
  width: number
  height: number
}

export interface CaptureImage {
  crop?: (rect: CaptureRect) => CaptureImage
  getSize?: () => CaptureViewport
  isEmpty: () => boolean
  toPNG: () => Buffer
}

export interface CaptureGuest {
  capturePage: (rect?: CaptureRect) => Promise<CaptureImage>
  isDestroyed: () => boolean
}

export interface CaptureResult {
  dataUrl: string
  bytes: number
}

export function normalizeCaptureRect(rect?: Partial<CaptureRect> | null): CaptureRect | undefined {
  if (!rect || typeof rect.x !== 'number' || typeof rect.y !== 'number' || typeof rect.width !== 'number' || typeof rect.height !== 'number') {
    return undefined
  }
  if (!Number.isFinite(rect.x) || !Number.isFinite(rect.y) || !Number.isFinite(rect.width) || !Number.isFinite(rect.height)) {
    return undefined
  }
  return {
    x: Math.max(0, Math.floor(rect.x)),
    y: Math.max(0, Math.floor(rect.y)),
    width: Math.max(1, Math.ceil(rect.width)),
    height: Math.max(1, Math.ceil(rect.height))
  }
}

export function mapViewportRectToImage(rect: CaptureRect, viewport: CaptureViewport, image: CaptureViewport): CaptureRect | null {
  const viewW = Math.max(1, viewport.width)
  const viewH = Math.max(1, viewport.height)
  const scaleX = image.width / viewW
  const scaleY = image.height / viewH
  const x = Math.max(0, Math.floor(rect.x * scaleX))
  const y = Math.max(0, Math.floor(rect.y * scaleY))
  const maxX = Math.min(image.width, Math.ceil((rect.x + rect.width) * scaleX))
  const maxY = Math.min(image.height, Math.ceil((rect.y + rect.height) * scaleY))
  const width = maxX - x
  const height = maxY - y
  if (width < 1 || height < 1) return null
  return { x, y, width, height }
}

function encodePng(image: CaptureImage): CaptureResult {
  if (!image || image.isEmpty()) throw new Error('preview capture was empty')
  const png = image.toPNG()
  return { dataUrl: `data:image/png;base64,${png.toString('base64')}`, bytes: png.byteLength }
}

export async function capturePreviewContents(
  guest: CaptureGuest | null | undefined,
  rect?: Partial<CaptureRect> | null,
  viewport?: Partial<CaptureViewport> | null
): Promise<CaptureResult> {
  if (!guest || guest.isDestroyed()) throw new Error('that page is no longer open')
  const image = await guest.capturePage()
  if (!image || image.isEmpty()) throw new Error('preview capture was empty')

  const crop = normalizeCaptureRect(rect)
  if (!crop) return encodePng(image)

  const size = image.getSize?.()
  const view = viewport && typeof viewport.width === 'number' && typeof viewport.height === 'number' && viewport.width > 0 && viewport.height > 0
    ? { width: viewport.width, height: viewport.height }
    : size

  if (size && view && typeof image.crop === 'function') {
    const mapped = mapViewportRectToImage(crop, view, size)
    if (mapped) {
      const cropped = image.crop(mapped)
      if (cropped && !cropped.isEmpty()) return encodePng(cropped)
    }
    return encodePng(image)
  }

  try {
    return encodePng(await guest.capturePage(crop))
  } catch {
    return encodePng(image)
  }
}
