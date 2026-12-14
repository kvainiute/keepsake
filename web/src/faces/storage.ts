import { done, request } from '../library/storage.ts'
import { centroid, type FaceVector, groupNewFaces, SAME_PERSON_THRESHOLD, thresholdForExpected } from './cluster.ts'
import type { AppearanceScan } from '../appearance/storage.ts'
import type { PhotoPersonRecord } from '../appearance/suggestions.ts'
import type { Box, Point } from './detect.ts'
import { type DuplicatePair, likelyDuplicates, pairId } from './duplicates.ts'
import type { ScanParts } from './protocol.ts'

const NEXT_FACE_NUMBER = 'nextFaceNumber'
const NEXT_PERSON_NUMBER = 'nextPersonNumber'
const EXPECTED_PEOPLE = 'expectedPeople'
const DIFFERENT_PEOPLE = 'differentPeople'
const SCAN_MODE = 'scanMode'

export type FaceRecord = {
  id: string
  photoId: string
  box: Box
  landmarks: Point[]
  score: number
  vector: Float32Array
  personId: string | null
}

// `name` is typed by the user and stays in this browser; everything else refers to people as P<n>.
export type PersonRecord = { id: string; name: string; createdAt: number }

// `crop` is a small JPEG of the face for display, cut from the larger scan copy.
export type ScannedFace = Omit<FaceRecord, 'id' | 'photoId' | 'personId'> & { crop?: ArrayBuffer }

// 'faces' finds people by face only; 'outfits' also detects bodies and matches clothes, which is
// far slower (on a laptop GPU roughly 0.1 s vs 2 s a photo).
export type ScanMode = 'faces' | 'outfits'

export type PendingScan = { photoId: string } & ScanParts

export async function getScanMode(db: IDBDatabase): Promise<ScanMode | null> {
  return (await request<ScanMode | undefined>(db.transaction('meta', 'readonly').objectStore('meta').get(SCAN_MODE))) ?? null
}

export async function setScanMode(db: IDBDatabase, mode: ScanMode): Promise<void> {
  const tx = db.transaction('meta', 'readwrite')
  tx.objectStore('meta').put(mode, SCAN_MODE)
  await done(tx)
}

// What each photo still needs under `mode`. The image signature is cheap and always taken.
export async function pendingScans(db: IDBDatabase, mode: ScanMode = 'faces'): Promise<PendingScan[]> {
  const tx = db.transaction(['photos', 'faceScans', 'appearanceScans'], 'readonly')
  const photos = (await request(tx.objectStore('photos').getAllKeys())) as string[]
  const faced = new Set(await request(tx.objectStore('faceScans').getAllKeys()))
  const scans = tx.objectStore('appearanceScans')
  const keys = (await request(scans.getAllKeys())) as string[]
  const values = await request<AppearanceScan[]>(scans.getAll())
  const scanned = new Map(keys.map((k, i) => [k, values[i]]))
  return photos
    .map((photoId) => {
      const scan = scanned.get(photoId)
      return {
        photoId,
        faces: !faced.has(photoId),
        signature: !scan,
        bodies: mode === 'outfits' && (scan?.bodies ?? null) === null,
      }
    })
    .filter((p) => p.faces || p.signature || p.bodies)
}

export async function unscannedPhotoIds(db: IDBDatabase, mode: ScanMode = 'faces'): Promise<string[]> {
  return (await pendingScans(db, mode)).map((p) => p.photoId)
}

export async function saveScan(db: IDBDatabase, photoId: string, faces: ScannedFace[]): Promise<string[]> {
  const tx = db.transaction(['faces', 'faceCrops', 'faceScans', 'meta'], 'readwrite')
  const meta = tx.objectStore('meta')
  let n = (await request<number | undefined>(meta.get(NEXT_FACE_NUMBER))) ?? 1
  const ids: string[] = []
  for (const { crop, ...face } of faces) {
    const id = `face_${n++}`
    ids.push(id)
    tx.objectStore('faces').put({ ...face, id, photoId, personId: null } satisfies FaceRecord)
    if (crop) tx.objectStore('faceCrops').put({ id, bytes: crop })
  }
  meta.put(n, NEXT_FACE_NUMBER)
  tx.objectStore('faceScans').put(faces.length, photoId)
  await done(tx)
  return ids
}

