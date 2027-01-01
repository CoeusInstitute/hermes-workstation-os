import { useEffect } from 'react'
import { create } from 'zustand'
import type { ConnStatus } from '../../shared/types'
import { useInstances } from '../sessions/useInstances'
import { ProviderAuthNotice } from './ProviderAuthNotice'

// G5: single shared subscription to `gw:status` across the renderer instead of 11+ independent ipcRenderer listeners.
let started = false
/** `epoch` advances on every `ready` transition so mounted catalogues and dropdowns refresh after a gateway restart. */
export const useGatewayStatus = create<{ status: ConnStatus; epoch: number }>(() => ({ status: { state: 'connecting' }, epoch: 0 }))

function ensureSubscribed() {
  if (started || typeof window === 'undefined' || !window.gw?.status || !window.gw?.onStatus) return
  started = true
  let live = false
  void window.gw.status().then(status => {
    if (live) return
    useGatewayStatus.setState(s => ({ status, epoch: status.state === 'ready' ? Math.max(1, s.epoch) : s.epoch }))
  }).catch(() => {})
  window.gw.onStatus(status => {
    live = true
    useGatewayStatus.setState(s => ({ status, epoch: status.state === 'ready' ? s.epoch + 1 : s.epoch }))
  })
}

export function useConnection(): ConnStatus {
  useEffect(() => { ensureSubscribed() }, [])
  return useGatewayStatus(s => s.status)
}

export function useGatewayEpoch(): number {
  useEffect(() => { ensureSubscribed() }, [])
  return useGatewayStatus(s => s.epoch)
}

const TEXT: Record<string, string> = {
  connecting: 'Connecting to the Hermes gateway',
  reconnecting: 'Gateway connection lost. Reconnecting',
  down: 'The Hermes gateway is not reachable',
  incompatible: 'This Hermes version is not compatible with the workstation shell'
}

export function ConnectionBanner() {
  const status = useConnection()
  const activeId = useInstances(s => s.activeId)
  const activeInstance = useInstances(s => s.instances.find(i => i.id === s.activeId))
  const selectInstance = useInstances(s => s.select)
  const epoch = useGatewayEpoch()
  if (status.state === 'ready') return <ProviderAuthNotice epoch={epoch} />
  const blocking = status.state === 'incompatible' || status.state === 'down'
  const heading = activeId !== 'local' && activeInstance
    ? status.state === 'connecting'
      ? `Connecting to ${activeInstance.name}`
      : status.state === 'reconnecting'
        ? `Reconnecting to ${activeInstance.name}`
        : `${activeInstance.name} is not reachable`
    : TEXT[status.state]
  return (
    <div role="alert" className={`flex shrink-0 items-center gap-3 px-3 py-2 text-sm ${blocking ? 'bg-rk/15 text-tx' : 'bg-sf3 text-tx2'}`}>
      <span className={`h-2 w-2 shrink-0 rounded-full ${blocking ? 'bg-rk' : 'bg-ng'}`} />
      <span className="font-medium">{heading}</span>
      {status.detail ? <span className="min-w-0 flex-1 truncate text-tx2">{status.detail}</span> : <span className="flex-1" />}
      {activeId !== 'local' ? (
        <button type="button" className="btn btn-quiet !h-6 shrink-0 text-xs text-ac" onClick={() => void selectInstance('local')}>
          Back to This device
        </button>
      ) : null}
    </div>
  )
}
