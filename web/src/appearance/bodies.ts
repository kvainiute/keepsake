import { type Box, nms } from '../faces/detect.ts'

export const NANODET_SIZE = 416
const NANODET_STRIDES = [8, 16, 32] as const
const NANODET_CLASSES = 80
const REG_BINS = 8
const PERSON_CLASS = 0
const BGR_MEAN = [103.53, 116.28, 123.675]
const BGR_STD = [57.375, 57.12, 58.395]

export const REID_WIDTH = 128
export const REID_HEIGHT = 256
const RGB_MEAN = [0.485, 0.456, 0.406]
const RGB_STD = [0.229, 0.224, 0.225]

export type BodyDetection = { box: Box; score: number }

// RGBA pixels of the NANODET_SIZE square (image drawn top-left, scaled by `scale`) -> 1x3xSxS BGR.
export function toNanodetInput(rgba: ArrayLike<number>): Float32Array {
  const plane = NANODET_SIZE * NANODET_SIZE
  const out = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i++) {
    for (let c = 0; c < 3; c++) out[c * plane + i] = (rgba[i * 4 + 2 - c] - BGR_MEAN[c]) / BGR_STD[c]
  }
  return out
}

// `scores[k]` is stride k's [cells x 80] sigmoid scores, `distances[k]` its [cells x 4*8] bin logits.
// Returns person boxes in the original image's pixels.
export function decodeNanodet(
  scores: ArrayLike<number>[],
  distances: ArrayLike<number>[],
  scale: number,
  scoreThreshold = 0.4,
): BodyDetection[] {
  const found: (BodyDetection & { landmarks: [] })[] = []
  NANODET_STRIDES.forEach((stride, k) => {
    const cols = Math.ceil(NANODET_SIZE / stride)
    const cls = scores[k]
    const reg = distances[k]
    for (let i = 0; i < cls.length / NANODET_CLASSES; i++) {
      const score = cls[i * NANODET_CLASSES + PERSON_CLASS]
      if (score < scoreThreshold) continue
      const cx = (i % cols) * stride + 0.5 * (stride - 1)
      const cy = Math.floor(i / cols) * stride + 0.5 * (stride - 1)
      const [l, t, r, b] = [0, 1, 2, 3].map((side) => expectedBin(reg, (i * 4 + side) * REG_BINS) * stride)
      const x1 = clamp(cx - l) / scale
      const y1 = clamp(cy - t) / scale
      const x2 = clamp(cx + r) / scale
      const y2 = clamp(cy + b) / scale
      found.push({ box: { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }, score, landmarks: [] })
    }
  })
  return nms(found, 0.6).map(({ box, score }) => ({ box, score }))
}

// RGBA pixels of a REID_WIDTH x REID_HEIGHT body crop -> 1x3xHxW RGB, ImageNet-normalised.
export function toReidInput(rgba: ArrayLike<number>): Float32Array {
  const plane = REID_WIDTH * REID_HEIGHT
  const out = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i++) {
    for (let c = 0; c < 3; c++) out[c * plane + i] = (rgba[i * 4 + c] / 255 - RGB_MEAN[c]) / RGB_STD[c]
  }
  return out
}

function expectedBin(logits: ArrayLike<number>, offset: number): number {
  let max = -Infinity
  for (let j = 0; j < REG_BINS; j++) max = Math.max(max, logits[offset + j])
  let sum = 0
  let weighted = 0
  for (let j = 0; j < REG_BINS; j++) {
    const e = Math.exp(logits[offset + j] - max)
    sum += e
    weighted += e * j
  }
  return weighted / sum
}

function clamp(v: number): number {
  return Math.min(NANODET_SIZE, Math.max(0, v))
}
