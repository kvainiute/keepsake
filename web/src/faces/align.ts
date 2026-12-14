import type { Point } from './detect.ts'

export const ALIGNED_SIZE = 112

// Landmark positions SFace was trained on, in the same order YuNet emits them.
export const SFACE_TEMPLATE: Point[] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
]

// Canvas-style [a, b, c, d, e, f]: (x, y) -> (a x + c y + e, b x + d y + f).
export type Affine = [number, number, number, number, number, number]

// Least-squares similarity transform (rotation, uniform scale, translation) from src to dst.
export function similarityTransform(src: Point[], dst: Point[]): Affine {
  const n = src.length
  let sx = 0, sy = 0, dx = 0, dy = 0
  for (let i = 0; i < n; i++) {
    sx += src[i][0]; sy += src[i][1]; dx += dst[i][0]; dy += dst[i][1]
  }
  sx /= n; sy /= n; dx /= n; dy /= n
  let num1 = 0, num2 = 0, den = 0
  for (let i = 0; i < n; i++) {
    const px = src[i][0] - sx, py = src[i][1] - sy
    const qx = dst[i][0] - dx, qy = dst[i][1] - dy
    num1 += px * qx + py * qy
    num2 += px * qy - py * qx
    den += px * px + py * py
  }
  const a = den > 0 ? num1 / den : 1
  const b = den > 0 ? num2 / den : 0
  return [a, b, -b, a, dx - (a * sx - b * sy), dy - (b * sx + a * sy)]
}

export function applyAffine(m: Affine, [x, y]: Point): Point {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
}

// RGBA pixels of the aligned crop -> 1x3x112x112 RGB float tensor with raw 0-255 values.
export function toSfaceInput(rgba: ArrayLike<number>): Float32Array {
  const plane = ALIGNED_SIZE * ALIGNED_SIZE
  const out = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i++) {
    out[i] = rgba[i * 4]
    out[plane + i] = rgba[i * 4 + 1]
    out[2 * plane + i] = rgba[i * 4 + 2]
  }
  return out
}

export function normalize(v: ArrayLike<number>): Float32Array {
  let norm = 0
  for (let i = 0; i < v.length; i++) norm += v[i] * v[i]
  norm = Math.sqrt(norm) || 1
  const out = new Float32Array(v.length)
  for (let i = 0; i < v.length; i++) out[i] = v[i] / norm
  return out
}
