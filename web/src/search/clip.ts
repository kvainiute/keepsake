import { getThumb } from '../library/storage.ts'
import { type DownloadMessage, isDownloadMessage } from '../modelDownload.ts'
import type { ClipRequest, ClipResponse } from './protocol.ts'
import { mean, NEUTRAL_PROMPTS, type SceneVectors } from './rank.ts'
import { SCENE_LABELS, scenePrompts } from './scenes.ts'
import { saveEmbedding, unembeddedPhotoIds } from './storage.ts'

export type EmbedImage = (image: Blob) => Promise<Float32Array>
export type EmbedTexts = (texts: string[]) => Promise<Float32Array[]>
export type Clip = { embedImage: EmbedImage; embedTexts: EmbedTexts; prefetchText: () => Promise<void>; dispose: () => void }

type Payload = { kind: 'image'; image: Blob } | { kind: 'text'; texts: string[] } | { kind: 'prefetch' }

export function createClipWorker(onDownload?: (m: DownloadMessage) => void): Clip {
  const worker = new Worker(new URL('./clip.worker.ts', import.meta.url), { type: 'module' })
  const pending = new Map<number, (r: ClipResponse) => void>()
  let next = 1
  worker.onmessage = (event: MessageEvent<ClipResponse | DownloadMessage>) => {
    if (isDownloadMessage(event.data)) return onDownload?.(event.data)
    pending.get(event.data.requestId)?.(event.data)
    pending.delete(event.data.requestId)
  }
  worker.onerror = () => {
    for (const [requestId, resolve] of pending) resolve({ ok: false, requestId, error: 'WorkerError' })
    pending.clear()
  }
  const send = (payload: Payload) =>
    new Promise<Float32Array[]>((resolve, reject) => {
      const requestId = next++
      pending.set(requestId, (r) => (r.ok ? resolve(r.vectors) : reject(new Error(r.error))))
      worker.postMessage({ ...payload, requestId } satisfies ClipRequest)
    })
  return {
    embedImage: async (image) => (await send({ kind: 'image', image }))[0],
    embedTexts: (texts) => send({ kind: 'text', texts }),
    prefetchText: async () => void (await send({ kind: 'prefetch' })),
    dispose: () => worker.terminate(),
  }
}

export type EmbedProgress = { total: number; done: number; failed: number }

export async function embedLibrary(
  db: IDBDatabase,
  embedImage: EmbedImage,
  onProgress: (p: EmbedProgress) => void = () => {},
  signal?: AbortSignal,
): Promise<EmbedProgress> {
  const pending = await unembeddedPhotoIds(db)
  const progress = { total: pending.length, done: 0, failed: 0 }
  onProgress({ ...progress })
  for (const photoId of pending) {
    if (signal?.aborted) break
    try {
      const thumb = await getThumb(db, photoId)
      if (!thumb) throw new Error('NotFound')
      await saveEmbedding(db, photoId, await embedImage(thumb))
    } catch {
      progress.failed++
    }
    progress.done++
    onProgress({ ...progress })
  }
  return progress
}

const sceneCache = new WeakMap<EmbedTexts, Promise<SceneVectors>>()

export function sceneVectors(embedTexts: EmbedTexts): Promise<SceneVectors> {
  let cached = sceneCache.get(embedTexts)
  if (!cached) {
    cached = (async () => {
      const prompts = SCENE_LABELS.map(scenePrompts)
      const vectors = await embedTexts(prompts.flat())
      let at = 0
      return new Map(SCENE_LABELS.map((label, i) => {
        const own = vectors.slice(at, (at += prompts[i].length))
        return [label, mean(own)]
      }))
    })()
    cached.catch(() => sceneCache.delete(embedTexts))
    sceneCache.set(embedTexts, cached)
  }
  return cached
}

const neutralCache = new WeakMap<EmbedTexts, Promise<Float32Array[]>>()

export function neutralVectors(embedTexts: EmbedTexts): Promise<Float32Array[]> {
  let cached = neutralCache.get(embedTexts)
  if (!cached) {
    cached = embedTexts(NEUTRAL_PROMPTS)
    cached.catch(() => neutralCache.delete(embedTexts))
    neutralCache.set(embedTexts, cached)
  }
  return cached
}
