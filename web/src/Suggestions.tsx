import { useCallback, useEffect, useMemo, useState } from 'react'
import { type BodyRecord, confirmPresence, listBodies, listPhotoPeople, rejectPresence } from './appearance/storage.ts'
import type { PhotoPersonRecord } from './appearance/suggestions.ts'
import { BoxCrop, FaceImage } from './Crops.tsx'
import PreviewButton from './PreviewButton.tsx'
import { useFaceUrls, useLargeUrls } from './thumbs.ts'
import { previewIsOpen, type PreviewItem, showPhoto } from './photoPreview.ts'
import { undoable } from './undoControl.ts'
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
const SAMPLE_FACES = 4
const ANSWER_KEYS: Record<string, boolean | 'skip'> = { ArrowRight: true, ArrowLeft: false, ArrowDown: 'skip' }

type Item = { kind: 'pair'; key: string; pair: DuplicatePair } | { kind: 'presence'; key: string; record: PhotoPersonRecord }

// One question at a time; nothing is confirmed without a yes.
export default function Suggestions({ db, photos, revision, onChange }: Props) {
  const [items, setItems] = useState<Item[]>([])
  const [people, setPeople] = useState<PersonRecord[]>([])
  const [faces, setFaces] = useState<FaceRecord[]>([])
  const [bodies, setBodies] = useState<BodyRecord[]>([])
  const [skipped, setSkipped] = useState<string[]>([])
  const [answered, setAnswered] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const urls = useFaceUrls(db)
  const large = useLargeUrls(db)

  const reload = useCallback(
    () =>
      Promise.all([listPhotoPeople(db), listPeople(db), listFaces(db), listBodies(db), duplicateSuggestions(db)]).then(([r, p, f, b, d]) => {
        const hidden = new Set(p.filter((x) => x.hidden).map((x) => x.id))
        const presence = r
          .filter((x) => x.status === 'suggested' && !hidden.has(x.personId))
          .sort((a, b2) => b2.score - a.score)
          .map((record) => ({ kind: 'presence' as const, key: `${record.photoId}|${record.personId}`, record }))
        setItems([...d.map((pair) => ({ kind: 'pair' as const, key: `${pair.a}|${pair.b}`, pair })), ...presence])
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
  const facesOf = useMemo(() => {
    const map = new Map<string, FaceRecord[]>()
    for (const f of faces) if (f.personId) map.set(f.personId, [...(map.get(f.personId) ?? []), f])
    for (const list of map.values()) list.sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h)
    return map
  }, [faces])

  const queue = useMemo(() => {
    const later = new Set(skipped)
    return [...items.filter((i) => !later.has(i.key)), ...skipped.flatMap((k) => items.filter((i) => i.key === k))]
  }, [items, skipped])
  const current = queue[0]

  const peek = useMemo((): PreviewItem[] => {
    const faceItems = (id: string) => (facesOf.get(id) ?? []).slice(0, SAMPLE_FACES).map((f) => ({ photoId: f.photoId, box: f.box }))
    if (!current) return []
    if (current.kind === 'pair') return [...faceItems(current.pair.a), ...faceItems(current.pair.b)]
    const body = current.record.bodyId ? bodies.find((x) => x.id === current.record.bodyId) : undefined
    return [{ photoId: current.record.photoId, box: body?.box }, ...faceItems(current.record.personId)]
  }, [current, facesOf, bodies])
  const peekAt = (photoId: string, box?: { x: number; y: number }) =>
    showPhoto(peek, Math.max(0, peek.findIndex((p) => p.photoId === photoId && (!box || (p.box?.x === box.x && p.box?.y === box.y)))))

  const nameOf = useCallback((id: string) => people.find((p) => p.id === id)?.name || id, [people])

  const answer = useCallback(
    async (yes: boolean | 'skip') => {
      if (!current || busy) return
      if (yes === 'skip') {
        setSkipped((s) => [...s.filter((k) => k !== current.key), current.key])
        return
      }
      setBusy(true)
      setError('')
      try {
        if (current.kind === 'pair') {
          const { a, b } = current.pair
          await undoable(
            db,
            [a, b],
            yes ? `Joined ${nameOf(b)} with ${nameOf(a)}` : `Marked ${nameOf(a)} and ${nameOf(b)} as different`,
            () => (yes ? mergePeople(db, a, b) : markDifferentPeople(db, a, b)),
          )
        } else {
          const { photoId, personId } = current.record
          await undoable(db, [personId], `${yes ? 'Added' : 'Left'} ${nameOf(personId)} ${yes ? 'to' : 'out of'} ${photoId}`, () =>
            yes ? confirmPresence(db, photoId, personId) : rejectPresence(db, photoId, personId),
          )
        }
        setAnswered((n) => n + 1)
      } catch {
        setError('That answer could not be saved.')
      }
      setBusy(false)
      onChange()
    },
    [current, busy, db, onChange, nameOf],
  )

  useEffect(() => {
    if (!current) return
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || previewIsOpen()) return
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea, [role="dialog"], .side-drawer')) return
      const pick = ANSWER_KEYS[e.key]
      if (pick === undefined) return
      e.preventDefault()
      void answer(pick)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [current, answer])

  if (!current) return null

  const progress = (
    <span className="hint">
      {queue.length} to review{answered > 0 && ` · ${answered} done`}
    </span>
  )
  const buttons = (yes: string, no: string) => (
    <div className="answer">
      <button type="button" disabled={busy} onClick={() => void answer(true)}>
        {yes}
        <kbd>→</kbd>
      </button>
      <button type="button" className="ghost" disabled={busy} onClick={() => void answer(false)}>
        {no}
        <kbd>←</kbd>
      </button>
      {queue.length > 1 && (
        <button type="button" className="link" disabled={busy} onClick={() => void answer('skip')}>
          Skip <kbd>↓</kbd>
        </button>
      )}
    </div>
  )

  if (current.kind === 'pair') {
    const { a, b } = current.pair
    return (
      <section className="card suggestions" aria-label="Suggestions">
        <div className="library-bar">
          <h2>Same person?</h2>
          {progress}
        </div>
        <p className="hint">These two groups of faces look alike. Joining them keeps any name either has.</p>
        <div className="suggestion pair">
          {[a, b].map((id) => {
            const own = facesOf.get(id) ?? []
            return (
              <figure key={id}>
                <div className="face-stack">
                  {own.slice(0, SAMPLE_FACES).map((f, i) => (
                    <span key={f.id} className="face-cell">
                      <FaceImage face={f} photo={photoById.get(f.photoId)} urls={urls} size={i === 0 ? 96 : 44} label={nameOf(id)} />
                      {i === 0 && <PreviewButton onClick={() => peekAt(f.photoId, f.box)} />}
                    </span>
                  ))}
                </div>
                <figcaption>
                  <span className="person-name">{nameOf(id)}</span>
                  <span className="hint">{own.length === 1 ? '1 face' : `${own.length} faces`}</span>
                </figcaption>
              </figure>
            )
          })}
        </div>
        {buttons('Same person', 'Different people')}
        {error && <p className="error">{error}</p>}
      </section>
    )
  }

  const { record } = current
  const who = nameOf(record.personId)
  const photo = photoById.get(record.photoId)
  const body = record.bodyId ? bodies.find((x) => x.id === record.bodyId) : undefined
  const samples = (facesOf.get(record.personId) ?? []).slice(0, SAMPLE_FACES)

  return (
    <section className="card suggestions" aria-label="Suggestions">
      <div className="library-bar">
        <h2>Is this {who}?</h2>
        {progress}
      </div>
      <p className="hint">
        {REASON[record.source as keyof typeof REASON] ?? 'Suggested'} · {record.photoId}
      </p>
      <div className="suggestion">
        <span className="face-cell">
          {body ? (
            <BoxCrop box={body.box} photo={photo} url={urls.thumb(record.photoId)} width={120} height={220} label={`${body.id} in ${record.photoId}`} />
          ) : (
            photo && large(record.photoId) && <img className="suggestion-photo" src={large(record.photoId)} alt={record.photoId} />
          )}
          <PreviewButton onClick={() => showPhoto(peek, 0)} />
        </span>
        {samples.length > 0 && (
          <figure>
            <div className="face-stack">
              {samples.map((f, i) => (
                <span key={f.id} className="face-cell">
                  <FaceImage face={f} photo={photoById.get(f.photoId)} urls={urls} size={i === 0 ? 88 : 40} label={who} />
                  {i === 0 && <PreviewButton onClick={() => peekAt(f.photoId, f.box)} />}
                </span>
              ))}
            </div>
            <figcaption className="person-name">{who}</figcaption>
          </figure>
        )}
      </div>
      {buttons(`Yes, that’s ${who}`, 'No')}
      {error && <p className="error">{error}</p>}
    </section>
  )
}
