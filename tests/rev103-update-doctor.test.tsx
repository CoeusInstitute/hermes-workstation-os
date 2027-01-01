// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseMarkerVerdict, resolvePostUpdateState, wrapUpdateHandoff } from '../src/main/ops'
import { BackendPanel } from '../src/renderer/backend/Backend'
import { Maintenance, useMaintenance } from '../src/renderer/backend/Maintenance'
import { buildPostUpdateDoctorCommand, useOps } from '../src/renderer/backend/ops'
import { useChat } from '../src/renderer/chat/useChat'
import { useSessions } from '../src/renderer/sessions/useSessions'
import { usePanelControl } from '../src/renderer/shell/panelControl'

vi.mock('electron', () => ({ app: {} }))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  useMaintenance.setState({ open: false })
  useOps.setState(useOps.getInitialState(), true)
  usePanelControl.setState({ leftCollapsed: false, rightCollapsed: false, toggleLeft: () => {}, toggleRight: () => {} })
})

describe('rev103 hardened Hermes update handoff and post-update Workstation Doctor trigger', () => {
  it('parses windows.ps1 -MarkerOp reclaim verdicts cleanly', () => {
    expect(parseMarkerVerdict('absent\r\n')).toEqual({ status: 'absent' })
    expect(parseMarkerVerdict('reclaimed\n')).toEqual({ status: 'reclaimed' })
    expect(parseMarkerVerdict('busy\n')).toEqual({ status: 'busy' })
    expect(parseMarkerVerdict('live 9876\r\n')).toEqual({ status: 'live', pid: 9876 })
    expect(parseMarkerVerdict('unexpected text')).toEqual({ status: 'unknown' })
  })

  it('builds a System32 EncodedCommand handoff preserving spaces in RelaunchExe and rejecting unsafe paths', () => {
    const exe = 'C:\\Projects\\hermes-workstation-os\\release\\win-unpacked\\Hermes Workstation.exe'
    const wrapped = wrapUpdateHandoff('C:\\Users\\user\\AppData\\Local\\hermes', 'main', exe, {
      SystemRoot: 'C:\\Windows',
      hermes_update_handoff: 'stale'
    })
    expect(wrapped.command).toBe('C:\\Windows\\System32\\cmd.exe')
    expect(wrapped.cwd).toBe('C:\\Windows\\System32')
    expect(wrapped.args).toContain('-EncodedCommand')
    expect(wrapped.env.hermes_update_handoff).toBeUndefined()
    const payload = JSON.parse(wrapped.env.HERMES_UPDATE_HANDOFF!)
    expect(payload.script).toContain('windows.ps1')
    expect(payload.parameters).toEqual({
      InstallRoot: expect.stringContaining('hermes-agent'),
      Channel: 'main',
      RelaunchExe: exe
    })

    const unsafe = wrapUpdateHandoff('C:\\h', 'branch:fix/v2', 'C:\\bad & calc.exe', { SystemRoot: 'C:\\Windows' })
    const unsafePayload = JSON.parse(unsafe.env.HERMES_UPDATE_HANDOFF!)
    expect(unsafePayload.parameters.Branch).toBe('fix/v2')
    expect(unsafePayload.parameters.RelaunchExe).toBeUndefined()
    expect(() => wrapUpdateHandoff('C:\\h', 'main; calc', null, {})).toThrow('Unknown update target')
  })

  it('resolves post-update states across success, manual warnings, failure, expiry, and external drift', () => {
    const now = 1_700_000_000_000
    const marker = { triggeredAt: now - 60_000, fromSha: '1111111111', clientSha: '1111111111', target: 'main', rollback: false, runDoctor: true }

    // Failed update never launches Workstation Doctor.
    const failed = resolvePostUpdateState({
      marker,
      result: { ok: false, exit_code: 1, message: 'Update failed (exit 1).' },
      gatewaySha: '1111111111',
      clientSha: '1111111111',
      now
    })
    expect(failed).toMatchObject({ kind: 'failed', runDoctor: false, message: 'Update failed (exit 1).' })

    // Successful update launches Workstation Doctor when runDoctor is enabled.
    const ok = resolvePostUpdateState({
      marker,
      result: { ok: true, exit_code: 0, message: 'Update complete.' },
      gatewaySha: '2222222222',
      clientSha: '1111111111',
      now
    })
    expect(ok).toMatchObject({ kind: 'updated', runDoctor: true, fromSha: '1111111111', toSha: '2222222222' })

    // Unchecked runDoctor respects user opt-out.
    const optOut = resolvePostUpdateState({
      marker: { ...marker, runDoctor: false },
      result: { ok: true, exit_code: 0 },
      gatewaySha: '2222222222',
      clientSha: '1111111111',
      now
    })
    expect(optOut).toMatchObject({ kind: 'updated', runDoctor: false })

    // Manual follow-up surfaces warning AND runs doctor when code moved.
    const manual = resolvePostUpdateState({
      marker,
      result: { ok: true, manual: true, message: 'Desktop app build owed', warnings: ['build owed'] },
      gatewaySha: '2222222222',
      clientSha: '1111111111',
      now
    })
    expect(manual).toMatchObject({ kind: 'manual', runDoctor: true, message: 'Desktop app build owed' })

    // Expired marker (>24h) is ignored; external drift is still surfaced without auto-running doctor.
    const drift = resolvePostUpdateState({
      marker: { ...marker, triggeredAt: now - 30 * 60 * 60 * 1000 },
      result: null,
      gatewaySha: '3333333333',
      clientSha: '1111111111',
      now
    })
    expect(drift).toMatchObject({ kind: 'drift', runDoctor: false, fromSha: '1111111111', toSha: '3333333333' })

    // Aligned checkout with no marker produces null.
    expect(resolvePostUpdateState({ marker: null, result: null, gatewaySha: '1111111111', clientSha: '1111111111', now })).toBeNull()
  })

  it('auto-triggers /hermes-workstation-doctor in a new session after a successful Workstation update and skips on failure', async () => {
    const toggleRight = vi.fn()
    const select = vi.spyOn(useSessions.getState(), 'select').mockImplementation(() => {})
    const open = vi.spyOn(useChat.getState(), 'open').mockResolvedValue(undefined)
    const send = vi.spyOn(useChat.getState(), 'send').mockResolvedValue(undefined)
    usePanelControl.setState({ rightCollapsed: true, toggleRight })

    // Failure case: no doctor session launched.
    vi.stubGlobal('ops', { postUpdate: async () => ({ kind: 'failed', message: 'Stash conflict', runDoctor: false }) })
    await useOps.getState().checkPostUpdate()
    expect(send).not.toHaveBeenCalled()
    expect(useOps.getState().updateMessage).toEqual({ ok: false, text: 'Stash conflict' })

    // Success case: expands right column, opens a fresh session, sends /hermes-workstation-doctor with provenance.
    const updatedNotice = { kind: 'updated' as const, fromSha: 'aaaa11112222', toSha: 'bbbb33334444', clientSha: 'aaaa11112222', target: 'main', runDoctor: true }
    vi.stubGlobal('ops', { postUpdate: async () => updatedNotice })
    await useOps.getState().checkPostUpdate()
    await act(async () => { await Promise.resolve() })
    expect(toggleRight).toHaveBeenCalledTimes(1)
    expect(select).toHaveBeenCalledWith(null)
    expect(open).toHaveBeenCalledWith(null)
    expect(send).toHaveBeenCalledWith(buildPostUpdateDoctorCommand(updatedNotice))
    expect(send.mock.calls[0][0]).toContain('/hermes-workstation-doctor')
    expect(send.mock.calls[0][0]).toContain('aaaa1111')
    expect(send.mock.calls[0][0]).toContain('bbbb3333')
  })

  it('shows one-shot drift toast and Run Doctor action in BackendPanel, and lets Maintenance opt out of auto-doctor', async () => {
    const toasts: unknown[] = []
    const onToast = (e: Event) => { toasts.push((e as CustomEvent).detail) }
    window.addEventListener('hw:toast', onToast)
    try {
      const driftNotice = { kind: 'drift' as const, fromSha: '1111aaaa', toSha: '2222bbbb', clientSha: '1111aaaa', runDoctor: false }
      vi.stubGlobal('ops', {
        postUpdate: async () => driftNotice,
        status: async () => ({ reachable: true, version: '1.0.6', sha: '2222bbbb', state: 'running', components: {}, platforms: [], diskUsedPercent: 40, log: [], logPath: '', desktopRunning: false }),
        pulse: async () => null
      })
      vi.stubGlobal('gw', { onEvent: () => () => {} })

      await useOps.getState().checkPostUpdate()
      await useOps.getState().checkPostUpdate() // deduped per SHA: only one toast!
      expect(toasts).toHaveLength(1)
      expect((toasts[0] as { actionLabel?: string }).actionLabel).toBe('Run Doctor')
      expect((toasts[0] as { text: string }).text).not.toMatch(/updated/) // different is not newer: nothing was updated
      expect(buildPostUpdateDoctorCommand(driftNotice)).toMatch(/made with Hermes 1111aaaa, and 2222bbbb is running.*never sync it back/)

      useOps.setState({ updateInfo: { update_available: true, can_apply: true, current_version: '1.0.6+324.g58d57a5', branch: 'main', behind: -1 } })
      render(<BackendPanel close={() => {}} conn={{ state: 'ready' }} />)
      expect(screen.getByText(/Installed 1\.0\.6\+324\.g58d57a5/)).toBeTruthy()
      expect(screen.getByText(/newer commits ready/)).toBeTruthy()
      expect(document.querySelector('[data-workstation-drift]')?.textContent).toMatch(/Yours is 2222bbbb/)
      expect(document.querySelector('[data-workstation-drift]')?.textContent).not.toMatch(/ahead/)
    } finally {
      window.removeEventListener('hw:toast', onToast)
    }

    cleanup()
    const update = vi.fn(async () => ({ reopens: true }))
    vi.stubGlobal('ops', { status: async () => ({ version: '1.0.6', desktopRunning: false }), update })
    useOps.setState({ updateInfo: { update_available: true, can_apply: true, channel_selectable: true, branch: 'main', behind: 5 } })
    useMaintenance.setState({ open: true })
    await act(async () => { render(<Maintenance />) })
    fireEvent.click(screen.getByRole('button', { name: 'Update now' }))
    const checkbox = screen.getByRole('checkbox') as HTMLInputElement
    expect(checkbox.checked).toBe(true)
    fireEvent.click(checkbox)
    expect(checkbox.checked).toBe(false)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Update Hermes' })) })
    expect(update).toHaveBeenCalledWith({ closeDesktop: false, target: 'main', rollback: false, runDoctor: false })
  })
})
