// Shared Stream Deck bridge contract (loopback WebSocket protocol).
// Only status metadata crosses the socket (never chat text, secrets or subagent goals).

export const STREAMDECK_COMMANDS = ['dictate', 'stop', 'send', 'newchat'] as const
export type StreamDeckCommand = (typeof STREAMDECK_COMMANDS)[number]
export const isStreamDeckCommand = (cmd: unknown): cmd is StreamDeckCommand =>
  typeof cmd === 'string' && (STREAMDECK_COMMANDS as readonly string[]).includes(cmd)

export type StreamDeckPhase =
  | 'idle'
  | 'waiting'
  | 'thinking'
  | 'tool'
  | 'writing'
  | 'formatting'
  | 'compressing'
  | 'retrying'
  | 'adjusting'
  | 'resuming'
  | 'verifying'
  | 'sampling'
  | 'merging'
  | 'expanding'

export interface StreamDeckSub {
  id: string
  n: number
  tool: string | null
  status: string
}

export interface StreamDeckUsage {
  context_percent?: number
  context_used?: number
  context_max?: number
  cost_usd?: number
  calls?: number
  avg_tps?: number
  cache_hit_pct?: number
  compressions?: number
}

export interface StreamDeckState {
  sessionId: string | null
  storedId: string | null
  profile: string | null
  busy: boolean
  phase: StreamDeckPhase
  tool: { name: string } | null
  dictation: 'idle' | 'recording' | 'transcribing'
  usage: StreamDeckUsage | null
  approval: boolean
  subagents: StreamDeckSub[]
  todo: { done: number; total: number } | null
  model: string | null
  effort: string | null
}

export interface StreamDeckAck {
  ok: boolean
  reason?: string
}

export interface StreamDeckStatus {
  connected: boolean
  configured: boolean
}

export interface StreamDeckPort {
  sendState(state: StreamDeckState): void
  onCommand(handler: (cmd: StreamDeckCommand) => Promise<StreamDeckAck>): () => void
  status(): Promise<StreamDeckStatus>
  onStatus(listener: (status: StreamDeckStatus) => void): () => void
}
