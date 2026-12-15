import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { containsAscii, fakeJpeg } from '../library/fixtures.test-helpers.ts'
import { buildPdf, dpiFor, outputSize, PAGE, type Rect, spreadRects, TARGET_DPI } from './pdf.ts'

const inside = (r: { x: number; y: number; width: number; height: number }) =>
  r.x >= 0 && r.y >= 0 && r.x + r.width <= PAGE.width && r.y + r.height <= PAGE.height

const overlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

const LAND = 3 / 2
const PORT = 2 / 3

describe('spreadRects', () => {
  it('keeps every photo on the page, unoverlapped and in its own shape', () => {
    for (const ratios of [[LAND], [PORT], [PORT, PORT], [LAND, LAND], [PORT, LAND, PORT], [LAND, LAND, LAND, LAND], [PORT, PORT, LAND, 1]]) {
      const rects = spreadRects(ratios)
      expect(rects).toHaveLength(ratios.length)
      expect(rects.every(inside)).toBe(true)
      rects.forEach((r, i) => expect(r.width / r.height).toBeCloseTo(ratios[i], 6))
      for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) expect(overlap(rects[i], rects[j])).toBe(false)
    }
  })

  it('puts portraits side by side and stacks four landscapes in two rows', () => {
    const [a, b] = spreadRects([PORT, PORT])
    expect(a.y).toBeCloseTo(b.y)
    const four = spreadRects([LAND, LAND, LAND, LAND])
    expect(new Set(four.map((r) => Math.round(r.y))).size).toBe(2)
  })

  it('keeps photos in order, left to right and top to bottom', () => {
    const [a, b, c] = spreadRects([LAND, LAND, LAND])
    const before = (p: Rect, q: Rect) => p.y > q.y + 1 || (Math.abs(p.y - q.y) <= 1 && p.x < q.x)
    expect(before(a, b) && before(b, c)).toBe(true)
  })
})

describe('print resolution', () => {
  it('shows that a 512 px thumbnail is far below print resolution and an original is not', () => {
    const [full] = spreadRects([4 / 3])
    const [cell] = spreadRects([4 / 3, 4 / 3, 4 / 3, 4 / 3])
    expect(dpiFor(512, full)).toBeLessThan(60)
    expect(dpiFor(512, cell)).toBeLessThan(110)
    expect(dpiFor(6000, full)).toBeGreaterThanOrEqual(TARGET_DPI * 0.9)
  })

  it('scales large sources down to the target resolution and never up', () => {
    const [full] = spreadRects([4 / 3])
    const big = outputSize(8000, 6000, full)
    expect(Math.abs(dpiFor(big.width, full) - TARGET_DPI)).toBeLessThanOrEqual(1)
    expect(outputSize(400, 300, full)).toEqual({ width: 400, height: 300 })
  })
})

describe('buildPdf', () => {
  it('makes one page per spread with neutral metadata and no EXIF from the images', async () => {
    const jpeg = fakeJpeg({ dateTimeOriginal: '2024:06:01 10:00:00', comment: 'owner: Jane Doe' })
    const [one] = spreadRects([1])
    const two = spreadRects([1, 1])
    const bytes = await buildPdf([{ images: [{ jpeg, rect: one }] }, { images: two.map((rect) => ({ jpeg, rect })) }])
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
