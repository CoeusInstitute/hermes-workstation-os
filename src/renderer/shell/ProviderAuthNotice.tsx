import {
  applyProviderAuthEvent,
  dismissProviderAuthBanner,
  EMPTY_PROVIDER_AUTH_HEALTH_STATE,
  hydrateProviderAuthState,
  type ProviderAuthHealthEntry,
  visibleStaleProviders
} from '@hermes/shared/provider-auth-health'
import { X } from 'lucide-react'
import { useEffect } from 'react'
import { create } from 'zustand'
import { useInstances } from '../sessions/useInstances'

// Kept outside the component: the notice is unmounted while the connection is down, and a dismissal outlives that.
const useProviderAuth = create(() => ({ health: EMPTY_PROVIDER_AUTH_HEALTH_STATE, refreshing: false, error: '' }))

const apply = (payload: unknown, connection: string | null | undefined) =>
  useProviderAuth.setState(s => ({ health: applyProviderAuthEvent(s.health, payload, connection).state, error: '' }))

async function refresh(entry: ProviderAuthHealthEntry) {
  useProviderAuth.setState({ refreshing: true, error: '' })
  try {
    const result = await window.gw.refreshProviderAuth(entry.provider, entry.profile)
    apply(result?.health, entry.connectionId)
  } catch (error) {
    useProviderAuth.setState({ error: `Refresh failed: ${String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}` })
  } finally {
    useProviderAuth.setState({ refreshing: false })
  }
}

/** A sign-in Hermes found stale. Asked once per connection (which also starts Hermes's monitor), then told by its event.
 *  The sign-in command is text to copy: this window never runs it. */
export function ProviderAuthNotice({ epoch }: { epoch: number }) {
  const connection = useInstances(s => s.activeId)
  const { health, refreshing, error } = useProviderAuth()
  useEffect(() => window.gw?.onEvent?.(event => {
    if (event.type === 'provider.auth.changed') apply(event.payload, useInstances.getState().activeId)
  }), [])
  useEffect(() => {
    let gone = false
    const before = useProviderAuth.getState().health.lastCheckedAt
    window.gw?.request?.<{ providers?: unknown[] }>('provider.auth.status', {}).then(result => {
      if (!gone && Array.isArray(result?.providers)) useProviderAuth.setState(s => ({ health: hydrateProviderAuthState(s.health, result.providers!, undefined, connection, before) }))
    }, () => {}) // a Hermes or a LAN peer without the method has nothing to say
    return () => { gone = true }
  }, [connection, epoch])

  const [entry, ...others] = visibleStaleProviders(health).filter(e => e.connectionId === connection)
  if (!entry) return null
  const unreachable = entry.reason === 'probe_unreachable'
  const label = `${entry.provider_label || entry.provider}${entry.profile ? ` (profile ${entry.profile})` : ''}`
  const detail = error || entry.detail?.trim() || (unreachable ? 'Refresh to try again.' : 'Sign in again, then Refresh.')
  return (
    <div role="alert" data-auth-stale={entry.provider} className="flex shrink-0 items-center gap-3 bg-sf3 px-3 py-2 text-sm text-tx2">
      <span className="h-2 w-2 shrink-0 rounded-full bg-ng" />
      <span className="shrink-0 font-medium">{unreachable ? `${label} sign-in could not be checked` : `${label} sign-in expired`}</span>
      <span className="min-w-0 flex-1 truncate" title={detail}>{detail}{others.length ? ` (${others.length} more after this one)` : ''}</span>
      {entry.cli_command ? (
        <>
          <code className="num min-w-0 select-text truncate text-xs text-tx" title={entry.cli_command}>{entry.cli_command}</code>
          <button type="button" className="btn btn-quiet !h-6 shrink-0 text-xs text-ac" title="Copy the sign-in command, to run in a terminal yourself" onClick={() => void window.shell.copy(entry.cli_command)}>Copy</button>
        </>
      ) : null}
      <button type="button" className="btn btn-quiet !h-6 shrink-0 text-xs text-ac" disabled={refreshing} title="Have Hermes read the sign-in again" onClick={() => void refresh(entry)}>{refreshing ? 'Refreshing' : 'Refresh'}</button>
      <button type="button" className="icon-btn !h-5 !w-5 shrink-0" aria-label="Dismiss this notice" onClick={() => useProviderAuth.setState(s => ({ health: dismissProviderAuthBanner(s.health, entry) }))}><X size={12} strokeWidth={1.5} /></button>
    </div>
  )
}
