import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scanSources } from '../src/main/graph/scan'

const vault = resolve(__dirname, 'fixtures', 'vault')
const sources = [
  { id: 'hermes', label: 'Hermes', root: join(vault, 'alpha') },
  { id: 'notes', label: 'User', root: join(vault, 'beta') },
  { id: 'finance', label: 'Finance', root: join(vault, 'missing') }
]
const data = await scanSources(sources, { memoryDir: join(vault, 'memory'), skillsDir: join(vault, 'skills') })
const has = (a: string, b: string, kind: string) => data.edges.some(e => e.kind === kind && e.a === (a < b ? a : b) && e.b === (a < b ? b : a))

describe('scanSources on the synthetic vault', () => {
  it('finds every node and skips hidden folders', () => {
    const count = (kind: string) => data.nodes.filter(n => n.kind === kind).length
    expect([count('note'), count('skill'), count('memory'), count('core')]).toEqual([8, 3, 3, 1])
    expect(data.nodes.some(n => n.title === 'Hidden' || n.title === 'hidden-skill')).toBe(false)
  })
  it('labels groups and quiet notes', () => {
    const by = (id: string) => data.nodes.find(n => n.id === id)!
    expect(by('hermes:01 Tools/Widget.md').group).toBe('01 Tools')
    expect(by('notes:Inbox.md').group).toBe('(root)')
    expect(by('hermes:98 Templates/Template.md').quiet).toBe(true)
    expect(by('skill:root-skill').group).toBe('(root)')
    expect(by('skill:widget-skill').group).toBe('devops')
    expect(by('memory:MEMORY.md:0').title).toMatch(/^Widget runbook/)
  })
  it('deduplicates link edges and marks cross-vault ones', () => {
    expect(data.edges.filter(e => e.kind === 'link')).toHaveLength(3)
    expect(has('hermes:00 Index/Home.md', 'hermes:01 Tools/Tools Overview.md', 'link')).toBe(true)
    expect(has('notes:People/Ann Example.md', 'hermes:01 Tools/Widget.md', 'cross')).toBe(true)
    expect(data.edges.filter(e => e.kind === 'cross')).toHaveLength(1)
    expect(data.edges.every(e => e.a < e.b)).toBe(true)
  })
  it('derives the pointer edges', () => {
    expect(has('memory:MEMORY.md:0', 'hermes:01 Tools/Widget.md', 'pointer')).toBe(true)
    expect(has('memory:MEMORY.md:0', 'skill:widget-skill', 'pointer')).toBe(true)
    expect(has('skill:widget-skill', 'hermes:Lessons Learned/widget-skill.md', 'pointer')).toBe(true)
    expect(has('core', 'memory:USER.md:0', 'pointer')).toBe(true)
    expect(data.edges.filter(e => e.kind === 'pointer')).toHaveLength(6)
    expect(data.edges).toHaveLength(10)
  })
  it('counts degree, orphans, unresolved links and missing roots', () => {
    expect(data.nodes.find(n => n.id === 'hermes:01 Tools/Widget.md')!.degree).toBe(3)
    expect(data.stats.orphans).toBe(2)
    expect(data.stats.unresolved).toBe(1)
    expect(data.stats.missingRoots).toEqual(['finance'])
    expect(data.stats.perSource.hermes.nodes).toBe(5)
    expect(data.stats.perSource.notes.nodes).toBe(3)
  })
})
