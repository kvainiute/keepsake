import type { ScannedBody } from '../appearance/storage.ts'
import type { ImageSignature } from '../appearance/moments.ts'
import type { ScannedFace } from './storage.ts'

// Below this the 112px crop SFace needs is mostly upscaling noise, so the embedding can't be trusted.
export const MIN_FACE_PX = 20
// Below this height a body crop is too blurry for the 256px-tall re-ID input to say much.
export const MIN_BODY_PX = 64
export const MAX_BODIES = 12

export type FaceWorkerRequest = { photoId: string; image: Blob; faces: boolean; appearance: boolean }

export type Appearance = { bodies: ScannedBody[]; signature: ImageSignature; skippedSmall: number }

export type FaceWorkerResponse =
  | {
      ok: true
      photoId: string
      backend: 'webgpu' | 'wasm'
      faces?: ScannedFace[]
      skippedSmall: number
      appearance?: Appearance
    }
  | { ok: false; photoId: string; error: string }
