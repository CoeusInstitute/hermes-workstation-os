import { describe, expect, it } from 'vitest'
import { touches } from '../src/renderer/graph/touches'

describe('touches', () => {
  it('maps file reads and writes to a path', () => {
    expect(touches('read_file', { path: 'C:/x/Note.md' })).toEqual([{ kind: 'read', target: { path: 'C:/x/Note.md' } }])
    expect(touches('patch', { path: 'p' })).toEqual([{ kind: 'write', target: { path: 'p' } }])
  })
  it('maps memory, skills and honcho', () => {
    expect(touches('memory', { target: 'user' })).toEqual([{ kind: 'write', target: { memory: 'USER.md' } }])
    expect(touches('memory', {})[0].target.memory).toBe('MEMORY.md')
    expect(touches('skill_view', { name: 'plugin:skill-x' })).toEqual([{ kind: 'read', target: { skill: 'skill-x' } }])
    expect(touches('skill_manage', { operations: [{ name: 'a' }, { action: 'x' }, { name: 'b' }] }).map(t => t.target.skill)).toEqual(['a', 'b'])
    expect(touches('honcho_search', {})).toEqual([{ kind: 'read', target: { honcho: 'conclusions' } }])
    expect(touches('honcho_profile', {})).toEqual([{ kind: 'read', target: { honcho: 'card' } }])
    expect(touches('honcho_conclude', {})[0].kind).toBe('write')
  })
  it('maps vault_capture append and create to a vault-relative path', () => {
    expect(touches('vault_capture', { action: 'append', vault: 'hermes', note: '01 A/B.md' })).toEqual([{ kind: 'write', target: { vault: 'hermes', path: '01 A/B.md' } }])
    expect(touches('vault_capture', { action: 'create', vault: 'notes', folder: '03 P', title: 'T' })[0].target).toEqual({ vault: 'notes', path: '03 P/T.md' })
    expect(touches('vault_capture', { action: 'find', vault: 'hermes', query: 'x' })).toEqual([])
  })
  it('ignores unknown tools and missing args', () => {
    expect(touches('terminal', { command: 'ls' })).toEqual([])
    expect(touches('read_file', null)).toEqual([])
  })
})
