// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { diagramSource, MdQuote, RichDiagram, StreamingContext } from '../src/renderer/chat/richMarkdown'
import { setAppearance } from '../src/renderer/ui/appearance'

// Revision 91: a reply's markdown draws callouts and diagrams, and its structure carries colour. Pele itself is exercised unmocked in
// rev91-pele.test.ts; here it is a stand-in, so a test can hold a drawing back and count the drawings asked for.

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" style="max-width:100%;height:auto;"><title>Tab flow</title><g/></svg>'
const renderAsync = vi.fn(async (_code: string, _options: unknown) => ({ svg: SVG }))
vi.mock('pele/lazy', () => ({ renderAsync: (code: string, options: unknown) => renderAsync(code, options) }))
// jsdom has no canvas to read a colour back from. Each token in each mode gets a colour of its own, so a wrong or a stale one shows.
const hex = (name: string, mode = 'dark') => `#${[...`${name} ${mode}`].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) % 0xffffff, 7).toString(16).padStart(6, '0')}`
vi.mock('../src/renderer/ui/appearance', async orig => ({
  ...(await orig<object>()),
  tokenHex: (name: string) => hex(name, document.documentElement.dataset.mode === 'light' ? 'light' : 'dark')
}))

afterEach(() => {
  cleanup(); vi.unstubAllGlobals(); setAppearance({ mode: 'dark', tone: 'warm' })
  renderAsync.mockReset(); renderAsync.mockImplementation(async () => ({ svg: SVG }))
})

// The column's width as a browser reports it: `width` px the moment the diagram's box is watched; 0 is a folded column, which reports
// nothing. Returns the report, to send again after a test changes the width. (tests/setup.ts gives jsdom an observer that never reports.)
function column(width: number) {
  const report = { again: () => {} }
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly fn: () => void) { report.again = fn }
    observe(el: Element) { Object.defineProperty(el, 'clientWidth', { value: width, configurable: true }); if (width) this.fn() }
    disconnect() {}
  })
  return report
}

// The two entries the transcript's component map adds (MD_COMPONENTS in Transcript.tsx), without its copy button.
const components = {
  blockquote: MdQuote,
  pre: (props: any) => { const source = diagramSource(props.children); return source ? createElement(RichDiagram, { code: source }) : createElement('pre', null, props.children) }
}
const tree = (text: string, streaming: boolean) =>
  createElement(StreamingContext.Provider, { value: streaming }, createElement(Markdown, { remarkPlugins: [remarkGfm], components }, text))
const draw = (text: string, streaming = false) => render(tree(text, streaming)).container
const palette = (box: HTMLElement) => decodeURIComponent(box.querySelector('img')!.getAttribute('src')!)
// Each test draws a chart of its own: drawings are kept for the life of the module.
let serial = 0
const chart = () => `flowchart LR\n  A${++serial} --> B`
const fenced = (code: string) => `\`\`\`mermaid\n${code}\n\`\`\``

