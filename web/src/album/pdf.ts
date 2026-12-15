import { PDFDocument } from 'pdf-lib'
import type { Layout } from '../agent/client.ts'
import { stripJpegMetadata } from '../library/exif.ts'

// One A4 landscape page per spread, in points (1/72 inch).
export const PAGE = { width: 842, height: 595 }
const MARGIN = 34
const GAP = 11
export const TARGET_DPI = 300
// Below this a print starts to look soft at arm's length.
export const MIN_PRINT_DPI = 150

export type Rect = { x: number; y: number; width: number; height: number }

// PDF space: origin at the bottom left.
export function slotRects(layout: Layout): Rect[] {
  const x = MARGIN
  const y = MARGIN
  const w = PAGE.width - 2 * MARGIN
  const h = PAGE.height - 2 * MARGIN
  const half = (w - GAP) / 2
  const halfH = (h - GAP) / 2
  switch (layout) {
    case 'full':
      return [{ x, y, width: w, height: h }]
    case 'pair':
      return [
        { x, y, width: half, height: h },
        { x: x + half + GAP, y, width: half, height: h },
      ]
    case 'trio':
      return [
        { x, y, width: half, height: h },
        { x: x + half + GAP, y: y + halfH + GAP, width: half, height: halfH },
        { x: x + half + GAP, y, width: half, height: halfH },
      ]
    case 'grid':
      return [
        { x, y: y + halfH + GAP, width: half, height: halfH },
        { x: x + half + GAP, y: y + halfH + GAP, width: half, height: halfH },
        { x, y, width: half, height: halfH },
        { x: x + half + GAP, y, width: half, height: halfH },
      ]
  }
}

export type Crop = { sx: number; sy: number; sw: number; sh: number }

// The centred part of the source that fills the slot without stretching.
export function coverCrop(srcW: number, srcH: number, slot: Rect): Crop {
  const slotRatio = slot.width / slot.height
  if (srcW / srcH > slotRatio) {
    const sw = Math.round(srcH * slotRatio)
    return { sx: Math.round((srcW - sw) / 2), sy: 0, sw, sh: srcH }
  }
  const sh = Math.round(srcW / slotRatio)
  return { sx: 0, sy: Math.round((srcH - sh) / 2), sw: srcW, sh }
}

export const dpiFor = (cropWidthPx: number, slot: Rect) => Math.round(cropWidthPx / (slot.width / 72))

export function outputSize(crop: Crop, slot: Rect): { width: number; height: number } {
  const scale = Math.min(1, (TARGET_DPI * slot.width) / 72 / crop.sw)
  return { width: Math.max(1, Math.round(crop.sw * scale)), height: Math.max(1, Math.round(crop.sh * scale)) }
}

const NEUTRAL_DATE = new Date('2000-01-01T00:00:00Z')

// Images must already be cropped to their slot. Every JPEG is stripped of metadata again here, and
// the document's own fields are fixed values, so the file says nothing about who or when.
export async function buildPdf(pages: { layout: Layout; images: Uint8Array[] }[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  doc.setTitle('Photo album')
  doc.setAuthor('')
  doc.setSubject('')
  doc.setKeywords([])
  doc.setCreator('Keepsake')
  doc.setProducer('Keepsake')
  doc.setCreationDate(NEUTRAL_DATE)
  doc.setModificationDate(NEUTRAL_DATE)
  for (const { layout, images } of pages) {
    const page = doc.addPage([PAGE.width, PAGE.height])
    const rects = slotRects(layout)
    for (let i = 0; i < Math.min(rects.length, images.length); i++) {
      const image = await doc.embedJpg(stripJpegMetadata(images[i]))
      page.drawImage(image, rects[i])
    }
  }
  return doc.save({ useObjectStreams: false })
}
