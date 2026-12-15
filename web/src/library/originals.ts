import type { OriginalHandle } from './picker.ts'
import { done, request } from './storage.ts'

type OriginalRecord = { id: string } & OriginalHandle

type PermissionHandle = {
  queryPermission?: (d: { mode: 'read' }) => Promise<PermissionState>
  requestPermission?: (d: { mode: 'read' }) => Promise<PermissionState>
  isSameEntry?: (other: unknown) => Promise<boolean>
}

// Handles stay in this browser like the thumbnails; nothing about them is ever sent.
export async function saveOriginal(db: IDBDatabase, id: string, handle: OriginalHandle): Promise<void> {
  const tx = db.transaction('originals', 'readwrite')
  tx.objectStore('originals').put({ id, ...handle } satisfies OriginalRecord)
  await done(tx)
}

export async function listOriginals(db: IDBDatabase, ids: string[]): Promise<Map<string, OriginalHandle>> {
  const tx = db.transaction('originals', 'readonly')
  const store = tx.objectStore('originals')
  const records = await Promise.all(ids.map((id) => request<OriginalRecord | undefined>(store.get(id))))
  return new Map(records.flatMap((r) => (r ? [[r.id, { file: r.file, dir: r.dir }] as const] : [])))
}

// One prompt per picked folder; must run inside the click that starts the export.
export async function requestFolderAccess(handles: OriginalHandle[]): Promise<Set<FileSystemDirectoryHandle>> {
  const folders: FileSystemDirectoryHandle[] = []
  for (const { dir } of handles) {
    let seen = false
    for (const f of folders) if (f === dir || (await (f as unknown as PermissionHandle).isSameEntry?.(dir))) seen = true
    if (!seen) folders.push(dir)
  }
  const granted = new Set<FileSystemDirectoryHandle>()
  for (const dir of folders) {
    const d = dir as unknown as PermissionHandle
    try {
      let state = (await d.queryPermission?.({ mode: 'read' })) ?? 'denied'
      if (state === 'prompt') state = (await d.requestPermission?.({ mode: 'read' })) ?? 'denied'
      if (state === 'granted') granted.add(dir)
    } catch {
      // Unsupported or refused: those photos fall back to the local copy.
    }
  }
  return granted
}

export async function readOriginal(handle: OriginalHandle | undefined, granted: Set<FileSystemDirectoryHandle>): Promise<File | null> {
  if (!handle) return null
  let allowed = granted.has(handle.dir)
  for (const dir of granted) if (!allowed) allowed = (await (dir as unknown as PermissionHandle).isSameEntry?.(handle.dir)) ?? false
  if (!allowed) return null
  try {
    return await handle.file.getFile()
  } catch {
    return null
  }
}
