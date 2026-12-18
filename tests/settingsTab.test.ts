import { beforeEach, describe, expect, it } from 'vitest'
import { workstationTag } from '../src/renderer/chat/transcriptLogic'
import { isAgentTab, openFile, openSettings, tabTitle, useTabs } from '../src/renderer/viewport/useTabs'

beforeEach(() => useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {} }))

describe('the settings tab', () => {
  it('opens once, is titled Settings, and can be closed', () => {
    openSettings()
    openFile('D:\\x\\notes.md')
    openSettings()
    const { tabs, active } = useTabs.getState()
    expect(tabs.filter(t => t.kind === 'settings')).toHaveLength(1)
    expect(tabs.find(t => t.id === active)?.kind).toBe('settings')
    expect(tabTitle(tabs.find(t => t.kind === 'settings')!)).toBe('Settings')
    useTabs.getState().close('settings')
    expect(useTabs.getState().tabs.some(t => t.kind === 'settings')).toBe(false)
  })

  it('is saved with the other tabs and survives a reload of the saved state', () => {
    openSettings()
    const saved = JSON.parse(localStorage.getItem('hermes-workstation:v1:tabs')!).state
    expect(saved.tabs).toContainEqual({ id: 'settings', kind: 'settings' })
  })
})

describe('the settings tab stays out of the agent channel', () => {
  const make = (active: string) => [{ id: 'graph', n: 1, kind: 'graph', title: 'Graph' }, { id: 'settings', n: 2, kind: 'settings', title: 'Settings' }, { id: 'm', n: 3, kind: 'mail', account: 'outlook', title: 'Inbox' }, { id: 'f', n: 4, kind: 'file', path: 'C:\\x\\a.md', title: 'a.md' }].map(t => ({ ...t, active: t.id === active }))

  it('is not a tab Hermes is told about or may drive', () => {
    expect(isAgentTab({ kind: 'settings' })).toBe(false)
    expect(isAgentTab({ kind: 'graph' })).toBe(false)
    for (const kind of ['web', 'mail', 'file']) expect(isAgentTab({ kind })).toBe(true)
  })

  it('is not named in the tag of a prompt sent while settings is the active tab', () => {
    const tag = workstationTag(make('settings'), [])
    expect(tag).toContain('In view: a private tab.')
    expect(tag.toLowerCase()).not.toContain('settings')
  })

  it('is never listed among the open tabs in the tag of another tab', () => {
    const tag = workstationTag(make('m'), [])
    expect(tag).toContain('In view: tab 3.')
    expect(tag).toContain('\n1 graph\n3 mail outlook "Inbox" (in view)\n4 file C:\\x\\a.md]')
    expect(tag.toLowerCase()).not.toContain('settings')
  })

  it('keeps its place in the numbering, so the numbers are the tab strip\'s', () => {
    expect(workstationTag(make('graph'), [])).not.toMatch(/\n2 /)
  })
})
