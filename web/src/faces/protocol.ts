import type { ScannedFace } from './storage.ts'

// Below this the 112px crop SFace needs is mostly upscaling noise, so the embedding can't be trusted.
export const MIN_FACE_PX = 20

export type FaceWorkerRequest = { photoId: string; image: Blob }

export type FaceWorkerResponse =
  | { ok: true; photoId: string; backend: 'webgpu' | 'wasm'; faces: ScannedFace[]; skippedSmall: number }
  | { ok: false; photoId: string; error: string }
