import { useEffect, useMemo, useState } from 'react'
import './album/album.css'
import { AgentError, type Resume, runAgent, type StartRunRequest, type ToolCall } from './agent/client.ts'
import { composeInstruction, type NamedPart, prepareInstruction } from './agent/instruction.ts'
import { browserTools, librarySummary } from './agent/tools.ts'
import {
  addPage,
  addPhoto,
  dropNearDuplicates,
  fillPages,
  fromPlan,
  movePage,
  movePhotoToPage,
  type Page,
  removePage,
  removePhoto,
  replacePhoto,
  sortByDay,
  splitOverflow,
  toPlan,
  usedPhotoIds,
} from './album/album.ts'
import type { ExportProgress } from './album/export.ts'
import {
  capacity,
  customPage,
  DEFAULT_PAGE,
  DEFAULT_PRINT,
  handover,
  MAX_PAGE_CM,
  MIN_PAGE_CM,
  openings,
  PAGE_SIZES,
  placePrints,
  type Placement,
  type Box,
  pageSize,
  photoInPrint,
  photoList,
  PRINT_SIZES,
  printBox,
  printSize,
  sheetOf,
  sizeLabel,
  toCsv,
} from './album/prints.ts'
import { listPhotoPeople } from './appearance/storage.ts'
import { loadSameShot } from './day/duplicates.ts'
import { dayIndex, loadDay } from './day/storage.ts'
import { startCheckout } from './checkout.ts'
import Drawer from './Drawer.tsx'
import Dropdown from './Dropdown.tsx'
import PersonPicker from './PersonPicker.tsx'
import { listPeople, type PersonRecord } from './faces/storage.ts'
import { listOriginals } from './library/originals.ts'
import type { PhotoRecord } from './library/storage.ts'
import { createClipWorker, embedLibrary } from './search/clip.ts'
import { useThumbUrls } from './thumbs.ts'
import { offerUndo } from './undoControl.ts'
import UndoToast from './UndoToast.tsx'

type Props = { db: IDBDatabase; photos: PhotoRecord[]; revision: number; wordSearch: boolean }

type Phase =
  | { kind: 'idle' }
  | { kind: 'preparing' }
  | { kind: 'running'; step: number; calls: ToolCall[]; errors: string[] }
  | { kind: 'error'; status: number; resume: Resume | null }


// Photo ids only, kept in this browser so a paid plan survives a reload.
const SAVED_PLAN = 'keepsake.albumPlan'
const PRINT_SETUP = 'keepsake.albumPrints'

const MAX_ALBUM_PAGES = 200

// The physical album, and print sizes the user picked per photo.
type AlbumSetup = {
  page: string
  width: number
  height: number
  pages: number
  bothSides: boolean
  size: string
  sizes: Record<string, string>
  placed: Placement
}

type Drag = { id: string; fromKey: number; startX: number; startY: number; grabX: number; grabY: number; box: Box; scale: number; dx: number; dy: number; moved: boolean; overKey: number | null }

const DEFAULT_SETUP: AlbumSetup = { page: DEFAULT_PAGE, width: 30, height: 30, pages: 20, bothSides: true, size: DEFAULT_PRINT, sizes: {}, placed: {} }

function loadSetup(): AlbumSetup {
  try {
    const raw = localStorage.getItem(PRINT_SETUP)
    return { ...DEFAULT_SETUP, ...(raw ? (JSON.parse(raw) as Partial<AlbumSetup>) : {}) }
  } catch {
    return DEFAULT_SETUP
  }
}

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

