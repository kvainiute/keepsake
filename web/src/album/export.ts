import { getLargeImage, getThumb } from '../library/storage.ts'
import type { Page } from './album.ts'
import { buildPdf, outputSize, type PdfPage } from './pdf.ts'
import { type PageSize, photoInPrint, type Placement, placePrints, printBox, type PrintSize } from './prints.ts'

export type ExportProgress = { done: number; total: number }

// Re-encoding through a canvas drops every byte of the source file other than its pixels.
async function render(source: Blob, widthCm: number): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(source, { imageOrientation: 'from-image' })
  try {
    const size = outputSize(bitmap.width, bitmap.height, widthCm)
    const canvas = new OffscreenCanvas(size.width, size.height)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('No 2D canvas')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, size.width, size.height)
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 })
    return new Uint8Array(await blob.arrayBuffer())
  } finally {
    bitmap.close()
  }
}

// A layout reference only: drawn from this browser's copies, not the original files.
export async function exportReference(
  db: IDBDatabase,
  album: Page[],
  page: PageSize,
  sizeOf: (id: string) => PrintSize,
  ratioOf: (id: string) => number,
  placed: Placement,
  onProgress?: (p: ExportProgress) => void,
): Promise<Blob> {
  const total = album.reduce((sum, s) => sum + s.photoIds.length, 0)
  const pages: PdfPage[] = []
  let number = 0
  for (const [i, spread] of album.entries()) {
    const { boxes, z } = placePrints(page, spread.photoIds.map((id) => ({ id, ...printBox(sizeOf(id), ratioOf(id)) })), placed)
    const prints: (PdfPage['prints'][number] & { z: number })[] = []
    for (const [k, id] of spread.photoIds.entries()) {
      const source = (await getLargeImage(db, id)) ?? (await getThumb(db, id))
      if (!source) throw new Error('Photo missing')
      const photo = photoInPrint(boxes[k], ratioOf(id))
      const size = sizeOf(id)
      prints.push({ jpeg: await render(source, photo.width), print: boxes[k], photo, label: `${++number}  ${size.short}x${size.long}`, z: z[k] })
      onProgress?.({ done: number, total })
    }
    pages.push({ width: page.width, height: page.height, caption: `Page ${i + 1}`, prints: prints.sort((a, b) => a.z - b.z) })
  }
  return new Blob([(await buildPdf(pages)) as Uint8Array<ArrayBuffer>], { type: 'application/pdf' })
}