describe('callouts', () => {
  it('draws each of the five kinds without its marker and keeps the markdown inside', () => {
    for (const [kind, label] of [['NOTE', 'Note'], ['TIP', 'Tip'], ['IMPORTANT', 'Important'], ['WARNING', 'Warning'], ['CAUTION', 'Caution']]) {
      const box = draw(`> [!${kind}]\n> Not **verified** yet.`)
      const alert = box.querySelector(`.md-alert[data-alert="${kind.toLowerCase()}"]`)!
      expect(alert, kind).toBeTruthy()
      expect(alert.querySelector('.md-alert-label')!.textContent).toBe(label)
      expect(alert.getAttribute('aria-label')).toBe(label)
      expect(alert.textContent).not.toContain('[!')
      expect(alert.querySelector('strong')!.textContent).toBe('verified')
      expect(box.querySelector('blockquote')).toBeNull()
      cleanup()
    }
  })

  it('takes the text after the marker as its title and still names its kind', () => {
    const titled = draw('> [!tip] Result\n> Shipped.')
    expect(titled.querySelector('.md-alert-label')!.textContent).toBe('Result')
    expect(titled.querySelector('.md-alert')!.getAttribute('aria-label')).toBe('Tip: Result')
    expect(titled.querySelector('.md-alert p')!.textContent).toBe('Shipped.')
  })

  it('leaves no empty paragraph and no blank first line behind the marker', () => {
    const apart = draw('> [!WARNING]\n>\n> Second paragraph.')
    expect([...apart.querySelectorAll('.md-alert p')].map(p => p.textContent)).toEqual(['Second paragraph.'])
    cleanup()
    const alone = draw('> [!NOTE]')
    expect(alone.querySelector('.md-alert')!.textContent!.trim()).toBe('Note')
    expect(alone.querySelector('.md-alert p')).toBeNull()
    cleanup()
    const broken = draw('> [!NOTE]  \n> Body')
    expect(broken.querySelector('.md-alert p')!.innerHTML.trim()).toBe('Body')
    expect(broken.querySelector('.md-alert br')).toBeNull()
    cleanup()
    const listed = draw('> [!note]\n> Intro:\n>\n> - first\n> - second')
    expect(listed.querySelectorAll('.md-alert li')).toHaveLength(2)
  })

  it('leaves an ordinary quote, an unknown kind and a marker that is not first as quotes', () => {
    for (const text of ['> Just a quote.', '> [!BOGUS]\n> text', '> Said first, then [!NOTE] later.', '> ---\n>\n> [!NOTE]\n> after a rule']) {
      const box = draw(text)
      expect(box.querySelector('.md-alert'), text).toBeNull()
      expect(box.querySelector('blockquote'), text).toBeTruthy()
      cleanup()
    }
    expect(draw('> [!BOGUS]\n> text').textContent).toContain('[!BOGUS]')
  })

  it('never takes a marker out of code, bold, a list, a heading or a quote within the quote', () => {
    for (const text of ['> ```\n> [!NOTE]\n> code\n> ```', '> `[!NOTE]` in code', '> **[!NOTE]** in bold', '> - [!NOTE] in a list', '> # [!NOTE] in a heading']) {
      const box = draw(text)
      expect(box.querySelector('.md-alert'), text).toBeNull()
      expect(box.textContent, text).toContain('[!NOTE]')
      cleanup()
    }
    // The inner quote is the callout; the outer one stays a quote around it.
    const nested = draw('> > [!NOTE]\n> > Inner')
    expect(nested.querySelector('blockquote > .md-alert')!.textContent).toContain('Inner')
    expect(nested.querySelectorAll('.md-alert')).toHaveLength(1)
  })
})

describe('diagrams', () => {
  beforeEach(() => { column(904) })

  it('draws a mermaid block as an image in the window\'s colours, with links and images off', async () => {
    const code = chart()
    const box = draw(fenced(code))
    await waitFor(() => expect(box.querySelector('[data-diagram="drawn"] img')).toBeTruthy())
    // 904 px of column less the frame's padding, in steps of 40.
    expect(renderAsync).toHaveBeenCalledWith(code, expect.objectContaining({ images: false, links: false, maxWidth: 880 }))
    const src = palette(box)
    expect(src.startsWith('data:image/svg+xml;charset=utf-8,<svg')).toBe(true)
    // In front of Pele's own style, each property from its own token; the background is the surface the diagram stands on.
    expect(src).toContain(`style="--pele-bg:${hex('--bg')};--pele-fg:${hex('--tx')};`)
    expect(src).toContain(`--pele-accent:${hex('--ac')};`)
    expect(src).toContain(`--pele-series-5:${hex('--chart-5')};max-width:100%`)
    expect(box.querySelector('img')!.getAttribute('alt')).toBe('Tab flow')
    expect(box.querySelector('pre')).toBeNull()
  })

  it('reads the fence\'s language in any case', async () => {
    const box = draw(`\`\`\`Mermaid\n${chart()}\n\`\`\``)
    await waitFor(() => expect(box.querySelector('[data-diagram="drawn"]')).toBeTruthy())
  })

  it('shows the source while the reply is still arriving and draws it when the reply ends', async () => {
    const text = fenced(chart())
    const view = render(tree(text, true))
    await waitFor(() => expect(view.container.querySelector('[data-diagram="source"] pre')).toBeTruthy())
    expect(renderAsync).not.toHaveBeenCalled()
    view.rerender(tree(text, false))
    await waitFor(() => expect(view.container.querySelector('[data-diagram="drawn"] img')).toBeTruthy())
    expect(renderAsync).toHaveBeenCalledTimes(1)
  })

  it('shows the source of a block that cannot be drawn', async () => {
    renderAsync.mockRejectedValueOnce(new Error('parse'))
    const broken = draw(fenced('not a diagram'))
    await waitFor(() => expect(renderAsync).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(broken.querySelector('[data-diagram="source"] pre')!.textContent).toBe('not a diagram'))
    expect(broken.querySelector('img')).toBeNull()
  })

  it('never keeps one look\'s drawing in another look\'s colours', async () => {
    const release: Array<() => void> = []
    renderAsync.mockImplementation(() => new Promise(resolve => { release.push(() => resolve({ svg: SVG })) }))
    const box = draw(fenced(chart()))
    await waitFor(() => expect(release).toHaveLength(1))
    // The look changes while the dark drawing is still being made.
    act(() => setAppearance({ mode: 'light' }))
    await waitFor(() => expect(release).toHaveLength(2))
    await act(async () => { release.forEach(done => done()) })
    await waitFor(() => expect(palette(box)).toContain(`--pele-fg:${hex('--tx', 'light')};`))
    // Back to dark: what was kept for dark is dark, and is not drawn a second time.
    act(() => setAppearance({ mode: 'dark' }))
    await waitFor(() => expect(palette(box)).toContain(`--pele-fg:${hex('--tx', 'dark')};`))
    expect(palette(box)).not.toContain(hex('--tx', 'light'))
    expect(renderAsync).toHaveBeenCalledTimes(2)
  })

  it('waits for a column that has no width, then draws for the width it gets', async () => {
    const report = column(0)
    const box = draw(fenced(chart()))
    await waitFor(() => expect(box.querySelector('[data-diagram="source"]')).toBeTruthy())
    await act(async () => { report.again() })
    expect(renderAsync).not.toHaveBeenCalled()
    Object.defineProperty(box.querySelector('[data-diagram]')!, 'clientWidth', { value: 400, configurable: true })
    await act(async () => { report.again() })
    await waitFor(() => expect(box.querySelector('[data-diagram="drawn"]')).toBeTruthy())
    expect(renderAsync).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ maxWidth: 360 }))
  })

  it('leaves every other code block as code', () => {
    const box = draw('```ts\nconst a = 1\n```\n\n```\nplain\n```')
    expect(box.querySelectorAll('pre')).toHaveLength(2)
    expect(box.querySelector('[data-diagram]')).toBeNull()
    expect(renderAsync).not.toHaveBeenCalled()
  })
})

