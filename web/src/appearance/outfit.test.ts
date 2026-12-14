import { describe, expect, it } from 'vitest'
import { noisyCopy, randomUnit, rng } from '../faces/vectors.test-helpers.ts'
import { matchOutfits, OUTFIT_THRESHOLD, OUTFIT_WINDOW_MS, type OutfitExample } from './outfit.ts'

const rand = rng(7)
const dress = randomUnit(rand, 768)
const suit = randomUnit(rand, 768)
const hour = 60 * 60 * 1000
const t0 = Date.parse('2024-06-01T12:00:00Z')

const examples = (personId: string, outfit: Float32Array, at = t0): OutfitExample[] =>
  [0, 1, 2].map((i) => ({ personId, time: at + i * hour, vector: noisyCopy(outfit, 0.01, rand) }))
const body = (id: string, outfit: Float32Array, time = t0 + hour / 2, noise = 0.01) => ({
  id,
  photoId: `photo_${id}`,
  time,
  vector: noisyCopy(outfit, noise, rand),
})

describe('matchOutfits', () => {
  const known = [...examples('P1', dress), ...examples('P2', suit)]

  it('suggests the person whose outfit centroid is close enough', () => {
    const [match, ...rest] = matchOutfits([body('b1', dress)], known)
    expect(rest).toEqual([])
    expect(match).toMatchObject({ bodyId: 'b1', personId: 'P1' })
    expect(match.score).toBeGreaterThan(OUTFIT_THRESHOLD)
  })

  it('stays silent below the strict threshold', () => {
    expect(matchOutfits([body('b1', dress, t0, 0.03)], known)).toEqual([])
    expect(matchOutfits([body('b2', randomUnit(rand, 768))], known)).toEqual([])
  })

  it('only compares with the same event', () => {
    expect(matchOutfits([body('b1', dress, t0 + OUTFIT_WINDOW_MS + 3 * hour)], known)).toEqual([])
    expect(matchOutfits([body('b1', dress, t0 - 2 * 24 * hour)], examples('P1', dress))).toEqual([])
  })

  it('refuses when two people wear the same outfit', () => {
    const bridesmaids = [...examples('P1', dress), ...examples('P3', dress)]
    expect(matchOutfits([body('b1', dress)], bridesmaids)).toEqual([])
  })

  it('keeps one suggestion per person and photo, from the best body', () => {
    const a = { ...body('b1', dress, t0, 0.012), photoId: 'photo_x' }
    const b = { ...body('b2', dress, t0, 0.001), photoId: 'photo_x' }
    expect(matchOutfits([a, b], known).map((m) => m.bodyId)).toEqual(['b2'])
  })
})
