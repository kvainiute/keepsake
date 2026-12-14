import { normalize } from './align.ts'

// Deterministic generated embeddings: each "identity" is a random unit vector, and its faces are
// noisy copies of it. No real faces are involved.
export function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

function gaussian(rand: () => number): number {
  return Math.sqrt(-2 * Math.log(rand() || 1e-12)) * Math.cos(2 * Math.PI * rand())
}

export function randomUnit(rand: () => number, dims = 128): Float32Array {
  return normalize(Array.from({ length: dims }, () => gaussian(rand)))
}

export function noisyCopy(base: Float32Array, noise: number, rand: () => number): Float32Array {
  return normalize(Array.from(base, (v) => v + noise * gaussian(rand)))
}
