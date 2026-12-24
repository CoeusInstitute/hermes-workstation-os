import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { tokenHex } from '../ui/appearance'
import { bufferText, commandFinished, keyAction, shellBusy, tailText } from './terminalLogic'
import { type LiveTerminal, registerTerminal, terminalFor, terminalReady } from './terminalRegistry'
import { useTabs } from './useTabs'
import { hostOf } from '../ui/host'

export { type LiveTerminal, terminalFor, terminalReady }

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

// ---- the screen ----

// xterm wants concrete colours; each one is read from a design token, so no colour is stated here.
const THEME: Record<string, string> = {
  background: '--sunk', foreground: '--tx2', cursor: '--ac', cursorAccent: '--sunk',
  selectionBackground: '--term-select', selectionInactiveBackground: '--sf2',
  scrollbarSliderBackground: '--ln', scrollbarSliderHoverBackground: '--ln2', scrollbarSliderActiveBackground: '--ln2',
  black: '--term-black', red: '--term-red', green: '--term-green', yellow: '--term-yellow',
  blue: '--term-blue', magenta: '--term-magenta', cyan: '--term-cyan', white: '--term-white',
  brightBlack: '--term-bright-black', brightRed: '--term-bright-red', brightGreen: '--term-bright-green', brightYellow: '--term-bright-yellow',
  brightBlue: '--term-bright-blue', brightMagenta: '--term-bright-magenta', brightCyan: '--term-bright-cyan', brightWhite: '--term-bright-white'
}
const readTheme = () => Object.fromEntries(Object.entries(THEME).map(([slot, token]) => [slot, tokenHex(token)]))

const QUIET_MS = 500 // no output for this long, and the prompt back, is a finished command
const FONT_SIZE = 13

/** xterm draws in one animation frame at a time and asks for no other while one is owed. One asked of a window that has closed since never
 *  comes, and the terminal would stand still: the shell answers, nothing is drawn. No public way to drop it (6.0.0). */
const staleFrame = (term: Terminal): void => (term as unknown as { _core?: { _renderService?: { _renderDebouncer?: { dispose(): void } } } })._core?._renderService?._renderDebouncer?.dispose()

