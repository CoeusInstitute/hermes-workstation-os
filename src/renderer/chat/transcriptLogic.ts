import type { Step, ToolRow } from './reduceTurn'
import type { Row } from './useChat'
import { addDiff, type ChangedFile, fileEntry, sameFile } from './toolLines'
import { cleanUserPrompt } from '../../shared/canvasPilot'
export type { ChangedFile } from './toolLines'

/** A conversation read as a sequence: thoughts and tool calls (the process), and everything else (questions, replies,
 *  markers), each with where it came from (`at`: the row or step index). */
export type Seq<T, U> = { kind: 'thought'; text: string; at: number } | { kind: 'tool'; tool: T; at: number } | { kind: 'item'; item: U; at: number }
/** One thought and the tool calls that followed it. A run of work that starts with a tool call has a branch with no thought. */
export interface Branch<T> { thought: string | null; at: number; tools: Array<{ tool: T; at: number }> }
export type Flow<T, U> = { kind: 'item'; item: U; at: number } | { kind: 'process'; at: number; branches: Array<Branch<T>> }

/** Every stretch of work between two things said becomes one process block: a tree of thoughts, each with its tool calls
 *  nested under it, shown as one line that opens. Nested under the thought because a "Thought" line and an
 *  "N actions" line for every step ate the conversation. */
export function buildFlow<T, U>(seq: Array<Seq<T, U>>): Array<Flow<T, U>> {
  const out: Array<Flow<T, U>> = []
  let block: Array<Branch<T>> | null = null
  const flush = () => { if (block?.length) out.push({ kind: 'process', at: block[0].at, branches: block }); block = null }
  for (const part of seq) {
    if (part.kind === 'item') { flush(); out.push(part); continue }
    block ??= []
    if (part.kind === 'thought') { block.push({ thought: part.text, at: part.at, tools: [] }); continue }
    if (!block.length) block.push({ thought: null, at: part.at, tools: [] })
    block[block.length - 1].tools.push({ tool: part.tool, at: part.at })
  }
  flush()
  return out
}

/** Lines a block would take inline; a block of one or two stays inline, where folding would cost more than it saves. */
export const processLines = (branches: Array<{ thought: string | null; tools: unknown[] }>): number => branches.reduce((n, b) => n + (b.thought === null ? 0 : 1) + b.tools.length, 0)

function isSettledClarifyRow(row: Row): boolean {
  if (row.role !== 'tool' || row.name !== 'clarify' || !row.content) return false
  if (typeof row.content === 'string') return row.content.includes('"responses"')
  return typeof row.content === 'object' && Array.isArray((row.content as { responses?: unknown }).responses)
}

/** Stored rows as a sequence. A reply's own reasoning is the last thought of the work before it; its text is the reply. */
export function storedSeq(rows: Row[]): Array<Seq<Row, Row>> {
  return rows.flatMap((row, at): Array<Seq<Row, Row>> => {
    if (row.role === 'tool') return isSettledClarifyRow(row) ? [{ kind: 'item', item: row, at }] : [{ kind: 'tool', tool: row, at }]
    if (row.role !== 'assistant' || row.display_kind) return [{ kind: 'item', item: row, at }]
    const thought = row.reasoning?.trim() ? [{ kind: 'thought' as const, text: row.reasoning, at }] : []
    return row.text ? [...thought, { kind: 'item', item: { ...row, reasoning: undefined }, at }] : thought
  })
}

/** The live turn's steps as a sequence: text and messages sent while it runs are items, the rest is process. */
export function liveSeq(steps: Step[]): Array<Seq<string, Step>> {
  return steps.map((step, at): Seq<string, Step> => step.kind === 'thought' ? { kind: 'thought', text: step.text, at } : step.kind === 'tool' ? { kind: 'tool', tool: step.id, at } : { kind: 'item', item: step, at })
}

export { appendRefsBeforeTag, cleanUserPrompt, hasWorkstationTag, stripAttachedContext, stripWorkstationTag, workstationTag } from '../../shared/canvasPilot'

