import { describe, expect, it } from 'vitest'
import { noisyCopy, randomUnit, rng } from '../faces/vectors.test-helpers.ts'
import { normalize } from './rank.ts'
import { centerCrop, END_OF_TEXT, MAX_TOKENS, padBatch, toClipInput } from './preprocess.ts'
import { MAX_SCENES_PER_PHOTO, parseQuery, rankByText, type SceneVectors, sceneLabels } from './rank.ts'
import { SCENE_LABELS } from './scenes.ts'

const rand = rng(7)

describe('rankByText', () => {
  const query = randomUnit(rand, 512)
  const neutral = [randomUnit(rand, 512)]
  const mix = (a: Float32Array, b: Float32Array, wa: number) => normalize(Array.from(a, (v, i) => wa * v + (1 - wa) * b[i]))

  it('keeps photos the query fits better than a neutral caption and close to the best match', () => {
    const ranked = rankByText(query, neutral, [
      { id: 'photo_1', vector: mix(query, neutral[0], 0.75) },
      { id: 'photo_5', vector: mix(query, neutral[0], 0.6) },
      { id: 'photo_2', vector: neutral[0] },
      { id: 'photo_3', vector: mix(query, neutral[0], 0.8) },
      { id: 'photo_4', vector: mix(neutral[0], randomUnit(rand, 512), 0.7) },
    ])
    expect(ranked.map((r) => r.id)).toEqual(['photo_3', 'photo_1'])
  })

  it('returns nothing when no photo fits the query', () => {
    expect(rankByText(query, neutral, [{ id: 'photo_1', vector: mix(neutral[0], randomUnit(rand, 512), 0.7) }])).toEqual([])
  })
})

describe('sceneLabels', () => {
  const scenes: SceneVectors = new Map(SCENE_LABELS.map((l) => [l, randomUnit(rand, 512)]))

  it('tags a photo with the label it is closest to', () => {
    const photo = noisyCopy(scenes.get('rings') as Float32Array, 0.03, rand)
    expect(sceneLabels(photo, scenes)[0].label).toBe('rings')
  })

  it('emits only known labels, at most a few per photo', () => {
    for (let i = 0; i < 20; i++) {
      const labels = sceneLabels(randomUnit(rand, 512), scenes)
      expect(labels.length).toBeLessThanOrEqual(MAX_SCENES_PER_PHOTO)
      for (const l of labels) expect(SCENE_LABELS).toContain(l.label)
    }
  })
})

describe('parseQuery', () => {
  const people = [
    { id: 'P3', name: 'Anna' },
    { id: 'P4', name: 'Anna Maria' },
    { id: 'P7', name: '' },
  ]

  it('takes person ids out of the text', () => {
    expect(parseQuery('P3 dancing', people)).toEqual({ text: 'dancing', personIds: ['P3'] })
  })

  it('matches local names, longest first, case-insensitively', () => {
    expect(parseQuery('anna maria and P7 cutting the cake', people)).toEqual({
      text: 'and cutting the cake',
      personIds: ['P7', 'P4'],
    })
  })

  it('keeps an unknown id as a filter so it finds nothing rather than everything', () => {
    expect(parseQuery('P99 rings', people).personIds).toEqual(['P99'])
  })

  it('leaves ids inside words alone', () => {
    expect(parseQuery('MP3 player', people)).toEqual({ text: 'MP3 player', personIds: [] })
  })
})

describe('CLIP preprocessing', () => {
  it('fills 224px from the short side and centres the crop', () => {
    const crop = centerCrop(512, 384)
    expect(crop.h).toBe(224)
    expect(crop.w).toBeCloseTo(298.667, 3)
    expect(crop.x).toBeCloseTo(-37.333, 3)
    expect(crop.y).toBe(0)
    expect(centerCrop(384, 512).x).toBe(0)
  })

  it('normalises RGBA into CHW planes', () => {
    const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255])
    const out = toClipInput(rgba, 2)
    expect(out.length).toBe(12)
    expect(out[0]).toBeCloseTo((1 - 0.48145466) / 0.26862954, 5)
    expect(out[1]).toBeCloseTo(-0.48145466 / 0.26862954, 5)
    expect(out[2 * 4 + 1]).toBeCloseTo((1 - 0.40821073) / 0.27577711, 5)
  })

  it('pads a batch with end-of-text and truncates long prompts', () => {
    const { ids, length } = padBatch([[1, 2, END_OF_TEXT], [1, END_OF_TEXT]])
    expect(length).toBe(3)
    expect([...ids].map(Number)).toEqual([1, 2, END_OF_TEXT, 1, END_OF_TEXT, END_OF_TEXT])
    const long = padBatch([Array.from({ length: 100 }, (_, i) => i)])
    expect(long.length).toBe(MAX_TOKENS)
    expect(Number(long.ids[MAX_TOKENS - 1])).toBe(END_OF_TEXT)
  })
})
