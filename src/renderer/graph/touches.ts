export interface Touch {
  kind: 'read' | 'write'
  target: { path?: string; vault?: string; skill?: string; memory?: 'MEMORY.md' | 'USER.md'; core?: true; honcho?: 'card' | 'conclusions' }
}

const READS = /^(read_file|search_files|skill_view|skills_list|session_search)$/
const WRITES = /^(write_file|patch|skill_manage)$/

/** Which knowledge a tool call touches, from the tool.start event's name and args. Unknown tools touch nothing.
 *  vault_capture: action 'append' names `vault` and `note` (a vault-relative path);
 *  action 'create' names `vault`, `folder` and `title`. 'find' reads nothing worth showing. */
export function touches(name: string, args: Record<string, any> | null | undefined): Touch[] {
  const a = args ?? {}
  if (name === 'memory') return [{ kind: 'write', target: { memory: a.target === 'user' ? 'USER.md' : 'MEMORY.md' } }]
  // Honcho recall lights the part of the Honcho shell it draws on: the peer card for a profile or context read, the conclusions otherwise.
  if (name.startsWith('honcho_')) return [{ kind: name === 'honcho_conclude' ? 'write' : 'read', target: { honcho: name === 'honcho_profile' || name === 'honcho_context' ? 'card' : 'conclusions' } }]
  if (name === 'skill_view' && typeof a.name === 'string') return [{ kind: 'read', target: { skill: a.name.split(':').pop() } }]
  if (name === 'skill_manage') return (Array.isArray(a.operations) ? a.operations : []).filter((o: any) => typeof o?.name === 'string').map((o: any) => ({ kind: 'write' as const, target: { skill: o.name } }))
  if (name === 'vault_capture') {
    const vault = typeof a.vault === 'string' && a.vault.trim() ? a.vault.trim().toLowerCase() : undefined
    if (!vault) return []
    if (a.action === 'append' && typeof a.note === 'string') return [{ kind: 'write', target: { vault, path: a.note } }]
    if (a.action === 'create' && typeof a.folder === 'string' && typeof a.title === 'string') return [{ kind: 'write', target: { vault, path: `${a.folder}/${a.title}.md` } }]
    return []
  }
  if (READS.test(name) && typeof a.path === 'string') return [{ kind: 'read', target: { path: a.path } }]
  if (WRITES.test(name) && typeof a.path === 'string') return [{ kind: 'write', target: { path: a.path } }]
  return []
}
