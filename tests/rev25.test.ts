import { execFileSync } from 'node:child_process'
import { beforeEach, describe, expect, it } from 'vitest'
import { safePluginSuffix } from '../src/main/hermesApi'
import { collectArtifactsForSession } from '../src/shared/artifacts'
import { stripWorkstationTag, tabLine, workstationTag } from '../src/shared/canvasPilot'
import { openArtifacts, openCapabilities, openPlugin, tabTitle, useTabs } from '../src/renderer/viewport/useTabs'

const plan = (...args: string[]) => JSON.parse(execFileSync(process.execPath, ['cli/canvas.mjs', '--plan', ...args], { encoding: 'utf8' }))

beforeEach(() => useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {}, fresh: {}, rev: {} }))

describe('rev 25: artifact extraction', () => {
  it('indexes MEDIA tags, ::preview files, local paths, URLs and tool outputs while ignoring pip wheels', () => {
    const session = { id: 'sess-1', title: 'Quarterly report', last_active: 1_795_540_000 }
    const rows = [
      { role: 'user', content: 'See C:/ignored/user-file.pdf' },
      {
        role: 'assistant',
        timestamp: 1_795_540_100,
        content: [
          'MEDIA:C:\\Users\\user\\Documents\\Workspace_Output\\chart.png',
          '::preview{file="C:/Users/user/out/widget.html"}',
          'Docs at https://hermes-agent.nousresearch.com/docs/overview and D:/notes/summary.pdf.'
        ].join('\n')
      },
      {
        role: 'tool',
        tool_name: 'terminal',
        timestamp: 1_795_540_200,
        content: JSON.stringify({
          output: 'Downloading https://files.pythonhosted.org/packages/foo/bar-1.0-py3-none-any.whl\nSaved C:/Users/user/AppData/Local/pip/cache/x.whl\nWrote C:/Projects/report.csv'
        })
      },
      {
        role: 'tool',
        tool_name: 'generate_image',
        timestamp: 1_795_540_300,
        content: JSON.stringify({ output_path: 'C:/out/hero.webp' })
      }
    ]
    const out = collectArtifactsForSession(session, rows)
    const byVal = new Map(out.map(a => [a.value, a]))
    expect(byVal.get('C:\\Users\\user\\Documents\\Workspace_Output\\chart.png')?.kind).toBe('image')
    expect(byVal.get('C:/Users/user/out/widget.html')?.kind).toBe('file')
    expect(byVal.get('https://hermes-agent.nousresearch.com/docs/overview')?.kind).toBe('link')
    expect(byVal.get('D:/notes/summary.pdf')?.kind).toBe('file')
    expect(byVal.get('C:/Projects/report.csv')?.kind).toBe('file')
    expect(byVal.get('C:/out/hero.webp')?.kind).toBe('image')
    expect(out.some(a => a.value.includes('.whl'))).toBe(false)
    expect(out.some(a => a.value.includes('user-file.pdf'))).toBe(false)
  })
})

describe('rev 25: canvas workspace & plugin tabs', () => {
  it('opens singleton Artifacts, Capabilities, Memory, Memory Wiki and Security tabs', () => {
    openArtifacts()
    openCapabilities('connectors')
    openPlugin('memory')
    openPlugin('memory-wiki')
    openPlugin('security')
    openArtifacts() // reactivates singleton without duplicating
    const { tabs, active } = useTabs.getState()
    expect(tabs.filter(t => t.kind === 'artifacts')).toHaveLength(1)
    expect(active).toBe('artifacts')
    expect(tabs.map(tabTitle)).toEqual(['Graph', 'Artifacts', 'Capabilities', 'Memory', 'Memory Wiki', 'Security'])
  })

  it('exposes workspace and plugin targets to the canvas CLI and workstation prompt tag, never Settings', () => {
    expect(plan('open', 'artifacts')).toEqual({ action: 'open', body: { kind: 'artifacts' } })
    expect(plan('open', 'capabilities')).toEqual({ action: 'open', body: { kind: 'capabilities' } })
    expect(plan('open', 'capabilities:plugins')).toEqual({ action: 'open', body: { kind: 'capabilities', section: 'plugins' } })
    expect(plan('open', 'memory')).toEqual({ action: 'open', body: { kind: 'plugin', pluginId: 'memory' } })
    expect(plan('open', 'memory-wiki')).toEqual({ action: 'open', body: { kind: 'plugin', pluginId: 'memory-wiki' } })
    expect(plan('open', 'security')).toEqual({ action: 'open', body: { kind: 'plugin', pluginId: 'security' } })
    expect(plan('open', 'graph')).toEqual({ action: 'open', body: { kind: 'graph' } })

    const tag = workstationTag([
      { id: 'graph', n: 1, kind: 'graph', title: 'Graph', active: false },
      { id: 'artifacts', n: 2, kind: 'artifacts', title: 'Artifacts', active: false },
      { id: 'plugin:memory-wiki', n: 3, kind: 'plugin', pluginId: 'memory-wiki', title: 'Memory Wiki', active: true },
      { id: 'settings', n: 4, kind: 'settings', title: 'Settings', active: false }
    ], ['github.com'])
    expect(tag).toContain('surface=hermes-workstation (NOT native Hermes Desktop)')
    expect(tag).toContain('2 artifacts')
    expect(tag).toContain('3 plugin memory-wiki "Memory Wiki" (in view)')
    expect(tag.toLowerCase()).not.toContain('settings')
    expect(stripWorkstationTag(`Check wiki${tag}`)).toBe('Check wiki')
    expect(tabLine({ id: 'c', n: 5, kind: 'capabilities', title: 'Capabilities', active: false })).toBe('5 capabilities')
  })

  it('rejects path traversal on plugin REST suffixes', () => {
    expect(safePluginSuffix('/overview')).toBe('/overview')
    expect(safePluginSuffix('subjects?q=a')).toBe('/subjects?q=a')
    expect(() => safePluginSuffix('/../config')).toThrow(/traversal/)
    expect(() => safePluginSuffix('')).toThrow(/required/)
  })
})
