import type { ScanProgress } from './faces/scanner.ts'
import type { EmbedProgress } from './search/clip.ts'

export type ProgressStep = { id: string; label: string; weight: number }
export type StepPosition = { current: string; fraction: number }
export type Bytes = { loaded: number; total: number }

export function overallFraction(steps: ProgressStep[], { current, fraction }: StepPosition): number {
  const sum = steps.reduce((s, x) => s + x.weight, 0)
  let before = 0
  for (const step of steps) {
    if (step.id === current) return Math.min(1, (before + step.weight * clamp(fraction)) / sum)
    before += step.weight
  }
  return 0
}

export const clamp = (x: number) => Math.min(1, Math.max(0, Number.isFinite(x) ? x : 0))

export const SCAN_STEPS: ProgressStep[] = [
  { id: 'download', label: 'Downloading models', weight: 20 },
  { id: 'process', label: 'Processing photos', weight: 65 },
  { id: 'group', label: 'Grouping people', weight: 15 },
]

// Faces and search embeddings run side by side, so "processing" counts both.
export function scanPosition(download: Bytes, faces: ScanProgress | null, search: EmbedProgress | null): StepPosition {
  const done = (faces?.done ?? 0) + (search?.done ?? 0)
  const total = (faces?.total ?? 0) + (search?.total ?? 0)
  if (total > 0 && done >= total) return { current: 'group', fraction: 0 }
  if (done > 0) return { current: 'process', fraction: done / total }
  return { current: 'download', fraction: download.total > 0 ? download.loaded / download.total : 0 }
}

export const SEARCH_STEPS: ProgressStep[] = [
  { id: 'download', label: 'Downloading the search model', weight: 40 },
  { id: 'process', label: 'Preparing search', weight: 60 },
]

export function searchPosition(download: Bytes, search: EmbedProgress): StepPosition {
  if (download.total === 0 || download.loaded < download.total) {
    return { current: 'download', fraction: download.total > 0 ? download.loaded / download.total : 0 }
  }
  return { current: 'process', fraction: search.total > 0 ? search.done / search.total : 1 }
}

export const IMPORT_STEPS: ProgressStep[] = [{ id: 'add', label: 'Adding photos', weight: 1 }]
