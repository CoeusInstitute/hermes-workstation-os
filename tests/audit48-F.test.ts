import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveTarget } from '../src/main/graph/links'
import { layoutGlobe } from '../src/renderer/graph/layout'
import type { GNode } from '../src/shared/graph-types'
import { useGraphActivity } from '../src/renderer/graph/activity'
import { redrawOnRestore, spins } from '../src/renderer/graph/view'

const root = resolve(__dirname, '..')
const text = (path: string) => readFileSync(join(root, path), 'utf8')
const files = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(`${dir}/${e.name}`) : /\.(tsx?|html)$/.test(e.name) ? [`${dir}/${e.name}`] : [])

describe('F3: every colour utility used in src/renderer has a colour in tailwind.config.js', () => {
  const colours = new Set(Object.keys(createRequire(import.meta.url)(join(root, 'tailwind.config.js')).theme.colors))
  // Words that follow bg-/text-/border-/ring-/outline- but are not colours: sizes, widths, alignment, wrapping, plain CSS words in prose.
  const NOT_COLOUR = /^(b|t|l|r|x|y|s|e|box|radius|dashed|none|align|balance|base|center|left|right|sm|md|lg|xs|wrap|to-speech)$/
  const USE = /(?<![\w-])(?:[a-z0-9[\]=-]+:)*(?:bg|text|border(?:-[trblxyse])?|ring|divide|fill|stroke|outline|placeholder|caret|accent|decoration)-([a-z][a-z0-9-]*)(?:\/\d+|\/\[[^\]]+\])?(?![\w-])/g
  it('maps the four names that had no rule', () => {
    for (const name of ['ln-soft', 'rks', 'plate', 'well']) expect(colours.has(name)).toBe(true)
  })
  it('finds no colour name outside the config', () => {
    const missing = new Set<string>()
    for (const file of files('src/renderer')) for (const m of text(file).matchAll(USE)) if (!colours.has(m[1]) && !NOT_COLOUR.test(m[1])) missing.add(`${m[1]} (${file})`)
    expect([...missing]).toEqual([])
  })
})

describe('F1: link resolution is a lookup, with the answers of the scan it replaced', () => {
  // The linear version the index replaced, kept as the reference.
  const oldResolve = (target: string, notes: Array<{ id: string; rel: string }>) => {
    const wanted = target.replace(/\.md$/i, '').toLowerCase()
    const exact = notes.find(n => n.rel.replace(/\.md$/i, '').toLowerCase() === wanted)
    if (exact) return exact.id
    const base = wanted.split('/').pop()!
    const byName = notes.filter(n => n.rel.split('/').pop()!.replace(/\.md$/i, '').toLowerCase() === base)
    byName.sort((a, b) => a.rel.length - b.rel.length || a.rel.localeCompare(b.rel))
    return byName[0]?.id ?? null
  }
  const notes = Array.from({ length: 4000 }, (_, i) => ({ id: `n${i}`, rel: `${['A', 'Bb', 'c d', 'Deep/Er'][i % 4]}/${i % 7 === 0 ? 'Shared' : `Note ${i % 900}`}${i % 5 ? '.md' : '.MD'}` }))
  const targets = [...notes.map(n => n.rel), ...notes.map(n => n.rel.split('/').pop()!.toLowerCase()), 'shared', 'Deep/Er/Shared', 'Nope', 'x/Note 3']

  it('gives the same answer as the linear scan for every target', () => {
    for (const t of targets) expect(resolveTarget(t, notes)).toBe(oldResolve(t, notes))
  }, 60_000) // the reference is the slow scan itself: 8,000 targets over 4,000 notes ran past the default limit on a busy machine
  it('resolves 4000 notes x 15000 links in well under a second', () => {
    const start = performance.now()
    for (let i = 0; i < 15000; i += 1) resolveTarget(targets[i % targets.length], notes)
    expect(performance.now() - start).toBeLessThan(500)
  })
})

describe('F2: a Honcho node that was only absent from the last scan is not new knowledge', () => {
  const n = (id: string, kind: GNode['kind'], path?: string): GNode => ({ id, kind, source: kind === 'honcho' ? 'honcho' : 'hermes', group: 'g', title: id, degree: 0, ...(path ? { path } : {}) })
  const core = n('core', 'core')
  const note = n('n1', 'note', 'C:/Vault/A.md')
  it('marks a new note and leaves the returning Honcho shell unmarked', () => {
    const store = useGraphActivity
    store.getState().beginTurn()
    store.getState().setLookup([core, note], [])
    store.getState().setLookup([core, note, n('honcho:c:1', 'honcho'), n('honcho:c:2', 'honcho'), n('n2', 'note', 'C:/Vault/B.md')], [], true)
    expect(Object.keys(store.getState().trace)).toEqual(['n2'])
  })
})

