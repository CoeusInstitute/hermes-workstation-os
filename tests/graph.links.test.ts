import { describe, expect, it } from 'vitest'
import { parseLinks, resolveTarget } from '../src/main/graph/links'

describe('parseLinks', () => {
  it('reads plain, aliased, heading and embed links as the same target', () => {
    expect(parseLinks('[[A]] [[A|shown]] [[A#Heading]] ![[A]]').wiki).toEqual(['A', 'A', 'A', 'A'])
  })
  it('ignores links inside fenced code', () => {
    expect(parseLinks('```\n[[A]]\n```\ntext').wiki).toEqual([])
  })
  it('reads obsidian URIs', () => {
    expect(parseLinks('[x](obsidian://open?vault=V&file=Folder%2FNote)').uris).toEqual([{ vault: 'V', file: 'Folder/Note' }])
  })
})

describe('resolveTarget', () => {
  const notes = [{ id: 'long', rel: 'Deep/Down/Name.md' }, { id: 'short', rel: 'Top/Name.md' }, { id: 'other', rel: 'Other/Thing.md' }]
  it('prefers an exact path', () => expect(resolveTarget('Deep/Down/Name', notes)).toBe('long'))
  it('resolves a bare name to the shortest path', () => expect(resolveTarget('name', notes)).toBe('short'))
  it('returns null for an unknown target', () => expect(resolveTarget('Nope', notes)).toBeNull())
})
