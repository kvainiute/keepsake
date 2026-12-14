import { done, request } from '../library/storage.ts'
import { centroid, type FaceVector, groupNewFaces, SAME_PERSON_THRESHOLD } from './cluster.ts'
import type { PhotoPersonRecord } from '../appearance/suggestions.ts'
import type { Box, Point } from './detect.ts'

const NEXT_FACE_NUMBER = 'nextFaceNumber'
const NEXT_PERSON_NUMBER = 'nextPersonNumber'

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

export type ScannedFace = Omit<FaceRecord, 'id' | 'photoId' | 'personId'>

export type PendingScan = { photoId: string; faces: boolean; appearance: boolean }

// Photos still missing a face scan, an appearance (body and similarity) scan, or both.
export async function pendingScans(db: IDBDatabase): Promise<PendingScan[]> {
  const tx = db.transaction(['photos', 'faceScans', 'appearanceScans'], 'readonly')
  const photos = (await request(tx.objectStore('photos').getAllKeys())) as string[]
  const faced = new Set(await request(tx.objectStore('faceScans').getAllKeys()))
  const seen = new Set(await request(tx.objectStore('appearanceScans').getAllKeys()))
  return photos
    .map((photoId) => ({ photoId, faces: !faced.has(photoId), appearance: !seen.has(photoId) }))
    .filter((p) => p.faces || p.appearance)
}

export async function unscannedPhotoIds(db: IDBDatabase): Promise<string[]> {
  return (await pendingScans(db)).map((p) => p.photoId)
}

export async function saveScan(db: IDBDatabase, photoId: string, faces: ScannedFace[]): Promise<string[]> {
  const tx = db.transaction(['faces', 'faceScans', 'meta'], 'readwrite')
  const meta = tx.objectStore('meta')
  let n = (await request<number | undefined>(meta.get(NEXT_FACE_NUMBER))) ?? 1
  const ids: string[] = []
  for (const face of faces) {
    const id = `face_${n++}`
    ids.push(id)
    tx.objectStore('faces').put({ ...face, id, photoId, personId: null } satisfies FaceRecord)
  }
  meta.put(n, NEXT_FACE_NUMBER)
  tx.objectStore('faceScans').put(faces.length, photoId)
  await done(tx)
  return ids
}

export async function listFaces(db: IDBDatabase): Promise<FaceRecord[]> {
  return request<FaceRecord[]>(db.transaction('faces', 'readonly').objectStore('faces').getAll())
}

export async function listPeople(db: IDBDatabase): Promise<PersonRecord[]> {
  const people = await request<PersonRecord[]>(db.transaction('people', 'readonly').objectStore('people').getAll())
  return people.sort((a, b) => personNumber(a.id) - personNumber(b.id))
}

// Assigns every face without a person: to an existing person if it is close to their centroid,
// otherwise to new people formed among the unassigned faces.
export async function groupUnassignedFaces(db: IDBDatabase, threshold = SAME_PERSON_THRESHOLD): Promise<void> {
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
  const { assigned, newGroups } = groupNewFaces(unassigned, people, threshold)

  const meta = tx.objectStore('meta')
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