describe('F10: a group of tens of thousands of nodes is laid out without quadratic copying', () => {
  it('places 40000 notes of one folder, every one of them, in a few seconds at most', () => {
    const data = { nodes: Array.from({ length: 40000 }, (_, i): GNode => ({ id: `m:${i}`, kind: 'note', source: 'm', group: 'Big', title: `${i}`, degree: i % 5 })), edges: [], stats: { unresolved: 0, orphans: 0, missingRoots: [], perSource: {} } }
    const start = performance.now()
    const { positions } = layoutGlobe(data, { showQuiet: true })
    expect(positions.size).toBe(40000)
    expect(performance.now() - start).toBeLessThan(5000)
  })
})

describe('F4 and F8: the globe', () => {
  const on = { rotate: true, reduced: false, awake: true, selectedId: null }
  it('F4: does not turn by itself under reduced motion, and turns otherwise', () => {
    expect(spins(on)).toBe(true)
    expect(spins({ ...on, reduced: true })).toBe(false)
    expect(spins({ ...on, rotate: false })).toBe(false)
    expect(spins({ ...on, awake: false })).toBe(false)
    expect(spins({ ...on, selectedId: 'n1' })).toBe(false)
  })
  it('F8: asks for a frame when the WebGL context comes back', () => {
    const canvas = new EventTarget()
    let frames = 0
    redrawOnRestore(canvas, (...args: unknown[]) => { expect(args).toEqual([]); frames += 1 })
    canvas.dispatchEvent(new Event('webglcontextlost'))
    expect(frames).toBe(0)
    canvas.dispatchEvent(new Event('webglcontextrestored'))
    expect(frames).toBe(1)
  })
})

describe('F13: light-mode text tokens reach 4.5:1 on the surfaces they sit on; dark mode is untouched', () => {
  const declarations = (css: string, selector: RegExp) => Object.fromEntries([...css.matchAll(selector)].flatMap(b => [...b[1].matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(d => [d[1], d[2].trim()])))
  const tokens = text('src/renderer/styles/tokens.css')
  const shell = text('src/renderer/styles/shell-tokens.css')
  const light = { ...declarations(tokens, /^\[data-mode="light"\] \{([^}]*)\}/gm), ...declarations(shell, /^\[data-mode="light"\] \{([^}]*)\}/gm) }
  // oklch to relative luminance, as in CSS Color 4 then WCAG 2.
  const luminance = ([L, C, h]: number[]) => {
    const a = C * Math.cos(h * Math.PI / 180), b = C * Math.sin(h * Math.PI / 180)
    const [l, m, s] = [L + 0.3963377774 * a + 0.2158037573 * b, L - 0.1055613458 * a - 0.0638541728 * b, L - 0.0894841775 * a - 1.2914855480 * b].map(x => x ** 3)
    const [r, g, bl] = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s].map(x => Math.min(1, Math.max(0, x)))
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const triple = (v: string) => v.replace(/oklch\(|\)/g, '').trim().split(/\s+/).map(Number)
  const ratio = (x: string, y: string) => { const [p, q] = [luminance(triple(x)), luminance(triple(y))]; return (Math.max(p, q) + 0.05) / (Math.min(p, q) + 0.05) }
  const ink: Record<string, string> = { '--ps': light['--ps-c'], '--ng': light['--ng-c'], '--g-active-ink': light['--g-active-ink'] }
  for (const [name, value] of Object.entries(ink)) {
    for (const surface of ['--bg-c', '--bg3-c', '--sf-c']) {
      it(`${name} on ${surface}`, () => expect(ratio(value, light[surface])).toBeGreaterThanOrEqual(4.5))
    }
  }
  it('leaves the dark tokens as they were', () => {
    expect(declarations(tokens, /^:root \{([^}]*)\}/gm)).toMatchObject({ '--ps-c': '0.770 0.100 155', '--ng-c': '0.740 0.140 52' })
    expect(declarations(shell, /^:root \{([^}]*)\}/gm)['--g-active-ink']).toBe('var(--g-active)')
  })
})

