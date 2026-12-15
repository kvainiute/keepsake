import { localIsoFromMs, readJpegHeader, stripJpegMetadata } from './exif.ts'

export const THUMB_MAX_EDGE = 512
// Kept for viewing a photo and for finding faces: at 512px a third of the faces in group shots
// were missed.
export const LARGE_MAX_EDGE = 1600
export const HEADER_BYTES = 512 * 1024

export type ProcessedPhoto = {
  contentHash: string
  width: number
  height: number
  takenAt: string
  // 'file' means no EXIF date, so takenAt is the file's modified time (often when it was downloaded).
  timeSource: 'camera' | 'file'
  thumb: ArrayBuffer
  thumbWidth: number
  thumbHeight: number
  largeImage?: ArrayBuffer
}

export type WorkerRequest = { file: File }
export type WorkerResponse = { ok: true; photo: ProcessedPhoto } | { ok: false; error: string }

export type DecodedImage = { width: number; height: number; close(): void }
export type Size = { width: number; height: number }
export type DecodeHint = { size: Size; orientation: number }

export interface Codec<I extends DecodedImage> {
  // `hint.size` is the oriented thumbnail size; a codec may use it to avoid a full-resolution decode.
  decode(file: Blob, hint?: DecodeHint): Promise<I>
  encodeJpeg(image: I, width: number, height: number): Promise<ArrayBuffer>
}

export function fitWithin(width: number, height: number, maxEdge: number): Size {
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

export async function processPhoto<I extends DecodedImage>(file: File, codec: Codec<I>): Promise<ProcessedPhoto> {
  const header = readJpegHeader(await file.slice(0, HEADER_BYTES).arrayBuffer())
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  const contentHash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  const takenAt = header.takenAt ?? localIsoFromMs(file.lastModified)

  const orientation = header.orientation ?? 1
  let original: Size | undefined
  if (header.width && header.height) {
    original = orientation >= 5 ? { width: header.height, height: header.width } : { width: header.width, height: header.height }
  }

  const hint = original && { size: fitWithin(original.width, original.height, LARGE_MAX_EDGE), orientation }
  const image = await codec.decode(file, hint)
  try {
    const { width, height } = original ?? image
    const size = fitWithin(width, height, THUMB_MAX_EDGE)
    const thumb = stripJpegMetadata(new Uint8Array(await codec.encodeJpeg(image, size.width, size.height)))
    const largeSize = fitWithin(width, height, LARGE_MAX_EDGE)
    const largeImage =
      largeSize.width > size.width
        ? stripJpegMetadata(new Uint8Array(await codec.encodeJpeg(image, largeSize.width, largeSize.height))).buffer
        : undefined
    return {
      contentHash,
      width,
      height,
      takenAt,
      timeSource: header.takenAt ? 'camera' : 'file',
      thumb: thumb.buffer,
      thumbWidth: size.width,
      thumbHeight: size.height,
      ...(largeImage && { largeImage }),
    }
  } finally {
    image.close()
  }
}
