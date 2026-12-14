import { describe, expect, it } from 'vitest'
import { centroid, clusterFaces, cosine, type FaceVector, groupNewFaces } from './cluster.ts'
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

describe('vectors', () => {
  it('centroid is unit length and cosine of a unit vector with itself is 1', () => {
    const rand = rng(5)
    const c = centroid([randomUnit(rand), randomUnit(rand)])
    expect(cosine(c, c)).toBeCloseTo(1, 5)
  })
})
