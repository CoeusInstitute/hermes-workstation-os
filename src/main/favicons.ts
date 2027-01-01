import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isAllowedFaviconUrl, MAX_FAVICON_FETCH_BYTES } from '../shared/favicon'

/**
 * Main-process favicon proxy for `hw-file://favicon/<key>`.
 *
 * Security invariants:
 * - Only URLs explicitly registered by the Workstation window (`favicon:register`) can be served
 *   (unknown keys answer 404 — zero arbitrary URL fetch / SSRF).
 * - Fetches through `persist:hw-browser`'s session (reusing the browser's cache and auth where needed),
 *   validates image content-type (or `.ico` binary), enforces a 256 KB cap and 5 s timeout, and serves
 *   with `Content-Security-Policy: sandbox` + `X-Content-Type-Options: nosniff` so SVG favicons cannot run script.
 * - Bounded in-memory LRU cache (`MAX_ENTRIES`) avoids repeated fetches and disk churn.
 * - The same validated bytes are kept in `<userData>/favicons/<key>.json` (rev 51), so an icon shows before its page loads, also after a
 *   restart. Memory, then disk, then network. An entry older than a week is served at once and fetched again in the background.
 *   A key on disk is served without a registration this run (it was validated when stored); an unknown key with no entry stays 404.
 */

const MAX_ENTRIES = 160
const MAX_DISK_ENTRIES = 400
const STALE_MS = 7 * 24 * 3_600_000

interface CachedFavicon {
  bytes: Uint8Array
  contentType: string
}

const registeredUrls = new Map<string, string>()
const byteCache = new Map<string, CachedFavicon>()

function touch<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > MAX_ENTRIES) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

export function faviconKeyFor(url: string): string {
  return createHash('sha256').update(url).digest('hex').slice(0, 16)
}

export function registerFaviconUrl(rawUrl: string, pageUrl?: string | null): string | null {
  const url = String(rawUrl ?? '').trim()
  if (!isAllowedFaviconUrl(url, pageUrl)) return null
  const key = faviconKeyFor(url)
  touch(registeredUrls, key, url)
  return `hw-file://favicon/${key}`
}

export function clearFaviconCache(): void {
  registeredUrls.clear()
  byteCache.clear()
  refetching.clear()
}

// The disk folder comes in from main (`<userData>/favicons`); without one the cache is memory only (tests, early start).
let diskDir: string | null = null
const refetching = new Set<string>()
export function setFaviconDir(dir: string | null): void { diskDir = dir }

const fileOf = (key: string) => join(diskDir ?? '', `${key}.json`)
const IMAGE_TYPE = /^image\/[a-z0-9.+-]+$/

/** A stored entry, or null when absent, unreadable or not what the network path would have accepted. Never throws. */
async function readDisk(key: string): Promise<{ item: CachedFavicon; stale: boolean } | null> {
  if (!diskDir) return null
  try {
    const file = fileOf(key)
    const saved = JSON.parse(await readFile(file, 'utf8')) as { type?: unknown; data?: unknown }
    if (typeof saved.type !== 'string' || !IMAGE_TYPE.test(saved.type) || typeof saved.data !== 'string') return null
    const bytes = Buffer.from(saved.data, 'base64')
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_FAVICON_FETCH_BYTES) return null
    return { item: { bytes: new Uint8Array(bytes), contentType: saved.type }, stale: Date.now() - (await stat(file)).mtimeMs > STALE_MS }
  } catch {
    return null
  }
}

/** Writes one entry (temp file, then rename) and keeps the folder to MAX_DISK_ENTRIES, dropping the oldest by modified time. Never throws. */
async function writeDisk(key: string, item: CachedFavicon): Promise<void> {
  if (!diskDir) return
  const tmp = join(diskDir, `${key}.${randomUUID().slice(0, 8)}.tmp`) // its own temp file: two tabs of one site fetching at once must not rename or remove each other's
  try {
    await mkdir(diskDir, { recursive: true })
    await writeFile(tmp, JSON.stringify({ type: item.contentType, data: Buffer.from(item.bytes).toString('base64') }))
    await rename(tmp, fileOf(key))
    const listed = await readdir(diskDir)
    // A temp file left by a crash between the write and the rename is nobody's: an hour old, it goes.
    await Promise.all(listed.filter(n => n.endsWith('.tmp')).map(n => stat(join(diskDir!, n)).then(s => (Date.now() - s.mtimeMs > 3_600_000 ? unlink(join(diskDir!, n)) : undefined)).catch(() => {})))
    const names = listed.filter(n => n.endsWith('.json'))
    if (names.length <= MAX_DISK_ENTRIES) return
    const aged = await Promise.all(names.map(async n => ({ n, t: await stat(join(diskDir!, n)).then(s => s.mtimeMs, () => 0) })))
    aged.sort((a, b) => a.t - b.t)
    await Promise.all(aged.slice(0, names.length - MAX_DISK_ENTRIES).map(({ n }) => unlink(join(diskDir!, n)).catch(() => {})))
  } catch {
    await unlink(tmp).catch(() => {})
  }
}

