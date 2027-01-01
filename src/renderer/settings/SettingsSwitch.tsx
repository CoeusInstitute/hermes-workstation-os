import { RotateCw } from 'lucide-react'

/** A switch for Settings pages (same look as the Capabilities switch and the Notifications one). */
export function SettingsSwitch({ checked, disabled, busy, label, tip, onChange }: {
  checked: boolean; disabled?: boolean; busy?: boolean; label: string; tip?: string; onChange(next: boolean): void
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} aria-busy={busy || undefined} disabled={disabled || busy}
      title={busy ? 'Hermes is applying the change' : tip}
      className="flex h-7 shrink-0 items-center gap-2 text-xs text-tx2 disabled:opacity-50" onClick={() => onChange(!checked)}>
      <span className={`relative inline-flex h-[18px] w-8 shrink-0 rounded-full transition-colors ${checked ? 'bg-ac' : 'bg-sf4 shadow-[inset_0_0_0_1px_var(--ln2)]'}`}>
        <span className={`absolute top-[3px] h-3 w-3 rounded-full transition-[left] ${checked ? 'left-[17px] bg-aci' : 'left-[3px] bg-tx3'}`} />
      </span>
      <span className="inline-flex min-w-5 items-center gap-1">
        {busy ? <RotateCw size={11} strokeWidth={1.5} className="animate-spin text-tx3" /> : null}
        {checked ? 'On' : 'Off'}
      </span>
    </button>
  )
}
