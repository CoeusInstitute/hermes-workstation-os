/**
 * Shared Ops Pulse single-flight TTL cache & efficiency telemetry hub (rev 101).
 *
 * Eliminates redundant SQLite reads, repeated gateway probes, duplicate plugin scans, and overlapping
 * policy checks across Status Bar, Backend panel, Model Lab, and 3D Globe. Purely lazy on-demand:
 * runs zero background polling loops when idle, coalesces concurrent callers into one promise,
 * guards against stale post-invalidation overwrites via monotonic per-slot generations,
 * and exposes live cache efficiency + voice/policy/gateway health diagnostics.
 */

export interface PulseEntryMeta {
  key: string
  fetchedAt: number
  ttlMs: number
  durationMs: number
  hits: number
  misses: number
  lastError?: string
}

export interface OpsPulseVoiceHealth {
  provider?: string
  lastWarmMs?: number
  lastTranscribeMs?: number
  ok?: boolean
  slowCpuFallback?: boolean
  updatedAt?: number
  error?: string
}

export interface OpsPulseSnapshot {
  updatedAt: number
  totalHits: number
  totalMisses: number
  coalesced: number
  hitRatePct: number
  entries: PulseEntryMeta[]
  voice: OpsPulseVoiceHealth | null
}

interface CacheSlot<T = unknown> {
  value: T | undefined
  fetchedAt: number
  ttlMs: number
  durationMs: number
  hits: number
  misses: number
  gen: number
  lastError?: string
  inFlight?: Promise<T>
}

const MAX_SLOTS = 64

export class OpsPulseHub {
  private readonly slots = new Map<string, CacheSlot>()
  private coalesced = 0
  private voiceHealth: OpsPulseVoiceHealth | null = null
  private sttModel = ''

  private pruneIdle(): void {
    if (this.slots.size < MAX_SLOTS) return
    let oldestKey: string | null = null
    let oldestAt = Infinity
    for (const [k, s] of this.slots) {
      if (s.inFlight) continue
      if (s.fetchedAt < oldestAt) { oldestAt = s.fetchedAt; oldestKey = k }
    }
    if (oldestKey) this.slots.delete(oldestKey)
  }

  /** Reads `key` from cache while within `ttlMs`, coalescing concurrent callers into one flight. */
  async read<T>(
    key: string,
    ttlMs: number,
    loader: () => Promise<T>,
    force = false,
    shouldCache?: (value: T) => boolean
  ): Promise<T> {
    const now = Date.now()
    let slot = this.slots.get(key) as CacheSlot<T> | undefined
    if (!force && slot && slot.fetchedAt > 0 && now - slot.fetchedAt < ttlMs && slot.value !== undefined) {
      slot.hits += 1
      return slot.value
    }
    if (!force && slot?.inFlight) {
      this.coalesced += 1
      return slot.inFlight.then(val => {
        slot!.hits += 1
        return val
      })
    }
    if (!slot) {
      this.pruneIdle()
      slot = { value: undefined, fetchedAt: 0, ttlMs, durationMs: 0, hits: 0, misses: 0, gen: 0 }
      this.slots.set(key, slot)
    }
    slot.gen += 1
    const myGen = slot.gen
    slot.ttlMs = ttlMs
    slot.misses += 1
    const started = Date.now()
    const flight = loader()
      .then(value => {
        if (slot!.gen === myGen) {
          slot!.durationMs = Date.now() - started
          slot!.lastError = undefined
          if (!shouldCache || shouldCache(value)) {
            slot!.value = value
            slot!.fetchedAt = Date.now()
          } else {
            slot!.value = undefined
            slot!.fetchedAt = 0
          }
        }
        return value
      })
      .catch(err => {
        if (slot!.gen === myGen) {
          slot!.durationMs = Date.now() - started
          slot!.lastError = String((err as Error)?.message ?? err)
        }
        throw err
      })
      .finally(() => {
        if (slot!.inFlight === flight) slot!.inFlight = undefined
      })
    slot.inFlight = flight
    return flight
  }

  /** Invalidates one exact key, a prefix (`plugins:`), or every slot when omitted, fencing any stale in-flight promises. */
  invalidate(prefix?: string): void {
    const clearSlot = (slot: CacheSlot) => {
      slot.gen += 1
      slot.fetchedAt = 0
      slot.value = undefined
      slot.inFlight = undefined
    }
    if (!prefix) {
      for (const slot of this.slots.values()) clearSlot(slot)
      return
    }
    for (const [key, slot] of this.slots) {
      if (key === prefix || key.startsWith(prefix)) clearSlot(slot)
    }
  }

  /** The local speech model Hermes reports (`stt.local.model`), so a TinyASR install is not judged as a GPU Whisper one. */
  setSttModel(model: string): void {
    this.sttModel = model.trim()
  }

  recordVoice(patch: Partial<OpsPulseVoiceHealth>): void {
    const prev = this.voiceHealth ?? {}
    const clean: Partial<OpsPulseVoiceHealth> = {}
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) (clean as Record<string, unknown>)[k] = v
    }
    const next: OpsPulseVoiceHealth = { ...prev, ...clean, updatedAt: Date.now() }
    if (clean.ok === true && !('error' in clean)) next.error = undefined
    const ms = next.lastTranscribeMs
    // Local Whisper on an RTX GPU answers short commands in ~120-250 ms; TinyASR is a CPU subprocess and takes longer.
    if (typeof ms === 'number' && Number.isFinite(ms)) {
      next.slowCpuFallback = ms >= (/tinyasr/i.test(this.sttModel) ? 3000 : 550) && (!next.provider || /local|whisper/i.test(next.provider))
    }
    this.voiceHealth = next
  }

  snapshot(): OpsPulseSnapshot {
    let totalHits = 0
    let totalMisses = 0
    const entries: PulseEntryMeta[] = []
    for (const [key, slot] of this.slots) {
      totalHits += slot.hits
      totalMisses += slot.misses
      entries.push({
        key,
        fetchedAt: slot.fetchedAt,
        ttlMs: slot.ttlMs,
        durationMs: slot.durationMs,
        hits: slot.hits,
        misses: slot.misses,
        ...(slot.lastError ? { lastError: slot.lastError } : {})
      })
    }
    entries.sort((a, b) => a.key.localeCompare(b.key))
    const total = totalHits + totalMisses
    return {
      updatedAt: Date.now(),
      totalHits,
      totalMisses,
      coalesced: this.coalesced,
      hitRatePct: total > 0 ? Math.round((totalHits / total) * 100) : 0,
      entries,
      voice: this.voiceHealth
    }
  }
}

export const opsPulse = new OpsPulseHub()
