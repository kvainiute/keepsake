import type { Box } from '../faces/detect.ts'
import type { FaceRecord, PersonRecord } from '../faces/storage.ts'
import { done, type PhotoRecord, request } from '../library/storage.ts'
import { linkFacesToBodies } from './link.ts'
import { groupMoments, type ImageSignature, type MomentPhoto, signatureSimilarity } from './moments.ts'
import { matchOutfits, type OutfitExample, type UnknownBody } from './outfit.ts'
import { type Detection, type Placed, proposeFromMoments } from './propagate.ts'
import { newSuggestions, pairKey, type PhotoPersonRecord, syncFaceRecords } from './suggestions.ts'
import { takenAtMs } from './time.ts'

const NEXT_BODY_NUMBER = 'nextBodyNumber'

export type BodyRecord = {
  id: string
  photoId: string
  box: Box
  score: number
  vector: Float32Array
  faceId: string | null
}

export type ScannedBody = Omit<BodyRecord, 'id' | 'photoId' | 'faceId'>
// `bodies` is null until the photo is scanned for outfits (faces-only mode skips that).
export type AppearanceScan = { signature: ImageSignature; bodies: number | null }

export async function saveSignature(db: IDBDatabase, photoId: string, signature: ImageSignature): Promise<void> {
  const tx = db.transaction('appearanceScans', 'readwrite')
  const store = tx.objectStore('appearanceScans')
  const existing = await request<AppearanceScan | undefined>(store.get(photoId))
  store.put({ signature, bodies: existing?.bodies ?? null } satisfies AppearanceScan, photoId)
  await done(tx)
}

// Needs the photo's signature saved first.
export async function saveBodies(db: IDBDatabase, photoId: string, bodies: ScannedBody[]): Promise<string[]> {
  const tx = db.transaction(['faces', 'bodies', 'appearanceScans', 'meta'], 'readwrite')
  const scans = tx.objectStore('appearanceScans')
  const scan = await request<AppearanceScan | undefined>(scans.get(photoId))
  if (!scan) {
    tx.abort()
    throw new Error('No signature for this photo')
  }
  const faces = await request<FaceRecord[]>(tx.objectStore('faces').index('photoId').getAll(photoId))
  const meta = tx.objectStore('meta')
  let n = (await request<number | undefined>(meta.get(NEXT_BODY_NUMBER))) ?? 1
  const records = bodies.map((b) => ({ ...b, id: `body_${n++}`, photoId, faceId: null }) as BodyRecord)
  const links = linkFacesToBodies(faces, records)
  for (const r of records) tx.objectStore('bodies').put({ ...r, faceId: links.get(r.id) ?? null })
  meta.put(n, NEXT_BODY_NUMBER)
  scans.put({ ...scan, bodies: bodies.length } satisfies AppearanceScan, photoId)
  await done(tx)
  return records.map((r) => r.id)
}

export async function listBodies(db: IDBDatabase): Promise<BodyRecord[]> {
  return request<BodyRecord[]>(db.transaction('bodies', 'readonly').objectStore('bodies').getAll())
}

export async function listPhotoPeople(db: IDBDatabase): Promise<PhotoPersonRecord[]> {
  return request<PhotoPersonRecord[]>(db.transaction('photoPeople', 'readonly').objectStore('photoPeople').getAll())
}

// Yes to a suggestion, or adding someone by hand.
export async function confirmPresence(db: IDBDatabase, photoId: string, personId: string): Promise<void> {
  const tx = db.transaction(['photoPeople', 'people'], 'readwrite')
  if (!(await request(tx.objectStore('people').getKey(personId)))) {
    tx.abort()
    throw new Error('Unknown person')
  }
  const store = tx.objectStore('photoPeople')
  const existing = await request<PhotoPersonRecord | undefined>(store.get([photoId, personId]))
  const now = Date.now()
  store.put(
    existing && existing.status === 'suggested'
      ? { ...existing, status: 'confirmed', updatedAt: now }
      : { photoId, personId, source: 'manual', status: 'confirmed', score: 1, updatedAt: now },
  )
  await done(tx)
}

// No to a suggestion, or removing someone from a photo. The pair is never suggested again.
export async function rejectPresence(db: IDBDatabase, photoId: string, personId: string): Promise<void> {
  const tx = db.transaction('photoPeople', 'readwrite')
  const store = tx.objectStore('photoPeople')
  const existing = await request<PhotoPersonRecord | undefined>(store.get([photoId, personId]))
  if (existing) store.put({ ...existing, status: 'rejected', updatedAt: Date.now() })
  await done(tx)
}

