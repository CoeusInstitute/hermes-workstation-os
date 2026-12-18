import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { latestRunFor, type CronJob } from '../src/renderer/cron/cronLogic'
import { ARM_MS, EXPIRE_MS, twoClickStep } from '../src/renderer/ui/twoClick'

const read = (path: string) => readFileSync(path, 'utf8')

describe('audit 33, Capabilities, plugin tabs, cron and backend', () => {
  it('a destructive control fires on a second click only after a pause and before it expires', () => {
    const first = twoClickStep(null, 'a', 1000)
    expect(first).toEqual({ armed: { id: 'a', at: 1000 }, fire: false })
    // The second half of a double click changes nothing.
    expect(twoClickStep(first.armed, 'a', 1000 + ARM_MS - 1)).toEqual({ armed: first.armed, fire: false })
    expect(twoClickStep(first.armed, 'a', 1000 + ARM_MS)).toEqual({ armed: null, fire: true })
    // Too late, or another control: armed afresh, nothing fires.
    expect(twoClickStep(first.armed, 'a', 1000 + EXPIRE_MS + 1)).toEqual({ armed: { id: 'a', at: 1000 + EXPIRE_MS + 1 }, fire: false })
    expect(twoClickStep(first.armed, 'b', 2000)).toEqual({ armed: { id: 'b', at: 2000 }, fire: false })
  })

  it('a scan, a scheduled job and an MCP server are deleted through that pause, not on a bare second click', () => {
    for (const file of ['src/renderer/plugins/SecurityTab.tsx', 'src/renderer/cron/CronPanel.tsx', 'src/renderer/plugins/CapabilitiesTab.tsx']) {
      expect(read(file)).toMatch(/twoClick\.confirm\(/)
    }
    expect(read('src/renderer/plugins/SecurityTab.tsx')).not.toMatch(/setConfirmDeleteId/)
    expect(read('src/renderer/cron/CronPanel.tsx')).not.toMatch(/setConfirmDelete\(/)
    expect(read('src/renderer/plugins/CapabilitiesTab.tsx')).not.toMatch(/confirmRemoveMcp/)
  })

  it("the last run of a job is matched by Hermes's title form, so \"Email\" does not take \"Email triage\"'s run", () => {
    const rows = [
      { id: '1', source: 'cron', title: 'Email triage · Nov 27 08:15', started_at: 20 },
      { id: '2', source: 'cron', title: 'Email · Nov 26 12:00', started_at: 10 }
    ] as never[]
    expect((latestRunFor({ name: 'Email' } as CronJob, rows) as { id: string } | undefined)?.id).toBe('2')
    expect((latestRunFor({ name: 'Email triage' } as CronJob, rows) as { id: string } | undefined)?.id).toBe('1')
  })

  it('a job is paused and resumed by its id, the parameter cron.manage reads as the job id', () => {
    expect(read('src/renderer/cron/CronPanel.tsx')).toMatch(/action: isPaused\(job\) \? 'resume' : 'pause', name: job\.job_id \|\| job\.name/)
  })

  it("an action's log is read from `lines`, the field /api/actions/{name}/status answers, and Hermes is updated one way only", () => {
    const cap = read('src/renderer/plugins/CapabilitiesTab.tsx')
    expect(cap).toMatch(/Array\.isArray\(st\?\.lines\)/)
    expect(cap).not.toMatch(/st\?\.tail/)
    // The Settings page used to start an in-place update with no question; it now opens Maintenance, which names the
    // sessions it interrupts and asks first.
    for (const file of ['src/renderer/backend/ops.ts', 'src/preload/index.ts', 'src/main/hermesApi.ts', 'src/renderer/settings/DesktopExtraPages.tsx']) {
      expect(read(file)).not.toMatch(/updateApply|update-apply|applyUpdate/)
    }
    expect(read('src/renderer/settings/DesktopExtraPages.tsx')).toMatch(/useMaintenance\.getState\(\)\.setOpen\(true\)\}>\s*Update in Maintenance/)
  })

  it('removed MCP catalog is absent, and a plugin MCP server still hides Remove (409) while allowing toggle/auth', () => {
    const cap = read('src/renderer/plugins/CapabilitiesTab.tsx')
    expect(cap).not.toMatch(/mcpCatalogInstall|Browse MCP catalog/)
    expect(cap).toMatch(/\{s\.plugin \? null : \(\s*<button[^>]*Confirm remove MCP server/)
  })

  it('unreviewed code takes two clicks wherever it is installed from, and a review block leaves with its notice', () => {
    const cap = read('src/renderer/plugins/CapabilitiesTab.tsx')
    expect(cap).toMatch(/tier === 'official' \|\| tier === 'verified' \|\| twoClick\.confirm\(`canvas:/)
    expect(cap).toMatch(/if \(reviewed \|\| twoClick\.confirm\(`hub:/)
    expect(cap.match(/setPluginNotice\(null\); setPluginReview\(null\)/g)?.length).toBeGreaterThanOrEqual(4)
    // Lists are never cut by position without saying so.
    expect(cap).not.toMatch(/\.slice\(0, 40\)/)
  })

  it('what is recessed inside the glass detail is a plate, not a step of the background ladder', () => {
    const cap = read('src/renderer/plugins/CapabilitiesTab.tsx')
    expect(cap).toMatch(/<pre className="plate /)
    expect(cap).toMatch(/className="plate w-full space-y-2 rounded-md px-3 py-2" data-plugin-settings/)
    expect(cap).toMatch(/\$\{inGlass \? 'plate rounded-md' : 'set-card'\}/)
    expect(cap).not.toMatch(/<pre className="[^"]*\bbg-sunk\b/)
  })
})
