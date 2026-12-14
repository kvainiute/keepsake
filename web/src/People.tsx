import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MIN_FACE_PX } from './faces/protocol.ts'
import { createFaceWorker, type ScanProgress, scanLibrary } from './faces/scanner.ts'
import {
  type FaceRecord,
  listFaces,
  listPeople,
  mergePeople,
  moveFace,
  type PersonRecord,
  renamePerson,
  unscannedPhotoIds,
} from './faces/storage.ts'
import { getThumb, type PhotoRecord } from './library/storage.ts'

type Props = { db: IDBDatabase; photos: PhotoRecord[]; importing: boolean }

export default function People({ db, photos, importing }: Props) {
  const [people, setPeople] = useState<PersonRecord[]>([])
  const [faces, setFaces] = useState<FaceRecord[]>([])
  const [unscanned, setUnscanned] = useState(0)
  const [progress, setProgress] = useState<ScanProgress | null>(null)
  const [scanning, setScanning] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [error, setError] = useState('')
  const thumbs = useThumbUrls(db)

  const reload = useCallback(
    () =>
      Promise.all([listPeople(db), listFaces(db), unscannedPhotoIds(db)]).then(([p, f, u]) => {
        setPeople(p)
        setFaces(f)
        setUnscanned(u.length)
        setSelected((s) => (s && p.some((x) => x.id === s) ? s : null))
      }),
    [db],
  )

  useEffect(() => {
    void reload()
  }, [reload, photos])

  const photoById = useMemo(() => new Map(photos.map((p) => [p.id, p])), [photos])
  const facesByPerson = useMemo(() => {
    const map = new Map<string, FaceRecord[]>()
    for (const f of faces) if (f.personId) map.set(f.personId, [...(map.get(f.personId) ?? []), f])
    return map
  }, [faces])
  const ordered = useMemo(
    () => [...people].sort((a, b) => (facesByPerson.get(b.id)?.length ?? 0) - (facesByPerson.get(a.id)?.length ?? 0)),
    [people, facesByPerson],
  )

  async function findPeople() {
    setScanning(true)
    setError('')
    const worker = createFaceWorker()
    try {
      const result = await scanLibrary(db, worker.detect, setProgress)
      if (result.failed > 0 && result.failed === result.total) setError('Could not run face detection in this browser.')
    } catch {
      setError('Face grouping stopped unexpectedly.')
    } finally {
      worker.dispose()
      setScanning(false)
      await reload()
    }
  }

  const act = (fn: () => Promise<unknown>) => async () => {
    try {
      await fn()
    } catch {
      setError('That change could not be saved.')
    }
    await reload()
  }

  const person = selected ? people.find((p) => p.id === selected) : undefined

  return (
    <section className="card people">
      <div className="library-bar">
        <h2>People</h2>
        <span className="hint">
          {people.length} people · {faces.length} faces
        </span>
        <button type="button" onClick={findPeople} disabled={scanning || importing || unscanned === 0}>
          {scanning ? 'Finding faces…' : unscanned > 0 ? `Find people in ${unscanned} photos` : 'Up to date'}
        </button>
      </div>
      <p className="hint">Faces are found and grouped in this browser. Names you type stay on this device.</p>
      {progress && (
        <p className="hint">
          {progress.done} / {progress.total} photos · {progress.faces} faces
          {progress.skippedSmall > 0 && ` · ${progress.skippedSmall} too small to recognise (under ${MIN_FACE_PX}px)`}
          {progress.failed > 0 && ` · ${progress.failed} could not be read`}
          {progress.backend && ` · ${progress.backend === 'webgpu' ? 'GPU' : 'CPU'}`}
        </p>
      )}
      {error && <p className="error">{error}</p>}

      {ordered.length > 0 && (
        <ul className="people-grid">
          {ordered.map((p) => {
            const own = facesByPerson.get(p.id) ?? []
            return (
              <li key={p.id}>
                <button
                  type="button"
                  className={p.id === selected ? 'person selected' : 'person'}
                  aria-label={`${p.name || p.id}, ${own.length} faces`}
                  aria-pressed={p.id === selected}
                  onClick={() => setSelected(p.id === selected ? null : p.id)}
                >
                  {own[0] && <FaceCrop face={own[0]} photo={photoById.get(own[0].photoId)} url={thumbs(own[0].photoId)} size={88} />}
                  <span className="person-name">{p.name || p.id}</span>
                  <span className="hint">{own.length}</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {person && (
        <PersonPanel
          key={`${person.id}:${person.name}`}
          person={person}
          faces={facesByPerson.get(person.id) ?? []}
          others={ordered.filter((p) => p.id !== person.id)}
          photoById={photoById}
          thumbs={thumbs}
          onRename={(name) => act(() => renamePerson(db, person.id, name))()}
          onMerge={(into) => {
            if (!window.confirm(`Merge ${person.name || person.id} into ${label(ordered, into)}?`)) return
            setSelected(into)
            void act(() => mergePeople(db, into, person.id))()
          }}
          onMove={(faceId, to) => act(() => moveFace(db, faceId, to))()}
        />
      )}
    </section>
  )
}

type PanelProps = {
  person: PersonRecord
  faces: FaceRecord[]
  others: PersonRecord[]
  photoById: Map<string, PhotoRecord>
  thumbs: (photoId: string) => string | undefined
  onRename: (name: string) => void
  onMerge: (into: string) => void
  onMove: (faceId: string, to: string | null) => void
}

function PersonPanel({ person, faces, others, photoById, thumbs, onRename, onMerge, onMove }: PanelProps) {
  const [name, setName] = useState(person.name)
  const save = () => {
    if (name.trim() !== person.name) onRename(name)
  }

  return (
    <div className="person-panel">
      <form
        className="person-row"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <label htmlFor="person-name">Name</label>
        <input id="person-name" value={name} placeholder={person.id} onChange={(e) => setName(e.target.value)} onBlur={save} />
        {others.length > 0 && (
          <select
            aria-label="Merge into"
            value=""
            onChange={(e) => e.target.value && onMerge(e.target.value)}
          >
            <option value="">Same person as…</option>
            {others.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name || o.id}
              </option>
            ))}
          </select>
        )}
      </form>
      <ul className="face-grid">
        {faces.map((f) => (
          <li key={f.id}>
            <FaceCrop face={f} photo={photoById.get(f.photoId)} url={thumbs(f.photoId)} size={96} />
            <select
              aria-label={`Move ${f.id}`}
              value=""
              onChange={(e) => {
                const v = e.target.value
                if (v) onMove(f.id, v === 'new' ? null : v)
              }}
            >
              <option value="">Move to…</option>
              {faces.length > 1 && <option value="new">New person</option>}
              {others.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name || o.id}
                </option>
              ))}
            </select>
          </li>
        ))}
      </ul>
    </div>
  )
}

