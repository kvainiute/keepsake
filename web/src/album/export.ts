import { getLargeImage, getThumb } from '../library/storage.ts'
import { listOriginals, readOriginal, requestFolderAccess } from '../library/originals.ts'
import type { Spread } from './album.ts'
import { buildPdf, coverCrop, dpiFor, MIN_PRINT_DPI, outputSize, type Rect, slotRects } from './pdf.ts'

export type ExportProgress = { done: number; total: number }
export type ExportResult = { pdf: Blob; fromOriginals: number; lowResolution: string[] }

// Re-encoding through a canvas drops every byte of the source file other than its pixels.
async function renderSlot(source: Blob, slot: Rect): Promise<{ jpeg: Uint8Array; dpi: number }> {
  const bitmap = await createImageBitmap(source, { imageOrientation: 'from-image' })
  try {
    const crop = coverCrop(bitmap.width, bitmap.height, slot)
    const size = outputSize(crop, slot)
    const canvas = new OffscreenCanvas(size.width, size.height)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('No 2D canvas')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, size.width, size.height)
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 })
    return { jpeg: new Uint8Array(await blob.arrayBuffer()), dpi: dpiFor(crop.sw, slot) }
  } finally {
    bitmap.close()
  }
}

// Call from the export click: reading the originals may need the browser's permission prompt.
export async function exportAlbum(
  db: IDBDatabase,
  album: Spread[],
  onProgress?: (p: ExportProgress) => void,
): Promise<ExportResult> {
  const ids = album.flatMap((s) => s.photoIds)
  const handles = await listOriginals(db, ids)
  const granted = await requestFolderAccess([...handles.values()])
  let fromOriginals = 0
  const lowResolution: string[] = []
  const pages: { layout: Spread['layout']; images: Uint8Array[] }[] = []
  let done = 0
  for (const spread of album) {
    const rects = slotRects(spread.layout)
    const images: Uint8Array[] = []
    for (const [i, id] of spread.photoIds.entries()) {
      const original = await readOriginal(handles.get(id), granted)
      const source = original ?? (await getLargeImage(db, id)) ?? (await getThumb(db, id))
      if (!source) throw new Error('Photo missing')
      if (original) fromOriginals++
      const { jpeg, dpi } = await renderSlot(source, rects[i])
      if (dpi < MIN_PRINT_DPI) lowResolution.push(id)
      images.push(jpeg)
      onProgress?.({ done: ++done, total: ids.length })
    }
    pages.push({ layout: spread.layout, images })
  }
  const bytes = await buildPdf(pages)
  return { pdf: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }), fromOriginals, lowResolution }
}
