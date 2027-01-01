import type { TurnState } from './reduceTurn'
import { toolText } from './toolLines'
import { thoughtNow } from './transcriptLogic'

/** What Hermes is doing at this moment of the running turn, as one line: the kind of work, its name in words, and what it
 *  is about. `key` changes when the moment changes (another tool, the next thought), which is what restarts its clock. */
export interface Now {
  kind: 'prompt' | 'tool' | 'thinking' | 'writing' | 'preparing' | 'retrying' | 'waiting'
  label: string
  subject: string
  /** The running tool's name, for its icon. */
  tool?: string
  key: string
}

/** Read in the order that matters to the reader: a question for the user first, then work that runs, then what the model is
 *  doing between actions. Null when no turn runs. */
export function nowOf(turn: TurnState): Now | null {
  if (!turn.busy && !turn.prompt && !turn.connection) return null
  if (turn.prompt) {
    const p = turn.prompt
    const subject = p.kind === 'approval' ? p.description || p.command || 'An action needs your approval'
      : p.kind === 'server_prompt' ? 'Hermes asks for something only you can enter'
        : p.question || p.questions?.[0]?.question || 'Hermes has a question'
    return { kind: 'prompt', label: 'Waiting for you', subject, key: `prompt:${p.promptId}` }
  }
  if (turn.connection) {
    const names = turn.connection.targets.map(t => t.display || t.name).filter(Boolean).join(', ')
    return { kind: 'prompt', label: 'Waiting for you', subject: names ? `Connect ${names}` : 'Connect an app or MCP server', key: `conn:${turn.connection.opId}` }
  }
  const running = turn.tools.filter(t => t.status === 'running')
  if (running.length) {
    const tool = running[running.length - 1]
    return { kind: 'tool', label: running.length > 1 ? `Running ${running.length} actions` : 'Running', subject: toolText(tool), tool: tool.name, key: `tool:${tool.id}` }
  }
  const at = turn.steps.length
  const last = turn.steps[at - 1]
  // Only while the wait line itself speaks of it: the reducer keeps the phase until the next token, also over an ordinary wait line that came since.
  if (turn.phase === 'retrying' && /reconnect|retry/i.test(turn.wait)) return { kind: 'retrying', label: 'Reconnecting', subject: turn.wait.trim(), key: 'retrying' }
  // The model is writing the next action's input (a long file, a long command): nothing streams, but it is not waiting.
  if (turn.phase === 'formatting') return { kind: 'preparing', label: 'Preparing an action', subject: '', key: `prepare:${at}` }
  if (last?.kind === 'thought' && turn.phase === 'thinking') return { kind: 'thinking', label: 'Thinking', subject: thoughtNow(last.text), key: `thought:${at}` }
  if (last?.kind === 'text' && turn.phase === 'writing') return { kind: 'writing', label: 'Writing the reply', subject: '', key: `text:${at}` }
  // A thinking block is open and no text of it has come. Keyed as the thought it becomes, so the clock runs on.
  if (turn.phase === 'thinking' && turn.opened === at) return { kind: 'thinking', label: 'Thinking', subject: '', key: `thought:${at + 1}` }
  // A turn joined while it runs has shown nothing yet (no step, no wait line): it is at work, at what is not known.
  const label = turn.phase === 'expanding' ? 'Starting sub-agents' : at === 0 && !turn.wait.trim() ? 'Working' : 'Waiting for the model'
  return { kind: 'waiting', label, subject: turn.wait.trim(), key: `wait:${at}` }
}