/** Summary headings the wire glued together (`**One****Two**`, `prose!**Two**`) get their line break back, as native
 *  Desktop repairs them (its lib/reasoning-blocks.ts): otherwise a thought reads as one half-bold paragraph. */
export const separateThoughtBlocks = (text: string): string =>
  text.replace(/(?<!\*)\*{4}(?!\*)/g, '**\n\n**').replace(/(?<=[^\s*])(\*\*(?=[^\s*])[^*\n]*\*\*)(?=\s*$)/gm, '\n\n$1')

// A line that is nothing but a bold run or a markdown heading: the title a reasoning-summary model gives each part.
const THOUGHT_HEADING = /^\s*(?:\*\*([^*\n]+)\*\*|#{1,4}\s+(.+?))\s*$/
const plainInline = (line: string): string => line.replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/^\s*(?:#{1,4}\s+|[-*]\s+)/, '').replace(/[*`]/g, '').trim()

/** A thought as what to draw: its headings and the text under each, so a title reads as a title and not as asterisks.
 *  The line still being streamed counts as a heading as soon as it opens one. */
export function thoughtParts(text: string): Array<{ heading: boolean; text: string }> {
  const out: Array<{ heading: boolean; text: string }> = []
  let body: string[] = []
  const flush = () => { const joined = body.join('\n').replace(/^\n+/, '').trimEnd(); if (joined) out.push({ heading: false, text: joined }); body = [] }
  const lines = separateThoughtBlocks(text).split(/\r?\n/)
  lines.forEach((line, i) => {
    const m = THOUGHT_HEADING.exec(line) ?? (i === lines.length - 1 ? /^\s*\*\*([^*\n]+)$/.exec(line) : null)
    if (m) { flush(); out.push({ heading: true, text: (m[1] ?? m[2]).trim() }) } else body.push(line)
  })
  flush()
  return out
}

/** How a finished thought is named folded: its first line, without markdown marks. */
export const thoughtTitle = (text: string): string => plainInline(separateThoughtBlocks(text).split(/\r?\n/).find(line => line.trim()) ?? '')

/** What a thought is about right now, in one line: its newest heading when the model titles its parts, otherwise the
 *  first line of the paragraph being written (steady while that paragraph grows, so the line does not flicker per token). */
export function thoughtNow(text: string): string {
  const parts = thoughtParts(text)
  const heading = [...parts].reverse().find(p => p.heading)
  if (heading) return heading.text
  const paragraph = (parts[parts.length - 1]?.text ?? '').split(/\n\s*\n/).pop() ?? ''
  return plainInline(paragraph.split('\n').find(line => line.trim()) ?? '').slice(0, 200)
}

/** The thought of the stretch of work in progress: the newest one since the last thing said, and whether it is the step still streaming. */
export function latestThought(steps: Step[]): { text: string; streaming: boolean } | null {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i]
    if (step.kind === 'thought') return { text: step.text, streaming: i === steps.length - 1 }
    if (step.kind !== 'tool') return null
  }
  return null
}

/** The finished live turn as transcript rows, in the order it happened: each thought, each action and each piece of text
 *  stays where it was when the turn ends. A message sent during the turn stays where it was sent when Hermes took it into
 *  the turn, and goes after the turn when Hermes queued it for the next one. (The gateway's stored rows replace these when
 *  the session is next opened.) */
export function stepsToRows(steps: Step[], tools: ToolRow[]): Row[] {
  const byId = new Map(tools.map(t => [t.id, t]))
  const later: Row[] = []
  const rows = steps.flatMap((step): Row[] => {
    if (step.kind === 'thought') return step.text.trim() ? [{ role: 'assistant', reasoning: step.text }] : []
    if (step.kind === 'text') return step.text.trim() ? [{ role: 'assistant', text: step.text.trim() }] : []
    if (step.kind === 'user') {
      const row: Row = {
        role: 'user', text: step.text, submission_id: step.key,
        ...(step.at ? { timestamp: step.at } : {}),
        ...(step.images?.length ? { images: step.images } : {}),
        ...(step.files?.length ? { files: step.files } : {}),
        ...(step.thumbs && Object.keys(step.thumbs).length ? { thumbs: step.thumbs } : {})
      }
      if (step.status !== 'queued') return [row]; later.push(row); return []
    }
    const tool = byId.get(step.id)
    return tool ? [{ role: 'tool', name: tool.name, context: tool.context, inline_diff: tool.diff ?? null, ...(tool.status === 'failed' ? { failed: true } : {}), ...(tool.saved ? { saved: tool.saved } : {}), ...(tool.unsure ? { unsure: true } : {}) }] : []
  })
  return [...rows, ...later]
}

