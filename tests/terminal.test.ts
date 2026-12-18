import { beforeEach, describe, expect, it } from 'vitest'
import { clampSize, powershellPath, terminalEnv } from '../src/main/terminal'
import { workstationTag } from '../src/renderer/chat/transcriptLogic'
import { bufferText, commandFinished, keyAction, tailText } from '../src/renderer/viewport/terminalLogic'
import { close, isAgentTab, openTerminal, tabTitle, useTabs } from '../src/renderer/viewport/useTabs'

beforeEach(() => useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {} }))

describe('terminal tabs in the tab strip', () => {
  it('every terminal is a new tab, numbered so two can be told apart', () => {
    openTerminal()
    openTerminal()
    const [, first, second] = useTabs.getState().tabs
    expect([tabTitle(first), tabTitle(second)]).toEqual(['PowerShell', 'PowerShell 2'])
    expect(useTabs.getState().active).toBe(second.id)
    close(second.id)
    openTerminal()
    expect(tabTitle(useTabs.getState().tabs[2])).toBe('PowerShell 2')
  })

  it('is saved as a tab, without anything of the shell', () => {
    openTerminal()
    const saved = JSON.parse(localStorage.getItem('hermes-workstation:v1:tabs')!).state.tabs[1]
    expect(saved).toEqual({ id: saved.id, kind: 'terminal', n: 1 })
  })

  it('is a tab Hermes is told about and may drive', () => {
    expect(isAgentTab({ kind: 'terminal' })).toBe(true)
    const tabs = [{ id: 'graph', n: 1, kind: 'graph', title: 'Graph', active: false }, { id: 't', n: 2, kind: 'terminal', title: 'PowerShell', active: true }, { id: 's', n: 3, kind: 'settings', title: 'Settings', active: false }]
    expect(workstationTag(tabs, [])).toContain('In view: tab 2.\n1 graph\n2 terminal PowerShell (in view)]')
  })
})

describe('keys in a terminal', () => {
  const key = (k: string, mods: Partial<{ ctrlKey: boolean; shiftKey: boolean; altKey: boolean; type: string }> = {}) =>
    ({ type: 'keydown', ctrlKey: false, shiftKey: false, altKey: false, key: k, ...mods })

  it('Ctrl+C copies a selection and is the interrupt without one', () => {
    expect(keyAction(key('c', { ctrlKey: true }), true)).toBe('copy')
    expect(keyAction(key('c', { ctrlKey: true }), false)).toBe('shell')
    expect(keyAction(key('C', { ctrlKey: true, shiftKey: true }), false)).toBe('copy')
  })

  it('Ctrl+V, Ctrl+Shift+V and Shift+Insert paste', () => {
    expect(keyAction(key('v', { ctrlKey: true }), false)).toBe('paste')
    expect(keyAction(key('V', { ctrlKey: true, shiftKey: true }), false)).toBe('paste')
    expect(keyAction(key('Insert', { shiftKey: true }), false)).toBe('paste')
  })

  it('leaves the window its own shortcuts and the shell everything else', () => {
    for (const k of ['t', 'w', 'k', 'n', 'b', ',']) expect(keyAction(key(k, { ctrlKey: true }), false)).toBe('app')
    expect(keyAction(key('b', { ctrlKey: true, altKey: true }), false)).toBe('app')
    for (const k of ['r', 'l', 'd', 'a', 'z']) expect(keyAction(key(k, { ctrlKey: true }), false)).toBe('shell')
    expect(keyAction(key('t', { ctrlKey: true, shiftKey: true }), false)).toBe('shell')
    expect(keyAction(key('v'), false)).toBe('shell')
    expect(keyAction(key('v', { ctrlKey: true, type: 'keyup' }), false)).toBe('shell')
  })
})

describe('reading a terminal', () => {
  const buffer = (rows: Array<[string, boolean?]>) => ({
    length: rows.length,
    getLine: (y: number) => (rows[y] ? { isWrapped: rows[y][1] === true, translateToString: () => rows[y][0] } : undefined)
  })

  it('joins wrapped rows, drops the empty rows under the cursor and can start at a line', () => {
    const b = buffer([['PS C:\\> echo a-very-long-'], ['line', true], ['a-very-long-line'], ['PS C:\\>'], [''], ['']])
    expect(bufferText(b)).toBe('PS C:\\> echo a-very-long-line\na-very-long-line\nPS C:\\>')
    expect(bufferText(b, 2)).toBe('a-very-long-line\nPS C:\\>')
  })

  it('a command is finished when the prompt is back on a later line', () => {
    expect(commandFinished('PS C:\\Users\\user> cd Documents\nPS C:\\Users\\user\\Documents>')).toBe(true)
    expect(commandFinished('PS C:\\> Get-Date\n\nMonday\n\nPS C:\\> ')).toBe(true)
    expect(commandFinished('PS C:\\> Start-Sleep 30')).toBe(false) // only the line the command was typed on
    expect(commandFinished('PS C:\\> ping x\nPinging x')).toBe(false)
    expect(commandFinished('PS C:\\> if ($true) {\n>> ')).toBe(false) // PowerShell is waiting for the rest
  })

  it('keeps the end of a long text', () => {
    expect(tailText('abcdef', 4)).toEqual({ text: 'cdef', truncated: true })
    expect(tailText('abc', 4)).toEqual({ text: 'abc', truncated: false })
  })
})

describe('the shell behind a terminal tab', () => {
  it('is Windows PowerShell at its fixed path, found without PATH', () => {
    expect(powershellPath({ SystemRoot: 'C:\\Windows' }).replace(/\//g, '\\')).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    expect(powershellPath({})).toContain('WindowsPowerShell')
  })

  it('gets the user\'s environment without what Electron, npm or a colourless parent added', () => {
    const env = terminalEnv({ PATH: 'p', USERPROFILE: 'u', ELECTRON_RUN_AS_NODE: '1', npm_config_x: 'y', NODE_OPTIONS: 'o', NO_COLOR: '1', TERM: 'dumb' })
    expect(env).toEqual({ PATH: 'p', USERPROFILE: 'u', TERM_PROGRAM: 'HermesWorkstation' })
  })

  it('never hands the console a size it cannot have', () => {
    expect(clampSize(120, 100, 500)).toBe(120)
    expect(clampSize(9999, 100, 500)).toBe(500)
    for (const bad of [0, -3, NaN, 'x', undefined, null]) expect(clampSize(bad, 100, 500)).toBe(100)
  })
})
