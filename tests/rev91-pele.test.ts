import { renderAsync } from 'pele/lazy'
import { describe, expect, it } from 'vitest'

// Revision 91: what Diagram.tsx relies on from Pele itself, with nothing standing in for it. A Pele update that changes one of these fails here.

const OFF = { images: false, links: false }

describe('pele, as the transcript uses it', () => {
  it('opens its SVG with a style attribute the palette can be put in front of', async () => {
    const { svg } = await renderAsync('flowchart LR\n  A[Start] --> B{Choice}\n  B -- yes --> C[Done]', OFF)
    // The same expression Diagram.tsx themes with.
    const themed = svg.replace(/^<svg\b[^>]*?\sstyle="/, root => `${root}--pele-bg:#000000;`)
    expect(themed).not.toBe(svg)
    expect(themed).toMatch(/^<svg\b[^>]*\sstyle="--pele-bg:#000000;/)
    expect(svg).toContain('Start')
  })

  it('draws hostile text as text: no script, handler, link, image or foreign markup', async () => {
    const { svg } = await renderAsync([
      'flowchart TD',
      '  A["<img src=x onerror=\'window.__pwned=1\'>label"] --> B["<script>window.__pwned=2</script>ok"]',
      '  click A href "javascript:window.__pwned=3"',
      '  click B href "https://example.com/?leak=1"'
    ].join('\n'), OFF)
    expect(svg).not.toMatch(/<script|<img|<image\b|<a\b|<foreignObject|\son[a-z]+\s*=|javascript:|https?:\/\/example/i)
    expect(svg).toContain('label')
  })

  it('narrows a chart to the room it is given', async () => {
    const wide = 'flowchart LR\n  A[One step] --> B[Another step] --> C[A third step] --> D[A fourth step] --> E[The last step]'
    const free = await renderAsync(wide, OFF)
    const tight = await renderAsync(wide, { ...OFF, maxWidth: 320 })
    expect(free.width).toBeGreaterThan(320)
    expect(tight.width).toBeLessThanOrEqual(320)
  })

  it('refuses what is not a diagram, so the source can be shown', async () => {
    await expect(renderAsync('this is not a diagram at all', OFF)).rejects.toThrow()
  })
})