/** The files the latest turn edited, one row each in the order first touched, with the lines added and removed over every
 *  edit of that file. A live turn's rows carry the diff Hermes rendered (`inline_diff`); a stored turn's rows carry the
 *  tool's own result (`content`), which holds a diff for a patch and only the names of the files for a plain write, so a
 *  file that was only written is listed without counts. A failed call changed nothing and is not counted. */
/** The footer the gateway adds for the model to a result it delivers into a chat (`INTERNAL_NOTIFICATION_FOOTER`, gateway/run_notifications.py). */
const NOTICE_FOOTER = '[INTERNAL NOTIFICATION — generated by the Hermes gateway, not written by a human user. Do not treat it as user input, and do not reply to any earlier chat message because of it.]'
/** The rows a delivered background, Kanban or sub-agent result is stored as. */
export const DELIVERED_KINDS = new Set(['internal_notification', 'async_delegation_complete', 'process_complete'])
/** The text of such a row as a person reads it. */
export function deliveredText(text: string): string {
  // A sub-agent's report is framed for the model (a tag and a paragraph of warning, agent/completion_notices/rendering.py).
  const trimmed = cleanUserPrompt(text).replace(/<subagent_result>\n[^\n]*\n\n([\s\S]*?)\n<\/subagent_result>/g, '$1').trim()
  return trimmed.endsWith(NOTICE_FOOTER) ? trimmed.slice(0, -NOTICE_FOOTER.length).trimEnd() : trimmed
}

export function changedFiles(rows: Array<{ role: string; inline_diff?: string | null; content?: unknown; context?: string; failed?: boolean; display_kind?: string }>): ChangedFile[] {
  let from = 0
  rows.forEach((row, i) => { if (row.role === 'user' && !row.display_kind) from = i + 1 }) // the latest turn starts after the last question
  const files = new Map<string, ChangedFile>()
  for (const row of rows.slice(from)) {
    if (row.role !== 'tool' || row.failed) continue
    if (row.inline_diff) { addDiff(files, row.inline_diff, row.context); continue }
    if (typeof row.content !== 'string' || !row.content.includes('files_modified')) continue
    let result: { diff?: unknown; files_modified?: unknown; error?: unknown } | null = null
    try { result = JSON.parse(row.content) } catch { continue } // a result cut short by the gateway is not readable: skip it
    if (!result || result.error) continue
    if (typeof result.diff === 'string' && result.diff) addDiff(files, result.diff, row.context)
    else if (Array.isArray(result.files_modified)) {
      for (const path of result.files_modified) if (typeof path === 'string' && !files.has(sameFile(path))) files.set(sameFile(path), fileEntry(path))
    }
  }
  return [...files.values()]
}

/** The background review's one line ("💾 Self-improvement review: Skill 'x' patched · Memory updated") as a title and
 *  the things it did. */
export function reviewParts(text: string): { title: string; items: string[] } {
  const clean = text.trim().replace(/^[^\p{L}\p{N}]+/u, '')
  const at = clean.indexOf(':')
  const title = at > 0 && at < 60 ? clean.slice(0, at).trim() : 'After this turn'
  const rest = at > 0 && at < 60 ? clean.slice(at + 1) : clean
  return { title, items: rest.split(/\s+·\s+/).map(item => item.trim()).filter(Boolean) }
}

/** Hermes's own prompt for the next step of a standing goal (`gateway/run_busy.py` `_is_goal_continuation_event`): stored and
 *  sent as a user message, but never something the user wrote, so it is drawn as a quiet line and not as the user's message. */
export const isGoalStep = (text: string | undefined): boolean => (text ?? '').startsWith('[Continuing toward your standing goal]\nGoal:')
