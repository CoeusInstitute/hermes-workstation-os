// Markdown reads a backslash before punctuation as an escape, so `C:\Users\me\.hermes` lost a separator (also before _ @ $ < and others).
// The pattern is native Desktop's (lib/markdown-preprocess.ts), here over link destinations and globs too.
const WINDOWS_PATH = /(?<![\w\\/])(?:[a-z]:|%\w+%|\$env:\w+|~)\\(?:<(?!br\b|\/)[^<>\n]*>|(?<=\\)\*(?!\*)|(?!\][[(])[^\s<>"'`|*?]|(?<![.,;:!?)]) (?=(?:[^\s\\<>"'`|*?:%$~[\],;]+ ){0,3}[^\s\\<>"'`|*?:%$~[\],;]+\\))*/gi

const literal = (path: string): string => path.replace(/(?<!\\)\\(_+|[!-/:-@[\]-`{-~]|$)/g, (_, next: string) => `\\\\${next.replace(/./g, '\\$&')}`)

/** A remark plugin: where a Windows path stands outside code, the text is parsed again with its separators kept. */
export function remarkWindowsPaths(this: { parse(text: string): any }) {
  return (tree: any, file: unknown) => {
    const code: Array<[number, number]> = []
    const walk = (node: any): void => {
      if (node.type === 'code' || node.type === 'inlineCode' || node.type === 'html') code.push([node.position.start.offset, node.position.end.offset])
      else node.children?.forEach(walk)
    }
    walk(tree)
    const source = String(file)
    const kept = source.replace(WINDOWS_PATH, (path: string, at: number) => (code.some(([from, to]) => at >= from && at < to) ? path : literal(path)))
    return kept === source ? undefined : this.parse(kept)
  }
}
