import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { listOriginals, readOriginal, requestFolderAccess, saveOriginal } from './originals.ts'
import type { OriginalHandle } from './picker.ts'
import { clearLibrary, openLibrary } from './storage.ts'

const folder = (state: PermissionState, onRequest: PermissionState = 'granted') => ({
  name: 'Wedding',
  requests: 0,
  async queryPermission() {
    return state
  },
  async requestPermission() {
    this.requests++
    return onRequest
  },
  async isSameEntry(other: unknown) {
    return other === this
  },
})

const handle = (dir: object, bytes = 'full-size'): OriginalHandle =>
  ({ file: { getFile: async () => new File([bytes], 'IMG_0001.jpg') }, dir }) as unknown as OriginalHandle

describe('original file handles', () => {
  it('are stored per photo and cleared with the library', async () => {
    const db = await openLibrary('test-originals-1')
    await saveOriginal(db, 'photo_1', { file: { kind: 'file' }, dir: { kind: 'directory' } } as unknown as OriginalHandle)
    expect([...(await listOriginals(db, ['photo_1', 'photo_2'])).keys()]).toEqual(['photo_1'])
    await clearLibrary(db)
    expect((await listOriginals(db, ['photo_1'])).size).toBe(0)
  })

  it('asks once per folder and reads only from folders it may read', async () => {
    const allowed = folder('prompt')
    const refused = folder('prompt', 'denied')
    const granted = await requestFolderAccess([handle(allowed), handle(allowed), handle(refused)])
    expect(allowed.requests).toBe(1)
    expect(refused.requests).toBe(1)
    expect(await (await readOriginal(handle(allowed), granted))?.text()).toBe('full-size')
    expect(await readOriginal(handle(refused), granted)).toBeNull()
    expect(await readOriginal(undefined, granted)).toBeNull()
  })

  it('falls back when the browser has no permission API', async () => {
    expect((await requestFolderAccess([handle({})])).size).toBe(0)
  })
})
