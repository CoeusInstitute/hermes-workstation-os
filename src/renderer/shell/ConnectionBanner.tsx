import { useEffect } from 'react'
import { create } from 'zustand'
import type { ConnStatus } from '../../shared/types'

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
  if (status.state === 'ready') return null
  const blocking = status.state === 'incompatible' || status.state === 'down'
  return (
    <div role="alert" className={`flex shrink-0 items-center gap-3 px-3 py-2 text-sm ${blocking ? 'bg-rk/15 text-tx' : 'bg-sf3 text-tx2'}`}>
      <span className={`h-2 w-2 shrink-0 rounded-full ${blocking ? 'bg-rk' : 'bg-ng'}`} />
      <span className="font-medium">{TEXT[status.state]}</span>
      {status.detail ? <span className="min-w-0 truncate text-tx2">{status.detail}</span> : null}
    </div>
  )
}
