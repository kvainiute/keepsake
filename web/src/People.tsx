import { type DragEvent, type MouseEvent, useCallback, useEffect, useMemo, useState } from 'react'
import ActionBar from './ActionBar.tsx'
import { FaceImage } from './Crops.tsx'
import Drawer from './Drawer.tsx'
import { animateDrawerClosed } from './drawerControl.ts'
import PersonPicker, { type PickerOption } from './PersonPicker.tsx'
import PreviewButton from './PreviewButton.tsx'
import { showPhoto } from './photoPreview.ts'
import { type FaceUrls, largestFace, useFaceUrls } from './thumbs.ts'
import { undoable } from './undoControl.ts'
import {
  type FaceRecord,
  listFaces,
  listPeople,
  mergeAll,
  moveFaces,
  type PersonRecord,
  renamePerson,
  setPeopleHidden,
} from './faces/storage.ts'
import type { PhotoRecord } from './library/storage.ts'

type Props = {
  db: IDBDatabase
  photos: PhotoRecord[]
  revision: number
  onChange: () => void
  open: string | null
  onOpen: (personId: string | null) => void
}

type Filter = 'all' | 'unnamed' | 'named' | 'hidden'

export default function People({ db, photos, revision, onChange, open: selected, onOpen }: Props) {
  const [people, setPeople] = useState<PersonRecord[]>([])
  const [faces, setFaces] = useState<FaceRecord[]>([])
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [selecting, setSelecting] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const urls = useFaceUrls(db)

  const reload = useCallback(
    () =>
      Promise.all([listPeople(db), listFaces(db)]).then(([p, f]) => {
        setPeople(p)
        setFaces(f)
        const ids = new Set(p.map((x) => x.id))
        setPicked((s) => new Set([...s].filter((id) => ids.has(id))))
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
  const count = useCallback((id: string) => facesByPerson.get(id)?.length ?? 0, [facesByPerson])
  const ordered = useMemo(() => [...people].sort((a, b) => count(b.id) - count(a.id)), [people, count])
  const shown = ordered.filter((p) => !p.hidden)
  const counts = {
    all: shown.length,
    unnamed: shown.filter((p) => !p.name).length,
    named: shown.filter((p) => p.name).length,
    hidden: ordered.length - shown.length,
  }
  const q = query.trim().toLowerCase()
  const visible = ordered.filter(
    (p) =>
      (filter === 'hidden' ? p.hidden : !p.hidden) &&
      (filter !== 'unnamed' || !p.name) &&
      (filter !== 'named' || p.name) &&
      (!q || p.name.toLowerCase().includes(q) || p.id.toLowerCase() === q),
  )

  const run = async (fn: () => Promise<unknown>) => {
    setError('')
    try {
      await fn()
    } catch {
      setError('That change could not be saved.')
    }
    onChange()
  }

  const person = selected ? people.find((p) => p.id === selected) : undefined
  const close = useCallback(() => onOpen(null), [onOpen])
  const endSelection = useCallback(() => {
    setSelecting(false)
    setPicked(new Set())
    setAnchor(null)
  }, [])

  function merge(into: string, from: string[]) {
    const rest = from.filter((id) => id !== into)
    if (rest.length === 0) return
    if (selected && rest.includes(selected)) onOpen(into)
    const message = rest.length === 1 ? `Merged ${label(ordered, rest[0])} into ${label(ordered, into)}` : `Merged ${rest.length + 1} people into ${label(ordered, into)}`
    void run(() => undoable(db, [into, ...rest], message, () => mergeAll(db, into, rest)))
  }

  function mergePicked() {
    const ids = [...picked]
    const into = mergeTarget(ids, ordered, count)
    const names = new Set(ids.map((id) => ordered.find((p) => p.id === id)?.name).filter(Boolean))
    if (names.size > 1 && !window.confirm(`These people have ${names.size} different names. Keep “${label(ordered, into)}”?`)) return
    merge(into, ids)
    endSelection()
  }

  function hidePicked(hidden: boolean) {
    const ids = [...picked]
    const message = `${hidden ? 'Hid' : 'Showing'} ${ids.length === 1 ? label(ordered, ids[0]) : `${ids.length} people`}${hidden ? '' : ' again'}`
    void run(() => undoable(db, ids, message, () => setPeopleHidden(db, ids, hidden)))
    endSelection()
  }

  function onPersonClick(e: MouseEvent, id: string) {
    const additive = e.metaKey || e.ctrlKey || e.shiftKey
    if (!selecting && !additive) {
      if (id === selected) animateDrawerClosed()
      else onOpen(id)
      return
    }
    if (!selecting) {
      setSelecting(true)
      if (selected) animateDrawerClosed()
    }
    const range = e.shiftKey && anchor ? spanBetween(visible.map((p) => p.id), anchor, id) : null
    setPicked((prev) => toggled(prev, id, range))
    setAnchor(id)
  }

  useEffect(() => {
    if (!selecting) return
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea')) return
      if (e.key === 'Escape') endSelection()
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        setPicked(new Set(visible.map((p) => p.id)))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selecting, visible, endSelection])

  function dropOn(e: DragEvent, personId: string) {
    e.preventDefault()
    setDropTarget(null)
    setDragging(null)
    const from = e.dataTransfer.getData(PERSON_TYPE)
    const face = e.dataTransfer.getData(FACE_TYPE)
    if (from) merge(personId, from.split(','))
    else if (face) {
      const ids = face.split(',')
      const owners = [...new Set(faces.filter((f) => ids.includes(f.id) && f.personId).map((f) => f.personId as string))]
      const what = ids.length === 1 ? 'a face' : `${ids.length} faces`
      void run(() => undoable(db, [personId, ...owners.filter((o) => o !== personId)], `Moved ${what} to ${label(ordered, personId)}`, () => moveFaces(db, ids, personId)))
    }
  }
  if (people.length === 0 && !error) return null

  const pickedHidden = [...picked].every((id) => ordered.find((p) => p.id === id)?.hidden)

  return (
    <section className="card people">
      <div className="library-bar">
        <h2>People</h2>
        <span className="hint">
          {counts.all} people · {faces.length} faces
        </span>
      </div>

      <div className="people-tools">
        <div className="people-filter" role="tablist" aria-label="Show">
          {(['all', 'unnamed', 'named', 'hidden'] as const).map((f) =>
            f === 'hidden' && counts.hidden === 0 && filter !== 'hidden' ? null : (
              <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)}>
                {FILTER_LABEL[f]} <span className="count">{counts[f]}</span>
              </button>
            ),
          )}
        </div>
        <input className="people-search" type="search" placeholder="Find a name" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Find a person by name" />
        {selecting ? (
          <>
            <button type="button" className="link" onClick={() => setPicked(new Set(visible.filter((p) => count(p.id) === 1).map((p) => p.id)))}>
              Select people seen once
            </button>
            <button type="button" className="link" onClick={endSelection}>
              Done
            </button>
          </>
        ) : (
          <button type="button" className="ghost small" onClick={() => setSelecting(true)}>
            Select
          </button>
        )}
      </div>
      <p className="hint">
        {selecting
          ? 'Click people to select them. Shift-click selects a range, ⌘A selects everyone shown, Esc stops.'
          : 'Choose a person to name them. Drag one person onto another, or ⌘-click several, to merge them.'}
      </p>
      {error && <p className="error">{error}</p>}

      {visible.length === 0 && <p className="hint people-empty">{q ? `Nobody named “${query.trim()}”.` : 'Nobody here.'}</p>}

      {visible.length > 0 && (
        <ul className={`people-grid${selecting ? ' is-selecting' : ''}`}>
          {visible.map((p) => {
            const own = facesByPerson.get(p.id) ?? []
            const best = largestFace(own)
            const isPicked = picked.has(p.id)
            return (
              <li
                key={p.id}
                onDragOver={(e) => {
                  if (!accepts(e) || p.id === dragging || (dragging && picked.has(p.id))) return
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
                    const ids = isPicked ? [...picked] : [p.id]
                    e.dataTransfer.setData(PERSON_TYPE, ids.join(','))
                    e.dataTransfer.effectAllowed = 'move'
                    faceDragImage(e, ids.length)
                    setDragging(p.id)
                  }}
                  onDragEnd={() => {
                    setDragging(null)
                    setDropTarget(null)
                  }}
                  className={[
                    'person',
                    p.id === selected && 'selected',
                    isPicked && 'is-picked',
                    p.id === dragging && 'is-dragging',
                    p.id === dropTarget && 'is-drop-target',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  aria-label={`${p.name || p.id}, ${own.length} faces`}
                  aria-pressed={selecting ? isPicked : p.id === selected}
                  onClick={(e) => onPersonClick(e, p.id)}
                >
                  <span className="person-face">
                    {best && <FaceCrop face={best} photo={photoById.get(best.photoId)} urls={urls} size={88} />}
                    {selecting && (
                      <span className="pick-mark" aria-hidden="true">
                        <svg viewBox="0 0 12 12" width="11" height="11">
                          <path d="M2.5 6.5l2.3 2.2 4.7-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </span>
                    )}
                  </span>
                  <span className="person-name">{p.name || p.id}</span>
                  <span className="hint">{own.length}</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {selecting && picked.size > 0 && (
        <ActionBar
          title={`${picked.size} selected`}
          detail={picked.size > 1 ? `Merging keeps ${label(ordered, mergeTarget([...picked], ordered, count))}` : undefined}
        >
          <button type="button" className="link" onClick={() => setPicked(new Set())}>
            Clear
          </button>
          <button type="button" className="ghost" onClick={() => hidePicked(!pickedHidden)}>
            {pickedHidden ? 'Show again' : 'Hide'}
          </button>
          <button type="button" onClick={mergePicked} disabled={picked.size < 2}>
            Merge {picked.size > 1 ? picked.size : ''}
          </button>
        </ActionBar>
      )}

      {person && (
        <Drawer title={person.name || person.id} detail={`${count(person.id)} faces`} onClose={close}>
          <PersonPanel
            key={`${person.id}:${person.name}`}
            person={person}
            faces={facesByPerson.get(person.id) ?? []}
            options={shown
              .filter((p) => p.id !== person.id)
              .map((p) => {
                const own = facesByPerson.get(p.id) ?? []
                const best = largestFace(own)
                return {
                  id: p.id,
                  name: p.name || p.id,
                  detail: own.length === 1 ? '1 photo' : `${own.length} photos`,
                  avatar: best && <FaceCrop face={best} photo={photoById.get(best.photoId)} urls={urls} size={28} />,
                }
              })}
            photoById={photoById}
            urls={urls}
            onRename={(name) => run(() => renamePerson(db, person.id, name))}
            onMerge={(into) => merge(into, [person.id])}
            onMove={(faceIds, to) => {
              const what = faceIds.length === 1 ? 'a face' : `${faceIds.length} faces`
              void run(() =>
                undoable(db, to ? [person.id, to] : [person.id], `Moved ${what} to ${to ? label(ordered, to) : 'a new person'}`, () =>
                  moveFaces(db, faceIds, to).then((t) => [t]),
                ),
              )
            }}
            onHide={(hidden) => {
              if (hidden) animateDrawerClosed()
              void run(() => undoable(db, [person.id], `${hidden ? 'Hid' : 'Showing'} ${label(ordered, person.id)}${hidden ? '' : ' again'}`, () => setPeopleHidden(db, [person.id], hidden)))
            }}
          />
        </Drawer>
      )}
    </section>
  )
}

const FILTER_LABEL: Record<Filter, string> = { all: 'All', unnamed: 'Unnamed', named: 'Named', hidden: 'Hidden' }

// A named person wins, so merging never drops a name the user typed; then whoever has most faces.
function mergeTarget(ids: string[], people: PersonRecord[], count: (id: string) => number): string {
  return [...ids].sort((a, b) => {
    const named = Number(!!people.find((p) => p.id === b)?.name) - Number(!!people.find((p) => p.id === a)?.name)
    return named || count(b) - count(a)
  })[0]
}

function spanBetween(ids: string[], from: string, to: string): string[] {
  const [a, b] = [ids.indexOf(from), ids.indexOf(to)].sort((x, y) => x - y)
  return a >= 0 ? ids.slice(a, b + 1) : [to]
}

function toggled(set: Set<string>, id: string, range: string[] | null): Set<string> {
  const next = new Set(set)
  if (range) for (const x of range) next.add(x)
  else if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}

const NEW_PERSON = '__new__'
const PERSON_TYPE = 'application/x-keepsake-person'
const FACE_TYPE = 'application/x-keepsake-face'

// The browser would otherwise drag a picture of the whole tile; show just the face in a ring.
function faceDragImage(e: DragEvent, count = 1) {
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
  if (count > 1) {
    const badge = document.createElement('span')
    badge.className = 'face-ghost-count'
    badge.textContent = String(count)
    ghost.append(badge)
  }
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
  urls: FaceUrls
  onRename: (name: string) => void
  onMerge: (into: string) => void
  onMove: (faceIds: string[], to: string | null) => void
  onHide: (hidden: boolean) => void
}

function PersonPanel({ person, faces, options, photoById, urls, onRename, onMerge, onMove, onHide }: PanelProps) {
  const [name, setName] = useState(person.name)
  const [chosen, setPicked] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const picked = new Set(faces.filter((f) => chosen.has(f.id)).map((f) => f.id))
  const save = () => {
    if (name.trim() !== person.name) onRename(name)
  }


  function pick(e: MouseEvent, id: string) {
    const range = e.shiftKey && anchor ? spanBetween(faces.map((f) => f.id), anchor, id) : null
    setPicked((prev) => toggled(prev, id, range))
    setAnchor(id)
  }

  const move = (ids: string[], to: string) => {
    onMove(ids, to === NEW_PERSON ? null : to)
    setPicked(new Set())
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
        {options.length > 0 && <PersonPicker label="Same person as…" options={options} onPick={onMerge} />}
        <button type="button" className="link" onClick={() => onHide(!person.hidden)}>
          {person.hidden ? 'Show again' : 'Hide'}
        </button>
      </form>
      <p className="hint face-hint">Click faces to select them, Shift-click for a range. Drag them onto a person to move them. ⤢ shows the whole photo.</p>
      <ul className="face-grid">
        {faces.map((f, i) => {
          const isPicked = picked.has(f.id)
          return (
            <li key={f.id}>
              <span className="face-cell">
                <button
                  type="button"
                  className={`face-drag${isPicked ? ' is-picked' : ''}`}
                  draggable
                  aria-pressed={isPicked}
                  aria-label={`Select ${f.id}`}
                  onClick={(e) => pick(e, f.id)}
                  onDragStart={(e) => {
                    const ids = isPicked ? [...picked] : [f.id]
                    e.dataTransfer.setData(FACE_TYPE, ids.join(','))
                    e.dataTransfer.effectAllowed = 'move'
                    faceDragImage(e, ids.length)
                  }}
                >
                  <FaceCrop face={f} photo={photoById.get(f.photoId)} urls={urls} size={96} />
                  <span className="pick-mark" aria-hidden="true">
                    <svg viewBox="0 0 12 12" width="11" height="11">
                      <path d="M2.5 6.5l2.3 2.2 4.7-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                </button>
                <PreviewButton onClick={() => showPhoto(faces.map((x) => ({ photoId: x.photoId, box: x.box })), i)} />
              </span>
              <PersonPicker
                compact
                label="Move to…"
                options={options}
                action={faces.length > 1 ? { id: NEW_PERSON, label: 'New person' } : undefined}
                onPick={(to) => move(isPicked ? [...picked] : [f.id], to)}
              />
            </li>
          )
        })}
      </ul>
      {picked.size > 0 && (
        <div className="face-select-bar">
          <strong>{picked.size === 1 ? '1 face' : `${picked.size} faces`}</strong>
          <button type="button" className="link" onClick={() => setPicked(picked.size === faces.length ? new Set() : new Set(faces.map((f) => f.id)))}>
            {picked.size === faces.length ? 'Select none' : 'Select all'}
          </button>
          <PersonPicker
            label="Move to…"
            options={options}
            action={picked.size < faces.length ? { id: NEW_PERSON, label: 'New person' } : undefined}
            onPick={(to) => move([...picked], to)}
          />
        </div>
      )}
    </div>
  )
}

function FaceCrop({ face, photo, urls, size }: { face: FaceRecord; photo?: PhotoRecord; urls: FaceUrls; size: number }) {
  return <FaceImage face={face} photo={photo} urls={urls} size={size} label={face.id} />
}

function label(people: PersonRecord[], id: string): string {
  const p = people.find((x) => x.id === id)
  return p?.name || id
}
