import { X } from 'lucide-react'
import type { ReactNode } from 'react'

export function DialogHeader({ children, closeLabel, onClose }: { children: ReactNode; closeLabel: string; onClose(): void }) {
  return <>
    <button type="button" className="list-icon sheet-close" aria-label={closeLabel} title={closeLabel} data-testid="sheet-close" onClick={onClose}><X size={18} aria-hidden /></button>
    <h2 className="sheet-title">{children}</h2>
  </>
}
