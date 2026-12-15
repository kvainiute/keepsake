import { type ImageSignature, signatureSimilarity } from '../appearance/moments.ts'
import { takenAtMs } from '../appearance/time.ts'
import { done, listPhotos, type PhotoRecord, request } from '../library/storage.ts'
import { dot, normalize } from '../search/rank.ts'
import { listEmbeddings } from '../search/storage.ts'
import { groupDay, MAX_PARTS, placeInDay, type Visual } from './parts.ts'

// The label is the user's own text and never leaves the browser; the assistant only sees part numbers.
export type PartRecord = { id: string; position: number; label: string; skipped: boolean }
type PhotoPartRecord = { photoId: string; partId: string; order?: number }

export type DayPart = PartRecord & { photoIds: string[] }
export type Day = { parts: DayPart[]; timed: boolean }

const TIMED_KEY = 'dayPartsTimed'
const NEXT_PART_KEY = 'nextPartNumber'
const CLIP_SAME_SCENE = 0.78
const SIGNATURE_SAME_SCENE = 0.85
const CLIP_SAME_SHOT = 0.94
const SIGNATURE_SAME_SHOT = 0.96

export function cameraTime(photo: PhotoRecord): number | null {
  return photo.timeSource === 'camera' ? takenAtMs(photo.takenAt) : null
}

// CLIP vectors when most photos have them (advanced search), else the scan's colour signatures.
export async function loadVisual(db: IDBDatabase, photoCount: number): Promise<Visual | null> {
  const embeddings = await listEmbeddings(db)
  if (embeddings.length && embeddings.length >= photoCount / 2) {
    const vectors = new Map(embeddings.map((e) => [e.id, normalize(e.vector)]))
    return {
      similarity: (a, b) => {
        const va = vectors.get(a)
        const vb = vectors.get(b)
        return va && vb ? dot(va, vb) : null
      },
      sameScene: CLIP_SAME_SCENE,
      sameShot: CLIP_SAME_SHOT,
    }
  }
  const tx = db.transaction('appearanceScans', 'readonly')
  const store = tx.objectStore('appearanceScans')
  const [keys, scans] = await Promise.all([
    request(store.getAllKeys()) as Promise<string[]>,
    request(store.getAll()) as Promise<{ signature: ImageSignature }[]>,
  ])
  if (!keys.length) return null
  const signatures = new Map(keys.map((k, i) => [k, scans[i].signature]))
  return {
    similarity: (a, b) => {
      const sa = signatures.get(a)
      const sb = signatures.get(b)
      return sa && sb ? signatureSimilarity(sa, sb).color : null
    },
    sameScene: SIGNATURE_SAME_SCENE,
    sameShot: SIGNATURE_SAME_SHOT,
  }
}

async function readAll(db: IDBDatabase) {
  const tx = db.transaction(['dayParts', 'photoParts', 'meta'], 'readonly')
  const [parts, assigned, timed] = await Promise.all([
    request<PartRecord[]>(tx.objectStore('dayParts').getAll()),
    request<PhotoPartRecord[]>(tx.objectStore('photoParts').getAll()),
    request<boolean | undefined>(tx.objectStore('meta').get(TIMED_KEY)),
  ])
  return { parts: parts.sort((a, b) => a.position - b.position), assigned, timed: timed ?? false }
}

// Within a part: the order the user set, then camera time, then photos without one in library order.
function orderWithinPart(ids: string[], photos: Map<string, PhotoRecord>, orderOf: Map<string, number>): string[] {
  const num = (id: string) => Number(id.replace(/\D/g, ''))
  const time = (id: string) => {
    const p = photos.get(id)
    return p ? cameraTime(p) : null
  }
  return [...ids].sort((a, b) => {
    const oa = orderOf.get(a)
    const ob = orderOf.get(b)
    if (oa !== undefined || ob !== undefined) return (oa ?? Infinity) - (ob ?? Infinity) || num(a) - num(b)
    const ta = time(a)
    const tb = time(b)
    if (ta !== null && tb !== null) return ta - tb || num(a) - num(b)
    if (ta !== null) return -1
    if (tb !== null) return 1
    return num(a) - num(b)
  })
}

export async function loadDay(db: IDBDatabase): Promise<Day> {
  const [{ parts, assigned, timed }, photos] = await Promise.all([readAll(db), listPhotos(db)])
  const byId = new Map(photos.map((p) => [p.id, p]))
  const members = new Map<string, string[]>()
  const orderOf = new Map<string, number>()
  for (const a of assigned) {
    if (byId.has(a.photoId)) members.set(a.partId, [...(members.get(a.partId) ?? []), a.photoId])
    if (a.order !== undefined) orderOf.set(a.photoId, a.order)
  }
  return {
    parts: parts
      .map((p) => ({ ...p, photoIds: orderWithinPart(members.get(p.id) ?? [], byId, orderOf) }))
      .filter((p) => p.photoIds.length > 0),
    timed,
  }
}