function loadSaved(known: Set<string>): Page[] | null {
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
  const [album, setAlbum] = useState<Page[] | null>(() => loadSaved(known))
  const [choosing, setChoosing] = useState<{ key: number; photoId: string | null } | null>(null)
  const [exporting, setExporting] = useState<ExportProgress | null>(null)
  const [setup, setSetup] = useState<AlbumSetup>(loadSetup)
  const [exportError, setExportError] = useState('')
  const [handleNames, setHandleNames] = useState<Map<string, string>>(new Map())
  const [namedParts, setNamedParts] = useState<NamedPart[]>([])
  const [partOf, setPartOf] = useState<Map<string, string>>(new Map())
  const [drag, setDrag] = useState<Drag | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const thumb = useThumbUrls(db)
  const ratios = useMemo(() => new Map(photos.map((p) => [p.id, p.thumbWidth / p.thumbHeight || 1.5])), [photos])
  const ratioOf = (id: string) => ratios.get(id) ?? 1.5
  const fileNames = useMemo(() => new Map(photos.flatMap((p) => (p.fileName ? [[p.id, p.fileName] as const] : []))), [photos])
  const fileNameOf = (id: string) => fileNames.get(id) ?? handleNames.get(id)
  const page = setup.page === 'custom' ? customPage(setup.width, setup.height) : pageSize(setup.page)
  const sizeOf = (id: string) => printSize(setup.sizes[id] ?? setup.size)
  const perPage = capacity(page, printSize(setup.size))
  const pageCount = Math.min(MAX_ALBUM_PAGES, Math.max(1, Math.round(setup.pages) || 1))
  const setSizes = (ids: string[], size: string) => setSetup((s) => ({ ...s, sizes: { ...s.sizes, ...Object.fromEntries(ids.map((id) => [id, size])) } }))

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
    if (album) void listOriginals(db, album.flatMap((s) => s.photoIds)).then((m) => setHandleNames(new Map([...m].map(([id, h]) => [id, h.file.name]))))
  }, [db, album])

  useEffect(() => {
    localStorage.setItem(PRINT_SETUP, JSON.stringify(setup))
  }, [setup])

  const edit = (change: (a: Page[]) => Page[] | null) => {
    setAlbum((a) => a && change(a))
  }

  const editWithUndo = (message: string, change: (a: Page[]) => Page[] | null) => {
    if (!album) return
    const before = album
    setAlbum(change(album))
    offerUndo(message, () => setAlbum(before))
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
        start = {
          instruction,
          library_summary: await librarySummary(db, clip?.embedTexts ?? null),
          album: { pages: pageCount, photos_per_page: perPage },
        }
      }
      let step = 0
      const final = await runAgent(start, browserTools(db, clip?.embedTexts ?? null), (s) =>
        setPhase({ kind: 'running', step: ++step, calls: s.tool_calls, errors: s.validation_errors }),
      )
      if (final.status !== 'done' || !final.album_plan) {
        setPhase({ kind: 'error', status: 0, resume: null })
        return
      }
      const { rank, number } = await dayIndex(db)
      const sorted = sortByDay(fromPlan(final.album_plan, known), rank, number)
      const planned = fillPages(dropNearDuplicates(sorted, await loadSameShot(db, rank)), sorted.length)
      setAlbum(splitOverflow(planned, (ids) => placePrints(page, printsOf(ids), {}).fits))
      setSetup((st) => ({ ...st, placed: {} }))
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
      const { exportReference } = await import('./album/export.ts')
      download('album-layout.pdf', await exportReference(db, album, page, sizeOf, ratioOf, setup.placed, setExporting))
    } catch {
      setExportError('The PDF could not be made in this browser.')
    } finally {
      setExporting(null)
    }
  }

  const rows = () => (album ? photoList(album, fileNameOf, sizeOf, ratioOf, setup.bothSides) : [])

  const describe = (call: ToolCall) => {
    if (call.name === 'get_photo_quality') return 'Checking which shots are sharp and which are near-duplicates'
    const ids = Array.isArray(call.input.person_ids) ? (call.input.person_ids as string[]) : []
    const scene = typeof call.input.scene === 'string' && call.input.scene ? ` “${call.input.scene}”` : ''
    const who = ids.length ? ` with ${ids.map(nameOf).join(', ')}` : ''
    return `Looking for${scene} photos${who}`
  }

  const printsOf = (ids: string[]) => ids.map((id) => ({ id, ...printBox(sizeOf(id), ratioOf(id)) }))
  const layouts = (album ?? []).map((s) => placePrints(page, printsOf(s.photoIds), setup.placed))
  const handPlaced = (ids: string[]) => ids.some((id) => setup.placed[id])

  // The first print moved by hand fixes every print on its page where it is.
  const placeOnPage = (i: number, id: string, x: number, y: number, layer: 'front' | 'back' = 'front') => {
    if (!album) return
    const s = album[i]
    const box = layouts[i].boxes[s.photoIds.indexOf(id)]
    setSetup((st) => {
      const placed = { ...st.placed }
      const top = Math.max(0, ...s.photoIds.map((q) => placed[q]?.z ?? 0))
      const bottom = Math.min(0, ...s.photoIds.map((q) => placed[q]?.z ?? 0))
      s.photoIds.forEach((q, k) => {
        if (!placed[q]) placed[q] = { x: layouts[i].boxes[k].x, y: layouts[i].boxes[k].y, z: 0 }
      })
      const width = box?.width ?? 0
      const height = box?.height ?? 0
      placed[id] = { x: Math.min(Math.max(0, x), page.width - width), y: Math.min(Math.max(0, y), page.height - height), z: layer === 'front' ? top + 1 : bottom - 1 }
      return { ...st, placed }
    })
  }

  const unplace = (ids: string[]) =>
    setSetup((st) => ({ ...st, placed: Object.fromEntries(Object.entries(st.placed).filter(([id]) => !ids.includes(id))) }))

  const fitsPage = (ids: string[]) => placePrints(page, printsOf(ids), setup.placed).fits

  const pageUnder = (x: number, y: number, dragging: Element) => {
    const hit = document.elementsFromPoint(x, y).find((el) => !dragging.contains(el) && el.closest('[data-page-key]'))
    const key = hit?.closest<HTMLElement>('[data-page-key]')?.dataset.pageKey
    return key ? Number(key) : null
  }

  const finishDrag = (d: Drag, x: number, y: number) => {
    if (!album) return
    if (!d.moved) {
      setSelected(d.id)
      return
    }
    const target = d.overKey ?? d.fromKey
    if (target === d.fromKey) {
      const i = album.findIndex((p) => p.key === d.fromKey)
      placeOnPage(i, d.id, d.box.x + d.dx / d.scale, d.box.y + d.dy / d.scale)
      return
    }
    const to = album.find((p) => p.key === target)
    const el = document.querySelector<HTMLElement>(`[data-page-key="${target}"]`)
    edit((a) => movePhotoToPage(a, d.id, target))
    if (to && el && handPlaced(to.photoIds)) {
      const r = el.getBoundingClientRect()
      const scale = r.width / page.width
      setSetup((st) => ({
        ...st,
        placed: {
          ...st.placed,
          [d.id]: {
            x: (x - r.left) / scale - d.grabX,
            y: (y - r.top) / scale - d.grabY,
            z: Math.max(0, ...to.photoIds.map((q) => st.placed[q]?.z ?? 0)) + 1,
          },
        },
      }))
    } else {
      unplace([d.id])
    }
  }
  const firstNumber: number[] = []
  let next = 1
  for (const s of album ?? []) {
    firstNumber.push(next)
    next += s.photoIds.length
  }

  return (
    <>
      <section className="card album-request">
        <div className="library-bar">
          <h2>Plan an album</h2>
          <span className="hint">Uses 1 AI credit</span>
        </div>
        <div className="album-request-body">
          <fieldset className="album-setup" disabled={running} aria-label="Album details">
            <div className="setup-field">
              <span className="setup-label">Page size</span>
              <span className="setup-control">
                <Dropdown
                  label="Page size"
                  value={setup.page}
                  options={[...PAGE_SIZES.map((p) => ({ id: p.id, name: p.label })), { id: 'custom', name: 'Custom size' }]}
                  onPick={(id) => setSetup((s) => ({ ...s, page: id }))}
                />
                {setup.page === 'custom' && (
                  <span className="album-custom">
                    <CmInput label="Page width in cm" value={setup.width} onChange={(width) => setSetup((s) => ({ ...s, width }))} />
                    <span aria-hidden="true">×</span>
                    <CmInput label="Page height in cm" value={setup.height} onChange={(height) => setSetup((s) => ({ ...s, height }))} />
                    <span className="hint">cm</span>
                  </span>
                )}
              </span>
            </div>
            <div className="setup-field">
              <span className="setup-label">Pages</span>
              <NumberStepper label="Pages" value={pageCount} min={1} max={MAX_ALBUM_PAGES} step={setup.bothSides ? 2 : 1} onChange={(pages) => setSetup((s) => ({ ...s, pages }))} />
            </div>
            <div className="setup-field">
              <span className="setup-label">Printed on</span>
              <Segmented
                label="Printed on"
                value={setup.bothSides ? 'both' : 'one'}
                options={[
                  { id: 'one', name: 'One side' },
                  { id: 'both', name: 'Both sides' },
                ]}
                onChange={(id) => setSetup((s) => ({ ...s, bothSides: id === 'both' }))}
              />
            </div>
            <div className="setup-field">
              <span className="setup-label">Print size</span>
              <Dropdown
                label="Print size"
                value={setup.size}
                options={PRINT_SIZES.map((p) => ({ id: p.id, name: sizeLabel(p) }))}
                onPick={(id) => setSetup((s) => ({ ...s, size: id }))}
              />
            </div>
            {perPage ? (
              <p className="setup-summary">
                <strong>{perPage}</strong> {perPage === 1 ? 'print' : 'prints'} per page · room for about <strong>{perPage * pageCount}</strong> photos
                {setup.bothSides && ` · ${Math.ceil(pageCount / 2)} sheets`}
              </p>
            ) : (
              <p className="setup-summary error">
                A {sizeLabel(printSize(setup.size))} print doesn’t fit on a {page.label} page. Pick a smaller print or a bigger page.
              </p>
            )}
          </fieldset>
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
            <button type="button" disabled={running || !instruction || blocked || !perPage} onClick={() => void plan()}>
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
              {album.length > pageCount ? `${album.length} pages` : `${album.length} of ${pageCount} pages`} · {usedPhotoIds(album).size} photos · {page.label}
            </span>
          </div>
          <div className="album-actions">
            <button type="button" className="small" onClick={() => download('album-print-order.md', new Blob([handover(rows())], { type: 'text/markdown' }))}>
              Hand over to AI
            </button>
            <Dropdown
              variant="button"
              label="Export"
              trigger={exporting ? `Making PDF… ${exporting.done}/${exporting.total}` : 'Export'}
              width={250}
              options={[
                { id: 'pdf', name: 'Reference PDF', detail: 'layout' },
                { id: 'csv', name: 'Photo list', detail: 'CSV' },
              ]}
              onPick={(id) => {
                if (id === 'pdf' && !exporting) void exportPdf()
                if (id === 'csv') download('album-photo-list.csv', new Blob([toCsv(rows())], { type: 'text/csv' }))
              }}
            />
            <span className="album-actions-end">
              {album.length < pageCount && (
                <button type="button" className="small ghost" onClick={() => edit(addPage)}>
                  <Icon name="plus" /> Add page
                </button>
              )}
              <button type="button" className="small ghost" onClick={() => editWithUndo('Album discarded', () => null)}>
                Discard
              </button>
            </span>
          </div>
          {album.length > pageCount && (
            <p className="album-note album-warning">
              This plan has {album.length} pages but your album has {pageCount}.{' '}
              <button type="button" className="link" onClick={() => setSetup((s) => ({ ...s, pages: album.length }))}>
                Use {album.length} pages
              </button>{' '}
              or remove pages.
            </p>
          )}
          <AlbumNote unnamed={rows().filter((r) => !r.fileName).length} error={exportError} />
          <p className="hint album-note">
            Click a print to change its size, swap or remove it. Drag it anywhere on its page, over others too, or onto another page. The photo list and hand-over file include your original file and
            folder names.
          </p>
          <ol className={setup.bothSides ? 'spreads facing' : 'spreads'}>
            {openings(album.length, setup.bothSides).map((group) => (
              <li key={album[group[0]].key} className={group.length === 1 && group[0] === 0 && setup.bothSides ? 'opening first' : 'opening'}>
                {group.map((i) => {
                  const s = album[i]
                  const where = sheetOf(i, setup.bothSides)
                  const who = [...new Set(s.photoIds.flatMap((id) => presence.get(id) ?? []))].map(nameOf).join(', ')
                  return (
                    <div key={s.key} className="spread-item">
                      <div
                        data-page-key={s.key}
                        className={['spread', drag?.moved && drag.overKey === s.key && drag.fromKey !== s.key && 'drop-target', drag?.moved && drag.fromKey === s.key && 'has-drag']
                          .filter(Boolean)
                          .join(' ')}
                        style={{ aspectRatio: `${page.width} / ${page.height}` }}
                      >
                        {s.photoIds.length === 0 && (
                          <button type="button" className="spread-empty" onClick={() => setChoosing({ key: s.key, photoId: null })}>
                            <Icon name="plus" />
                            Add a photo, or drag one here
                          </button>
                        )}
                        {layouts[i].boxes.map((r, k) => {
                          const id = s.photoIds[k]
                          const inner = photoInPrint({ x: 0, y: 0, width: r.width, height: r.height }, ratioOf(id))
                          const number = firstNumber[i] + k
                          return (
                            <figure
                              key={id}
                              tabIndex={0}
                              aria-label={`Print ${number}. Drag to move it, or use the arrow keys.`}
                              className={[drag?.id === id && drag.moved && 'dragging', selected === id && 'selected'].filter(Boolean).join(' ') || undefined}
                              onFocus={() => setSelected(id)}
                              style={{
                                left: `${(r.x / page.width) * 100}%`,
                                top: `${(r.y / page.height) * 100}%`,
                                width: `${(r.width / page.width) * 100}%`,
                                height: `${(r.height / page.height) * 100}%`,
                                zIndex: drag?.id === id && drag.moved ? 20 : layouts[i].z[k] + 1,
                                transform: drag?.id === id ? `translate(${drag.dx}px, ${drag.dy}px)` : undefined,
                              }}
                              onPointerDown={(e) => {
                                if (e.button !== 0 || (e.target as Element).closest('button, .picker')) return
                                const spread = e.currentTarget.parentElement?.getBoundingClientRect()
                                const own = e.currentTarget.getBoundingClientRect()
                                if (!spread) return
                                const scale = spread.width / page.width
                                e.currentTarget.setPointerCapture(e.pointerId)
                                setDrag({
                                  id,
                                  fromKey: s.key,
                                  startX: e.clientX,
                                  startY: e.clientY,
                                  grabX: (e.clientX - own.left) / scale,
                                  grabY: (e.clientY - own.top) / scale,
                                  box: r,
                                  scale,
                                  dx: 0,
                                  dy: 0,
                                  moved: false,
                                  overKey: s.key,
                                })
                              }}
                              onPointerMove={(e) => {
                                if (drag?.id !== id) return
                                const dx = e.clientX - drag.startX
                                const dy = e.clientY - drag.startY
                                const el = e.currentTarget
                                setDrag((d) => d && { ...d, dx, dy, moved: d.moved || Math.hypot(dx, dy) > 4, overKey: pageUnder(e.clientX, e.clientY, el) })
                              }}
                              onPointerUp={(e) => {
                                if (drag?.id !== id) return
                                finishDrag(drag, e.clientX, e.clientY)
                                setDrag(null)
                              }}
                              onPointerCancel={() => setDrag(null)}
                              onKeyDown={(e) => {
                                const step = e.shiftKey ? 2 : 0.5
                                const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key]
                                if (e.key === 'Escape') setSelected(null)
                                if (!move || e.target !== e.currentTarget) return
                                e.preventDefault()
                                placeOnPage(i, id, r.x + move[0], r.y + move[1])
                              }}
                            >
                              <span className="print-number">{number}</span>
                              {thumb(id) && (
                                <img
                                  src={thumb(id)}
                                  draggable={false}
                                  style={{
                                    left: `${(inner.x / r.width) * 100}%`,
                                    top: `${(inner.y / r.height) * 100}%`,
                                    width: `${(inner.width / r.width) * 100}%`,
                                    height: `${(inner.height / r.height) * 100}%`,
                                  }}
                                  alt={`${id}${presence.get(id)?.length ? `, ${presence.get(id)?.map(nameOf).join(', ')}` : ''}`}
                                />
                              )}
                            </figure>
                          )
                        })}
                      </div>
                      {selected && s.photoIds.includes(selected) && (() => {
                        const k = s.photoIds.indexOf(selected)
                        const number = firstNumber[i] + k
                        const r = layouts[i].boxes[k]
                        return (
                          <div className="print-toolbar" role="toolbar" aria-label={`Print ${number}`}>
                            <span className="print-toolbar-title">Print {number}</span>
                            <Dropdown
                              label={`Print size for photo ${number}`}
                              value={sizeOf(selected).id}
                              width={170}
                              options={PRINT_SIZES.map((p) => ({ id: p.id, name: sizeLabel(p) }))}
                              onPick={(size) => setSizes([selected], size)}
                            />
                            <button type="button" className="small ghost" onClick={() => setChoosing({ key: s.key, photoId: selected })}>
                              <Icon name="swap" /> Swap
                            </button>
                            <button type="button" className="small ghost" title="Bring to front" onClick={() => placeOnPage(i, selected, r.x, r.y, 'front')}>
                              Front
                            </button>
                            <button type="button" className="small ghost" title="Send to back" onClick={() => placeOnPage(i, selected, r.x, r.y, 'back')}>
                              Back
                            </button>
                            <button
                              type="button"
                              className="small ghost"
                              onClick={() => {
                                editWithUndo(`Photo ${number} removed`, (a) => removePhoto(a, s.key, selected))
                                setSelected(null)
                              }}
                            >
                              Remove
                            </button>
                            <button type="button" className="icon-button" aria-label="Done" title="Done" onClick={() => setSelected(null)}>
                              <Icon name="close" />
                            </button>
                          </div>
                        )
                      })()}
                      <div className="spread-meta">
                        <span className="spread-title">
                          Page {i + 1}
                          {setup.bothSides && <span className="hint"> · sheet {where.sheet} {where.side}</span>}
                          {who && <span className="hint spread-who"> · {who}</span>}
                        </span>
                        <div className="spread-tools">
                          <Dropdown
                            variant="chip"
                            label={`Print size for every photo on page ${i + 1}`}
                            trigger="Sizes"
                            width={190}
                            options={PRINT_SIZES.map((p) => ({ id: p.id, name: `All ${sizeLabel(p)}` }))}
                            onPick={(size) => setSizes(s.photoIds, size)}
                          />
                          <button type="button" className="icon-button" aria-label={`Add a photo to page ${i + 1}`} title="Add photo" onClick={() => setChoosing({ key: s.key, photoId: null })}>
                            <Icon name="plus" />
                          </button>
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={`Move page ${i + 1} earlier`}
                            title="Move earlier"
                            disabled={i === 0}
                            onClick={() => edit((a) => movePage(a, s.key, -1))}
                          >
                            <Icon name="up" />
                          </button>
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={`Move page ${i + 1} later`}
                            title="Move later"
                            disabled={i === album.length - 1}
                            onClick={() => edit((a) => movePage(a, s.key, 1))}
                          >
                            <Icon name="down" />
                          </button>
                          {handPlaced(s.photoIds) && (
                            <button type="button" className="icon-button" aria-label={`Reset the layout of page ${i + 1}`} title="Reset layout" onClick={() => unplace(s.photoIds)}>
                              <Icon name="reset" />
                            </button>
                          )}
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={`Remove page ${i + 1}`}
                            title="Remove page"
                            onClick={() => editWithUndo(`Page ${i + 1} removed`, (a) => removePage(a, s.key))}
                          >
                            <Icon name="trash" />
                          </button>
                        </div>
                      </div>
                      {!layouts[i].fits && (
                        <p className="error album-overflow">
                          These prints don’t fit on the page.{' '}
                          <button type="button" className="link" onClick={() => edit((a) => splitOverflow(a, fitsPage))}>
                            Move the extra prints to a new page
                          </button>
                        </p>
                      )}
                    </div>
                  )
                })}
              </li>
            ))}
          </ol>
        </section>
      )}
      <UndoToast onUndone={() => {}} />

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
                        const from = choosing.photoId ? setup.placed[choosing.photoId] : undefined
                        if (from) setSetup((st) => ({ ...st, placed: { ...st.placed, [p.id]: from } }))
                        else unplace([p.id])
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
  album: Page[],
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

