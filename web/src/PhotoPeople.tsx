import { useCallback, useEffect, useState } from 'react'
import { confirmPresence, listPhotoPeople, refreshSuggestions, rejectPresence } from './appearance/storage.ts'
import type { PhotoPersonRecord } from './appearance/suggestions.ts'
import { listPeople, type PersonRecord } from './faces/storage.ts'
import type { PhotoRecord } from './library/storage.ts'

type Props = { db: IDBDatabase; photo: PhotoRecord; url?: string; revision: number; onChange: () => void; onClose: () => void }

// Who is in one photo, with add and remove by hand.
export default function PhotoPeople({ db, photo, url, revision, onChange, onClose }: Props) {
  const [records, setRecords] = useState<PhotoPersonRecord[]>([])
  const [people, setPeople] = useState<PersonRecord[]>([])
  const [error, setError] = useState('')

  const reload = useCallback(
    () =>
      Promise.all([listPhotoPeople(db), listPeople(db)]).then(([r, p]) => {
        setRecords(r.filter((x) => x.photoId === photo.id))
        setPeople(p)
      }),
    [db, photo.id],
  )

  useEffect(() => {
    void reload()
  }, [reload, revision])

  const name = (id: string) => people.find((p) => p.id === id)?.name || id
  const inPhoto = records.filter((r) => r.status === 'confirmed')
  const pending = records.filter((r) => r.status === 'suggested')
  const addable = people.filter((p) => !inPhoto.some((r) => r.personId === p.id))

  const act = (fn: () => Promise<unknown>) => async () => {
    setError('')
    try {
      await fn()
      await refreshSuggestions(db)
    } catch {
      setError('That change could not be saved.')
    }
    onChange()
  }

  return (
    <div className="photo-panel" aria-label={`People in ${photo.id}`}>
      {url && <img src={url} alt={photo.id} width={photo.thumbWidth} height={photo.thumbHeight} />}
      <div>
        <div className="person-row">
          <strong>{photo.id}</strong>
          <span className="hint">{photo.takenAt.replace('T', ' ')}</span>
          <button type="button" className="link" onClick={onClose}>
            Close
          </button>
        </div>
        <ul className="chips">
          {inPhoto.length === 0 && <li className="hint">Nobody yet</li>}
          {inPhoto.map((r) => (
            <li key={r.personId} className="chip">
              {name(r.personId)}
              <button type="button" aria-label={`Remove ${name(r.personId)}`} onClick={act(() => rejectPresence(db, photo.id, r.personId))}>
                ×
              </button>
            </li>
          ))}
          {pending.map((r) => (
            <li key={r.personId} className="chip pending">
              {name(r.personId)}?
              <button type="button" aria-label={`Confirm ${name(r.personId)}`} onClick={act(() => confirmPresence(db, photo.id, r.personId))}>
                ✓
              </button>
              <button type="button" aria-label={`Reject ${name(r.personId)}`} onClick={act(() => rejectPresence(db, photo.id, r.personId))}>
                ×
              </button>
            </li>
          ))}
        </ul>
        {addable.length > 0 && (
          <select
            aria-label="Add a person"
            value=""
            onChange={(e) => {
              const personId = e.target.value
              if (personId) void act(() => confirmPresence(db, photo.id, personId))()
            }}
          >
            <option value="">Add a person…</option>
            {addable.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name || p.id}
              </option>
            ))}
          </select>
        )}
        {error && <p className="error">{error}</p>}
      </div>
    </div>
  )
}
