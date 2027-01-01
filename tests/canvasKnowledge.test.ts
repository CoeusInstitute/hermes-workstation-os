import { execFileSync, spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { stripWorkstationTag, workstationTag, type PilotTab } from '../src/shared/canvasPilot'

const tab = (n: number, active = false): PilotTab => ({ id: `t${n}`, n, kind: 'web', title: `Page ${n}`, url: `https://example.com/page/${n}?token=PRIVATE#secret`, active })
const plan = (...args: string[]) => JSON.parse(execFileSync(process.execPath, ['cli/canvas.mjs', '--plan', ...args], { encoding: 'utf8' }))

describe('canvas knowledge entry points', () => {
  it('keeps a minimal tag under 300 characters and routes instead of injecting a command manual', () => {
    const tag = workstationTag([{ id: 'graph', n: 1, kind: 'graph', title: '', active: true }], [])
    expect(tag.length).toBeLessThanOrEqual(300)
    expect(tag).toContain('load workstation-canvas for tab controls, comments and recordings')
    expect(tag).toContain('Bulk research: web tools.')
    expect(tag).toContain('Not desktop_ui.')
    expect(tag).not.toContain('desktop_preview')
    expect(tag).not.toContain('Open canvas tabs:')
    expect(stripWorkstationTag(`Check this${tag}`)).toBe('Check this')
  })

  it('keeps the active tab identifiable beyond the summary cap, without increasing the cap', () => {
    const tag = workstationTag(Array.from({ length: 40 }, (_, i) => tab(i + 1, i === 39)), [])
    const lines = tag.split('\n').filter(line => /^\d+ /.test(line))
    expect(lines).toHaveLength(14)
    expect(tag).toContain('In view: tab 40.')
    expect(tag).toContain('40 web example.com/page/40 "Page 40" (in view)')
    expect(tag).toContain('and 26 more (canvas tabs)')
    expect(tag).not.toContain('PRIVATE')
    expect(tag).not.toContain('#secret')
  })

  it('remains bounded with maxed file paths and hostile fields, and never exposes Settings', () => {
    const tabs = Array.from({ length: 40 }, (_, i) => ({ id: `file-${i}`, n: i + 1, kind: 'file', title: 'x[]\n'.repeat(200), path: `C:/${'p'.repeat(500)}/file.txt`, active: false }))
    const tag = workstationTag([...tabs, { id: 'settings', n: 41, kind: 'settings', title: 'Private Settings', active: true }], Array.from({ length: 100 }, () => 's[]\n'.repeat(100)))
    expect(tag.length).toBeLessThanOrEqual(3700)
    expect(tag).not.toContain('Private Settings')
    expect(tag).toContain('In view: a private tab.')
    expect(tag.match(/\]/g)).toHaveLength(1)
  })

  it('puts global flags before free text without changing payload semantics', () => {
    expect(plan('-t', '7', 'fill', 'Search', 'query', '--enter')).toEqual({ action: 'act', body: { tab: '7', action: 'fill', field: 'Search', text: 'query', enter: true } })
    expect(plan('-t', '7', 'js', 'document.title')).toEqual({ action: 'act', body: { tab: '7', action: 'js', code: 'document.title' } })
    expect(plan('-t', '7', 'run', '--', 'Get-ChildItem', '-Name')).toEqual({ action: 'act', body: { tab: '7', action: 'run', command: 'Get-ChildItem -Name' } })
    expect(plan('fill', 'Search', 'query', '-t', '7').body.text).toBe('query -t 7')
  })

  it('documents UI-only recording and rejects invented commands, not just happy paths', () => {
    const help = execFileSync(process.execPath, ['cli/canvas.mjs', '--help'], { encoding: 'utf8' })
    expect(help).toContain('no canvas record verb')
    expect(help).toContain('Keep HERMES_SESSION_ID intact')
    expect(help).toContain('Put global flags BEFORE free text')
    for (const contract of ['UI only', 'Tab kinds', 'Profiles', 'Neither sends automatically', 'Default tries live bridge files newest first']) expect(help).toContain(contract)
    for (const mark of ['HERMES_CRON_SESSION', 'HERMES_CRON_SCRIPT']) {
      const cron = spawnSync(process.execPath, ['cli/canvas.mjs', 'tabs'], { encoding: 'utf8', env: { ...process.env, HERMES_CRON_SESSION: '', HERMES_CRON_SCRIPT: '', [mark]: '1' } })
      expect(cron.status, mark).toBe(3)
      expect(cron.stderr).toContain('not for scheduled runs')
    }
    for (const args of [['--plan', 'record'], ['--plan', 'open', 'chat']]) {
      const r = spawnSync(process.execPath, ['cli/canvas.mjs', ...args], { encoding: 'utf8' })
      expect(r.status).not.toBe(0)
      expect(r.stderr).toMatch(/unknown command record|conversation is opened/)
    }
  })
})
