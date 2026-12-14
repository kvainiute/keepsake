import { getThumb } from '../library/storage.ts'
import type { FaceWorkerRequest, FaceWorkerResponse } from './protocol.ts'
import { groupUnassignedFaces, saveScan, unscannedPhotoIds } from './storage.ts'

export type ScanProgress = {
  total: number
  done: number
  faces: number
  skippedSmall: number
  failed: number
  backend?: 'webgpu' | 'wasm'
}

export type Detect = (request: FaceWorkerRequest) => Promise<FaceWorkerResponse>

// Scans photos one at a time (the models already use the GPU or every WASM lane they get), then
// groups whatever faces are still without a person.
export async function scanLibrary(
  db: IDBDatabase,
  detect: Detect,
  onProgress: (p: ScanProgress) => void = () => {},
): Promise<ScanProgress> {
  const ids = await unscannedPhotoIds(db)
  const progress: ScanProgress = { total: ids.length, done: 0, faces: 0, skippedSmall: 0, failed: 0 }
  onProgress({ ...progress })
  for (const photoId of ids) {
    const image = await getThumb(db, photoId)
    const result: FaceWorkerResponse = image
      ? await detect({ photoId, image })
      : { ok: false, photoId, error: 'NotFound' }
    if (result.ok) {
      await saveScan(db, photoId, result.faces)
      progress.faces += result.faces.length
      progress.skippedSmall += result.skippedSmall
      progress.backend = result.backend
    } else {
      progress.failed++
    }
    progress.done++
    onProgress({ ...progress })
  }
  await groupUnassignedFaces(db)
  return progress
}

export function createFaceWorker(): { detect: Detect; dispose: () => void } {
  const worker = new Worker(new URL('./face.worker.ts', import.meta.url), { type: 'module' })
  const pending = new Map<string, (r: FaceWorkerResponse) => void>()
  worker.onmessage = (event: MessageEvent<FaceWorkerResponse>) => {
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