export async function getFaceCrop(db: IDBDatabase, faceId: string): Promise<Blob | undefined> {
  const record = await request<{ bytes: ArrayBuffer } | undefined>(
    db.transaction('faceCrops', 'readonly').objectStore('faceCrops').get(faceId),
  )
  return record && new Blob([record.bytes], { type: 'image/jpeg' })
}

export async function listFaces(db: IDBDatabase): Promise<FaceRecord[]> {
  return request<FaceRecord[]>(db.transaction('faces', 'readonly').objectStore('faces').getAll())
}

export async function listPeople(db: IDBDatabase): Promise<PersonRecord[]> {
  const people = await request<PersonRecord[]>(db.transaction('people', 'readonly').objectStore('people').getAll())
  return people.sort((a, b) => personNumber(a.id) - personNumber(b.id))
}

export async function getExpectedPeople(db: IDBDatabase): Promise<number | null> {
  return (await request<number | undefined>(db.transaction('meta', 'readonly').objectStore('meta').get(EXPECTED_PEOPLE))) ?? null
}

export async function setExpectedPeople(db: IDBDatabase, count: number | null): Promise<void> {
  const tx = db.transaction('meta', 'readwrite')
  if (count && count > 0) tx.objectStore('meta').put(Math.round(count), EXPECTED_PEOPLE)
  else tx.objectStore('meta').delete(EXPECTED_PEOPLE)
  await done(tx)
}

export async function duplicateSuggestions(db: IDBDatabase): Promise<DuplicatePair[]> {
  const tx = db.transaction(['faces', 'meta'], 'readonly')
  const [faces, different] = await Promise.all([
    request<FaceRecord[]>(tx.objectStore('faces').getAll()),
    request<string[] | undefined>(tx.objectStore('meta').get(DIFFERENT_PEOPLE)),
  ])
  const byPerson = new Map<string, Float32Array[]>()
  for (const f of faces) if (f.personId) byPerson.set(f.personId, [...(byPerson.get(f.personId) ?? []), f.vector])
  const people = [...byPerson].map(([id, vectors]) => ({ id, centroid: centroid(vectors) }))
  return likelyDuplicates(people, new Set(different ?? []))
}

export async function markDifferentPeople(db: IDBDatabase, a: string, b: string): Promise<void> {
  const tx = db.transaction('meta', 'readwrite')
  const meta = tx.objectStore('meta')
  const different = new Set((await request<string[] | undefined>(meta.get(DIFFERENT_PEOPLE))) ?? [])
  different.add(pairId(a, b))
  meta.put([...different], DIFFERENT_PEOPLE)
  await done(tx)
}

// Assigns every face without a person: to an existing person if it is close to their centroid,
// otherwise to new people formed among the unassigned faces. With no explicit threshold, the
// user's expected head count (if set) can loosen it so grouping doesn't overshoot that count.
export async function groupUnassignedFaces(db: IDBDatabase, threshold?: number): Promise<void> {
  const tx = db.transaction(['faces', 'people', 'meta'], 'readwrite')
  const facesStore = tx.objectStore('faces')
  const faces = await request<FaceRecord[]>(facesStore.getAll())

  const byPerson = new Map<string, Float32Array[]>()
  const unassigned: FaceVector[] = []
  for (const f of faces) {
    if (f.personId === null) unassigned.push(f)
    else byPerson.set(f.personId, [...(byPerson.get(f.personId) ?? []), f.vector])
  }
  if (unassigned.length === 0) return done(tx)

  const people = [...byPerson].map(([id, vectors]) => ({ id, centroid: centroid(vectors) }))
  const meta = tx.objectStore('meta')
  const expected = await request<number | undefined>(meta.get(EXPECTED_PEOPLE))
  const t = threshold ?? (expected ? thresholdForExpected(unassigned, people, expected) : SAME_PERSON_THRESHOLD)
  const { assigned, newGroups } = groupNewFaces(unassigned, people, t)

  let n = (await request<number | undefined>(meta.get(NEXT_PERSON_NUMBER))) ?? 1
  for (const group of newGroups) {
    const id = `P${n++}`
    tx.objectStore('people').put({ id, name: '', createdAt: Date.now() } satisfies PersonRecord)
    for (const faceId of group) assigned.set(faceId, id)
  }
  meta.put(n, NEXT_PERSON_NUMBER)

  for (const f of faces) {
    const personId = assigned.get(f.id)
    if (personId) facesStore.put({ ...f, personId })
  }
  await done(tx)
}

