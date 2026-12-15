import { type MouseEvent, useEffect, useMemo, useState } from 'react'
import { MAX_PARTS } from './day/parts.ts'
import { partScenes, type SceneCount } from './day/scenes.ts'
import {
  type Day,
  type DayPart,
  loadDay,
  mergeWithNext,
  moveBoundary,
  movePart,
  movePhotosToPart,
  newPartFrom,
  refreshDay,
  regroupDay,
  renamePart,
  setPartSkipped,
  splitPartAt,
} from './day/storage.ts'
import { createClipWorker } from './search/clip.ts'
import { useThumbUrls } from './thumbs.ts'
import './day/day.css'

type Props = { db: IDBDatabase; photoCount: number; revision: number; wordSearch: boolean }

const BOUNDARY = 'text/x-keepsake-boundary'

export default function DayParts({ db, photoCount, revision, wordSearch }: Props) {
  const [day, setDay] = useState<Day | null>(null)
  const [scenes, setScenes] = useState<Map<string, SceneCount[]>>(new Map())
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropOn, setDropOn] = useState<string | null>(null)
  const [error, setError] = useState('')
  const thumb = useThumbUrls(db)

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

  async function change(action: () => Promise<unknown>, clear = false) {
    setError('')
    try {
      await action()
      setDay(await loadDay(db))
      if (clear) {
        setSelected(new Set())
        setAnchor(null)
      }
    } catch {
      setError('That change didn’t save. Try again.')
    }
  }

  function saveLabel(part: DayPart) {
    const label = drafts[part.id]
    if (label === undefined || label === part.label) return
    void change(() => renamePart(db, part.id, label.trim()))
  }

  function pick(event: MouseEvent, id: string) {
    if (event.shiftKey && anchor) {
      const [a, b] = [timeline.indexOf(anchor), timeline.indexOf(id)].sort((x, y) => x - y)
      setSelected(new Set(timeline.slice(a, b + 1)))
      return
    }
    setAnchor(id)
    setSelected((s) => {
      const next = new Set(event.metaKey || event.ctrlKey ? s : [])
      if (s.has(id) && (event.metaKey || event.ctrlKey || s.size === 1)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  if (!day || day.parts.length === 0) return null
  const name = (part: DayPart, i: number) => part.label || scenes.get(part.id)?.[0]?.label || `Part ${i + 1}`
  const chosen = [...selected]
  const canStartAt = (id: string) => {
    const t = day.parts.findIndex((p) => p.id === dragging)
    return t > 0 && [day.parts[t - 1], day.parts[t]].some((p) => p.photoIds.indexOf(id) > 0)
  }

  return (
    <section className="card day-parts">
      <div className="library-bar">
        <h2>Parts of the day</h2>
        <span className="hint">
          Click a photo, then shift-click another to pick everything between. Drag a part’s heading onto a photo to move where it starts. Names stay
          on this device.
        </span>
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
      <div className="day-timeline">
        {day.parts.map((part, i) => (
          <section key={part.id} className={part.skipped ? 'day-part skipped' : 'day-part'} aria-label={name(part, i)}>
            <header
              className={dragging === part.id ? 'day-head dragging' : 'day-head'}
              draggable={i > 0}
              onDragStart={(e) => {
                e.dataTransfer.setData(BOUNDARY, part.id)
                e.dataTransfer.effectAllowed = 'move'
                setDragging(part.id)
              }}
              onDragEnd={() => {
                setDragging(null)
                setDropOn(null)
              }}
            >
              {i > 0 && (
                <span className="day-grip" aria-hidden="true" title="Drag onto a photo to move where this part starts">
                  ⠿
                </span>
              )}
              <input
                aria-label={`Name part ${i + 1}`}
                value={drafts[part.id] ?? part.label}
                placeholder={scenes.get(part.id)?.[0] ? `${scenes.get(part.id)?.[0].label}?` : `Part ${i + 1}`}
                onChange={(e) => setDrafts((d) => ({ ...d, [part.id]: e.target.value }))}
                onBlur={() => saveLabel(part)}
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              />
              <span className="hint">{part.photoIds.length} photos</span>
              <label className="day-include">
                <input type="checkbox" checked={!part.skipped} onChange={(e) => void change(() => setPartSkipped(db, part.id, !e.target.checked))} />
                In album
              </label>
              <span className="day-head-actions">
                <button type="button" className="link" aria-label={`Move ${name(part, i)} earlier`} disabled={i === 0} onClick={() => void change(() => movePart(db, part.id, -1))}>
                  ↑
                </button>
                <button
                  type="button"
                  className="link"
                  aria-label={`Move ${name(part, i)} later`}
                  disabled={i === day.parts.length - 1}
                  onClick={() => void change(() => movePart(db, part.id, 1))}
                >
                  ↓
                </button>
                {i > 0 && (
                  <button type="button" className="link" onClick={() => void change(() => mergeWithNext(db, day.parts[i - 1].id))}>
                    Join with part above
                  </button>
                )}
              </span>
            </header>
            <ul className="day-grid">
              {part.photoIds.map((id, k) => (
                <li
                  key={id}
                  className={[selected.has(id) && 'selected', dropOn === id && 'drop-target'].filter(Boolean).join(' ') || undefined}
                  onDragOver={(e) => {
                    if (!canStartAt(id)) return
                    e.preventDefault()
                    setDropOn(id)
                  }}
                  onDragLeave={() => setDropOn((d) => (d === id ? null : d))}
                  onDrop={(e) => {
                    e.preventDefault()
                    const partId = e.dataTransfer.getData(BOUNDARY)
                    setDropOn(null)
                    setDragging(null)
                    if (partId) void change(() => moveBoundary(db, partId, id))
                  }}
                >
                  {k > 0 && day.parts.length < MAX_PARTS && (
                    <button
                      type="button"
                      className="day-split"
                      title="Start a new part here"
                      aria-label={`Start a new part at ${id}`}
                      onClick={() => void change(() => splitPartAt(db, id), true)}
                    />
                  )}
                  <button type="button" className="day-photo" aria-pressed={selected.has(id)} aria-label={`Select ${id}`} onClick={(e) => pick(e, id)}>
                    {thumb(id) && <img src={thumb(id)} alt={id} loading="lazy" draggable={false} />}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {chosen.length > 0 && (
        <div className="day-selection">
          <strong>{chosen.length} selected</strong>
          <label>
            Move to{' '}
            <select
              value=""
              onChange={(e) => {
                const to = e.target.value
                if (to) void change(() => movePhotosToPart(db, chosen, to), true)
              }}
            >
              <option value="">Choose a part</option>
              {day.parts.map((p, i) => (
                <option key={p.id} value={p.id}>
                  {name(p, i)}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="link" disabled={day.parts.length >= MAX_PARTS} onClick={() => void change(() => newPartFrom(db, chosen), true)}>
            Make a new part
          </button>
          <button
            type="button"
            className="link"
            onClick={() => {
              setSelected(new Set())
              setAnchor(null)
            }}
          >
            Clear
          </button>
        </div>
      )}
    </section>
  )
}
