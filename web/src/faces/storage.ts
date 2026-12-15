import { done, request } from '../library/storage.ts'
import { type FaceVector, groupNewFaces, type PersonFaces, SAME_PERSON_THRESHOLD, sum, thresholdForExpected } from './cluster.ts'
import type { AppearanceScan } from '../appearance/storage.ts'
import type { PhotoPersonRecord } from '../appearance/suggestions.ts'
import { encodeFaceCrop, FACE_CROP_VERSION, faceCropCanvas } from './crop.ts'
import { type Box, type Point, scaleFaces } from './detect.ts'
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
export type PersonRecord = { id: string; name: string; createdAt: number; hidden?: boolean }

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
    if (crop) tx.objectStore('faceCrops').put({ id, bytes: crop, version: FACE_CROP_VERSION })
  }
  meta.put(n, NEXT_FACE_NUMBER)
  tx.objectStore('faceScans').put(faces.length, photoId)
  await done(tx)
  return ids
}

type FaceCropRecord = { id: string; bytes: ArrayBuffer; version?: number }

// Redraws a crop saved before the current version from the photo's large copy, when it has one.
export async function getFaceCrop(db: IDBDatabase, faceId: string): Promise<Blob | undefined> {
  const tx = db.transaction(['faceCrops', 'faces', 'photos', 'largeImages'], 'readonly')
  const [record, face] = await Promise.all([
    request<FaceCropRecord | undefined>(tx.objectStore('faceCrops').get(faceId)),
    request<FaceRecord | undefined>(tx.objectStore('faces').get(faceId)),
  ])
  if (record?.version === FACE_CROP_VERSION) return new Blob([record.bytes], { type: 'image/jpeg' })
  if (!face) return undefined
  const [photo, large] = await Promise.all([
    request<{ thumbWidth: number } | undefined>(tx.objectStore('photos').get(face.photoId)),
    request<{ bytes: ArrayBuffer } | undefined>(tx.objectStore('largeImages').get(face.photoId)),
  ])
  if (!photo || !large) return undefined
  const bytes = await redrawCrop(large.bytes, photo.thumbWidth, face)
  if (!bytes) return undefined
  const write = db.transaction('faceCrops', 'readwrite')
  write.objectStore('faceCrops').put({ id: faceId, bytes, version: FACE_CROP_VERSION } satisfies FaceCropRecord)
  await done(write)
  return new Blob([bytes], { type: 'image/jpeg' })
}

async function redrawCrop(largeBytes: ArrayBuffer, thumbWidth: number, face: FaceRecord) {
  const bitmap = await createImageBitmap(new Blob([largeBytes], { type: 'image/jpeg' }))
  try {
    const [box] = scaleFaces([face], bitmap.width / thumbWidth)
    return await encodeFaceCrop(faceCropCanvas(), bitmap, box.box)
  } finally {
    bitmap.close()
  }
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
  const tx = db.transaction(['faces', 'people', 'meta'], 'readonly')
  const [faces, people, different] = await Promise.all([
    request<FaceRecord[]>(tx.objectStore('faces').getAll()),
    request<PersonRecord[]>(tx.objectStore('people').getAll()),
    request<string[] | undefined>(tx.objectStore('meta').get(DIFFERENT_PEOPLE)),
  ])
  const hidden = new Set(people.filter((p) => p.hidden).map((p) => p.id))
  const summaries = [...facesByPerson(faces)].filter(([id]) => !hidden.has(id)).map(([id, own]) => ({
    id,
    sum: sum(own.map((f) => f.vector)),
    count: own.length,
    photos: new Set(own.map((f) => f.photoId)),
  }))
  return likelyDuplicates(summaries, new Set(different ?? []))
}

export async function markDifferentPeople(db: IDBDatabase, a: string, b: string): Promise<void> {
  const tx = db.transaction('meta', 'readwrite')
  const meta = tx.objectStore('meta')
  const different = new Set((await request<string[] | undefined>(meta.get(DIFFERENT_PEOPLE))) ?? [])
  different.add(pairId(a, b))
  meta.put([...different], DIFFERENT_PEOPLE)
  await done(tx)
}

function facesByPerson(faces: FaceRecord[]): Map<string, FaceRecord[]> {
  const byPerson = new Map<string, FaceRecord[]>()
  for (const f of faces) if (f.personId) byPerson.set(f.personId, [...(byPerson.get(f.personId) ?? []), f])
  return byPerson
}

