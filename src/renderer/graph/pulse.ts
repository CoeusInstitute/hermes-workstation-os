import type { GNode } from '../../shared/graph-types'
import { sourceKey } from './view'

const DAY = 24 * 3600 * 1000

export interface DayBucket { start: number; total: number; counts: Record<string, number> }

/** How many nodes of each source changed on each of the last `days` local days, oldest first; the last bucket is today. */
export function changesByDay(nodes: GNode[], now: number, days = 14): DayBucket[] {
  const midnight = new Date(now)
  midnight.setHours(0, 0, 0, 0)
  const first = midnight.getTime() - (days - 1) * DAY
  const buckets: DayBucket[] = Array.from({ length: days }, (_, i) => ({ start: first + i * DAY, total: 0, counts: {} }))
  for (const n of nodes) {
    if (!n.mtimeMs || n.quiet || n.mtimeMs < first || n.mtimeMs > now) continue
    // Whole local days, so a daylight-saving shift cannot push a change into the wrong bar by more than its own day.
    const b = buckets[Math.min(days - 1, Math.floor((n.mtimeMs - first) / DAY))]
    const key = sourceKey(n)
    b.counts[key] = (b.counts[key] ?? 0) + 1
    b.total += 1
  }
  return buckets
}

/** The most recently changed nodes, newest first. */
export function recentChanges(nodes: GNode[], limit = 12): GNode[] {
  return nodes.filter(n => n.mtimeMs && !n.quiet && n.kind !== 'core').sort((a, b) => b.mtimeMs! - a.mtimeMs!).slice(0, limit)
}
