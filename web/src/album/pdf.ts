import { PDFDocument, rgb, StandardFonts } from 'pdf-lib'
import { stripJpegMetadata } from '../library/exif.ts'
import type { Box } from './prints.ts'

export const POINTS_PER_CM = 72 / 2.54
export const REFERENCE_DPI = 150

export type PdfPrint = { jpeg: Uint8Array; print: Box; photo: Box; label: string }
export type PdfPage = { width: number; height: number; caption: string; prints: PdfPrint[] }

export function outputSize(srcW: number, srcH: number, widthCm: number): { width: number; height: number } {
  const scale = Math.min(1, (REFERENCE_DPI * widthCm) / 2.54 / srcW)
  return { width: Math.max(1, Math.round(srcW * scale)), height: Math.max(1, Math.round(srcH * scale)) }
}

const NEUTRAL_DATE = new Date('2000-01-01T00:00:00Z')

// Pages and boxes in centimetres from the top left. Every JPEG is stripped of metadata again here, and
// the document's own fields are fixed values, so the file says nothing about who or when.
export async function buildPdf(pages: PdfPage[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  doc.setTitle('Photo album layout')
  doc.setAuthor('')
  doc.setSubject('')
  doc.setKeywords([])
  doc.setCreator('Keepsake')
  doc.setProducer('Keepsake')
  doc.setCreationDate(NEUTRAL_DATE)
  doc.setModificationDate(NEUTRAL_DATE)
  const font = await doc.embedFont(StandardFonts.Helvetica)
  for (const p of pages) {
    const page = doc.addPage([p.width * POINTS_PER_CM, p.height * POINTS_PER_CM])
    const rect = (b: Box) => ({
      x: b.x * POINTS_PER_CM,
      y: (p.height - b.y - b.height) * POINTS_PER_CM,
      width: b.width * POINTS_PER_CM,
      height: b.height * POINTS_PER_CM,
    })
    page.drawText(p.caption, { x: 0.6 * POINTS_PER_CM, y: 0.5 * POINTS_PER_CM, size: 8, font, color: rgb(0.45, 0.45, 0.45) })
    for (const print of p.prints) {
      const box = rect(print.print)
      page.drawRectangle({ ...box, color: rgb(1, 1, 1), borderColor: rgb(0.75, 0.75, 0.75), borderWidth: 0.5 })
      page.drawImage(await doc.embedJpg(stripJpegMetadata(print.jpeg)), rect(print.photo))
      const width = font.widthOfTextAtSize(print.label, 8) + 6
      page.drawRectangle({ x: box.x, y: box.y + box.height - 12, width, height: 12, color: rgb(1, 1, 1), opacity: 0.85 })
      page.drawText(print.label, { x: box.x + 3, y: box.y + box.height - 9, size: 8, font, color: rgb(0.1, 0.1, 0.1) })
    }
  }
  return doc.save({ useObjectStreams: false })
}
