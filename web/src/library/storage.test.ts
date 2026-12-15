import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProcessedPhoto } from './process.ts'
import { addPhoto, clearLibrary, deleteLocalData, getLargeImage, getThumb, listPhotos, openLibrary } from './storage.ts'
import { saveScan } from '../faces/storage.ts'

let dbName: string
let n = 0

beforeEach(() => {
  dbName = `test-library-${++n}`
})

function photo(contentHash: string, takenAt: string): ProcessedPhoto {
  return {
    contentHash,
    takenAt,
    timeSource: 'camera',
    width: 4000,
    height: 3000,
    thumb: new Uint8Array([0xff, 0xd8, contentHash.charCodeAt(0), 0xff, 0xd9]).buffer,
    thumbWidth: 512,
    thumbHeight: 384,
  }
}

describe('library storage', () => {
  it('assigns sequential pseudonymous ids and lists photos by capture time', async () => {
    const db = await openLibrary(dbName)
    expect(await addPhoto(db, photo('a', '2024-06-02T10:00:00'))).toEqual({ id: 'photo_1', added: true })
    expect(await addPhoto(db, photo('b', '2024-06-01T10:00:00'))).toEqual({ id: 'photo_2', added: true })

    const listed = await listPhotos(db)
    expect(listed.map((p) => p.id)).toEqual(['photo_2', 'photo_1'])
    expect(listed[0]).not.toHaveProperty('thumb')
    expect(JSON.stringify(listed)).not.toMatch(/contentHash|"a"|"b"/)
    db.close()
  })

  it('keeps the large copy after the face scan, until the library is cleared', async () => {
    const db = await openLibrary(dbName)
    const { id } = await addPhoto(db, { ...photo('a', '2024-06-01T10:00:00'), largeImage: new Uint8Array([0xff, 0xd8, 1, 0xff, 0xd9]).buffer })
    const { id: other } = await addPhoto(db, photo('b', '2024-06-01T11:00:00'))

    expect(await getLargeImage(db, id)).toBeInstanceOf(Blob)
    expect(await getLargeImage(db, other)).toBeUndefined()
    await saveScan(db, id, [])
    expect(await getLargeImage(db, id)).toBeInstanceOf(Blob)
    expect(await getThumb(db, id)).toBeInstanceOf(Blob)

    const { id: third } = await addPhoto(db, { ...photo('c', '2024-06-01T12:00:00'), largeImage: new Uint8Array([1]).buffer })
    await clearLibrary(db)
    expect(await getLargeImage(db, third)).toBeUndefined()
    db.close()
  })

  it('returns the existing id for a duplicate instead of adding it again', async () => {
    const db = await openLibrary(dbName)
    await addPhoto(db, photo('a', '2024-06-01T10:00:00'))
    expect(await addPhoto(db, photo('a', '2024-06-01T10:00:00'))).toEqual({ id: 'photo_1', added: false })
    expect(await listPhotos(db)).toHaveLength(1)
    db.close()
  })

  it('fills in where the time came from when a photo imported before that is added again', async () => {
    const db = await openLibrary(dbName)
    await addPhoto(db, photo('a', '2024-06-01T10:00:00'))
    await addPhoto(db, photo('b', '2024-06-01T11:00:00'))
    const tx = db.transaction('photos', 'readwrite')
    const legacy = (await new Promise((resolve) => {
      const req = tx.objectStore('photos').get('photo_1')
      req.onsuccess = () => resolve(req.result)
    })) as Record<string, unknown>
    delete legacy.timeSource
    tx.objectStore('photos').put(legacy)
    await new Promise((resolve) => (tx.oncomplete = resolve))

    await addPhoto(db, { ...photo('a', '2024-06-01T10:00:00'), timeSource: 'file', takenAt: '2025-01-01T00:00:00' })
    await addPhoto(db, { ...photo('b', '2024-06-01T11:00:00'), timeSource: 'file', takenAt: '2025-01-01T00:00:00' })

    const listed = await listPhotos(db)
    expect(listed.map((p) => [p.id, p.timeSource, p.takenAt])).toEqual([
      ['photo_2', 'camera', '2024-06-01T11:00:00'],
      ['photo_1', 'file', '2025-01-01T00:00:00'],
    ])
    db.close()
  })

  it('keeps the original file name and fills it in when an older photo is added again', async () => {
    const db = await openLibrary(dbName)
    await addPhoto(db, photo('a', '2024-06-01T10:00:00'), 'Wedding/IMG_0001.JPG')
    await addPhoto(db, photo('b', '2024-06-01T11:00:00'))
    await addPhoto(db, photo('b', '2024-06-01T11:00:00'), 'IMG_0002.JPG')
    await addPhoto(db, photo('a', '2024-06-01T10:00:00'), 'Copy/IMG_0001.JPG')
    expect((await listPhotos(db)).map((p) => [p.id, p.fileName])).toEqual([
      ['photo_1', 'Wedding/IMG_0001.JPG'],
      ['photo_2', 'IMG_0002.JPG'],
    ])
    db.close()
  })

  it('keeps ids unique when adds run concurrently', async () => {
    const db = await openLibrary(dbName)
    const results = await Promise.all(
      ['a', 'b', 'c', 'a', 'd'].map((h) => addPhoto(db, photo(h, '2024-01-01T00:00:00'))),
    )
    const added = results.filter((r) => r.added).map((r) => r.id)
    expect(new Set(added).size).toBe(4)
    expect(results.filter((r) => !r.added)).toHaveLength(1)
    db.close()
  })

  it('stores only a keyed hash, different per library', async () => {
    const hashesIn = async (name: string) => {
      const db = await openLibrary(name)
      await addPhoto(db, photo('same-content', '2024-06-01T10:00:00'))
      const tx = db.transaction('hashes', 'readonly')
      const keys = await new Promise<IDBValidKey[]>((resolve) => {
        const req = tx.objectStore('hashes').getAllKeys()
        req.onsuccess = () => resolve(req.result)
      })
      db.close()
      return keys
    }
    const [one] = await hashesIn(dbName)
    const [two] = await hashesIn(`${dbName}-other`)
    expect(one).toMatch(/^[0-9a-f]{64}$/)
    expect(one).not.toBe('same-content')
    expect(one).not.toBe(two)
  })

  it('survives reopening the database', async () => {
    const first = await openLibrary(dbName)
    await addPhoto(first, photo('a', '2024-06-01T10:00:00'))
    first.close()

    const second = await openLibrary(dbName)
    expect((await listPhotos(second)).map((p) => p.id)).toEqual(['photo_1'])
    const thumb = await getThumb(second, 'photo_1')
    expect(thumb?.type).toBe('image/jpeg')
    expect(new Uint8Array(await thumb!.arrayBuffer())).toEqual(new Uint8Array([0xff, 0xd8, 97, 0xff, 0xd9]))
    expect(await getThumb(second, 'photo_99')).toBeUndefined()
    expect(await addPhoto(second, photo('a', '2024-06-01T10:00:00'))).toEqual({ id: 'photo_1', added: false })
    second.close()
  })

  it('never reuses an id after the library is cleared', async () => {
    const db = await openLibrary(dbName)
    await addPhoto(db, photo('a', '2024-06-01T10:00:00'))
    await clearLibrary(db)
    expect(await listPhotos(db)).toEqual([])
    expect(await getThumb(db, 'photo_1')).toBeUndefined()
    expect(await addPhoto(db, photo('a', '2024-06-01T10:00:00'))).toEqual({ id: 'photo_2', added: true })
    db.close()
  })

  it('repairs a version 4 library made before the large-copy stores settled', async () => {
    const old = await new Promise<IDBDatabase>((resolve) => {
      const req = indexedDB.open(dbName, 4)
      req.onupgradeneeded = () => {
        const db = req.result
        db.createObjectStore('photos', { keyPath: 'id' }).createIndex('takenAt', 'takenAt')
        for (const name of ['hashes', 'meta']) db.createObjectStore(name)
        for (const name of ['thumbs', 'scanImages']) db.createObjectStore(name, { keyPath: 'id' })
      }
      req.onsuccess = () => resolve(req.result)
    })
    old.close()

    const db = await openLibrary(dbName)
    expect([...db.objectStoreNames]).not.toContain('scanImages')
    const { id } = await addPhoto(db, { ...photo('a', '2024-06-01T10:00:00'), largeImage: new Uint8Array([1]).buffer })
    expect(await getLargeImage(db, id)).toBeInstanceOf(Blob)
    db.close()
  })
})

