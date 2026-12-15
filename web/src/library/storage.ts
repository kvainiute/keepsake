import type { ProcessedPhoto } from './process.ts'

const DB_NAME = 'keepsake-library'
const DB_VERSION = 8
const NEXT_PHOTO_NUMBER = 'nextPhotoNumber'
const DEDUP_KEY = 'dedupKey'

export type PhotoRecord = {
  id: string
  width: number
  height: number
  takenAt: string
  // Missing on photos imported before it was recorded; adding them again fills it in.
  timeSource?: 'camera' | 'file'
  // The original file's name (with its folder path when known); kept only in this browser.
  fileName?: string
  thumbWidth: number
  thumbHeight: number
  addedAt: number
}

type ThumbRecord = { id: string; bytes: ArrayBuffer }

export function openLibrary(name = DB_NAME): Promise<IDBDatabase> {
  const open = indexedDB.open(name, DB_VERSION)
  open.onupgradeneeded = (event) => {
    const db = open.result
    if (event.oldVersion < 1) {
      const photos = db.createObjectStore('photos', { keyPath: 'id' })
      photos.createIndex('takenAt', 'takenAt')
      db.createObjectStore('hashes')
      db.createObjectStore('thumbs', { keyPath: 'id' })
      db.createObjectStore('meta')
    }
    if (event.oldVersion < 2) {
      const faces = db.createObjectStore('faces', { keyPath: 'id' })
      faces.createIndex('personId', 'personId')
      faces.createIndex('photoId', 'photoId')
      db.createObjectStore('people', { keyPath: 'id' })
      db.createObjectStore('faceScans')
    }
    if (event.oldVersion < 3) {
      const bodies = db.createObjectStore('bodies', { keyPath: 'id' })
      bodies.createIndex('photoId', 'photoId')
      db.createObjectStore('appearanceScans')
      const photoPeople = db.createObjectStore('photoPeople', { keyPath: ['photoId', 'personId'] })
      photoPeople.createIndex('personId', 'personId')
      photoPeople.createIndex('status', 'status')
      if (event.oldVersion >= 2) backfillFacePeople(open.transaction as IDBTransaction)
    }
    // Version 4 shipped to dev browsers in several shapes, so 5 checks each store instead of trusting it.
    if (event.oldVersion < 5) {
      if (db.objectStoreNames.contains('scanImages')) db.deleteObjectStore('scanImages')
      for (const store of ['largeImages', 'faceCrops']) {
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath: 'id' })
      }
    }
    if (event.oldVersion < 6) db.createObjectStore('clipEmbeddings', { keyPath: 'id' })
    if (event.oldVersion < 7) db.createObjectStore('originals', { keyPath: 'id' })
    if (event.oldVersion < 8) {
      db.createObjectStore('dayParts', { keyPath: 'id' })
      db.createObjectStore('photoParts', { keyPath: 'photoId' }).createIndex('partId', 'partId')
    }
  }
  return request(open).then((db) => {
    // Lets a tab running newer code upgrade the schema instead of waiting on this connection.
    db.onversionchange = () => db.close()
    return db
  })
}

function backfillFacePeople(tx: IDBTransaction) {
  const photoPeople = tx.objectStore('photoPeople')
  const cursor = tx.objectStore('faces').openCursor()
  cursor.onsuccess = () => {
    const c = cursor.result
    if (!c) return
    const { photoId, personId } = c.value as { photoId: string; personId: string | null }
    if (personId) {
      photoPeople.put({ photoId, personId, source: 'face', status: 'confirmed', score: 1, updatedAt: Date.now() })
    }
    c.continue()
  }
}

