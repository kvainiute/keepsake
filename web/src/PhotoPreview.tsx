import { type CSSProperties, useEffect, useMemo, useSyncExternalStore } from 'react'
import type { PhotoRecord } from './library/storage.ts'
import { closePreview, currentPreview, stepPreview, subscribePreview } from './photoPreview.ts'
import { useLargeUrls } from './thumbs.ts'

const PAD = 0.35

export default function PhotoPreview({ db, photos }: { db: IDBDatabase; photos: PhotoRecord[] }) {
  const preview = useSyncExternalStore(subscribePreview, currentPreview)
  const large = useLargeUrls(db)
  const photoById = useMemo(() => new Map(photos.map((p) => [p.id, p])), [photos])

  useEffect(() => {
    if (!preview) return
    // Capture phase, so Esc and the review keys do not also reach the drawer or the queue.
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'Escape' || e.key === ' ') closePreview()
      else if (e.key === 'ArrowLeft') stepPreview(-1)
      else if (e.key === 'ArrowRight') stepPreview(1)
      else return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [preview])

  if (!preview) return null
  const item = preview.items[preview.index]
  const photo = photoById.get(item.photoId)
  const url = large(item.photoId)
  const box = item.box && photo ? item.box : undefined
  const many = preview.items.length > 1

  return (
    <div className="photo-preview" role="dialog" aria-modal="true" aria-label={`Photo ${item.photoId}`} onClick={closePreview}>
      <figure className="photo-preview-frame" onClick={(e) => e.stopPropagation()}>
        <div className="photo-preview-image" style={photo ? ({ '--ratio': photo.thumbWidth / photo.thumbHeight } as CSSProperties) : undefined}>
          {url && <img src={url} alt={item.photoId} />}
          {box && photo && (
            <span
              className="photo-preview-ring"
              style={{
                left: `${((box.x - box.w * PAD) / photo.thumbWidth) * 100}%`,
                top: `${((box.y - box.h * PAD) / photo.thumbHeight) * 100}%`,
                width: `${((box.w * (1 + 2 * PAD)) / photo.thumbWidth) * 100}%`,
                height: `${((box.h * (1 + 2 * PAD)) / photo.thumbHeight) * 100}%`,
              }}
            />
          )}
        </div>
        <figcaption>
          <span>{item.photoId}</span>
          {many && (
            <span className="photo-preview-nav">
              <button type="button" aria-label="Previous photo" disabled={preview.index === 0} onClick={() => stepPreview(-1)}>
                ‹
              </button>
              {preview.index + 1} of {preview.items.length}
              <button type="button" aria-label="Next photo" disabled={preview.index === preview.items.length - 1} onClick={() => stepPreview(1)}>
                ›
              </button>
            </span>
          )}
          <span className="hint">Esc to close</span>
        </figcaption>
      </figure>
      <button type="button" className="drawer-close photo-preview-close" aria-label="Close" onClick={closePreview}>
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  )
}
