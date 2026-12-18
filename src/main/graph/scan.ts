import type { Dirent } from 'node:fs'
import { access, readdir, readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { GEdge, GNode, GraphData } from '../../shared/graph-types'
import { parseLinks, resolveTarget, type ParsedLinks } from './links'

export interface ScanSource { id: string; label: string; root: string }

const QUIET = new Set(['_archive', '97 archive', '98 templates', '_system'])
const DAY = 24 * 3600 * 1000
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Files under `root` accepted by `match`, depth first in name order, skipping directories that start with a dot. */
async function walk(root: string, match: (name: string) => boolean): Promise<Array<{ abs: string; rel: string }>> {
  const out: Array<{ abs: string; rel: string }> = []
  const visit = async (dir: string, prefix: string) => {
    let entries: Dirent[]
    try { entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name)) } catch { return }
    for (const e of entries) {
      if (e.isDirectory()) { if (!e.name.startsWith('.')) await visit(join(dir, e.name), `${prefix}${e.name}/`) }
      else if (match(e.name)) out.push({ abs: join(dir, e.name), rel: prefix + e.name })
    }
  }
  await visit(root, '')
  return out
}

// Awaited one file after another, never with synchronous fs calls: large vaults can hold hundreds of files,
// and main relays every gateway event to the window, so a blocking scan would stall live streaming.
const read = (abs: string) => readFile(abs, 'utf8').catch(() => '')
const mtime = (abs: string) => stat(abs).then(s => s.mtimeMs, () => undefined)
const exists = (abs: string) => access(abs).then(() => true, () => false)

