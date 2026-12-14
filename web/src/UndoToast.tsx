import { useEffect, useState, useSyncExternalStore } from 'react'
import { currentUndo, dismissUndo, subscribeUndo } from './undoControl.ts'

const SHOW_MS = 8000

export default function UndoToast({ onUndone }: { onUndone: () => void }) {
  const offer = useSyncExternalStore(subscribeUndo, currentUndo)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!offer) return
    const timer = setTimeout(() => dismissUndo(offer.id), SHOW_MS)
    return () => clearTimeout(timer)
  }, [offer])

  useEffect(() => {
    if (!offer) return
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && e.target.closest('input, textarea, [contenteditable]')
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey && !typing) {
        e.preventDefault()
        void undo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  async function undo() {
    if (!offer || busy) return
    setBusy(true)
    try {
      await offer.undo()
    } finally {
      setBusy(false)
      dismissUndo(offer.id)
      onUndone()
    }
  }

  if (!offer) return null
  return (
    <div className="undo-toast" role="status" key={offer.id}>
      <span>{offer.message}</span>
      <button type="button" className="link" onClick={() => void undo()} disabled={busy}>
        Undo
      </button>
      <button type="button" className="undo-close" aria-label="Dismiss" onClick={() => dismissUndo(offer.id)}>
        <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
          <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  )
}
