import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWorkerPool, importPhotos } from './importer.ts'
import type { ProcessedPhoto, WorkerRequest, WorkerResponse } from './process.ts'

const processed = (contentHash: string): ProcessedPhoto => ({
  contentHash,
  takenAt: '2024-01-01T00:00:00',
  timeSource: 'camera',
  width: 1,
  height: 1,
  thumb: new ArrayBuffer(1),
  thumbWidth: 1,
  thumbHeight: 1,
})

const file = (name: string) => new File(['x'], name)

afterEach(() => vi.unstubAllGlobals())

describe('importPhotos', () => {
  it('counts added, duplicate and failed photos and never touches the network', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const seen = new Set<string>()
    const progress: number[] = []

    const result = await importPhotos(
      ['a', 'b', 'a', 'bad', 'c'].map(file),
      async (f) => {
        if (f.name === 'bad') throw new Error('decode failed')
        return processed(f.name)
      },
      async (p) => {
        const added = !seen.has(p.contentHash)
        seen.add(p.contentHash)
        return { added }
      },
      { concurrency: 2, onProgress: (p) => progress.push(p.done) },
    )

    expect(result).toEqual({ total: 5, done: 5, added: 3, duplicates: 1, failed: 1 })
    expect(progress).toEqual([1, 2, 3, 4, 5])
    expect(fetch).not.toHaveBeenCalled()
  })

  it('keeps at most `concurrency` photos in flight', async () => {
    let inFlight = 0
    let peak = 0
    await importPhotos(
      Array.from({ length: 10 }, (_, i) => file(String(i))),
      async (f) => {
        peak = Math.max(peak, ++inFlight)
        await new Promise((r) => setTimeout(r, 1))
        inFlight--
        return processed(f.name)
      },
      async () => ({ added: true }),
      { concurrency: 3 },
    )
    expect(peak).toBe(3)
  })

  it('handles an empty selection', async () => {
    const result = await importPhotos([], vi.fn(), vi.fn(), { concurrency: 4 })
    expect(result).toEqual({ total: 0, done: 0, added: 0, duplicates: 0, failed: 0 })
  })
})

describe('createWorkerPool', () => {
  function fakeWorker(busy: Set<unknown>) {
    const w = {
      onmessage: null as ((e: MessageEvent<WorkerResponse>) => void) | null,
      onerror: null,
      terminate: vi.fn(),
      postMessage(msg: WorkerRequest) {
        if (busy.has(w)) throw new Error('worker given two jobs at once')
        busy.add(w)
        setTimeout(() => {
          busy.delete(w)
          const data: WorkerResponse =
            msg.file.name === 'bad' ? { ok: false, error: 'EncodingError' } : { ok: true, photo: processed(msg.file.name) }
          w.onmessage?.({ data } as MessageEvent<WorkerResponse>)
        }, 1)
      },
    }
    return w
  }

  it('gives each worker one job at a time and surfaces worker errors', async () => {
    const busy = new Set<unknown>()
    const workers: ReturnType<typeof fakeWorker>[] = []
    const pool = createWorkerPool(2, () => {
      const w = fakeWorker(busy)
      workers.push(w)
      return w as unknown as Worker
    })

    const results = await Promise.allSettled(['a', 'b', 'c', 'bad', 'd'].map((n) => pool.process(file(n))))
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'rejected', 'fulfilled'])
    expect((results[2] as PromiseFulfilledResult<ProcessedPhoto>).value.contentHash).toBe('c')

    pool.dispose()
    expect(workers).toHaveLength(2)
    for (const w of workers) expect(w.terminate).toHaveBeenCalledOnce()
  })
})
