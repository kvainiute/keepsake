import type { Box } from './detect.ts'
import { FACE_CROP_PX } from './protocol.ts'

// Crops saved before 2 were drawn with a square that could reach past the photo, which some
// browsers draw as nothing, leaving a blank grey crop.
export const FACE_CROP_VERSION = 2

type Rect = { x: number; y: number; w: number; h: number }

// A square a little wider than the face, clipped to the image, and where that clipped part lands
// in an out×out crop.
export function faceCropRects(box: Box, width: number, height: number, out: number): { src: Rect; dst: Rect } | null {
  const side = Math.max(box.w * 1.4, box.h * 1.15)
  const x0 = box.x + box.w / 2 - side / 2
  const y0 = box.y + box.h / 2 - side / 2
  const sx = Math.max(0, x0)
  const sy = Math.max(0, y0)
  const ex = Math.min(width, x0 + side)
  const ey = Math.min(height, y0 + side)
  if (!(ex > sx && ey > sy)) return null
  const k = out / side
  return {
    src: { x: sx, y: sy, w: ex - sx, h: ey - sy },
    dst: { x: (sx - x0) * k, y: (sy - y0) * k, w: (ex - sx) * k, h: (ey - sy) * k },
  }
}

export function faceCropCanvas() {
  const canvas = new OffscreenCanvas(FACE_CROP_PX, FACE_CROP_PX)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('No 2D context')
  ctx.imageSmoothingQuality = 'high'
  return { canvas, ctx }
}

export async function encodeFaceCrop(
  { canvas, ctx }: ReturnType<typeof faceCropCanvas>,
  source: ImageBitmap,
  box: Box,
): Promise<ArrayBuffer | undefined> {
  const rects = faceCropRects(box, source.width, source.height, FACE_CROP_PX)
  if (!rects) return undefined
  const { src, dst } = rects
  ctx.fillStyle = '#e5e5ea'
  ctx.fillRect(0, 0, FACE_CROP_PX, FACE_CROP_PX)
  ctx.drawImage(source, src.x, src.y, src.w, src.h, dst.x, dst.y, dst.w, dst.h)
  return (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 })).arrayBuffer()
}
