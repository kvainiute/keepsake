export const CLIP_MODEL = 'clip-vit-b32-q8-v2'
export const CLIP_DIMS = 512

export type ClipRequest =
  | { kind: 'image'; requestId: number; image: Blob }
  | { kind: 'text'; requestId: number; texts: string[] }

export type ClipResponse =
  | { ok: true; requestId: number; vectors: Float32Array[] }
  | { ok: false; requestId: number; error: string }