export async function scanSources(sources: ScanSource[], extra: { memoryDir: string; skillsDir: string }): Promise<GraphData> {
  const nodes: GNode[] = []
  const edgeKeys = new Map<string, GEdge>()
  const missingRoots: string[] = []
  let unresolved = 0
  const addEdge = (x: string, y: string, kind: GEdge['kind']) => {
    if (x === y) return
    const [a, b] = x < y ? [x, y] : [y, x]
    const key = `${a}\u0000${b}`
    if (!edgeKeys.has(key)) edgeKeys.set(key, { a, b, kind })
  }

  // Notes
  const bySource = new Map<string, Array<{ id: string; rel: string } & ParsedLinks>>()
  for (const src of sources) {
    if (!(await exists(src.root))) { missingRoots.push(src.id); continue }
    const notes: Array<{ id: string; rel: string } & ParsedLinks> = []
    for (const { abs, rel } of await walk(src.root, n => /\.md$/i.test(n))) {
      const parts = rel.split('/')
      const id = `${src.id}:${rel}`
      nodes.push({
        id, kind: 'note', source: src.id, group: parts.length > 1 ? parts[0] : '(root)',
        title: parts[parts.length - 1].replace(/\.md$/i, ''), path: abs, degree: 0, mtimeMs: await mtime(abs),
        quiet: parts.slice(0, -1).some(p => QUIET.has(p.toLowerCase())) || undefined
      })
      notes.push({ id, rel, ...parseLinks(await read(abs)) })
    }
    bySource.set(src.id, notes)
  }
  const allNotes = [...bySource.values()].flat()

  for (const src of sources) {
    for (const note of bySource.get(src.id) ?? []) {
      for (const target of note.wiki) {
        const hit = resolveTarget(target, bySource.get(src.id)!)
        if (hit) addEdge(note.id, hit, 'link'); else unresolved += 1
      }
      for (const uri of note.uris) {
        const wanted = uri.vault.toLowerCase()
        const other = sources.find(s => [s.id, s.label, basename(s.root)].some(n => n.toLowerCase() === wanted))
        const hit = other && bySource.has(other.id) ? resolveTarget(uri.file, bySource.get(other.id)!) : null
        if (hit) addEdge(note.id, hit, hit.startsWith(`${src.id}:`) ? 'link' : 'cross'); else unresolved += 1
      }
    }
  }

  // Skills: one per SKILL.md, named by its folder, grouped by the category folder above it.
  const skillIds = new Map<string, string>()
  for (const { abs, rel } of await walk(extra.skillsDir, n => n === 'SKILL.md')) {
    const parts = rel.split('/')
    const name = parts[parts.length - 2]
    if (!name || skillIds.has(name.toLowerCase())) continue
    const id = `skill:${name}`
    skillIds.set(name.toLowerCase(), id)
    nodes.push({ id, kind: 'skill', source: 'skills', group: parts.length > 2 ? parts[0] : '(root)', title: name, path: abs, degree: 0, mtimeMs: await mtime(abs) })
  }
  for (const notes of bySource.values()) {
    for (const note of notes) {
      const dirs = note.rel.split('/').slice(0, -1)
      const skill = skillIds.get(note.rel.split('/').pop()!.replace(/\.md$/i, '').toLowerCase())
      if (skill && dirs.some(d => d.toLowerCase() === 'lessons learned')) addEdge(skill, note.id, 'pointer')
    }
  }

  // Memory entries, split on lines holding only the section sign.
  nodes.push({ id: 'core', kind: 'core', source: 'core', group: 'core', title: 'Hermes', degree: 0 })
  const noteKeys = new Map<string, string[]>()
  for (const n of allNotes) {
    const [top, ...rest] = n.rel.split('/')
    if (!rest.length) continue
    const key = `${top}/${rest[rest.length - 1].replace(/\.md$/i, '')}`.toLowerCase()
    ;(noteKeys.get(key) ?? noteKeys.set(key, []).get(key)!).push(n.id)
  }
  for (const file of ['MEMORY.md', 'USER.md']) {
    const abs = join(extra.memoryDir, file)
    if (!(await exists(abs))) continue
    const when = await mtime(abs)
    ;(await read(abs)).split(/^[ \t]*§[ \t]*\r?$/m).map(s => s.trim()).filter(Boolean).forEach((text, index) => {
      const id = `memory:${file}:${index}`
      nodes.push({ id, kind: 'memory', source: 'memory', group: file, title: text.replace(/\s+/g, ' ').slice(0, 60), degree: 0, mtimeMs: when })
      addEdge('core', id, 'pointer')
      const lower = text.toLowerCase()
      // A key is used only when it names exactly one note: a wrong link is worse than a missing one.
      for (const [key, ids] of noteKeys) {
        if (ids.length === 1 && lower.includes(key) && new RegExp(`${escape(key)}(?![\\p{L}\\p{N}_])`, 'u').test(lower)) addEdge(id, ids[0], 'pointer')
      }
      for (const m of text.matchAll(/\bskills?\s+`?([A-Za-z0-9_][\w-]*)/gi)) {
        const skill = skillIds.get(m[1].toLowerCase())
        if (skill) addEdge(id, skill, 'pointer')
      }
    })
  }

  const edges = [...edgeKeys.values()]
  const byId = new Map(nodes.map(n => [n.id, n]))
  for (const e of edges) { byId.get(e.a)!.degree += 1; byId.get(e.b)!.degree += 1 }

  const now = Date.now()
  const perSource: GraphData['stats']['perSource'] = {}
  for (const n of nodes) {
    if (n.kind === 'core') continue
    const s = (perSource[n.source] ??= { nodes: 0, edges: 0, changedToday: 0 })
    s.nodes += 1
    if (n.mtimeMs !== undefined && now - n.mtimeMs < DAY) s.changedToday += 1
  }
  for (const e of edges) for (const s of new Set([byId.get(e.a)!.source, byId.get(e.b)!.source])) if (perSource[s]) perSource[s].edges += 1

  return { nodes, edges, stats: { unresolved, orphans: nodes.filter(n => n.kind === 'note' && n.degree === 0).length, missingRoots, perSource } }
}
