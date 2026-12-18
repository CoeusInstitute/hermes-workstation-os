import { CircleAlert, Info, Lightbulb, OctagonAlert, TriangleAlert } from 'lucide-react'
import { Children, cloneElement, createContext, isValidElement, lazy, type ReactNode, Suspense, useContext } from 'react'

// What a reply's markdown draws beyond text (revision 91): a callout for `> [!KIND]` and a diagram for a ```mermaid block, both of which
// native Desktop draws and Hermes is told it may write. Neither renders raw HTML (docs/areas/design-system.md, rule 10).

const ALERTS = {
  note: { Icon: Info, label: 'Note' },
  tip: { Icon: Lightbulb, label: 'Tip' },
  important: { Icon: CircleAlert, label: 'Important' },
  warning: { Icon: TriangleAlert, label: 'Warning' },
  caution: { Icon: OctagonAlert, label: 'Caution' }
} as const
type AlertKind = keyof typeof ALERTS

// GitHub's marker, alone on the first line. Text after it on that line is the callout's own title (Obsidian's form).
const MARKER = /^\s*\[!(note|tip|important|warning|caution)\][ \t]*([^\n]*)\n?/i
const blank = (node: ReactNode) => typeof node === 'string' && !node.trim()

const plainText = (node: ReactNode): string => {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(plainText).join('')
  if (isValidElement(node)) return plainText((node.props as { children?: ReactNode }).children)
  return ''
}

/** A blockquote, or the callout it asks to be. The marker counts only as the first plain words of the quote's first paragraph: one inside
 *  code, bold, a list, a heading or a quote within the quote is that thing's own text and is left alone. */
export function MdQuote({ node: _node, children, ...rest }: { node?: unknown; children?: ReactNode }) {
  const kids = Children.toArray(children)
  const at = kids.findIndex(kid => !blank(kid))
  const first = kids[at]
  const words = isValidElement(first) && first.type === 'p' ? Children.toArray((first.props as { children?: ReactNode }).children) : []
  const m = typeof words[0] === 'string' ? words[0].match(MARKER) : null
  if (!isValidElement(first) || !m) return <blockquote {...rest}>{children}</blockquote>

  const kind = m[1].toLowerCase() as AlertKind
  const { Icon, label } = ALERTS[kind]
  const titleNodes: ReactNode[] = []
  const headText = m[2]
  if (headText.trim()) titleNodes.push(headText)
  let body: ReactNode[]
  if (m[0].endsWith('\n')) {
    body = [(words[0] as string).slice(m[0].length), ...words.slice(1)]
  } else {
    // Inline markdown on the callout title line (e.g. `> [!WARNING] Check \`config.yaml\` first\n> Details`): collect inline nodes up to the first newline or <br>.
    body = []
    let inTitle = true
    for (let i = 1; i < words.length; i += 1) {
      const part = words[i]
      if (!inTitle) { body.push(part); continue }
      if (isValidElement(part) && part.type === 'br') { inTitle = false; continue }
      if (typeof part === 'string') {
        const nl = part.indexOf('\n')
        if (nl >= 0) {
          if (part.slice(0, nl)) titleNodes.push(part.slice(0, nl))
          if (part.slice(nl + 1)) body.push(part.slice(nl + 1))
          inTitle = false
          continue
        }
      }
      titleNodes.push(part)
    }
  }
  const titlePlain = plainText(titleNodes).trim()
  // A marker that ended its line with a hard break leaves the break behind: it is not the body's first line.
  if (!body[0]) { body.shift(); if (isValidElement(body[0]) && body[0].type === 'br') body.shift() }
  return (
    <div className="md-alert" data-alert={kind} role="note" aria-label={titlePlain ? `${label}: ${titlePlain}` : label}>
      <div className="md-alert-label"><Icon size={14} strokeWidth={1.5} aria-hidden="true" /><span>{titlePlain ? titleNodes : label}</span></div>
      {body.some(part => !blank(part)) ? cloneElement(first, undefined, ...body) : null}
      {kids.slice(at + 1)}
    </div>
  )
}

/** The source of a ```mermaid block, given what markdown hands a `pre`; null for every other block. */
export function diagramSource(children: ReactNode): string | null {
  const code = isValidElement(children) ? children.props as { className?: string; children?: ReactNode } : null
  if (!code || !/\blanguage-mermaid\b/i.test(code.className ?? '')) return null
  return String(code.children ?? '').trim() || null
}

/** Whether the reply being drawn is still arriving: a diagram half written does not parse, so its source is shown until the end. */
export const StreamingContext = createContext(false)

const Diagram = lazy(() => import('./Diagram'))

export function RichDiagram({ code }: { code: string }) {
  const streaming = useContext(StreamingContext)
  return <Suspense fallback={<pre><code>{code}</code></pre>}><Diagram code={code} streaming={streaming} /></Suspense>
}
