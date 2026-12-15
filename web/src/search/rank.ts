import { SCENE_LABELS, type SceneLabel } from './scenes.ts'

// CLIP's learned temperature for ViT-B/32.
const LOGIT_SCALE = 100
// Defaults only: not yet tuned on real events.
export const SCENE_MIN_PROBABILITY = 0.12
export const MAX_SCENES_PER_PHOTO = 3
export const SEARCH_FLOOR = 0.005
export const SEARCH_RELATIVE = 0.6

// What any photo resembles. A photo matches only if the query fits it clearly better than these do,
// which holds up where a single cut-off on raw similarity does not.
export const NEUTRAL_PROMPTS = [
  'a photo',
  'a photo of people',
  'a photo of a room',
  'a photo of something',
  'a blurry photo',
]

export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

export function normalize(v: ArrayLike<number>): Float32Array {
  let n = 0
  for (let i = 0; i < v.length; i++) n += v[i] * v[i]
  const out = new Float32Array(v.length)
  const inv = n > 0 ? 1 / Math.sqrt(n) : 0
  for (let i = 0; i < v.length; i++) out[i] = v[i] * inv
  return out
}

export function mean(vectors: Float32Array[]): Float32Array {
  const out = new Float32Array(vectors[0].length)
  for (const v of vectors) for (let i = 0; i < v.length; i++) out[i] += v[i]
  return normalize(out)
}

export type Scored = { id: string; score: number }

// Score is how much better the query fits a photo than the best neutral caption does. Matches must beat
// the neutral captions and come close to the best match, since that lead varies a lot between queries.
export function rankByText(
  query: Float32Array,
  neutral: Float32Array[],
  photos: Iterable<{ id: string; vector: Float32Array }>,
): Scored[] {
  const scored = [...photos]
    .map((p) => ({ id: p.id, score: dot(query, p.vector) - Math.max(...neutral.map((n) => dot(n, p.vector))) }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
  const cut = Math.max(SEARCH_FLOOR, SEARCH_RELATIVE * (scored[0]?.score ?? 0))
  return scored.filter((s) => s.score >= cut)
}

export type SceneVectors = ReadonlyMap<SceneLabel, Float32Array>
export type SceneScore = { label: SceneLabel; probability: number }

export function sceneProbabilities(vector: Float32Array, scenes: SceneVectors): SceneScore[] {
  const logits = SCENE_LABELS.map((label) => LOGIT_SCALE * dot(vector, scenes.get(label) as Float32Array))
  const max = Math.max(...logits)
  const exp = logits.map((l) => Math.exp(l - max))
  const sum = exp.reduce((a, b) => a + b, 0)
  return SCENE_LABELS.map((label, i) => ({ label, probability: exp[i] / sum })).sort(
    (a, b) => b.probability - a.probability,
  )
}

export function sceneLabels(vector: Float32Array, scenes: SceneVectors): SceneScore[] {
  return sceneProbabilities(vector, scenes)
    .filter((s) => s.probability >= SCENE_MIN_PROBABILITY)
    .slice(0, MAX_SCENES_PER_PHOTO)
}

export type ParsedQuery = { text: string; personIds: string[] }

// "P3 dancing" or "anna dancing": people by id or by their local name, the rest is the search text.
// Longer names first, so "anna maria" wins over "anna".
export function parseQuery(query: string, people: { id: string; name: string }[]): ParsedQuery {
  const personIds = new Set<string>()
  let rest = ` ${query.trim().replace(/\s+/g, ' ')} `
  rest = rest.replace(/(?<=\s)P\d{1,6}(?=\s)/g, (id) => {
    personIds.add(id)
    return ' '
  })
  const named = people.filter((p) => p.name.trim()).sort((a, b) => b.name.length - a.name.length)
  for (const p of named) {
    const name = p.name.trim().toLowerCase()
    const lower = rest.toLowerCase()
    const at = lower.indexOf(` ${name} `)
    if (at < 0) continue
    personIds.add(p.id)
    rest = `${rest.slice(0, at)} ${rest.slice(at + name.length + 1)}`
  }
  return { text: rest.replace(/\s+/g, ' ').trim(), personIds: [...personIds] }
}
