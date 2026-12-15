import { listPhotoPeople } from '../appearance/storage.ts'
import { listPeople } from '../faces/storage.ts'
import { distinct, loadSameShot } from '../day/duplicates.ts'
import { dayIndex } from '../day/storage.ts'
import { listPhotos } from '../library/storage.ts'
import { type EmbedTexts, neutralVectors, sceneVectors } from './clip.ts'
import { rankByText, type SceneVectors, sceneLabels } from './rank.ts'
import { SCENE_LABELS, type SceneLabel } from './scenes.ts'
import { listEmbeddings } from './storage.ts'

export type SearchFilters = { personIds?: string[]; limit?: number }
export type SearchHit = { id: string; score: number | null; personIds: string[]; scenes: SceneLabel[] }

type Index = {
  order: string[]
  // Position by capture time, only for photos whose time came from the camera.
  timeOrder: Map<string, number>
  vectors: Map<string, Float32Array>
  present: Map<string, Set<string>>
  shown: Map<string, string[]>
  scenes: SceneVectors | null
}

const byNumber = (a: string, b: string) => Number(a.slice(1)) - Number(b.slice(1))

// Confirmed presence only. Hidden people (strangers, staff) can be filtered on but are left off results.
// Without `embedTexts` (word search off) photos get no scene labels.
async function loadIndex(db: IDBDatabase, embedTexts: EmbedTexts | null): Promise<Index> {
  const [photos, embeddings, presence, people, scenes] = await Promise.all([
    listPhotos(db),
    listEmbeddings(db),
    listPhotoPeople(db),
    listPeople(db),
    embedTexts ? sceneVectors(embedTexts) : null,
  ])
  const hidden = new Set(people.filter((p) => p.hidden).map((p) => p.id))
  const present = new Map<string, Set<string>>()
  for (const r of presence) {
    if (r.status !== 'confirmed') continue
    const set = present.get(r.photoId) ?? new Set()
    present.set(r.photoId, set.add(r.personId))
  }
  const shown = new Map([...present].map(([id, ps]) => [id, [...ps].filter((p) => !hidden.has(p)).sort(byNumber)]))
  return {
    order: photos.map((p) => p.id),
    timeOrder: new Map(photos.filter((p) => p.timeSource === 'camera').map((p, i) => [p.id, i])),
    vectors: new Map(embeddings.map((e) => [e.id, e.vector])),
    present,
    shown,
    scenes,
  }
}

function withEveryone(index: Index, photoId: string, personIds: string[]): boolean {
  const present = index.present.get(photoId)
  return personIds.every((p) => present?.has(p))
}

function toHit(index: Index, id: string, score: number | null): SearchHit {
  const vector = index.vectors.get(id)
  return {
    id,
    score,
    personIds: index.shown.get(id) ?? [],
    scenes: vector && index.scenes ? sceneLabels(vector, index.scenes).map((s) => s.label) : [],
  }
}

// Hits carry no scene labels: embedding every scene prompt would slow the first search for nothing.
// Ranked by similarity to `text`; with no text, every photo with the people in it, oldest first.
export async function searchPhotos(
  db: IDBDatabase,
  embedTexts: EmbedTexts | null,
  text: string,
  { personIds = [], limit = 200 }: SearchFilters = {},
): Promise<SearchHit[]> {
  const query = embedTexts ? text.trim() : ''
  const index = await loadIndex(db, null)
  if (!query || !embedTexts) {
    return index.order
      .filter((id) => withEveryone(index, id, personIds))
      .slice(0, limit)
      .map((id) => toHit(index, id, null))
  }
  const [[vector], neutral] = await Promise.all([embedTexts([`a photo of ${query}`]), neutralVectors(embedTexts)])
  const candidates = [...index.vectors]
    .filter(([id]) => withEveryone(index, id, personIds))
    .map(([id, v]) => ({ id, vector: v }))
  return rankByText(vector, neutral, candidates)
    .slice(0, limit)
    .map((s) => toHit(index, s.id, s.score))
}

