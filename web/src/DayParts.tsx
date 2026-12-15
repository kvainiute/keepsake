import { type DragEvent, useEffect, useState } from 'react'
import { type DayPart, type Day, loadDay, mergeWithNext, movePart, movePhotoToPart, refreshDay, regroupDay, renamePart, setPartSkipped, splitPartAt } from './day/storage.ts'
import { partScenes, type SceneCount } from './day/scenes.ts'
import { MAX_PARTS } from './day/parts.ts'
import { createClipWorker } from './search/clip.ts'
import { useThumbUrls } from './thumbs.ts'
import './day/day.css'

type Props = { db: IDBDatabase; photoCount: number; revision: number; wordSearch: boolean }

export default function DayParts({ db, photoCount, revision, wordSearch }: Props) {
  const [day, setDay] = useState<Day | null>(null)
  const [scenes, setScenes] = useState<Map<string, SceneCount[]>>(new Map())
  const [selected, setSelected] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [dropTarget, setDropTarget] = useState<string | null>(null)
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

  async function change(action: () => Promise<unknown>) {
    setError('')
    try {
      await action()
      setDay(await loadDay(db))
    } catch {
      setError('That change didn’t save. Try again.')
    }
  }

  function saveLabel(part: DayPart) {
    const label = drafts[part.id]
    if (label === undefined || label === part.label) return
    void change(() => renamePart(db, part.id, label.trim()))
  }

  function drop(event: DragEvent, partId: string) {
    event.preventDefault()
    setDropTarget(null)
    const photoId = event.dataTransfer.getData('text/x-keepsake-photo')
    if (photoId) void change(() => movePhotoToPart(db, photoId, partId))
  }

  if (!day || day.parts.length === 0) return null
  const guess = (part: DayPart) => scenes.get(part.id)?.[0]?.label

  return (
    <section className="card day-parts">
      <div className="library-bar">
        <h2>Parts of the day</h2>
        <span className="hint">Names stay on this device. Skipped parts are left out of the album.</span>
        <button
          type="button"
          className="link"
          onClick={() => {
            if (window.confirm('Group the photos again? Your names, order and moves are lost.')) void change(() => regroupDay(db))
          }}
        >
          Regroup
        </button>
      </div>
      {!day.timed && (
        <p className="hint">These photos have no camera time, so parts are grouped by how they look and their order is a guess.</p>
      )}
      {error && <p className="error">{error}</p>}
      <ol className="day-list">
        {day.parts.map((part, i) => {
          const chosen = selected && part.photoIds.includes(selected) ? selected : null
          return (
            <li
              key={part.id}
              className={[part.skipped && 'skipped', dropTarget === part.id && 'drop-target'].filter(Boolean).join(' ') || undefined}
              onDragOver={(e) => {
                e.preventDefault()
                setDropTarget(part.id)
              }}
              onDragLeave={() => setDropTarget((t) => (t === part.id ? null : t))}
              onDrop={(e) => drop(e, part.id)}
            >
              <div className="day-head">
                <input
                  aria-label={`Name part ${i + 1}`}
                  value={drafts[part.id] ?? part.label}
                  placeholder={guess(part) ? `${guess(part)}?` : `Part ${i + 1}`}
                  onChange={(e) => setDrafts((d) => ({ ...d, [part.id]: e.target.value }))}
                  onBlur={() => saveLabel(part)}
                  onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                />
                <span className="hint">{part.photoIds.length} photos</span>
                <label className="day-include">
                  <input
                    type="checkbox"
                    checked={!part.skipped}
                    onChange={(e) => void change(() => setPartSkipped(db, part.id, !e.target.checked))}
                  />
                  In album
                </label>
                <button type="button" className="link" aria-label={`Move part ${i + 1} up`} disabled={i === 0} onClick={() => void change(() => movePart(db, part.id, -1))}>
                  ↑
                </button>
                <button
                  type="button"
                  className="link"
                  aria-label={`Move part ${i + 1} down`}
                  disabled={i === day.parts.length - 1}
                  onClick={() => void change(() => movePart(db, part.id, 1))}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="link"
                  disabled={i === day.parts.length - 1}
                  onClick={() => void change(() => mergeWithNext(db, part.id))}
                >
                  Merge with next
                </button>
              </div>
              <ul className="day-strip">
                {part.photoIds.map((id) => (
                  <li key={id} className={id === selected ? 'selected' : undefined}>
                    <button
                      type="button"
                      draggable
                      aria-pressed={id === selected}
                      aria-label={`Select ${id}`}
                      onDragStart={(e) => e.dataTransfer.setData('text/x-keepsake-photo', id)}
                      onClick={() => setSelected((s) => (s === id ? null : id))}
                    >
                      {thumb(id) && <img src={thumb(id)} alt={id} loading="lazy" />}
                    </button>
                  </li>
                ))}
              </ul>
              {chosen && (
                <div className="day-photo-actions">
                  <button
                    type="button"
                    className="link"
                    disabled={part.photoIds[0] === chosen || day.parts.length >= MAX_PARTS}
                    onClick={() => void change(() => splitPartAt(db, chosen)).then(() => setSelected(null))}
                  >
                    Start a new part here
                  </button>
                  <label>
                    Move to{' '}
                    <select
                      value=""
                      onChange={(e) => {
                        const to = e.target.value
                        if (to) void change(() => movePhotoToPart(db, chosen, to)).then(() => setSelected(null))
                      }}
                    >
                      <option value="">Choose a part</option>
                      {day.parts
                        .filter((p) => p.id !== part.id)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label || guess(p) || `Part ${day.parts.indexOf(p) + 1}`}
                          </option>
                        ))}
                    </select>
                  </label>
                  <span className="hint">or drag the photo onto another part</span>
                </div>
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
