import type { ProcessedPhoto, WorkerRequest, WorkerResponse } from './process.ts'

export type ImportProgress = { total: number; done: number; added: number; duplicates: number; failed: number }

type WorkerLike = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>

// Without ImageDecoder every worker holds a full-resolution bitmap (~250 MB for 60 MP), so use fewer.
export function defaultWorkerCount(): number {
  const cores = navigator.hardwareConcurrency || 2
  return Math.min(typeof ImageDecoder !== 'undefined' ? 4 : 2, cores)
}

export function createWorkerPool(
  size: number,
  makeWorker: () => WorkerLike = () =>
    new Worker(new URL('./thumbnail.worker.ts', import.meta.url), { type: 'module' }),
) {
  const all = Array.from({ length: size }, makeWorker)
  const idle = [...all]
  const waiting: ((w: WorkerLike) => void)[] = []

  const acquire = () =>
    new Promise<WorkerLike>((resolve) => {
      const w = idle.pop()
      if (w) resolve(w)
      else waiting.push(resolve)
    })

  const release = (w: WorkerLike) => {
    const next = waiting.shift()
    if (next) next(w)
    else idle.push(w)
  }

  const run = (w: WorkerLike, file: File) =>
    new Promise<ProcessedPhoto>((resolve, reject) => {
      w.onmessage = (event: MessageEvent<WorkerResponse>) =>
        event.data.ok ? resolve(event.data.photo) : reject(new Error(event.data.error))
      w.onerror = (event: ErrorEvent) => {
        event.preventDefault()
        reject(new Error('Worker failed'))
      }
      w.postMessage({ file } satisfies WorkerRequest)
    })

  return {
    async process(file: File): Promise<ProcessedPhoto> {
      const w = await acquire()
      try {
        return await run(w, file)
      } finally {
        release(w)
      }
    },
    dispose() {
      for (const w of all) w.terminate()
    },
  }
}

export async function importPhotos(
  files: File[],
  process: (file: File) => Promise<ProcessedPhoto>,
  store: (photo: ProcessedPhoto, file: File) => Promise<{ added: boolean }>,
  { concurrency, onProgress }: { concurrency: number; onProgress?: (p: ImportProgress) => void },
): Promise<ImportProgress> {
  const progress: ImportProgress = { total: files.length, done: 0, added: 0, duplicates: 0, failed: 0 }
  let next = 0

  const runner = async () => {
    while (next < files.length) {
      const file = files[next++]
      try {
        const { added } = await store(await process(file), file)
        if (added) progress.added++
        else progress.duplicates++
      } catch {
        progress.failed++
      }
      progress.done++
      onProgress?.({ ...progress })
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, runner))
  return progress
}
