import { type ComponentType, type DragEvent, useCallback, useEffect, useRef, useState } from 'react'
import { photosFromDrop } from './library/drop.ts'
import { createWorkerPool, defaultWorkerCount, type ImportProgress, importPhotos } from './library/importer.ts'
import { hasDirectoryPicker, originalHandle, photosFromFileList, pickFolderWithFsAccess } from './library/picker.ts'
import { saveOriginal } from './library/originals.ts'
import { useLargeUrls } from './thumbs.ts'
import ActionBar from './ActionBar.tsx'
import AlbumBuilder from './AlbumBuilder.tsx'
import DayParts from './DayParts.tsx'
import DeleteLocalData from './DeleteLocalData.tsx'
import Drawer from './Drawer.tsx'
import PhotoPreview from './PhotoPreview.tsx'
import PhotoSearch from './PhotoSearch.tsx'
import ProgressSteps from './ProgressSteps.tsx'
import { type Bytes, IMPORT_STEPS, overallFraction, SCAN_STEPS, scanPosition } from './progressSteps.ts'
import { createClipWorker, type EmbedProgress, embedLibrary } from './search/clip.ts'
import type { SearchHit } from './search/search.ts'
import { getWordSearch, isPhone, setWordSearch } from './search/storage.ts'
import UndoToast from './UndoToast.tsx'
import { animateDrawerClosed } from './drawerControl.ts'
import { createFaceWorker, type ScanProgress, scanLibrary } from './faces/scanner.ts'
import {
  getExpectedPeople,
  getScanMode,
  listPeople,
  setExpectedPeople,
  setScanMode,
  unscannedPhotoIds,
} from './faces/storage.ts'
import People from './People.tsx'
import PhotoPeople from './PhotoPeople.tsx'
import ScanOptions, { type ScanStatus } from './ScanOptions.tsx'
import ScanStep from './ScanStep.tsx'
import Stepper from './Stepper.tsx'
import Suggestions from './Suggestions.tsx'
import {
  addPhoto,
  clearLibrary,
  getThumb,
  listPhotos,
  openLibrary,
  type PhotoRecord,
} from './library/storage.ts'

type Step = 'photos' | 'options' | 'scan' | 'results' | 'album'

const STEPS: { id: Step; label: string }[] = [
  { id: 'photos', label: 'Photos' },
  { id: 'options', label: 'Options' },
  { id: 'scan', label: 'Finding people' },
  { id: 'results', label: 'Results' },
  { id: 'album', label: 'Album' },
]

const NO_BYTES: Bytes = { loaded: 0, total: 0 }

const NO_STATUS: ScanStatus = { pending: { faces: 0, outfits: 0 }, mode: null, expected: null, people: 0, wordSearch: false }

async function loadStatus(db: IDBDatabase): Promise<ScanStatus> {
  const [faces, outfits, mode, expected, people, wordSearch] = await Promise.all([
    unscannedPhotoIds(db, 'faces'),
    unscannedPhotoIds(db, 'outfits'),
    getScanMode(db),
    getExpectedPeople(db),
    listPeople(db),
    getWordSearch(db),
  ])
  return {
    pending: { faces: faces.length, outfits: outfits.length },
    mode,
    expected,
    people: people.length,
    wordSearch: wordSearch ?? !isPhone(),
  }
}

