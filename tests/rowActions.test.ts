import { describe, expect, it, vi } from 'vitest'
import { groupSessions, type SessionRow } from '../src/renderer/sessions/groupSessions'
import { applyToSession, checkTitle, menuActions, mutation, terminalCommand } from '../src/renderer/sessions/rowActions'

const NOW = new Date(2026, 10, 11, 15, 0, 0).getTime() / 1000
const row = (id: string, extra: Partial<SessionRow> = {}): SessionRow =>
  ({ session_id: id, title: id, source: 'local', model: 'm', message_count: 1, running: false, started_at: NOW - 60, last_active_at: NOW - 60, ...extra })

describe('row actions', () => {
  const labels = (entries: ReturnType<typeof menuActions>) => entries.map(e => (e === 'divider' ? '-' : e.label))

  it('offers the terminal, then name and marks, then what to take from it, then the two that put it away', () => {
    expect(labels(menuActions({ pinned: false }))).toEqual(['Open beside', 'Open in terminal', 'Ask in chat', '-', 'Rename', 'Pin', 'Mark as unread', '-', 'Copy ID', 'Branch', 'Export', '-', 'Archive', 'Delete'])
  })

  it('offers Unpin for a pinned row and Mark as read for an unread one', () => {
    const entries = labels(menuActions({ pinned: true }, { unread: true }))
    expect(entries).toContain('Unpin')
    expect(entries).toContain('Mark as read')
    expect(entries).not.toContain('Mark as unread')
  })

  it('leaves the read mark out for the conversation that is open', () => {
    expect(labels(menuActions({ pinned: false }, { open: true })).filter(l => l.startsWith('Mark'))).toEqual([])
  })

  it('types into a terminal only an id that is plainly an id', () => {
    expect(terminalCommand('local-0a1b2c')).toBe('hermes --tui --resume local-0a1b2c')
    expect(terminalCommand('20240101_120000_abcdef')).toBe('hermes --tui --resume 20240101_120000_abcdef')
    for (const bad of ['a; del x', 'a b', '$(x)', 'a"b', '']) expect(terminalCommand(bad)).toBeNull()
  })

  it('refuses an empty or blank title and trims a good one', () => {
    expect(checkTitle('   ')).toEqual({ error: 'A title cannot be empty.' })
    expect(checkTitle('  Plan  ')).toEqual({ title: 'Plan' })
  })

  it('maps actions to gateway mutations', () => {
    expect(mutation('pin')).toEqual({ operation: 'sidebar', payload: { pinned: true } })
    expect(mutation('unpin').payload).toEqual({ pinned: false })
    expect(mutation('rename', 'X')).toEqual({ operation: 'rename', payload: { title: 'X' } })
    expect(mutation('archive')).toEqual({ operation: 'archive', payload: { archived: true } })
    expect(mutation('delete')).toEqual({ operation: 'delete', payload: {} })
    expect(mutation('branch')).toEqual({ operation: 'branch', payload: {} })
  })

  it('puts pinned rows in a PINNED group above the date groups', () => {
    const groups = groupSessions([row('a'), row('p', { pinned: true, last_active_at: NOW - 9e6 })], NOW)
    expect(groups.map(g => [g.label, g.rows.map(r => r.session_id)])).toEqual([['PINNED', ['p']], ['TODAY', ['a']]])
  })

  it('resumes, detaches, then mutates with the resume revision', async () => {
    const calls: Array<[string, any]> = []
    const request = vi.fn(async (method: string, params: any) => { calls.push([method, params]); return method === 'session.resume' ? { revision: 7, subscription_id: 's1' } : {} }) as any
    await applyToSession(request, 'id1', 'pin')
    expect(calls.map(c => c[0])).toEqual(['session.resume', 'session.detach', 'session.mutate'])
    expect(calls[1][1]).toEqual({ session_id: 'id1', subscription_id: 's1' })
    expect(calls[2][1]).toMatchObject({ session_id: 'id1', expected_revision: 7, operation: 'sidebar', payload: { pinned: true } })
  })

  it('skips the resume when the open chat already knows the revision', async () => {
    const request = vi.fn(async () => ({})) as any
    await applyToSession(request, 'id1', 'rename', { title: 'New', known: 4 })
    expect(request.mock.calls.map((c: any[]) => c[0])).toEqual(['session.mutate'])
    expect(request.mock.calls[0][1]).toMatchObject({ expected_revision: 4, operation: 'rename', payload: { title: 'New' } })
  })

  it('fences a delete with the execution generation as well as the revision', async () => {
    const request = vi.fn(async (method: string) => (method === 'session.resume' ? { revision: 6, execution_generation: 2, subscription_id: 'sub' } : {})) as any
    await applyToSession(request, 'id1', 'delete')
    expect(request.mock.calls.map((c: any[]) => c[0])).toEqual(['session.resume', 'session.detach', 'session.mutate'])
    expect(request.mock.calls[2][1]).toMatchObject({ expected_revision: 6, expected_generation: 2, operation: 'delete', payload: {} })
  })

  it('fences a branch the same way, and hands back what the gateway answered (the new session)', async () => {
    const request = vi.fn(async (method: string) => (method === 'session.resume' ? { revision: 6, execution_generation: 2 } : { branched_session_id: 'local-new' })) as any
    expect(await applyToSession(request, 'id1', 'branch')).toEqual({ branched_session_id: 'local-new' })
    expect(request.mock.calls.at(-1)[1]).toMatchObject({ expected_revision: 6, expected_generation: 2, operation: 'branch', payload: {} })
  })

  it('retries once on a revision conflict with the fresh revision, then gives up', async () => {
    const conflict = Object.assign(new Error('conflict'), { data: { reason: 'revision_conflict', revision: 9 } })
    const seen: number[] = []
    const request = (async (method: string, params: any) => {
      if (method === 'session.resume') return { revision: 7 }
      seen.push(params.expected_revision)
      throw conflict
    }) as any
    await expect(applyToSession(request, 'id1', 'archive')).rejects.toThrow('conflict')
    expect(seen).toEqual([7, 9])
  })
})
