import type { ImageSignature } from '../appearance/moments.ts'
import type { ScannedBody } from '../appearance/storage.ts'
import type { ScannedFace } from './storage.ts'

// Below this the 112px crop SFace needs is mostly upscaling noise, so the embedding can't be trusted.
export const MIN_FACE_PX = 20
// Below this height a body crop is too blurry for the 256px-tall re-ID input to say much.
export const MIN_BODY_PX = 64
export const MAX_BODIES = 12

export type ScanParts = { faces: boolean; signature: boolean; bodies: boolean }

export type FaceWorkerRequest = { photoId: string; image: Blob } & ScanParts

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
