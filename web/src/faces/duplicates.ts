import { meanSimilarity } from './cluster.ts'

// On a labelled wedding, real matches between leftover pieces of one person sat mostly above this,
// mixed in with different people; below it they were outnumbered twenty to one.
const DUPLICATE_FLOOR = 0.2

export type DuplicatePair = { a: string; b: string; score: number }
export type PersonSummary = { id: string; sum: Float32Array; count: number; photos: Set<string> }

export const pairId = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)

// People close enough that they may be one person split in two, closest first, leaving out pairs
// seen together in a photo and pairs the user already said are different people. Each person is in
// at most one pair, so the queue asks about their best match and moves on only after an answer.
export function likelyDuplicates(people: PersonSummary[], different: Set<string>, floor = DUPLICATE_FLOOR): DuplicatePair[] {
  const pairs: DuplicatePair[] = []
  for (let i = 0; i < people.length; i++) {
    for (let j = i + 1; j < people.length; j++) {
      const [a, b] = [people[i], people[j]]
      if (different.has(pairId(a.id, b.id)) || [...a.photos].some((p) => b.photos.has(p))) continue
      const score = meanSimilarity(a, b)
      if (score >= floor) pairs.push({ a: a.id, b: b.id, score })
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
