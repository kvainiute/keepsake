import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { listPeople, type PersonRecord } from './faces/storage.ts'
import PersonPicker from './PersonPicker.tsx'
import ProgressSteps from './ProgressSteps.tsx'
import { type Bytes, SEARCH_STEPS, searchPosition } from './progressSteps.ts'
import { WORD_SEARCH_COST } from './ScanOptions.tsx'
import { type Clip, createClipWorker, type EmbedProgress, embedLibrary } from './search/clip.ts'
import { parseQuery } from './search/rank.ts'
import { type SearchHit, searchPhotos } from './search/search.ts'

type Props = {
  db: IDBDatabase
  photoCount: number
  revision: number
  wordSearch: boolean
  onWordSearch: (on: boolean) => Promise<void>
  onResults: (hits: SearchHit[] | null) => void
}

type Status =
  | { kind: 'idle' }
  | { kind: 'indexing'; progress: EmbedProgress; download: Bytes }
  | { kind: 'searching' }
  | { kind: 'done'; count: number; ranked: boolean }
  | { kind: 'error' }

const DEBOUNCE_MS = 250

export default function PhotoSearch({ db, photoCount, revision, wordSearch, onWordSearch, onResults }: Props) {
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [people, setPeople] = useState<PersonRecord[]>([])
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const clip = useRef<Clip | null>(null)
  const indexing = useRef<Promise<void> | null>(null)
  const downloaded = useRef<Bytes>({ loaded: 0, total: 0 })
  const embedded = useRef<EmbedProgress>({ total: 0, done: 0, failed: 0 })

  useEffect(() => {
    void listPeople(db).then(setPeople)
  }, [db, revision])

  useEffect(
    () => () => {
      clip.current?.dispose()
      clip.current = null
      onResults(null)
    },
    [onResults],
  )

  // New photos since the last search are embedded before the next one.
  useEffect(() => {
    indexing.current = null
  }, [photoCount])

  const ensureIndexed = useCallback((): Promise<void> => {
    const show = () => {
      const progress = embedded.current
      if (progress.total > 0 && progress.done < progress.total) {
        setStatus({ kind: 'indexing', progress, download: downloaded.current })
      }
    }
    clip.current ??= createClipWorker((m) => {
      downloaded.current = m
      show()
    })
    const worker = clip.current
    indexing.current ??= embedLibrary(db, worker.embedImage, (p) => {
      embedded.current = p
      show()
    })
      .then(() => setStatus((s) => (s.kind === 'indexing' ? { kind: 'idle' } : s)))
      .catch((err) => {
        indexing.current = null
        throw err
      })
    return indexing.current
  }, [db])

  const named = useMemo(() => people.filter((p) => !p.hidden).map((p) => ({ id: p.id, name: p.name })), [people])
  const parsed = useMemo(() => parseQuery(query, named), [query, named])
  const personIds = useMemo(() => [...new Set([...picked, ...parsed.personIds])], [picked, parsed.personIds])

  const byWords = wordSearch && parsed.text !== ''
  const active = byWords || personIds.length > 0

  useEffect(() => {
    if (!active) {
      onResults(null)
      return
    }
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        if (byWords) await ensureIndexed()
        if (cancelled) return
        setStatus({ kind: 'searching' })
        const embedTexts = byWords && clip.current ? clip.current.embedTexts : null
        const hits = await searchPhotos(db, embedTexts, parsed.text, { personIds })
        if (cancelled) return
        onResults(hits)
        setStatus({ kind: 'done', count: hits.length, ranked: embedTexts !== null })
      } catch {
        if (!cancelled) setStatus({ kind: 'error' })
      }
    }, DEBOUNCE_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [db, active, byWords, parsed.text, personIds, revision, onResults, ensureIndexed])

  const label = (id: string) => people.find((p) => p.id === id)?.name || id
  const options = named.filter((p) => !personIds.includes(p.id)).map((p) => ({ id: p.id, name: p.name || p.id, detail: p.name ? p.id : undefined }))

  return (
    <div className="photo-search">
      <div className="photo-search-row">
        <input
          className="people-search photo-search-input"
          type="search"
          placeholder={wordSearch ? 'Search photos, e.g. rings close-up or P3 dancing' : 'Filter by people, e.g. P3 or a name'}
          aria-label={wordSearch ? 'Search photos' : 'Filter photos by people'}
          value={query}
          onFocus={() => {
            if (wordSearch) void ensureIndexed().catch(() => setStatus({ kind: 'error' }))
          }}
          onChange={(e) => setQuery(e.target.value)}
        />
        {options.length > 0 && <PersonPicker label="With…" options={options} onPick={(id) => setPicked((p) => [...p, id])} compact />}
        {personIds.map((id) => (
          <span key={id} className={`chip${picked.includes(id) ? '' : ' pending'}`}>
            {label(id)}
            {picked.includes(id) && (
              <button type="button" aria-label={`Remove ${label(id)}`} onClick={() => setPicked((p) => p.filter((x) => x !== id))}>
                ×
              </button>
            )}
          </span>
        ))}
      </div>
      {(active || status.kind === 'indexing') && <SearchStatus status={status} />}
      {!wordSearch && (
        <WordSearchOffer
          typed={parsed.text !== ''}
          photoCount={photoCount}
          onAccept={async () => {
            await onWordSearch(true)
            await ensureIndexed().catch(() => setStatus({ kind: 'error' }))
          }}
        />
      )}
    </div>
  )
}

type OfferProps = { typed: boolean; photoCount: number; onAccept: () => Promise<void> }

function WordSearchOffer({ typed, photoCount, onAccept }: OfferProps) {
  const [asking, setAsking] = useState(false)
  if (!asking) {
    return (
      <p className="hint photo-search-status">
        {typed && 'Search by words is off, so only people filter these photos. '}
        <button type="button" className="link" onClick={() => setAsking(true)}>
          Search by what is in the photos…
        </button>
      </p>
    )
  }
  return (
    <div className="photo-search-offer">
      <p>
        <strong>Turn on search by words?</strong>
        <span className="hint">
          Finds photos by what is in them, like “cake” or “rings close-up”. {WORD_SEARCH_COST} Then {photoCount}{' '}
          {photoCount === 1 ? 'photo is' : 'photos are'} prepared in this browser.
        </span>
      </p>
      <div className="photo-search-offer-actions">
        <button type="button" className="link" onClick={() => setAsking(false)}>
          Not now
        </button>
        <button type="button" onClick={() => void onAccept()}>
          Turn on
        </button>
      </div>
    </div>
  )
}

function SearchStatus({ status }: { status: Status }) {
  switch (status.kind) {
    case 'indexing':
      return (
        <div className="photo-search-status">
          <ProgressSteps
            steps={SEARCH_STEPS}
            position={searchPosition(status.download, status.progress)}
            note="The search model downloads once, then everything runs in this browser."
          />
        </div>
      )
    case 'searching':
      return <p className="hint photo-search-status">Searching…</p>
    case 'done':
      return (
        <p className="hint photo-search-status">
          {status.count === 0
            ? 'No matching photos.'
            : `${status.count} ${status.count === 1 ? 'photo' : 'photos'}${status.ranked ? ', best match first' : ''}`}
        </p>
      )
    case 'error':
      return <p className="error photo-search-status">Search could not run in this browser.</p>
    default:
      return null
  }
}