describe('deleteLocalData', () => {
  afterEach(() => vi.unstubAllGlobals())

  function store() {
    const items = new Map<string, string>([['k', 'v']])
    return { clear: () => items.clear(), get size() { return items.size } }
  }

  it('deletes the library with its id counters, and the browser storage', async () => {
    const local = store()
    const session = store()
    vi.stubGlobal('localStorage', local)
    vi.stubGlobal('sessionStorage', session)
    const db = await openLibrary(dbName)
    await addPhoto(db, photo('a', '2024-06-01T10:00:00'))

    await deleteLocalData(db, dbName)

    const fresh = await openLibrary(dbName)
    expect(await listPhotos(fresh)).toEqual([])
    expect(await addPhoto(fresh, photo('a', '2024-06-01T10:00:00'))).toEqual({ id: 'photo_1', added: true })
    fresh.close()
    expect([local.size, session.size]).toEqual([0, 0])
  })

  it('is not held up by the library open in another tab', async () => {
    vi.stubGlobal('localStorage', store())
    vi.stubGlobal('sessionStorage', store())
    const db = await openLibrary(dbName)
    const otherTab = await openLibrary(dbName)
    await addPhoto(otherTab, photo('a', '2024-06-01T10:00:00'))
    await deleteLocalData(db, dbName)
    const fresh = await openLibrary(dbName)
    expect(await listPhotos(fresh)).toEqual([])
    fresh.close()
  })
})
