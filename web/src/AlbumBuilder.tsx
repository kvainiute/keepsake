import { useEffect, useMemo, useState } from 'react'
import './album/album.css'
import { AgentError, type Resume, runAgent, type StartRunRequest, type ToolCall } from './agent/client.ts'
import { composeInstruction, type NamedPart, prepareInstruction } from './agent/instruction.ts'
import { browserTools, librarySummary } from './agent/tools.ts'
import {
  addPhoto,
  dropNearDuplicates,
  fromPlan,
  movePhotoToSpread,
  sortByDay,
  moveSpread,
  removePhoto,
  removeSpread,
  replacePhoto,
  type Spread,
  swapPhotos,
  toPlan,
  usedPhotoIds,
} from './album/album.ts'
import type { ExportProgress } from './album/export.ts'
import { PAGE, spreadRects } from './album/pdf.ts'
import { listPhotoPeople } from './appearance/storage.ts'
import { loadSameShot } from './day/duplicates.ts'
import { dayIndex, loadDay } from './day/storage.ts'
import { startCheckout } from './checkout.ts'
import Drawer from './Drawer.tsx'
import PersonPicker from './PersonPicker.tsx'
import { listPeople, type PersonRecord } from './faces/storage.ts'
import { listOriginals } from './library/originals.ts'
import type { PhotoRecord } from './library/storage.ts'
import { createClipWorker, embedLibrary } from './search/clip.ts'
import { useThumbUrls } from './thumbs.ts'

type Props = { db: IDBDatabase; photos: PhotoRecord[]; revision: number; wordSearch: boolean }

type Phase =
  | { kind: 'idle' }
  | { kind: 'preparing' }
  | { kind: 'running'; step: number; calls: ToolCall[]; errors: string[] }
  | { kind: 'error'; status: number; resume: Resume | null }

type Exported = { url: string; fromOriginals: number; lowResolution: number; total: number }

// Photo ids only, kept in this browser so a paid plan survives a reload.
const SAVED_PLAN = 'keepsake.albumPlan'

function loadSaved(known: Set<string>): Spread[] | null {
  try {
    const raw = localStorage.getItem(SAVED_PLAN)
    return raw ? fromPlan(JSON.parse(raw), known) : null
  } catch {
    return null
  }
}

