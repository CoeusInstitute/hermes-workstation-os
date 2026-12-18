import { Puzzle, RotateCw } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { useConnection, useGatewayEpoch } from '../shell/ConnectionBanner'
import { openCapabilities } from '../viewport/useTabs'
import { PLUGINS_CHANGED, type PluginTabDef } from './registry'

/** A canvas plugin tab is drawn by the Workstation and filled by a Hermes plugin. When that plugin is removed, switched
 *  off or not serving, the tab says so and leads to where it is fixed, instead of showing the route's raw error. */
export function PluginGate({ def, children }: { def: PluginTabDef; children: ReactNode }) {
  const gateway = useConnection().state
  const gatewayEpoch = useGatewayEpoch()
  const [live, setLive] = useState<boolean | null>(null)
  const seqRef = useRef(0)
  const check = useCallback(() => {
    const seq = ++seqRef.current
    // Keep current `live` state steady while re-checking so a failed gate never unmounts/remounts children on transient checks.
    void window.plugins.status()
      .then(s => { if (seqRef.current === seq) setLive(s?.[def.backendId] === true) })
      .catch(() => { if (seqRef.current === seq) setLive(false) })
  }, [def.backendId])
  useEffect(() => { if (gateway === 'ready') check() }, [gateway, gatewayEpoch, check])
  // Hermes mounts a plugin's routes on the first request after it is installed or enabled: no restart, only a new check.
  useEffect(() => {
    window.addEventListener(PLUGINS_CHANGED, check)
    return () => window.removeEventListener(PLUGINS_CHANGED, check)
  }, [check])

  // Unknown yet (null) draws the tab: a healthy backend never flashes this panel.
  if (live !== false) return <>{children}</>
  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-3 bg-bg px-6 text-center" data-plugin-gate={def.backendId}>
      <def.icon size={22} strokeWidth={1.5} className="text-tx3" />
      <p className="text-sm font-medium text-tx">{def.title} has no backend to read from</p>
      <p className="max-w-[460px] text-xs leading-5 text-tx2 [text-wrap:balance]">
        This tab shows data from the Hermes plugin <span className="num whitespace-nowrap">{def.backendId}</span>, which is not installed or is switched off.
      </p>
      <div className="flex items-center gap-2">
        <button type="button" className="btn btn-primary" onClick={() => openCapabilities('plugins')}>
          <Puzzle size={13} strokeWidth={1.5} />Install or enable it in Capabilities
        </button>
        <button type="button" className="btn btn-quiet" onClick={check}>
          <RotateCw size={13} strokeWidth={1.5} />Check again
        </button>
      </div>
    </div>
  )
}
