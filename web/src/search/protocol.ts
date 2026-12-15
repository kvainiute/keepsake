export const CLIP_MODEL = 'clip-vit-b32-fp16'
export const CLIP_DIMS = 512

export type ClipRequest =
  | { kind: 'image'; requestId: number; image: Blob }
  | { kind: 'text'; requestId: number; texts: string[] }
  | { kind: 'prefetch'; requestId: number }

export type ClipResponse =
  | { ok: true; requestId: number; vectors: Float32Array[] }
  | { ok: false; requestId: number; error: string }
