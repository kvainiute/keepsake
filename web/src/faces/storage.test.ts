import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { addPhoto, clearLibrary, openLibrary } from '../library/storage.ts'
import {
  type FaceRecord,
  groupUnassignedFaces,
  listFaces,
  listPeople,
  mergePeople,
  moveFace,
  renamePerson,
  duplicateSuggestions,
  getExpectedPeople,
  getFaceCrop,
  mergeAll,
  moveFaces,
  restorePeople,
  setPeopleHidden,
  snapshotPeople,
  markDifferentPeople,
  pendingScans,
  setExpectedPeople,
  type ScannedFace,
  saveScan,
  unscannedPhotoIds,
} from './storage.ts'
import { largestFace } from '../thumbs.ts'
import { likelyDuplicates, pairId } from './duplicates.ts'
import { noisyCopy, randomUnit, rng } from './vectors.test-helpers.ts'

let dbName: string
let n = 0
beforeEach(() => {
  dbName = `test-faces-${++n}`
})

const rand = rng(42)
const alice = randomUnit(rand)
const bob = randomUnit(rand)

function face(base: Float32Array): ScannedFace {
  return {
    box: { x: 10, y: 10, w: 40, h: 40 },
    landmarks: [[20, 20], [40, 20], [30, 30], [22, 40], [38, 40]],
    score: 0.95,
    vector: noisyCopy(base, 0.05, rand),
  }
}

async function libraryWithPhotos(count: number) {
  const db = await openLibrary(dbName)
  for (let i = 0; i < count; i++) {
    await addPhoto(db, {
      contentHash: `hash-${i}`,
      takenAt: `2024-06-0${i + 1}T10:00:00`,
      timeSource: 'camera',
      width: 4000,
      height: 3000,
      thumb: new Uint8Array([0xff, 0xd8, i, 0xff, 0xd9]).buffer,
      thumbWidth: 512,
      thumbHeight: 384,
    })
  }
  return db
}

const byId = (faces: FaceRecord[]) => new Map(faces.map((f) => [f.id, f]))

