import { describe, expect, it, vi } from 'vitest'
import { activityLines, cleanLine, commandLine, OP_IDS, opArgs, readUpdateCheck, stampOf, updateHandoffArgs } from '../src/main/ops'
import { changedFiles, reviewParts } from '../src/renderer/chat/transcriptLogic'
import { exportName, spoken, toMarkdown } from '../src/renderer/sessions/exportSession'

const HOME = 'C:\\Users\\user\\AppData\\Local\\hermes'
const slashes = (value: string) => value.replace(/\\/g, '/')

describe('maintenance operations', () => {
  it('are Hermes\'s own commands, the ones native Desktop\'s routes spawn', () => {
    expect(opArgs('doctor', HOME, 'S')).toEqual(['doctor'])
    expect(opArgs('audit', HOME, 'S')).toEqual(['security', 'audit'])
    expect(opArgs('update-check', HOME, 'S')).toEqual(['update', '--check'])
    expect(opArgs('restart', HOME, 'S')).toEqual(['gateway', 'restart', '--interrupt', '--detach'])
    const backup = opArgs('backup', HOME, '2026-11-17-080000')
    expect(backup.slice(0, 2)).toEqual(['backup', '-o'])
    expect(slashes(backup[2])).toBe('C:/Users/user/AppData/Local/hermes/backups/hermes-backup-2026-11-17-080000.zip')
  })

  it('never widen a command: no operation carries a force or a raw flag, and none changes anything by checking', () => {
    for (const id of OP_IDS) for (const arg of opArgs(id, HOME, 'S')) expect(['--force', '--raw', '--fix', '--yes', '-y']).not.toContain(arg)
  })

  it('quote a path with a space and nothing else', () => {
    expect(commandLine(['doctor'])).toBe('hermes doctor')
    expect(commandLine(['backup', '-o', 'C:\\Users\\Some One\\hermes\\backups\\b.zip'])).toBe('hermes backup -o "C:\\Users\\Some One\\hermes\\backups\\b.zip"')
  })

  it('name a backup by local date and time', () => {
    expect(stampOf(new Date(2026, 10, 7, 8, 5, 9))).toBe('2026-11-07-080509')
  })

  it('strip colour codes and carriage returns from what is printed', () => {
    expect(cleanLine('\x1b[32m✓\x1b[0m Python 3.14.9\r')).toBe('✓ Python 3.14.9')
  })

  it('read what an update check said', () => {
    expect(readUpdateCheck(['→ Update channel: main', '→ Fetching from origin...', '✓ Already up to date.'])).toEqual({ upToDate: true, channel: 'main' })
    expect(readUpdateCheck(['→ Update channel: stable', '→ 12 new commits available'])).toEqual({ upToDate: false, channel: 'stable' })
    expect(readUpdateCheck([])).toEqual({ upToDate: false, channel: null, failed: true })
  })

  it('start an update through Hermes\'s own hand-off script, behind the cmd start wrapper it needs', () => {
    vi.stubEnv('HERMES_WORKSTATION_CHECKOUT', '')
    const args = updateHandoffArgs(HOME, 'main')
    expect(updateHandoffArgs(`${HOME}\\profiles\\work`, 'main')).toEqual(args)
    vi.stubEnv('HERMES_WORKSTATION_CHECKOUT', ' C:/source tree/agent ')
    const custom = updateHandoffArgs(HOME, null)
    expect(slashes(custom[custom.indexOf('-InstallRoot') + 1])).toBe('C:/source tree/agent')
    vi.unstubAllEnvs()
    expect(args.slice(0, 7)).toEqual(['/d', '/s', '/c', 'start', '', '/b', 'powershell.exe'])
    expect(slashes(args[args.indexOf('-File') + 1])).toBe('C:/Users/user/AppData/Local/hermes/hermes-agent/scripts/desktop-update/windows.ps1')
    expect(slashes(args[args.indexOf('-InstallRoot') + 1])).toBe('C:/Users/user/AppData/Local/hermes/hermes-agent')
    expect(args.slice(-2)).toEqual(['-Channel', 'main'])
    expect(updateHandoffArgs(HOME, null)).not.toContain('-Channel')
    expect(() => updateHandoffArgs(HOME, 'main; calc')).toThrow('Unknown update target') // only a channel Hermes names
    expect(args).not.toContain('-DesktopPid') // a third-party launch with a pid is refused by the script
    expect(args).not.toContain('-RelaunchExe') // nothing to open again unless a program is named
  })

  it('names the program to open again when the update is over, and only a plain path to an exe', () => {
    const exe = 'C:\\Projects\\hermes-workstation-os\\release\\win-unpacked\\Hermes Workstation.exe'
    expect(updateHandoffArgs(HOME, 'main', exe).slice(-2)).toEqual(['-RelaunchExe', exe])
    for (const bad of ['C:\\x\\run.cmd', 'C:\\x\\a.exe & calc', 'C:\\x\\"a".exe', 'C:\\x\\%TEMP%\\a.exe']) expect(updateHandoffArgs(HOME, 'main', bad)).not.toContain('-RelaunchExe')
  })

  it('show the gateway log\'s recent lines without their prefix and without connection chatter', () => {
    const log = [
      '2024-01-01 07:00:01,665 INFO gateway.run: Gateway housekeeping started (interval=60s)',
      '2024-01-01 07:10:10,729 INFO gateway.run: inbound message: platform=local chat=h:1234 msg_len=150',
      '2024-01-01 07:10:11,001 INFO gateway.ws: ws accepted from 127.0.0.1',
      'a continuation line of a traceback',
      '2024-01-01 07:10:12,200 WARNING gateway.run: response ready: platform=local time=1.2s'
    ].join('\r\n')
    expect(activityLines(log)).toEqual(['07:10:10  inbound message: platform=local chat=h:1234 msg_len=150', '07:10:12  response ready: platform=local time=1.2s'])
    expect(activityLines(Array.from({ length: 40 }, (_x, i) => `2024-01-01 07:00:${String(i).padStart(2, '0')},000 INFO a.b: line ${i}`).join('\n'), 5)).toHaveLength(5)
  })
})