function decodeDataFavicon(dataUrl: string): CachedFavicon | null {
  const comma = dataUrl.indexOf(',')
  if (comma < 0) return null
  const meta = dataUrl.slice(5, comma)
  const body = dataUrl.slice(comma + 1)
  const base64 = /;base64$/i.test(meta)
  const contentType = meta.replace(/;base64$/i, '').split(';')[0].trim().toLowerCase() || 'image/png'
  if (!contentType.startsWith('image/')) return null
  try {
    const buf = base64 ? Buffer.from(body, 'base64') : Buffer.from(decodeURIComponent(body), 'utf8')
    if (buf.byteLength === 0 || buf.byteLength > MAX_FAVICON_FETCH_BYTES) return null
    return { bytes: new Uint8Array(buf), contentType }
  } catch {
    return null
  }
}

function inferImageContentType(headerType: string, sourceUrl: string): string | null {
  const clean = headerType.split(';')[0].trim().toLowerCase()
  if (clean.startsWith('image/')) return clean
  // Many servers serve `.ico` as `application/octet-stream` or `text/plain`.
  if (/\.ico(?:[?#]|$)/i.test(sourceUrl) && (!clean || clean === 'application/octet-stream' || clean === 'text/plain')) {
    return 'image/x-icon'
  }
  return null
}

function responseOf(item: CachedFavicon): Response {
  return new Response(Buffer.from(item.bytes), {
    headers: {
      'content-type': item.contentType,
      'cache-control': 'max-age=86400',
      'x-content-type-options': 'nosniff',
      'content-security-policy': 'sandbox'
    }
  })
}

export type FaviconFetcher = (url: string, init: RequestInit) => Promise<Response>

/** A request that looks at every redirect before following it: a remote icon must not lead to a service on this computer.
 *  `ses.fetch` cannot do this (it follows blindly or throws). `open` is `net.request`. */
export const checkedFetch = (open: (url: string) => Electron.ClientRequest): FaviconFetcher => (url, init) => new Promise((resolve, reject) => {
  const request = open(url)
  const fail = (why: string) => { request.abort(); reject(new Error(why)) }
  init.signal?.addEventListener('abort', () => fail('timed out'), { once: true })
  let hops = 0
  request.on('redirect', (_status, _method, to) => { if (++hops <= 5 && /^https:/i.test(to) && isAllowedFaviconUrl(to)) request.followRedirect(); else fail('redirect refused') })
  request.on('error', reject)
  request.on('response', response => {
    if (response.statusCode !== 200) { fail(`status ${response.statusCode}`); return }
    const chunks: Buffer[] = []
    let total = 0
    response.on('data', chunk => { total += chunk.byteLength; if (total > MAX_FAVICON_FETCH_BYTES) fail('too large'); else chunks.push(chunk) })
    response.on('end', () => resolve(new Response(Buffer.concat(chunks), { headers: { 'content-type': String(response.headers['content-type'] ?? '') } })))
  })
  request.end()
})

/** One network fetch with every check the image must pass; null when anything is off. */
async function fetchFavicon(sourceUrl: string, fetcher: FaviconFetcher): Promise<CachedFavicon | null> {
  try {
    const res = await fetcher(sourceUrl, {
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(5_000)
    })
    if (!res.ok) return null
    const contentType = inferImageContentType(res.headers.get('content-type') ?? '', sourceUrl)
    if (!contentType) return null
    const declared = Number(res.headers.get('content-length') ?? 0)
    if (declared > MAX_FAVICON_FETCH_BYTES) return null
    let buf: Uint8Array
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader()
      const chunks: Uint8Array[] = []
      let total = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          total += value.byteLength
          if (total > MAX_FAVICON_FETCH_BYTES) { await reader.cancel().catch(() => {}); return null }
          chunks.push(value)
        }
      } finally { reader.releaseLock() }
      buf = new Uint8Array(total)
      let offset = 0
      for (const c of chunks) { buf.set(c, offset); offset += c.byteLength }
    } else {
      buf = new Uint8Array(await res.arrayBuffer())
    }
    if (buf.byteLength === 0 || buf.byteLength > MAX_FAVICON_FETCH_BYTES) return null
    return { bytes: buf, contentType }
  } catch {
    return null
  }
}

const notFound = () => new Response('Not found', { status: 404 })

export async function faviconResponse(requestUrl: string, fetcher: FaviconFetcher): Promise<Response> {
  const key = new URL(requestUrl).pathname.replace(/^\/+/, '').trim()
  if (!/^[a-f0-9]{16}$/.test(key)) return notFound()

  const cached = byteCache.get(key)
  if (cached) {
    touch(byteCache, key, cached)
    return responseOf(cached)
  }

  const sourceUrl = registeredUrls.get(key)
  const stored = await readDisk(key)
  if (stored) {
    touch(byteCache, key, stored.item)
    // Stale while revalidate: the old icon answers now; one background fetch per key renews it (a failed one keeps the old file).
    if (stored.stale && sourceUrl && !sourceUrl.startsWith('data:') && !refetching.has(key)) {
      refetching.add(key)
      void fetchFavicon(sourceUrl, fetcher)
        .then(item => item && (touch(byteCache, key, item), writeDisk(key, item)))
        .finally(() => refetching.delete(key))
    }
    return responseOf(stored.item)
  }
  if (!sourceUrl) return notFound()

  const item = sourceUrl.startsWith('data:') ? decodeDataFavicon(sourceUrl) : await fetchFavicon(sourceUrl, fetcher)
  if (!item) return notFound()
  touch(byteCache, key, item)
  await writeDisk(key, item)
  return responseOf(item)
}
