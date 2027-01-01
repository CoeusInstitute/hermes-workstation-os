import type { SettingField } from '../../shared/settings'
import { useSettings } from './useSettings'

const PERIODS = [1, 3, 7, 14, 30, 90]

/** Sessions auto-archive controls (`sessions.auto_archive`, `sessions.auto_archive_days`), offered only when Hermes describes them. */
export function AutoArchiveCard({ fields }: { fields: SettingField[] }) {
  const store = useSettings(s => s.set)
  const writes = useSettings(s => s.writes)
  const on = fields.find(f => f.key === 'sessions.auto_archive')
  const daysField = fields.find(f => f.key === 'sessions.auto_archive_days')
  if (!on || !daysField || !on.known || !daysField.known) return null
  const enabled = on.value === true
  const days = Number(daysField.value) || 3
  const choices = PERIODS.includes(days) ? PERIODS : [...PERIODS, days].sort((a, b) => a - b)
  const saving = writes['sessions.auto_archive']?.state === 'saving' || writes['sessions.auto_archive_days']?.state === 'saving'
  const error = writes['sessions.auto_archive']?.state === 'error' ? writes['sessions.auto_archive'].text
    : writes['sessions.auto_archive_days']?.state === 'error' ? writes['sessions.auto_archive_days'].text : null

  return (
    <section className="set-card" aria-label="Auto-archive old sessions" data-auto-archive>
      <div className="set-card-head">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-medium text-tx">Auto-archive old sessions</h3>
          <p className="mt-0.5 text-xs text-tx2">Sessions with no activity for the chosen number of days are archived (hidden, never deleted) when this is on.</p>
        </div>
      </div>
      <div className="set-row flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-tx">Archive idle sessions</div>
          <p className="mt-0.5 text-xs text-tx2">Hermes archives them automatically. You can restore any of them below.</p>
        </div>
        <button type="button" role="switch" aria-checked={enabled} aria-label="Auto-archive idle sessions" disabled={saving}
          title={saving ? 'Hermes is storing the change' : `${enabled ? 'Stop archiving' : 'Start archiving'} idle sessions automatically`}
          className="flex h-7 items-center gap-2 text-xs text-tx2 disabled:opacity-60" onClick={() => void store('sessions.auto_archive', !enabled)}>
          <span className={`relative inline-flex h-[18px] w-8 rounded-full transition-colors ${enabled ? 'bg-ac' : 'bg-sf4'}`}>
            <span className={`absolute top-[3px] h-3 w-3 rounded-full transition-[left] ${enabled ? 'left-[17px] bg-aci' : 'left-[3px] bg-tx3'}`} />
          </span>
          {enabled ? 'On' : 'Off'}
        </button>
      </div>
      <div className="set-row flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-tx">Idle days before archiving</div>
          <p className="mt-0.5 text-xs text-tx2">Only used while auto-archive is on.</p>
        </div>
        <select className="input !h-8 w-[180px] !py-1 text-xs" aria-label="Idle days before archiving" disabled={saving || !enabled}
          value={String(days)} onChange={e => void store('sessions.auto_archive_days', Number(e.target.value))}>
          {choices.map(d => <option key={d} value={String(d)}>{d} {d === 1 ? 'day' : 'days'}</option>)}
        </select>
      </div>
      {error ? <p className="px-4 py-2 text-xs text-rk" role="alert">Not saved: {error}</p> : null}
    </section>
  )
}
