import { cosine, MIN_SAME_PERSON_THRESHOLD, type PersonCentroid } from './cluster.ts'

export type DuplicatePair = { a: string; b: string; score: number }

export const pairId = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)

// People close enough that they may be one person split in two, closest first, leaving out pairs
// the user already said are different people.
export function likelyDuplicates(
  people: PersonCentroid[],
  different: Set<string>,
  floor = MIN_SAME_PERSON_THRESHOLD,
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
  return pairs.sort((x, y) => y.score - x.score)
}