async function nextPartIds(tx: IDBTransaction, count: number): Promise<string[]> {
  const meta = tx.objectStore('meta')
  const n = (await request<number | undefined>(meta.get(NEXT_PART_KEY))) ?? 1
  meta.put(n + count, NEXT_PART_KEY)
  return Array.from({ length: count }, (_, i) => `part_${n + i}`)
}

export async function regroupDay(db: IDBDatabase): Promise<Day> {
  const photos = await listPhotos(db)
  const visual = await loadVisual(db, photos.length)
  const grouped = groupDay(
    photos.map((p) => ({ id: p.id, time: cameraTime(p) })),
    visual,
  )
  const tx = db.transaction(['dayParts', 'photoParts', 'meta'], 'readwrite')
  tx.objectStore('dayParts').clear()
  tx.objectStore('photoParts').clear()
  const ids = await nextPartIds(tx, grouped.parts.length)
  grouped.parts.forEach((photoIds, i) => {
    tx.objectStore('dayParts').put({ id: ids[i], position: i, label: '', skipped: false } satisfies PartRecord)
    for (const photoId of photoIds) tx.objectStore('photoParts').put({ photoId, partId: ids[i] } satisfies PhotoPartRecord)
  })
  tx.objectStore('meta').put(grouped.timed, TIMED_KEY)
  await done(tx)
  return loadDay(db)
}

// Keeps the user's parts and edits; only photos added since are placed, and removed ones dropped.
export async function refreshDay(db: IDBDatabase): Promise<Day> {
  const [{ parts, assigned }, photos] = await Promise.all([readAll(db), listPhotos(db)])
  if (!parts.length) return regroupDay(db)
  const byId = new Map(photos.map((p) => [p.id, p]))
  const placed = new Set(assigned.map((a) => a.photoId))
  const fresh = photos.filter((p) => !placed.has(p.id))
  const gone = assigned.filter((a) => !byId.has(a.photoId))
  if (!fresh.length && !gone.length) return loadDay(db)

  const visual = fresh.length ? await loadVisual(db, photos.length) : null
  const members = parts.map((p) => assigned.filter((a) => a.partId === p.id && byId.has(a.photoId)).map((a) => a.photoId))
  const timeOf = (id: string) => {
    const p = byId.get(id)
    return p ? cameraTime(p) : null
  }
  const tx = db.transaction(['photoParts'], 'readwrite')
  const store = tx.objectStore('photoParts')
  for (const a of gone) store.delete(a.photoId)
  for (const p of fresh) {
    const i = placeInDay(p.id, cameraTime(p), members, timeOf, visual)
    if (i < 0) continue
    members[i].push(p.id)
    store.put({ photoId: p.id, partId: parts[i].id } satisfies PhotoPartRecord)
  }
  await done(tx)
  return loadDay(db)
}

async function writeParts(db: IDBDatabase, change: (parts: PartRecord[]) => PartRecord[]): Promise<void> {
  const tx = db.transaction('dayParts', 'readwrite')
  const store = tx.objectStore('dayParts')
  const parts = (await request<PartRecord[]>(store.getAll())).sort((a, b) => a.position - b.position)
  for (const [i, p] of change(parts).entries()) store.put({ ...p, position: i })
  await done(tx)
}

export function renamePart(db: IDBDatabase, partId: string, label: string): Promise<void> {
  return writeParts(db, (parts) => parts.map((p) => (p.id === partId ? { ...p, label } : p)))
}

export function setPartSkipped(db: IDBDatabase, partId: string, skipped: boolean): Promise<void> {
  return writeParts(db, (parts) => parts.map((p) => (p.id === partId ? { ...p, skipped } : p)))
}

export function movePart(db: IDBDatabase, partId: string, by: -1 | 1): Promise<void> {
  return writeParts(db, (parts) => {
    const i = parts.findIndex((p) => p.id === partId)
    const j = i + by
    if (i < 0 || j < 0 || j >= parts.length) return parts
    const out = [...parts]
    ;[out[i], out[j]] = [out[j], out[i]]
    return out
  })
}

// Puts the part at `index` in the day's order, counted before the move.
export function movePartTo(db: IDBDatabase, partId: string, index: number): Promise<void> {
  return writeParts(db, (parts) => {
    const i = parts.findIndex((p) => p.id === partId)
    if (i < 0) return parts
    const out = parts.filter((p) => p.id !== partId)
    out.splice(Math.max(0, Math.min(out.length, index > i ? index - 1 : index)), 0, parts[i])
    return out
  })
}

export async function mergeWithNext(db: IDBDatabase, partId: string): Promise<void> {
  const day = await loadDay(db)
  const i = day.parts.findIndex((p) => p.id === partId)
  const next = day.parts[i + 1]
  if (i < 0 || !next) return
  const tx = db.transaction(['dayParts', 'photoParts'], 'readwrite')
  for (const photoId of next.photoIds) tx.objectStore('photoParts').put({ photoId, partId } satisfies PhotoPartRecord)
  tx.objectStore('dayParts').delete(next.id)
  await done(tx)
}