describe('the files a turn changed', () => {
  // A diff whose hunk header states the sizes its body really has, as a real one does.
  const diff = (path: string, body: string) => {
    const count = (marks: string) => body.split('\n').filter(line => marks.includes(line[0])).length
    return `--- a/${path}\n+++ b/${path}\n@@ -1,${count('- ')} +1,${count('+ ')} @@\n${body}`
  }
  const tool = (inline_diff: string | null, extra: object = {}) => ({ role: 'tool', inline_diff, ...extra })

  it('lists each file once, in the order first touched, with its lines summed over every edit', () => {
    const rows = [
      { role: 'user' }, tool(diff('D:\\old\\turn.ts', '+x')), { role: 'assistant' },
      { role: 'user' },
      tool(diff('C:\\Projects\\app\\AGENTS.md', '+one\n+two\n-gone\n context')),
      tool(diff('C:\\Projects\\app\\src\\a.ts', '+a')),
      tool(diff('C:/Projects/app/AGENTS.md', '+three')),
      { role: 'assistant' }
    ]
    expect(changedFiles(rows)).toEqual([
      { path: 'C:\\Projects\\app\\AGENTS.md', name: 'AGENTS.md', added: 3, removed: 1 },
      { path: 'C:\\Projects\\app\\src\\a.ts', name: 'a.ts', added: 1, removed: 0 }
    ])
  })

  it('counts only edits that landed, and reads several files from one diff', () => {
    const two = `${diff('C:\\x\\one.md', '+a')}\n${diff('C:\\x\\two.md', '-b\n-c')}`
    const rows = [{ role: 'user' }, tool(two), tool(diff('C:\\x\\failed.md', '+z'), { failed: true }), tool(null), { role: 'tool' }]
    expect(changedFiles(rows).map(f => [f.name, f.added, f.removed])).toEqual([['one.md', 1, 0], ['two.md', 0, 2]])
  })

  it('uses the file the call names when the diff has no file headers, and is empty for a turn that edited nothing', () => {
    expect(changedFiles([{ role: 'user' }, tool('@@ -1 +1 @@\n-old\n+new', { context: 'C:\\x\\plain.txt' })])).toEqual([{ path: 'C:\\x\\plain.txt', name: 'plain.txt', added: 1, removed: 1 }])
    expect(changedFiles([{ role: 'user' }, { role: 'assistant' }])).toEqual([])
  })

  it('reads a live turn\'s diff as Hermes renders it: colour codes on every line and "a → b" for the file', () => {
    const E = '\x1b[38;2;200;200;200m', R = '\x1b[0m', P = '\x1b[38;2;255;255;255;48;2;20;90;20m', M = '\x1b[38;2;255;255;255;48;2;120;20;20m'
    const rendered = ['  ┊ review diff', `${E}a/C:\\x\\card.txt → b/C:\\x\\card.txt${R}`, `${E}@@ -1,2 +1,3 @@${R}`, `${M}-one${R}`, `${P}+two${R}`, `${P}+three → four${R}`, `${E} context${R}`].join('\n')
    expect(changedFiles([{ role: 'user' }, tool(rendered, { context: 'C:\\x\\card.txt' })])).toEqual([{ path: 'C:\\x\\card.txt', name: 'card.txt', added: 2, removed: 1 }])
  })

  it('counts the added line of a file that has no line break at its end, which arrives joined to the removed one', () => {
    const joined = '--- a/C:\\x\\one.txt\n+++ b/C:\\x\\one.txt\n@@ -1 +1 @@\n-two+three'
    expect(changedFiles([{ role: 'user' }, tool(joined)])).toEqual([{ path: 'C:\\x\\one.txt', name: 'one.txt', added: 1, removed: 1 }])
    // a body cut short does not account for its header, and is counted as it stands
    const cut = '--- a/C:\\x\\big.txt\n+++ b/C:\\x\\big.txt\n@@ -1,40 +1,60 @@\n-a\n+b\n+c'
    expect(changedFiles([{ role: 'user' }, tool(cut)])).toEqual([{ path: 'C:\\x\\big.txt', name: 'big.txt', added: 2, removed: 1 }])
  })

  it('reads a stored turn from the tools\' own results: a patch\'s diff, and the file a plain write names', () => {
    const patch = JSON.stringify({ success: true, diff: '--- a/C:\\x\\a.md\n+++ b/C:\\x\\a.md\n@@ -1 +1,2 @@\n-old\n+new\n+more', files_modified: ['C:\\x\\a.md'] })
    const write = JSON.stringify({ bytes_written: 3, files_modified: ['C:\\x\\fresh.txt'] })
    const refused = JSON.stringify({ error: 'not allowed', files_modified: [] })
    const rows = [{ role: 'user' }, { role: 'tool', content: write }, { role: 'tool', content: patch }, { role: 'tool', content: refused }, { role: 'tool', content: '{"files_modified": cut sh' }, { role: 'tool', content: 'plain output' }]
    expect(changedFiles(rows)).toEqual([{ path: 'C:\\x\\fresh.txt', name: 'fresh.txt', added: 0, removed: 0 }, { path: 'C:\\x\\a.md', name: 'a.md', added: 2, removed: 1 }])
  })
})

