import { describe, expect, it } from 'vitest'
import { join, resolve } from 'node:path'
import { installRoot, missingCapabilities, parseAttach } from '../src/main/attach'

const good = {
  capabilities: ['durable-admission-v1', 'event-replay-v1', 'session-client-v1', 'session-transcript-v1', 'session-list-picker-v1'],
  session_create: { sources: ['cli', 'gui', 'tui'] }
}

describe('missingCapabilities', () => {
  it('accepts the gateway shape observed on 2026-11-11', () => {
    expect(missingCapabilities(good)).toEqual([])
  })
  it('names each missing capability', () => {
    expect(missingCapabilities({ ...good, capabilities: ['event-replay-v1'] }))
      .toEqual(['session-transcript-v1', 'session-list-picker-v1', 'session-client-v1'])
  })
  it('requires the desktop session policy', () => {
    expect(missingCapabilities({ ...good, session_create: { sources: ['tui'] } })).toEqual(['source:gui'])
  })
  it('treats an empty reply as fully incompatible', () => {
    expect(missingCapabilities({})).toHaveLength(5)
  })
})

describe('parseAttach', () => {
  it('keeps profile data distinct from the shared install', () => {
    const root = resolve('custom path')
    expect(installRoot(join(root, 'profiles', 'work'))).toBe(root)
    expect(installRoot(join(root, 'profiles-2', 'work'))).toBe(join(root, 'profiles-2', 'work'))
    expect(() => parseAttach('bad private test data')).toThrow(/^hermes gateway attach returned invalid JSON$/)
    expect(() => parseAttach('{"unexpected":"private test data"}')).toThrow(/^hermes gateway attach returned no grant$/)
  })
  it('maps the CLI JSON to a connection grant', () => {
    const out = parseAttach(JSON.stringify({ url: 'ws://127.0.0.1:1/api/ws', protocols: ['hermes-gateway-v1', 'hermes-gateway-ticket.x'], endpoint: { profile_id: 'P', instance_id: 'I' } }))
    expect(out).toEqual({ url: 'ws://127.0.0.1:1/api/ws', protocols: ['hermes-gateway-v1', 'hermes-gateway-ticket.x'], profile_id: 'P', instance_id: 'I' })
  })
  it('throws on output that is not an attach grant', () => {
    expect(() => parseAttach('{"state":"down"}')).toThrow(/attach/)
  })
})
