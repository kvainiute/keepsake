import type { Box } from '../faces/detect.ts'

type Boxed = { id: string; box: Box }

// The head sits in the top part of a person box: about a third of a standing body's height, more
// when the box is cut off at the waist.
const HEAD_REGION_STANDING = 0.3
const HEAD_REGION_CROPPED = 0.5
const MIN_FACE_TO_BODY_WIDTH = 0.1
const MAX_FACE_TO_BODY_WIDTH = 0.75
const MIN_FACE_INSIDE = 0.6

// Pairs each body with at most one face whose box sits in its head region, best fit first.
export function linkFacesToBodies(faces: Boxed[], bodies: Boxed[]): Map<string, string> {
  const pairs: { bodyId: string; faceId: string; cost: number }[] = []
  for (const body of bodies) {
    for (const face of faces) {
      const cost = headFitCost(face.box, body.box)
      if (cost !== null) pairs.push({ bodyId: body.id, faceId: face.id, cost })
    }
  }
  pairs.sort((a, b) => a.cost - b.cost)
  const links = new Map<string, string>()
  const usedFaces = new Set<string>()
  for (const p of pairs) {
    if (links.has(p.bodyId) || usedFaces.has(p.faceId)) continue
    links.set(p.bodyId, p.faceId)
    usedFaces.add(p.faceId)
  }
  return links
}

// Lower is a better fit; null when the face can't be this body's head.
export function headFitCost(face: Box, body: Box): number | null {
  const ratio = face.w / body.w
  if (ratio < MIN_FACE_TO_BODY_WIDTH || ratio > MAX_FACE_TO_BODY_WIDTH) return null
  if (insideFraction(face, body) < MIN_FACE_INSIDE) return null

  const cx = face.x + face.w / 2
  const cy = face.y + face.h / 2
  const region = body.h / body.w >= 2 ? HEAD_REGION_STANDING : HEAD_REGION_CROPPED
  const dx = Math.abs(cx - (body.x + body.w / 2)) / body.w
  const dy = (cy - body.y) / body.h
  if (dx > 0.35 || dy < 0 || dy > region) return null
  return dx + dy
}

function insideFraction(inner: Box, outer: Box): number {
  const w = Math.max(0, Math.min(inner.x + inner.w, outer.x + outer.w) - Math.max(inner.x, outer.x))
  const h = Math.max(0, Math.min(inner.y + inner.h, outer.y + outer.h) - Math.max(inner.y, outer.y))
  return (w * h) / (inner.w * inner.h)
}