function AlbumNote({ unnamed, error }: { unnamed: number; error: string }) {
  if (error) return <p className="error album-note">{error}</p>
  if (!unnamed) return null
  return (
    <p className="hint album-note album-warning">
      {unnamed} {unnamed === 1 ? 'photo has' : 'photos have'} no original file name yet. Add the same photos again on the Photos step to record them
      (nothing is duplicated).
    </p>
  )
}

const ICONS = {
  plus: 'M6 2v8M2 6h8',
  up: 'M2.5 7.5 6 4l3.5 3.5',
  down: 'M2.5 4.5 6 8l3.5-3.5',
  close: 'M3 3l6 6M9 3l-6 6',
  swap: 'M2 4h7.5M7.5 2 9.5 4 7.5 6M10 8H2.5M4.5 6 2.5 8 4.5 10',
  trash: 'M2.5 3.5h7M5 3.5V2.5h2v1M3.5 3.5l.5 6.5h4l.5-6.5',
  reset: 'M3 3.5A4 4 0 1 1 2 6M3 1v2.5h2.5',
}

function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
      <path d={ICONS[name]} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function CmInput({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    const v = Number((draft ?? '').replace(',', '.'))
    if (draft !== null && draft.trim() && Number.isFinite(v)) onChange(Math.min(MAX_PAGE_CM, Math.max(MIN_PAGE_CM, Math.round(v * 2) / 2)))
    setDraft(null)
  }
  return (
    <input
      className="field-input cm-input"
      inputMode="decimal"
      aria-label={label}
      value={draft ?? String(value)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
    />
  )
}

type StepperProps = { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void }

function NumberStepper({ label, value, min, max, step, onChange }: StepperProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v)))
  const commit = () => {
    const v = Number(draft)
    if (draft !== null && draft.trim() && Number.isFinite(v)) onChange(clamp(v))
    setDraft(null)
  }
  return (
    <span className="number-stepper">
      <button type="button" aria-label={`Fewer ${label.toLowerCase()}`} disabled={value <= min} onClick={() => onChange(clamp(value - step))}>
        −
      </button>
      <input
        className="field-input"
        inputMode="numeric"
        aria-label={label}
        value={draft ?? String(value)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
      <button type="button" aria-label={`More ${label.toLowerCase()}`} disabled={value >= max} onClick={() => onChange(clamp(value + step))}>
        +
      </button>
    </span>
  )
}

type SegmentedProps = { label: string; value: string; options: { id: string; name: string }[]; onChange: (id: string) => void }

function Segmented({ label, value, options, onChange }: SegmentedProps) {
  return (
    <span className="toggle-group" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={o.id === value} className={o.id === value ? 'is-on' : undefined} onClick={() => onChange(o.id)}>
          {o.name}
        </button>
      ))}
    </span>
  )
}
