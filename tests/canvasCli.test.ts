import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

// The command line is Hermes's whole interface to the canvas: what each line asks of the window is pinned here.
// `--plan` prints the request instead of sending it, so no window is needed.
const plan = (...args: string[]) => JSON.parse(execFileSync(process.execPath, ['cli/canvas.mjs', '--plan', ...args], { encoding: 'utf8' }))
const refused = (...args: string[]) => { try { execFileSync(process.execPath, ['cli/canvas.mjs', '--plan', ...args], { encoding: 'utf8', stdio: 'pipe' }); return '' } catch (error) { return String((error as { stderr?: string }).stderr) } }

describe('the canvas command', () => {
  it('lists the tabs when given nothing', () => {
    expect(plan()).toEqual({ action: 'state', body: {} })
    expect(plan('tabs')).toEqual({ action: 'state', body: {} })
  })

  it('opens an address, a mailbox, a terminal or a file by what it is given', () => {
    expect(plan('open', 'github.com/example-org')).toEqual({ action: 'open', body: { kind: 'web', url: 'https://github.com/example-org' } })
    expect(plan('open', 'http://localhost:3000/x', '--bg')).toEqual({ action: 'open', body: { kind: 'web', url: 'http://localhost:3000/x', background: true } })
    expect(plan('open', 'Outlook')).toEqual({ action: 'open', body: { kind: 'mail', account: 'outlook' } })
    expect(plan('open', 'terminal', '--new')).toEqual({ action: 'open', body: { kind: 'terminal', new: true } })
    const file = plan('open', 'package.json')
    expect(file.action).toBe('open')
    expect(file.body.kind).toBe('file')
    expect(file.body.path).toMatch(/^[A-Za-z]:\/.*\/package\.json$/) // absolute, forward slashes
  })

  it('refuses a file that is not there instead of opening an address by that name', () => {
    expect(refused('open', 'C:/no/such/file.txt')).toMatch(/there is no file/)
  })

  it('addresses a tab by -t wherever it stands in the line', () => {
    expect(plan('read', '-t', '4', '--max', '500')).toEqual({ action: 'read', body: { tab: '4', max: 500 } })
    expect(plan('-t', '4', 'reload')).toEqual({ action: 'act', body: { tab: '4', action: 'reload' } })
    expect(plan('show', '3')).toEqual({ action: 'activate', body: { tab: '3' } })
    expect(plan('close', '3')).toEqual({ action: 'close', body: { tab: '3' } })
  })

  it('clicks by the number from look, by the words on the thing, or by a selector', () => {
    expect(plan('click', '12')).toEqual({ action: 'act', body: { action: 'click', ref: '12' } })
    expect(plan('click', 'Sign', 'in')).toEqual({ action: 'act', body: { action: 'click', text: 'Sign in' } })
    expect(plan('click', '--css', '#go')).toEqual({ action: 'act', body: { action: 'click', selector: '#go' } })
  })

  it('fills a field named by number or label, and takes the rest of the line as the text', () => {
    expect(plan('fill', '3', 'hello', 'there', '--enter')).toEqual({ action: 'act', body: { action: 'fill', ref: '3', text: 'hello there', enter: true } })
    expect(plan('fill', 'Search', 'electron')).toEqual({ action: 'act', body: { action: 'fill', field: 'Search', text: 'electron' } })
    expect(plan('fill', '--css', 'input[name=q]', 'two', 'words')).toEqual({ action: 'act', body: { action: 'fill', selector: 'input[name=q]', text: 'two words' } })
  })

  it('navigates, waits, presses keys and runs script', () => {
    expect(plan('go', 'vercel.com/dashboard')).toEqual({ action: 'act', body: { action: 'go', url: 'https://vercel.com/dashboard' } })
    expect(plan('back')).toEqual({ action: 'act', body: { action: 'back' } })
    expect(plan('wait', 'Deploy', 'ready', '--ms', '9000')).toEqual({ action: 'act', body: { action: 'wait', text: 'Deploy ready', ms: 9000 } })
    expect(plan('wait')).toEqual({ action: 'act', body: { action: 'wait' } })
    expect(plan('key', 'Ctrl+A')).toEqual({ action: 'act', body: { action: 'key', key: 'Ctrl+A' } })
    expect(plan('js', 'document.title')).toEqual({ action: 'act', body: { action: 'js', code: 'document.title' } })
    expect(plan('scroll', 'bottom')).toEqual({ action: 'act', body: { action: 'scroll', to: 'bottom' } })
    expect(plan('shot')).toEqual({ action: 'act', body: { action: 'shot' } })
  })

  it('annotates elements persistently with add, hold, remove and clear', () => {
    expect(plan('annotate', '12', 'cheapest', 'plan')).toEqual({ action: 'act', body: { action: 'annotate', op: 'add', ref: '12', label: 'cheapest plan' } })
    expect(plan('annotate', '--css', '#cta', 'primary')).toEqual({ action: 'act', body: { action: 'annotate', op: 'add', selector: '#cta', label: 'primary' } })
    expect(plan('annotate', 'hold')).toEqual({ action: 'act', body: { action: 'annotate', op: 'hold' } })
    expect(plan('annotate', 'remove', '12')).toEqual({ action: 'act', body: { action: 'annotate', op: 'remove', ref: '12' } })
    expect(plan('annotate', 'clear')).toEqual({ action: 'act', body: { action: 'annotate', op: 'clear' } })
    expect(refused('annotate')).toMatch(/annotate needs/)
  })

  it('types a command into the terminal, and raw keys with their escapes', () => {
    expect(plan('run', 'Get-ChildItem', '-Force', '--wait', '15000')).toEqual({ action: 'act', body: { action: 'run', command: 'Get-ChildItem -Force', wait_ms: 15000 } })
    expect(plan('type', 'y\\r')).toEqual({ action: 'act', body: { action: 'type', text: 'y\r' } })
    expect(plan('type', '\\x03')).toEqual({ action: 'act', body: { action: 'type', text: '\u0003' } })
  })

  it('says what a command needs when it is given nothing, and does not know a made-up one', () => {
    expect(refused('click')).toMatch(/click needs a number from canvas look/)
    expect(refused('open')).toMatch(/open needs an address/)
    expect(refused('frobnicate')).toMatch(/unknown command frobnicate/)
    expect(refused('read', '-t')).toMatch(/-t needs a value/)
  })
})
