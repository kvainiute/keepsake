import { type AppearanceScan, listPhotoPeople } from '../appearance/storage.ts'
import { groupMoments } from '../appearance/moments.ts'
import { takenAtMs } from '../appearance/time.ts'
import { listPeople } from '../faces/storage.ts'
import { getThumb, listPhotos, request } from '../library/storage.ts'
import type { EmbedTexts } from '../search/clip.ts'
import { runSearchPhotosTool, sceneSummary, searchPhotos, ToolInputError } from '../search/search.ts'
import type { LibrarySummary, PhotoQualityResult, SearchPhotosResult, ToolCall, ToolResultContent } from './client.ts'

const MAX_QUALITY_IDS = 100
const PHOTO_ID = /^photo_\d{1,9}$/
// Laplacian variance of a 512 px thumbnail: clearly soft shots sit well below this, crisp ones far above.
const SHARPNESS_HALF = 150

export async function librarySummary(db: IDBDatabase, embedTexts: EmbedTexts | null): Promise<LibrarySummary> {
  const [photos, presence, people, scenes] = await Promise.all([
    listPhotos(db),
    listPhotoPeople(db),
    listPeople(db),
    embedTexts ? sceneSummary(db, embedTexts) : {},
  ])
  const hidden = new Set(people.filter((p) => p.hidden).map((p) => p.id))
  const counts: Record<string, number> = {}
  for (const r of presence) {
    if (r.status !== 'confirmed' || hidden.has(r.personId)) continue
    counts[r.personId] = (counts[r.personId] ?? 0) + 1
  }
  return { photos: photos.length, people: counts as LibrarySummary['people'], scenes }
}

// Variance of a 4-neighbour Laplacian over the grey image, squashed to 0..1.
export function sharpness(rgba: ArrayLike<number>, width: number, height: number): number {
  if (width < 3 || height < 3) return 0
  const grey = new Float32Array(width * height)
  for (let i = 0; i < grey.length; i++) {
    grey[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]
  }
  let sum = 0
  let sumSq = 0
  let n = 0
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x
      const l = grey[i - 1] + grey[i + 1] + grey[i - width] + grey[i + width] - 4 * grey[i]
      sum += l
      sumSq += l * l
      n++
    }
  }
  const variance = sumSq / n - (sum / n) ** 2
  return Math.round((variance / (variance + SHARPNESS_HALF)) * 1000) / 1000
}

async function thumbSharpness(db: IDBDatabase, id: string): Promise<number | null> {
  const blob = await getThumb(db, id)
  if (!blob) return null
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(bitmap, 0, 0)
    return sharpness(ctx.getImageData(0, 0, bitmap.width, bitmap.height).data, bitmap.width, bitmap.height)
  } finally {
    bitmap.close()
  }
}

// Near-identical shots from the face scan's image signatures, numbered from 1.
async function duplicateGroups(db: IDBDatabase): Promise<Map<string, number>> {
  const tx = db.transaction('appearanceScans', 'readonly')
  const store = tx.objectStore('appearanceScans')
  const [keys, scans, photos] = await Promise.all([
    request(store.getAllKeys()) as Promise<string[]>,
    request(store.getAll()) as Promise<AppearanceScan[]>,
    listPhotos(db),
  ])
  const time = new Map(photos.map((p) => [p.id, takenAtMs(p.takenAt)]))
  const moments = groupMoments(
    keys.flatMap((id, i) => (time.has(id) ? [{ id, time: time.get(id) ?? 0, signature: scans[i].signature }] : [])),
  )
  const group = new Map<string, number>()
  moments.forEach((ids, i) => ids.forEach((id) => group.set(id, i + 1)))
  return group
}

export type Sharpness = (db: IDBDatabase, id: string) => Promise<number | null>

export async function runPhotoQualityTool(
  db: IDBDatabase,
  input: Record<string, unknown>,
  measure: Sharpness = thumbSharpness,
): Promise<PhotoQualityResult> {
  const ids = input.photo_ids
  if (!Array.isArray(ids) || ids.length === 0 || ids.some((id) => typeof id !== 'string' || !PHOTO_ID.test(id))) {
    throw new ToolInputError('photo_ids')
  }
  const wanted = [...new Set(ids as string[])].slice(0, MAX_QUALITY_IDS)
  const [photos, groups] = await Promise.all([listPhotos(db), duplicateGroups(db)])
  const known = new Set(photos.map((p) => p.id))
  const out: PhotoQualityResult['photos'] = []
  for (const id of wanted) {
    if (!known.has(id)) continue
    const score = await measure(db, id)
    if (score === null) continue
    const group = groups.get(id)
    out.push({ id: id as `photo_${number}`, sharpness: score, ...(group ? { duplicate_group: group } : {}) })
  }
  if (out.length === 0) throw new ToolNotFound()
  return { photos: out }
}

export class ToolNotFound extends Error {}

// Without the search model there are no scene labels, so a scene filter can't be answered.
async function searchWithoutScenes(db: IDBDatabase, input: Record<string, unknown>): Promise<SearchPhotosResult> {
  if (input.scene !== '') throw new ToolInputError('scene')
  const personIds = input.person_ids
  const limit = input.limit
  if (!Array.isArray(personIds) || personIds.some((p) => typeof p !== 'string' || !/^P\d{1,6}$/.test(p))) {
    throw new ToolInputError('person_ids')
  }
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1) throw new ToolInputError('limit')
  const hits = await searchPhotos(db, null, '', { personIds: personIds as string[], limit: Math.min(limit, 200) })
  return {
    photos: hits.map((h) => ({
      id: h.id as `photo_${number}`,
      person_ids: h.personIds.slice(0, 50) as `P${number}`[],
      scenes: [],
    })),
  }
}

export function browserTools(db: IDBDatabase, embedTexts: EmbedTexts | null) {
  const run = (call: ToolCall): Promise<SearchPhotosResult | PhotoQualityResult> => {
    switch (call.name) {
      case 'search_photos':
        return embedTexts
          ? (runSearchPhotosTool(db, embedTexts, call.input) as Promise<SearchPhotosResult>)
          : searchWithoutScenes(db, call.input)
      case 'get_photo_quality':
        return runPhotoQualityTool(db, call.input)
      default:
        throw new ToolInputError('name')
    }
  }
  return async (call: ToolCall): Promise<ToolResultContent> => {
    try {
      return await run(call)
    } catch (err) {
      if (err instanceof ToolInputError) return { error: 'bad_input' }
      if (err instanceof ToolNotFound) return { error: 'not_found' }
      throw err
    }
  }
}
