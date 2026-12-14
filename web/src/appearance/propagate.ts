import type { Box } from '../faces/detect.ts'

export const MAX_POSITION_SHIFT = 0.12

export type Placed = { personId: string; box: Box | null }
// claimedBy: the person a face (or the body it belongs to) is already assigned to.
export type Detection = { box: Box; claimedBy: string | null; bodyId?: string }
export type Size = { width: number; height: number }
export type MomentCandidate = { photoId: string; personId: string; score: number; bodyId?: string }

export type MomentContext = {
  confirmed: Map<string, Placed[]>
  detections: Map<string, Detection[]>
  sizes: Map<string, Size>
  similarity: (a: string, b: string) => number
}

// Someone confirmed in one shot of a moment is suggested for the others, but only where that shot
// has an unclaimed face or body near the same place in the frame.
export function proposeFromMoments(moments: string[][], ctx: MomentContext): MomentCandidate[] {
  const best = new Map<string, MomentCandidate>()
  for (const moment of moments) {
    for (const from of moment) {
      for (const placed of ctx.confirmed.get(from) ?? []) {
        for (const to of moment) {
          if (to === from || ctx.confirmed.get(to)?.some((p) => p.personId === placed.personId)) continue
          const hit = findDetection(placed, ctx.sizes.get(from), ctx.detections.get(to) ?? [], ctx.sizes.get(to))
          if (!hit) continue
          const candidate = { photoId: to, personId: placed.personId, score: ctx.similarity(from, to), bodyId: hit.bodyId }
          const key = `${to}|${placed.personId}`
          const current = best.get(key)
          if (!current || candidate.score > current.score) best.set(key, candidate)
        }
      }
    }
  }
  return [...best.values()]
}

function findDetection(placed: Placed, fromSize: Size | undefined, detections: Detection[], toSize: Size | undefined) {
  const free = detections.filter((d) => d.claimedBy === null)
  if (!placed.box || !fromSize || !toSize) return free.length > 0 ? (free.find((d) => d.bodyId) ?? free[0]) : null

  const ax = (placed.box.x + placed.box.w / 2) / fromSize.width
  const ay = (placed.box.y + placed.box.h / 2) / fromSize.height
  let best: Detection | null = null
  let bestShift = MAX_POSITION_SHIFT
  for (const d of free) {
    const dx = Math.abs((d.box.x + d.box.w / 2) / toSize.width - ax)
    const top = d.box.y / toSize.height - 0.1
    const bottom = (d.box.y + d.box.h) / toSize.height + 0.1
    if (dx <= bestShift && ay >= top && ay <= bottom) {
      best = d
      bestShift = dx
    }
  }
  return best
}
