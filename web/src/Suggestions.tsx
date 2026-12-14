import { useCallback, useEffect, useMemo, useState } from 'react'
import { type BodyRecord, confirmPresence, listBodies, listPhotoPeople, refreshSuggestions, rejectPresence } from './appearance/storage.ts'
import type { PhotoPersonRecord } from './appearance/suggestions.ts'
import { BoxCrop } from './Crops.tsx'
import { useThumbUrls } from './thumbs.ts'
import { type FaceRecord, listFaces, listPeople, type PersonRecord } from './faces/storage.ts'
import type { PhotoRecord } from './library/storage.ts'

type Props = { db: IDBDatabase; photos: PhotoRecord[]; revision: number; onChange: () => void }

const REASON = { outfit: 'Same outfit as in other photos from this event', similar: 'Shot moments apart from a photo they are in' }

// One suggestion at a time; nothing is confirmed without a yes.
export default function Suggestions({ db, photos, revision, onChange }: Props) {
  const [queue, setQueue] = useState<PhotoPersonRecord[]>([])
  const [people, setPeople] = useState<PersonRecord[]>([])
  const [faces, setFaces] = useState<FaceRecord[]>([])
  const [bodies, setBodies] = useState<BodyRecord[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const thumbs = useThumbUrls(db)

  const reload = useCallback(
    () =>
      Promise.all([listPhotoPeople(db), listPeople(db), listFaces(db), listBodies(db)]).then(([r, p, f, b]) => {
        setQueue(r.filter((x) => x.status === 'suggested').sort((a, b2) => b2.score - a.score))
        setPeople(p)
        setFaces(f)
        setBodies(b)
      }),
    [db],
  )

  useEffect(() => {
    void reload()
  }, [reload, revision])

  const photoById = useMemo(() => new Map(photos.map((p) => [p.id, p])), [photos])
  const current = queue[0]
  if (!current) return null

  const person = people.find((p) => p.id === current.personId)
  const who = person?.name || current.personId
  const photo = photoById.get(current.photoId)
  const body = current.bodyId ? bodies.find((b) => b.id === current.bodyId) : undefined
  const sample = faces.find((f) => f.personId === current.personId)

  async function answer(yes: boolean) {
    setBusy(true)
    setError('')
    try {
      if (yes) {
        await confirmPresence(db, current.photoId, current.personId)
        await refreshSuggestions(db)
      } else {
        await rejectPresence(db, current.photoId, current.personId)
      }
    } catch {
      setError('That answer could not be saved.')
    }
    setBusy(false)
    onChange()
  }

  return (
    <section className="card suggestions" aria-label="Suggestions">
      <div className="library-bar">
        <h2>Is this {who}?</h2>
        <span className="hint">{queue.length} to review</span>
      </div>
      <p className="hint">{REASON[current.source as keyof typeof REASON] ?? 'Suggested'} · {current.photoId}</p>
      <div className="suggestion">
        {body ? (
          <BoxCrop box={body.box} photo={photo} url={thumbs(current.photoId)} width={120} height={220} label={`${body.id} in ${current.photoId}`} />
        ) : (
          photo && thumbs(current.photoId) && <img className="suggestion-photo" src={thumbs(current.photoId)} alt={current.photoId} />
        )}
        {sample && (
          <figure>
            <BoxCrop box={sample.box} photo={photoById.get(sample.photoId)} url={thumbs(sample.photoId)} width={88} label={who} round />
            <figcaption className="person-name">{who}</figcaption>
          </figure>
        )}
      </div>
      <div className="answer">
        <button type="button" onClick={() => answer(true)} disabled={busy}>
          Yes, that’s {who}
        </button>
        <button type="button" className="ghost" onClick={() => answer(false)} disabled={busy}>
          No
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </section>
  )
}
