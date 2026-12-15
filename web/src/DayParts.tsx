import { type MouseEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from 'react'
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

type Props = { db: IDBDatabase; photoCount: number; revision: number; wordSearch: boolean }
type Sweep = { start: string; base: Set<string> }

const EDGE = 48

export default function DayParts({ db, photoCount, revision, wordSearch }: Props) {
  const [day, setDay] = useState<Day | null>(null)
  const [scenes, setScenes] = useState<Map<string, SceneCount[]>>(new Map())
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const [sweeping, setSweeping] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [groupName, setGroupName] = useState('')
  const [error, setError] = useState('')
  const [movingPart, setMovingPart] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const thumb = useThumbUrls(db)
  const sweep = useRef<Sweep | null>(null)
  const pointer = useRef({ x: 0, y: 0 })
  const scroller = useRef<HTMLDivElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let cancelled = false
    refreshDay(db)
      .then((d) => !cancelled && setDay(d))
      .catch(() => !cancelled && setError('Couldn’t group the photos into parts of the day.'))
    return () => {
      cancelled = true
    }
  }, [db, photoCount, revision])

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

  const timeline = useMemo(() => day?.parts.flatMap((p) => p.photoIds) ?? [], [day])

  const between = (a: string, b: string) => {
    const [i, j] = [timeline.indexOf(a), timeline.indexOf(b)].sort((x, y) => x - y)
    return timeline.slice(i, j + 1)
  }

  function extend(id: string) {
    const s = sweep.current
    if (s) setSelected(new Set([...s.base, ...between(s.start, id)]))
  }

  useEffect(() => {
    if (!sweeping) return
    let frame = 0
    const move = (e: globalThis.PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY }
    }
    const end = () => {
      sweep.current = null
      setSweeping(false)
      nameInput.current?.focus({ preventScroll: true })
    }
    const tick = () => {
      const box = scroller.current?.getBoundingClientRect()
      if (box && scroller.current) {
        const { x, y } = pointer.current
        const by = y < box.top + EDGE ? y - (box.top + EDGE) : y > box.bottom - EDGE ? y - (box.bottom - EDGE) : 0
        if (by) scroller.current.scrollTop += Math.max(-40, Math.min(40, by / 2))
        const at = document.elementFromPoint(Math.min(Math.max(x, box.left + 1), box.right - 1), Math.min(Math.max(y, box.top + 1), box.bottom - 1))
        const id = at?.closest<HTMLElement>('[data-photo]')?.dataset.photo
        if (id) extend(id)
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

  function press(e: PointerEvent, id: string) {
    if (e.button !== 0) return
    e.preventDefault()
    const adding = e.metaKey || e.ctrlKey
    if (e.shiftKey && anchor) {
      setSelected(new Set([...(adding ? selected : []), ...between(anchor, id)]))
      return
    }
    setAnchor(id)
    if ((adding && selected.has(id)) || (!adding && selected.size === 1 && selected.has(id))) {
      setSelected((s) => new Set([...s].filter((x) => x !== id)))
      return
    }
    const base = new Set(adding ? selected : [])
    sweep.current = { start: id, base }
    pointer.current = { x: e.clientX, y: e.clientY }
    setSelected(new Set([...base, id]))
    setSweeping(true)
  }

  function toggleByKey(e: MouseEvent, id: string) {
    if (e.detail !== 0) return
    setAnchor(id)
    setSelected((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])))
  }

  if (!day || day.parts.length === 0) return null
  const name = (part: DayPart, i: number) => part.label || scenes.get(part.id)?.[0]?.label || `Part ${i + 1}`
  const chosen = [...selected]
  const full = day.parts.length >= MAX_PARTS

  function endPartDrag() {
    setMovingPart(null)
    setDropAt(null)
  }

  function group() {
    if (full) return
    void change(() => newPartFrom(db, chosen, groupName.trim()), true)
  }

  return (
    <section className="card day-parts">
      <div className="library-bar">
        <h2>Parts of the day</h2>
        <span className="hint">Drag across photos to select them, then name the group and press Enter. Shift-click extends, ⌘-click adds. Drag ⠿ to reorder parts. Names stay on this device.</span>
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
      {!day.timed && <p className="hint">These photos have no camera time, so parts are grouped by how they look and their order is a guess.</p>}
      {error && <p className="error">{error}</p>}
      <div
        ref={scroller}
        className={['day-timeline', sweeping && 'sweeping', movingPart && 'reordering'].filter(Boolean).join(' ')}
        onDragOver={(e) => {
          if (!movingPart || !scroller.current) return
          e.preventDefault()
          const r = scroller.current.getBoundingClientRect()
          if (e.clientY < r.top + 40) scroller.current.scrollBy(0, -12)
          else if (e.clientY > r.bottom - 40) scroller.current.scrollBy(0, 12)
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
        {day.parts.map((part, i) => (
          <section
            key={part.id}
            className={[
              'day-part',
              part.skipped && 'skipped',
              movingPart === part.id && 'moving',
              dropAt === i && movingPart && 'drop-before',
              dropAt === i + 1 && i === day.parts.length - 1 && movingPart && 'drop-after',
            ]
              .filter(Boolean)
              .join(' ')}
            aria-label={name(part, i)}
            onDragOver={(e) => {
              if (!movingPart) return
              e.preventDefault()
              const r = e.currentTarget.getBoundingClientRect()
              setDropAt(e.clientY < r.top + r.height / 2 ? i : i + 1)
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
                  if (!by || i + by < 0 || i + by >= day.parts.length) return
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
                aria-label={`Name part ${i + 1}`}
                value={drafts[part.id] ?? part.label}
                placeholder={scenes.get(part.id)?.[0] ? `${scenes.get(part.id)?.[0].label}?` : `Part ${i + 1}`}
                onChange={(e) => setDrafts((d) => ({ ...d, [part.id]: e.target.value }))}
                onBlur={() => saveLabel(part)}
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              />
              <button
                type="button"
                className="link"
                onClick={(e) => {
                  setAnchor(part.photoIds[0])
                  setSelected(new Set([...(e.metaKey || e.ctrlKey ? selected : []), ...part.photoIds]))
                  nameInput.current?.focus({ preventScroll: true })
                }}
              >
                Select all {part.photoIds.length}
              </button>
              <label className="day-include">
                <input type="checkbox" checked={!part.skipped} onChange={(e) => void change(() => setPartSkipped(db, part.id, !e.target.checked))} />
                In album
              </label>
              <details className="day-more">
                <summary aria-label={`More for ${name(part, i)}`}>⋯</summary>
                <div className="day-menu">
                  <button type="button" className="link" disabled={i === 0} onClick={() => void change(() => movePart(db, part.id, -1))}>
                    Move earlier
                  </button>
                  <button type="button" className="link" disabled={i === day.parts.length - 1} onClick={() => void change(() => movePart(db, part.id, 1))}>
                    Move later
                  </button>
                  <button type="button" className="link" disabled={i === 0} onClick={() => void change(() => mergeWithNext(db, day.parts[i - 1].id))}>
                    Join with part above
                  </button>
                </div>
              </details>
            </header>
            <ul className="day-grid">
              {part.photoIds.map((id) => (
                <li key={id} className={selected.has(id) ? 'selected' : undefined}>
                  <button
                    type="button"
                    className="day-photo"
                    data-photo={id}
                    aria-pressed={selected.has(id)}
                    aria-label={`Select ${id}`}
                    onPointerDown={(e) => press(e, id)}
                    onPointerEnter={() => extend(id)}
                    onClick={(e) => toggleByKey(e, id)}
                  >
                    {thumb(id) && <img src={thumb(id)} alt={id} loading="lazy" draggable={false} />}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {chosen.length > 0 && (
        <form
          className="day-selection"
          onSubmit={(e) => {
            e.preventDefault()
            group()
          }}
        >
          <strong>{chosen.length} selected</strong>
          <input ref={nameInput} aria-label="Name for the new part" placeholder="Name the new part (optional)" value={groupName} onChange={(e) => setGroupName(e.target.value)} />
          <button type="submit" disabled={full}>
            Make a part
          </button>
          <span className="day-add-to">
            or{' '}
            <Dropdown
              label="Add the selected photos to a part"
              trigger="add to a part"
              width={240}
              options={day.parts.map((p, i) => ({ id: p.id, name: name(p, i), detail: String(p.photoIds.length) }))}
              onPick={(to) => void change(() => movePhotosToPart(db, chosen, to), true)}
            />
          </span>
          <button type="button" className="link" onClick={clear}>
            Clear (Esc)
          </button>
        </form>
      )}
    </section>
  )
}
