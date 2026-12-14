import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { addPhoto, openLibrary } from '../library/storage.ts'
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
    const detect: Detect = async ({ photoId }) => {
      seen.push(photoId)
      return photoId === 'photo_3'
        ? { ok: false, photoId, error: 'Error' }
        : {
            ok: true,
            photoId,
            backend: 'wasm',
            faces: [face()],
            skippedSmall: 1,
            appearance: { bodies: [], signature: { grey: new Float32Array(72), colors: new Float32Array(48) }, skippedSmall: 0 },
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
  })
})
