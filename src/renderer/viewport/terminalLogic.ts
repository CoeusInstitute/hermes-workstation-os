/** The parts of a terminal tab that need no screen: what a key means, how the buffer reads as text, when a command is done. */

export const MAX_TEXT = 20_000
/** The end of a long text: in a terminal the newest lines are the ones that matter. */
export const tailText = (text: string, max = MAX_TEXT): { text: string; truncated: boolean } =>
  text.length > max ? { text: text.slice(-max), truncated: true } : { text, truncated: false }

export interface BufferLike { length: number; getLine(y: number): { isWrapped: boolean; translateToString(trimRight?: boolean): string } | undefined }

/** The buffer from line `from` on as text: a line the terminal wrapped is one line again, and the empty rows under the
 *  cursor are dropped. */
export function bufferText(buffer: BufferLike, from = 0): string {
  const lines: string[] = []
  for (let y = Math.max(0, from); y < buffer.length; y++) {
    const line = buffer.getLine(y)
    if (!line) continue
    const text = line.translateToString(true)
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text
    else lines.push(text)
  }
  while (lines.length && !lines[lines.length - 1]) lines.pop()
  return lines.join('\n')
}

const PROMPT = /^PS [^>\n]*> ?$/
/** Whether what a command left on screen ends with PowerShell's own prompt again, on a line after the command's.
 *  shortcut: recognises the standard `PS <path>>` prompt only; with a custom prompt a run reports `finished: false` at its
 *  time limit and the output is still complete. Teach it the new shape if the prompt is ever changed. */
export function commandFinished(output: string): boolean {
  const lines = output.split('\n')
  return lines.length >= 2 && PROMPT.test(lines[lines.length - 1])
}

/** Whether the shell on this screen is running something: text is on it and its last line is not a bare prompt. A fresh
 *  shell (nothing yet) and one at its prompt are idle. */
export const shellBusy = (screen: string): boolean => screen !== '' && !commandFinished(`\n${screen}`)

export type KeyAction = 'copy' | 'paste' | 'app' | 'shell'
// Shortcuts that belong to the window in every tab: new tab, close tab, palette, new session, columns, settings.
const APP_KEYS = new Set(['t', 'w', 'k', 'n', 'b', ','])
/** What a key press in the terminal means before the shell sees it. Ctrl+C copies only while text is selected; without a
 *  selection it stays the interrupt it is in every console. */
export function keyAction(e: { type: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; key: string }, hasSelection: boolean): KeyAction {
  if (e.type !== 'keydown') return 'shell'
  const key = e.key.toLowerCase()
  if (e.shiftKey && !e.ctrlKey && !e.altKey && key === 'insert') return 'paste'
  if (!e.ctrlKey) return 'shell'
  if (e.altKey) return key === 'b' && !e.shiftKey ? 'app' : 'shell'
  if (key === 'tab') return 'app' // Ctrl+Tab moves between open conversations, with or without Shift
  if (key === 'c') return e.shiftKey || hasSelection ? 'copy' : 'shell'
  if (key === 'v') return 'paste'
  return !e.shiftKey && APP_KEYS.has(key) ? 'app' : 'shell'
}
