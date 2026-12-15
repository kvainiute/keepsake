import { type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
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
  placePhotos,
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
  | { kind: 'carry'; ids: string[]; x: number; y: number; active: boolean }

const EDGE = 48

const MOVE_PX = 6
const TILE_SIZES = { Small: 64, Medium: 104, Large: 160 }
type TileSize = keyof typeof TILE_SIZES
const TILE_SIZE = 'keepsake.photoSize'

function loadTileSize(): TileSize {
  const saved = localStorage.getItem(TILE_SIZE)
  return saved && saved in TILE_SIZES ? (saved as TileSize) : 'Medium'
}

export default function DayParts({ db, photoIds, revision, wordSearch, search, hits, openId, onOpen }: Props) {
  const [day, setDay] = useState<Day | null>(null)
  const [scenes, setScenes] = useState<Map<string, SceneCount[]>>(new Map())
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const [gesture, setGesture] = useState<Gesture | null>(null)
  const carried = new Set(gesture?.kind === 'carry' ? gesture.ids : [])
  const [carryOver, setCarryOver] = useState<string | null>(null)
  const [pointerAt, setPointerAt] = useState({ x: 0, y: 0 })
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [groupName, setGroupName] = useState('')
  const [error, setError] = useState('')
  const [movingPart, setMovingPart] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const [tileSize, setTileSize] = useState<TileSize>(loadTileSize)
  const [activePart, setActivePart] = useState<string | null>(null)
  const thumb = useThumbUrls(db)
  const pointer = useRef({ x: 0, y: 0 })
  const swallowClick = useRef(false)
  const [insertAt, setInsertAt] = useState<{ photo: string; side: 'before' | 'after' } | null>(null)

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
      if (!gesture.active && Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y) > MOVE_PX) {
        setGesture({ ...gesture, active: true })
      }
    }
    const end = (e: globalThis.PointerEvent) => {
      if (gesture.active) {
        swallowClick.current = true
        setTimeout(() => (swallowClick.current = false))
        if (gesture.kind === 'carry') {
          const to = partAt(e.clientX, e.clientY)
          const ids = gesture.ids
          const at = insertionAt(e.clientX, e.clientY)
          const target = day?.parts.find((p) => p.id === (at?.part ?? to))
          if (at) void change(() => placePhotos(db, ids, at.part, at.before), true)
          else if (to && target && ids.some((id) => !target.photoIds.includes(id))) void change(() => movePhotosToPart(db, ids, to), true)
        }
      }
      setGesture(null)
      setCarryOver(null)
      setInsertAt(null)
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
          setInsertAt(insertionAt(x, y))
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

  // Where carried photos would land: before a photo, or at the end of its part when past the last one.
  function insertionAt(x: number, y: number): { part: string; before: string | null; photo: string; side: 'before' | 'after' } | null {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('.day-timeline [data-photo]')
    const photo = el?.dataset.photo
    const part = el?.closest<HTMLElement>('[data-part]')?.dataset.part
    if (!el || !photo || !part || carried.has(photo)) return null
    const r = el.getBoundingClientRect()
    const side = x < r.left + r.width / 2 ? 'before' : 'after'
    const ids = day?.parts.find((p) => p.id === part)?.photoIds ?? []
    const before = side === 'before' ? photo : (ids.slice(ids.indexOf(photo) + 1).find((id) => !carried.has(id)) ?? null)
    return { part, before, photo, side }
  }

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
    if (!day?.parts.length || hits || e.metaKey || e.ctrlKey) {
      sweepFrom(e, id)
      return
    }
    const ids = selected.has(id) ? timeline.filter((x) => selected.has(x)) : [id]
    setGesture({ kind: 'carry', ids, x: e.clientX, y: e.clientY, active: false })
  }

  function sweepFrom(e: PointerEvent, id: string) {
    if (e.button !== 0) return
    e.preventDefault()
    pointer.current = { x: e.clientX, y: e.clientY }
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

  useEffect(() => {
    if (hits || !day?.parts.length) return
    let frame = 0
    const onScroll = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const sections = [...document.querySelectorAll<HTMLElement>('.day-part[data-part]')]
        const current = sections.filter((el) => el.getBoundingClientRect().top < 140).at(-1) ?? sections[0]
        setActivePart(current?.dataset.part ?? null)
      })
    }
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(frame)
    }
  }, [hits, day])

  function jumpTo(partId: string) {
    document.getElementById(`part-${partId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  function pickSize(size: TileSize) {
    setTileSize(size)
    localStorage.setItem(TILE_SIZE, size)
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
      data-photo={id}
      className={
        [
          selected.has(id) && 'selected',
          openId === id && 'open',
          carrying && carried.has(id) && 'carried',
          carrying && insertAt?.photo === id && `insert-${insertAt.side}`,
        ]
          .filter(Boolean)
          .join(' ') || undefined
      }
    >
      <button
        type="button"
        className="day-photo"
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
        onPointerDown={(e) => {
          e.stopPropagation()
          sweepFrom(e, id)
        }}
        onClick={(e) => {
          if (swallowClick.current) {
            swallowClick.current = false
            return
          }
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
    <section className={selected.size ? 'card day-parts selecting' : 'card day-parts'} style={{ '--tile': `${TILE_SIZES[tileSize]}px` } as CSSProperties}>
      <div className="library-bar">
        <h2>Photos</h2>
        <span className="hint">
          {hits
            ? `${hits.length} ${hits.length === 1 ? 'match' : 'matches'}`
            : `${timeline.length} photos${parts.length ? ` in ${parts.length} parts of the day` : ''}. Drag a photo to move it. Drag from a photo’s circle to select several.`}
        </span>
        <span className="toggle-group day-size" role="radiogroup" aria-label="Photo size">
          {(Object.keys(TILE_SIZES) as TileSize[]).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={tileSize === k} className={tileSize === k ? 'is-on' : undefined} onClick={() => pickSize(k)}>
              {k}
            </button>
          ))}
        </span>
      </div>
      {search}
      {!hits && day && !day.timed && parts.length > 0 && (
        <p className="hint day-note">These photos have no camera time, so parts are grouped by how they look and their order is a guess.</p>
      )}
      {error && <p className="error day-note">{error}</p>}
      {hits || !parts.length ? (
        <ul className="day-grid day-flat">{timeline.map(tile)}</ul>
      ) : (
        <div className="day-layout">
          <nav className="day-outline" aria-label="Parts of the day">
            <div className="day-outline-head">
              <span>Parts of the day</span>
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
            </div>
            <ol
              onDragOver={(e) => {
                if (movingPart) e.preventDefault()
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
                <li
                  key={part.id}
                  data-part={part.id}
                  draggable
                  className={[
                    'day-outline-item',
                    activePart === part.id && 'active',
                    part.skipped && 'skipped',
                    movingPart === part.id && 'moving',
                    movingPart && dropAt === i && 'drop-before',
                    movingPart && dropAt === i + 1 && i === parts.length - 1 && 'drop-after',
                    carrying && carryOver === part.id && 'carry-target',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', part.id)
                    setMovingPart(part.id)
                  }}
                  onDragEnd={endPartDrag}
                  onDragOver={(e) => {
                    if (!movingPart) return
                    e.preventDefault()
                    const r = e.currentTarget.getBoundingClientRect()
                    setDropAt(e.clientY < r.top + r.height / 2 ? i : i + 1)
                  }}
                >
                  <button
                    type="button"
                    className="day-outline-jump"
                    aria-label={`${name(part, i)}, ${part.photoIds.length} photos. Up and down arrow keys with Alt move it.`}
                    onClick={() => jumpTo(part.id)}
                    onKeyDown={(e) => {
                      const by = e.altKey && e.key === 'ArrowUp' ? -1 : e.altKey && e.key === 'ArrowDown' ? 1 : 0
                      if (!by || i + by < 0 || i + by >= parts.length) return
                      e.preventDefault()
                      const item = e.currentTarget
                      void change(() => movePart(db, part.id, by)).then(() => item.focus())
                    }}
                  >
                    <span className="day-outline-cover">{part.photoIds[0] && thumb(part.photoIds[0]) && <img src={thumb(part.photoIds[0])} alt="" draggable={false} />}</span>
                    <span className="day-outline-name">{name(part, i)}</span>
                    <span className="day-outline-count">{part.photoIds.length}</span>
                  </button>
                  <input
                    type="checkbox"
                    className="day-outline-include"
                    aria-label={`Use ${name(part, i)} in the album`}
                    title="In album"
                    checked={!part.skipped}
                    onChange={(e) => void change(() => setPartSkipped(db, part.id, !e.target.checked))}
                  />
                </li>
              ))}
            </ol>
            <p className="hint day-outline-hint">
              {carrying ? 'Drop between photos to place them there, or on a part to add them at its end.' : 'Drag parts to reorder. Drop photos on a part to add them at its end.'}
            </p>
          </nav>
          <div className={['day-timeline', gesture?.kind === 'sweep' && gesture.active && 'sweeping', carrying && 'carrying'].filter(Boolean).join(' ')}>
            {parts.map((part, i) => (
              <section
                key={part.id}
                id={`part-${part.id}`}
                data-part={part.id}
                className={['day-part', part.skipped && 'skipped', carrying && carryOver === part.id && 'carry-target'].filter(Boolean).join(' ')}
                aria-label={name(part, i)}
              >
                <header className="day-head">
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
                    Select {part.photoIds.length}
                  </button>
                  {part.skipped && <span className="hint">Not in album</span>}
                  {i > 0 && (
                    <button type="button" className="link day-join" onClick={() => void change(() => mergeWithNext(db, parts[i - 1].id))}>
                      Join with part above
                    </button>
                  )}
                </header>
                <ul className="day-grid">{part.photoIds.map(tile)}</ul>
              </section>
            ))}
          </div>
        </div>
      )}
      {carrying && (
        <div className="day-carry" style={{ left: pointerAt.x + 14, top: pointerAt.y + 14 }}>
          Move {carried.size === 1 ? 'photo' : `${carried.size} photos`}
          {carryOver && ` to ${name(parts.find((p) => p.id === carryOver) ?? parts[0], parts.findIndex((p) => p.id === carryOver))}`}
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
