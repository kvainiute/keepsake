import { describe, expect, it } from 'vitest'
import { rng } from '../faces/vectors.test-helpers.ts'
import { computeSignature, groupMoments, type MomentPhoto, signatureSimilarity } from './moments.ts'

const W = 64
const H = 48

// Generated scenes: a background gradient with a few coloured rectangles, plus optional pixel noise.
type Rect = { x: number; y: number; w: number; h: number; rgb: [number, number, number] }
function scene(rects: Rect[], seed: number, noise = 0, shift = 0): Uint8ClampedArray {
  const rand = rng(seed)
  const px = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let rgb: [number, number, number] = [40 + x * 2, 80, 200 - y * 2]
      for (const r of rects) if (x - shift >= r.x && x - shift < r.x + r.w && y >= r.y && y < r.y + r.h) rgb = r.rgb
      const i = (y * W + x) * 4
      for (let c = 0; c < 3; c++) px[i + c] = rgb[c] + (rand() - 0.5) * 2 * noise
      px[i + 3] = 255
    }
  }
  return px
}

const couple: Rect[] = [
  { x: 10, y: 10, w: 12, h: 30, rgb: [250, 250, 250] },
  { x: 30, y: 12, w: 12, h: 30, rgb: [20, 20, 20] },
]
const cake: Rect[] = [{ x: 20, y: 5, w: 30, h: 20, rgb: [230, 180, 60] }]

const sig = (rects: Rect[], seed: number, noise = 6, shift = 0) => computeSignature(scene(rects, seed, noise, shift), W, H)
const t0 = Date.parse('2024-06-01T15:00:00Z')

describe('image signatures', () => {
  it('rate a re-shot of the same scene as near-identical and a different scene as not', () => {
    const a = sig(couple, 1)
    const b = sig(couple, 2, 8, 1)
    const c = sig(cake, 3)
    expect(signatureSimilarity(a, b).hash).toBeGreaterThan(0.85)
    expect(signatureSimilarity(a, b).color).toBeGreaterThan(0.95)
    expect(signatureSimilarity(a, c).hash).toBeLessThan(0.75)
  })

  it('does not let noise in flat areas (sky, walls) decide', () => {
    const flat = [{ x: 0, y: 0, w: W, h: H, rgb: [200, 205, 210] as [number, number, number] }]
    const withPerson = [...flat, couple[1]]
    expect(signatureSimilarity(sig(withPerson, 1, 10), sig(withPerson, 2, 10)).hash).toBeGreaterThan(0.9)
  })
})

describe('groupMoments', () => {
  const photo = (id: string, seconds: number, rects: Rect[], seed: number): MomentPhoto => ({
    id,
    time: t0 + seconds * 1000,
    signature: sig(rects, seed, 6, seed % 2),
  })

  it('groups a burst, chaining shots, and leaves other scenes and lone shots out', () => {
    const photos = [
      photo('photo_3', 50, couple, 3),
      photo('photo_1', 0, couple, 1),
      photo('photo_2', 40, couple, 2),
      photo('photo_4', 45, cake, 4),
      photo('photo_5', 600, cake, 5),
    ]
    expect(groupMoments(photos)).toEqual([['photo_1', 'photo_2', 'photo_3']])
  })

  it('splits the same scene shot far apart in time', () => {
    const photos = [photo('photo_1', 0, couple, 1), photo('photo_2', 3600, couple, 2)]
    expect(groupMoments(photos)).toEqual([])
    expect(groupMoments(photos, { windowMs: 2 * 3600 * 1000 })).toEqual([['photo_1', 'photo_2']])
  })
})