export async function renamePerson(db: IDBDatabase, id: string, name: string): Promise<void> {
  const tx = db.transaction('people', 'readwrite')
  const store = tx.objectStore('people')
  const person = await request<PersonRecord | undefined>(store.get(id))
  if (person) store.put({ ...person, name: name.trim() })
  await done(tx)
}

// Moves all of `from`'s faces to `into`. `into` keeps its name, or takes `from`'s if it has none.
export async function mergePeople(db: IDBDatabase, into: string, from: string): Promise<void> {
  if (into === from) return
  const tx = db.transaction(['faces', 'people', 'photoPeople'], 'readwrite')
  const people = tx.objectStore('people')
  const [target, source] = await Promise.all([
    request<PersonRecord | undefined>(people.get(into)),
    request<PersonRecord | undefined>(people.get(from)),
  ])
  if (!target || !source) {
    tx.abort()
    throw new Error('Unknown person')
  }
  if (!target.name && source.name) people.put({ ...target, name: source.name })
  people.delete(from)
  const faces = tx.objectStore('faces')
  for (const f of await request<FaceRecord[]>(faces.index('personId').getAll(from))) {
    faces.put({ ...f, personId: into })
  }
  const presence = tx.objectStore('photoPeople')
  for (const r of await request<PhotoPersonRecord[]>(presence.index('personId').getAll(from))) {
    presence.delete([r.photoId, from])
    const kept = await request<PhotoPersonRecord | undefined>(presence.get([r.photoId, into]))
    if (!kept || (kept.status === 'suggested' && r.status !== 'suggested')) presence.put({ ...r, personId: into })
  }
  await done(tx)
}

// Moves one face to another person, or to a new person when `to` is null. Returns the person id.
export async function moveFace(db: IDBDatabase, faceId: string, to: string | null): Promise<string> {
  const tx = db.transaction(['faces', 'people', 'meta', 'photoPeople'], 'readwrite')
  const faces = tx.objectStore('faces')
  const people = tx.objectStore('people')
  const face = await request<FaceRecord | undefined>(faces.get(faceId))
  if (!face || (to !== null && !(await request(people.getKey(to))))) {
    tx.abort()
    throw new Error('Unknown face or person')
  }

  let target = to
  if (target === null) {
    const meta = tx.objectStore('meta')
    const n = (await request<number | undefined>(meta.get(NEXT_PERSON_NUMBER))) ?? 1
    meta.put(n + 1, NEXT_PERSON_NUMBER)
    target = `P${n}`
    people.put({ id: target, name: '', createdAt: Date.now() } satisfies PersonRecord)
  }

  const from = face.personId
  faces.put({ ...face, personId: target })
  if (from && from !== target && (await request(faces.index('personId').count(from))) === 0) {
    const presence = await request<PhotoPersonRecord[]>(tx.objectStore('photoPeople').index('personId').getAll(from))
    if (!presence.some((r) => r.source !== 'face' && r.status === 'confirmed')) people.delete(from)
  }
  await done(tx)
  return target
}

function personNumber(id: string): number {
  return Number(id.slice(1))
}
