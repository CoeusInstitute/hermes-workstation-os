import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { GEdge, GNode } from '../../shared/graph-types'
import { hermesHome } from '../attach'

const BASE = 'https://api.honcho.dev'
const PAGES = 4 // 4 x 50 = the 200 newest conclusions; Honcho holds thousands and the globe needs the recent picture, not all of it
const CACHE_MS = 10 * 60_000
const FAIL_MS = 60_000 // a 401, a 500 or an unreachable host is asked again soon, not after ten minutes

let cache: { at: number; ttl: number; value: { nodes: GNode[]; edges: GEdge[] } } | null = null
let inflight: Promise<{ nodes: GNode[]; edges: GEdge[] }> | null = null

// A quoted value ends at its closing quote; an unquoted one at a space and a hash.
const envValue = (env: string, name: string) => {
  const raw = new RegExp(`^${name}=(.*)$`, 'm').exec(env)?.[1].trim() ?? ''
  return (/^(["'])(.*?)\1/.exec(raw)?.[2] ?? raw.replace(/\s+#.*$/, '')).trim()
}

// Honcho is the one place the shell reads a credential. It stays in main: never logged, never sent to the window.
async function credentials(): Promise<{ key: string; base: string; workspace: string; peer: string } | null> {
  try {
    const home = hermesHome()
    const env = await readFile(join(home, '.env'), 'utf8')
    const key = envValue(env, 'HONCHO_API_KEY')
    // A self-hosted Honcho (the variables Hermes and the Honcho SDK read) needs no key; one that is not an http(s) address gets no request, never the cloud's.
    const config = JSON.parse(await readFile(join(home, 'honcho.json'), 'utf8'))
    const host = config.hosts?.hermes
    // Hermes reads its own host block before the root values, and a base address from the file as well as from the environment.
    const fromFile = [host?.baseUrl, config.baseUrl].find(v => typeof v === 'string' && v.trim())
    const custom = envValue(env, 'HONCHO_BASE_URL') || envValue(env, 'HONCHO_URL') || (fromFile ? String(fromFile).trim() : '')
    if (custom && !/^https?:\/\//i.test(custom)) return null
    const workspace = host?.workspace || config.workspace
    const peer = host?.peerName || config.peerName
    return (key || custom) && workspace && peer ? { key, base: custom ? custom.replace(/\/+$/, '') : BASE, workspace, peer } : null
  } catch {
    return null
  }
}

const title = (text: string) => { const one = text.replace(/\s+/g, ' ').trim(); return one.length > 80 ? `${one.slice(0, 79)}…` : one }

/** Honcho's picture of the user as graph nodes: the peer card facts and the newest conclusions. Read-only.
 *  Returns nothing when Honcho is not configured or unreachable: the globe then simply has no Honcho shell. */
export function fetchHonchoNodes(): Promise<{ nodes: GNode[]; edges: GEdge[] }> {
  if (cache && Date.now() - cache.at < cache.ttl) return Promise.resolve(cache.value)
  // One request at a time: a scan that stopped waiting for a slow Honcho must not start a second one under the first.
  return inflight ??= load().finally(() => { inflight = null })
}

async function load(): Promise<{ nodes: GNode[]; edges: GEdge[] }> {
  const empty = { nodes: [], edges: [] }
  const creds = await credentials()
  if (!creds) return empty
  const headers = { ...(creds.key ? { Authorization: `Bearer ${creds.key}` } : {}), 'Content-Type': 'application/json' }
  const root = `${creds.base}/v3/workspaces/${encodeURIComponent(creds.workspace)}`
  const nodes: GNode[] = []
  let failed = false
  try {
    const cardReply = await fetch(`${root}/peers/${encodeURIComponent(creds.peer)}/card`, { headers, signal: AbortSignal.timeout(8000) })
    if (!cardReply.ok) failed = true
    else {
      const body = await cardReply.json()
      const facts: unknown[] = Array.isArray(body) ? body : Array.isArray(body?.peer_card) ? body.peer_card : Array.isArray(body?.card) ? body.card : []
      facts.forEach((fact, i) => {
        if (typeof fact !== 'string') return
        // Card lines read "ATTRIBUTE: Location: ..." ; the leading word is the kind of fact.
        const kind = /^([A-Z]+):/.exec(fact)?.[1] ?? 'CARD'
        nodes.push({ id: `honcho:card:${i}`, kind: 'honcho', source: 'honcho', group: `Card ${kind.toLowerCase()}`, title: title(fact.replace(/^[A-Z]+:\s*/, '')), degree: 0 })
      })
    }
    for (let page = 1; page <= PAGES; page += 1) {
      const reply = await fetch(`${root}/conclusions/list?page=${page}&size=50`, {
        method: 'POST', headers, signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ filters: { observer_id: creds.peer, observed_id: creds.peer } })
      })
      if (!reply.ok) { failed = true; break }
      const items: any[] = (await reply.json())?.items ?? []
      for (const item of items) {
        if (typeof item?.content !== 'string' || !item.id) continue
        const mtimeMs = item.created_at ? Date.parse(item.created_at) : undefined
        nodes.push({ id: `honcho:c:${item.id}`, kind: 'honcho', source: 'honcho', group: `${item.level ?? 'explicit'} conclusions`, title: title(item.content), degree: 0, ...(Number.isFinite(mtimeMs) ? { mtimeMs } : {}) })
      }
      if (items.length < 50) break
    }
  } catch {
    const fallback = nodes.length ? { nodes, edges: [] } : empty
    cache = { at: Date.now(), ttl: FAIL_MS, value: fallback }
    return fallback
  }
  cache = { at: Date.now(), ttl: failed ? FAIL_MS : CACHE_MS, value: { nodes, edges: [] } }
  return cache.value
}
