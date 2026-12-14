import { refreshSuggestions } from './appearance/storage.ts'
import { restorePeople, snapshotPeople } from './faces/storage.ts'

export type UndoOffer = { id: number; message: string; undo: () => Promise<void> }

let current: UndoOffer | null = null
let next = 0
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

export function subscribeUndo(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const currentUndo = () => current

export function dismissUndo(id: number) {
  if (current?.id !== id) return
  current = null
  emit()
}

// Runs a change to these people and offers to put them back as they were.
export async function undoable(db: IDBDatabase, ids: string[], message: string, change: () => Promise<unknown>) {
  const snapshot = await snapshotPeople(db, ids)
  await change()
  await refreshSuggestions(db)
  current = {
    id: ++next,
    message,
    undo: async () => {
      await restorePeople(db, snapshot)
      await refreshSuggestions(db)
    },
  }
  emit()
}
