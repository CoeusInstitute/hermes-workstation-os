import { describe, expect, it, vi } from 'vitest'

const row = (id: string) => ({ session_id: id, title: id, source: 'gui', model: 'm', message_count: 1, running: false, started_at: 1 })
let stored = [row('a'), row('b')]
vi.stubGlobal('window', { gw: { request: async (_method: string, params: { scope?: string }) => ({ sessions: params.scope === 'stored' ? stored : [] }) } })

describe('the conversation that was open', () => {
  it('is reopened on the first list after launch, and only then', async () => {
    localStorage.setItem('hermes-workstation:v1:open-session', 'b')
    const { useSessions } = await import('../src/renderer/sessions/useSessions')
    expect(useSessions.getState().selected).toBeNull() // not before the gateway has answered
    await useSessions.getState().load()
    expect(useSessions.getState().selected).toBe('b')

    useSessions.getState().select(null) // New session: nothing to reopen next time, and a later list leaves it alone
    expect(localStorage.getItem('hermes-workstation:v1:open-session')).toBeNull()
    localStorage.setItem('hermes-workstation:v1:open-session', 'a')
    await useSessions.getState().load()
    expect(useSessions.getState().selected).toBeNull()

    useSessions.getState().select('a')
    expect(localStorage.getItem('hermes-workstation:v1:open-session')).toBe('a')
  })
  it('does not reopen a conversation that no longer exists', async () => {
    vi.resetModules()
    stored = [row('a')]
    localStorage.setItem('hermes-workstation:v1:open-session', 'gone')
    const { useSessions } = await import('../src/renderer/sessions/useSessions')
    await useSessions.getState().load()
    expect(useSessions.getState().selected).toBeNull()
    expect(useSessions.getState().rows).toHaveLength(1)
  })
})
