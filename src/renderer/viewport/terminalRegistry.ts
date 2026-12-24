/** Registry of live terminal tab handles, kept separate from @xterm/xterm so cold boot and popout windows stay free of xterm until a terminal opens. */
export interface LiveTerminal {
  /** Settles once the tab's shell has been started for the first time. */
  ready: Promise<void>
  /** Everything on the screen and in the scrollback, as plain text. */
  text(): string
  /** Types a command and Enter, then waits until the prompt is back or `waitMs` has passed. */
  run(command: string, waitMs: number): Promise<{ output: string; finished: boolean; truncated: boolean }>
  /** Types text exactly as given (no Enter is added), the way keys arrive from the keyboard. */
  type(text: string): { typed: number }
  hasSelection(): boolean
  selection(): string
  copy(): void
  paste(): void
  selectAll(): void
  clear(): void
  /** A command is running in the shell (the prompt is not back); closing the tab would end it. */
  busy(): boolean
  focus(): void
  /** The tab became visible: take its size and, unless the user is typing somewhere else, the keyboard. */
  show(): void
  /** It was carried into another window. */
  moved(): void
  /** The appearance changed: read the colours again. */
  retheme(): void
  dispose(): void
}

const live = new Map<string, LiveTerminal>()
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

export const terminalFor = (id: string): LiveTerminal | undefined => live.get(id)
export const registerTerminal = (id: string, terminal: LiveTerminal | null): void => {
  if (terminal) live.set(id, terminal)
  else live.delete(id)
}

/** The terminal of a tab that was just opened: its screen is mounted a moment after the tab exists. */
export async function terminalReady(id: string): Promise<LiveTerminal> {
  for (let waited = 0; waited < 5000 && !live.has(id); waited += 100) await sleep(100)
  const terminal = live.get(id)
  if (!terminal) throw new Error('this terminal has not been opened yet; activate it first')
  await terminal.ready
  return terminal
}
