/** Pure helpers for peer-initiated (`api_server`) sessions and peerlink control audit entries. */

export interface PeerEnvelope {
  from?: string
  kind?: string
  body: string
}

export interface PeerAuditMark {
  action: 'respond' | 'steer'
  from: string
  label: string
  ts: string
}

const PEERLINK_HEADER_RE = /^\[PEERLINK\b([^\]]*?(?:\]|$))\s*/i
const FROM_TAG_RE = /\bfrom=([A-Za-z0-9._-]+)/i
const KIND_TAG_RE = /\bkind=([A-Za-z]+)/i
const LEGACY_SENT_BY_RE = /^Sent by ([A-Za-z0-9._-]+)[.:]\s*/i
const PEERLINK_PREAMBLE_RE = /^(?:Automated (?:message|notice) from another of [^\n]{0,60}?Hermes instances[^\n]*?(?:may steer this turn\.|about it\.)\s*)+/i
const WORKSTATION_TAG_TRAIL_RE = /\s*\[workstation-ui:[\s\S]*$/

const NOISE_TITLE_PATTERNS: RegExp[] = [
  /\bliveness\s+check\b/i,
  /\bhealth[\s-]+check\b/i,
  /\bbenchmark(?:\s+ping)?\b/i,
  /\b(?:timing|latency|ping)\s+test\b/i,
  /^\s*run\s+(?:\d+\s+second\s+)?sleep\b/i,
  /^\s*ping(?:\s+check)?[:.!?\s]*$/i
]

const NOISE_OPENING_PATTERNS: RegExp[] = [
  ...NOISE_TITLE_PATTERNS,
  /^\s*harmless test\b/i
]

export function parsePeerEnvelope(text: string | null | undefined): PeerEnvelope {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (!raw) return { body: '' }

  const headerMatch = PEERLINK_HEADER_RE.exec(raw)
  if (headerMatch) {
    const header = headerMatch[1]
    const from = FROM_TAG_RE.exec(header)?.[1]
    const kind = KIND_TAG_RE.exec(header)?.[1]?.toUpperCase()
    const closed = header.endsWith(']')
    let rest = closed ? raw.slice(headerMatch[0].length).trim() : ''
    if (rest) rest = rest.replace(PEERLINK_PREAMBLE_RE, '').trim()
    return { ...(from ? { from } : {}), ...(kind ? { kind } : {}), body: rest }
  }

  const legacyMatch = LEGACY_SENT_BY_RE.exec(raw)
  if (legacyMatch) {
    const from = legacyMatch[1].toLowerCase()
    const rest = raw.slice(legacyMatch[0].length).trim()
    return { from, body: rest }
  }

  return { body: raw }
}

export function isPeerNoiseSession(input: {
  title?: string | null
  preview?: string | null
  firstMessage?: string | null
  kind?: string | null
}): boolean {
  if (input.kind?.toUpperCase() === 'PING') return true
  const env = parsePeerEnvelope(input.firstMessage ?? input.preview)
  if (env.kind === 'PING') return true
  const title = (input.title ?? '').trim()
  if (title && NOISE_TITLE_PATTERNS.some(re => re.test(title))) return true
  // Only classify by message body when the body itself is a short opening probe/ping, never when a multi-line task discusses health checks or benchmarks.
  const firstLine = env.body.split(/\r?\n/)[0]?.trim() ?? ''
  if (env.body && env.body.length <= 240 && NOISE_OPENING_PATTERNS.some(re => re.test(firstLine) || re.test(env.body))) return true
  if (!title && !env.body && input.preview && NOISE_OPENING_PATTERNS.some(re => re.test(input.preview!))) return true
  return false
}

export function peerDisplayTitle(input: {
  title?: string | null
  preview?: string | null
  firstMessage?: string | null
  peerFrom?: string | null
}): string {
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  if (title && !/^\[PEERLINK\b/i.test(title)) {
    return title
  }
  const env = parsePeerEnvelope(input.firstMessage ?? input.preview ?? title)
  const cleanBody = env.body
    .replace(WORKSTATION_TAG_TRAIL_RE, '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .find(Boolean)
  if (cleanBody) {
    const oneLine = cleanBody.replace(/\s+/g, ' ').trim()
    return oneLine.length > 72 ? `${oneLine.slice(0, 71).trimEnd()}…` : oneLine
  }
  const from = env.from ?? input.peerFrom?.trim()
  return from ? `Job from ${from}` : 'Peer job'
}

export function formatPeerAuditLabel(action: 'respond' | 'steer', from: string): string {
  const who = from.trim()
  return action === 'respond' ? `Answered by ${who}` : `Steered by ${who}`
}

export function parseControlAuditLines(jsonlText: string): Record<string, PeerAuditMark> {
  const out: Record<string, PeerAuditMark> = {}
  if (!jsonlText) return out
  for (const rawLine of jsonlText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    let entry: Record<string, unknown>
    try {
      const parsed = JSON.parse(line)
      if (!parsed || typeof parsed !== 'object') continue
      entry = parsed as Record<string, unknown>
    } catch {
      continue
    }
    const sid = typeof entry.session_id === 'string' ? entry.session_id.trim() : ''
    const action = entry.action === 'respond' || entry.action === 'steer' ? entry.action : null
    const from = typeof entry.from === 'string' ? entry.from.trim() : ''
    const result = typeof entry.result === 'string' ? entry.result.trim() : ''
    const ts = typeof entry.ts === 'string' ? entry.ts.trim() : ''
    if (!sid || !action || !from || result === 'refused') continue
    out[sid] = {
      action,
      from,
      label: formatPeerAuditLabel(action, from),
      ts
    }
  }
  return out
}
