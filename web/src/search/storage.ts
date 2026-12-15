import { done, request } from '../library/storage.ts'
import { CLIP_MODEL } from './protocol.ts'

export type EmbeddingRecord = { id: string; model: string; vector: Float32Array }

export async function saveEmbedding(db: IDBDatabase, photoId: string, vector: Float32Array): Promise<void> {
  const tx = db.transaction(['photos', 'clipEmbeddings'], 'readwrite')
  // A photo cleared from the library while it was being embedded must not leave a vector behind.
  if (await request(tx.objectStore('photos').getKey(photoId))) {
    tx.objectStore('clipEmbeddings').put({ id: photoId, model: CLIP_MODEL, vector } satisfies EmbeddingRecord)
  }
  await done(tx)
}

export async function listEmbeddings(db: IDBDatabase): Promise<EmbeddingRecord[]> {
  const all = await request<EmbeddingRecord[]>(db.transaction('clipEmbeddings', 'readonly').objectStore('clipEmbeddings').getAll())
  return all.filter((r) => r.model === CLIP_MODEL)
}

export async function unembeddedPhotoIds(db: IDBDatabase): Promise<string[]> {
  const tx = db.transaction(['photos', 'clipEmbeddings'], 'readonly')
  const [photos, embeddings] = await Promise.all([
    request<{ id: string }[]>(tx.objectStore('photos').index('takenAt').getAll()),
    request<EmbeddingRecord[]>(tx.objectStore('clipEmbeddings').getAll()),
  ])
  const current = new Set(embeddings.filter((e) => e.model === CLIP_MODEL).map((e) => e.id))
  return photos.map((p) => p.id).filter((id) => !current.has(id))
}

const WORD_SEARCH = 'wordSearch'

export async function getWordSearch(db: IDBDatabase): Promise<boolean | null> {
  return (await request<boolean | undefined>(db.transaction('meta', 'readonly').objectStore('meta').get(WORD_SEARCH))) ?? null
}

export async function setWordSearch(db: IDBDatabase, on: boolean): Promise<void> {
  const tx = db.transaction('meta', 'readwrite')
  tx.objectStore('meta').put(on, WORD_SEARCH)
  await done(tx)
}

type UserAgentData = { mobile?: boolean }

// Off by default on phones: the models are about 300 MB and need memory a phone tab may not have.
export function isPhone(nav: Navigator = navigator): boolean {
  const data = (nav as Navigator & { userAgentData?: UserAgentData }).userAgentData
  return data?.mobile ?? /Mobi|Android|iPhone/i.test(nav.userAgent)
}