describe('the transcript and its stylesheet', () => {
  const css = readFileSync('src/renderer/styles/base.css', 'utf8')
  const transcript = readFileSync('src/renderer/chat/Transcript.tsx', 'utf8')

  it('gives each heading level its own treatment and structure marks the accent', () => {
    expect(css).toMatch(/\.prose-hw h1 \{[^}]*color: var\(--act\)/)
    expect(css).toMatch(/\.prose-hw h2 \{[^}]*box-shadow: inset 3px 0 0 var\(--ac\)/)
    expect(css).toMatch(/\.prose-hw h3 \{[^}]*color: var\(--md-sub\)/)
    // The sub-heading's hue is the one the accent does not have, in both tones.
    const tokens = readFileSync('src/renderer/styles/shell-tokens.css', 'utf8')
    expect(tokens).toContain('--md-sub: var(--g-new);')
    expect(tokens).toContain('[data-tone="cool"] { --md-sub: var(--g-active-ink); }')
    expect(css).toMatch(/\.prose-hw h4 \{[^}]*text-transform: uppercase/)
    expect(css).toMatch(/\.prose-hw li::marker \{[^}]*color: var\(--act\)/)
    expect(css).toMatch(/\.prose-hw th \{[^}]*color: var\(--act\)/)
  })

  it('colours a callout by what it says, on a solid card', () => {
    for (const [kind, token] of [['tip', '--ps'], ['important', '--act'], ['warning', '--ng'], ['caution', '--rk']]) {
      expect(css).toContain(`.prose-hw .md-alert[data-alert='${kind}'] { --alert: var(${token}); }`)
    }
    // Solid: a diagram inside reads the fill as its surface, and the label keeps its contrast in the light mode.
    expect(css).toMatch(/\.prose-hw \.md-alert \{ --alert: var\(--nu\);[^}]*background: color-mix\(in oklab, var\(--alert\) 9%, var\(--sf\)\)/)
  })

  it('wires both into the reply\'s markdown and still renders no raw HTML', () => {
    expect(transcript).toContain('blockquote: MdQuote')
    expect(transcript).toContain('diagramSource(props.children)')
    expect(transcript).toContain('<StreamingContext.Provider value={streaming}>')
    for (const file of ['src/renderer/chat/Transcript.tsx', 'src/renderer/chat/richMarkdown.tsx', 'src/renderer/chat/Diagram.tsx']) {
      const source = readFileSync(file, 'utf8')
      expect(source, file).not.toContain('dangerouslySetInnerHTML')
      expect(source, file).not.toContain('rehype-raw')
    }
  })
})
