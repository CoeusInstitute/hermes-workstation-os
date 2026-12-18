import { Info } from 'lucide-react'
import type { ReactNode } from 'react'

/** A small "i" that explains on hover or keyboard focus (styles: .tip in base.css). The text is also in the row itself;
 *  the tip adds the facts behind it: the key, the type, the default and where the explanation came from. */
export function Tip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="tip" tabIndex={0} aria-label={label}>
      <Info size={13} strokeWidth={1.6} aria-hidden />
      <span role="tooltip" className="tip-body">{children}</span>
    </span>
  )
}
