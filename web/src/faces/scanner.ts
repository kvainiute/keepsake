import { refreshSuggestions, saveBodies, saveSignature } from '../appearance/storage.ts'
import { getLargeImage, getThumb } from '../library/storage.ts'
import { type DownloadMessage, isDownloadMessage } from '../modelDownload.ts'
import type { FaceWorkerRequest, FaceWorkerResponse } from './protocol.ts'
import { groupUnassignedFaces, pendingScans, type ScanMode, saveScan } from './storage.ts'

export type ScanProgress = {
  total: number
  done: number
  faces: number
  bodies: number
  skippedSmall: number
  skippedSmallBodies: number
  suggestions: number
  failed: number
  backend?: 'webgpu' | 'wasm'
}

export type Detect = (request: FaceWorkerRequest) => Promise<FaceWorkerResponse>

// Scans photos one at a time (the models already use the GPU or every WASM lane they get) until done
// or aborted, groups whatever faces are still without a person, then makes outfit and same-moment
// suggestions.
export async function scanLibrary(
  db: IDBDatabase,
  detect: Detect,
  onProgress: (p: ScanProgress) => void = () => {},
  mode: ScanMode = 'faces',
  signal?: AbortSignal,
): Promise<ScanProgress> {
  const pending = await pendingScans(db, mode)
  const progress: ScanProgress = {
    total: pending.length,
    done: 0,
    faces: 0,
    bodies: 0,
    skippedSmall: 0,
    skippedSmallBodies: 0,
    suggestions: 0,
    failed: 0,
  }
  onProgress({ ...progress })
  for (const { photoId, ...parts } of pending) {
    if (signal?.aborted) break
    const image = await getThumb(db, photoId)
    const faceImage = parts.faces ? await getLargeImage(db, photoId) : undefined
    const result: FaceWorkerResponse = image
      ? await detect({ photoId, image, ...(faceImage && { faceImage }), ...parts })
      : { ok: false, photoId, error: 'NotFound' }
    if (result.ok) {
      if (result.faces) {
        await saveScan(db, photoId, result.faces)
        progress.faces += result.faces.length
        progress.skippedSmall += result.skippedSmall
      }
      if (result.signature) await saveSignature(db, photoId, result.signature)
      if (result.bodies) {
        await saveBodies(db, photoId, result.bodies.bodies)
        progress.bodies += result.bodies.bodies.length
        progress.skippedSmallBodies += result.bodies.skippedSmall
      }
      progress.backend = result.backend
    } else {
      progress.failed++
    }
    progress.done++
    onProgress({ ...progress })
  }
  await groupUnassignedFaces(db)
  progress.suggestions = await refreshSuggestions(db)
  onProgress({ ...progress })
  return progress
}

export function createFaceWorker(onDownload?: (m: DownloadMessage) => void): { detect: Detect; dispose: () => void } {
  const worker = new Worker(new URL('./face.worker.ts', import.meta.url), { type: 'module' })
  const pending = new Map<string, (r: FaceWorkerResponse) => void>()
  worker.onmessage = (event: MessageEvent<FaceWorkerResponse | DownloadMessage>) => {
    if (isDownloadMessage(event.data)) return onDownload?.(event.data)
    pending.get(event.data.photoId)?.(event.data)
    pending.delete(event.data.photoId)
  }
  worker.onerror = () => {
    for (const [photoId, resolve] of pending) resolve({ ok: false, photoId, error: 'WorkerError' })
    pending.clear()
  }
  return {
    detect: (request) =>
      new Promise((resolve) => {
        pending.set(request.photoId, resolve)
        worker.postMessage(request)
      }),
    dispose: () => worker.terminate(),
  }
}
