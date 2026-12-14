export type Box = { x: number; y: number; w: number; h: number }
export type Point = [number, number]

export type Detection = {
  box: Box
  // YuNet order: right eye, left eye, nose tip, right and left mouth corner (the subject's sides).
  landmarks: Point[]
  score: number
}

// Moves detections found on a larger copy of a photo into the coordinates of the smaller one.
export function scaleFaces<T extends Detection>(faces: T[], k: number): T[] {
  return faces.map((f) => ({
    ...f,
    box: { x: f.box.x * k, y: f.box.y * k, w: f.box.w * k, h: f.box.h * k },
    landmarks: f.landmarks.map(([x, y]) => [x * k, y * k] as Point),
  }))
}

export type YunetOutputs = Record<string, { data: ArrayLike<number> }>

export const STRIDES = [8, 16, 32] as const

export function paddedSize(width: number, height: number): { width: number; height: number } {
  return { width: Math.ceil(width / 32) * 32, height: Math.ceil(height / 32) * 32 }
}

// RGBA pixels -> 1x3xHxW BGR float tensor with raw 0-255 values, zero-padded to `padded`.
export function toYunetInput(rgba: ArrayLike<number>, width: number, height: number, padded: { width: number; height: number }): Float32Array {
  const plane = padded.width * padded.height
  const out = new Float32Array(3 * plane)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * 4
      const dst = y * padded.width + x
      out[dst] = rgba[src + 2]
      out[plane + dst] = rgba[src + 1]
      out[2 * plane + dst] = rgba[src]
    }
  }
  return out
}

export function decodeYunet(
  outputs: YunetOutputs,
  padded: { width: number; height: number },
  scoreThreshold = 0.8,
): Detection[] {
  const found: Detection[] = []
  for (const stride of STRIDES) {
    const cols = padded.width / stride
    const rows = padded.height / stride
    const cls = outputs[`cls_${stride}`].data
    const obj = outputs[`obj_${stride}`].data
    const bbox = outputs[`bbox_${stride}`].data
    const kps = outputs[`kps_${stride}`].data
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c
        const score = Math.sqrt(clamp01(cls[i]) * clamp01(obj[i]))
        if (score < scoreThreshold) continue
        const cx = (c + bbox[i * 4]) * stride
        const cy = (r + bbox[i * 4 + 1]) * stride
        const w = Math.exp(bbox[i * 4 + 2]) * stride
        const h = Math.exp(bbox[i * 4 + 3]) * stride
        const landmarks: Point[] = []
        for (let k = 0; k < 5; k++) {
          landmarks.push([(kps[i * 10 + 2 * k] + c) * stride, (kps[i * 10 + 2 * k + 1] + r) * stride])
        }
        found.push({ box: { x: cx - w / 2, y: cy - h / 2, w, h }, landmarks, score })
      }
    }
  }
  return nms(found, 0.3)
}

export function nms(detections: Detection[], iouThreshold: number): Detection[] {
  const sorted = [...detections].sort((a, b) => b.score - a.score)
  const kept: Detection[] = []
  for (const d of sorted) {
    if (kept.every((k) => iou(k.box, d.box) <= iouThreshold)) kept.push(d)
  }
  return kept
}

export function iou(a: Box, b: Box): number {
  const x1 = Math.max(a.x, b.x)
  const y1 = Math.max(a.y, b.y)
  const x2 = Math.min(a.x + a.w, b.x + b.w)
  const y2 = Math.min(a.y + a.h, b.y + b.h)
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1)
  const union = a.w * a.h + b.w * b.h - inter
  return union > 0 ? inter / union : 0
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v))
}
