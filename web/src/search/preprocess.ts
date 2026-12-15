export const CLIP_SIZE = 224
const MEAN = [0.48145466, 0.4578275, 0.40821073]
const STD = [0.26862954, 0.26130258, 0.27577711]

// Resize the short side to 224 and centre-crop, as CLIP's processor does, in one drawImage call.
export function centerCrop(width: number, height: number) {
  const scale = CLIP_SIZE / Math.min(width, height)
  const w = width * scale
  const h = height * scale
  return { x: (CLIP_SIZE - w) / 2, y: (CLIP_SIZE - h) / 2, w, h }
}

export function toClipInput(rgba: Uint8ClampedArray, size = CLIP_SIZE): Float32Array {
  const plane = size * size
  const out = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i++) {
    for (let c = 0; c < 3; c++) out[c * plane + i] = (rgba[i * 4 + c] / 255 - MEAN[c]) / STD[c]
  }
  return out
}

// CLIP pools the text at the end-of-text token (the highest id), so padding with it is safe.
export const END_OF_TEXT = 49407
export const MAX_TOKENS = 77

export function padBatch(batch: number[][]): { ids: BigInt64Array; length: number } {
  const rows = batch.map((ids) => (ids.length > MAX_TOKENS ? [...ids.slice(0, MAX_TOKENS - 1), END_OF_TEXT] : ids))
  const length = Math.max(...rows.map((r) => r.length))
  const ids = new BigInt64Array(rows.length * length).fill(BigInt(END_OF_TEXT))
  rows.forEach((r, i) => r.forEach((id, j) => (ids[i * length + j] = BigInt(id))))
  return { ids, length }
}
