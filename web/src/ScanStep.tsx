import { useEffect, useMemo, useRef, useState } from 'react'
import { FaceImage } from './Crops.tsx'
import { groupNewFaces } from './faces/cluster.ts'
import { MIN_FACE_PX } from './faces/protocol.ts'
import type { ScanProgress } from './faces/scanner.ts'
import { type FaceRecord, listFaces } from './faces/storage.ts'
import type { PhotoRecord } from './library/storage.ts'
import type { EmbedProgress } from './search/clip.ts'
import { largestFace, useFaceUrls } from './thumbs.ts'

type Props = {
  db: IDBDatabase
  photos: PhotoRecord[]
  progress: ScanProgress | null
  searchIndex: EmbedProgress | null
  error: string
  onStop: () => void
}

const PREVIEW_EVERY_MS = 1500
const PREVIEW_GROUPS = 40

export default function ScanStep({ db, photos, progress, searchIndex, error, onStop }: Props) {
  const [groups, setGroups] = useState<FaceRecord[][]>([])
  const [remaining, setRemaining] = useState<number | null>(null)
  const started = useRef(0)
  const last = useRef(0)
  const urls = useFaceUrls(db)
  const photoById = useMemo(() => new Map(photos.map((p) => [p.id, p])), [photos])

  const done = progress?.done ?? 0
  const total = progress?.total ?? 0
  const finished = total > 0 && done === total
  const indexing = searchIndex !== null && searchIndex.done < searchIndex.total

  useEffect(() => {
    const now = performance.now()
    if (done === 0) started.current = now
    else if (!finished) setRemaining(Math.round(((total - done) * (now - started.current)) / done / 1000))
    else setRemaining(null)
  }, [done, total, finished])

  useEffect(() => {
    const now = performance.now()
    if (!finished && now - last.current < PREVIEW_EVERY_MS) return
    last.current = now
    let cancelled = false
    void listFaces(db).then((faces) => {
      if (!cancelled) setGroups(previewGroups(faces))
    })
    return () => {
      cancelled = true
    }
  }, [db, done, finished])

  return (
    <section className="card step-card">
      <h2>{finished ? (indexing ? 'Preparing search…' : 'Grouping faces…') : 'Finding people'}</h2>
      <progress className="scan-bar" value={done} max={Math.max(total, 1)} />
      <p className="scan-stats">
        <strong>
          {done} / {total} photos
        </strong>
        {done === 0 && <span className="hint"> · loading the models</span>}
        {remaining !== null && <span className="hint"> · {remaining < 60 ? `${remaining} s` : `${Math.round(remaining / 60)} min`} left</span>}
      </p>
      {progress && (
        <p className="hint">
          {progress.faces} faces
          {progress.skippedSmall > 0 && ` · ${progress.skippedSmall} too small to recognise (under ${MIN_FACE_PX}px)`}
          {progress.bodies > 0 && ` · ${progress.bodies} people seen whole`}
          {progress.failed > 0 && ` · ${progress.failed} could not be read`}
          {progress.backend && ` · on the ${progress.backend === 'webgpu' ? 'GPU' : 'CPU'}`}
        </p>
      )}
      {searchIndex && searchIndex.total > 0 && (
        <p className="hint">
          Preparing search: {searchIndex.done} / {searchIndex.total} photos
          {searchIndex.failed > 0 && ` · ${searchIndex.failed} could not be read`}
        </p>
      )}
      {error && <p className="error">{error}</p>}

      {groups.length > 0 && (
        <>
          <h3 className="preview-title">
            {groups.length} people so far <span className="hint">· final grouping happens at the end</span>
          </h3>
          <ul className="preview-grid">
            {groups.slice(0, PREVIEW_GROUPS).map((g) => {
              const f = largestFace(g) ?? g[0]
              return (
                <li key={g[0].id}>
                  <FaceImage face={f} photo={photoById.get(f.photoId)} urls={urls} size={56} label={f.id} />
                  {g.length > 1 && <span className="preview-count">{g.length}</span>}
                </li>
              )
            })}
            {groups.length > PREVIEW_GROUPS && <li className="hint">+{groups.length - PREVIEW_GROUPS}</li>}
          </ul>
        </>
      )}

      {(!finished || indexing) && (
        <div className="step-actions">
          <button type="button" className="link" onClick={onStop}>
            Stop
          </button>
          <span className="hint">Photos scanned so far are kept. Keep this tab open while it runs.</span>
        </div>
      )}
    </section>
  )
}

// Display only: the stored grouping runs once the scan ends, with the head count applied.
function previewGroups(faces: FaceRecord[]): FaceRecord[][] {
  const byId = new Map(faces.map((f) => [f.id, f]))
  const byPerson = new Map<string, FaceRecord[]>()
  const unassigned: FaceRecord[] = []
  for (const f of faces) {
    if (f.personId) byPerson.set(f.personId, [...(byPerson.get(f.personId) ?? []), f])
    else unassigned.push(f)
  }
  const people = [...byPerson].map(([id, own]) => ({ id, faces: own }))
  const { assigned, newGroups } = groupNewFaces(unassigned, people)
  for (const [faceId, personId] of assigned) byPerson.get(personId)?.push(byId.get(faceId) as FaceRecord)
  const groups = [...byPerson.values(), ...newGroups.map((g) => g.map((id) => byId.get(id) as FaceRecord))]
  return groups.sort((a, b) => b.length - a.length)
}
