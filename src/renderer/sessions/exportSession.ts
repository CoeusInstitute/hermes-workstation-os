import { cleanUserPrompt } from '../chat/transcriptLogic'
import type { Row } from '../chat/useChat'
import type { SessionRow } from './groupSessions'

/** The whole conversation, not just the page on screen: the transcript pages backwards with a cursor. `complete` is false
 *  when a very long one was cut off at the page limit (the oldest messages are then missing). */
export async function wholeTranscript(sessionId: string, pages = 50): Promise<{ rows: Row[]; complete: boolean }> {
  const rows: Row[] = []
  let cursor: string | null = null
  for (let page = 0; page < pages; page += 1) {
    const got: { rows: Row[]; next_cursor?: string | null } = await window.gw.request<{ rows: Row[]; next_cursor?: string | null }>('session.transcript', { session_id: sessionId, limit: 200, order: 'latest', ...(cursor ? { cursor } : {}) })
    rows.unshift(...got.rows)
    cursor = got.next_cursor ?? null
    if (!cursor) break
  }
  return { rows, complete: !cursor }
}

/** The rows in which someone says something: questions and answers, without tool calls and the gateway's own markers. */
export const spoken = (rows: Row[]): Row[] => rows.filter(r => r.text && !r.display_kind && (r.role === 'user' || r.role === 'assistant'))

/** What was said, as Markdown (strips Workstation surface tags and gateway attached-context blocks from user messages). */
export const toMarkdown = (rows: Row[]): string => spoken(rows).map(r => `**${r.role === 'user' ? 'You' : 'Hermes'}**\n\n${r.role === 'user' ? cleanUserPrompt(r.text) : r.text}`).join('\n\n---\n\n')

/** The rows as they are exported: the prompt tag the window added and gateway attached-context expansion are never part of what the user wrote. */
export const untagged = (rows: Row[]): Row[] => rows.map(r => (r.role === 'user' && typeof r.text === 'string' ? { ...r, text: cleanUserPrompt(r.text) } : r))

export const exportName = (row: Pick<SessionRow, 'session_id' | 'title'>): string => {
  const part = (value: string, max: number) => value.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max)
  return `${part(row.title ?? '', 48) || 'session'}-${part(row.session_id.replace(/^local-/, ''), 8) || 'export'}`
}

/** Saves a conversation to a file the user chooses: Markdown to read, or JSON with every row (tool calls included), the
 *  shape native Desktop exports. Returns where it was saved, or null when the dialog was cancelled. */
export async function exportSession(row: SessionRow): Promise<string | null> {
  const { rows, complete } = await wholeTranscript(row.session_id)
  if (!rows.length) throw new Error('this session has nothing to export yet')
  const json = JSON.stringify({ exported_at: new Date().toISOString(), session_id: row.session_id, title: row.title ?? null, model: row.model ?? null, complete, message_count: rows.length, messages: untagged(rows) }, null, 2)
  return window.files.saveText(`${exportName(row)}.md`, { md: `# ${row.title || 'Untitled session'}\n\n${toMarkdown(rows)}\n`, json })
}
