import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { noisyCopy, randomUnit, rng } from '../faces/vectors.test-helpers.ts'
import { addPhoto, clearLibrary, done, openLibrary } from '../library/storage.ts'
import { type EmbedImage, type EmbedTexts, embedLibrary } from './clip.ts'
import { CLIP_MODEL } from './protocol.ts'
import { NEUTRAL_PROMPTS, normalize } from './rank.ts'
import { SCENE_LABELS, type SceneLabel, scenePrompts } from './scenes.ts'
import { runSearchPhotosTool, sceneSummary, searchPhotos, ToolInputError } from './search.ts'
import { getWordSearch, isPhone, listEmbeddings, saveEmbedding, setWordSearch, unembeddedPhotoIds } from './storage.ts'

let dbName: string
let n = 0
beforeEach(() => {
  dbName = `test-search-${++n}`
})

const rand = rng(11)
const sceneBase = new Map(SCENE_LABELS.map((l) => [l, randomUnit(rand, 512)]))
const textVectors = new Map<string, Float32Array>()
for (const label of SCENE_LABELS) for (const p of scenePrompts(label)) textVectors.set(p, sceneBase.get(label) as Float32Array)
// Every photo also looks like "a photo", as real ones do; the query has to beat that.
const anyPhoto = randomUnit(rand, 512)
for (const p of NEUTRAL_PROMPTS) textVectors.set(p, anyPhoto)

// Generated vectors stand in for CLIP: every prompt for a scene maps to that scene's vector.
function fakeEmbedTexts(): EmbedTexts & { calls: string[][] } {
  const calls: string[][] = []
  const fn = async (texts: string[]) => {
    calls.push(texts)
    return texts.map((t) => textVectors.get(t) ?? randomUnit(rand, 512))
  }
  return Object.assign(fn, { calls })
}

const near = (label: SceneLabel) => {
  const scene = noisyCopy(sceneBase.get(label) as Float32Array, 0.02, rand)
  return normalize(Array.from(scene, (v, i) => 0.8 * v + 0.6 * anyPhoto[i]))
}

async function library(count: number) {
  const db = await openLibrary(dbName)
  for (let i = 0; i < count; i++) {
    await addPhoto(db, {
      contentHash: `hash-${i}`,
      takenAt: `2024-06-${String(i + 1).padStart(2, '0')}T10:00:00`,
      timeSource: 'camera',
      width: 4000,
      height: 3000,
      thumb: new Uint8Array([0xff, 0xd8, i, 0xff, 0xd9]).buffer,
      thumbWidth: 512,
      thumbHeight: 384,
    })
  }
  return db
}

async function addPeople(db: IDBDatabase, people: { id: string; name?: string; hidden?: boolean }[], presence: [string, string, string][]) {
  const tx = db.transaction(['people', 'photoPeople'], 'readwrite')
  for (const p of people) tx.objectStore('people').put({ id: p.id, name: p.name ?? '', createdAt: 0, hidden: p.hidden })
  for (const [photoId, personId, status] of presence) {
    tx.objectStore('photoPeople').put({ photoId, personId, source: 'face', status, score: 1, updatedAt: 0 })
  }
  await done(tx)
}

describe('embedding storage', () => {
  it('embeds each photo once and is cleared with the library', async () => {
    const db = await library(3)
    const seen: number[] = []
    const embed: EmbedImage = async (blob) => {
      seen.push(blob.size)
      return randomUnit(rand, 512)
    }
    expect(await embedLibrary(db, embed)).toEqual({ total: 3, done: 3, failed: 0 })
    expect(await embedLibrary(db, embed)).toEqual({ total: 0, done: 0, failed: 0 })
    expect(seen).toHaveLength(3)
    const stored = await listEmbeddings(db)
    expect(stored.map((e) => e.id).sort()).toEqual(['photo_1', 'photo_2', 'photo_3'])
    expect(stored[0].vector).toBeInstanceOf(Float32Array)
    expect(stored[0].vector).toHaveLength(512)

    await clearLibrary(db)
    expect(await listEmbeddings(db)).toEqual([])
  })

  it('counts a failed photo and tries it again next time', async () => {
    const db = await library(2)
    let calls = 0
    const flaky: EmbedImage = async () => {
      if (calls++ === 0) throw new Error('boom')
      return randomUnit(rand, 512)
    }
    expect(await embedLibrary(db, flaky)).toEqual({ total: 2, done: 2, failed: 1 })
    expect(await unembeddedPhotoIds(db)).toEqual(['photo_1'])
  })

  it('re-embeds photos stored under another model and skips photos no longer in the library', async () => {
    const db = await library(2)
    const tx = db.transaction('clipEmbeddings', 'readwrite')
    tx.objectStore('clipEmbeddings').put({ id: 'photo_1', model: 'older-model', vector: new Float32Array(512) })
    await done(tx)
    expect(await unembeddedPhotoIds(db)).toEqual(['photo_1', 'photo_2'])
    await saveEmbedding(db, 'photo_9', randomUnit(rand, 512))
    expect((await listEmbeddings(db)).every((e) => e.model === CLIP_MODEL && e.id !== 'photo_9')).toBe(true)
  })
})

describe('word search setting', () => {
  it('is unset until chosen, then remembered', async () => {
    const db = await library(1)
    expect(await getWordSearch(db)).toBeNull()
    await setWordSearch(db, false)
    expect(await getWordSearch(db)).toBe(false)
  })

  it('treats phones as phones and laptops as laptops', () => {
    const nav = (userAgent: string, mobile?: boolean) =>
      ({ userAgent, userAgentData: mobile === undefined ? undefined : { mobile } }) as unknown as Navigator
    expect(isPhone(nav('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148'))).toBe(true)
    expect(isPhone(nav('Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile Safari/537.36', true))).toBe(true)
    expect(isPhone(nav('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15'))).toBe(false)
    expect(isPhone(nav('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0', false))).toBe(false)
  })
})