export default function Library({ Empty }: { Empty?: ComponentType<{ choose: () => void }> } = {}) {
  const [db, setDb] = useState<IDBDatabase | null>(null)
  const [photos, setPhotos] = useState<PhotoRecord[]>([])
  const [progress, setProgress] = useState<ImportProgress | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [open, setOpen] = useState<{ kind: 'photo' | 'person'; id: string } | null>(null)
  const onChange = useCallback(() => setRevision((r) => r + 1), [])
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const [step, setStep] = useState<Step | null>(null)
  const [status, setStatus] = useState<ScanStatus>(NO_STATUS)
  const [scan, setScan] = useState<ScanProgress | null>(null)
  const [scanError, setScanError] = useState('')
  const [stopper, setStopper] = useState<AbortController | null>(null)
  const [hits, setHits] = useState<SearchHit[] | null>(null)
  const [searchIndex, setSearchIndex] = useState<EmbedProgress | null>(null)
  const [faceBytes, setFaceBytes] = useState<Bytes>(NO_BYTES)
  const [clipBytes, setClipBytes] = useState<Bytes>(NO_BYTES)

  useEffect(() => {
    let opened: IDBDatabase | undefined
    openLibrary()
      .then(async (d) => {
        opened = d
        const [list, st] = await Promise.all([listPhotos(d), loadStatus(d)])
        setDb(d)
        setPhotos(list)
        setStatus(st)
        const scanned = st.mode !== null && st.pending[st.mode] === 0 && st.people > 0
        setStep(list.length === 0 ? 'photos' : scanned ? 'results' : 'options')
      })
      .catch(() => setError('Could not open the local library in this browser.'))
    return () => opened?.close()
  }, [])

  useEffect(() => {
    if (db) void loadStatus(db).then(setStatus)
  }, [db, photos, revision])

  const runImport = useCallback(
    async (files: File[]) => {
      if (!db || files.length === 0) return
      setBusy(true)
      setError('')
      setStep('photos')
      const size = defaultWorkerCount()
      const pool = createWorkerPool(size)
      try {
        const store = async (p: Parameters<typeof addPhoto>[1], file: File) => {
          const saved = await addPhoto(db, p, file.webkitRelativePath || file.name)
          const handle = originalHandle(file)
          if (handle) await saveOriginal(db, saved.id, handle)
          return saved
        }
        const result = await importPhotos(files, pool.process, store, {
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

  async function findPeople() {
    if (!db || !status.mode) return
    const stop = new AbortController()
    setStopper(stop)
    setScan(null)
    setScanError('')
    setSearchIndex(null)
    setFaceBytes(NO_BYTES)
    setClipBytes(NO_BYTES)
    setStep('scan')
    const worker = createFaceWorker(setFaceBytes)
    // Search embeddings are made alongside; if they fail, search makes them on first use instead.
    const clip = status.wordSearch ? createClipWorker(setClipBytes) : null
    const indexing = clip
      ? Promise.all([
          embedLibrary(db, clip.embedImage, setSearchIndex, stop.signal),
          clip.prefetchText(),
        ]).catch(() => null)
      : null
    let failedAll = false
    try {
      const result = await scanLibrary(db, worker.detect, setScan, status.mode, stop.signal)
      failedAll = result.failed > 0 && result.failed === result.total
      if (failedAll) setScanError('Could not run face detection in this browser.')
    } catch {
      failedAll = true
      setScanError('Face grouping stopped unexpectedly.')
    } finally {
      worker.dispose()
      if (failedAll) stop.abort()
      await indexing
      clip?.dispose()
      setStopper(null)
      onChange()
    }
    if (!failedAll) setStep('results')
  }

  async function saveOption(fn: () => Promise<unknown>) {
    if (!db) return
    try {
      await fn()
    } catch {
      setError('That change could not be saved.')
    }
    onChange()
  }

  const byId = new Map(photos.map((p) => [p.id, p]))
  const shown = hits ? hits.flatMap((h) => byId.get(h.id) ?? []) : photos
  const selected = open?.kind === 'photo' ? open.id : null
  const selectedPhoto = photos.find((p) => p.id === selected)
  const closeDrawer = useCallback(() => setOpen(null), [])
  const openPerson = useCallback((id: string | null) => setOpen(id ? { kind: 'person', id } : null), [])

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
    if (step !== 'photos' || !e.dataTransfer.types.includes('Files')) return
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
    setOpen(null)
    setPhotos([])
    setProgress(null)
    setStep('photos')
    onChange()
  }

  const scanning = stopper !== null
  const download = { loaded: faceBytes.loaded + clipBytes.loaded, total: faceBytes.total + clipBytes.total }
  const scanFraction = overallFraction(SCAN_STEPS, scanPosition(download, scan, searchIndex))
  const importPercent = progress && progress.total > 0 ? Math.floor((progress.done / progress.total) * 100) : 0
  const reachable: Record<Step, boolean> = {
    photos: !scanning,
    options: !scanning && !busy && photos.length > 0,
    scan: false,
    results: !scanning && !busy && status.people > 0,
    album: !scanning && !busy && status.people > 0,
  }
  const current = step ?? 'photos'
  const scanned = status.mode !== null && status.pending[status.mode] === 0 && status.people > 0
  const details: Record<Step, string> = {
    photos: busy ? `Adding… ${importPercent}%` : photos.length > 0 ? `${photos.length} photos` : 'Add a folder',
    options: status.mode
      ? `${status.mode === 'faces' ? 'Faces only' : 'Faces + outfits'}${status.expected ? ` · about ${status.expected}` : ''}`
      : 'Choose how',
    scan: scanning ? `${Math.floor(scanFraction * 100)}%` : scanned ? 'Done' : 'Not yet',
    results: status.people > 0 ? `${status.people} people` : 'Not yet',
    album: 'Plan and print',
  }

  return (
    <div className="flow">
      <Stepper
        current={current}
        busy={busy || scanning}
        progress={current === 'scan' ? scanFraction : 0}
        onSelect={(id) => setStep(id as Step)}
        steps={STEPS.map((s) => ({ ...s, detail: details[s.id], reachable: reachable[s.id] }))}
      />

      {current === 'photos' && (
        <section
          className={`card library${dragging ? ' is-dragging' : ''}${photos.length === 0 ? ' is-empty' : ''}`}
          onDragOver={onDragOver}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
          }}
          onDrop={onDrop}
        >
          <div className="library-bar">
            <h2>Your photos</h2>
            <span className="hint">{photos.length} photos</span>
            <button type="button" className={photos.length > 0 ? 'ghost' : undefined} onClick={choose} disabled={!db || busy}>
              {busy ? 'Importing…' : photos.length > 0 ? 'Add more' : 'Add a folder'}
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
          {busy && (
            <ProgressSteps steps={IMPORT_STEPS} position={{ current: 'add', fraction: progress && progress.total > 0 ? progress.done / progress.total : 0 }} />
          )}
          {!busy && progress && (progress.duplicates > 0 || progress.failed > 0) && (
            <p className="hint">
              {progress.duplicates > 0 && `${progress.duplicates} already in library`}
              {progress.duplicates > 0 && progress.failed > 0 && ' · '}
              {progress.failed > 0 && `${progress.failed} could not be read`}
            </p>
          )}
          {error && <p className="error">{error}</p>}
          {photos.length === 0 && !busy && Empty && <Empty choose={choose} />}
          {db && photos.length > 0 && (
            <ul className="grid">
              {photos.map((p) => (
                <Thumb key={p.id} db={db} photo={p} />
              ))}
            </ul>
          )}
        </section>
      )}
      {current === 'photos' && photos.length > 0 && (
        <ActionBar
          title={busy ? `Adding photos… ${importPercent}%` : `${photos.length} photos ready`}
          detail={busy ? 'You can continue once they are in.' : 'Next, choose how to find the people in them.'}
        >
          <button type="button" onClick={() => setStep('options')} disabled={busy}>
            Continue
          </button>
        </ActionBar>
      )}

      {current === 'options' && db && (
        <ScanOptions
          status={status}
          photoCount={photos.length}
          onMode={(m) => saveOption(() => setScanMode(db, m))}
          onExpected={(n) => saveOption(() => setExpectedPeople(db, n))}
          onWordSearch={(on) => saveOption(() => setWordSearch(db, on))}
          onStart={findPeople}
          onResults={() => setStep('results')}
          onBack={() => setStep('photos')}
        />
      )}

      {current === 'scan' && db && (
        <ScanStep
          db={db}
          photos={photos}
          progress={scan}
          searchIndex={searchIndex}
          download={download}
          error={scanError}
          onStop={() => stopper?.abort()}
        />
      )}

      {current === 'results' && db && (
        <>
          <Suggestions db={db} photos={photos} revision={revision} onChange={onChange} />
          <UndoToast onUndone={onChange} />
          <PhotoPreview db={db} photos={photos} />
          <People
            db={db}
            photos={photos}
            revision={revision}
            onChange={onChange}
            open={open?.kind === 'person' ? open.id : null}
            onOpen={openPerson}
          />
          <DayParts db={db} photoCount={photos.length} revision={revision} wordSearch={status.wordSearch} />
          <section className="card library">
            <div className="library-bar">
              <h2>Photos</h2>
              <span className="hint">Choose a photo to see who is in it</span>
            </div>
            <PhotoSearch
              db={db}
              photoCount={photos.length}
              revision={revision}
              wordSearch={status.wordSearch}
              onWordSearch={(on) => saveOption(() => setWordSearch(db, on))}
              onResults={setHits}
            />
            <ul className="grid">
              {shown.map((p) => (
                <Thumb
                  key={p.id}
                  db={db}
                  photo={p}
                  selected={p.id === selected}
                  onSelect={() => (p.id === selected ? animateDrawerClosed() : setOpen({ kind: 'photo', id: p.id }))}
                />
              ))}
            </ul>
          </section>
          {selectedPhoto && (
            <Drawer title={selectedPhoto.id} detail={selectedPhoto.takenAt.replace('T', ' ')} onClose={closeDrawer}>
              <SelectedPhoto db={db} photo={selectedPhoto} photos={photos} revision={revision} onChange={onChange} />
            </Drawer>
          )}
        </>
      )}

      {current === 'album' && db && <AlbumBuilder db={db} photos={photos} revision={revision} wordSearch={status.wordSearch} />}

      <DeleteLocalData db={db} disabled={busy || scanning} />
    </div>
  )
}

type SelectedProps = { db: IDBDatabase; photo: PhotoRecord; photos: PhotoRecord[]; revision: number; onChange: () => void }

function SelectedPhoto(props: SelectedProps) {
  const large = useLargeUrls(props.db)
  return <PhotoPeople {...props} url={large(props.photo.id)} />
}

type ThumbProps = { db: IDBDatabase; photo: PhotoRecord; selected?: boolean; onSelect?: () => void }

function Thumb({ db, photo, selected = false, onSelect }: ThumbProps) {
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
      {onSelect ? (
        <button type="button" aria-pressed={selected} aria-label={`Who is in ${photo.id}`} onClick={onSelect}>
          {url && <img src={url} alt={photo.id} width={photo.thumbWidth} height={photo.thumbHeight} />}
        </button>
      ) : (
        url && <img src={url} alt={photo.id} width={photo.thumbWidth} height={photo.thumbHeight} />
      )}
    </li>
  )
}
