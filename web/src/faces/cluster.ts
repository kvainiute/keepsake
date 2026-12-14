import { normalize } from './align.ts'

export type FaceVector = { id: string; vector: Float32Array }
export type PersonCentroid = { id: string; centroid: Float32Array }

// Cosine similarity to a unit-length cluster centroid. Pairwise SFace verification uses 0.363;
// a centroid sits closer to its members, so this is set higher. On a real wedding 0.45 fused the
// couple into one person and 0.5 kept them apart.
export const SAME_PERSON_THRESHOLD = 0.5

// A head count only ever splits: one-off guests make every event look over-split, and lowering the
// threshold to absorb them fuses the people seen most.
export const MIN_SAME_PERSON_THRESHOLD = SAME_PERSON_THRESHOLD
export const MAX_SAME_PERSON_THRESHOLD = 0.6
const THRESHOLD_STEP = 0.025

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i]
  return dot
}

export function centroid(vectors: ArrayLike<number>[]): Float32Array {
  const sum = new Float32Array(vectors[0]?.length ?? 0)
  for (const v of vectors) for (let i = 0; i < sum.length; i++) sum[i] += v[i]
  return normalize(sum)
}

type Cluster = { ids: string[]; sum: Float32Array; centroid: Float32Array }

// Greedy centroid clustering, then merge clusters whose centroids agree, then one pass that moves
// each face to its best centroid so early, order-dependent choices are corrected.
export function clusterFaces(faces: FaceVector[], threshold = SAME_PERSON_THRESHOLD): string[][] {
  if (faces.length === 0) return []
  const dims = faces[0].vector.length
  const clusters: Cluster[] = []

  for (const face of faces) {
    const best = bestMatch(face.vector, clusters.map((c) => c.centroid))
    if (best && best.score >= threshold) addTo(clusters[best.index], face)
    else {
      const c: Cluster = { ids: [], sum: new Float32Array(dims), centroid: face.vector }
      addTo(c, face)
      clusters.push(c)
    }
  }

  for (;;) {
    let pair: [number, number] | null = null
    let bestScore = threshold
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const s = cosine(clusters[i].centroid, clusters[j].centroid)
        if (s >= bestScore) {
          bestScore = s
          pair = [i, j]
        }
      }
    }
    if (!pair) break
    const [i, j] = pair
    const merged = clusters[i]
    merged.ids.push(...clusters[j].ids)
    for (let k = 0; k < dims; k++) merged.sum[k] += clusters[j].sum[k]
    merged.centroid = normalize(merged.sum)
    clusters.splice(j, 1)
  }

  const centroids = clusters.map((c) => c.centroid)
  const groups: string[][] = clusters.map(() => [])
  const singles: string[][] = []
  for (const face of faces) {
    const best = bestMatch(face.vector, centroids)
    if (best && best.score >= threshold) groups[best.index].push(face.id)
    else singles.push([face.id])
  }
  return [...groups.filter((g) => g.length > 0), ...singles]
}

export type Grouping = { assigned: Map<string, string>; newGroups: string[][] }

// New faces join an existing person when close enough to that person's centroid; the rest are
// clustered among themselves. Faces that already belong to someone are never moved.
export function groupNewFaces(
  newFaces: FaceVector[],
  people: PersonCentroid[],
  threshold = SAME_PERSON_THRESHOLD,
): Grouping {
  const assigned = new Map<string, string>()
  const rest: FaceVector[] = []
  const centroids = people.map((p) => p.centroid)
  for (const face of newFaces) {
    const best = bestMatch(face.vector, centroids)
    if (best && best.score >= threshold) assigned.set(face.id, people[best.index].id)
    else rest.push(face)
  }
  return { assigned, newGroups: clusterFaces(rest, threshold) }
}

// Aim a little over the user's head count, never under: extra groups are easy to merge back, two
// people fused into one are not.
export const EXPECTED_OVERSHOOT = 0.1

export function expectedCap(expected: number): number {
  return Math.max(expected, Math.floor(expected * (1 + EXPECTED_OVERSHOOT)))
}

// The strictest threshold in [floor, ceiling] at which existing people plus new groups stay within
// expectedCap(expected). Falls back to the default when existing people already fill the cap.
export function thresholdForExpected(
  newFaces: FaceVector[],
  people: PersonCentroid[],
  expected: number,
  { floor = MIN_SAME_PERSON_THRESHOLD, ceiling = MAX_SAME_PERSON_THRESHOLD } = {},
): number {
  const cap = expectedCap(expected)
  if (people.length >= cap) return SAME_PERSON_THRESHOLD
  for (let t = ceiling; t > floor; t -= THRESHOLD_STEP) {
    if (people.length + groupNewFaces(newFaces, people, t).newGroups.length <= cap) return t
  }
  return floor
}

function addTo(c: Cluster, face: FaceVector) {
  c.ids.push(face.id)
  for (let k = 0; k < c.sum.length; k++) c.sum[k] += face.vector[k]
  c.centroid = normalize(c.sum)
}

function bestMatch(v: Float32Array, centroids: Float32Array[]): { index: number; score: number } | null {
  let best: { index: number; score: number } | null = null
  for (let i = 0; i < centroids.length; i++) {
    const score = cosine(v, centroids[i])
    if (!best || score > best.score) best = { index: i, score }
  }
  return best
}
