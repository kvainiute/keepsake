import { centroid, cosine } from '../faces/cluster.ts'

// Cosine to a person's outfit centroid. Clothes are far less distinctive than faces (matching
// bridesmaids' dresses), so this is strict and the best person must also beat the runner-up.
// Not yet tuned on real events.
export const OUTFIT_THRESHOLD = 0.8
export const OUTFIT_MARGIN = 0.05
// Clothes only hold within one event.
export const OUTFIT_WINDOW_MS = 12 * 60 * 60 * 1000

export type OutfitExample = { personId: string; time: number; vector: Float32Array }
export type UnknownBody = { id: string; photoId: string; time: number; vector: Float32Array }
export type OutfitMatch = { bodyId: string; photoId: string; personId: string; score: number }

export type OutfitOptions = { threshold?: number; margin?: number; windowMs?: number }

export function matchOutfits(
  bodies: UnknownBody[],
  examples: OutfitExample[],
  { threshold = OUTFIT_THRESHOLD, margin = OUTFIT_MARGIN, windowMs = OUTFIT_WINDOW_MS }: OutfitOptions = {},
): OutfitMatch[] {
  const best = new Map<string, OutfitMatch>()
  for (const body of bodies) {
    const byPerson = new Map<string, Float32Array[]>()
    for (const e of examples) {
      if (Math.abs(e.time - body.time) > windowMs) continue
      byPerson.set(e.personId, [...(byPerson.get(e.personId) ?? []), e.vector])
    }
    const ranked = [...byPerson]
      .map(([personId, vectors]) => ({ personId, score: cosine(body.vector, centroid(vectors)) }))
      .sort((a, b) => b.score - a.score)
    const [top, second] = ranked
    if (!top || top.score < threshold) continue
    if (second && top.score - second.score < margin) continue

    const key = `${body.photoId}|${top.personId}`
    const current = best.get(key)
    if (!current || top.score > current.score) {
      best.set(key, { bodyId: body.id, photoId: body.photoId, personId: top.personId, score: top.score })
    }
  }
  return [...best.values()]
}