export default function AlbumBuilder({ db, photos, revision, wordSearch }: Props) {
  const known = useMemo(() => new Set(photos.map((p) => p.id)), [photos])
  const [request, setRequest] = useState('')
  const [sendAnyway, setSendAnyway] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const [people, setPeople] = useState<PersonRecord[]>([])
  const [presence, setPresence] = useState<Map<string, string[]>>(new Map())
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [album, setAlbum] = useState<Spread[] | null>(() => loadSaved(known))
  const [choosing, setChoosing] = useState<{ key: number; photoId: string | null } | null>(null)
  const [exporting, setExporting] = useState<ExportProgress | null>(null)
  const [exported, setExported] = useState<Exported | null>(null)
  const [exportError, setExportError] = useState('')
  const [originals, setOriginals] = useState(0)
  const [namedParts, setNamedParts] = useState<NamedPart[]>([])
  const [partOf, setPartOf] = useState<Map<string, string>>(new Map())
  const [dragged, setDragged] = useState<string | null>(null)
  const [dropOn, setDropOn] = useState<string | null>(null)
  const thumb = useThumbUrls(db)
  const ratios = useMemo(() => new Map(photos.map((p) => [p.id, p.thumbWidth / p.thumbHeight || 1.5])), [photos])
  const ratioOf = (id: string) => ratios.get(id) ?? 1.5

  useEffect(() => {
    void loadDay(db).then((day) => {
      let number = 0
      setNamedParts(day.parts.map((p) => ({ label: p.label, number: p.skipped ? null : ++number })).filter((p) => p.label.trim()))
      setPartOf(new Map(day.parts.flatMap((p) => p.photoIds.map((id) => [id, p.id] as const))))
    })
  }, [db, revision])

  useEffect(() => {
    void Promise.all([listPeople(db), listPhotoPeople(db)]).then(([list, records]) => {
      setPeople(list)
      const map = new Map<string, string[]>()
      for (const r of records) if (r.status === 'confirmed') map.set(r.photoId, [...(map.get(r.photoId) ?? []), r.personId])
      setPresence(map)
    })
  }, [db, revision])

  useEffect(() => {
    if (album) localStorage.setItem(SAVED_PLAN, JSON.stringify(toPlan(album)))
    else localStorage.removeItem(SAVED_PLAN)
    if (album) void listOriginals(db, album.flatMap((s) => s.photoIds)).then((m) => setOriginals(m.size))
  }, [db, album])

  useEffect(() => () => {
    if (exported) URL.revokeObjectURL(exported.url)
  }, [exported])

  const endDrag = () => {
    setDragged(null)
    setDropOn(null)
  }

  const edit = (change: (a: Spread[]) => Spread[] | null) => {
    setAlbum((a) => a && change(a))
    setExported(null)
  }

  const named = useMemo(() => people.filter((p) => p.name.trim()).map((p) => ({ id: p.id, name: p.name })), [people])
  const prepared = useMemo(() => prepareInstruction(request, named, namedParts), [request, named, namedParts])
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name.trim() || id
  const running = phase.kind === 'preparing' || phase.kind === 'running'
  const instruction = composeInstruction(picked, prepared.text)
  const blocked = prepared.ambiguous.length > 0 || (prepared.unknownNames.length > 0 && !sendAnyway)
  const pickable = people
    .filter((p) => !p.hidden && !picked.includes(p.id))
    .map((p) => ({ id: p.id, name: p.name.trim() || p.id, detail: p.name.trim() ? p.id : undefined }))

  async function plan(resume?: Resume) {
    const clip = wordSearch ? createClipWorker() : null
    setPhase({ kind: 'preparing' })
    try {
      let start: StartRunRequest | Resume
      if (resume) {
        start = resume
      } else {
        if (clip) await embedLibrary(db, clip.embedImage)
        start = { instruction, library_summary: await librarySummary(db, clip?.embedTexts ?? null) }
      }
      let step = 0
      const final = await runAgent(start, browserTools(db, clip?.embedTexts ?? null), (s) =>
        setPhase({ kind: 'running', step: ++step, calls: s.tool_calls, errors: s.validation_errors }),
      )
      if (final.status !== 'done' || !final.album_plan) {
        setPhase({ kind: 'error', status: 0, resume: null })
        return
      }
      const { rank } = await dayIndex(db)
      setAlbum(dropNearDuplicates(sortByDay(fromPlan(final.album_plan, known), rank), await loadSameShot(db, rank)))
      setExported(null)
      setPhase({ kind: 'idle' })
    } catch (err) {
      setPhase({ kind: 'error', status: err instanceof AgentError ? err.status : -1, resume: err instanceof AgentError ? err.resume : null })
    } finally {
      clip?.dispose()
    }
  }

  async function exportPdf() {
    if (!album) return
    setExportError('')
    setExporting({ done: 0, total: usedPhotoIds(album).size })
    try {
      const { exportAlbum } = await import('./album/export.ts')
      const result = await exportAlbum(db, album, ratioOf, setExporting)
      const total = usedPhotoIds(album).size
      setExported({ url: URL.createObjectURL(result.pdf), fromOriginals: result.fromOriginals, lowResolution: result.lowResolution.length, total })
    } catch {
      setExportError('The PDF could not be made in this browser.')
    } finally {
      setExporting(null)
    }
  }

  const describe = (call: ToolCall) => {
    if (call.name === 'get_photo_quality') return 'Checking which shots are sharp and which are near-duplicates'
    const ids = Array.isArray(call.input.person_ids) ? (call.input.person_ids as string[]) : []
    const scene = typeof call.input.scene === 'string' && call.input.scene ? ` “${call.input.scene}”` : ''
    const who = ids.length ? ` with ${ids.map(nameOf).join(', ')}` : ''
    return `Looking for${scene} photos${who}`
  }

  return (
    <>
      <section className="card album-request">
        <div className="library-bar">
          <h2>Plan an album</h2>
          <span className="hint">Uses 1 AI credit</span>
        </div>
        <div className="album-request-body">
          <div className="album-people">
            <span className="hint">Who is it about?</span>
            {picked.map((id) => (
              <span key={id} className="chip">
                {nameOf(id)}
                {!running && (
                  <button type="button" aria-label={`Remove ${nameOf(id)}`} onClick={() => setPicked((p) => p.filter((x) => x !== id))}>
                    ×
                  </button>
                )}
              </span>
            ))}
            {pickable.length > 0 && !running && (
              <PersonPicker label={picked.length ? 'Add someone' : 'Choose people'} options={pickable} onPick={(id) => setPicked((p) => [...p, id])} compact />
            )}
          </div>
          <label className="hint" htmlFor="album-request">
            What should it be like? Leave names out: pick people above.
          </label>
          <textarea
            id="album-request"
            rows={3}
            maxLength={1500}
            placeholder="40 photos, mostly with the grandkids, skip the dance floor"
            value={request}
            disabled={running}
            onChange={(e) => {
              setRequest(e.target.value)
              setSendAnyway(false)
            }}
          />
          {instruction && (
            <p className="album-sent">
              <span className="hint">Sent to the assistant as</span> <q>{instruction}</q>
            </p>
          )}
          {prepared.ambiguous.map((a) => (
            <p key={a.word} className="error">
              “{a.word}” could be {a.ids.map((id) => `${nameOf(id)} (${id})`).join(' or ')}. Pick the right person above and take
              the name out of the text.
            </p>
          ))}
          {prepared.unknownNames.length > 0 && (
            <label className="album-unknown">
              <input type="checkbox" checked={sendAnyway} onChange={(e) => setSendAnyway(e.target.checked)} />
              <span>
                {prepared.unknownNames.map((w) => `“${w}”`).join(', ')} {prepared.unknownNames.length === 1 ? 'looks' : 'look'} like a
                name. The assistant only knows people you pick above, so take names out of the text. Tick if{' '}
                {prepared.unknownNames.length === 1 ? 'it is a place or thing' : 'they are places or things'}, not a person.
              </span>
            </label>
          )}
          <div className="album-request-actions">
            <button type="button" disabled={running || !instruction || blocked} onClick={() => void plan()}>
              {running ? 'Planning…' : album ? 'Plan a new album' : 'Plan album'}
            </button>
          </div>
          <RunStatus phase={phase} describe={describe} onResume={(r) => void plan(r ?? undefined)} />
        </div>
      </section>

      {album && album.length > 0 && (
        <section className="card album">
          <div className="library-bar">
            <h2>Your album</h2>
            <span className="hint">
              {album.length} {album.length === 1 ? 'spread' : 'spreads'} · {usedPhotoIds(album).size} photos. Drag a photo onto another to swap them, or
              onto a spread with room to move it there.
            </span>
            <button type="button" onClick={() => void exportPdf()} disabled={exporting !== null}>
              {exporting ? `Making PDF… ${exporting.done}/${exporting.total}` : 'Export PDF'}
            </button>
            <button type="button" className="link" onClick={() => edit(() => null)}>
              Discard
            </button>
          </div>
          <ExportNote total={usedPhotoIds(album).size} originals={originals} exported={exported} error={exportError} />
          <ol className="spreads">
            {album.map((s, i) => (
              <li key={s.key} className="spread-item">
                <div
                  className={dropOn === `spread-${s.key}` ? 'spread drop-target' : 'spread'}
                  onDragOver={(e) => {
                    if (!dragged || s.photoIds.length >= 4 || s.photoIds.includes(dragged)) return
                    e.preventDefault()
                    setDropOn(`spread-${s.key}`)
                  }}
                  onDragLeave={() => setDropOn((d) => (d === `spread-${s.key}` ? null : d))}
                  onDrop={(e) => {
                    e.preventDefault()
                    if (dragged) edit((a) => movePhotoToSpread(a, dragged, s.key))
                    endDrag()
                  }}
                >
                  {spreadRects(s.photoIds.map(ratioOf)).map((r, k) => {
                    const id = s.photoIds[k]
                    return (
                      <figure
                        key={id}
                        draggable
                        className={[dragged === id && 'dragging', dropOn === id && 'drop-target'].filter(Boolean).join(' ') || undefined}
                        style={{
                          left: `${(r.x / PAGE.width) * 100}%`,
                          top: `${((PAGE.height - r.y - r.height) / PAGE.height) * 100}%`,
                          width: `${(r.width / PAGE.width) * 100}%`,
                          height: `${(r.height / PAGE.height) * 100}%`,
                        }}
                        onDragStart={(e) => {
                          e.dataTransfer.effectAllowed = 'move'
                          e.dataTransfer.setData('text/plain', id)
                          setDragged(id)
                        }}
                        onDragEnd={endDrag}
                        onDragOver={(e) => {
                          if (!dragged || dragged === id) return
                          e.preventDefault()
                          e.stopPropagation()
                          setDropOn(id)
                        }}
                        onDragLeave={() => setDropOn((d) => (d === id ? null : d))}
                        onDrop={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          if (dragged) edit((a) => swapPhotos(a, dragged, id))
                          endDrag()
                        }}
                      >
                        {thumb(id) && (
                          <img src={thumb(id)} draggable={false} alt={`${id}${presence.get(id)?.length ? `, ${presence.get(id)?.map(nameOf).join(', ')}` : ''}`} />
                        )}
                        <div className="spread-photo-actions">
                          <button type="button" className="small" onClick={() => setChoosing({ key: s.key, photoId: id })}>
                            Swap
                          </button>
                          <button type="button" className="small ghost" onClick={() => edit((a) => removePhoto(a, s.key, id))}>
                            Remove
                          </button>
                        </div>
                      </figure>
                    )
                  })}
                </div>
                <div className="spread-meta">
                  <span className="hint">
                    {i + 1}. {[...new Set(s.photoIds.flatMap((id) => presence.get(id) ?? []))].map(nameOf).join(', ') || 'No one named'}
                  </span>
                  <div className="spread-tools">
                    {s.photoIds.length < 4 && (
                      <button type="button" className="link" onClick={() => setChoosing({ key: s.key, photoId: null })}>
                        Add photo
                      </button>
                    )}
                    <button type="button" className="link" aria-label={`Move spread ${i + 1} up`} disabled={i === 0} onClick={() => edit((a) => moveSpread(a, s.key, -1))}>
                      ↑
                    </button>
                    <button
                      type="button"
                      className="link"
                      aria-label={`Move spread ${i + 1} down`}
                      disabled={i === album.length - 1}
                      onClick={() => edit((a) => moveSpread(a, s.key, 1))}
                    >
                      ↓
                    </button>
                    <button type="button" className="link" onClick={() => edit((a) => removeSpread(a, s.key))}>
                      Remove spread
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}

      {choosing && album && (
        <Drawer title={choosing.photoId ? 'Swap photo' : 'Add a photo'} detail="Photos not in the album yet" onClose={() => setChoosing(null)}>
          {offerGroups(photos, album, choosing, presence, partOf).map((group) => (
            <section key={group.title} className="album-offer">
              <h3>{group.title}</h3>
              <ul className="grid album-chooser">
                {group.photos.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      aria-label={`Use ${p.id}`}
                      onClick={() => {
                        edit((a) => (choosing.photoId ? replacePhoto(a, choosing.key, choosing.photoId, p.id) : addPhoto(a, choosing.key, p.id)))
                        setChoosing(null)
                      }}
                    >
                      {thumb(p.id) && <img src={thumb(p.id)} alt={p.id} />}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </Drawer>
      )}
    </>
  )
}

// Photos from the same part of the day come first; in each group, those sharing someone with it lead.
function offerGroups(
  photos: PhotoRecord[],
  album: Spread[],
  choosing: { key: number; photoId: string | null },
  presence: Map<string, string[]>,
  partOf: Map<string, string>,
) {
  const used = usedPhotoIds(album)
  const anchor = choosing.photoId ?? album.find((s) => s.key === choosing.key)?.photoIds[0] ?? null
  const part = anchor ? partOf.get(anchor) : undefined
  const wanted = new Set(anchor ? (presence.get(anchor) ?? []) : [])
  const shared = (id: string) => (presence.get(id) ?? []).filter((p) => wanted.has(p)).length
  const free = photos.filter((p) => !used.has(p.id)).sort((a, b) => shared(b.id) - shared(a.id))
  const same = part ? free.filter((p) => partOf.get(p.id) === part) : []
  const rest = part ? free.filter((p) => partOf.get(p.id) !== part) : free
  return [
    { title: 'Same part of the day', photos: same },
    { title: same.length ? 'Other photos' : 'Photos', photos: rest },
  ].filter((g) => g.photos.length)
}

type StatusProps = { phase: Phase; describe: (call: ToolCall) => string; onResume: (resume: Resume | null) => void }

function RunStatus({ phase, describe, onResume }: StatusProps) {
  if (phase.kind === 'preparing') return <p className="hint">Getting your library ready in this browser…</p>
  if (phase.kind === 'running') {
    return (
      <div className="album-progress" aria-live="polite">
        <p className="hint">Step {phase.step}: the assistant is working on the plan.</p>
        {phase.calls.length > 0 && (
          <ul className="album-calls">
            {phase.calls.map((c) => (
              <li key={c.id}>{describe(c)}</li>
            ))}
          </ul>
        )}
        {phase.errors.length > 0 && (
          <div className="album-retry">
            <p className="hint">The plan didn’t fit yet, so the assistant is fixing it:</p>
            <ul>
              {phase.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    )
  }
  if (phase.kind !== 'error') return null
  switch (phase.status) {
    case 402:
      return (
        <div className="album-error">
          <p className="error">You have no AI credits left. Each album plan uses one.</p>
          <button type="button" onClick={() => void startCheckout('ai_credits').catch(() => undefined)}>
            Buy AI credits
          </button>
        </div>
      )
    case 503:
      return <p className="error">The album assistant isn’t switched on for this site yet. No credit was used.</p>
    case 502:
      return (
        <div className="album-error">
          <p className="error">
            {phase.resume
              ? 'The assistant didn’t answer this step. Your plan so far is kept.'
              : 'The assistant is unavailable right now. No credit was used.'}
          </p>
          <button type="button" onClick={() => onResume(phase.resume)}>
            Try again
          </button>
        </div>
      )
    case 422:
      return (
        <p className="error">
          Part of the request looked like a name, file name, email address or phone number, so it wasn’t sent. Reword it and
          try again.
        </p>
      )
    case 401:
      return <p className="error">Your session has ended. Sign in again to plan an album.</p>
    case 0:
      return <p className="error">The assistant couldn’t finish a plan this time. Try rewording the request.</p>
    default:
      return <p className="error">Something went wrong while planning. Try again in a moment.</p>
  }
}

type NoteProps = { total: number; originals: number; exported: Exported | null; error: string }

function ExportNote({ total, originals, exported, error }: NoteProps) {
  if (error) return <p className="error album-note">{error}</p>
  if (exported) {
    const fallback = exported.total - exported.fromOriginals
    return (
      <div className="album-note">
        <a className="button" href={exported.url} download="album.pdf">
          Download PDF
        </a>
        <span className="hint">
          {fallback === 0
            ? 'Every photo came from your original files, at up to 300 dpi.'
            : `${exported.fromOriginals} of ${exported.total} photos came from your original files. ${fallback} used this browser’s smaller copy.`}
          {exported.lowResolution > 0 && ` ${exported.lowResolution} ${exported.lowResolution === 1 ? 'photo is' : 'photos are'} below 150 dpi and will print soft.`}
        </span>
      </div>
    )
  }
  return (
    <p className="hint album-note">
      {originals === total
        ? 'The PDF is made in this browser from your original files. You may be asked to allow access to the folder again.'
        : originals === 0
          ? 'This browser only kept 512 px copies of these photos, which print soft. For print quality, add the folder with “Add a folder” in Chrome or Edge, then export.'
          : `${originals} of ${total} photos can be read from your original files; the rest use 512 px copies, which print soft.`}
    </p>
  )
}
