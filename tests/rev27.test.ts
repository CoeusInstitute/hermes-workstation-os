import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { EMPTY_TURN, reduceTurn, type ServerPromptMethod } from '../src/renderer/chat/reduceTurn'
import { PLUGIN_TABS, pluginTabById } from '../src/renderer/plugins/registry'
import { workstationTag } from '../src/shared/canvasPilot'

const plan = (...args: string[]) => JSON.parse(execFileSync(process.execPath, ['cli/canvas.mjs', '--plan', ...args], { encoding: 'utf8' }))

describe('rev 27 full-time Desktop parity', () => {
  it('registers Obsidian plugin tab alongside Memory, Memory Wiki and Security', () => {
    expect(PLUGIN_TABS.map(p => p.id)).toEqual(['memory', 'memory-wiki', 'security', 'obsidian'])
    expect(pluginTabById('obsidian-memory')?.id).toBe('obsidian')
    expect(plan('open', 'obsidian')).toEqual({ action: 'open', body: { kind: 'plugin', pluginId: 'obsidian' } })
    const tag = workstationTag([{ id: 'obsidian', n: 2, kind: 'plugin', pluginId: 'obsidian', title: 'Obsidian', active: true }], [])
    expect(tag).toContain('obsidian')
  })

  it('reduces all five interactive human server prompts and clears on request.cancel', () => {
    const methods: ServerPromptMethod[] = ['secret', 'sudo', 'vault.code', 'vault.save_login', 'vault.unlock_prompt']
    for (const method of methods) {
      const next = reduceTurn(EMPTY_TURN, {
        type: 'server_prompt.request',
        payload: { request_id: `req-${method}`, method, site: 'github.com', env_var: 'MY_KEY' }
      })
      expect(next.prompt?.kind).toBe('server_prompt')
      expect(next.prompt?.serverMethod).toBe(method)
      expect(next.prompt?.promptId).toBe(`req-${method}`)
      expect(reduceTurn(next, { type: 'request.cancel' }).prompt).toBeNull()
    }
  })
})
