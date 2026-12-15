import { PDFDocument } from 'pdf-lib'
import { stripJpegMetadata } from '../library/exif.ts'

// One A4 landscape page per spread, in points (1/72 inch).
export const PAGE = { width: 842, height: 595 }
const MARGIN = 34
const GAP = 11
export const TARGET_DPI = 300
// Below this a print starts to look soft at arm's length.
export const MIN_PRINT_DPI = 150

export type Rect = { x: number; y: number; width: number; height: number }

const BOX = { x: MARGIN, y: MARGIN, width: PAGE.width - 2 * MARGIN, height: PAGE.height - 2 * MARGIN }

function rowSplits(n: number): number[][] {
  const out: number[][] = []
  for (let mask = 0; mask < 1 << (n - 1); mask++) {
    const sizes: number[] = []
    let size = 1
    for (let i = 0; i < n - 1; i++) {
      if (mask & (1 << i)) {
        sizes.push(size)
        size = 1
      } else size++
    }
    out.push([...sizes, size])
  }
  return out
}

// Photos keep their own shape: they go in rows, in order, picking the split into rows that shows
// them largest, centred on the page. PDF space: origin at the bottom left.
export function spreadRects(ratios: number[]): Rect[] {
  if (!ratios.length) return []
  let best: { area: number; rects: Rect[] } | null = null
  for (const sizes of rowSplits(ratios.length)) {
    let at = 0
    const rows = sizes.map((size) => ratios.slice(at, (at += size)))
    const natural = rows.map((r) => (BOX.width - GAP * (r.length - 1)) / r.reduce((sum, x) => sum + x, 0))
    const scale = Math.min(1, (BOX.height - GAP * (rows.length - 1)) / natural.reduce((sum, h) => sum + h, 0))
    const heights = natural.map((h) => h * scale)
    let top = BOX.y + (BOX.height + heights.reduce((sum, h) => sum + h, 0) + GAP * (rows.length - 1)) / 2
    const rects: Rect[] = []
    rows.forEach((row, i) => {
      const h = heights[i]
      const rowWidth = row.reduce((sum, r) => sum + r * h, 0) + GAP * (row.length - 1)
      let x = BOX.x + (BOX.width - rowWidth) / 2
      top -= h
      for (const r of row) {
        rects.push({ x, y: top, width: r * h, height: h })
        x += r * h + GAP
      }
      top -= GAP
    })
    const area = rects.reduce((sum, r) => sum + r.width * r.height, 0)
    if (!best || area > best.area + 1e-6) best = { area, rects }
  }
  return best?.rects ?? []
}

export const dpiFor = (widthPx: number, rect: Rect) => Math.round(widthPx / (rect.width / 72))

export function outputSize(srcW: number, srcH: number, rect: Rect): { width: number; height: number } {
  const scale = Math.min(1, (TARGET_DPI * rect.width) / 72 / srcW)
  return { width: Math.max(1, Math.round(srcW * scale)), height: Math.max(1, Math.round(srcH * scale)) }
}

const NEUTRAL_DATE = new Date('2000-01-01T00:00:00Z')

// Images keep their own shape and are drawn in their rect. Every JPEG is stripped of metadata again here, and
// the document's own fields are fixed values, so the file says nothing about who or when.
export async function buildPdf(pages: { images: { jpeg: Uint8Array; rect: Rect }[] }[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  doc.setTitle('Photo album')
  doc.setAuthor('')
  doc.setSubject('')
  doc.setKeywords([])
  doc.setCreator('Keepsake')
  doc.setProducer('Keepsake')
  doc.setCreationDate(NEUTRAL_DATE)
  doc.setModificationDate(NEUTRAL_DATE)
  for (const { images } of pages) {
    const page = doc.addPage([PAGE.width, PAGE.height])
    for (const { jpeg, rect } of images) page.drawImage(await doc.embedJpg(stripJpegMetadata(jpeg)), rect)
  }
  return doc.save({ useObjectStreams: false })
}
