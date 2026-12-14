import { describe, expect, it } from 'vitest'
import { collectPhotos, isPhotoName, photosFromFileList } from './picker.ts'

type Node = { kind: 'directory'; name: string; children: Node[] } | { kind: 'file'; name: string }

function handle(node: Node): Parameters<typeof collectPhotos>[0] {
  if (node.kind === 'file') throw new Error('root must be a directory')
  return {
    kind: 'directory',
    name: node.name,
    async *values() {
      for (const child of node.children) {
        if (child.kind === 'directory') yield handle(child)
        else yield { kind: 'file' as const, name: child.name, getFile: async () => new File(['x'], child.name) }
      }
    },
  }
}

describe('picker', () => {
  it('recognises photo files by extension', () => {
    expect(['a.JPG', 'b.jpeg', 'c.png', 'd.heic', 'e.webp'].every(isPhotoName)).toBe(true)
    expect(['notes.txt', 'movie.mov', '.hidden.jpg', 'jpg'].some(isPhotoName)).toBe(false)
  })

  it('walks folders recursively and skips hidden folders and non-photos', async () => {
    const files = await collectPhotos(
      handle({
        kind: 'directory',
        name: 'Wedding',
        children: [
          { kind: 'file', name: 'one.jpg' },
          { kind: 'file', name: 'notes.txt' },
          { kind: 'directory', name: 'Day 2', children: [{ kind: 'file', name: 'two.png' }] },
          { kind: 'directory', name: '.thumbnails', children: [{ kind: 'file', name: 'cache.jpg' }] },
        ],
      }),
    )
    expect(files.map((f) => f.name).sort()).toEqual(['one.jpg', 'two.png'])
  })

  it('filters a webkitdirectory FileList', () => {
    const make = (path: string) => {
      const f = new File(['x'], path.split('/').pop()!)
      Object.defineProperty(f, 'webkitRelativePath', { value: path })
      return f
    }
    const list = [make('Trip/a.jpg'), make('Trip/.cache/b.jpg'), make('Trip/c.mov')] as unknown as FileList
    expect(photosFromFileList(list).map((f) => f.name)).toEqual(['a.jpg'])
    expect(photosFromFileList(null)).toEqual([])
  })
})
