import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { markdown } from '@codemirror/lang-markdown'
import { python } from '@codemirror/lang-python'
import { EditorView } from '@codemirror/view'
import CodeMirror from '@uiw/react-codemirror'
import { useEffect, useMemo, useRef } from 'react'
import { extension } from '../../shared/canvasFiles'
import { useHost } from '../ui/host'
import { highlight } from './highlight'
import { fileIndentation } from './codeEditorIndentation'

const theme = EditorView.theme({
  '&': { backgroundColor: 'var(--sunk)', color: 'var(--tx)', fontSize: '13px', height: '100%' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)' },
  '.cm-content': { caretColor: 'var(--ac)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--ac)' },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { backgroundColor: 'var(--acs)' },
  '.cm-gutters': { backgroundColor: 'var(--sb)', color: 'var(--tx3)', border: 'none' }
})

const language = (path: string) => {
  const ext = extension(path)
  if (ext === 'md') return [markdown()]
  if (['ts', 'tsx', 'js', 'jsx', 'mjs'].includes(ext)) return [javascript({ typescript: ext === 'ts' || ext === 'tsx', jsx: ext === 'tsx' || ext === 'jsx' })]
  if (ext === 'json') return [json()]
  if (ext === 'py') return [python()]
  return []
}

/** Lazy-loaded CodeMirror editor so non-code viewers (images, PDFs, PPTX, XLSX, DOCX, ZIP, audio/video) never parse ~600 KB of editor bundles. */
export default function CodeEditor({
  path,
  value,
  readOnly,
  onChange
}: {
  path: string
  value: string
  readOnly: boolean
  onChange(value: string): void
}) {
  const extensions = useMemo(() => [theme, highlight, EditorView.lineWrapping, ...language(path), fileIndentation(path, value)], [path]) // eslint-disable-line react-hooks/exhaustive-deps -- indentation comes from the file as opened
  const { document: root } = useHost()
  const view = useRef<EditorView | null>(null)
  useEffect(() => { view.current?.setRoot(root) }, [root]) // carried to another window with its undo steps, caret and scroll: it listens and measures there now
  return (
    <CodeMirror
      root={root}
      onCreateEditor={made => { view.current = made }}
      value={value}
      height="100%"
      className="h-full"
      theme="none"
      editable={!readOnly}
      extensions={extensions}
      basicSetup={{ highlightActiveLine: false, highlightActiveLineGutter: false, syntaxHighlighting: false }}
      onChange={v => { if (!readOnly) onChange(v) }}
    />
  )
}
