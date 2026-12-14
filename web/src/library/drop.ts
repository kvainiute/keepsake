import { isPhotoName } from './picker.ts'

type Entry = {
  isFile: boolean
  isDirectory: boolean
  name: string
  file?: (ok: (f: File) => void, fail: (e: unknown) => void) => void
  createReader?: () => { readEntries: (ok: (entries: Entry[]) => void, fail: (e: unknown) => void) => void }
}

async function readAll(dir: Entry): Promise<Entry[]> {
  const reader = dir.createReader!()
  const all: Entry[] = []
  for (;;) {
    const batch = await new Promise<Entry[]>((ok, fail) => reader.readEntries(ok, fail))
    if (batch.length === 0) return all
    all.push(...batch)
  }
}

async function collect(entry: Entry): Promise<File[]> {
  if (entry.name.startsWith('.')) return []
  if (entry.isFile) {
    if (!isPhotoName(entry.name)) return []
    return [await new Promise<File>((ok, fail) => entry.file!(ok, fail))]
  }
  if (!entry.isDirectory) return []
  const children = await readAll(entry)
  return (await Promise.all(children.map(collect))).flat()
}

export async function photosFromDrop(data: DataTransfer): Promise<File[]> {
  const entries = Array.from(data.items)
    .map((item) => (item.kind === 'file' ? (item.webkitGetAsEntry() as Entry | null) : null))
    .filter((e): e is Entry => e !== null)
  if (entries.length === 0) return Array.from(data.files).filter((f) => isPhotoName(f.name))
  return (await Promise.all(entries.map(collect))).flat()
}
