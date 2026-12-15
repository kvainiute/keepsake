import { getLargeImage, getThumb } from '../library/storage.ts'
import { listOriginals, readOriginal, requestFolderAccess } from '../library/originals.ts'
import type { Spread } from './album.ts'
import { buildPdf, dpiFor, MIN_PRINT_DPI, outputSize, type Rect, spreadRects } from './pdf.ts'

export type ExportProgress = { done: number; total: number }
export type ExportResult = { pdf: Blob; fromOriginals: number; lowResolution: string[] }

// Re-encoding through a canvas drops every byte of the source file other than its pixels.
async function render(source: Blob, rect: Rect): Promise<{ jpeg: Uint8Array; dpi: number }> {
  const bitmap = await createImageBitmap(source, { imageOrientation: 'from-image' })
  try {
    const size = outputSize(bitmap.width, bitmap.height, rect)
    const canvas = new OffscreenCanvas(size.width, size.height)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('No 2D canvas')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, size.width, size.height)
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 })
    return { jpeg: new Uint8Array(await blob.arrayBuffer()), dpi: dpiFor(bitmap.width, rect) }
  } finally {
    bitmap.close()
  }
}

// Call from the export click: reading the originals may need the browser's permission prompt.
export async function exportAlbum(
  db: IDBDatabase,
  album: Spread[],
  ratioOf: (id: string) => number,
  onProgress?: (p: ExportProgress) => void,
): Promise<ExportResult> {
  const ids = album.flatMap((s) => s.photoIds)
  const handles = await listOriginals(db, ids)
  const granted = await requestFolderAccess([...handles.values()])
  let fromOriginals = 0
  const lowResolution: string[] = []
  const pages: { images: { jpeg: Uint8Array; rect: Rect }[] }[] = []
  let done = 0
  for (const spread of album) {
    const rects = spreadRects(spread.photoIds.map(ratioOf))
    const images: { jpeg: Uint8Array; rect: Rect }[] = []
    for (const [i, id] of spread.photoIds.entries()) {
      const original = await readOriginal(handles.get(id), granted)
      const source = original ?? (await getLargeImage(db, id)) ?? (await getThumb(db, id))
      if (!source) throw new Error('Photo missing')
      if (original) fromOriginals++
      const { jpeg, dpi } = await render(source, rects[i])
      if (dpi < MIN_PRINT_DPI) lowResolution.push(id)
      images.push({ jpeg, rect: rects[i] })
      onProgress?.({ done: ++done, total: ids.length })
    }
    pages.push({ images })
  }
  const bytes = await buildPdf(pages)
  return { pdf: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }), fromOriginals, lowResolution }
}
