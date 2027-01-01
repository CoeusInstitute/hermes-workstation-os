import { useCallback, useEffect, useState } from 'react'
import { useGatewayEpoch } from '../shell/ConnectionBanner'
import { ipcMessage } from '../ui/ipcMessage'
import { useTwoClick } from '../ui/twoClick'

export interface CliAccount { id: string; label: string; state: string; reset_at?: number | null; can_sign_in?: boolean }

const STATE_WORDS: Record<string, string> = {
  active: 'Active',
  ready: 'Ready',
  rate_limited: 'Rate limited',
  signed_out: 'Signed out'
}

/** Pooled accounts of an external CLI provider (`GET /api/providers/oauth/{id}/accounts`): list, sign in a new one, remove. */
export function CliLoginAccountsBlock({ providerId, providerName, onAddAccount }: {
  providerId: string; providerName?: string; onAddAccount(): void
}) {
  const [accounts, setAccounts] = useState<CliAccount[]>([])
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const twoClick = useTwoClick()
  const gatewayEpoch = useGatewayEpoch()

  const load = useCallback(async () => {
    try {
      const res = await window.settings.oauthAccounts(providerId)
      setAccounts(Array.isArray(res?.accounts) ? res.accounts : [])
    } catch {
      setAccounts([])
    } finally { setLoaded(true) }
  }, [providerId])
  useEffect(() => { setLoaded(false); void load() }, [load, gatewayEpoch])

  const remove = async (account: CliAccount) => {
    setBusy(account.id); setError(null)
    try {
      await window.settings.oauthAccountRemove(providerId, account.id)
      await load()
    } catch (err) { setError(ipcMessage(err)) } finally { setBusy(null) }
  }

  if (!loaded && accounts.length === 0) return null
  return (
    <div className="bg-bg3/40 px-4 py-2.5 shadow-[inset_0_1px_0_var(--ln-soft)]" data-cli-accounts={providerId}>
      <div className="flex flex-wrap items-center gap-2 text-xs text-tx2">
        <span className="font-medium text-tx">Accounts</span>
        <span className="min-w-0 flex-1">Sign-ins pooled for {providerName || providerId}. Each one signs in through the provider's own CLI.</span>
        <button type="button" className="btn btn-quiet !h-6 text-xs" title={`Sign another account in to ${providerName || providerId}`} onClick={onAddAccount}>
          Add account
        </button>
      </div>
      {error ? <p className="mt-1 text-xs text-rk" role="alert">{error}</p> : null}
      {accounts.length === 0 ? (
        <p className="mt-1 text-xs text-tx3">No pooled accounts yet.</p>
      ) : (
        <ul className="mt-1.5 space-y-1">
          {accounts.map(account => {
            const armed = twoClick.armed === `cli-account:${providerId}:${account.id}`
            return (
              <li key={account.id} className="flex flex-wrap items-center gap-2 text-xs" data-cli-account={account.id}>
                <span className="min-w-0 flex-1 truncate text-tx">{account.label || account.id}</span>
                <span className="set-chip bg-sf3 text-tx2">{STATE_WORDS[account.state] ?? account.state}</span>
                <button type="button" className={`btn btn-quiet !h-6 text-xs ${armed ? 'text-rk' : ''}`} disabled={busy === account.id}
                  title={armed ? 'Click again to remove this account from the pool. Its sign-in folder Hermes made is removed with it.' : 'Remove this account from the pool. Takes a second click.'}
                  onClick={() => { if (twoClick.confirm(`cli-account:${providerId}:${account.id}`)) void remove(account) }}>
                  {armed ? 'Confirm remove' : 'Remove'}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
