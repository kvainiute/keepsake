import type { ImageSignature } from '../appearance/moments.ts'
import type { ScannedBody } from '../appearance/storage.ts'
import type { ScannedFace } from './storage.ts'

// Below this the 112px crop SFace needs is mostly upscaling noise, so the embedding can't be trusted.
// In scan-copy pixels. SFace reads a 112px face; much below half that it guesses, and those guesses
// become one-face people the user has to review.
export const MIN_FACE_PX = 48
// Below this height a body crop is too blurry for the 256px-tall re-ID input to say much.
export const MIN_BODY_PX = 64
export const MAX_BODIES = 12
// Stored face crops are shown at up to 96 CSS px, so this stays sharp on 2x screens.
export const FACE_CROP_PX = 192

export type ScanParts = { faces: boolean; signature: boolean; bodies: boolean }

// Faces are found on `faceImage` when given and reported in `image` coordinates.
export type FaceWorkerRequest = { photoId: string; image: Blob; faceImage?: Blob } & ScanParts

export type BodyScan = { bodies: ScannedBody[]; skippedSmall: number }

export type FaceWorkerResponse =
  | {
      ok: true
      photoId: string
      backend: 'webgpu' | 'wasm'
      faces?: ScannedFace[]
      skippedSmall: number
      signature?: ImageSignature
      bodies?: BodyScan
    }
  | { ok: false; photoId: string; error: string }
