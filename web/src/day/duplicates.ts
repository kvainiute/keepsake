import { listPhotos } from '../library/storage.ts'
import type { Visual } from './parts.ts'
import { cameraTime, loadVisual } from './storage.ts'

const BURST_MS = 60 * 1000
const NEIGHBOURS = 8

export type SameShot = (a: string, b: string) => boolean

// Near-identical frames sit next to each other in the day, so only close neighbours are compared.
export function sameShot(visual: Visual | null, rank: Map<string, number>, times: Map<string, number>): SameShot {
  if (!visual?.sameShot) return () => false
  const threshold = visual.sameShot
  return (a, b) => {
    const [ra, rb] = [rank.get(a), rank.get(b)]
    if (ra === undefined || rb === undefined || Math.abs(ra - rb) > NEIGHBOURS) return false
    const [ta, tb] = [times.get(a), times.get(b)]
    if (ta !== undefined && tb !== undefined && Math.abs(ta - tb) > BURST_MS) return false
    return (visual.similarity(a, b) ?? 0) >= threshold
  }
}

export async function loadSameShot(db: IDBDatabase, rank: Map<string, number>): Promise<SameShot> {
  const photos = await listPhotos(db)
  const times = new Map(photos.flatMap((p) => {
    const t = cameraTime(p)
    return t === null ? [] : [[p.id, t] as const]
  }))
  return sameShot(await loadVisual(db, photos.length), rank, times)
}

export function distinct(ids: string[], same: SameShot): string[] {
  const kept: string[] = []
  for (const id of ids) if (!kept.some((k) => same(k, id))) kept.push(id)
  return kept
}
