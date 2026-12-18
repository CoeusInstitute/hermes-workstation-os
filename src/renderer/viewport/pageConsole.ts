/** What the console dock was asked to run: the page's own evaluation, with the value made displayable and capped. */
export function consoleScript(code: string): string {
  return `(async () => {
    try {
      const value = (0, eval)(${JSON.stringify(code)})
      const settled = await Promise.resolve(value)
      const shown = typeof settled === 'string' ? settled : JSON.stringify(settled)
      return JSON.stringify({ ok: true, value: String(shown).slice(0, 4000) })
    } catch (error) {
      return JSON.stringify({ ok: false, error: String((error && error.message) || error) })
    }
  })()`
}

/** The same without `eval`, for a page whose own policy forbids it: the code is part of the script, as one expression or as statements. */
export function inlineConsoleScript(code: string, form: 'expression' | 'statements'): string {
  return `(async () => {
    try {
      const settled = await (async () => ${form === 'expression' ? `(\n${code}\n)` : `{\n${code}\n}`})()
      const shown = typeof settled === 'string' ? settled : JSON.stringify(settled)
      return JSON.stringify({ ok: true, value: String(shown).slice(0, 4000) })
    } catch (error) {
      return JSON.stringify({ ok: false, error: String((error && error.message) || error) })
    }
  })()`
}

export interface ConsoleLine { level: 'debug' | 'info' | 'warn' | 'error'; text: string; at: number }
const LEVELS: ConsoleLine['level'][] = ['debug', 'info', 'warn', 'error']

/** One console message from the guest page, normalised and capped. */
export function consoleLine(level: unknown, message: unknown): ConsoleLine {
  const n = typeof level === 'number' ? level : Number(level)
  return { level: LEVELS[Number.isFinite(n) ? Math.min(3, Math.max(0, n)) : 1]!, text: String(message ?? '').slice(0, 600), at: Date.now() }
}
