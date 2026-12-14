import { useCallback, useEffect, useMemo, useState } from 'react'
import { confirmPresence, listPhotoPeople, refreshSuggestions, rejectPresence } from './appearance/storage.ts'
import type { PhotoPersonRecord } from './appearance/suggestions.ts'
import { FaceImage } from './Crops.tsx'
import { type FaceRecord, listFaces, listPeople, type PersonRecord } from './faces/storage.ts'
import type { PhotoRecord } from './library/storage.ts'
import PersonPicker from './PersonPicker.tsx'
import { largestFace, useFaceUrls } from './thumbs.ts'

type Props = {
  db: IDBDatabase
  photo: PhotoRecord
  photos: PhotoRecord[]
  url?: string
  revision: number
  onChange: () => void
}

// Who is in one photo, with add and remove by hand.
export default function PhotoPeople({ db, photo, photos, url, revision, onChange }: Props) {
  const [records, setRecords] = useState<PhotoPersonRecord[]>([])
  const [people, setPeople] = useState<PersonRecord[]>([])
  const [faces, setFaces] = useState<FaceRecord[]>([])
  const urls = useFaceUrls(db)
  const photoById = useMemo(() => new Map(photos.map((p) => [p.id, p])), [photos])
  const firstFace = useMemo(() => {
    const map = new Map<string, FaceRecord>()
    for (const f of faces) {
      const prev = f.personId ? map.get(f.personId) : undefined
      if (f.personId && (!prev || largestFace([prev, f]) === f)) map.set(f.personId, f)
    }
    return map
  }, [faces])
  const [error, setError] = useState('')

  const reload = useCallback(
    () =>
      Promise.all([listPhotoPeople(db), listPeople(db), listFaces(db)]).then(([r, p, f]) => {
        setFaces(f)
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
          <PersonPicker
            label="Add a person…"
            options={addable.map((p) => {
              const f = firstFace.get(p.id)
              return {
                id: p.id,
                name: p.name || p.id,
                avatar: f && (
                  <FaceImage face={f} photo={photoById.get(f.photoId)} urls={urls} size={28} label={p.name || p.id} />
                ),
              }
            })}
            onPick={(personId) => void act(() => confirmPresence(db, photo.id, personId))()}
          />
        )}
        {error && <p className="error">{error}</p>}
      </div>
    </div>
  )
}
