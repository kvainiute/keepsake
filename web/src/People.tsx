import { type DragEvent, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react'
import { refreshSuggestions } from './appearance/storage.ts'
import { BoxCrop } from './Crops.tsx'
import Drawer from './Drawer.tsx'
import PersonPicker, { type PickerOption } from './PersonPicker.tsx'
import { useThumbUrls } from './thumbs.ts'
import {
  type FaceRecord,
  listFaces,
  listPeople,
  mergePeople,
  moveFace,
  type PersonRecord,
  renamePerson,
} from './faces/storage.ts'
import type { PhotoRecord } from './library/storage.ts'

type Props = { db: IDBDatabase; photos: PhotoRecord[]; revision: number; onChange: () => void }

export default function People({ db, photos, revision, onChange }: Props) {
  const [people, setPeople] = useState<PersonRecord[]>([])
  const [faces, setFaces] = useState<FaceRecord[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const thumbs = useThumbUrls(db)

  const reload = useCallback(
    () =>
      Promise.all([listPeople(db), listFaces(db)]).then(([p, f]) => {
        setPeople(p)
        setFaces(f)
        setSelected((s) => (s && p.some((x) => x.id === s) ? s : null))
      }),
    [db],
  )

  useEffect(() => {
    void reload()
  }, [reload, photos, revision])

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

  const act = (fn: () => Promise<unknown>) => async () => {
    try {
      await fn()
      await refreshSuggestions(db)
    } catch {
      setError('That change could not be saved.')
    }
    onChange()
  }

  const person = selected ? people.find((p) => p.id === selected) : undefined
  const close = useCallback(() => setSelected(null), [])

  function merge(into: string, from: string) {
    if (into === from || !window.confirm(`Merge ${label(ordered, from)} into ${label(ordered, into)}?`)) return
    setSelected((s) => (s === from ? into : s))
    void act(() => mergePeople(db, into, from))()
  }

  function dropOn(e: DragEvent, personId: string) {
    e.preventDefault()
    setDropTarget(null)
    setDragging(null)
    const from = e.dataTransfer.getData(PERSON_TYPE)
    const face = e.dataTransfer.getData(FACE_TYPE)
    if (from) merge(personId, from)
    else if (face) void act(() => moveFace(db, face, personId))()
  }
  if (people.length === 0 && !error) return null

  return (
    <section className="card people">
      <div className="library-bar">
        <h2>People</h2>
        <span className="hint">
          {people.length} people · {faces.length} faces
        </span>
      </div>
      <p className="hint">Choose a person to name them. Drag one person onto another to merge them.</p>
      {error && <p className="error">{error}</p>}

      {ordered.length > 0 && (
        <ul className="people-grid">
          {ordered.map((p) => {
            const own = facesByPerson.get(p.id) ?? []
            return (
              <li
                key={p.id}
                onDragOver={(e) => {
                  if (!accepts(e) || p.id === dragging) return
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'move'
                  setDropTarget(p.id)
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropTarget((t) => (t === p.id ? null : t))
                }}
                onDrop={(e) => dropOn(e, p.id)}
              >
                <button
                  type="button"
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData(PERSON_TYPE, p.id)
                    e.dataTransfer.effectAllowed = 'move'
                    faceDragImage(e)
                    setDragging(p.id)
                  }}
                  onDragEnd={() => {
                    setDragging(null)
                    setDropTarget(null)
                  }}
                  className={['person', p.id === selected && 'selected', p.id === dragging && 'is-dragging', p.id === dropTarget && 'is-drop-target']
                    .filter(Boolean)
                    .join(' ')}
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
        <PersonDrawer
          title={person.name || person.id}
          count={facesByPerson.get(person.id)?.length ?? 0}
          onClose={close}
        >
          <PersonPanel
          key={`${person.id}:${person.name}`}
          person={person}
          faces={facesByPerson.get(person.id) ?? []}
          options={ordered
            .filter((p) => p.id !== person.id)
            .map((p) => {
              const own = facesByPerson.get(p.id) ?? []
              return {
                id: p.id,
                name: p.name || p.id,
                detail: own.length === 1 ? '1 photo' : `${own.length} photos`,
                avatar: own[0] && <FaceCrop face={own[0]} photo={photoById.get(own[0].photoId)} url={thumbs(own[0].photoId)} size={28} />,
              }
            })}
          photoById={photoById}
          thumbs={thumbs}
          onRename={(name) => act(() => renamePerson(db, person.id, name))()}
          onMerge={(into) => merge(into, person.id)}
          onMove={(faceId, to) => act(() => moveFace(db, faceId, to))()}
          />
        </PersonDrawer>
      )}
    </section>
  )
}

function PersonDrawer({ title, count, onClose, children }: { title: string; count: number; onClose: () => void; children: ReactNode }) {
  return (
    <Drawer label={title} onClose={onClose}>
      <header className="drawer-head">
        <h3>{title}</h3>
        <span className="hint">{count} faces</span>
        <button type="button" className="link" onClick={onClose}>
          Close
        </button>
      </header>
      {children}
    </Drawer>
  )
}

const NEW_PERSON = '__new__'
const PERSON_TYPE = 'application/x-keepsake-person'
const FACE_TYPE = 'application/x-keepsake-face'

// The browser would otherwise drag a picture of the whole tile; show just the face in a ring.
function faceDragImage(e: DragEvent) {
  const face = e.currentTarget.querySelector('.face')
  if (!(face instanceof HTMLElement)) return
  const ghost = face.cloneNode(true) as HTMLElement
  const size = 64
  const scale = (size - 5) / face.offsetWidth
  const bg = getComputedStyle(face)
  ghost.classList.add('face-ghost')
  ghost.style.width = ghost.style.height = `${size}px`
  ghost.style.backgroundSize = bg.backgroundSize.replace(/[\d.]+px/g, (v) => `${parseFloat(v) * scale}px`)
  ghost.style.backgroundPosition = bg.backgroundPosition.replace(/-?[\d.]+px/g, (v) => `${parseFloat(v) * scale}px`)
  document.body.append(ghost)
  e.dataTransfer.setDragImage(ghost, size / 2, size / 2)
  requestAnimationFrame(() => ghost.remove())
}

const accepts = (e: DragEvent) => e.dataTransfer.types.includes(PERSON_TYPE) || e.dataTransfer.types.includes(FACE_TYPE)

type PanelProps = {
  person: PersonRecord
  faces: FaceRecord[]
  options: PickerOption[]
  photoById: Map<string, PhotoRecord>
  thumbs: (photoId: string) => string | undefined
  onRename: (name: string) => void
  onMerge: (into: string) => void
  onMove: (faceId: string, to: string | null) => void
}

function PersonPanel({ person, faces, options, photoById, thumbs, onRename, onMerge, onMove }: PanelProps) {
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
        {options.length > 0 && (
          <PersonPicker label="Same person as…" options={options} onPick={onMerge} />
        )}
      </form>
      <ul className="face-grid">
        {faces.map((f) => (
          <li key={f.id}>
            <span
              className="face-drag"
              draggable
              title="Drag onto a person to move this face"
              onDragStart={(e) => {
                e.dataTransfer.setData(FACE_TYPE, f.id)
                e.dataTransfer.effectAllowed = 'move'
                faceDragImage(e)
              }}
            >
              <FaceCrop face={f} photo={photoById.get(f.photoId)} url={thumbs(f.photoId)} size={96} />
            </span>
            <PersonPicker
              compact
              label="Move to…"
              options={options}
              action={faces.length > 1 ? { id: NEW_PERSON, label: 'New person' } : undefined}
              onPick={(to) => onMove(f.id, to === NEW_PERSON ? null : to)}
            />
          </li>
        ))}
      </ul>
    </div>
  )
}

function FaceCrop({ face, photo, url, size }: { face: FaceRecord; photo?: PhotoRecord; url?: string; size: number }) {
  return <BoxCrop box={face.box} photo={photo} url={url} width={size} label={face.id} round />
}

function label(people: PersonRecord[], id: string): string {
  const p = people.find((x) => x.id === id)
  return p?.name || id
}
