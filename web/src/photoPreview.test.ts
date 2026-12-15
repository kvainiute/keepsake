import { afterEach, describe, expect, it } from 'vitest'
import { closePreview, currentPreview, showPhoto, stepPreview } from './photoPreview.ts'

describe('photo preview', () => {
  afterEach(closePreview)

  it('steps through the photos without running past either end', () => {
    showPhoto([{ photoId: 'photo_1' }, { photoId: 'photo_2' }], 5)
    expect(currentPreview()?.index).toBe(1)
    stepPreview(1)
    expect(currentPreview()?.index).toBe(1)
    stepPreview(-3)
    expect(currentPreview()?.index).toBe(0)
  })

  it('opens nothing for an empty list', () => {
    showPhoto([])
    expect(currentPreview()).toBeNull()
  })
})
