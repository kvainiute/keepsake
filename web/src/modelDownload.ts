export type DownloadMessage = { kind: 'download'; loaded: number; total: number }

export const isDownloadMessage = (data: unknown): data is DownloadMessage =>
  typeof data === 'object' && data !== null && (data as { kind?: unknown }).kind === 'download'

// Sums every model file a worker fetches, so the page can show one byte count per worker.
export function createDownloadTracker(post: (m: DownloadMessage) => void) {
  const files = new Map<string, { loaded: number; total: number }>()
  const report = () => {
    let loaded = 0
    let total = 0
    for (const f of files.values()) {
      loaded += f.loaded
      total += f.total
    }
    post({ kind: 'download', loaded, total })
  }
  return async function fetchModel(url: string): Promise<Uint8Array> {
    const res = await fetch(url)
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
    const total = Number(res.headers.get('Content-Length')) || 0
    const file = { loaded: 0, total }
    files.set(url, file)
    const chunks: Uint8Array[] = []
    const reader = res.body.getReader()
    let lastReport = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      file.loaded += value.length
      const now = performance.now()
      if (now - lastReport > 100) {
        lastReport = now
        report()
      }
    }
    file.total = Math.max(file.total, file.loaded)
    report()
    const out = new Uint8Array(file.loaded)
    let at = 0
    for (const c of chunks) {
      out.set(c, at)
      at += c.length
    }
    return out
  }
}
