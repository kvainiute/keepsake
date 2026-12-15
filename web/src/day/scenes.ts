import { type EmbedTexts, sceneVectors } from '../search/clip.ts'
import { sceneLabels } from '../search/rank.ts'
import type { SceneLabel } from '../search/scenes.ts'
import { listEmbeddings } from '../search/storage.ts'

export type SceneCount = { label: SceneLabel; count: number }

export const MAX_PART_SCENES = 3

// The most common recognised scenes in each part, as a hint for what that part of the day was.
export async function partScenes(
  db: IDBDatabase,
  parts: { id: string; photoIds: string[] }[],
  embedTexts: EmbedTexts,
): Promise<Map<string, SceneCount[]>> {
  const [embeddings, scenes] = await Promise.all([listEmbeddings(db), sceneVectors(embedTexts)])
  const vectors = new Map(embeddings.map((e) => [e.id, e.vector]))
  const out = new Map<string, SceneCount[]>()
  for (const part of parts) {
    const counts = new Map<SceneLabel, number>()
    for (const id of part.photoIds) {
      const v = vectors.get(id)
      if (!v) continue
      for (const { label } of sceneLabels(v, scenes)) counts.set(label, (counts.get(label) ?? 0) + 1)
    }
    out.set(
      part.id,
      [...counts]
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, MAX_PART_SCENES),
    )
  }
  return out
}