describe('searchPhotos', () => {
  async function wedding() {
    const db = await library(5)
    const vectors = [near('rings'), near('dancing'), near('dancing'), near('cake'), near('rings')]
    for (const [i, v] of vectors.entries()) await saveEmbedding(db, `photo_${i + 1}`, v)
    await addPeople(db, [{ id: 'P3', name: 'Anna Example' }, { id: 'P4' }, { id: 'P9', hidden: true }], [
      ['photo_2', 'P3', 'confirmed'],
      ['photo_3', 'P3', 'confirmed'],
      ['photo_3', 'P4', 'confirmed'],
      ['photo_3', 'P9', 'confirmed'],
      ['photo_4', 'P3', 'suggested'],
    ])
    return db
  }

  it('finds photos by text, best first, with their people', async () => {
    const db = await wedding()
    const hits = await searchPhotos(db, fakeEmbedTexts(), 'rings')
    expect(hits.map((h) => h.id).sort()).toEqual(['photo_1', 'photo_5'])
    expect(hits[0].score).toBeGreaterThanOrEqual(hits[1].score as number)
  })

  it('combines text with people, who must all be in the photo', async () => {
    const db = await wedding()
    const embed = fakeEmbedTexts()
    expect((await searchPhotos(db, embed, 'dancing', { personIds: ['P3'] })).map((h) => h.id).sort()).toEqual([
      'photo_2',
      'photo_3',
    ])
    const both = await searchPhotos(db, embed, 'dancing', { personIds: ['P3', 'P4'] })
    expect(both.map((h) => h.id)).toEqual(['photo_3'])
    expect(both[0].personIds).toEqual(['P3', 'P4'])
  })

  it('lists every photo with the people in date order when there is no text', async () => {
    const db = await wedding()
    const hits = await searchPhotos(db, fakeEmbedTexts(), '  ', { personIds: ['P3'] })
    expect(hits.map((h) => [h.id, h.score])).toEqual([
      ['photo_2', null],
      ['photo_3', null],
    ])
  })

  it('filters by people without the search model when word search is off', async () => {
    const db = await wedding()
    const hits = await searchPhotos(db, null, 'dancing', { personIds: ['P3', 'P4'] })
    expect(hits.map((h) => [h.id, h.score, h.scenes])).toEqual([['photo_3', null, []]])
  })

  it('embeds the neutral prompts once per text model, and no scene prompts', async () => {
    const db = await wedding()
    const embed = fakeEmbedTexts()
    await searchPhotos(db, embed, 'rings')
    await searchPhotos(db, embed, 'cake')
    expect(embed.calls.filter((c) => c.includes(NEUTRAL_PROMPTS[0]))).toHaveLength(1)
    expect(embed.calls.filter((c) => c.includes(scenePrompts('rings')[1]))).toHaveLength(0)
    await sceneSummary(db, embed)
    await sceneSummary(db, embed)
    expect(embed.calls.filter((c) => c.includes(scenePrompts('rings')[1]))).toHaveLength(1)
  })

  it('answers the agent tool with ids and known scene labels only', async () => {
    const db = await wedding()
    const result = await runSearchPhotosTool(db, fakeEmbedTexts(), { scene: 'dancing', person_ids: ['P3'], limit: 10 })
    const hit = { id: expect.stringMatching(/^photo_[23]$/), part: expect.any(Number), order: expect.any(Number), person_ids: expect.any(Array), scenes: expect.arrayContaining(['dancing']) }
    expect(result).toEqual({ total: 2, photos: [hit, hit] })
    const json = JSON.stringify(result)
    expect(json).not.toContain('P9')
    expect(json).not.toMatch(/anna|example/i)
    for (const photo of result.photos) {
      expect(Object.keys(photo).sort()).toEqual(['id', 'order', 'part', 'person_ids', 'scenes'])
      for (const s of photo.scenes) expect(SCENE_LABELS).toContain(s)
    }

    const any = await runSearchPhotosTool(db, fakeEmbedTexts(), { scene: '', person_ids: [], limit: 2 })
    expect(any.photos.map((p) => p.id)).toEqual(['photo_1', 'photo_2'])
    expect(any.photos.map((p) => p.order)).toEqual([0, 1])
    expect(any.total).toBeGreaterThan(2)
  })

  it('rejects tool input outside the contract', async () => {
    const db = await wedding()
    const embed = fakeEmbedTexts()
    for (const input of [
      { scene: 'Anna', person_ids: [], limit: 5 },
      { scene: '', person_ids: ['Anna'], limit: 5 },
      { scene: '', person_ids: [], limit: 0 },
      { scene: '', person_ids: 'P3', limit: 5 },
    ]) {
      await expect(runSearchPhotosTool(db, embed, input)).rejects.toBeInstanceOf(ToolInputError)
    }
  })

  it('counts scenes across the library for the agent summary', async () => {
    const db = await wedding()
    const summary = await sceneSummary(db, fakeEmbedTexts())
    expect(summary).toEqual({ rings: 2, dancing: 2, cake: 1 })
    expect(JSON.stringify(summary)).not.toMatch(/anna|example/i)
  })
})

describe('scene labels', () => {
  it('match the server list when the server defines one', () => {
    const files = import.meta.glob<string>('../../../server/pseudonymous.py', { query: '?raw', import: 'default', eager: true })
    const source = Object.values(files)[0] ?? ''
    const block = source.match(/SCENE_LABELS[^=]*=\s*\(([\s\S]*?)\n\)/)
    if (!block) return
    const server = [...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1])
    expect([...SCENE_LABELS]).toEqual(server)
  })
})