// Brings photo↔person records in line with faces, then adds outfit and same-moment suggestions.
// Returns how many new suggestions were made.
export async function refreshSuggestions(db: IDBDatabase): Promise<number> {
  const stores = ['photos', 'faces', 'people', 'bodies', 'appearanceScans', 'photoPeople']
  const tx = db.transaction(stores, 'readwrite')
  const all = <T>(name: string) => request<T[]>(tx.objectStore(name).getAll())
  const [photos, faces, people, bodies, records, scanKeys, scans] = await Promise.all([
    all<PhotoRecord>('photos'),
    all<FaceRecord>('faces'),
    all<PersonRecord>('people'),
    all<BodyRecord>('bodies'),
    all<PhotoPersonRecord>('photoPeople'),
    request(tx.objectStore('appearanceScans').getAllKeys()) as Promise<string[]>,
    all<AppearanceScan>('appearanceScans'),
  ])
  const store = tx.objectStore('photoPeople')

  const sync = syncFaceRecords(records, faces, new Set(people.map((p) => p.id)))
  const current = new Map(records.map((r) => [pairKey(r.photoId, r.personId), r]))
  for (const r of sync.remove) {
    store.delete([r.photoId, r.personId])
    current.delete(pairKey(r.photoId, r.personId))
  }
  for (const r of sync.put) {
    store.put(r)
    current.set(pairKey(r.photoId, r.personId), r)
  }

  const photoById = new Map(photos.map((p) => [p.id, p]))
  const faceById = new Map(faces.map((f) => [f.id, f]))
  const confirmed = [...current.values()].filter((r) => r.status === 'confirmed')
  const bodyOwner = new Map<string, string>()
  for (const b of bodies) {
    const owner = b.faceId ? faceById.get(b.faceId)?.personId : null
    if (owner) bodyOwner.set(b.id, owner)
  }
  for (const r of confirmed) if (r.bodyId) bodyOwner.set(r.bodyId, r.personId)

  const time = (photoId: string) => takenAtMs(photoById.get(photoId)?.takenAt ?? '')
  const examples: OutfitExample[] = []
  const unknown: UnknownBody[] = []
  for (const b of bodies) {
    if (!photoById.has(b.photoId)) continue
    const owner = bodyOwner.get(b.id)
    if (!owner) unknown.push({ id: b.id, photoId: b.photoId, time: time(b.photoId), vector: b.vector })
    else if (current.get(pairKey(b.photoId, owner))?.status !== 'rejected') {
      examples.push({ personId: owner, time: time(b.photoId), vector: b.vector })
    }
  }
  const outfit = newSuggestions([...current.values()], matchOutfits(unknown, examples), 'outfit')
  for (const r of outfit) current.set(pairKey(r.photoId, r.personId), r)

  const signatures = new Map(scanKeys.map((id, i) => [id, scans[i].signature]))
  const momentPhotos: MomentPhoto[] = [...signatures]
    .filter(([id]) => photoById.has(id))
    .map(([id, signature]) => ({ id, time: time(id), signature }))
  const faceBox = new Map(faces.filter((f) => f.personId).map((f) => [pairKey(f.photoId, f.personId ?? ''), f.box]))
  const bodyById = new Map(bodies.map((b) => [b.id, b]))
  const placed = new Map<string, Placed[]>()
  for (const r of confirmed) {
    const face = { box: faceBox.get(pairKey(r.photoId, r.personId)) }
    const body = r.bodyId ? bodyById.get(r.bodyId) : undefined
    placed.set(r.photoId, [...(placed.get(r.photoId) ?? []), { personId: r.personId, box: face?.box ?? body?.box ?? null }])
  }
  const detections = new Map<string, Detection[]>()
  const addDetection = (photoId: string, d: Detection) => detections.set(photoId, [...(detections.get(photoId) ?? []), d])
  for (const f of faces) addDetection(f.photoId, { box: f.box, claimedBy: f.personId })
  for (const b of bodies) addDetection(b.photoId, { box: b.box, claimedBy: bodyOwner.get(b.id) ?? null, bodyId: b.id })
  const similar = proposeFromMoments(groupMoments(momentPhotos), {
    confirmed: placed,
    detections,
    sizes: new Map(photos.map((p) => [p.id, { width: p.thumbWidth, height: p.thumbHeight }])),
    similarity: (a, b) => {
      const sa = signatures.get(a)
      const sb = signatures.get(b)
      return sa && sb ? signatureSimilarity(sa, sb).hash : 0
    },
  })
  const fromMoments = newSuggestions([...current.values()], similar, 'similar')

  for (const r of [...outfit, ...fromMoments]) store.put(r)
  await done(tx)
  return outfit.length + fromMoments.length
}
