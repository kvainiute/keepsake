import type { Box } from './faces/detect.ts'

export type PreviewItem = { photoId: string; box?: Box }
export type Preview = { items: PreviewItem[]; index: number }

let current: Preview | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

export function subscribePreview(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const currentPreview = () => current
export const previewIsOpen = () => current !== null

export function showPhoto(items: PreviewItem[], index = 0) {
  if (items.length === 0) return
  current = { items, index: Math.max(0, Math.min(index, items.length - 1)) }
  emit()
}

export function stepPreview(by: number) {
  if (!current) return
  const index = Math.max(0, Math.min(current.index + by, current.items.length - 1))
  if (index === current.index) return
  current = { ...current, index }
  emit()
}

export function closePreview() {
  if (!current) return
  current = null
  emit()
}
