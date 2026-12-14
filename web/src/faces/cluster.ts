import { normalize } from './align.ts'

export type FaceVector = { id: string; vector: Float32Array; photoId?: string }
export type PersonFaces = { id: string; faces: FaceVector[] }

// Mean cosine similarity between every face of one group and every face of the other. Tuned on
// 855 labelled wedding photos: 0.25 kept 97.5% of merges correct and the couple apart, lower
// thresholds started joining different guests.
export const SAME_PERSON_THRESHOLD = 0.25

// A head count only ever splits: one-off guests make every event look over-split, and lowering the
// threshold to absorb them fuses the people seen most.
export const MIN_SAME_PERSON_THRESHOLD = SAME_PERSON_THRESHOLD
export const MAX_SAME_PERSON_THRESHOLD = 0.4
const THRESHOLD_STEP = 0.025

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i]
  return dot
}

export function centroid(vectors: ArrayLike<number>[]): Float32Array {
  return normalize(sum(vectors))
}

export function sum(vectors: ArrayLike<number>[]): Float32Array {
  const out = new Float32Array(vectors[0]?.length ?? 0)
  for (const v of vectors) for (let i = 0; i < out.length; i++) out[i] += v[i]
  return out
}

// For unit vectors, the mean pairwise cosine between two groups is the dot product of their sums
// divided by both sizes.
export function meanSimilarity(a: { sum: ArrayLike<number>; count: number }, b: { sum: ArrayLike<number>; count: number }) {
  return cosine(a.sum, b.sum) / (a.count * b.count)
}

export type Grouping = { assigned: Map<string, string>; newGroups: string[][] }

type Cluster = { faces: FaceVector[]; personId?: string; photos: Set<string> }

const shares = (a: Set<string>, b: Set<string>) => {
  for (const p of a) if (b.has(p)) return true
  return false
}

// Average-linkage clustering. Existing people start as groups that may take new faces but never
// merge with each other, and two faces from one photo never end up in the same group.
export function groupNewFaces(newFaces: FaceVector[], people: PersonFaces[], threshold = SAME_PERSON_THRESHOLD): Grouping {
  const clusters: Cluster[] = [
    ...people.map((p) => ({ faces: p.faces, personId: p.id, photos: photosOf(p.faces) })),
    ...newFaces.map((f) => ({ faces: [f], photos: photosOf([f]) })),
  ]
  const n = clusters.length
  const sums = clusters.map((c) => sum(c.faces.map((f) => f.vector)))
  const size = clusters.map((c) => c.faces.length)
  const S = new Float32Array(n * n)
  const blocked = (i: number, j: number) =>
    (clusters[i].personId !== undefined && clusters[j].personId !== undefined) || shares(clusters[i].photos, clusters[j].photos)
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const s = blocked(i, j) ? -Infinity : cosine(sums[i], sums[j]) / (size[i] * size[j])
      S[i * n + j] = s
      S[j * n + i] = s
    }
  }

  const alive = new Uint8Array(n).fill(1)
  const rowBest = new Float32Array(n)
  const rowArg = new Int32Array(n)
  const recompute = (i: number) => {
    let best = -Infinity
    let arg = -1
    for (let k = 0; k < n; k++) {
      if (k !== i && alive[k] && S[i * n + k] > best) {
        best = S[i * n + k]
        arg = k
      }
    }
    rowBest[i] = best
    rowArg[i] = arg
  }
  for (let i = 0; i < n; i++) recompute(i)

  for (;;) {
    let i = -1
    let best = -Infinity
    for (let k = 0; k < n; k++) {
      if (alive[k] && rowBest[k] > best) {
        best = rowBest[k]
        i = k
      }
    }
    if (i < 0 || best < threshold) break
    let j = rowArg[i]
    // Keep an existing person's slot so their id survives the merge.
    if (clusters[j].personId !== undefined) [i, j] = [j, i]
    for (let k = 0; k < n; k++) {
      if (!alive[k] || k === i || k === j) continue
      const a = S[i * n + k]
      const b = S[j * n + k]
      const s = a === -Infinity || b === -Infinity ? -Infinity : (size[i] * a + size[j] * b) / (size[i] + size[j])
      S[i * n + k] = s
      S[k * n + i] = s
    }
    alive[j] = 0
    size[i] += size[j]
    clusters[i].faces = [...clusters[i].faces, ...clusters[j].faces]
    for (const p of clusters[j].photos) clusters[i].photos.add(p)
    for (let k = 0; k < n; k++) {
      if (alive[k] && (k === i || rowArg[k] === i || rowArg[k] === j || S[k * n + i] > rowBest[k])) recompute(k)
    }
  }

  const fresh = new Set(newFaces.map((f) => f.id))
  const assigned = new Map<string, string>()
  const newGroups: string[][] = []
  for (let i = 0; i < n; i++) {
    if (!alive[i]) continue
    const { personId, faces } = clusters[i]
    if (personId === undefined) newGroups.push(faces.map((f) => f.id))
    else for (const f of faces) if (fresh.has(f.id)) assigned.set(f.id, personId)
  }
  return { assigned, newGroups: newGroups.sort((a, b) => b.length - a.length) }
}

export function clusterFaces(faces: FaceVector[], threshold = SAME_PERSON_THRESHOLD): string[][] {
  return groupNewFaces(faces, [], threshold).newGroups
}

function photosOf(faces: FaceVector[]): Set<string> {
  return new Set(faces.flatMap((f) => (f.photoId ? [f.photoId] : [])))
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
  people: PersonFaces[],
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
