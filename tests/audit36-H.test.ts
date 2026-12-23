import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

// Renderer modules touch `document` at import time, so those fixes are pinned on the source text.
const src = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

// One cached Honcho node, handed back as the same object on every call, as honcho.ts does inside its ten minutes.
const cached = { id: 'honcho:c:1', kind: 'honcho', source: 'honcho', group: 'g', title: 't', degree: 0 }
vi.mock('../src/main/graph/honcho', () => ({ fetchHonchoNodes: async () => ({ nodes: [cached], edges: [] }) }))
vi.mock('../src/main/graph/sources', () => ({ discoverVaultSources: () => [], memoryDir: () => '', skillsDir: () => '', auditReport: () => '' }))
vi.mock('../src/main/graph/scan', () => ({
  scanSources: async () => ({ nodes: [{ id: 'core', kind: 'core', source: 'core', group: 'core', title: 'core', degree: 0 }], edges: [], stats: { perSource: {}, missingRoots: [] } })
}))

describe('audit 36, lane H', () => {
  it('H4: a rescan inside the Honcho cache does not add a link to the cached nodes', async () => {
    const { registerGraphIpc } = await import('../src/main/graph/ipc')
    const handlers: Record<string, () => Promise<any>> = {}
    registerGraphIpc({ handle: (name: string, fn: () => Promise<any>) => { handlers[name] = fn } } as any)
    const degrees: number[] = []
    for (let i = 0; i < 3; i += 1) degrees.push((await handlers['graph:scan']()).nodes.find((n: any) => n.id === 'honcho:c:1').degree)
    expect(degrees).toEqual([1, 1, 1])
    expect(cached.degree).toBe(0)
  })

  it('H1/H9: an orb rests as a still disc while hidden, not intersecting, or failed, and recovers/falls back to 2D without WebGPU', () => {
    const orb = src('src/renderer/context/Orb.tsx')
    expect(orb).toMatch(/new host\.IntersectionObserver\(/) // of the window it is drawn in
    expect(orb).toMatch(/!pageVisible \|\| !visible \|\| reduced \|\| failed\) return <span ref=\{setBox\} className="orb orb-still"/)
    const pill = src('src/renderer/vendor/ThinkingOrbsPill.tsx')
    expect(pill).toMatch(/function start2D\(/)
    expect(pill).toMatch(/requestAdapter\(\)/)
    expect(pill).toMatch(/device\.lost/)
  })

  it('H5/H6: the compress button forgets a switch of conversation and names its conversation', () => {
    const cb = src('src/renderer/context/ContextBreakdown.tsx')
    expect(cb).toMatch(/setSqueezeError\(null\); setCompressing\(false\) \}, \[sessionId\]\)/)
    expect(cb).toMatch(/\.finally\(\(\) => \{ if \(useChat\.getState\(\)\.sessionId === id\) setCompressing\(false\) \}\)/)
    expect(cb).toMatch(/Click again to compress "\$\{name\}"/)
    expect(cb).toMatch(/Summarize the older part of "\$\{name\}"/)
    expect(cb).toMatch(/sessionTitle\(s\.rows, sessionId \?\? ''\)/)
  })

  it('H8: the globe reread shows its failure and drops a result that a newer read has overtaken', () => {
    const tab = src('src/renderer/graph/GraphTab.tsx')
    expect(tab.match(/if \(mine !== seq\.current\) return undefined/g)).toHaveLength(2)
    expect(tab).toMatch(/fetchAll\(true\)\.then\(failure => \{ if \(failure !== undefined\) setRefresh\(r => \(\{ \.\.\.r, failure \}\)\) \}\)/)
  })

  it('S-7: transcript table cells avoid a last row of a word or two, like the prose', () => {
    const css = src('src/renderer/styles/base.css')
    expect(css).toMatch(/\.prose-hw th \{[^}]*text-wrap: pretty/)
    expect(css).toMatch(/\.prose-hw td \{[^}]*text-wrap: pretty/)
  })
})
