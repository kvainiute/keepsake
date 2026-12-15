import { describe, expect, it, vi } from 'vitest'
import type { ScanProgress } from './faces/scanner.ts'
import { createDownloadTracker, type DownloadMessage } from './modelDownload.ts'
import { overallFraction, SCAN_STEPS, scanPosition, SEARCH_STEPS, searchPosition } from './progressSteps.ts'

const faces = (done: number, total: number) => ({ done, total }) as ScanProgress
const search = (done: number, total: number) => ({ done, total, failed: 0 })

describe('scan progress', () => {
  it('downloads first, then processes faces and search together, then groups', () => {
    expect(scanPosition({ loaded: 0, total: 0 }, null, null)).toEqual({ current: 'download', fraction: 0 })
    expect(scanPosition({ loaded: 30, total: 120 }, faces(0, 10), search(0, 10))).toEqual({ current: 'download', fraction: 0.25 })
    expect(scanPosition({ loaded: 120, total: 120 }, faces(10, 10), search(0, 10))).toEqual({ current: 'process', fraction: 0.5 })
    expect(scanPosition({ loaded: 120, total: 120 }, faces(10, 10), search(10, 10))).toEqual({ current: 'group', fraction: 0 })
  })

  it('turns the step and its share into one percentage', () => {
    expect(overallFraction(SCAN_STEPS, { current: 'download', fraction: 0.5 })).toBeCloseTo(0.1)
    expect(overallFraction(SCAN_STEPS, { current: 'process', fraction: 0.5 })).toBeCloseTo(0.525)
    expect(overallFraction(SCAN_STEPS, { current: 'group', fraction: 0 })).toBeCloseTo(0.85)
    expect(overallFraction(SCAN_STEPS, { current: 'process', fraction: 3 })).toBeCloseTo(0.85)
  })

  it('never goes backwards as a scan moves on', () => {
    const states = [
      scanPosition({ loaded: 0, total: 100 }, faces(0, 4), search(0, 4)),
      scanPosition({ loaded: 100, total: 100 }, faces(0, 4), search(0, 4)),
      scanPosition({ loaded: 100, total: 100 }, faces(1, 4), search(0, 4)),
      scanPosition({ loaded: 100, total: 100 }, faces(4, 4), search(3, 4)),
      scanPosition({ loaded: 100, total: 100 }, faces(4, 4), search(4, 4)),
    ].map((p) => overallFraction(SCAN_STEPS, p))
    expect([...states].sort((a, b) => a - b)).toEqual(states)
  })

  it('search on its own downloads and then embeds', () => {
    expect(searchPosition({ loaded: 50, total: 100 }, search(0, 8))).toEqual({ current: 'download', fraction: 0.5 })
    expect(searchPosition({ loaded: 50, total: 100 }, search(8, 8))).toEqual({ current: 'download', fraction: 0.5 })
    expect(searchPosition({ loaded: 100, total: 100 }, search(0, 0))).toEqual({ current: 'process', fraction: 1 })
    expect(overallFraction(SEARCH_STEPS, searchPosition({ loaded: 100, total: 100 }, search(4, 8)))).toBeCloseTo(0.7)
  })
})

describe('createDownloadTracker', () => {
  it('reports bytes summed over every model file', async () => {
    const bodies: Record<string, Uint8Array[]> = { '/a': [new Uint8Array(3), new Uint8Array(2)], '/b': [new Uint8Array(5)] }
    vi.stubGlobal('fetch', async (url: string) => {
      const chunks = bodies[url]
      const size = chunks.reduce((n, c) => n + c.length, 0)
      const stream = new ReadableStream({
        start(c) {
          for (const chunk of chunks) c.enqueue(chunk)
          c.close()
        },
      })
      return new Response(stream, { headers: { 'Content-Length': String(size) } })
    })
    const messages: DownloadMessage[] = []
    const fetchModel = createDownloadTracker((m) => messages.push(m))
    const [a, b] = await Promise.all([fetchModel('/a'), fetchModel('/b')])
    vi.unstubAllGlobals()
    expect([a.length, b.length]).toEqual([5, 5])
    expect(messages.at(-1)).toEqual({ kind: 'download', loaded: 10, total: 10 })
  })
})