describe('face storage', () => {
  it('keeps each face crop apart from the face record until the library is cleared', async () => {
    const db = await libraryWithPhotos(1)
    const [id, plain] = await saveScan(db, 'photo_1', [{ ...face(alice), crop: new Uint8Array([7, 7, 7]).buffer }, face(bob)])

    expect((await getFaceCrop(db, id))?.size).toBe(3)
    await new Promise((resolve) => {
      const tx = db.transaction('faceCrops', 'readwrite')
      tx.objectStore('faceCrops').put({ id, bytes: new Uint8Array([1]).buffer })
      tx.oncomplete = resolve
    })
    expect(await getFaceCrop(db, id)).toBeUndefined()
    expect(await getFaceCrop(db, plain)).toBeUndefined()
    expect((await listFaces(db)).every((f) => !('crop' in f))).toBe(true)
    await clearLibrary(db)
    expect(await getFaceCrop(db, id)).toBeUndefined()
    db.close()
  })

  it('picks the largest face to show a person', () => {
    const small = { ...face(alice), id: 'a', photoId: 'p', personId: 'P1' }
    const big = { ...small, id: 'b', box: { x: 0, y: 0, w: 80, h: 90 } }
    expect(largestFace([small, big, small])?.id).toBe('b')
    expect(largestFace([])).toBeUndefined()
  })

  it('tracks which photos were scanned, including ones with no faces', async () => {
    const db = await libraryWithPhotos(3)
    expect(await unscannedPhotoIds(db)).toEqual(['photo_1', 'photo_2', 'photo_3'])
    expect(await saveScan(db, 'photo_1', [face(alice), face(bob)])).toEqual(['face_1', 'face_2'])
    await saveScan(db, 'photo_2', [])
    expect(await pendingScans(db)).toEqual([
      { photoId: 'photo_1', faces: false, signature: true, bodies: false },
      { photoId: 'photo_2', faces: false, signature: true, bodies: false },
      { photoId: 'photo_3', faces: true, signature: true, bodies: false },
    ])
    expect((await pendingScans(db, 'outfits')).map((p) => p.bodies)).toEqual([true, true, true])
    const stored = await listFaces(db)
    expect(stored.map((f) => [f.id, f.photoId, f.personId])).toEqual([
      ['face_1', 'photo_1', null],
      ['face_2', 'photo_1', null],
    ])
    expect(stored[0].vector).toBeInstanceOf(Float32Array)
  })

  it('groups faces into pseudonymous people and keeps them stable on the next scan', async () => {
    const db = await libraryWithPhotos(3)
    await saveScan(db, 'photo_1', [face(alice), face(bob)])
    await saveScan(db, 'photo_2', [face(alice), face(bob)])
    await groupUnassignedFaces(db)

    let people = await listPeople(db)
    expect(people.map((p) => p.id)).toEqual(['P1', 'P2'])
    let faces = byId(await listFaces(db))
    const aliceId = faces.get('face_1')!.personId!
    expect(faces.get('face_3')!.personId).toBe(aliceId)
    expect(faces.get('face_4')!.personId).toBe(faces.get('face_2')!.personId)
    expect(aliceId).not.toBe(faces.get('face_2')!.personId)

    await renamePerson(db, aliceId, '  Ada  ')
    await saveScan(db, 'photo_3', [face(alice), face(randomUnit(rand))])
    await groupUnassignedFaces(db)

    people = await listPeople(db)
    expect(people.map((p) => p.id)).toEqual(['P1', 'P2', 'P3'])
    expect(people.find((p) => p.id === aliceId)!.name).toBe('Ada')
    faces = byId(await listFaces(db))
    expect(faces.get('face_5')!.personId).toBe(aliceId)
    expect(faces.get('face_6')!.personId).toBe('P3')
  })

  it('merges two people, keeping a name', async () => {
    const db = await libraryWithPhotos(1)
    await saveScan(db, 'photo_1', [face(alice), face(bob)])
    await groupUnassignedFaces(db)
    await renamePerson(db, 'P2', 'Bo')
    await mergePeople(db, 'P1', 'P2')

    expect(await listPeople(db)).toEqual([expect.objectContaining({ id: 'P1', name: 'Bo' })])
    expect((await listFaces(db)).map((f) => f.personId)).toEqual(['P1', 'P1'])
    await expect(mergePeople(db, 'P1', 'P9')).rejects.toThrow()
  })

  it('moves a face to another or a new person and drops people left empty', async () => {
    const db = await libraryWithPhotos(2)
    await saveScan(db, 'photo_1', [face(alice), face(bob)])
    await saveScan(db, 'photo_2', [face(alice)])
    await groupUnassignedFaces(db)
    const before = byId(await listFaces(db))
    const aliceId = before.get('face_1')!.personId!
    const bobId = before.get('face_2')!.personId!

    expect(await moveFace(db, 'face_3', null)).toBe('P3')
    expect(await moveFace(db, 'face_2', aliceId)).toBe(aliceId)
    expect((await listPeople(db)).map((p) => p.id)).toEqual([aliceId, 'P3'].sort())
    expect(byId(await listFaces(db)).get('face_2')!.personId).toBe(aliceId)
    expect(bobId).not.toBe(aliceId)

    // A moved face is not pulled back by later grouping.
    await groupUnassignedFaces(db)
    expect(byId(await listFaces(db)).get('face_3')!.personId).toBe('P3')
    await expect(moveFace(db, 'face_1', 'P99')).rejects.toThrow()
  })

  it('clearing the library removes faces and people but never reuses their ids', async () => {
    const db = await libraryWithPhotos(1)
    await saveScan(db, 'photo_1', [face(alice)])
    await groupUnassignedFaces(db)
    await clearLibrary(db)
    expect(await listFaces(db)).toEqual([])
    expect(await listPeople(db)).toEqual([])

    const { id } = await addPhoto(db, {
      contentHash: 'again',
      takenAt: '2024-07-01T10:00:00',
      timeSource: 'camera',
      width: 1,
      height: 1,
      thumb: new Uint8Array([1]).buffer,
      thumbWidth: 1,
      thumbHeight: 1,
    })
    expect(await unscannedPhotoIds(db)).toEqual([id])
    expect(await saveScan(db, id, [face(alice)])).toEqual(['face_2'])
    await groupUnassignedFaces(db)
    expect((await listPeople(db)).map((p) => p.id)).toEqual(['P2'])
  })

  it('never merges people to reach the user’s head count', async () => {
    const crowd = (seed: number) => {
      const r = rng(seed)
      return Array.from({ length: 6 }, () => randomUnit(r)).flatMap((base) =>
        Array.from({ length: 10 }, () => ({ ...face(base), vector: noisyCopy(base, 0.12, r) })),
      )
    }
    const plain = await libraryWithPhotos(1)
    await saveScan(plain, 'photo_1', crowd(31))
    await groupUnassignedFaces(plain)
    const uncounted = (await listPeople(plain)).length
    expect(uncounted).toBeGreaterThan(6)

    dbName += '-counted'
    const counted = await libraryWithPhotos(1)
    expect(await getExpectedPeople(counted)).toBeNull()
    await setExpectedPeople(counted, 6)
    expect(await getExpectedPeople(counted)).toBe(6)
    await saveScan(counted, 'photo_1', crowd(31))
    await groupUnassignedFaces(counted)
    expect((await listPeople(counted)).length).toBe(uncounted)
    await setExpectedPeople(counted, null)
    expect(await getExpectedPeople(counted)).toBeNull()
  })

  it('suggests likely duplicate people until told they differ', async () => {
    const db = await libraryWithPhotos(2)
    const [a1, b1] = await saveScan(db, 'photo_1', [face(alice), face(bob)])
    const [a2] = await saveScan(db, 'photo_2', [face(alice)])
    await groupUnassignedFaces(db, 0.999)
    expect(await listPeople(db)).toHaveLength(3)
    const personOf = new Map((await listFaces(db)).map((f) => [f.id, f.personId]))
    const pairs = await duplicateSuggestions(db)
    expect(pairs.map((p) => [p.a, p.b].sort())).toEqual([[personOf.get(a1), personOf.get(a2)].sort()])
    expect(pairs.flatMap((p) => [p.a, p.b])).not.toContain(personOf.get(b1))
    await markDifferentPeople(db, pairs[0].b, pairs[0].a)
    expect(await duplicateSuggestions(db)).toEqual([])
  })

  it('asks about each person’s closest match only, then the next after an answer', () => {
    const r = rng(7)
    const base = randomUnit(r)
    const person = (id: string, v: Float32Array, photo = id) => ({ id, sum: v, count: 1, photos: new Set([photo]) })
    const people = ['P1', 'P2', 'P3'].map((id) => person(id, noisyCopy(base, 0.02, r)))
    const first = likelyDuplicates(people, new Set())
    expect(first).toHaveLength(1)
    const next = likelyDuplicates(people, new Set([pairId(first[0].a, first[0].b)]))
    expect(next).toHaveLength(1)
    expect(next[0]).not.toEqual(first[0])
    expect(likelyDuplicates([people[0], person('P9', randomUnit(r))], new Set())).toEqual([])
    expect(likelyDuplicates([people[0], person('P2', people[1].sum, 'P1')], new Set())).toEqual([])
  })

  it('undoes a merge, a hide and a “different people” answer from a snapshot', async () => {
    const db = await libraryWithPhotos(3)
    await saveScan(db, 'photo_1', [face(alice)])
    await saveScan(db, 'photo_2', [face(alice)])
    await saveScan(db, 'photo_3', [face(bob)])
    await groupUnassignedFaces(db, 0.999)
    const [p1, p2, p3] = (await listPeople(db)).map((p) => p.id)
    await renamePerson(db, p2, 'Alice')
    const before = await listFaces(db)
    const snapshot = await snapshotPeople(db, [p1, p2, p3])

    await mergeAll(db, p1, [p2, p3])
    await setPeopleHidden(db, [p1], true)
    await markDifferentPeople(db, p1, p3)
    expect((await listPeople(db)).map((p) => [p.id, p.name, !!p.hidden])).toEqual([[p1, 'Alice', true]])

    await restorePeople(db, snapshot)
    expect((await listPeople(db)).map((p) => [p.id, p.name, !!p.hidden])).toEqual([
      [p1, '', false],
      [p2, 'Alice', false],
      [p3, '', false],
    ])
    expect((await listFaces(db)).map((f) => f.personId)).toEqual(before.map((f) => f.personId))
    db.close()
  })

  it('moves several faces to a new person and undoes it', async () => {
    const db = await libraryWithPhotos(3)
    for (const id of ['photo_1', 'photo_2', 'photo_3']) await saveScan(db, id, [face(alice)])
    await groupUnassignedFaces(db, 0.999)
    const [p1] = (await listPeople(db)).map((p) => p.id)
    const [f1, f2, f3] = (await listFaces(db)).map((f) => f.id)
    await moveFaces(db, [f1, f2, f3], p1)
    expect((await listPeople(db)).map((p) => p.id)).toEqual([p1])
    const snapshot = await snapshotPeople(db, [p1])

    const made = await moveFaces(db, [f1, f2], null)
    expect((await listFaces(db)).map((f) => f.personId)).toEqual([made, made, p1])

    await restorePeople(db, snapshot, [made])
    expect((await listPeople(db)).map((p) => p.id)).toEqual([p1])
    expect((await listFaces(db)).map((f) => [f.id, f.personId])).toEqual([[f1, p1], [f2, p1], [f3, p1]])
    db.close()
  })

  it('leaves hidden people out of the same-person questions', async () => {
    const db = await libraryWithPhotos(2)
    await saveScan(db, 'photo_1', [face(alice)])
    await saveScan(db, 'photo_2', [face(alice)])
    await groupUnassignedFaces(db, 0.999)
    const [p1] = (await listPeople(db)).map((p) => p.id)
    expect(await duplicateSuggestions(db)).toHaveLength(1)
    await setPeopleHidden(db, [p1], true)
    expect(await duplicateSuggestions(db)).toEqual([])
    db.close()
  })

  it('upgrades a version 1 library in place', async () => {
    const old = await new Promise<IDBDatabase>((resolve) => {
      const req = indexedDB.open(dbName, 1)
      req.onupgradeneeded = () => {
        req.result.createObjectStore('photos', { keyPath: 'id' }).createIndex('takenAt', 'takenAt')
        req.result.createObjectStore('hashes')
        req.result.createObjectStore('thumbs', { keyPath: 'id' })
        req.result.createObjectStore('meta')
        req.transaction!.objectStore('photos').put({ id: 'photo_1', takenAt: '2024' })
      }
      req.onsuccess = () => resolve(req.result)
    })
    old.close()
    const db = await openLibrary(dbName)
    expect(await unscannedPhotoIds(db)).toEqual(['photo_1'])
  })
})
