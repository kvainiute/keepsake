import { type MouseEvent, type PointerEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { MAX_PARTS } from './day/parts.ts'
import { partScenes, type SceneCount } from './day/scenes.ts'
import {
  type Day,
  type DayPart,
  loadDay,
  mergeWithNext,
  movePart,
  movePartTo,
  movePhotosToPart,
  newPartFrom,
  refreshDay,
  regroupDay,
  renamePart,
  setPartSkipped,
} from './day/storage.ts'
import { createClipWorker } from './search/clip.ts'
import { useThumbUrls } from './thumbs.ts'
import Dropdown from './Dropdown.tsx'
import './day/day.css'

type Props = {
  db: IDBDatabase
  photoIds: string[]
  revision: number
  wordSearch: boolean
  search: ReactNode
  hits: string[] | null
  openId: string | null
  onOpen: (id: string) => void
}

// A press becomes a sweep (select a range) or a carry (move the selection to a part) once the pointer moves.
type Gesture =
  | { kind: 'sweep'; start: string; base: Set<string>; x: number; y: number; active: boolean }
  | { kind: 'carry'; x: number; y: number; active: boolean }

const EDGE = 48

const MOVE_PX = 6
const TILE = 112
const PART_MIN = 420

export default function DayParts({ db, photoIds, revision, wordSearch, search, hits, openId, onOpen }: Props) {
  const [day, setDay] = useState<Day | null>(null)
  const [scenes, setScenes] = useState<Map<string, SceneCount[]>>(new Map())
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const [gesture, setGesture] = useState<Gesture | null>(null)
  const [carryOver, setCarryOver] = useState<string | null>(null)
  const [pointerAt, setPointerAt] = useState({ x: 0, y: 0 })
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [groupName, setGroupName] = useState('')
  const [error, setError] = useState('')
  const [movingPart, setMovingPart] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const thumb = useThumbUrls(db)
  const pointer = useRef({ x: 0, y: 0 })
  const swallowClick = useRef(false)

  useEffect(() => {
    let cancelled = false
    refreshDay(db)
      .then((d) => !cancelled && setDay(d))
      .catch(() => !cancelled && setError('Couldn’t group the photos into parts of the day.'))
    return () => {
      cancelled = true
    }
  }, [db, photoIds.length, revision])

  const membership = JSON.stringify(day?.parts.map((p) => ({ id: p.id, photoIds: p.photoIds })) ?? [])
  useEffect(() => {
    const parts = JSON.parse(membership) as { id: string; photoIds: string[] }[]
    if (!wordSearch || !parts.length) return
    let cancelled = false
    const clip = createClipWorker()
    partScenes(db, parts, clip.embedTexts)
      .then((s) => !cancelled && setScenes(s))
      .catch(() => undefined)
      .finally(() => clip.dispose())
    return () => {
      cancelled = true
    }
  }, [db, wordSearch, membership])

  const timeline = useMemo(() => (hits ? hits : day?.parts.length ? day.parts.flatMap((p) => p.photoIds) : photoIds), [hits, day, photoIds])

  const between = (a: string, b: string) => {
    const [i, j] = [timeline.indexOf(a), timeline.indexOf(b)].sort((x, y) => x - y)
    return timeline.slice(i, j + 1)
  }

  useEffect(() => {
    if (!gesture) return
    let frame = 0
    const move = (e: globalThis.PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY }
      if (!gesture.active && Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y) > MOVE_PX) setGesture({ ...gesture, active: true })
    }
    const end = (e: globalThis.PointerEvent) => {
      if (gesture.active) {
        swallowClick.current = true
        if (gesture.kind === 'carry') {
          const to = partAt(e.clientX, e.clientY)
          const ids = [...selected]
          const target = day?.parts.find((p) => p.id === to)
          if (to && target && ids.some((id) => !target.photoIds.includes(id))) void change(() => movePhotosToPart(db, ids, to), true)
        }
      }
      setGesture(null)
      setCarryOver(null)
    }
    const tick = () => {
      const { x, y } = pointer.current
      if (gesture.active) {
        const by = y < EDGE ? y - EDGE : y > window.innerHeight - EDGE ? y - (window.innerHeight - EDGE) : 0
        if (by) window.scrollBy(0, Math.max(-30, Math.min(30, by / 2)))
        if (gesture.kind === 'sweep') {
          const id = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-photo]')?.dataset.photo
          if (id) setSelected(new Set([...gesture.base, ...between(gesture.start, id)]))
        } else {
          setCarryOver(partAt(x, y))
          setPointerAt({ x, y })
        }
      }
      frame = requestAnimationFrame(tick)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    frame = requestAnimationFrame(tick)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      cancelAnimationFrame(frame)
    }
  })

  useEffect(() => {
    if (!selected.size) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && clear()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selected.size])

  function partAt(x: number, y: number): string | null {
    return document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-part]')?.dataset.part ?? null
  }

  function clear() {
    setSelected(new Set())
    setAnchor(null)
    setGroupName('')
  }

  async function change(action: () => Promise<unknown>, clearAfter = false) {
    setError('')
    try {
      await action()
      setDay(await loadDay(db))
      if (clearAfter) clear()
    } catch {
      setError('That change didn’t save. Try again.')
    }
  }

  function saveLabel(part: DayPart) {
    const label = drafts[part.id]
    if (label === undefined || label === part.label) return
    void change(() => renamePart(db, part.id, label.trim()))
  }

  const toggle = (id: string) => {
    setAnchor(id)
    setSelected((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])))
  }

  function press(e: PointerEvent, id: string) {
    if (e.button !== 0) return
    e.preventDefault()
    if (e.shiftKey && anchor) {
      setSelected(new Set([...selected, ...between(anchor, id)]))
      swallowClick.current = true
      return
    }
    pointer.current = { x: e.clientX, y: e.clientY }
    if (selected.has(id) && !(e.metaKey || e.ctrlKey) && day?.parts.length && !hits) {
      setGesture({ kind: 'carry', x: e.clientX, y: e.clientY, active: false })
      return
    }
    setGesture({ kind: 'sweep', start: id, base: new Set(selected), x: e.clientX, y: e.clientY, active: false })
  }

  function activate(e: MouseEvent, id: string) {
    if (swallowClick.current) {
      swallowClick.current = false
      return
    }
    if (e.metaKey || e.ctrlKey || selected.size) toggle(id)
    else onOpen(id)
  }

  function endPartDrag() {
    setMovingPart(null)
    setDropAt(null)
  }

  const parts = day?.parts ?? []
  const name = (part: DayPart, i: number) => part.label || scenes.get(part.id)?.[0]?.label || `Part ${i + 1}`
  const chosen = [...selected]
  const full = parts.length >= MAX_PARTS
  const carrying = gesture?.kind === 'carry' && gesture.active

  function group() {
    if (full) return
    void change(() => newPartFrom(db, chosen, groupName.trim()), true)
  }

  const tile = (id: string) => (
    <li
      key={id}
      className={[selected.has(id) && 'selected', openId === id && 'open', carrying && selected.has(id) && 'carried'].filter(Boolean).join(' ') || undefined}
    >
      <button
        type="button"
        className="day-photo"
        data-photo={id}
        aria-label={selected.size ? `${selected.has(id) ? 'Deselect' : 'Select'} ${id}` : `Open ${id}`}
        onPointerDown={(e) => press(e, id)}
        onClick={(e) => activate(e, id)}
      >
        {thumb(id) && <img src={thumb(id)} alt={id} loading="lazy" draggable={false} />}
      </button>
      <button
        type="button"
        className="day-check"
        aria-label={`${selected.has(id) ? 'Deselect' : 'Select'} ${id}`}
        aria-pressed={selected.has(id)}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          if (e.shiftKey && anchor) setSelected(new Set([...selected, ...between(anchor, id)]))
          else toggle(id)
        }}
      >
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <path d="M2.5 6.2 5 8.5l4.5-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </li>
  )

  return (
    <section className={selected.size ? 'card day-parts selecting' : 'card day-parts'}>
      <div className="library-bar">
        <h2>Photos</h2>
        <span className="hint">
          {hits
            ? `${hits.length} ${hits.length === 1 ? 'match' : 'matches'}`
            : 'Click a photo to see who is in it. Drag across photos to select them, then drag them onto another part or make a new one.'}
        </span>
        {!hits && parts.length > 0 && (
          <button
            type="button"
            className="link"
            onClick={() => {
              if (window.confirm('Group the photos again? Part names, order and moves are lost. People’s names are kept.')) {
                void change(() => regroupDay(db), true)
              }
            }}
          >
            Regroup
          </button>
        )}
      </div>
      {search}
      {!hits && day && !day.timed && parts.length > 0 && (
        <p className="hint day-note">These photos have no camera time, so parts are grouped by how they look and their order is a guess.</p>
      )}
      {error && <p className="error day-note">{error}</p>}
      {hits || !parts.length ? (
        <ul className="day-grid day-flat">{timeline.map(tile)}</ul>
      ) : (
        <div
          className={['day-timeline', gesture?.kind === 'sweep' && gesture.active && 'sweeping', movingPart && 'reordering', carrying && 'carrying']
            .filter(Boolean)
            .join(' ')}
          onDragOver={(e) => {
            if (!movingPart) return
            e.preventDefault()
            if (e.clientY < EDGE) window.scrollBy(0, -14)
            else if (e.clientY > window.innerHeight - EDGE) window.scrollBy(0, 14)
          }}
          onDrop={(e) => {
            e.preventDefault()
            if (movingPart && dropAt !== null) {
              const id = movingPart
              const to = dropAt
              void change(() => movePartTo(db, id, to))
            }
            endPartDrag()
          }}
        >
          {parts.map((part, i) => (
            <section
              key={part.id}
              data-part={part.id}
              className={[
                'day-part',
                part.skipped && 'skipped',
                movingPart === part.id && 'moving',
                dropAt === i && movingPart && 'drop-before',
                dropAt === i + 1 && i === parts.length - 1 && movingPart && 'drop-after',
                carrying && carryOver === part.id && 'carry-target',
              ]
                .filter(Boolean)
                .join(' ')}
              aria-label={name(part, i)}
              style={{ flexBasis: `${Math.max(PART_MIN, part.photoIds.length * (TILE + 6) + 30)}px` }}
              onDragOver={(e) => {
                if (!movingPart) return
                e.preventDefault()
                const r = e.currentTarget.getBoundingClientRect()
                setDropAt(e.clientX < r.left + r.width / 2 ? i : i + 1)
              }}
            >
              <header className="day-head">
                <button
                  type="button"
                  className="day-grip"
                  draggable
                  aria-label={`Move ${name(part, i)}: drag, or use the up and down arrow keys`}
                  title="Drag to reorder"
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', part.id)
                    const head = e.currentTarget.parentElement
                    if (head) e.dataTransfer.setDragImage(head, 16, 16)
                    setTimeout(() => setMovingPart(part.id))
                  }}
                  onDragEnd={endPartDrag}
                  onKeyDown={(e) => {
                    const by = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
                    if (!by || i + by < 0 || i + by >= parts.length) return
                    e.preventDefault()
                    const grip = e.currentTarget
                    void change(() => movePart(db, part.id, by)).then(() => grip.focus())
                  }}
                >
                  <svg viewBox="0 0 10 14" width="10" height="14" aria-hidden="true">
                    {[2, 7, 12].flatMap((y) => [2, 8].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.3" fill="currentColor" />))}
                  </svg>
                </button>
                <input
                  className="day-name"
                  aria-label={`Name part ${i + 1}`}
                  value={drafts[part.id] ?? part.label}
                  placeholder={scenes.get(part.id)?.[0] ? `${scenes.get(part.id)?.[0].label}?` : `Part ${i + 1}`}
                  onChange={(e) => setDrafts((d) => ({ ...d, [part.id]: e.target.value }))}
                  onBlur={() => saveLabel(part)}
                  onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                />
                <button
                  type="button"
                  className="link day-count"
                  title="Select every photo in this part"
                  onClick={(e) => {
                    setAnchor(part.photoIds[0])
                    setSelected(new Set([...(e.metaKey || e.ctrlKey || selected.size ? selected : []), ...part.photoIds]))
                  }}
                >
                  {part.photoIds.length} {part.photoIds.length === 1 ? 'photo' : 'photos'}
                </button>
                <label className="day-include">
                  <input type="checkbox" checked={!part.skipped} onChange={(e) => void change(() => setPartSkipped(db, part.id, !e.target.checked))} />
                  In album
                </label>
                <span className="day-more">
                  <Dropdown
                    variant="chip"
                    label={`More for ${name(part, i)}`}
                    trigger="⋯"
                    width={200}
                    options={[
                      ...(i > 0 ? [{ id: 'earlier', name: 'Move earlier' }] : []),
                      ...(i < parts.length - 1 ? [{ id: 'later', name: 'Move later' }] : []),
                      ...(i > 0 ? [{ id: 'join', name: 'Join with part above' }] : []),
                    ]}
                    onPick={(action) => {
                      if (action === 'earlier') void change(() => movePart(db, part.id, -1))
                      if (action === 'later') void change(() => movePart(db, part.id, 1))
                      if (action === 'join') void change(() => mergeWithNext(db, parts[i - 1].id))
                    }}
                  />
                </span>
              </header>
              <ul className="day-grid">{part.photoIds.map(tile)}</ul>
            </section>
          ))}
        </div>
      )}
      {carrying && (
        <div className="day-carry" style={{ left: pointerAt.x + 14, top: pointerAt.y + 14 }}>
          {carryOver ? `Move ${selected.size} to ${name(parts.find((p) => p.id === carryOver) ?? parts[0], parts.findIndex((p) => p.id === carryOver))}` : `Move ${selected.size} photos`}
        </div>
      )}
      {chosen.length > 0 && (
        <form
          className="day-selection"
          onSubmit={(e) => {
            e.preventDefault()
            group()
          }}
        >
          <strong>{chosen.length} selected</strong>
          {parts.length > 0 && (
            <>
              <input aria-label="Name for the new part" placeholder="Name a new part" value={groupName} onChange={(e) => setGroupName(e.target.value)} />
              <button type="submit" className="small" disabled={full}>
                Make a part
              </button>
              <Dropdown
                label="Move the selected photos to a part"
                trigger="Move to part"
                variant="button"
                width={240}
                options={parts.map((p, i) => ({ id: p.id, name: name(p, i), detail: String(p.photoIds.length) }))}
                onPick={(to) => void change(() => movePhotosToPart(db, chosen, to), true)}
              />
            </>
          )}
          <button type="button" className="small ghost day-clear" onClick={clear}>
            Clear (Esc)
          </button>
        </form>
      )}
    </section>
  )
}
