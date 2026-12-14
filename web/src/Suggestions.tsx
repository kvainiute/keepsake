import { useCallback, useEffect, useMemo, useState } from 'react'
import { type BodyRecord, confirmPresence, listBodies, listPhotoPeople, refreshSuggestions, rejectPresence } from './appearance/storage.ts'
import type { PhotoPersonRecord } from './appearance/suggestions.ts'
import { BoxCrop } from './Crops.tsx'
import { useThumbUrls } from './thumbs.ts'
import type { DuplicatePair } from './faces/duplicates.ts'
import {
  duplicateSuggestions,
  type FaceRecord,
  listFaces,
  listPeople,
  markDifferentPeople,
  mergePeople,
  type PersonRecord,
} from './faces/storage.ts'
import type { PhotoRecord } from './library/storage.ts'

type Props = { db: IDBDatabase; photos: PhotoRecord[]; revision: number; onChange: () => void }

const REASON = { outfit: 'Same outfit as in other photos from this event', similar: 'Shot moments apart from a photo they are in' }

// One suggestion at a time; nothing is confirmed without a yes.
export default function Suggestions({ db, photos, revision, onChange }: Props) {
  const [queue, setQueue] = useState<PhotoPersonRecord[]>([])
  const [people, setPeople] = useState<PersonRecord[]>([])
  const [faces, setFaces] = useState<FaceRecord[]>([])
  const [bodies, setBodies] = useState<BodyRecord[]>([])
  const [duplicates, setDuplicates] = useState<DuplicatePair[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const thumbs = useThumbUrls(db)

  const reload = useCallback(
    () =>
      Promise.all([listPhotoPeople(db), listPeople(db), listFaces(db), listBodies(db), duplicateSuggestions(db)]).then(([r, p, f, b, d]) => {
        setDuplicates(d)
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

  async function run(fn: () => Promise<unknown>) {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch {
      setError('That answer could not be saved.')
    }
    setBusy(false)
    onChange()
  }

  const nameOf = (id: string) => people.find((p) => p.id === id)?.name || id
  const faceCrop = (personId: string) => {
    const f = faces.find((x) => x.personId === personId)
    return f && <BoxCrop box={f.box} photo={photoById.get(f.photoId)} url={thumbs(f.photoId)} width={96} label={nameOf(personId)} round />
  }

  const pair = duplicates[0]
  if (pair) {
    const total = duplicates.length + queue.length
    return (
      <section className="card suggestions" aria-label="Suggestions">
        <div className="library-bar">
          <h2>Same person?</h2>
          <span className="hint">{total} to review</span>
        </div>
        <p className="hint">These two groups of faces look alike. Joining them keeps any name either has.</p>
        <div className="suggestion">
          {[pair.a, pair.b].map((id) => (
            <figure key={id}>
              {faceCrop(id)}
              <figcaption className="person-name">{nameOf(id)}</figcaption>
            </figure>
          ))}
        </div>
        <div className="answer">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await mergePeople(db, pair.a, pair.b)
                await refreshSuggestions(db)
              })
            }
          >
            Same person
          </button>
          <button type="button" className="ghost" disabled={busy} onClick={() => run(() => markDifferentPeople(db, pair.a, pair.b))}>
            Different people
          </button>
        </div>
        {error && <p className="error">{error}</p>}
      </section>
    )
  }

  const current = queue[0]
  if (!current) return null

  const person = people.find((p) => p.id === current.personId)
  const who = person?.name || current.personId
  const photo = photoById.get(current.photoId)
  const body = current.bodyId ? bodies.find((b) => b.id === current.bodyId) : undefined
  const sample = faces.find((f) => f.personId === current.personId)

  const answer = (yes: boolean) =>
    run(async () => {
      if (yes) {
        await confirmPresence(db, current.photoId, current.personId)
        await refreshSuggestions(db)
      } else {
        await rejectPresence(db, current.photoId, current.personId)
      }
    })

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