// Assigns every face without a person, joining existing people or forming new ones. With no
// explicit threshold, the user's head count (if set) can make grouping stricter, never looser.
export async function groupUnassignedFaces(db: IDBDatabase, threshold?: number): Promise<void> {
  const tx = db.transaction(['faces', 'people', 'meta'], 'readwrite')
  const facesStore = tx.objectStore('faces')
  const faces = await request<FaceRecord[]>(facesStore.getAll())

  const unassigned: FaceVector[] = faces.filter((f) => f.personId === null)
  if (unassigned.length === 0) return done(tx)

  const people: PersonFaces[] = [...facesByPerson(faces)].map(([id, own]) => ({ id, faces: own }))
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
  return moveFaces(db, [faceId], to)
}

// Moves faces to one person, or to a single new person when `to` is null; returns that person's id.
export async function moveFaces(db: IDBDatabase, faceIds: string[], to: string | null): Promise<string> {
  const tx = db.transaction(['faces', 'people', 'meta', 'photoPeople'], 'readwrite')
  const faces = tx.objectStore('faces')
  const people = tx.objectStore('people')
  const found = await Promise.all(faceIds.map((id) => request<FaceRecord | undefined>(faces.get(id))))
  if (found.some((f) => !f) || (to !== null && !(await request(people.getKey(to))))) {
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

  const from = new Set<string>()
  for (const face of found as FaceRecord[]) {
    if (face.personId && face.personId !== target) from.add(face.personId)
    faces.put({ ...face, personId: target })
  }
  for (const id of from) {
    if ((await request(faces.index('personId').count(id))) > 0) continue
    const presence = await request<PhotoPersonRecord[]>(tx.objectStore('photoPeople').index('personId').getAll(id))
    if (!presence.some((r) => r.source !== 'face' && r.status === 'confirmed')) people.delete(id)
  }
  await done(tx)
  return target
}

function personNumber(id: string): number {
  return Number(id.slice(1))
}

export async function setPeopleHidden(db: IDBDatabase, ids: string[], hidden: boolean): Promise<void> {
  const tx = db.transaction('people', 'readwrite')
  const store = tx.objectStore('people')
  for (const id of ids) {
    const person = await request<PersonRecord | undefined>(store.get(id))
    if (person) store.put({ ...person, hidden })
  }
  await done(tx)
}

export async function mergeAll(db: IDBDatabase, into: string, from: string[]): Promise<void> {
  for (const id of from) await mergePeople(db, into, id)
}

export type PeopleSnapshot = {
  ids: string[]
  people: PersonRecord[]
  faces: { id: string; personId: string }[]
  presence: PhotoPersonRecord[]
  different: string[]
}

export async function snapshotPeople(db: IDBDatabase, ids: string[]): Promise<PeopleSnapshot> {
  const tx = db.transaction(['people', 'faces', 'photoPeople', 'meta'], 'readonly')
  const per = await Promise.all(
    ids.map((id) =>
      Promise.all([
        request<PersonRecord | undefined>(tx.objectStore('people').get(id)),
        request<FaceRecord[]>(tx.objectStore('faces').index('personId').getAll(id)),
        request<PhotoPersonRecord[]>(tx.objectStore('photoPeople').index('personId').getAll(id)),
      ]),
    ),
  )
  const different = (await request<string[] | undefined>(tx.objectStore('meta').get(DIFFERENT_PEOPLE))) ?? []
  return {
    ids,
    people: per.flatMap(([p]) => (p ? [p] : [])),
    faces: per.flatMap(([, fs]) => fs.map((f) => ({ id: f.id, personId: f.personId as string }))),
    presence: per.flatMap(([, , rs]) => rs),
    different,
  }
}

// Puts the snapshot's people back as they were: their records, their faces, which photos they are
// in, and the answers about who is a different person. People in `created` are removed once empty.
export async function restorePeople(db: IDBDatabase, snapshot: PeopleSnapshot, created: string[] = []): Promise<void> {
  const tx = db.transaction(['people', 'faces', 'photoPeople', 'meta'], 'readwrite')
  const presence = tx.objectStore('photoPeople')
  for (const id of snapshot.ids) {
    for (const key of await request<IDBValidKey[]>(presence.index('personId').getAllKeys(id))) presence.delete(key)
  }
  for (const p of snapshot.people) tx.objectStore('people').put(p)
  const faces = tx.objectStore('faces')
  for (const { id, personId } of snapshot.faces) {
    const face = await request<FaceRecord | undefined>(faces.get(id))
    if (face) faces.put({ ...face, personId })
  }
  for (const r of snapshot.presence) presence.put(r)
  for (const id of created) {
    if ((await request(faces.index('personId').count(id))) > 0) continue
    tx.objectStore('people').delete(id)
    for (const key of await request<IDBValidKey[]>(presence.index('personId').getAllKeys(id))) presence.delete(key)
  }
  tx.objectStore('meta').put(snapshot.different, DIFFERENT_PEOPLE)
  await done(tx)
}