/** Puts a terminal into `host` and starts the tab's PowerShell behind it. */
export function mountTerminal(id: string, host: HTMLElement): LiveTerminal {
  const family = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'monospace'
  const term = new Terminal({ fontFamily: family, fontSize: FONT_SIZE, lineHeight: 1.3, cursorBlink: true, cursorStyle: 'bar', scrollback: 5000, theme: readTheme() })
  const fit = new FitAddon()
  term.loadAddon(fit)

  let gone = false
  let dead = true // no shell yet
  let chunks = 0
  let lastData = 0

  const refit = () => { if (!gone && term.element && host.offsetWidth > 0 && host.offsetHeight > 0) fit.fit() }
  const flush = () => new Promise<void>(resolve => term.write('', resolve))
  const note = (text: string) => term.write(`\r\n\x1b[90m[${text}]\x1b[0m\r\n`)

  let starting = false
  const start = async () => {
    if (starting) return // Enter pressed twice while the shell is coming up is still one shell
    starting = true
    try {
      const tab = useTabs.getState().tabs.find(t => t.id === id)
      await window.term.start(id, term.cols, term.rows, tab?.kind === 'terminal' ? tab.cwd : undefined)
      dead = false
    } catch (error) {
      note(`PowerShell could not be started: ${String((error as Error)?.message ?? error)}. Press Enter to try again.`)
    } finally {
      starting = false
    }
  }
  // Everything typed takes this one path, whoever types: the keyboard, a paste, or Hermes over the tab bridge.
  const send = (data: string) => {
    if (gone) return
    if (!dead) return window.term.input(id, data)
    if (data.includes('\r')) { term.reset(); void start() } // Enter in a tab whose shell has exited starts a new one
  }

  const copy = () => { const text = term.getSelection(); if (text) { void window.shell.copy(text); term.clearSelection() } }
  const paste = () => { void window.shell.paste().then(text => { if (text && !gone) term.paste(text) }).catch(() => {}) }

  term.onData(send)
  term.onResize(({ cols, rows }) => { if (!dead) window.term.resize(id, cols, rows) })
  term.attachCustomKeyEventHandler(event => {
    const action = keyAction(event, term.hasSelection())
    if (action === 'shell') return true
    if (action === 'copy') { event.preventDefault(); copy() }
    if (action === 'paste') { event.preventDefault(); paste() }
    return false // an app shortcut is left alone here and reaches the window's own handlers
  })

  const offData = window.term.onData(chunk => { if (chunk.id !== id) return; chunks += 1; lastData = Date.now(); term.write(chunk.data) })
  const offExit = window.term.onExit(exit => {
    if (exit.id !== id) return
    dead = true
    note(`PowerShell exited with code ${exit.code}. Press Enter to start it again.`)
  })
  let observer = new ResizeObserver(refit)

  const focusUnlessTyping = () => {
    const at = hostOf(host).document.activeElement as HTMLElement | null // by shape, not `instanceof`: a field may have been made in a popup's own window
    const typing = at && !host.contains(at) && (at.tagName === 'TEXTAREA' || at.tagName === 'INPUT' || at.isContentEditable)
    if (!typing) term.focus()
  }

  // The cell size is measured when the terminal is opened, so the font has to be there first.
  const ready = document.fonts.load(`${FONT_SIZE}px ${family.split(',')[0]}`).catch(() => {}).then(async () => {
    if (gone) return
    term.open(host)
    observer.observe(host)
    refit()
    await start()
    if (!gone && host.offsetWidth > 0) focusUnlessTyping()
  })

  const terminal: LiveTerminal = {
    ready,
    text: () => bufferText(term.buffer.active),
    async run(command, waitMs) {
      if (dead) throw new Error('the shell in this tab has exited; run canvas type "\\r" to start a new one (its working directory and variables are gone), then canvas run again')
      await flush()
      const marker = term.registerMarker(0) // the prompt line the command is typed on; it survives scrolling
      const from = () => (marker && !marker.isDisposed && marker.line >= 0 ? marker.line : 0)
      const before = chunks
      const started = Date.now()
      send(`${command.replace(/\r?\n/g, '\r')}\r`)
      let finished = false
      while (!finished && !gone && !dead && Date.now() - started < waitMs) {
        await sleep(100)
        if (chunks === before || Date.now() - lastData < QUIET_MS) continue
        await flush()
        finished = commandFinished(bufferText(term.buffer.active, from()))
      }
      await flush()
      const { text, truncated } = tailText(bufferText(term.buffer.active, from()))
      marker?.dispose()
      return { output: text, finished, truncated }
    },
    type(text) {
      // Nothing but Enter does anything in a dead shell: say so instead of answering that text was typed.
      if (dead && !text.includes('\r')) throw new Error('the shell in this tab has exited, so nothing was typed; run canvas type "\\r" to start a new one')
      send(text); return { typed: text.length }
    },
    hasSelection: () => term.hasSelection(),
    selection: () => term.getSelection(),
    copy,
    paste,
    selectAll: () => term.selectAll(),
    clear: () => term.clear(),
    busy: () => !dead && shellBusy(bufferText(term.buffer.active)),
    focus: () => term.focus(),
    show() { refit(); if (term.element) focusUnlessTyping() },
    moved() {
      if (gone || !term.element) return
      term.open(host) // opened again, it only takes the window it stands in now: it draws and measures by that one
      staleFrame(term)
      observer.disconnect()
      observer = new (hostOf(host).ResizeObserver)(refit)
      observer.observe(host)
      refit(); term.refresh(0, term.rows - 1); focusUnlessTyping()
    },
    retheme() { term.options.theme = readTheme() },
    dispose() {
      gone = true
      registerTerminal(id, null)
      observer.disconnect()
      offData()
      offExit()
      window.term.kill(id)
      term.dispose()
    }
  }
  registerTerminal(id, terminal)
  return terminal
}
