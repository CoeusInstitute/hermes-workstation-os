/**
 * Pure favicon URL validation and selection shared between main (`src/main/favicons.ts`)
 * and `BrowserTab` (`page-favicon-updated`). Keeps CSP strict (`hw-file://favicon/<key>`)
 * with zero remote `<img>` loads in the renderer.
 */

export const MAX_FAVICON_DATA_BYTES = 64 * 1024
export const MAX_FAVICON_FETCH_BYTES = 256 * 1024

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml)(?:;charset=[^;,]+)?(?:;base64)?,/i

/** Hosts that mean this computer, as `URL` writes them (127.1 and 0x7f.1 become 127.0.0.1). */
const THIS_COMPUTER_RE = /^(?:(?:.+\.)?localhost\.?|127(?:\.\d+){3}|0\.0\.0\.0|\[::1?\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]+\])$/i

export function isAllowedFaviconUrl(raw: string, pageUrl?: string | null): boolean {
  const url = String(raw ?? '').trim()
  if (!url || url.length > 100_000) return false
  if (SAFE_DATA_IMAGE_RE.test(url)) return url.length <= MAX_FAVICON_DATA_BYTES
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
    if (!THIS_COMPUTER_RE.test(parsed.hostname)) return parsed.protocol === 'https:'
    // An address on this computer is allowed only for a page that is itself on that same origin.
    if (!pageUrl) return false
    try { return new URL(pageUrl).origin === parsed.origin } catch { return false }
  } catch {
    return false
  }
}

/** Picks the cleanest small tab favicon from Chromium's `page-favicon-updated` list (prefers standard favicons over large apple-touch icons). */
export function pickBestFavicon(favicons: readonly string[] | null | undefined, pageUrl?: string | null): string | null {
  if (!Array.isArray(favicons) || favicons.length === 0) return null
  const valid = favicons.filter(f => typeof f === 'string' && isAllowedFaviconUrl(f, pageUrl))
  if (valid.length === 0) return null
  const scored = valid.map((url, idx) => {
    const low = url.toLowerCase()
    let score = 0
    if (/apple-touch-icon|mask-icon|ms-icon|android-chrome-512|512x512|192x192/.test(low)) score -= 20
    if (/\.(?:svg|png|ico)(?:[?#]|$)/.test(low)) score += 10
    if (/32x32|16x16|favicon/.test(low)) score += 5
    return { url, score, idx }
  })
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx)
  return scored[0].url
}

/** The address a tab may keep across a restart: a remote or loopback one of reasonable length, never an inline `data:` image. */
export const persistableFavicon = (url: unknown, pageUrl?: string | null): string | undefined =>
  typeof url === 'string' && url.length <= 2048 && !/^data:/i.test(url.trim()) && isAllowedFaviconUrl(url, pageUrl) ? url : undefined

export const MAX_KNOWN_HOSTS = 300

/** `map` with `host` set to `favicon` as the newest entry (an object keeps insertion order), the oldest dropped past MAX_KNOWN_HOSTS. */
export function rememberHostFavicon(map: Readonly<Record<string, string>>, host: string, favicon: string): Record<string, string> {
  const url = persistableFavicon(favicon)
  if (!host || !url || map[host] === url && Object.keys(map).at(-1) === host) return map
  const { [host]: _old, ...rest } = map
  return Object.fromEntries(Object.entries({ ...rest, [host]: url }).slice(-MAX_KNOWN_HOSTS))
}
