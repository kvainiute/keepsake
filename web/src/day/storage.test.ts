import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { addPhoto, clearLibrary, openLibrary } from '../library/storage.ts'
import {
  loadDay,
  mergeWithNext,
  movePart,
  movePartTo,
  movePhotosToPart,
  placePhotos,
  movePhotoToPart,
  newPartFrom,
  refreshDay,
  regroupDay,
  renamePart,
  setPartSkipped,
  splitPartAt,
} from './storage.ts'

let dbName = ''
let n = 0
beforeEach(() => {
  dbName = `test-day-${++n}`
})

async function add(db: IDBDatabase, i: number, time: string, timeSource: 'camera' | 'file' = 'camera') {
  return addPhoto(db, {
    contentHash: `hash-${i}`,
    takenAt: `2024-06-01T${time}:00`,
    timeSource,
    width: 4000,
    height: 3000,
    thumb: new Uint8Array([0xff, 0xd8, i, 0xff, 0xd9]).buffer,
    thumbWidth: 512,
    thumbHeight: 384,
  })
}

async function wedding() {
  const db = await openLibrary(dbName)
  const times = ['10:00', '10:02', '10:04', '13:00', '13:01', '13:02', '18:00', '18:01', '18:02']
  for (const [i, t] of times.entries()) await add(db, i, t)
  return db
}

const ids = (day: Awaited<ReturnType<typeof loadDay>>) => day.parts.map((p) => p.photoIds)

describe('parts of the day', () => {
  it('groups the library by camera time on first use', async () => {
    const db = await wedding()
    const day = await refreshDay(db)
    expect(day.timed).toBe(true)
    expect(ids(day)).toEqual([
      ['photo_1', 'photo_2', 'photo_3'],
      ['photo_4', 'photo_5', 'photo_6'],
      ['photo_7', 'photo_8', 'photo_9'],
    ])
    expect(day.parts.map((p) => [p.label, p.skipped])).toEqual([
      ['', false],
      ['', false],
      ['', false],
    ])
    db.close()
  })

  it('keeps edits when photos are added and places the new ones', async () => {
    const db = await wedding()
    const [first, second] = (await refreshDay(db)).parts
    await renamePart(db, second.id, 'Ceremony')
    await movePhotoToPart(db, 'photo_3', second.id)
    await add(db, 20, '13:05')
    await add(db, 21, '09:00', 'file')

    const day = await refreshDay(db)
    expect(ids(day)).toEqual([
      ['photo_1', 'photo_2'],
      ['photo_3', 'photo_4', 'photo_5', 'photo_6', 'photo_10'],
      ['photo_7', 'photo_8', 'photo_9', 'photo_11'],
    ])
    expect(day.parts[0].id).toBe(first.id)
    expect(day.parts[1].label).toBe('Ceremony')
    db.close()
  })

  it('moves a part to any place in the day', async () => {
    const db = await wedding()
    const [a, b, c] = (await refreshDay(db)).parts
    await movePartTo(db, a.id, 3)
    expect((await loadDay(db)).parts.map((p) => p.id)).toEqual([b.id, c.id, a.id])
    await movePartTo(db, c.id, 0)
    expect((await loadDay(db)).parts.map((p) => p.id)).toEqual([c.id, b.id, a.id])
    await movePartTo(db, b.id, 1)
    expect((await loadDay(db)).parts.map((p) => p.id)).toEqual([c.id, b.id, a.id])
    db.close()
  })

  it('reorders photos within a part and places photos from another part', async () => {
    const db = await wedding()
    const [a, b] = (await refreshDay(db)).parts
    const [first, second, third] = a.photoIds
    await placePhotos(db, [third], a.id, first)
    let day = await loadDay(db)
    expect(day.parts[0].photoIds.slice(0, 3)).toEqual([third, first, second])

    await placePhotos(db, [b.photoIds[0]], a.id, second)
    day = await loadDay(db)
    expect(day.parts[0].photoIds.slice(0, 4)).toEqual([third, first, b.photoIds[0], second])
    expect(day.parts[1].photoIds).not.toContain(b.photoIds[0])

    await placePhotos(db, [first], a.id, null)
    expect((await loadDay(db)).parts[0].photoIds.at(-1)).toBe(first)
    db.close()
  })

  it('reorders, skips, merges and splits parts', async () => {
    const db = await wedding()
    const [a, b, c] = (await refreshDay(db)).parts
    await movePart(db, c.id, -1)
    await setPartSkipped(db, b.id, true)
    let day = await loadDay(db)
    expect(day.parts.map((p) => [p.id, p.skipped])).toEqual([
      [a.id, false],
      [c.id, false],
      [b.id, true],
    ])

    await mergeWithNext(db, a.id)
    day = await loadDay(db)
    expect(ids(day)).toEqual([
      ['photo_1', 'photo_2', 'photo_3', 'photo_7', 'photo_8', 'photo_9'],
      ['photo_4', 'photo_5', 'photo_6'],
    ])

    await splitPartAt(db, 'photo_7')
    day = await loadDay(db)
    expect(ids(day)).toEqual([
      ['photo_1', 'photo_2', 'photo_3'],
      ['photo_7', 'photo_8', 'photo_9'],
      ['photo_4', 'photo_5', 'photo_6'],
    ])
    expect(day.parts[2].skipped).toBe(true)
    expect(new Set(day.parts.map((p) => p.id)).size).toBe(3)
    db.close()
  })

  it('moves ranges of photos and drops parts left empty', async () => {
    const db = await wedding()
    const [first, second, third] = (await refreshDay(db)).parts
    await movePhotosToPart(db, first.photoIds, third.id)
    const parts = (await loadDay(db)).parts
    expect(parts.map((p) => p.id)).toEqual([second.id, third.id])
    expect(parts[1].photoIds).toHaveLength(first.photoIds.length + third.photoIds.length)
  })

  it('makes a new part from chosen photos right after the part they start in', async () => {
    const db = await wedding()
    const [first, second] = (await refreshDay(db)).parts
    const id = await newPartFrom(db, ['photo_6', 'photo_2'], 'Speeches')
    const parts = (await loadDay(db)).parts
    expect(parts[1]).toMatchObject({ id, label: 'Speeches' })
    expect(parts.map((p) => p.photoIds)).toEqual([
      ['photo_1', 'photo_3'],
      ['photo_2', 'photo_6'],
      ['photo_4', 'photo_5'],
      ['photo_7', 'photo_8', 'photo_9'],
    ])
    expect(parts[0].id).toBe(first.id)
    expect(parts[2].id).toBe(second.id)
  })

  it('starts over on regroup and is emptied with the library', async () => {
    const db = await wedding()
    const [a] = (await refreshDay(db)).parts
    await renamePart(db, a.id, 'Getting ready')
    const day = await regroupDay(db)
    expect(day.parts.map((p) => p.label)).toEqual(['', '', ''])
    await clearLibrary(db)
    expect((await loadDay(db)).parts).toEqual([])
    db.close()
  })

  it('says when no photo has a camera time', async () => {
    const db = await openLibrary(dbName)
    await add(db, 1, '10:00', 'file')
    await add(db, 2, '11:00', 'file')
    const day = await refreshDay(db)
    expect(day.timed).toBe(false)
    expect(ids(day)).toEqual([['photo_1', 'photo_2']])
    db.close()
  })
})
