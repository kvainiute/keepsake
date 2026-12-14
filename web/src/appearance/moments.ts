// A "moment" is a burst or set of near-duplicate shots: taken close together and looking alike.
// Grouped with a perceptual hash plus a coarse colour layout, which needs no model.

const HASH_COLS = 9
const HASH_ROWS = 8
const COLOR_GRID = 4

export const MOMENT_WINDOW_MS = 60 * 1000
export const MIN_HASH_SIMILARITY = 0.75
export const MIN_COLOR_SIMILARITY = 0.9

export type ImageSignature = { grey: Float32Array; colors: Float32Array }
export type MomentPhoto = { id: string; time: number; signature: ImageSignature }
export type MomentOptions = { windowMs?: number; minHash?: number; minColor?: number }

// Neighbouring cells closer than this are a tie: in flat sky or walls their order is just noise.
const TIE = 4

// RGBA pixels -> the mean grey of a 9x8 grid (compared as a difference hash) and mean RGB of a 4x4 grid.
export function computeSignature(rgba: ArrayLike<number>, width: number, height: number): ImageSignature {
  const grey = new Float64Array(HASH_COLS * HASH_ROWS)
  const greyCount = new Float64Array(grey.length)
  const colors = new Float64Array(COLOR_GRID * COLOR_GRID * 3)
  const colorCount = new Float64Array(COLOR_GRID * COLOR_GRID)
  for (let y = 0; y < height; y++) {
    const hr = Math.floor((y * HASH_ROWS) / height)
    const cr = Math.floor((y * COLOR_GRID) / height)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const r = rgba[i]
      const g = rgba[i + 1]
      const b = rgba[i + 2]
      const h = hr * HASH_COLS + Math.floor((x * HASH_COLS) / width)
      grey[h] += 0.299 * r + 0.587 * g + 0.114 * b
      greyCount[h]++
      const c = cr * COLOR_GRID + Math.floor((x * COLOR_GRID) / width)
      colors[c * 3] += r
      colors[c * 3 + 1] += g
      colors[c * 3 + 2] += b
      colorCount[c]++
    }
  }
  return {
    grey: Float32Array.from(grey, (v, i) => v / (greyCount[i] || 1)),
    colors: Float32Array.from(colors, (v, i) => v / (colorCount[Math.floor(i / 3)] || 1)),
  }
}

export function signatureSimilarity(a: ImageSignature, b: ImageSignature): { hash: number; color: number } {
  let compared = 0
  let differing = 0
  for (let r = 0; r < HASH_ROWS; r++) {
    for (let c = 0; c < HASH_COLS - 1; c++) {
      const i = r * HASH_COLS + c
      const da = a.grey[i] - a.grey[i + 1]
      const db = b.grey[i] - b.grey[i + 1]
      const sa = trit(da)
      const sb = trit(db)
      if (sa === 0 && sb === 0) continue
      compared++
      // One side a tie and the other only just past it is still agreement.
      if (sa !== sb && (sa !== 0 && sb !== 0 ? true : Math.abs(da - db) >= 2 * TIE)) differing++
    }
  }
  let diff = 0
  for (let i = 0; i < a.colors.length; i++) diff += Math.abs(a.colors[i] - b.colors[i])
  return { hash: compared ? 1 - differing / compared : 1, color: 1 - diff / a.colors.length / 255 }
}

function trit(d: number): number {
  return d >= TIE ? 1 : d <= -TIE ? -1 : 0
}

export function sameMoment(a: MomentPhoto, b: MomentPhoto, opts: MomentOptions = {}): boolean {
  const { windowMs = MOMENT_WINDOW_MS, minHash = MIN_HASH_SIMILARITY, minColor = MIN_COLOR_SIMILARITY } = opts
  if (Math.abs(a.time - b.time) > windowMs) return false
  const s = signatureSimilarity(a.signature, b.signature)
  return s.hash >= minHash && s.color >= minColor
}

// Groups of two or more photos, each in time order. Shots chain: A~B and B~C put all three together.
export function groupMoments(photos: MomentPhoto[], opts: MomentOptions = {}): string[][] {
  const windowMs = opts.windowMs ?? MOMENT_WINDOW_MS
  const sorted = [...photos].sort((a, b) => a.time - b.time)
  const parent = sorted.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length && sorted[j].time - sorted[i].time <= windowMs; j++) {
      if (sameMoment(sorted[i], sorted[j], opts)) parent[find(j)] = find(i)
    }
  }
  const groups = new Map<number, string[]>()
  sorted.forEach((p, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), p.id]))
  return [...groups.values()].filter((g) => g.length > 1)
}