function FaceCrop({ face, photo, url, size }: { face: FaceRecord; photo?: PhotoRecord; url?: string; size: number }) {
  if (!photo || !url) return <span className="face" style={{ width: size, height: size }} />
  const side = Math.max(face.box.w, face.box.h) * 1.4
  const scale = size / side
  const left = face.box.x + face.box.w / 2 - side / 2
  const top = face.box.y + face.box.h / 2 - side / 2
  return (
    <span
      className="face"
      role="img"
      aria-label={face.id}
      style={{
        width: size,
        height: size,
        backgroundImage: `url(${url})`,
        backgroundSize: `${photo.thumbWidth * scale}px ${photo.thumbHeight * scale}px`,
        backgroundPosition: `${-left * scale}px ${-top * scale}px`,
      }}
    />
  )
}

// Object URLs for thumbnails, loaded on first use and revoked when the component goes away.
function useThumbUrls(db: IDBDatabase): (photoId: string) => string | undefined {
  const urls = useRef(new Map<string, string | null>())
  const [, bump] = useState(0)

  useEffect(() => {
    const map = urls.current
    return () => {
      for (const u of map.values()) if (u) URL.revokeObjectURL(u)
      map.clear()
    }
  }, [db])

  return useCallback(
    (photoId: string) => {
      const map = urls.current
      if (!map.has(photoId)) {
        map.set(photoId, null)
        void getThumb(db, photoId).then((blob) => {
          if (!blob) return
          map.set(photoId, URL.createObjectURL(blob))
          bump((n) => n + 1)
        })
      }
      return map.get(photoId) ?? undefined
    },
    [db],
  )
}

function label(people: PersonRecord[], id: string): string {
  const p = people.find((x) => x.id === id)
  return p?.name || id
}
