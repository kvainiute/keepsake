import { useState } from 'react'
import { deleteLocalData } from './library/storage.ts'

type Scope = 'data' | 'everything'

const OPTIONS: { value: Scope; label: string; detail: string }[] = [
  {
    value: 'data',
    label: 'Photos, people and settings',
    detail: 'Start fresh. Downloaded models stay, so the next scan starts sooner.',
  },
  {
    value: 'everything',
    label: 'Everything, including downloaded models',
    detail: 'Frees up to about 350 MB. The next scan downloads the models again.',
  },
]

export default function DeleteLocalData({ db, disabled }: { db: IDBDatabase | null; disabled: boolean }) {
  const [open, setOpen] = useState(false)
  const [scope, setScope] = useState<Scope>('data')
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')

  async function run() {
    setWorking(true)
    setError('')
    try {
      if (scope === 'everything') {
        const res = await fetch('/api/clear-cache', { method: 'POST' }).catch(() => null)
        if (!res?.ok) {
          setError('The downloaded models could not be removed, so nothing was deleted. Try again when online.')
          setWorking(false)
          return
        }
      }
      await deleteLocalData(db)
      window.location.reload()
    } catch {
      setError('The data on this device could not be deleted.')
      setWorking(false)
    }
  }

  if (!open) {
    return (
      <p className="hint local-data">
        <button type="button" className="link" onClick={() => setOpen(true)} disabled={disabled}>
          Delete data on this device…
        </button>
      </p>
    )
  }

  return (
    <section className="card step-card local-data-card">
      <h2>Delete data on this device</h2>
      <fieldset className="scan-mode">
        <legend className="visually-hidden">What to delete</legend>
        {OPTIONS.map((o) => (
          <label key={o.value} className={scope === o.value ? 'is-checked' : undefined}>
            <input type="radio" name="delete-scope" checked={scope === o.value} onChange={() => setScope(o.value)} />
            <span>
              <strong>{o.label}</strong>
              <span className="hint">{o.detail}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <p className="hint">
        Photos, people and their names, face and search data are removed from this browser. Your original files and your
        account are not affected. This cannot be undone.
      </p>
      {error && <p className="error">{error}</p>}
      <div className="local-data-actions">
        <button type="button" className="link" onClick={() => setOpen(false)} disabled={working}>
          Cancel
        </button>
        <button type="button" onClick={run} disabled={working || disabled}>
          {working ? 'Deleting…' : 'Delete'}
        </button>
      </div>
    </section>
  )
}
