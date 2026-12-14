import { type ComponentType, type DragEvent, useCallback, useEffect, useRef, useState } from 'react'
import { photosFromDrop } from './library/drop.ts'
import { createWorkerPool, defaultWorkerCount, type ImportProgress, importPhotos } from './library/importer.ts'
import { hasDirectoryPicker, photosFromFileList, pickFolderWithFsAccess } from './library/picker.ts'
import { useThumbUrls } from './thumbs.ts'
import People from './People.tsx'
import PhotoPeople from './PhotoPeople.tsx'
import Suggestions from './Suggestions.tsx'
import { addPhoto, clearLibrary, getThumb, listPhotos, openLibrary, type PhotoRecord } from './library/storage.ts'

export default function Library({ Empty }: { Empty?: ComponentType<{ choose: () => void }> } = {}) {
  const [db, setDb] = useState<IDBDatabase | null>(null)
  const [photos, setPhotos] = useState<PhotoRecord[]>([])
  const [progress, setProgress] = useState<ImportProgress | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [selected, setSelected] = useState<string | null>(null)
  const onChange = useCallback(() => setRevision((r) => r + 1), [])
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let opened: IDBDatabase | undefined
    openLibrary()
      .then(async (d) => {
        opened = d
        setDb(d)
        setPhotos(await listPhotos(d))
      })
      .catch(() => setError('Could not open the local library in this browser.'))
    return () => opened?.close()
  }, [])

  const runImport = useCallback(
    async (files: File[]) => {
      if (!db || files.length === 0) return
      setBusy(true)
      setError('')
      const size = defaultWorkerCount()
      const pool = createWorkerPool(size)
      try {
        const result = await importPhotos(files, pool.process, (p) => addPhoto(db, p), {
          concurrency: size,
          onProgress: setProgress,
        })
        setProgress(result)
        setPhotos(await listPhotos(db))
        await navigator.storage?.persist?.()
      } finally {
        pool.dispose()
        setBusy(false)
      }
    },
    [db],
  )

  const selectedPhoto = photos.find((p) => p.id === selected)

  async function choose() {
    if (!hasDirectoryPicker()) {
      inputRef.current?.click()
      return
    }
    try {
      const files = await pickFolderWithFsAccess()
      if (files) await runImport(files)
    } catch {
      setError('Could not read that folder.')
    }
  }

  function onDragOver(e: DragEvent) {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    setDragging(true)
  }

  async function onDrop(e: DragEvent) {
    e.preventDefault()
    setDragging(false)
    if (busy) return
    try {
      await runImport(await photosFromDrop(e.dataTransfer))
    } catch {
      setError('Could not read those files.')
    }
  }

  async function clear() {
    if (!db || !window.confirm('Remove all photos from this browser’s library? Your original files are not touched.')) return
    await clearLibrary(db)
    setSelected(null)
    setPhotos([])
    setProgress(null)
  }

  return (
    <>
      <section
        className={`card library${dragging ? ' is-dragging' : ''}${photos.length === 0 ? ' is-empty' : ''}`}
        onDragOver={onDragOver}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
        }}
        onDrop={onDrop}
      >
        <div className="library-bar">
          <h2>Library</h2>
          <span className="hint">{photos.length} photos</span>
          <button type="button" onClick={choose} disabled={!db || busy}>
            {busy ? 'Importing…' : 'Add a folder'}
          </button>
          {photos.length > 0 && (
            <button type="button" className="link" onClick={clear} disabled={busy}>
              Clear
            </button>
          )}
          <input
            ref={(el) => {
              inputRef.current = el
              el?.setAttribute('webkitdirectory', '')
            }}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const files = photosFromFileList(e.currentTarget.files)
              e.currentTarget.value = ''
              void runImport(files)
            }}
          />
        </div>
        <p className="hint">Photos are read and stored only in this browser on this device.</p>
        {progress && (
          <p className="hint">
            {progress.done} / {progress.total} processed · {progress.added} added
            {progress.duplicates > 0 && ` · ${progress.duplicates} already in library`}
            {progress.failed > 0 && ` · ${progress.failed} could not be read`}
          </p>
        )}
        {error && <p className="error">{error}</p>}
        {photos.length === 0 && !busy && Empty && <Empty choose={choose} />}
        {db && selectedPhoto && (
          <SelectedPhoto db={db} photo={selectedPhoto} revision={revision} onChange={onChange} onClose={() => setSelected(null)} />
        )}
        {db && photos.length > 0 && (
          <ul className="grid">
            {photos.map((p) => (
              <Thumb
                key={p.id}
                db={db}
                photo={p}
                selected={p.id === selected}
                onSelect={() => setSelected(p.id === selected ? null : p.id)}
              />
            ))}
          </ul>
        )}
      </section>
      {db && photos.length > 0 && <Suggestions db={db} photos={photos} revision={revision} onChange={onChange} />}
      {db && photos.length > 0 && <People db={db} photos={photos} importing={busy} revision={revision} onChange={onChange} />}
    </>
  )
}

type SelectedProps = { db: IDBDatabase; photo: PhotoRecord; revision: number; onChange: () => void; onClose: () => void }

function SelectedPhoto(props: SelectedProps) {
  const thumbs = useThumbUrls(props.db)
  return <PhotoPeople {...props} url={thumbs(props.photo.id)} />
}

type ThumbProps = { db: IDBDatabase; photo: PhotoRecord; selected: boolean; onSelect: () => void }

function Thumb({ db, photo, selected, onSelect }: ThumbProps) {
  const [url, setUrl] = useState<string>()

  useEffect(() => {
    let objectUrl: string | undefined
    let cancelled = false
    getThumb(db, photo.id).then((blob) => {
      if (cancelled || !blob) return
      objectUrl = URL.createObjectURL(blob)
      setUrl(objectUrl)
    })
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [db, photo.id])

  return (
    <li title={`${photo.id} · ${photo.takenAt.replace('T', ' ')}`} className={selected ? 'selected' : undefined}>
      <button type="button" aria-pressed={selected} aria-label={`Who is in ${photo.id}`} onClick={onSelect}>
        {url && <img src={url} alt={photo.id} width={photo.thumbWidth} height={photo.thumbHeight} />}
      </button>
    </li>
  )
}
