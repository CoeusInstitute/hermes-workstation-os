// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { opArgs, originHeads, readUpdateCheck, registerOpsIpc, updateHandoffArgs } from '../src/main/ops'
import { Maintenance, useMaintenance } from '../src/renderer/backend/Maintenance'
import { useOps } from '../src/renderer/backend/ops'
import { UPDATE_CHANNELS } from '../src/shared/types'

const http = vi.hoisted(() => vi.fn())
vi.mock('../src/main/hermesHttp', () => ({ hermesFetchJson: http }))
vi.mock('electron', () => ({ app: {} }))
afterEach(() => {
  cleanup(); vi.unstubAllGlobals(); useMaintenance.setState({ open: false }); useOps.setState(useOps.getInitialState(), true)
})

it('passes one matching target to check and handoff, never accepting a shell expression', () => {
  expect(opArgs('update-plan', 'h', '')).toEqual(['update', '--plan'])
  for (const c of UPDATE_CHANNELS) {
    expect(opArgs('update-check', 'h', '', c)).toEqual(['update', '--check', '--channel', c])
    expect(updateHandoffArgs('h', c).slice(-2)).toEqual(['-Channel', c])
  }
  const refs = ['main', 'fix/voice.v2', 'x&whoami', '-bad', 'oops%path%', 'a..b', 'x;1', 'a|b']
  expect(originHeads(refs.map(name => `${'a'.repeat(40)}\trefs/heads/${name}`).join('\r\n'))).toEqual(['fix/voice.v2'])
  expect(opArgs('update-check', 'h', '', 'branch:fix/voice.v2')).toEqual(['update', '--check', '--branch', 'fix/voice.v2'])
  expect(updateHandoffArgs('h', 'branch:fix/voice.v2').slice(-2)).toEqual(['-Branch', 'fix/voice.v2'])
  for (const name of refs.slice(2)) expect(() => updateHandoffArgs('h', `branch:${name}`)).toThrow()
  expect(readUpdateCheck(['The result is unavailable'], 0).failed).toBe(true)
  expect(readUpdateCheck(['⚕ Update available: 8 commits behind origin/main.'], 0).upToDate).toBe(false)
})

it('gates save and start in main; an unlisted branch is not a command', async () => {
  const handlers: Record<string, (...args: any[]) => any> = {}
  const sender = {}
  registerOpsIpc({ handle: (k: string, fn: any) => { handlers[k] = fn } } as never, () => ({ webContents: sender, isDestroyed: () => false }) as never, {})
  await expect(handlers['ops:save-channel']({ sender: {} }, 'stable')).rejects.toThrow(/workstation window/)
  await expect(handlers['ops:save-channel']({ sender }, 'main --force')).rejects.toThrow()
  expect(() => handlers['ops:run']({ sender }, 'update-check', 'branch:not-listed')).toThrow()
  await expect(handlers['update:start']({ sender }, { target: 'bogus' })).rejects.toThrow()
  expect(http).not.toHaveBeenCalled()
  await handlers['ops:save-channel']({ sender }, 'canary')
  expect(http).toHaveBeenCalledWith('/api/hermes/update/channel', expect.objectContaining({ method: 'POST', body: { channel: 'canary' } }))
})

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
it('separates previews, rollback confirmation, branch search and saving the default', async () => {
  const info = { update_available: true, can_apply: true, channel_selectable: true, branch: 'main', behind: 4 }
  const update = vi.fn(async () => ({ reopens: true }))
  const saveChannel = vi.fn(async () => ({ ...info, channel: 'stable', rollback_to: '1.0.3' }))
  const run = vi.fn(async () => ({ id: 'update-check', target: 'stable', lines: [], running: false, code: 0, startedAt: 1,
    update: readUpdateCheck(['→ Update channel: stable', '→ This checkout is newer than the selected release: stable v1.0.3.'], 0) }))
  vi.stubGlobal('ops', { status: async () => ({}), updateBranches: async () => ['feat/new', 'fix/mic'], run, update, saveChannel })
  useOps.setState({ updateInfo: info }); useMaintenance.setState({ open: true })
  await act(async () => { render(<Maintenance />) })
  click('Stable')
  expect(screen.queryByText('Update now')).toBeNull()
  await act(async () => { click('Check for update') })
  expect(run).toHaveBeenCalledWith('update-check', 'stable')
  click('Review rollback'); click('Not now')
  expect(update).not.toHaveBeenCalled(); expect(saveChannel).not.toHaveBeenCalled()
  click('Make default'); click('Cancel'); expect(saveChannel).not.toHaveBeenCalled()
  click('Make default'); await act(async () => { click('Save default') })
  expect(saveChannel).toHaveBeenCalledWith('stable'); expect(screen.getByText('Default: stable')).toBeTruthy()
  await act(async () => { click('Other branch…') })
  fireEvent.change(screen.getByLabelText('Filter origin branches'), { target: { value: 'mic' } })
  expect(screen.queryByText('feat/new')).toBeNull(); click('fix/mic')
  expect(screen.queryByText('Review rollback')).toBeNull(); expect(screen.queryByText('Make default')).toBeNull()
  click('Stable'); click('Review rollback'); await act(async () => { click('Roll back Hermes') })
  expect(update).toHaveBeenCalledWith({ closeDesktop: false, target: 'stable', rollback: true })
})