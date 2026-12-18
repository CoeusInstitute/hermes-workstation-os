import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { captureLoadoutItems, DEFAULT_LOADOUTS, loadoutItemLabel, useLoadouts, webTabKey } from '../src/renderer/viewport/loadouts'
import { applyLoadout, type Tab, useTabs } from '../src/renderer/viewport/useTabs'

const readSrc = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')

describe('rev 42: canvas tab loadouts', () => {
  beforeEach(() => {
    useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {}, fresh: {}, rev: {}, owner: {}, warm: {} })
    useLoadouts.setState({ loadouts: DEFAULT_LOADOUTS, seeded: true })
  })

  it('normalizes web URLs for deduplication while preserving distinct paths on the same host', () => {
    expect(webTabKey('https://www.GitHub.com/')).toBe('https://github.com/')
    expect(webTabKey('https://github.com')).toBe('https://github.com/')
    expect(webTabKey('https://openrouter.ai/workspaces/default/activity?from=2026-10-30&to=2026-11-29'))
      .toBe(webTabKey('https://openrouter.ai/workspaces/default/activity'))
    expect(webTabKey('https://github.com/example-org/sample-repo')).not.toBe(webTabKey('https://github.com/'))
  })

  it('captures every saveable open tab in order and skips Graph, Settings, chat panes and blank web tabs', () => {
    const sample: Tab[] = [
      { id: 'graph', kind: 'graph' },
      { id: 's', kind: 'settings' },
      { id: 'c', kind: 'chat', sessionId: 'sess-1' },
      { id: 'b', kind: 'web', url: 'about:blank' },
      { id: 'w1', kind: 'web', url: 'https://github.com/', title: 'GitHub' },
      { id: 'm1', kind: 'mail', account: 'outlook' },
      { id: 'f1', kind: 'file', path: 'C:\\docs\\notes.md' },
      { id: 't1', kind: 'terminal', n: 1 },
      { id: 'a1', kind: 'artifacts' },
      { id: 'p1', kind: 'project' },
      { id: 'cap', kind: 'capabilities', section: 'plugins' },
      { id: 'pl', kind: 'plugin', pluginId: 'memory' }
    ]
    const items = captureLoadoutItems(sample)
    expect(items).toEqual([
      { kind: 'web', url: 'https://github.com/', label: 'GitHub' },
      { kind: 'mail', account: 'outlook' },
      { kind: 'file', path: 'C:\\docs\\notes.md' },
      { kind: 'terminal' },
      { kind: 'artifacts' },
      { kind: 'project' },
      { kind: 'capabilities', section: 'plugins' },
      { kind: 'plugin', pluginId: 'memory' }
    ])
    expect(loadoutItemLabel(items[0])).toBe('GitHub')
    expect(loadoutItemLabel(items[1])).toBe('Outlook')
    expect(loadoutItemLabel(items[2])).toBe('notes.md')
    expect(loadoutItemLabel(items[3])).toBe('PowerShell')
  })

  it('pre-seeds the starter workspace loadout with 3 tabs, opens them lazily in one click, and never duplicates already-open tabs', () => {
    const starter = useLoadouts.getState().loadouts[0]
    expect(starter.name).toBe('Starter workspace')
    expect(starter.items).toHaveLength(3)

    // First click: opens all 3 tabs in order, activates the first one, and keeps background tabs lazy (warm empty).
    const first = applyLoadout(starter.items)
    expect(first.opened).toBe(3)
    expect(first.existing).toBe(0)
    const state1 = useTabs.getState()
    expect(state1.tabs).toHaveLength(4) // Graph + 3 web tabs
    expect(state1.active).toBe(state1.tabs[1].id)
    expect(Object.keys(state1.warm)).toHaveLength(0)

    // Second click: opens 0 duplicates and reuses all 3 existing tabs!
    const second = applyLoadout(starter.items)
    expect(second.opened).toBe(0)
    expect(second.existing).toBe(3)
    expect(useTabs.getState().tabs).toHaveLength(4)
  })

  it('saves custom loadouts, updates existing names in place, preserves extra open tabs, and deletes cleanly', () => {
    useTabs.getState().openWeb('https://example.com')
    useTabs.getState().openTerminal()
    const created = useLoadouts.getState().save('Daily Dev', useTabs.getState().tabs)
    expect(created).not.toBeNull()
    expect(created!.items).toHaveLength(2)
    expect(useLoadouts.getState().loadouts).toHaveLength(2)

    // Case-insensitive name update replaces in place instead of creating a duplicate.
    useTabs.getState().openProject()
    const updated = useLoadouts.getState().save('daily dev', useTabs.getState().tabs)
    expect(updated?.id).toBe(created?.id)
    expect(updated?.items).toHaveLength(3)
    expect(useLoadouts.getState().loadouts).toHaveLength(2)

    // Deleting removes it cleanly.
    useLoadouts.getState().remove(created!.id)
    expect(useLoadouts.getState().loadouts).toHaveLength(1)
  })

  it('wires loadouts into the Viewport + menu with two-click delete and glass save dialog', () => {
    const vp = readSrc('src/renderer/viewport/Viewport.tsx')
    expect(vp).toContain('Tab loadouts')
    expect(vp).toContain('Save current tabs as loadout...')
    expect(vp).toContain('data-loadout-row={loadout.id}')
    expect(vp).toContain('data-loadout-dialog')
    expect(vp).toContain('if (two.confirm(armKey))')
  })
})
