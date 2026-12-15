import { type CSSProperties, type MouseEvent, memo, useLayoutEffect, type PointerEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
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

type Slot = { part: string; index: number }

// The day as it looks once `ids` sit at `index` among the other photos of `partId`; emptied parts go.
function withPlaced(day: Day, ids: string[], partId: string, index: number): Day {
  const moving = new Set(ids)
  const inOrder = day.parts.flatMap((p) => p.photoIds).filter((id) => moving.has(id))
  const parts = day.parts
    .map((p) => {
      if (p.id !== partId && !p.photoIds.some((id) => moving.has(id))) return p
      const rest = p.photoIds.filter((id) => !moving.has(id))
      return { ...p, photoIds: p.id === partId ? [...rest.slice(0, index), ...inOrder, ...rest.slice(index)] : rest }
    })
    .filter((p) => p.photoIds.length > 0)
  return { ...day, parts }
}

type TileProps = {
  id: string
  src: string | undefined
  selected: boolean
  open: boolean
  onPress: (e: PointerEvent, id: string) => void
  onActivate: (e: MouseEvent, id: string) => void
  onCheckDown: (e: PointerEvent, id: string) => void
  onCheckClick: (e: MouseEvent, id: string) => void
}

const Tile = memo(function Tile({ id, src, selected, open, onPress, onActivate, onCheckDown, onCheckClick }: TileProps) {
  return (
    <li data-photo={id} className={[selected && 'selected', open && 'open'].filter(Boolean).join(' ') || undefined}>
      <button
        type="button"
        className="day-photo"
        aria-label={`Open ${id}`}
        onPointerDown={(e) => onPress(e, id)}
        onClick={(e) => onActivate(e, id)}
      >
        {src && <img src={src} alt={id} loading="lazy" draggable={false} />}
      </button>
      <button
        type="button"
        className="day-check"
        aria-label={`${selected ? 'Deselect' : 'Select'} ${id}`}
        aria-pressed={selected}
        onPointerDown={(e) => {
          e.stopPropagation()
          onCheckDown(e, id)
        }}
        onClick={(e) => onCheckClick(e, id)}
      >
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <path d="M2.5 6.2 5 8.5l4.5-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </li>
  )
})

type GridProps = {
  ids: string[]
  className: string
  thumb: (id: string) => string | undefined
  selectedKey: string
  openId: string | null
  carriedKey: string
  slot: number
  handlers: Pick<TileProps, 'onPress' | 'onActivate' | 'onCheckDown' | 'onCheckClick'>
}

// Redraws only when this part's photos, selection, open photo or gap change.
const PhotoGrid = memo(function PhotoGrid({ ids, className, thumb, selectedKey, openId, carriedKey, slot, handlers }: GridProps) {
  const chosen = new Set(selectedKey ? selectedKey.split(',') : [])
  const carried = new Set(carriedKey ? carriedKey.split(',') : [])
  const items = ids
    .filter((id) => !carried.has(id))
    .map((id) => <Tile key={id} id={id} src={thumb(id)} selected={chosen.has(id)} open={openId === id} {...handlers} />)
  if (slot >= 0) items.splice(slot, 0, <li key="slot" className="day-slot" aria-hidden="true" />)
  return <ul className={className}>{items}</ul>
})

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
  const [insertAt, setInsertAt] = useState<Slot | null>(null)
  const ghost = useRef<HTMLDivElement>(null)
  const lastSwept = useRef<string | null>(null)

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
    let pending = 0
    const move = (e: globalThis.PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY }
      if (!gesture.active && Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y) > MOVE_PX) {
        setGesture({ ...gesture, active: true })
        if (gesture.kind === 'carry') setInsertAt(originOf(gesture.ids))
      } else if (gesture.active && !pending) {
        pending = requestAnimationFrame(() => {
          pending = 0
          follow(pointer.current.x, pointer.current.y)
        })
      }
    }
    const follow = (x: number, y: number) => {
      if (gesture.kind === 'sweep') {
        const id = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-photo]')?.dataset.photo
        if (id && id !== lastSwept.current) {
          lastSwept.current = id
          setSelected(new Set([...gesture.base, ...between(gesture.start, id)]))
        }
        return
      }
      if (ghost.current) ghost.current.style.transform = `translate(${x + 12}px, ${y + 12}px)`
      const over = outlinePartAt(x, y)
      setCarryOver((c) => (c === over ? c : over))
      const at = over ? null : insertionAt(x, y)
      setInsertAt((s) => (s?.part === at?.part && s?.index === at?.index ? s : at))
    }
    const end = (e: globalThis.PointerEvent) => {
      if (gesture.active) {
        swallowClick.current = true
        setTimeout(() => (swallowClick.current = false))
        if (gesture.kind === 'carry') {
          const ids = gesture.ids
          const to = outlinePartAt(e.clientX, e.clientY)
          const at = to ? { part: to, index: Infinity } : (insertionAt(e.clientX, e.clientY) ?? insertAt)
          if (at && day) drop(day, ids, at)
        }
      }
      setGesture(null)
      setCarryOver(null)
      setInsertAt(null)
      lastSwept.current = null
    }
    const tick = () => {
      const { x, y } = pointer.current
      if (gesture.active) {
        const by = y < EDGE ? y - EDGE : y > window.innerHeight - EDGE ? y - (window.innerHeight - EDGE) : 0
        if (by) {
          window.scrollBy(0, Math.max(-30, Math.min(30, by / 2)))
          follow(x, y)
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
      cancelAnimationFrame(pending)
    }
  })


  useEffect(() => {
    if (!selected.size) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && clear()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selected.size])

  function originOf(ids: string[]): Slot | null {
    const part = day?.parts.find((p) => p.photoIds.includes(ids[0]))
    if (!part) return null
    const before = part.photoIds.slice(0, part.photoIds.indexOf(ids[0]))
    return { part: part.id, index: before.filter((id) => !ids.includes(id)).length }
  }

  // From the grid's fixed rows and columns, so the answer doesn't change as photos move aside for the gap.
  function insertionAt(x: number, y: number): Slot | null {
    const section = document.elementFromPoint(x, y)?.closest<HTMLElement>('.day-timeline [data-part]')
    const part = day?.parts.find((p) => p.id === section?.dataset.part)
    const grid = section?.querySelector<HTMLElement>('.day-grid')
    if (!part || !grid) return null
    const count = part.photoIds.filter((id) => !carried.has(id)).length
    const style = getComputedStyle(grid)
    const tracks = style.gridTemplateColumns.split(' ')
    const cell = parseFloat(tracks[0])
    const box = grid.getBoundingClientRect()
    const left = box.left + parseFloat(style.paddingLeft)
    const top = box.top + parseFloat(style.paddingTop)
    const stepX = cell + (parseFloat(style.columnGap) || 0)
    const stepY = cell + (parseFloat(style.rowGap) || 0)
    const row = Math.floor((y - top) / stepY)
    if (row < 0 || !cell) return { part: part.id, index: count }
    const col = Math.max(0, Math.min(tracks.length, Math.floor((x - left - cell / 2) / stepX) + 1))
    const at = row * tracks.length + col
    if (grid.querySelector('.day-slot')) return { part: part.id, index: Math.min(count, at) }
    const before = [...grid.children].slice(0, at).filter((li) => li instanceof HTMLElement && !carried.has(li.dataset.photo ?? ''))
    return { part: part.id, index: before.length }
  }

  function drop(current: Day, ids: string[], at: Slot) {
    const next = withPlaced(current, ids, at.part, at.index)
    const same = JSON.stringify(next.parts.map((p) => p.photoIds)) === JSON.stringify(current.parts.map((p) => p.photoIds))
    if (same) return
    const target = next.parts.find((p) => p.id === at.part)
    const before = target ? (target.photoIds.slice(target.photoIds.indexOf(ids.find((id) => target.photoIds.includes(id)) ?? '')).find((id) => !ids.includes(id)) ?? null) : null
    setDay(next)
    clear()
    placePhotos(db, ids, at.part, before).catch(() => {
      setError('That change didn’t save. Try again.')
      void loadDay(db).then(setDay)
    })
  }

  function outlinePartAt(x: number, y: number): string | null {
    return document.elementFromPoint(x, y)?.closest<HTMLElement>('.day-outline [data-part]')?.dataset.part ?? null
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

  const placed = useRef(new Map<string, { part: string; x: number; y: number }>())
  useLayoutEffect(() => {
    if (!carrying) {
      placed.current = new Map()
      return
    }
    const seen: [HTMLElement, string, { part: string; x: number; y: number }][] = []
    for (const grid of document.querySelectorAll<HTMLElement>('.day-timeline .day-grid')) {
      const part = grid.closest<HTMLElement>('[data-part]')?.dataset.part ?? ''
      const base = grid.getBoundingClientRect()
      if (base.bottom < 0 || base.top > window.innerHeight) continue
      for (const li of grid.querySelectorAll<HTMLElement>(':scope > li[data-photo]')) {
        const r = li.getBoundingClientRect()
        if (r.bottom < 0) continue
        if (r.top > window.innerHeight) break
        seen.push([li, li.dataset.photo ?? '', { part, x: r.left - base.left, y: r.top - base.top }])
      }
    }
    const before = placed.current
    placed.current = new Map(seen.map(([, id, at]) => [id, at]))
    for (const [li, id, now] of seen) {
      const was = before.get(id)
      if (was?.part === now.part && (was.x !== now.x || was.y !== now.y)) {
        li.animate([{ transform: `translate(${was.x - now.x}px, ${was.y - now.y}px)` }, { transform: 'none' }], { duration: 140, easing: 'ease-out' })
      }
    }
  }, [insertAt, day, carrying])

  const handlers = useRef({ press, activate, sweepFrom, checkClick })
  useEffect(() => {
    handlers.current = { press, activate, sweepFrom, checkClick }
  })
  const onPress = useCallback((e: PointerEvent, id: string) => handlers.current.press(e, id), [])
  const onActivate = useCallback((e: MouseEvent, id: string) => handlers.current.activate(e, id), [])
  const onCheckDown = useCallback((e: PointerEvent, id: string) => handlers.current.sweepFrom(e, id), [])
  const onCheckClick = useCallback((e: MouseEvent, id: string) => handlers.current.checkClick(e, id), [])

  function checkClick(e: MouseEvent, id: string) {
    if (swallowClick.current) {
      swallowClick.current = false
      return
    }
    if (e.shiftKey && anchor) setSelected(new Set([...selected, ...between(anchor, id)]))
    else toggle(id)
  }

  const tileHandlers = useMemo(() => ({ onPress, onActivate, onCheckDown, onCheckClick }), [onPress, onActivate, onCheckDown, onCheckClick])

  const grid = (ids: string[], className: string, partId: string | null) => (
    <PhotoGrid
      ids={ids}
      className={className}
      thumb={thumb}
      selectedKey={selected.size ? ids.filter((id) => selected.has(id)).join(',') : ''}
      openId={openId && ids.includes(openId) ? openId : null}
      carriedKey={carrying ? ids.filter((id) => carried.has(id)).join(',') : ''}
      slot={carrying && insertAt && insertAt.part === partId ? insertAt.index : -1}
      handlers={tileHandlers}
    />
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
        grid(timeline, 'day-grid day-flat', null)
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
                className={['day-part', part.skipped && 'skipped'].filter(Boolean).join(' ')}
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
                {grid(part.photoIds, 'day-grid', part.id)}
              </section>
            ))}
          </div>
        </div>
      )}
      {carrying && (
        <div className="day-carry" ref={ghost} style={{ transform: `translate(${gesture.x + 12}px, ${gesture.y + 12}px)` }}>
          {thumb(gesture.ids[0]) && <img src={thumb(gesture.ids[0])} alt="" />}
          {carried.size > 1 && <span className="day-carry-count">{carried.size}</span>}
          {carryOver && (
            <span className="day-carry-to">
              To {name(parts.find((p) => p.id === carryOver) ?? parts[0], parts.findIndex((p) => p.id === carryOver))}
            </span>
          )}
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
