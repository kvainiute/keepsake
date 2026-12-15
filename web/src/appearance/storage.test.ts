import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { groupUnassignedFaces, listPeople, mergePeople, saveScan, type ScannedFace } from '../faces/storage.ts'
import { noisyCopy, randomUnit, rng } from '../faces/vectors.test-helpers.ts'
import { addPhoto, openLibrary } from '../library/storage.ts'
import type { ImageSignature } from './moments.ts'
import {
  confirmPresence,
  listBodies,
  listPhotoPeople,
  refreshSuggestions,
  rejectPresence,
  saveBodies,
  saveSignature,
  type ScannedBody,
} from './storage.ts'

async function saveAppearance(db: IDBDatabase, photoId: string, bodies: ScannedBody[], signature: ImageSignature) {
  await saveSignature(db, photoId, signature)
  return saveBodies(db, photoId, bodies)
}

let dbName: string
let n = 0
beforeEach(() => {
  dbName = `test-appearance-${++n}`
})

const rand = rng(11)
const alice = randomUnit(rand)
const bob = randomUnit(rand)
const dress = randomUnit(rand, 768)

const face = (base: Float32Array, x = 120): ScannedFace => ({
  box: { x, y: 50, w: 36, h: 40 },
  landmarks: [],
  score: 0.9,
  vector: noisyCopy(base, 0.05, rand),
})
const body = (vector: Float32Array, x = 100): ScannedBody => ({ box: { x, y: 40, w: 80, h: 300 }, score: 0.8, vector })
const signature = (fill: number): ImageSignature => ({ grey: Float32Array.from({ length: 72 }, (_, i) => (i * fill) % 255), colors: new Float32Array(48).fill(fill) })

async function library(takenAt: string[]) {
  const db = await openLibrary(dbName)
  for (const [i, t] of takenAt.entries()) {
    await addPhoto(db, {
      contentHash: `${dbName}-${i}`,
      takenAt: t,
      timeSource: 'camera',
      width: 1024,
      height: 768,
      thumb: new Uint8Array([i]).buffer,
      thumbWidth: 512,
      thumbHeight: 384,
    })
  }
  return db
}

const summary = async (db: IDBDatabase) =>
  (await listPhotoPeople(db)).map((r) => `${r.photoId} ${r.personId} ${r.source} ${r.status}`).sort()

