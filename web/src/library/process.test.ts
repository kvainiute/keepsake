import { describe, expect, it, vi } from 'vitest'
import { containsAscii, fakeJpeg } from './fixtures.test-helpers.ts'
import { type Codec, type DecodeHint, type DecodedImage, fitWithin, processPhoto, THUMB_MAX_EDGE } from './process.ts'

function fakeCodec(width: number, height: number) {
  const close = vi.fn()
  const codec = {
    decode: vi.fn(async (_file: Blob, hint?: DecodeHint) => ({ ...(hint?.size ?? { width, height }), close })),
    encodeJpeg: vi.fn(async () => fakeJpeg({ comment: 'encoder leaked this' }).buffer),
  } satisfies Codec<DecodedImage>
  return { codec, close }
}

describe('fitWithin', () => {
  it('scales the long edge down and never up', () => {
    expect(fitWithin(4000, 3000, 512)).toEqual({ width: 512, height: 384 })
    expect(fitWithin(3000, 4000, 512)).toEqual({ width: 384, height: 512 })
    expect(fitWithin(300, 200, 512)).toEqual({ width: 300, height: 200 })
    expect(fitWithin(10000, 1, 512)).toEqual({ width: 512, height: 1 })
  })
})

describe('processPhoto', () => {
  it('decodes at scan size and returns a metadata-free thumbnail and scan copy', async () => {
    const original = fakeJpeg({ dateTimeOriginal: '2024:06:01 14:03:22', width: 4032, height: 3024 })
    const file = new File([original], 'IMG_0001.jpg', { type: 'image/jpeg' })
    const { codec, close } = fakeCodec(4032, 3024)

    const photo = await processPhoto(file, codec)

    expect(codec.decode).toHaveBeenCalledWith(file, { size: { width: 1600, height: 1200 }, orientation: 1 })
    expect(photo).toMatchObject({ width: 4032, height: 3024, takenAt: '2024-06-01T14:03:22', timeSource: 'camera' })
    expect(photo.contentHash).toMatch(/^[0-9a-f]{64}$/)
    expect(Math.max(photo.thumbWidth, photo.thumbHeight)).toBe(THUMB_MAX_EDGE)
    expect(codec.encodeJpeg).toHaveBeenCalledWith(expect.anything(), 512, 384)
    expect(codec.encodeJpeg).toHaveBeenCalledWith(expect.anything(), 1600, 1200)
    for (const bytes of [new Uint8Array(photo.thumb), new Uint8Array(photo.largeImage as ArrayBuffer)]) {
      expect(containsAscii(bytes, 'Exif')).toBe(false)
      expect(containsAscii(bytes, 'encoder leaked this')).toBe(false)
    }
    expect(JSON.stringify(photo)).not.toContain('IMG_0001')
    expect(close).toHaveBeenCalledOnce()
  })

  it('swaps width and height for rotated photos', async () => {
    const file = new File([fakeJpeg({ orientation: 6, width: 8256, height: 5504 })], 'r.jpg')
    const { codec } = fakeCodec(5504, 8256)

    const photo = await processPhoto(file, codec)

    expect(codec.decode).toHaveBeenCalledWith(file, { size: { width: 1067, height: 1600 }, orientation: 6 })
    expect(photo).toMatchObject({ width: 5504, height: 8256, thumbWidth: 341, thumbHeight: 512 })
  })

  it('decodes at full size when the header has no frame size', async () => {
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'p.png', { type: 'image/png' })
    const { codec } = fakeCodec(2000, 1000)

    const photo = await processPhoto(file, codec)

    expect(codec.decode).toHaveBeenCalledWith(file, undefined)
    expect(photo).toMatchObject({ width: 2000, height: 1000, thumbWidth: 512, thumbHeight: 256 })
  })

  it('keeps no scan copy for photos no bigger than a thumbnail', async () => {
    const file = new File([fakeJpeg({ width: 400, height: 300 })], 's.jpg')
    const { codec } = fakeCodec(400, 300)

    const photo = await processPhoto(file, codec)

    expect(codec.encodeJpeg).toHaveBeenCalledOnce()
    expect(photo.largeImage).toBeUndefined()
  })

  it('falls back to the file modification time and hashes by content', async () => {
    const lastModified = new Date(2022, 0, 2, 3, 4, 5).getTime()
    const bytes = fakeJpeg()
    const a = new File([bytes], 'a.jpg', { lastModified })
    const b = new File([bytes], 'b.jpg', { lastModified })

    const pa = await processPhoto(a, fakeCodec(10, 10).codec)
    const pb = await processPhoto(b, fakeCodec(10, 10).codec)

    expect(pa.takenAt).toBe('2022-01-02T03:04:05')
    expect(pa.timeSource).toBe('file')
    expect(pa.contentHash).toBe(pb.contentHash)
  })

  it('closes the decoded image when encoding fails', async () => {
    const { codec, close } = fakeCodec(10, 10)
    codec.encodeJpeg.mockResolvedValue(new Uint8Array([0, 1, 2]).buffer)
    await expect(processPhoto(new File([fakeJpeg()], 'x.jpg'), codec)).rejects.toThrow()
    expect(close).toHaveBeenCalledOnce()
  })
})