export async function sceneSummary(db: IDBDatabase, embedTexts: EmbedTexts): Promise<Partial<Record<SceneLabel, number>>> {
  const [index, scenes] = await Promise.all([loadIndex(db, embedTexts), sceneVectors(embedTexts)])
  const counts: Partial<Record<SceneLabel, number>> = {}
  for (const v of index.vectors.values()) {
    for (const { label } of sceneLabels(v, scenes)) counts[label] = (counts[label] ?? 0) + 1
  }
  return counts
}

// The agent's `search_photos` browser tool (server/routers/agent.py). Results carry ids and scene
// labels only, within the server's limits.
export type SearchPhotosInput = { part: number; scene: SceneLabel | ''; person_ids: string[]; limit: number }
export type SearchPhotosResult = {
  total: number
  photos: { id: string; part?: number; order?: number; person_ids: string[]; scenes: SceneLabel[] }[]
}

const MAX_TOOL_LIMIT = 200
const MAX_PERSON_IDS = 50

export class ToolInputError extends Error {}

export function parseSearchPhotosInput(input: Record<string, unknown>): SearchPhotosInput {
  const { part = 0, scene, person_ids: personIds, limit } = input
  if (typeof part !== 'number' || !Number.isInteger(part) || part < 0) throw new ToolInputError('part')
  if (scene !== '' && !SCENE_LABELS.includes(scene as SceneLabel)) throw new ToolInputError('scene')
  if (!Array.isArray(personIds) || personIds.some((p) => typeof p !== 'string' || !/^P\d{1,6}$/.test(p))) {
    throw new ToolInputError('person_ids')
  }
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1) throw new ToolInputError('limit')
  return { part, scene: scene as SceneLabel | '', person_ids: personIds as string[], limit: Math.min(limit, MAX_TOOL_LIMIT) }
}

// Without `embedTexts` (word search off) there are no scene labels, so a scene filter is bad input.
// Photos in parts the user skipped are left out; the rest come in day order.
export async function runSearchPhotosTool(
  db: IDBDatabase,
  embedTexts: EmbedTexts | null,
  input: Record<string, unknown>,
): Promise<SearchPhotosResult> {
  const { part, scene, person_ids: personIds, limit } = parseSearchPhotosInput(input)
  if (scene && !embedTexts) throw new ToolInputError('scene')
  const [index, scenes, day] = await Promise.all([
    loadIndex(db, embedTexts),
    embedTexts ? sceneVectors(embedTexts) : null,
    dayIndex(db),
  ])
  if (part > day.parts.length) throw new ToolInputError('part')
  const rank = (id: string) => day.rank.get(id) ?? Infinity
  let ids = index.order
    .filter((id) => !day.skipped.has(id) && (!part || day.number.get(id) === part))
    .filter((id) => withEveryone(index, id, personIds))
    .sort((a, b) => rank(a) - rank(b))
  if (scene && scenes) {
    const scored = ids.flatMap((id) => {
      const v = index.vectors.get(id)
      const match = v && sceneLabels(v, scenes).find((s) => s.label === scene)
      return match ? [{ id, p: match.probability }] : []
    })
    ids = scored.sort((a, b) => b.p - a.p).map((s) => s.id)
  }
  ids = distinct(ids, await loadSameShot(db, day.rank))
  return {
    total: ids.length,
    photos: ids.slice(0, limit).map((id) => {
      const h = toHit(index, id, null)
      const order = index.timeOrder.get(id)
      const partNumber = day.number.get(id)
      return {
        id,
        ...(partNumber === undefined ? {} : { part: partNumber }),
        ...(order === undefined ? {} : { order }),
        person_ids: h.personIds.slice(0, MAX_PERSON_IDS),
        scenes: h.scenes,
      }
    }),
  }
}
