import { useEffect, useRef, useState } from 'react'
import { cssToHex, tokenHex, useAppearance } from '../ui/appearance'
import { useHost } from '../ui/host'

// Pele draws Mermaid syntax as plain SVG (the engine native Desktop uses) and takes its colours from `--pele-*` properties. The drawing is
// shown as an <img>: a document of its own, with no script and no reach into this window, so the tokens are resolved to colours here.
const PALETTE: ReadonlyArray<readonly [string, string]> = [
  ['fg', '--tx'], ['muted', '--tx3'], ['line', '--tx2'], ['surface', '--sf'], ['surface-alt', '--sf3'],
  ['border', '--ln2'], ['accent', '--ac'], ['critical', '--rk'],
  ['series-1', '--chart-1'], ['series-2', '--chart-2'], ['series-3', '--chart-3'], ['series-4', '--chart-4'], ['series-5', '--chart-5']
]
const PAD = 12
const STEP = 40
const KEPT = 32
// Drawn once per look, surface, width and source: a conversation is drawn again on every return to it.
const drawn = new Map<string, string>()
const palettes = new Map<string, string>()

/** The window's colours as Pele's properties. Resolved once per look: the tokens depend on nothing else, and each one costs a style pass. */
function palette(look: string): string {
  let vars = palettes.get(look)
  if (!vars) { vars = PALETTE.map(([name, token]) => `--pele-${name}:${tokenHex(token)}`).join(';'); palettes.set(look, vars) }
  return vars
}

/** The colour a diagram stands on: the nearest surface behind it that is painted solid (a tint or glass shows what is behind it). Pele
 *  fills its labels with it, so it has to be the real one. */
function surface(el: HTMLElement | null): string {
  for (let at = el?.parentElement; at; at = at.parentElement) {
    const fill = getComputedStyle(at).backgroundColor
    if (fill && fill !== 'transparent' && !fill.startsWith('rgba(') && !fill.includes('/')) return cssToHex(fill)
  }
  return tokenHex('--bg')
}

const decodeXmlTitle = (s: string): string =>
  s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")

export default function Diagram({ code, streaming }: { code: string; streaming: boolean }) {
  const look = useAppearance()
  const box = useRef<HTMLDivElement>(null)
  const host = useHost()
  // The drawing of the last visit stands until this one is checked, so a conversation does not reopen on the source and jump.
  const [svg, setSvg] = useState(() => [...drawn].reverse().find(([key]) => key.startsWith(`${look.mode} ${look.tone} `) && key.endsWith(`\n${code}`))?.[1] ?? '')
  // The room a drawing has: the column's width in steps of 40 px, so dragging the column does not draw at every pixel. Unknown while the box
  // has no width (a folded column, a conversation behind another): laid out then, a chart would be drawn for no width and stay that way.
  const [room, setRoom] = useState<number>()

  useEffect(() => {
    const el = box.current
    if (!el) return
    const seen = new host.ResizeObserver(() => { if (el.clientWidth > 0) setRoom(Math.max(STEP, Math.floor((el.clientWidth - PAD * 2) / STEP) * STEP)) })
    seen.observe(el)
    return () => seen.disconnect()
  }, [host])

  useEffect(() => {
    if (streaming) { setSvg(''); return } // a diagram still being written does not parse
    if (!room) return
    // Colours, surface and key are read together, before anything is awaited: a look that changes meanwhile cannot be mixed into this drawing.
    const looks = `${look.mode} ${look.tone}`
    const ground = surface(box.current)
    const vars = `--pele-bg:${ground};${palette(looks)}`
    const key = `${looks} ${ground} ${room}\n${code}`
    const kept = drawn.get(key)
    if (kept) { setSvg(kept); return }
    let live = true
    const fonts = getComputedStyle(document.documentElement)
    void import('pele/lazy')
      // Links and images off: a diagram is something to look at, and it never fetches.
      .then(pele => pele.renderAsync(code, {
        images: false, links: false, maxWidth: room,
        fontFamily: fonts.getPropertyValue('--font-sans').trim() || 'sans-serif',
        fontFamilyMono: fonts.getPropertyValue('--font-mono').trim() || 'monospace'
      }))
      .then(({ svg: plain }) => {
        // Pele's root carries a style attribute; the palette goes in front of it.
        const themed = plain.replace(/^<svg\b[^>]*?\sstyle="/, root => `${root}${vars};`)
        if (!drawn.has(key) && drawn.size >= KEPT) drawn.delete(drawn.keys().next().value as string)
        drawn.set(key, themed)
        if (live) setSvg(themed)
      })
      .catch(() => { if (live) setSvg('') }) // not something Pele can draw: the source is shown
    return () => { live = false }
  }, [code, streaming, look, room])

  const rawTitle = svg.match(/<title[^>]*>([^<]+)<\/title>/)?.[1]
  return (
    <div ref={box} data-diagram={svg ? 'drawn' : 'source'}>
      {svg
        // Pele writes a diagram's own title as the root's <title>: that is its name for a screen reader.
        ? (
          <div className="md-diagram">
            <img alt={rawTitle ? decodeXmlTitle(rawTitle) : 'Diagram'} draggable={false} className="mx-auto block h-auto max-h-[460px] max-w-full" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} />
          </div>
        )
        : <pre><code>{code}</code></pre>}
    </div>
  )
}
