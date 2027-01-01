import { useMemo } from 'react'
import type { SubRow } from '../chat/reduceTurn'
import { useChat } from '../chat/useChat'
import type { ActiveSub } from '../sessions/groupSessions'
import { useSessions } from '../sessions/useSessions'

/** The sub-agents of the open conversation: the ones its events have told of, and with them any the gateway lists as
 *  working for it that this window has not heard from (they were started before the conversation was opened here, or while
 *  another one was open). Such a one is shown as working, with what the gateway knows of it: its goal and its model. Its
 *  steps are listed from the first event that arrives, which needs the conversation to be attached; a conversation whose
 *  own turn is over is not attached just for being read (AGENTS.md, Sessions), so there it stays at "Working".
 *  It is derived from the list each time, so it goes when the gateway no longer lists it. */
export function withLiveSubs(rows: SubRow[], active: ActiveSub[]): SubRow[] {
  const byId = new Map(active.filter(sub => sub.subagent_id).map(sub => [sub.subagent_id, sub]))
  const known = new Set(rows.map(row => row.id))
  const unheard = active.filter(sub => sub.subagent_id && !known.has(sub.subagent_id))
  let updated = false
  // Carry the registry's `last_tool` onto a running sub-agent whose live events have not named a tool yet.
  const merged = rows.map(row => {
    const live = byId.get(row.id)
    if (live?.last_tool && row.status === 'running' && !row.tool) { updated = true; return { ...row, tool: live.last_tool } }
    return row
  })
  if (!unheard.length) return updated ? merged : rows
  // An id carries the task's place in its delegation ("sa-2-..." is the third), which is the number its events will use.
  const place = (id: string, fallback: number) => { const n = /^sa-(\d+)-/.exec(id)?.[1]; return n === undefined ? fallback : Number(n) }
  return [...merged, ...unheard.map((sub, i): SubRow => ({
    id: sub.subagent_id, index: place(sub.subagent_id, rows.length + i), goal: sub.goal ?? '',
    model: sub.model ?? undefined, ...(sub.last_tool ? { tool: sub.last_tool } : {}), status: 'running', log: []
  }))]
}

/** "2 of 3 done · 1 running · 1 waiting" over a fan-out, counted as native Desktop's delegate card does (a failed child is
 *  done too: its orb says it failed); nothing for a single child. */
export function subSummary(subs: ReadonlyArray<Pick<SubRow, 'status'>>): string {
  if (subs.length < 2) return ''
  const running = subs.filter(s => s.status === 'running').length
  const waiting = subs.filter(s => s.status === 'queued').length
  return [`${subs.length - running - waiting} of ${subs.length} done`, running ? `${running} running` : '', waiting ? `${waiting} waiting` : ''].filter(Boolean).join(' · ')
}

export function useSubs(): SubRow[] {
  const rows = useChat(s => s.turn.subs)
  const sessionId = useChat(s => s.sessionId)
  const delegated = useSessions(s => s.delegated)
  return useMemo(() => withLiveSubs(rows, sessionId ? delegated.filter(sub => sub.owner_agent_session_id === sessionId) : []), [rows, sessionId, delegated])
}
