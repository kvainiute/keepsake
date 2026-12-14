import { type Codec, type DecodeHint, processPhoto, type WorkerRequest, type WorkerResponse } from './process.ts'

const framesCarryRotation = typeof VideoFrame !== 'undefined' && 'rotation' in VideoFrame.prototype

// ImageDecoder scales JPEGs down while decoding (DCT scaling), so a 60 MP photo never becomes a
// 240 MB bitmap. createImageBitmap ignores resize options until after a full decode.
async function decodeScaled(file: Blob, { size, orientation }: DecodeHint): Promise<ImageBitmap> {
  const stored = orientation >= 5 ? { width: size.height, height: size.width } : size
  const decoder = new ImageDecoder({
    data: file.stream(),
    type: 'image/jpeg',
    desiredWidth: stored.width,
    desiredHeight: stored.height,
  })
  try {
    const { image } = await decoder.decode()
    try {
      const canvas = new OffscreenCanvas(size.width, size.height)
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('No 2D context')
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(image, 0, 0, size.width, size.height)
      return canvas.transferToImageBitmap()
    } finally {
      image.close()
    }
  } finally {
    decoder.close()
  }
}

const codec: Codec<ImageBitmap> = {
  async decode(file, hint) {
    if (hint && typeof ImageDecoder !== 'undefined' && (hint.orientation === 1 || framesCarryRotation)) {
      try {
        return await decodeScaled(file, hint)
      } catch {
        // Fall through to a full decode.
      }
    }
    return createImageBitmap(file, { imageOrientation: 'from-image' })
  },
  async encodeJpeg(image, width, height) {
    const fitted =
      image.width === width && image.height === height
        ? image
        : await createImageBitmap(image, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' })
    try {
      const canvas = new OffscreenCanvas(width, height)
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('No 2D context')
      ctx.drawImage(fitted, 0, 0)
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 })
      return await blob.arrayBuffer()
    } finally {
      if (fitted !== image) fitted.close()
    }
  },
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  let response: WorkerResponse
  try {
    response = { ok: true, photo: await processPhoto(event.data.file, codec) }
  } catch (err) {
    response = { ok: false, error: err instanceof Error ? err.name : 'Error' }
  }
  const transfer = response.ok ? [response.photo.thumb, ...(response.photo.largeImage ? [response.photo.largeImage] : [])] : []
  self.postMessage(response, { transfer })
}