// The photo and everything after it in the part move to a new part right after it.
export async function splitPartAt(db: IDBDatabase, photoId: string): Promise<void> {
  const day = await loadDay(db)
  const i = day.parts.findIndex((p) => p.photoIds.includes(photoId))
  if (i < 0 || day.parts.length >= MAX_PARTS) return
  const part = day.parts[i]
  const at = part.photoIds.indexOf(photoId)
  if (at <= 0) return
  const tx = db.transaction(['dayParts', 'photoParts', 'meta'], 'readwrite')
  const [id] = await nextPartIds(tx, 1)
  const parts = tx.objectStore('dayParts')
  day.parts.forEach((p, j) => parts.put({ id: p.id, label: p.label, skipped: p.skipped, position: j < i + 1 ? j : j + 1 }))
  parts.put({ id, position: i + 1, label: '', skipped: part.skipped } satisfies PartRecord)
  for (const moved of part.photoIds.slice(at)) tx.objectStore('photoParts').put({ photoId: moved, partId: id } satisfies PhotoPartRecord)
  await done(tx)
}

async function reassign(db: IDBDatabase, day: Day, moves: Map<string, string>, created?: PartRecord[]): Promise<void> {
  const tx = db.transaction(['dayParts', 'photoParts'], 'readwrite')
  const parts = tx.objectStore('dayParts')
  if (created) {
    const all = [...day.parts.map(({ id, label, skipped, position }) => ({ id, label, skipped, position })), ...created]
    all.sort((a, b) => a.position - b.position).forEach((p, i) => parts.put({ ...p, position: i }))
  }
  for (const [photoId, partId] of moves) tx.objectStore('photoParts').put({ photoId, partId } satisfies PhotoPartRecord)
  for (const part of day.parts) {
    if (part.photoIds.every((id) => moves.has(id) && moves.get(id) !== part.id)) parts.delete(part.id)
  }
  await done(tx)
}

export async function movePhotosToPart(db: IDBDatabase, photoIds: string[], partId: string): Promise<void> {
  const day = await loadDay(db)
  if (!day.parts.some((p) => p.id === partId)) return
  await reassign(db, day, new Map(photoIds.map((id) => [id, partId])))
}

// Puts the photos, in their day order, into the part right before `beforeId` (or at its end) and
// fixes the order of every photo in that part.
export async function placePhotos(db: IDBDatabase, photoIds: string[], partId: string, beforeId: string | null): Promise<void> {
  const day = await loadDay(db)
  const target = day.parts.find((p) => p.id === partId)
  if (!target) return
  const moving = new Set(photoIds)
  const inOrder = day.parts.flatMap((p) => p.photoIds).filter((id) => moving.has(id))
  const rest = target.photoIds.filter((id) => !moving.has(id))
  const at = beforeId && !moving.has(beforeId) ? rest.indexOf(beforeId) : -1
  const ordered = at < 0 ? [...rest, ...inOrder] : [...rest.slice(0, at), ...inOrder, ...rest.slice(at)]
  const tx = db.transaction(['dayParts', 'photoParts'], 'readwrite')
  ordered.forEach((photoId, order) => tx.objectStore('photoParts').put({ photoId, partId, order } satisfies PhotoPartRecord))
  for (const part of day.parts) {
    if (part.id !== partId && part.photoIds.every((id) => moving.has(id))) tx.objectStore('dayParts').delete(part.id)
  }
  await done(tx)
}

export const movePhotoToPart = (db: IDBDatabase, photoId: string, partId: string) => movePhotosToPart(db, [photoId], partId)

// The new part goes right after the part that holds the earliest of the photos.
export async function newPartFrom(db: IDBDatabase, photoIds: string[], label = ''): Promise<string | null> {
  const day = await loadDay(db)
  const chosen = new Set(photoIds)
  const after = day.parts.findIndex((p) => p.photoIds.some((id) => chosen.has(id)))
  if (after < 0 || day.parts.length >= MAX_PARTS) return null
  const tx = db.transaction('meta', 'readwrite')
  const [id] = await nextPartIds(tx, 1)
  await done(tx)
  const part: PartRecord = { id, label, skipped: day.parts[after].skipped, position: day.parts[after].position + 0.5 }
  await reassign(db, day, new Map(photoIds.map((p) => [p, id])), [part])
  return id
}

export type DayIndex = { parts: DayPart[]; number: Map<string, number>; rank: Map<string, number>; skipped: Set<string> }

// Numbers the parts the album uses from 1, and ranks every photo in them in day order.
export async function dayIndex(db: IDBDatabase): Promise<DayIndex> {
  const day = await refreshDay(db)
  const parts = day.parts.filter((p) => !p.skipped)
  const number = new Map<string, number>()
  const rank = new Map<string, number>()
  parts.forEach((p, i) => {
    for (const id of p.photoIds) {
      number.set(id, i + 1)
      rank.set(id, rank.size)
    }
  })
  return { parts, number, rank, skipped: new Set(day.parts.filter((p) => p.skipped).flatMap((p) => p.photoIds)) }
}