describe('photo↔person storage', () => {
  it('links bodies to faces in the same photo when saving', async () => {
    const db = await library(['2024-06-01T15:00:00'])
    await saveScan(db, 'photo_1', [face(alice)])
    await saveAppearance(db, 'photo_1', [body(dress), body(dress, 300)], signature(0))
    expect((await listBodies(db)).map((b) => [b.id, b.faceId])).toEqual([
      ['body_1', 'face_1'],
      ['body_2', null],
    ])
  })

  it('suggests by outfit and by moment, and never brings a rejection back', async () => {
    const db = await library([
      '2024-06-01T15:00:00', // alice facing the camera
      '2024-06-01T15:00:20', // same moment, her back to the camera
      '2024-06-01T17:30:00', // later that day, back to the camera, same dress
      '2024-06-08T15:00:00', // a week later, a similar dress
    ])
    await saveScan(db, 'photo_1', [face(alice)])
    await saveAppearance(db, 'photo_1', [body(noisyCopy(dress, 0.01, rand))], signature(0))
    await saveScan(db, 'photo_2', [])
    await saveAppearance(db, 'photo_2', [body(randomUnit(rand, 768), 105)], signature(0))
    await saveScan(db, 'photo_3', [])
    await saveAppearance(db, 'photo_3', [body(noisyCopy(dress, 0.01, rand), 260)], signature(90))
    await saveScan(db, 'photo_4', [])
    await saveAppearance(db, 'photo_4', [body(noisyCopy(dress, 0.01, rand))], signature(0))
    await groupUnassignedFaces(db)

    expect(await refreshSuggestions(db)).toBe(2)
    expect(await summary(db)).toEqual([
      'photo_1 P1 face confirmed',
      'photo_2 P1 similar suggested',
      'photo_3 P1 outfit suggested',
    ])
    expect((await listPhotoPeople(db)).find((r) => r.photoId === 'photo_3')?.bodyId).toBe('body_3')

    await rejectPresence(db, 'photo_3', 'P1')
    await confirmPresence(db, 'photo_2', 'P1')
    expect(await refreshSuggestions(db)).toBe(0)
    expect(await summary(db)).toEqual([
      'photo_1 P1 face confirmed',
      'photo_2 P1 similar confirmed',
      'photo_3 P1 outfit rejected',
    ])
  })

  it('lets the user add and remove a person by hand', async () => {
    const db = await library(['2024-06-01T15:00:00', '2024-06-01T16:00:00'])
    await saveScan(db, 'photo_1', [face(alice)])
    await groupUnassignedFaces(db)
    await refreshSuggestions(db)

    await confirmPresence(db, 'photo_2', 'P1')
    expect(await summary(db)).toEqual(['photo_1 P1 face confirmed', 'photo_2 P1 manual confirmed'])
    await rejectPresence(db, 'photo_1', 'P1')
    await refreshSuggestions(db)
    expect(await summary(db)).toEqual(['photo_1 P1 face rejected', 'photo_2 P1 manual confirmed'])
    await expect(confirmPresence(db, 'photo_2', 'P9')).rejects.toThrow('Unknown person')
  })

  it('carries photo records along when two people are merged', async () => {
    const db = await library(['2024-06-01T15:00:00', '2024-06-01T16:00:00', '2024-06-01T17:00:00'])
    await saveScan(db, 'photo_1', [face(alice)])
    await saveScan(db, 'photo_2', [face(bob)])
    await groupUnassignedFaces(db)
    await refreshSuggestions(db)
    await confirmPresence(db, 'photo_3', 'P2')
    await rejectPresence(db, 'photo_2', 'P2')

    await mergePeople(db, 'P1', 'P2')
    expect(await summary(db)).toEqual([
      'photo_1 P1 face confirmed',
      'photo_2 P1 face rejected',
      'photo_3 P1 manual confirmed',
    ])
    expect((await listPeople(db)).map((p) => p.id)).toEqual(['P1'])
  })

  it('upgrades a version 2 library, carrying face assignments into photoPeople', async () => {
    const old = await new Promise<IDBDatabase>((resolve) => {
      const req = indexedDB.open(dbName, 2)
      req.onupgradeneeded = () => {
        const db = req.result
        db.createObjectStore('photos', { keyPath: 'id' }).createIndex('takenAt', 'takenAt')
        db.createObjectStore('hashes')
        db.createObjectStore('thumbs', { keyPath: 'id' })
        db.createObjectStore('meta')
        const faces = db.createObjectStore('faces', { keyPath: 'id' })
        faces.createIndex('personId', 'personId')
        faces.createIndex('photoId', 'photoId')
        db.createObjectStore('people', { keyPath: 'id' })
        db.createObjectStore('faceScans')
        const tx = req.transaction as IDBTransaction
        tx.objectStore('photos').put({ id: 'photo_1', takenAt: '2024-06-01T15:00:00' })
        tx.objectStore('people').put({ id: 'P1', name: '', createdAt: 0 })
        for (const [id, personId] of [
          ['face_1', 'P1'],
          ['face_2', 'P1'],
          ['face_3', null],
        ]) {
          tx.objectStore('faces').put({ id, photoId: 'photo_1', personId, box: { x: 0, y: 0, w: 1, h: 1 } })
        }
        tx.objectStore('faceScans').put(3, 'photo_1')
      }
      req.onsuccess = () => resolve(req.result)
    })
    old.close()

    const db = await openLibrary(dbName)
    expect(db.version).toBe(7)
    expect([...db.objectStoreNames]).toContain('largeImages')
    expect([...db.objectStoreNames]).toEqual(expect.arrayContaining(['bodies', 'appearanceScans', 'photoPeople']))
    expect(await summary(db)).toEqual(['photo_1 P1 face confirmed'])
    expect(await listBodies(db)).toEqual([])
  })
})