describe('the report after a turn', () => {
  it('splits Hermes\'s one line into its title and the things it did', () => {
    expect(reviewParts('💾 Self-improvement review: Skill \'mail-triage\' patched · Memory updated')).toEqual({ title: 'Self-improvement review', items: ['Skill \'mail-triage\' patched', 'Memory updated'] })
  })

  it('still shows a line that has no title', () => {
    expect(reviewParts('Saved one note')).toEqual({ title: 'After this turn', items: ['Saved one note'] })
  })
})

describe('exporting a session', () => {
  const rows = [
    { role: 'user', text: 'Make a chart' }, { role: 'tool', name: 'terminal' }, { role: 'assistant', text: 'Done.' },
    { role: 'assistant', text: 'marker', display_kind: 'async_delegation_complete' }, { role: 'assistant', reasoning: 'thinking only' }
  ] as any[]

  it('keeps what was said and leaves out tool calls and the gateway\'s own markers', () => {
    expect(spoken(rows)).toHaveLength(2)
    expect(toMarkdown(rows)).toBe('**You**\n\nMake a chart\n\n---\n\n**Hermes**\n\nDone.')
  })

  it('names the file after the title and the start of the id', () => {
    expect(exportName({ session_id: 'local-0a1b2c3d4e5f', title: 'Add PowerShell tab to Hermes: UI!' })).toBe('add-powershell-tab-to-hermes-ui-0a1b2c3d')
    expect(exportName({ session_id: 'local-0a1b2c3d4e5f', title: '' })).toBe('session-0a1b2c3d')
  })
})
