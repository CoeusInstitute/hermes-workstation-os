import { useEffect, useRef } from 'react'
import { create } from 'zustand'
import type { ConnStatus, HermesUpdateInfo, OpId, OpRun, UpdateChannel, UpdateTarget } from '../../shared/types'

/** The maintenance operation that is running or ran last, plus live Hermes update state mirrored across Backend, Maintenance & Settings. */
interface OpsState {
  run: OpRun | null
  error: string | null
  updateInfo: HermesUpdateInfo | null
  updateCheckFailed: boolean
  checkingUpdate: boolean
  updateMessage: { ok: boolean; text: string } | null
  restartingGw: boolean
  setRestartingGw(on: boolean): void
  start(id: OpId, target?: UpdateTarget): Promise<void>
  saveChannel(channel: UpdateChannel): Promise<void>
  stop(): Promise<void>
  checkUpdates(force?: boolean): Promise<HermesUpdateInfo | null>
}

const message = (error: unknown) => String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export const useOps = create<OpsState>((set, get) => ({
  run: null,
  error: null,
  updateInfo: null,
  updateCheckFailed: false,
  checkingUpdate: false,
  updateMessage: null,
  restartingGw: false,
  setRestartingGw: on => set({ restartingGw: on }),
  start: async (id, target) => {
    set({ error: null })
    try { set({ run: await window.ops.run(id, target) }) } catch (error) { set({ error: message(error) }) }
  },
  stop: async () => { await window.ops.stop().catch(() => {}) },
  saveChannel: async channel => {
    if (get().checkingUpdate) return
    set({ checkingUpdate: true, updateMessage: null })
    try {
      const info = await window.ops.saveChannel(channel)
      const verified = (info.channel || info.branch) === channel
      set({ updateInfo: info, checkingUpdate: false, updateCheckFailed: info.behind == null && !info.update_available && !info.held,
        updateMessage: { ok: verified, text: verified ? `Saved ${channel} for this install. Nothing installed.` : 'Channel not confirmed. Check again.' } })
    } catch (error) {
      // The gateway can save successfully before its follow-up check times out.
      set({ checkingUpdate: false, updateMessage: { ok: false, text: message(error) } })
      await get().checkUpdates(true)
    }
  },
  checkUpdates: async (force = false) => {
    if (get().checkingUpdate) return get().updateInfo
    set({ checkingUpdate: true, updateCheckFailed: false, ...(force ? { updateMessage: null } : {}) })
    try {
      const info = await window.ops.updateCheck(force)
      // B13: behind === null with !update_available and a message means the check itself failed.
      const checkFailed = info.behind == null && !info.update_available && !info.held && info.can_apply !== false
      set({ updateInfo: info, checkingUpdate: false, updateCheckFailed: checkFailed, ...(checkFailed ? {} : { updateMessage: null }) })
      return info
    } catch (err) {
      set({ checkingUpdate: false, updateCheckFailed: true, ...(force ? { updateMessage: { ok: false, text: message(err) } } : {}) })
      return null
    }
  }
}))

export const OP_LABEL: Record<OpId, string> = { doctor: 'Doctor', audit: 'Security audit', backup: 'Backup', 'update-check': 'Update check', 'update-plan': 'Restart plan', restart: 'Gateway restart' }

/** Follows main's operation and silently checks for Hermes updates once the gateway connects. */
export function watchOps(): () => void {
  void window.ops.state().then(run => useOps.setState({ run })).catch(() => {})
  void window.gw.status().then(s => { if (s.state === 'ready') void useOps.getState().checkUpdates(false) }).catch(() => {})
  const offStatus = window.gw.onStatus(s => { if (s.state === 'ready' && !useOps.getState().updateInfo) void useOps.getState().checkUpdates(false) })
  const offLine = window.ops.onLine(({ id, line }) => useOps.setState(s => (s.run && s.run.id === id ? { run: { ...s.run, lines: [...s.run.lines, line] } } : s)))
  const offDone = window.ops.onDone(run => {
    useOps.setState({ run })
    const { updateInfo, checkUpdates } = useOps.getState()
    if (run.id === 'update-check' && (!run.target || run.target === (updateInfo?.channel || updateInfo?.branch))) void checkUpdates(true)
  })
  return () => { offStatus(); offLine(); offDone() }
}

export const ipcMessage = message

/** Formats the active backend update track (channel, branch, release target, ahead-of-release) from `/api/hermes/update/check` (HADESK-360). */
export function updateTrackLabel(info: HermesUpdateInfo | null | undefined): string {
  if (!info) return ''
  const channel = info.channel?.trim() || ''
  const branch = info.branch?.trim() || ''
  const rawVer = info.source_version?.trim().replace(/^v/i, '') || ''
  const ver = rawVer ? `v${rawVer}` : ''
  if (info.ahead_of_release === true) {
    const target = [channel, ver].filter(Boolean).join(' ') || branch
    return target ? `ahead of ${target}` : ''
  }
  if (channel) {
    if (info.ahead_of_release === false && ver) return `${channel} ${ver}`
    return branch && branch !== channel ? `${channel} (${branch})` : channel
  }
  return branch || ver
}

/** How long a restart may go without the socket dropping before the window says so. */
export const RESTART_DROP_MS = 30_000

/** `/api/gateway/restart` only spawns the restart, so the socket is still `ready` when it answers: the restart is over
 *  when the connection has left `ready` and come back. Calls `settled` then, and `stuck` when it never left. */
export function useRestartWatch(active: boolean, state: ConnStatus['state'], settled: () => void, stuck: () => void): void {
  const left = useRef(false)
  const last = useRef({ settled, stuck })
  last.current = { settled, stuck }
  useEffect(() => {
    if (!active) { left.current = false; return }
    if (state !== 'ready') left.current = true
    else if (left.current) { left.current = false; last.current.settled() }
  }, [active, state])
  useEffect(() => {
    if (!active) return
    const timer = setTimeout(() => { if (!left.current) last.current.stuck() }, RESTART_DROP_MS)
    return () => clearTimeout(timer)
  }, [active])
}