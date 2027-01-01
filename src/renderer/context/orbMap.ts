import type { Phase, TurnState } from '../chat/reduceTurn'

// Shared phase-to-orb mapping so the window and optional Stream Deck bridge stay aligned.
// First match wins, so specific names sit above the broad patterns they would also hit.
const TOOL_ORBS: Array<[RegExp, string]> = [
  [/wolfram/i, 'popcorn'],
  [/web_search|search_web|jev_search|research/i, 'band'],
  [/^mcp_|^connectors__|^tool_call$/i, 'tide'],
  [/browser|computer_use/i, 'spot'],
  [/web_extract|fetch|http|url|rss/i, 'rain'],
  [/image_generate|video_generate|generate_image/i, 'burst'],
  [/vision|image|video/i, 'terminator'],
  [/delegate|subagent|kanban/i, 'nested'],
  [/^todo|tool_search|tool_describe/i, 'grid'],
  [/terminal|execute_code|process|shell|python/i, 'popcorn'],
  [/write_file|patch|skill_manage|edit/i, 'ratchet'],
  [/read_file|search_files|skill_view|skills_list|session_search|honcho|memory/i, 'nest']
]
export const toolOrb = (name?: string | null): string => TOOL_ORBS.find(([re]) => re.test(name ?? ''))?.[1] ?? 'vortex'

const PHASE_ORBS: Partial<Record<Phase, string>> = {
  retrying: 'bounce', expanding: 'arms', formatting: 'crystal', thinking: 'converge', writing: 'wave', waiting: 'breathe'
}

// Loop id -> the word shown beside the orb (the loop's own label in Thinking-Orbs, without the dots).
export const ORB_WORD: Record<string, string> = {
  breathe: 'Thinking', vortex: 'Working', band: 'Searching', popcorn: 'Computing', converge: 'Reasoning', nest: 'Reading',
  terminator: 'Scanning', spot: 'Tracking', noise: 'Ready', nested: 'Processing', burst: 'Generating',
  wave: 'Streaming', grid: 'Mapping', tide: 'Syncing', ratchet: 'Refining', funnel: 'Approve', rain: 'Fetching',
  arms: 'Expanding', crystal: 'Formatting', bounce: 'Retrying', twinkle: 'Answer'
}

export interface OrbPlan { loop: string; speed: number; opacity: number; word: string; alert: boolean }

export function orbFor(turn: TurnState, jobs = 0): OrbPlan {
  if (turn.prompt?.kind === 'approval') return { loop: 'funnel', speed: 1, opacity: 1, word: 'Approve', alert: true }
  if (turn.prompt?.kind === 'clarify' || turn.prompt?.kind === 'clarify_batch' || turn.prompt?.kind === 'server_prompt') return { loop: 'twinkle', speed: 1, opacity: 1, word: 'Answer', alert: true }
  if (turn.connection) return { loop: 'funnel', speed: 1, opacity: 1, word: 'Connect', alert: true }
  if (!turn.busy) {
    // A background process still runs: the conversation is not just waiting for the user.
    if (jobs > 0) return { loop: 'popcorn', speed: 0.7, opacity: 1, word: 'Running', alert: false }
    if (turn.reviewing) return { loop: 'ratchet', speed: 0.7, opacity: 1, word: 'Ready', alert: false }
    return { loop: 'noise', speed: 0.3, opacity: 1, word: 'Ready', alert: false } // slow idle drift, as on the deck
  }
  const running = turn.tools.find(t => t.status === 'running')
  const loop = turn.phase === 'tool' ? toolOrb(running?.name) : PHASE_ORBS[turn.phase] ?? 'breathe'
  // While the model is thinking, the word is the harness's own verb ("mulling"), so it matches the wait line Hermes prints everywhere else.
  const own = (turn.phase === 'waiting' || turn.phase === 'thinking') && turn.verb
  return { loop, speed: 1, opacity: 1, word: own || (ORB_WORD[loop] ?? 'Working'), alert: false }
}
