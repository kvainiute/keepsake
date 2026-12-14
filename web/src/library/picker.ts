const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'heic', 'heif'])

type DirectoryHandle = {
  kind: 'directory'
  name: string
  values(): AsyncIterable<DirectoryHandle | FileHandle>
}
type FileHandle = { kind: 'file'; name: string; getFile(): Promise<File> }
type DirectoryPicker = (options?: { id?: string; mode?: 'read' }) => Promise<DirectoryHandle>

export function isPhotoName(name: string): boolean {
  if (name.startsWith('.')) return false
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  return name.includes('.') && IMAGE_EXTENSIONS.has(ext)
}

export function hasDirectoryPicker(): boolean {
  return typeof (window as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
}

// Resolves to null when the user dismisses the picker.
export async function pickFolderWithFsAccess(): Promise<File[] | null> {
  const picker = (window as unknown as { showDirectoryPicker: DirectoryPicker }).showDirectoryPicker
  let root: DirectoryHandle
  try {
    root = await picker({ id: 'keepsake-library', mode: 'read' })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return null
    throw err
  }
  return collectPhotos(root)
}

export async function collectPhotos(dir: DirectoryHandle): Promise<File[]> {
  const files: File[] = []
  for await (const entry of dir.values()) {
    if (entry.kind === 'directory') {
      if (!entry.name.startsWith('.')) files.push(...(await collectPhotos(entry)))
    } else if (isPhotoName(entry.name)) {
      files.push(await entry.getFile())
    }
  }
  return files
}

export function photosFromFileList(list: FileList | null): File[] {
  if (!list) return []
  return Array.from(list).filter(
    (f) => isPhotoName(f.name) && !f.webkitRelativePath.split('/').some((part) => part.startsWith('.')),
  )
}
