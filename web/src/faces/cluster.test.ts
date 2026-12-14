import { describe, expect, it } from 'vitest'
import {
  centroid,
  clusterFaces,
  cosine,
  type FaceVector,
  groupNewFaces,
  expectedCap,
  MAX_SAME_PERSON_THRESHOLD,
  MIN_SAME_PERSON_THRESHOLD,
  SAME_PERSON_THRESHOLD,
  thresholdForExpected,
} from './cluster.ts'
import { noisyCopy, randomUnit, rng } from './vectors.test-helpers.ts'

function identities(count: number, facesEach: number, seed: number, noise = 0.08) {
  const rand = rng(seed)
  const faces: FaceVector[] = []
  const truth = new Map<string, number>()
  const bases = Array.from({ length: count }, () => randomUnit(rand))
  bases.forEach((base, who) => {
    for (let i = 0; i < facesEach; i++) {
      const id = `f${who}_${i}`
      faces.push({ id, vector: noisyCopy(base, noise, rand) })
      truth.set(id, who)
    }
  })
  // Interleave so clustering can't rely on input order.
  const shuffle = rng(seed + 1)
  faces.sort(() => shuffle() - 0.5)
  return { faces, truth, bases }
}

function purity(groups: string[][], truth: Map<string, number>) {
  return groups.every((g) => new Set(g.map((id) => truth.get(id))).size === 1)
}

describe('clusterFaces', () => {
  it('recovers generated identities without mixing them', () => {
    const { faces, truth } = identities(8, 12, 7)
    const groups = clusterFaces(faces)
    expect(purity(groups, truth)).toBe(true)
    expect(groups).toHaveLength(8)
    expect(groups.flat().sort()).toEqual(faces.map((f) => f.id).sort())
  })

  it('keeps an outlier on its own', () => {
    const { faces, truth } = identities(3, 6, 11)
    const outlier = { id: 'stranger', vector: randomUnit(rng(99)) }
    truth.set('stranger', -1)
    const groups = clusterFaces([...faces, outlier])
    expect(groups).toContainEqual(['stranger'])
    expect(purity(groups, truth)).toBe(true)
  })

  it('splits less with a lower threshold and more with a higher one', () => {
    const { faces } = identities(4, 8, 3, 0.12)
    expect(clusterFaces(faces, 0.2).length).toBeLessThanOrEqual(clusterFaces(faces, 0.45).length)
    expect(clusterFaces(faces, 0.99)).toHaveLength(faces.length)
  })

  it('handles no faces', () => {
    expect(clusterFaces([])).toEqual([])
  })
})

describe('groupNewFaces', () => {
  it('adds new faces to known people and forms new people from the rest', () => {
    const { faces, truth, bases } = identities(3, 5, 21)
    const known = [
      { id: 'P1', centroid: centroid([bases[0]]) },
      { id: 'P2', centroid: centroid([bases[1]]) },
    ]
    const { assigned, newGroups } = groupNewFaces(faces, known)
    for (const [faceId, personId] of assigned) {
      expect(truth.get(faceId)).toBe(personId === 'P1' ? 0 : 1)
    }
    expect(assigned.size).toBe(10)
    expect(newGroups).toHaveLength(1)
    expect(newGroups[0].every((id) => truth.get(id) === 2)).toBe(true)
  })
})

describe('thresholdForExpected', () => {
  // Noisy enough that the default threshold splits some people into several groups.
  const noisy = identities(6, 10, 31, 0.12)

  it('merges over-split people down to at most 10% over the count, without mixing them', () => {
    expect(clusterFaces(noisy.faces).length).toBeGreaterThan(expectedCap(6))
    const after = clusterFaces(noisy.faces, thresholdForExpected(noisy.faces, [], 6))
    expect(after.length).toBeLessThanOrEqual(expectedCap(6))
    expect(purity(after, noisy.truth)).toBe(true)
  })

  it('splits look-alikes the default fuses, landing between the count and +10%', () => {
    const rand = rng(41)
    const faces: FaceVector[] = []
    const truth = new Map<string, number>()
    for (let family = 0; family < 3; family++) {
      const shared = randomUnit(rand)
      for (let sibling = 0; sibling < 2; sibling++) {
        const who = family * 2 + sibling
        const base = noisyCopy(shared, 0.09, rand)
        for (let i = 0; i < 8; i++) {
          faces.push({ id: `f${who}_${i}`, vector: noisyCopy(base, 0.03, rand) })
          truth.set(`f${who}_${i}`, who)
        }
      }
    }
    expect(clusterFaces(faces).length).toBe(3)
    const t = thresholdForExpected(faces, [], 6)
    expect(t).toBeGreaterThan(SAME_PERSON_THRESHOLD)
    const after = clusterFaces(faces, t)
    expect(after.length).toBeGreaterThanOrEqual(6)
    expect(after.length).toBeLessThanOrEqual(expectedCap(6))
    expect(purity(after, truth)).toBe(true)
  })

  it('stays within its bounds when the guess is far off', () => {
    expect(thresholdForExpected(noisy.faces, [], 500)).toBeCloseTo(MAX_SAME_PERSON_THRESHOLD, 5)
    expect(thresholdForExpected(noisy.faces, [], 1)).toBeCloseTo(MIN_SAME_PERSON_THRESHOLD, 5)
  })

  it('leaves the default when existing people already fill the count', () => {
    const people = noisy.bases.map((b, i) => ({ id: `P${i + 1}`, centroid: b }))
    expect(thresholdForExpected(noisy.faces, people, 6)).toBe(SAME_PERSON_THRESHOLD)
  })

  it('allows 10% over, rounded down, and never less than the count itself', () => {
    expect([1, 9, 10, 40, 95].map(expectedCap)).toEqual([1, 9, 11, 44, 104])
  })
})

describe('vectors', () => {
  it('centroid is unit length and cosine of a unit vector with itself is 1', () => {
    const rand = rng(5)
    const c = centroid([randomUnit(rand), randomUnit(rand)])
    expect(cosine(c, c)).toBeCloseTo(1, 5)
  })
})
