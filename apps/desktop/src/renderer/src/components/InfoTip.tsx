import { useId, useState } from 'react'

export function InfoTip({ label, children }: { label: string; children: string }) {
  const id = useId()
  const [dismissed, setDismissed] = useState(false)

  return <span className="info-tip" data-dismissed={dismissed || undefined} onMouseEnter={() => setDismissed(false)}>
    <button type="button" className="info-mark" aria-label={label} aria-describedby={id}
      onFocus={() => setDismissed(false)} onKeyDown={event => {
        if (event.key === 'Escape') setDismissed(true)
      }}>i</button>
    <span id={id} className="info-tip__popover" role="tooltip">{children}</span>
  </span>
}
