import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { containsAscii, fakeJpeg } from '../library/fixtures.test-helpers.ts'
import { buildPdf, coverCrop, dpiFor, outputSize, PAGE, slotRects, TARGET_DPI } from './pdf.ts'

const inside = (r: { x: number; y: number; width: number; height: number }) =>
  r.x >= 0 && r.y >= 0 && r.x + r.width <= PAGE.width && r.y + r.height <= PAGE.height

const overlap = (a: ReturnType<typeof slotRects>[number], b: ReturnType<typeof slotRects>[number]) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

describe('layouts', () => {
  it('has one slot per photo, all on the page and none overlapping', () => {
    for (const [layout, slots] of [['full', 1], ['pair', 2], ['trio', 3], ['grid', 4]] as const) {
      const rects = slotRects(layout)
      expect(rects).toHaveLength(slots)
      expect(rects.every(inside)).toBe(true)
      for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) expect(overlap(rects[i], rects[j])).toBe(false)
    }
  })
})

describe('print resolution', () => {
  it('crops to fill the slot without stretching', () => {
    const slot = { x: 0, y: 0, width: 300, height: 200 }
    expect(coverCrop(4000, 2000, slot)).toEqual({ sx: 500, sy: 0, sw: 3000, sh: 2000 })
    expect(coverCrop(2000, 3000, slot)).toEqual({ sx: 0, sy: 834, sw: 2000, sh: 1333 })
  })

  it('shows that a 512 px thumbnail is far below print resolution and an original is not', () => {
    const [full] = slotRects('full')
    const [cell] = slotRects('grid')
    expect(dpiFor(coverCrop(512, 384, full).sw, full)).toBeLessThan(60)
    expect(dpiFor(coverCrop(512, 384, cell).sw, cell)).toBeLessThan(110)
    expect(dpiFor(coverCrop(6000, 4000, full).sw, full)).toBeGreaterThanOrEqual(TARGET_DPI * 0.9)
  })

  it('scales large sources down to the target resolution and never up', () => {
    const [full] = slotRects('full')
    const big = outputSize(coverCrop(8000, 6000, full), full)
    expect(Math.abs(dpiFor(big.width, full) - TARGET_DPI)).toBeLessThanOrEqual(1)
    expect(outputSize({ sx: 0, sy: 0, sw: 400, sh: 300 }, full)).toEqual({ width: 400, height: 300 })
  })
})

describe('buildPdf', () => {
  it('makes one page per spread with neutral metadata and no EXIF from the images', async () => {
    const jpeg = fakeJpeg({ dateTimeOriginal: '2024:06:01 10:00:00', comment: 'owner: Jane Doe' })
    const bytes = await buildPdf([
      { layout: 'full', images: [jpeg] },
      { layout: 'pair', images: [jpeg, jpeg] },
    ])
    for (const secret of ['SecretCam', 'Jane Doe', 'Exif', 'xmpmeta', '2024:06:01', 'pdf-lib', 'IMG_']) {
      expect(containsAscii(bytes, secret)).toBe(false)
    }
    const doc = await PDFDocument.load(bytes, { updateMetadata: false })
    expect(doc.getPageCount()).toBe(2)
    expect(doc.getPage(0).getSize()).toEqual(PAGE)
    expect(doc.getTitle()).toBe('Photo album')
    expect(doc.getAuthor()).toBe('')
    expect(doc.getProducer()).toBe('Keepsake')
    expect(doc.getCreator()).toBe('Keepsake')
    expect(doc.getCreationDate()?.toISOString()).toBe('2000-01-01T00:00:00.000Z')
    expect(doc.getModificationDate()?.toISOString()).toBe('2000-01-01T00:00:00.000Z')
  })
})