export async function addPhoto(db: IDBDatabase, photo: ProcessedPhoto, fileName?: string): Promise<{ id: string; added: boolean }> {
  const { thumb, largeImage, contentHash, ...rest } = photo
  const dedupHash = await keyedHash(db, contentHash)

  const tx = db.transaction(['photos', 'hashes', 'thumbs', 'largeImages', 'meta'], 'readwrite')
  const hashes = tx.objectStore('hashes')
  const existing = await request<string | undefined>(hashes.get(dedupHash))
  if (existing) {
    const photos = tx.objectStore('photos')
    const record = await request<PhotoRecord | undefined>(photos.get(existing))
    if (record && (!record.timeSource || (fileName && !record.fileName))) {
      photos.put({
        ...record,
        ...(record.timeSource ? {} : { takenAt: rest.takenAt, timeSource: rest.timeSource }),
        ...(fileName && !record.fileName ? { fileName } : {}),
      })
    }
    await done(tx)
    return { id: existing, added: false }
  }

  const meta = tx.objectStore('meta')
  const n = (await request<number | undefined>(meta.get(NEXT_PHOTO_NUMBER))) ?? 1
  meta.put(n + 1, NEXT_PHOTO_NUMBER)

  const id = `photo_${n}`
  hashes.put(id, dedupHash)
  tx.objectStore('photos').put({ id, ...rest, ...(fileName ? { fileName } : {}), addedAt: Date.now() } satisfies PhotoRecord)
  tx.objectStore('thumbs').put({ id, bytes: thumb } satisfies ThumbRecord)
  if (largeImage) tx.objectStore('largeImages').put({ id, bytes: largeImage } satisfies ThumbRecord)
  await done(tx)
  return { id, added: true }
}

export async function listPhotos(db: IDBDatabase): Promise<PhotoRecord[]> {
  const tx = db.transaction('photos', 'readonly')
  return request<PhotoRecord[]>(tx.objectStore('photos').index('takenAt').getAll())
}

export async function getThumb(db: IDBDatabase, id: string): Promise<Blob | undefined> {
  const tx = db.transaction('thumbs', 'readonly')
  const record = await request<ThumbRecord | undefined>(tx.objectStore('thumbs').get(id))
  return record && new Blob([record.bytes], { type: 'image/jpeg' })
}

// The larger copy faces are detected on; gone once the photo's faces are saved.
export async function getLargeImage(db: IDBDatabase, id: string): Promise<Blob | undefined> {
  const tx = db.transaction('largeImages', 'readonly')
  const record = await request<ThumbRecord | undefined>(tx.objectStore('largeImages').get(id))
  return record && new Blob([record.bytes], { type: 'image/jpeg' })
}

// Keeps the id counters so a cleared-then-reimported photo or person never reuses an old pseudonym.
export async function clearLibrary(db: IDBDatabase): Promise<void> {
  const stores = [
    'photos',
    'hashes',
    'thumbs',
    'largeImages',
    'faces',
    'faceCrops',
    'people',
    'faceScans',
    'bodies',
    'appearanceScans',
    'photoPeople',
    'clipEmbeddings',
    'originals',
    'dayParts',
    'photoParts',
  ]
  const tx = db.transaction(stores, 'readwrite')
  for (const store of stores) tx.objectStore(store).clear()
  await done(tx)
}

// Everything this site keeps in the browser, id counters included. The sign-in cookie is left alone.
export async function deleteLocalData(db: IDBDatabase | null, name = DB_NAME): Promise<void> {
  db?.close()
  await new Promise<void>((resolve, reject) => {
    const del = indexedDB.deleteDatabase(name)
    del.onsuccess = () => resolve()
    del.onerror = () => reject(del.error)
  })
  localStorage.clear()
  sessionStorage.clear()
  if ('caches' in globalThis) {
    for (const key of await caches.keys()) await caches.delete(key)
  }
}

const dedupKeys = new WeakMap<IDBDatabase, Promise<CryptoKey>>()

// Duplicates are matched on an HMAC under a random per-browser key, so the stored value can't be
// recomputed from the photo by anyone else.
async function keyedHash(db: IDBDatabase, contentHash: string): Promise<string> {
  let key = dedupKeys.get(db)
  if (!key) {
    key = loadDedupKey(db)
    dedupKeys.set(db, key)
  }
  const mac = await crypto.subtle.sign('HMAC', await key, new TextEncoder().encode(contentHash))
  return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function loadDedupKey(db: IDBDatabase): Promise<CryptoKey> {
  const tx = db.transaction('meta', 'readwrite')
  const meta = tx.objectStore('meta')
  let raw = await request<ArrayBuffer | undefined>(meta.get(DEDUP_KEY))
  if (!raw) {
    raw = crypto.getRandomValues(new Uint8Array(32)).buffer
    meta.put(raw, DEDUP_KEY)
  }
  await done(tx)
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
}

export function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new DOMException('Aborted', 'AbortError'))
  })
}
