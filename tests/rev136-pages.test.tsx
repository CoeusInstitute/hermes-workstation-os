// @vitest-environment jsdom
// Revision 136 pages: Messaging with pairing, Webhooks, profile management, and the Capabilities findings (A1, A9, G2-5, F-01).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const http = vi.hoisted(() => vi.fn(async (_path: string, _opts?: unknown): Promise<unknown> => ({ ok: true })))
vi.mock('../src/main/hermesHttp', async original => ({ ...(await original<Record<string, unknown>>()), hermesFetchJson: http }))
vi.mock('electron', () => ({ app: {} }))

import { mcpToolsBody, registerHermesApiIpc, webhookCreateBody } from '../src/main/hermesApi'
import { isToolEnabled, readToolsFilter, toggleToolInServer } from '../src/shared/mcpTools'
import { grantFor, withProfile } from '../src/main/hermesHttp'
import { useChat } from '../src/renderer/chat/useChat'
import { CapabilitiesTab } from '../src/renderer/plugins/CapabilitiesTab'
import { MessagingSubpage } from '../src/renderer/settings/MessagingSubpage'
import { ProfilesSubpage } from '../src/renderer/settings/ProfilesSubpage'
import { WebhooksSubpage } from '../src/renderer/settings/WebhooksSubpage'
import { useGatewayStatus } from '../src/renderer/shell/ConnectionBanner'

const w = window as unknown as Record<string, any>
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

