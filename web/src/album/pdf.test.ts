import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { containsAscii, fakeJpeg } from '../library/fixtures.test-helpers.ts'
import { buildPdf, outputSize, POINTS_PER_CM, REFERENCE_DPI } from './pdf.ts'

describe('outputSize', () => {
  it('scales a source down to the reference resolution for its printed width and never up', () => {
    const big = outputSize(6000, 4000, 15)
    expect(Math.abs(big.width - (REFERENCE_DPI * 15) / 2.54)).toBeLessThanOrEqual(1)
    expect(outputSize(400, 300, 15)).toEqual({ width: 400, height: 300 })
  })
})

describe('buildPdf', () => {
  it('makes pages at the album size with neutral metadata and no EXIF from the images', async () => {
    const jpeg = fakeJpeg({ dateTimeOriginal: '2024:06:01 10:00:00', comment: 'owner: Jane Doe' })
    const print = { x: 1.5, y: 1.5, width: 15, height: 10 }
    const page = { width: 30, height: 30, caption: 'Page 1', prints: [{ jpeg, print, photo: print, label: '1  10x15' }] }
    const bytes = await buildPdf([page, { ...page, caption: 'Page 2' }])
    for (const secret of ['SecretCam', 'Jane Doe', 'Exif', 'xmpmeta', '2024:06:01', 'pdf-lib', 'IMG_']) {
      expect(containsAscii(bytes, secret)).toBe(false)
    }
    const doc = await PDFDocument.load(bytes, { updateMetadata: false })
    expect(doc.getPageCount()).toBe(2)
    const size = doc.getPage(0).getSize()
    expect(size.width).toBeCloseTo(30 * POINTS_PER_CM)
    expect(size.height).toBeCloseTo(30 * POINTS_PER_CM)
    expect(doc.getTitle()).toBe('Photo album layout')
    expect(doc.getAuthor()).toBe('')
    expect(doc.getProducer()).toBe('Keepsake')
    expect(doc.getCreationDate()?.toISOString()).toBe('2000-01-01T00:00:00.000Z')
  })
})
