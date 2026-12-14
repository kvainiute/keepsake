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
  pendingScans,
  type ScannedFace,
  saveScan,
  unscannedPhotoIds,
} from './storage.ts'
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
  it('tracks which photos were scanned, including ones with no faces', async () => {
    const db = await libraryWithPhotos(3)
    expect(await unscannedPhotoIds(db)).toEqual(['photo_1', 'photo_2', 'photo_3'])
    expect(await saveScan(db, 'photo_1', [face(alice), face(bob)])).toEqual(['face_1', 'face_2'])
    await saveScan(db, 'photo_2', [])
    expect(await pendingScans(db)).toEqual([
      { photoId: 'photo_1', faces: false, appearance: true },
      { photoId: 'photo_2', faces: false, appearance: true },
      { photoId: 'photo_3', faces: true, appearance: true },
    ])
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