describe('A3/F14: the window policy and the pre-paint script', () => {
  const html = text('src/renderer/index.html')
  const directives = Object.fromEntries(html.match(/Content-Security-Policy" content="([^"]+)"/)![1].split(';').map(d => d.trim().split(/\s+/)).map(([name, ...values]) => [name, values]))
  it('lets scripts run only from its own origin, and fetches and posts nothing else', () => {
    expect(directives['script-src']).toEqual(["'self'"])
    expect(directives['connect-src']).toEqual(["'self'"])
    expect(directives['base-uri']).toEqual(["'none'"])
    expect(directives['form-action']).toEqual(["'none'"])
    expect(directives['style-src']).toContain("'unsafe-inline'")
    expect(directives['img-src']).toEqual(["'self'", 'data:', 'file:', 'hw-file:'])
    expect(directives['media-src']).toContain('data:')
    expect(directives['font-src']).toEqual(["'self'", 'data:'])
  })
  it('has no inline script: the pre-paint one is an external file in public/', () => {
    expect(html).not.toMatch(/<script>/)
    expect(html).toContain('<script src="/prepaint.js"></script>')
    expect(readdirSync(join(root, 'src/renderer/public'))).toContain('prepaint.js')
  })
  const run = (stored: string | null) => {
    const root = { dataset: {} as Record<string, string>, classList: { on: null as boolean | null, toggle(_c: string, on: boolean) { this.on = on } } }
    new Function('document', 'localStorage', text('src/renderer/public/prepaint.js'))({ documentElement: root }, { getItem: () => stored })
    return { mode: root.dataset.mode, tone: root.dataset.tone, dark: root.classList.on }
  }
  it('applies the saved appearance, ignores junk, and never throws', () => {
    expect(run(JSON.stringify({ mode: 'light', tone: 'cool' }))).toEqual({ mode: 'light', tone: 'cool', dark: false })
    expect(run(JSON.stringify({ mode: 'dark' }))).toEqual({ mode: 'dark', tone: undefined, dark: true })
    expect(run(JSON.stringify({ mode: 'neon', tone: 5 }))).toEqual({ mode: undefined, tone: undefined, dark: false })
    expect(() => run('{not json')).not.toThrow()
  })
})

describe('F6: Honcho base URL, host block and inline comments', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); vi.doUnmock('node:fs/promises'); vi.doUnmock('../src/main/attach') })
  // Runs fetchHonchoNodes against fake files and a fake fetch; returns the requests it made.
  const run = async (env: string | null, config: object) => {
    vi.resetModules()
    vi.doMock('../src/main/attach', () => ({ hermesHome: () => 'HOME' }))
    vi.doMock('node:fs/promises', () => ({ readFile: async (p: string) => { const body = String(p).endsWith('.env') ? env : JSON.stringify(config); if (body === null) throw new Error('ENOENT'); return body } }))
    const calls: Array<{ url: string; auth?: string }> = []
    vi.stubGlobal('fetch', async (url: string, init: { headers: Record<string, string> }) => {
      calls.push({ url, auth: init.headers.Authorization })
      return { ok: true, json: async () => (url.includes('/card') ? { peer_card: ['ATTRIBUTE: Location: Somewhere'] } : { items: [{ id: 'c1', content: 'likes tea', created_at: '2026-01-01T00:00:00Z' }] }) }
    })
    const { fetchHonchoNodes } = await import('../src/main/graph/honcho')
    return { out: await fetchHonchoNodes(), calls }
  }
  const root = { workspace: 'ws', peerName: 'me' }

  it('posts to the cloud by default, with the key, and strips a trailing comment from it', async () => {
    const { out, calls } = await run('HONCHO_API_KEY=abc # my note\n', root)
    expect(calls[0]).toEqual({ url: 'https://api.honcho.dev/v3/workspaces/ws/peers/me/card', auth: 'Bearer abc' })
    expect(out.nodes).toHaveLength(2)
  })
  it('honours HONCHO_BASE_URL (then HONCHO_URL) and sends the cloud key only where it was pointed', async () => {
    const { calls } = await run('HONCHO_API_KEY="k#1"\nHONCHO_BASE_URL=http://honcho.lan:8000/\nHONCHO_URL=http://other\n', root)
    expect(calls.every(c => c.url.startsWith('http://honcho.lan:8000/v3/workspaces/ws/'))).toBe(true)
    expect(calls[0].auth).toBe('Bearer k#1')
    expect((await run('HONCHO_URL=http://other:1\n', root)).calls[0]).toEqual({ url: 'http://other:1/v3/workspaces/ws/peers/me/card', auth: undefined }) // self-hosted: no key needed
  })
  it('sends nothing when the address is not http(s), and nothing when there is neither key nor address', async () => {
    expect((await run('HONCHO_API_KEY=abc\nHONCHO_BASE_URL=ftp://x\n', root)).calls).toEqual([])
    expect((await run('OTHER=1\n', root)).calls).toEqual([])
  })
  it('falls back to the hermes host block for workspace and peer', async () => {
    const { calls } = await run('HONCHO_API_KEY=abc\n', { hosts: { hermes: { workspace: 'hw', peerName: 'hp' } } })
    expect(calls[0].url).toBe('https://api.honcho.dev/v3/workspaces/hw/peers/hp/card')
  })
})

// Rendering needs a DOM and a GPU the suite does not have: these three are pinned on the source text.
describe('F11, F12, F17: focus rings and subscriptions', () => {
  const css = text('src/renderer/styles/base.css')
  it('F11: a search wrapper shows the ring when its inner input has the focus', () => {
    expect(css).toMatch(/\.input:has\(input:not\(\[type=checkbox\]\):not\(\[type=radio\]\):focus-visible\), label\.row:has\(input:not\(\[type=checkbox\]\):not\(\[type=radio\]\):focus-visible\) \{ box-shadow: inset 0 0 0 1px var\(--lnh\); \}/) // a text field only: a checkbox row has its own ring
  })
  it('F12: a menu item reached by keyboard is ringed as well as filled', () => {
    expect(css).toMatch(/\.menu-item:focus-visible \{[^}]*box-shadow: inset 0 0 0 1px var\(--lnh\)/)
  })
  it('F17: no graph component subscribes to the whole view store', () => {
    for (const f of files('src/renderer/graph').filter(f => f.endsWith('.tsx'))) expect(text(f), f).not.toMatch(/useGraphView\(\)/)
  })
})
