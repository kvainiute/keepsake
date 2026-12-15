import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { addPhoto, openLibrary } from '../library/storage.ts'
import type { FaceWorkerRequest } from './protocol.ts'
import { type Detect, type ScanProgress, scanLibrary } from './scanner.ts'
import { listFaces, listPeople } from './storage.ts'
import { noisyCopy, randomUnit, rng } from './vectors.test-helpers.ts'

describe('scanLibrary', () => {
  it('scans each photo once, skips failures and groups the faces', async () => {
    const db = await openLibrary('test-scanner')
    for (const hash of ['a', 'b', 'c']) {
      await addPhoto(db, {
        contentHash: hash,
        takenAt: `2024-06-01T10:00:0${hash.charCodeAt(0) - 97}`,
        timeSource: 'camera',
        width: 10,
        height: 10,
        thumb: new Uint8Array([hash.charCodeAt(0)]).buffer,
        thumbWidth: 10,
        thumbHeight: 10,
      })
    }
    const rand = rng(1)
    const someone = randomUnit(rand)
    const face = () => ({
      box: { x: 0, y: 0, w: 30, h: 30 },
      landmarks: [],
      score: 0.9,
      vector: noisyCopy(someone, 0.05, rand),
    })
    const seen: string[] = []
    const detect: Detect = async ({ photoId, bodies }) => {
      seen.push(photoId)
      return photoId === 'photo_3'
        ? { ok: false, photoId, error: 'Error' }
        : {
            ok: true,
            photoId,
            backend: 'wasm',
            faces: [face()],
            skippedSmall: 1,
            signature: { grey: new Float32Array(72), colors: new Float32Array(48) },
            bodies: bodies ? { bodies: [], skippedSmall: 0 } : undefined,
          }
    }
    const updates: ScanProgress[] = []

    const result = await scanLibrary(db, detect, (p) => updates.push(p))
    expect(result).toEqual({
      total: 3,
      done: 3,
      faces: 2,
      bodies: 0,
      skippedSmall: 2,
      skippedSmallBodies: 0,
      suggestions: 0,
      failed: 1,
      backend: 'wasm',
    })
    expect(updates.map((u) => u.done)).toEqual([0, 1, 2, 3, 3])
    expect((await listFaces(db)).map((f) => f.personId)).toEqual(['P1', 'P1'])
    expect(await listPeople(db)).toHaveLength(1)

    seen.length = 0
    await scanLibrary(db, detect)
    expect(seen).toEqual(['photo_3'])

    const asked: FaceWorkerRequest[] = []
    await scanLibrary(
      db,
      async (req) => {
        asked.push(req)
        return detect(req.photoId === 'photo_3' ? { ...req, photoId: 'photo_1' } : req).then((r) => ({ ...r, photoId: req.photoId }))
      },
      undefined,
      'outfits',
    )
    expect(asked.map(({ photoId, faces, signature, bodies }) => ({ photoId, faces, signature, bodies }))).toEqual([
      { photoId: 'photo_1', faces: false, signature: false, bodies: true },
      { photoId: 'photo_2', faces: false, signature: false, bodies: true },
      { photoId: 'photo_3', faces: true, signature: true, bodies: true },
    ])
    expect(await scanLibrary(db, detect, undefined, 'outfits')).toMatchObject({ total: 0 })
  })
  it('stops between photos when aborted and still groups what it scanned', async () => {
    const db = await openLibrary('test-scanner-abort')
    for (const hash of ['a', 'b', 'c']) {
      await addPhoto(db, {
        contentHash: hash,
        takenAt: '2024-06-01T10:00:00',
        timeSource: 'camera',
        width: 10,
        height: 10,
        thumb: new Uint8Array([hash.charCodeAt(0)]).buffer,
        thumbWidth: 10,
        thumbHeight: 10,
      })
    }
    const stop = new AbortController()
    const rand = rng(2)
    const detect: Detect = async ({ photoId }) => {
      stop.abort()
      return {
        ok: true,
        photoId,
        backend: 'wasm',
        faces: [{ box: { x: 0, y: 0, w: 30, h: 30 }, landmarks: [], score: 0.9, vector: randomUnit(rand) }],
        skippedSmall: 0,
        signature: { grey: new Float32Array(72), colors: new Float32Array(48) },
      }
    }

    expect(await scanLibrary(db, detect, undefined, 'faces', stop.signal)).toMatchObject({ total: 3, done: 1 })
    expect((await listPeople(db)).length).toBe(1)
    expect(await scanLibrary(db, detect)).toMatchObject({ total: 2 })
  })
  it('finds faces on the large copy when there is one', async () => {
    const db = await openLibrary('test-scanner-copy')
    await addPhoto(db, {
      contentHash: 'a',
      takenAt: '2024-06-01T10:00:00',
      timeSource: 'camera',
      width: 4000,
      height: 3000,
      thumb: new Uint8Array([1]).buffer,
      thumbWidth: 512,
      thumbHeight: 384,
      largeImage: new Uint8Array([2, 2]).buffer,
    })
    const asked: { faces: boolean; faceImage?: number }[] = []
    const detect: Detect = async (req) => {
      asked.push({ faces: req.faces, faceImage: req.faceImage?.size })
      return { ok: true, photoId: req.photoId, backend: 'wasm', faces: req.faces ? [] : undefined, skippedSmall: 0 }
    }

    await scanLibrary(db, detect)
    await scanLibrary(db, detect, undefined, 'outfits')

    expect(asked).toEqual([{ faces: true, faceImage: 2 }, { faces: false, faceImage: undefined }])
  })
})
