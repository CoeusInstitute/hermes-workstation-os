import type { FilePreviewData } from '../../shared/fileObservation'

const MAX_CACHE_ENTRIES = 24
const cache = new Map<string, FilePreviewData>()
const keyOf = (path: string): string => path.replace(/\\/g, '/').toLowerCase()

/** Small bounded RAM LRU cache shared between SessionFilesPanel and HoverPreview so re-hovering answers instantaneously. */
export function getCachedPreview(path: string): FilePreviewData | undefined {
  const key = keyOf(path)
  const hit = cache.get(key)
  if (!hit) return undefined
  cache.delete(key)
  cache.set(key, hit)
  return hit
}

export function rememberPreview(path: string, data: FilePreviewData): void {
  const key = keyOf(path)
  cache.delete(key)
  cache.set(key, data)
  if (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest) cache.delete(oldest)
  }
}

export function invalidatePreview(path: string): void {
  cache.delete(keyOf(path))
}

export function clearPreviewCache(): void {
  cache.clear()
}
