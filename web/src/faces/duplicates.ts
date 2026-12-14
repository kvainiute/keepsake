import { cosine, type PersonCentroid } from './cluster.ts'

// Below this, centroid pairs on a real wedding were mostly strangers seen once.
const DUPLICATE_FLOOR = 0.4

export type DuplicatePair = { a: string; b: string; score: number }

export const pairId = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)

// People close enough that they may be one person split in two, closest first, leaving out pairs
// the user already said are different people. Each person is in at most one pair, so the queue
// asks about their best match and moves on to the next only after an answer.
export function likelyDuplicates(
  people: PersonCentroid[],
  different: Set<string>,
  floor = DUPLICATE_FLOOR,
): DuplicatePair[] {
  const pairs: DuplicatePair[] = []
  for (let i = 0; i < people.length; i++) {
    for (let j = i + 1; j < people.length; j++) {
      const score = cosine(people[i].centroid, people[j].centroid)
      if (score >= floor && !different.has(pairId(people[i].id, people[j].id))) {
        pairs.push({ a: people[i].id, b: people[j].id, score })
      }
    }
  }
  const seen = new Set<string>()
  return pairs
    .sort((x, y) => y.score - x.score)
    .filter((p) => {
      if (seen.has(p.a) || seen.has(p.b)) return false
      seen.add(p.a).add(p.b)
      return true
    })
}