beforeEach(() => {
  http.mockReset()
  http.mockResolvedValue({ ok: true })
  useGatewayStatus.setState({ status: { state: 'ready' } as never, epoch: 1 })
  useChat.setState({ sessionId: null })
  w.gw = { request: vi.fn(async () => ({})), status: async () => ({ state: 'ready' }), onStatus: () => () => {}, onEvent: () => () => {} }
  w.shell = { copy: vi.fn(async () => true), onFocus: () => () => {}, isFocused: async () => true, pathForFile: () => '' }
  w.plugins = { status: async () => ({}) }
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('A1: MCP per-tool filter', () => {
  it('reads include/exclude the way the runtime does: include wins, empty exclude is dropped, empty include blocks all', () => {
    expect(readToolsFilter({ tools: { include: 'a' } })).toEqual({ exclude: undefined, include: ['a'] })
    expect(isToolEnabled({ tools: { exclude: ['w'] } }, 'w')).toBe(false)
    expect(isToolEnabled({ tools: { exclude: ['w'] } }, 'r')).toBe(true)
    expect(isToolEnabled({ tools: { include: [] } }, 'r')).toBe(false)
    expect(isToolEnabled({ tools: { include: ['r'] } }, 'r')).toBe(true)
    expect(toggleToolInServer({ tools: { exclude: ['w'] } }, 'w')).toEqual({})
    expect(toggleToolInServer({ tools: { exclude: ['w'] } }, 'r')).toEqual({ exclude: ['w', 'r'] })
    expect(toggleToolInServer({ tools: { include: [] } }, 'r')).toEqual({ include: ['r'] })
    expect(toggleToolInServer({ tools: { include: ['r'] } }, 'r')).toEqual({ include: [] })
  })

  it('main accepts only string include/exclude lists, and refuses a present key of the wrong shape', () => {
    expect(mcpToolsBody({ include: ['a'], exclude: ['b'], profile: 'p', extra: 1 })).toEqual({ include: ['a'], exclude: ['b'] })
    expect(mcpToolsBody({})).toEqual({})
    expect(() => mcpToolsBody({ include: 'a' })).toThrow(/list of tool names/)
    expect(() => mcpToolsBody({ exclude: ['a', 2] })).toThrow(/list of tool names/)
  })

  it('cap:mcp-tools PUTs the filter with the validated name and nothing else', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>(), webContents = {}, event = { sender: webContents }
    registerHermesApiIpc({ handle: (c: string, fn: (...args: unknown[]) => unknown) => handlers.set(c, fn) } as never, () => ({ isDestroyed: () => false, webContents }) as never)
    http.mockResolvedValue({ ok: true, name: 'org/x', tools: { exclude: ['w'] } })
    await handlers.get('cap:mcp-tools')!(event, 'org/x', { exclude: ['w'], profile: 'other', include: undefined })
    expect(http).toHaveBeenLastCalledWith('/api/mcp/servers/org/x/tools', expect.objectContaining({ method: 'PUT', body: { exclude: ['w'] } }))
    expect(() => handlers.get('cap:mcp-tools')!(event, 'org/x', { include: 'w' })).toThrow(/list of tool names/)
    expect(() => handlers.get('cap:mcp-tools')!(event, '../evil', {})).toThrow(/invalid MCP server name/)
  })

  it('Capabilities shows a switch per tested tool, saves each flip, and offers no Sign out when sign-in is unknown', async () => {
    const mcpTools = vi.fn(async (_name: string, filter: Record<string, unknown>) => ({ ok: true, name: 'fs', tools: filter }))
    w.capabilities = {
      skills: async () => [], toolsets: async () => [],
      mcpList: async () => ({ servers: [{ name: 'fs', enabled: true, auth: 'oauth', tools: { exclude: ['write'] } }] }),
      mcpTest: async () => ({ ok: true, tools: [{ name: 'read' }, { name: 'write' }] }), mcpTools,
      pluginsHub: async () => ({ plugins: [] }), pluginsAutoUpdateGet: async () => ({ auto_apply: false }), pluginsCatalog: async () => ({ entries: [] })
    }
    render(<CapabilitiesTab initialTab="connectors" />)
    await waitFor(() => expect(screen.getByText('fs')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Test' }))
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Tool read on fs' })).toBeTruthy())
    expect(screen.getByRole('switch', { name: 'Tool read on fs' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('switch', { name: 'Tool write on fs' }).getAttribute('aria-checked')).toBe('false')
    fireEvent.click(screen.getByRole('switch', { name: 'Tool write on fs' }))
    await waitFor(() => expect(mcpTools).toHaveBeenCalledWith('fs', {}))
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Tool write on fs' }).getAttribute('aria-checked')).toBe('true'))
    fireEvent.click(screen.getByRole('switch', { name: 'Tool read on fs' }))
    await waitFor(() => expect(mcpTools).toHaveBeenLastCalledWith('fs', { exclude: ['read'] }))
  })
})

describe('A9: skills hub updates', () => {
  const setup = (canUpdateOne: boolean) => {
    const skillsUpdateOne = vi.fn(async () => ({ ok: true, running: false, message: 'Updated notes.' }))
    w.capabilities = {
      skills: async () => [{ name: 'notes', category: 'writing', enabled: true }], toolsets: async () => [], mcpList: async () => ({ servers: [] }),
      skillsUpdates: async () => ({ updates: [{ name: 'notes', identifier: 'github/x/notes' }], provider_errors: [{ source: 'github', message: 'rate limited' }], canUpdateOne }),
      skillsUpdateOne, pluginsHub: async () => ({ plugins: [] }), pluginsAutoUpdateGet: async () => ({ auto_apply: false }), pluginsCatalog: async () => ({ entries: [] })
    }
    return skillsUpdateOne
  }

  it('marks a skill with an update available, shows provider errors, and updates one skill when Hermes supports it', async () => {
    const skillsUpdateOne = setup(true)
    render(<CapabilitiesTab initialTab="skills" />)
    await waitFor(() => expect(screen.getByText('Update available')).toBeTruthy())
    expect(screen.getByText(/Some skill sources could not be checked: github: rate limited/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))
    await waitFor(() => expect(skillsUpdateOne).toHaveBeenCalledWith('notes'))
  })

  it('hides the single-skill Update button on a Hermes without update-one but still marks the card', async () => {
    setup(false)
    render(<CapabilitiesTab initialTab="skills" />)
    await waitFor(() => expect(screen.getByText('Update available')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull()
  })
})

describe('G2-5: batch restart chip uses the plugin key', () => {
  it('marks the card keyed by key when key differs from name', async () => {
    w.gw.request = vi.fn(async (method: string, params: any) => {
      if (method === 'plugins.manage' && params.action === 'list') return { plugins: [{ name: 'Honcho', key: 'honcho-plugin', status: 'enabled', update_available: true }] }
      if (method === 'plugins.manage' && params.action === 'check') return {
        check_results: [{ name: 'Honcho', class: 'catalog', update_available: true }],
        plugins: [{ name: 'Honcho', key: 'honcho-plugin', status: 'enabled', update_available: true }]
      }
      return {}
    })
    w.capabilities = {
      skills: async () => [], toolsets: async () => [], mcpList: async () => ({ servers: [] }),
      pluginsHub: async () => ({ plugins: [{ name: 'Honcho', key: 'honcho-plugin', can_remove: true }] }),
      pluginsAutoUpdateGet: async () => ({ auto_apply: false }), pluginsCatalog: async () => ({ entries: [] }),
      pluginsUpdate: vi.fn(async () => ({ ok: true, name: 'Honcho', sha: 'abc12345', unchanged: false, restart_required: true }))
    }
    render(<CapabilitiesTab initialTab="plugins" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Update all' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Update all' }))
    await waitFor(() => {
      const card = [...document.querySelectorAll('[data-cap-card]')].find(el => el.textContent?.includes('Honcho'))
      expect(card?.textContent).toContain('Restart required')
    })
  })
})

describe('F-01: MCP sign-in state on Hermes 1.1.2', () => {
  it('leaves signed_in unknown on a 405 and stops probing the auth route', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>(), webContents = {}, event = { sender: webContents }
    registerHermesApiIpc({ handle: (c: string, fn: (...args: unknown[]) => unknown) => handlers.set(c, fn) } as never, () => ({ isDestroyed: () => false, webContents }) as never)
    let probes = 0
    http.mockImplementation(async (path: string) => {
      if (path === '/api/mcp/servers') return { servers: [{ name: 's', auth: 'oauth', enabled: true }] }
      if (path.endsWith('/auth')) { probes += 1; throw new Error('405: Method Not Allowed') }
      return {}
    })
    const first = await handlers.get('cap:mcp-list')!(event) as { servers: any[] }
    expect(first.servers[0]).not.toHaveProperty('signed_in')
    await handlers.get('cap:mcp-list')!(event)
    expect(probes).toBe(1)
  })
})

describe('E04: an MCP change reaches the open conversation only when asked', () => {
  const setup = (reload: (...args: any[]) => Promise<unknown>) => {
    const mcpToggle = vi.fn(async () => ({ ok: true }))
    const request = vi.fn(async (method: string, params: any) => method === 'reload.mcp' ? reload(method, params) : { plugins: [] })
    w.gw = { request, status: async () => ({ state: 'ready' }), onStatus: () => () => {}, onEvent: () => () => {} }
    w.capabilities = {
      skills: async () => [], toolsets: async () => [],
      mcpList: async () => ({ servers: [{ name: 'fs', enabled: true, transport: 'stdio' }] }),
      mcpToggle, mcpTest: async () => ({ ok: true, tools: [] }),
      pluginsHub: async () => ({ plugins: [] }), pluginsAutoUpdateGet: async () => ({ auto_apply: false }), pluginsCatalog: async () => ({ entries: [] })
    }
    return { mcpToggle, request }
  }

  it('after a server switch shows one line and one button, never reloads by itself, and names the busy answer', async () => {
    useChat.setState({ sessionId: 's1' })
    const reload = vi.fn(async () => ({ status: 'reloaded', session: 'busy' }))
    const { mcpToggle, request } = setup(reload)
    render(<CapabilitiesTab initialTab="connectors" />)
    await waitFor(() => expect(screen.getByText('fs')).toBeTruthy())
    fireEvent.click(screen.getByRole('switch', { name: 'Toggle fs' }))
    await waitFor(() => expect(mcpToggle).toHaveBeenCalledWith('fs', false))
    const line = await waitFor(() => { const el = document.querySelector('[data-mcp-changed]'); expect(el).toBeTruthy(); return el as HTMLElement })
    expect(line.textContent).toMatch(/restarts the MCP servers of every open conversation and clears their prompt cache/)
    expect(request.mock.calls.some(c => c[0] === 'reload.mcp')).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Apply to the open conversation' }))
    await waitFor(() => expect(reload).toHaveBeenCalledWith('reload.mcp', { session_id: 's1', confirm: true }))
    await waitFor(() => expect(screen.getByText(/A turn is running in this conversation/)).toBeTruthy())
    expect(document.querySelector('[data-mcp-changed]')).toBeTruthy()
  })

  it('applies, reports servers that did not connect, shows an error through ipcMessage, and hides the button with no conversation', async () => {
    useChat.setState({ sessionId: 's1' })
    let answer: any = { status: 'reloaded', session: 'applied' }
    const reload = vi.fn(async () => answer)
    const { request } = setup(reload)
    render(<CapabilitiesTab initialTab="connectors" />)
    await waitFor(() => expect(screen.getByText('fs')).toBeTruthy())
    fireEvent.click(screen.getByRole('switch', { name: 'Toggle fs' }))
    await waitFor(() => expect(document.querySelector('[data-mcp-changed]')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Apply to the open conversation' }))
    await waitFor(() => expect(screen.getByText('This conversation now uses the new MCP servers.')).toBeTruthy())
    expect(document.querySelector('[data-mcp-changed]')).toBeNull()

    // Unavailable servers are named.
    fireEvent.click(screen.getByRole('switch', { name: 'Toggle fs' }))
    await waitFor(() => expect(document.querySelector('[data-mcp-changed]')).toBeTruthy())
    answer = { status: 'reloaded', session: 'applied', unavailable: ['blender'] }
    fireEvent.click(screen.getByRole('button', { name: 'Apply to the open conversation' }))
    await waitFor(() => expect(screen.getByText(/did not connect: blender/)).toBeTruthy())

    // A gateway error is shown as its message.
    fireEvent.click(screen.getByRole('switch', { name: 'Toggle fs' }))
    await waitFor(() => expect(document.querySelector('[data-mcp-changed]')).toBeTruthy())
    reload.mockRejectedValueOnce(new Error(`Error invoking remote method 'gw:request': Error: ${JSON.stringify({ gw: { message: 'gateway is restarting', code: 5 } })}`))
    fireEvent.click(screen.getByRole('button', { name: 'Apply to the open conversation' }))
    await waitFor(() => expect(screen.getByText('Could not reload MCP servers: gateway is restarting')).toBeTruthy())
    expect(request.mock.calls.filter(c => c[0] === 'reload.mcp')).toHaveLength(3)

    // No open conversation: the line stays, the button does not.
    cleanup()
    useChat.setState({ sessionId: null })
    render(<CapabilitiesTab initialTab="connectors" />)
    await waitFor(() => expect(screen.getByText('fs')).toBeTruthy())
    fireEvent.click(screen.getByRole('switch', { name: 'Toggle fs' }))
    await waitFor(() => expect(document.querySelector('[data-mcp-changed]')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Apply to the open conversation' })).toBeNull()
  })
})

describe('C3: Messaging and pairing', () => {
  const platform = {
    id: 'telegram', name: 'Telegram', enabled: true, state: 'connected',
    env_vars: [{ key: 'TELEGRAM_BOT_TOKEN', prompt: 'Bot token', is_password: true, is_set: true, required: true }]
  }
  const setup = (over: Record<string, unknown> = {}) => {
    const save = vi.fn(async () => ({ ok: true, hot_served: true, live: { applied: true, state: 'connected' } }))
    const test = vi.fn(async () => ({ ok: true, message: 'Telegram is connected.' }))
    const install = vi.fn(async () => ({ ok: true }))
    w.ops = {
      messagingPlatforms: async () => ({
        platforms: [platform],
        available: [{ name: 'discord', title: 'Discord', summary: 'Chat on Discord.' }]
      }),
      pairingList: async () => ({
        pending: [{ platform: 'telegram', user_id: 'u1', user_name: 'Alice', request_id: '0123456789abcdef', age_minutes: 4 }],
        approved: [{ platform: 'telegram', user_id: 'u2', user_name: 'Bob' }]
      }),
      messagingPlatformSave: save, messagingPlatformTest: test, messagingInstall: install, ...over
    }
    return { save, test, install }
  }

  it('shows state and fields, saves typed values and clears them, tests, and approves a named pairing with platform', async () => {
    const { save, test, install } = setup()
    const approve = vi.fn(async () => ({ ok: true }))
    const revoke = vi.fn(async () => ({ ok: true }))
    w.ops.pairingApprove = approve
    w.ops.pairingRevoke = revoke
    render(<MessagingSubpage />)
    await waitFor(() => expect(screen.getByText('Telegram')).toBeTruthy())
    expect(screen.getByText('Connected')).toBeTruthy()
    expect(screen.getByText(/QR sign-in for Telegram needs Hermes Desktop or the terminal setup command/)).toBeTruthy()
    const token = screen.getByLabelText('Bot token') as HTMLInputElement
    expect(token.type).toBe('password')
    fireEvent.change(token, { target: { value: 'tok-123' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save fields' }))
    await waitFor(() => expect(save).toHaveBeenCalledWith('telegram', { env: { TELEGRAM_BOT_TOKEN: 'tok-123' } }))
    await waitFor(() => expect((screen.getByLabelText('Bot token') as HTMLInputElement).value).toBe(''))

    fireEvent.click(screen.getByRole('button', { name: 'Test' }))
    await waitFor(() => expect(test).toHaveBeenCalledWith('telegram'))
    await waitFor(() => expect(screen.getByText('Telegram is connected.')).toBeTruthy())

    fireEvent.click(screen.getByRole('switch', { name: 'Enable Telegram' }))
    await waitFor(() => expect(save).toHaveBeenCalledWith('telegram', { enabled: false }))

    fireEvent.click(screen.getByRole('button', { name: 'Approve Alice on telegram' }))
    await waitFor(() => expect(approve).toHaveBeenCalledWith('telegram', '0123456789abcdef'))

    fireEvent.click(screen.getByRole('button', { name: 'Revoke Bob on telegram' }))
    expect(revoke).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Confirm revoke Bob on telegram' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Install' }))
    await waitFor(() => expect(install).toHaveBeenCalledWith('discord'))
  })

  it('says so when the gateway has no messaging list', async () => {
    w.ops = { messagingPlatforms: async () => { throw new Error('404: Not Found') }, pairingList: async () => ({ pending: [], approved: [] }) }
    render(<MessagingSubpage />)
    await waitFor(() => expect(screen.getByText('This gateway does not list messaging platforms.')).toBeTruthy())
  })
})

describe('C5: Webhooks', () => {
  it('enables the platform, creates with the secret shown once, toggles, and deletes behind two clicks', async () => {
    const enable = vi.fn(async () => ({ ok: true, restart_started: true }))
    const create = vi.fn(async (_body: Record<string, unknown>) => ({ ok: true, name: 'new', url: 'http://127.0.0.1:8765/webhooks/new', secret: 's3cr3t-value' }))
    const toggle = vi.fn(async (_name: string, enabled: boolean) => ({ ok: true, name: 'gh', enabled }))
    const remove = vi.fn(async () => ({ ok: true }))
    w.ops = {
      webhooksList: async () => ({ enabled: false, subscriptions: [{ name: 'gh', deliver: 'log', events: ['push'], enabled: true, url: 'http://127.0.0.1:8765/webhooks/gh' }] }),
      webhooksEnable: enable, webhooksCreate: create, webhooksToggle: toggle, webhooksDelete: remove
    }
    render(<WebhooksSubpage />)
    await waitFor(() => expect(screen.getByText('Webhooks Are Off')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Enable webhooks' }))
    await waitFor(() => expect(enable).toHaveBeenCalled())

    fireEvent.click(screen.getByRole('switch', { name: 'Enable webhook gh' }))
    await waitFor(() => expect(toggle).toHaveBeenCalledWith('gh', false))

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(remove).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Confirm delete' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'New webhook' }))
    const nameInput = screen.getByLabelText('Webhook name')
    fireEvent.change(nameInput, { target: { value: 'new' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create webhook' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0][0]).toMatchObject({ name: 'new', deliver: 'log', signature: 'generic' })
    expect(create.mock.calls[0][0]).not.toHaveProperty('secret')

    await waitFor(() => expect(screen.getByText('s3cr3t-value')).toBeTruthy())
    expect(screen.getByText('http://127.0.0.1:8765/webhooks/new')).toBeTruthy()
    fireEvent.click(within(document.querySelector('[role="dialog"]') as HTMLElement).getByTitle('Copy the webhook secret'))
    expect(w.shell.copy).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByText('s3cr3t-value')).toBeNull()
  })

  it('says so when the gateway has no webhooks API', async () => {
    w.ops = { webhooksList: async () => { throw new Error('404: Not Found') } }
    render(<WebhooksSubpage />)
    await waitFor(() => expect(screen.getByText('This gateway has no webhooks API.')).toBeTruthy())
  })

  it('drops unknown fields before posting a new webhook', () => {
    expect(webhookCreateBody({ name: 'n', description: ' d ', events: [' push ', ''], skills: [' s '], deliver: 'log', deliver_only: true, signature: 'github', profile: 'x', secret: 'mine', other: 1 }))
      .toEqual({ name: 'n', description: 'd', events: ['push'], skills: ['s'], deliver: 'log', deliver_only: true, signature: 'github' })
    expect(() => webhookCreateBody({ description: 'no name' })).toThrow(/name is required/)
  })
})

it('C4: a profile is created, renamed and deleted with the ticket Hermes asks for, every other call with the ordinary one', () => {
  expect(grantFor('/api/profiles', 'POST')).toEqual({ purpose: 'native-profile-create' })
  expect(grantFor('/api/profiles/my-lab', 'PATCH')).toEqual({ purpose: 'native-profile-registry', profile: 'my-lab' })
  expect(grantFor('/api/profiles/my-lab?x=1', 'DELETE')).toEqual({ purpose: 'native-profile-registry', profile: 'my-lab' })
  for (const [path, method] of [['/api/profiles', 'GET'], ['/api/profiles/active', 'GET'], ['/api/profiles/my-lab/soul', 'DELETE'], ['/api/sessions/1', 'DELETE'], ['/api/config', 'PUT']]) expect(grantFor(path, method)).toEqual({ purpose: 'native-http' })
})

it('a call that deletes or overwrites what a profile owns names the profile of this gateway, every other call is left alone', () => {
  const home = 'C:\\h\\hermes', lab = 'C:\\h\\hermes\\profiles\\lab'
  for (const [method, path] of [['POST', '/api/curator/run'], ['POST', '/api/ops/checkpoints/prune'], ['POST', '/api/memory/pending/all/approve'], ['POST', '/api/memory/pending/p1/discard'],
    ['DELETE', '/api/sessions/empty'], ['DELETE', '/api/webhooks/gh'], ['DELETE', '/api/providers/oauth/claude/accounts/2']]) {
    expect(withProfile(path, method, home)).toBe(`${path}?profile=default`)
    expect(withProfile(path, method, lab)).toBe(`${path}?profile=lab`)
  }
  expect(withProfile('/api/webhooks/gh?a=1', 'DELETE', home)).toBe('/api/webhooks/gh?a=1&profile=default')
  expect(withProfile('/api/webhooks/gh?profile=lab', 'DELETE', home)).toBe('/api/webhooks/gh?profile=lab')
  for (const [method, path] of [['GET', '/api/webhooks/gh'], ['PUT', '/api/webhooks/gh/enabled'], ['DELETE', '/api/sessions/1'], ['DELETE', '/api/providers/oauth/claude']]) expect(withProfile(path, method, home)).toBe(path)
})

describe('C4: Profiles create, rename, delete', () => {
  it('never offers rename or delete on the default profile, creates, and deletes a profile only after the second click', async () => {
    const create = vi.fn(async (body: Record<string, unknown>) => ({ ok: true, name: body.name }))
    const rename = vi.fn(async (_name: string, to: string) => ({ ok: true, name: to }))
    const remove = vi.fn(async () => ({ ok: true }))
    w.ops = {
      profilesList: async () => ({ active: 'default', profiles: [{ name: 'default', is_default: true, path: 'C:\\hermes' }, { name: 'work', path: 'C:\\profiles\\work', skill_count: 3 }] }),
      profileActivate: vi.fn(async () => ({ ok: true })), profilesCreate: create, profilesRename: rename, profilesDelete: remove
    }
    render(<ProfilesSubpage />)
    await waitFor(() => expect(screen.getByText('work')).toBeTruthy())
    const defaultRow = document.querySelector('[data-profile="default"]') as HTMLElement
    expect(within(defaultRow).queryByRole('button', { name: 'Rename' })).toBeNull()
    expect(within(defaultRow).queryByRole('button', { name: 'Delete' })).toBeNull()
    const workRow = document.querySelector('[data-profile="work"]') as HTMLElement
    expect(within(workRow).getByRole('button', { name: 'Rename' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'New profile' }))
    fireEvent.change(screen.getByLabelText('New profile name'), { target: { value: 'Bad Name' } })
    expect((screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('New profile name'), { target: { value: 'lab' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith({ name: 'lab', clone_from: 'default' }))

    fireEvent.click(within(workRow).getByRole('button', { name: 'Delete' }))
    expect(remove).not.toHaveBeenCalled()
    expect(screen.getByText(/removes its folder.*cannot be undone/)).toBeTruthy()
    expect(within(workRow).getByRole('button', { name: 'Confirm delete' })).toBeTruthy()
  })

  it('main refuses a bad profile name and the default profile delete', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>(), webContents = {}, event = { sender: webContents }
    registerHermesApiIpc({ handle: (c: string, fn: (...args: unknown[]) => unknown) => handlers.set(c, fn) } as never, () => ({ isDestroyed: () => false, webContents }) as never)
    expect(() => handlers.get('ops:profile-rename')!(event, '../x', 'ok')).toThrow(/lowercase letters/)
    expect(() => handlers.get('ops:profile-delete')!(event, 'default')).toThrow(/default profile cannot be deleted/i)
    await handlers.get('ops:profile-create')!(event, { name: 'lab', clone_from: 'default', profile: 'other' })
    expect(http).toHaveBeenLastCalledWith('/api/profiles', expect.objectContaining({ method: 'POST', body: { name: 'lab', clone_from: 'default' } }))
    http.mockImplementation(async (path: string) => path === '/api/profiles/active' ? { active: 'work', current: 'default' } : { profiles: [{ name: 'default', is_default: true }, { name: 'work' }] })
    expect(await handlers.get('ops:profiles-list')!(event)).toMatchObject({ active: 'work' })
    http.mockImplementation(async (path: string) => { if (path === '/api/profiles/active') throw new Error('404: gone'); return { profiles: [] } })
    expect(await handlers.get('ops:profiles-list')!(event)).toEqual({ profiles: [] })
    await handlers.get('ops:profile-delete')!(event, 'work')
    expect(http).toHaveBeenLastCalledWith('/api/profiles/work', expect.objectContaining({ method: 'DELETE' }))
  })
})

describe('main: secrets stay out of the window and pairing is validated', () => {
  it('messaging platforms never return env values, and approve sends only platform and request_id', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>(), webContents = {}, event = { sender: webContents }
    registerHermesApiIpc({ handle: (c: string, fn: (...args: unknown[]) => unknown) => handlers.set(c, fn) } as never, () => ({ isDestroyed: () => false, webContents }) as never)
    http.mockImplementation(async (path: string) => {
      if (path === '/api/messaging/platforms') return { platforms: [{ id: 'telegram', env_vars: [{ key: 'TELEGRAM_BOT_TOKEN', value: 'secret-token', is_password: true }, { key: 'TELEGRAM_ALLOWED_USERS', value: '1', is_list: true }] }] }
      return { ok: true }
    })
    const platforms = await handlers.get('ops:messaging-platforms')!(event) as { platforms: Array<{ env_vars: Array<Record<string, unknown>> }> }
    expect(platforms.platforms[0].env_vars.every(v => v.value === null)).toBe(true)
    expect(platforms.platforms[0].env_vars[0]).toMatchObject({ key: 'TELEGRAM_BOT_TOKEN', is_password: true })

    await handlers.get('ops:pairing-approve')!(event, 'telegram', '0123456789abcdef')
    expect(http).toHaveBeenLastCalledWith('/api/pairing/approve', expect.objectContaining({ method: 'POST', body: { platform: 'telegram', request_id: '0123456789abcdef' } }))
    expect(() => handlers.get('ops:pairing-approve')!(event, 'telegram', 'abc')).toThrow(/invalid pairing request/)
    expect(() => handlers.get('ops:pairing-approve')!(event, '../x', '0123456789abcdef')).toThrow(/invalid pairing platform/)
  })

  it('skills updates reports whether update-one exists, from a read-only GET probe', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>(), webContents = {}, event = { sender: webContents }
    registerHermesApiIpc({ handle: (c: string, fn: (...args: unknown[]) => unknown) => handlers.set(c, fn) } as never, () => ({ isDestroyed: () => false, webContents }) as never)
    http.mockImplementation(async (path: string) => {
      if (path === '/api/skills/hub/updates') return { updates: [{ name: 'notes', identifier: 'github/x/notes' }] }
      if (path === '/api/skills/hub/update-one') throw new Error('404: No such API endpoint')
      return {}
    })
    const res = await handlers.get('cap:skills-updates')!(event) as { updates: unknown[]; canUpdateOne: boolean }
    expect(res.updates).toHaveLength(1)
    expect(res.canUpdateOne).toBe(false)
    await flush()
  })
})
