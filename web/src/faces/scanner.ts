import { refreshSuggestions, saveAppearance } from '../appearance/storage.ts'
import { getThumb } from '../library/storage.ts'
import type { FaceWorkerRequest, FaceWorkerResponse } from './protocol.ts'
import { groupUnassignedFaces, pendingScans, saveScan } from './storage.ts'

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

// Scans photos one at a time (the models already use the GPU or every WASM lane they get), groups
// whatever faces are still without a person, then makes outfit and same-moment suggestions.
export async function scanLibrary(
  db: IDBDatabase,
  detect: Detect,
  onProgress: (p: ScanProgress) => void = () => {},
): Promise<ScanProgress> {
  const pending = await pendingScans(db)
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
  for (const { photoId, faces, appearance } of pending) {
    const image = await getThumb(db, photoId)
    const result: FaceWorkerResponse = image
      ? await detect({ photoId, image, faces, appearance })
      : { ok: false, photoId, error: 'NotFound' }
    if (result.ok) {
      if (result.faces) {
        await saveScan(db, photoId, result.faces)
        progress.faces += result.faces.length
        progress.skippedSmall += result.skippedSmall
      }
      if (result.appearance) {
        await saveAppearance(db, photoId, result.appearance.bodies, result.appearance.signature)
        progress.bodies += result.appearance.bodies.length
        progress.skippedSmallBodies += result.appearance.skippedSmall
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
