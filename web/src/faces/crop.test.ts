import { describe, expect, it } from 'vitest'
import { faceCropRects } from './crop.ts'

describe('face crop', () => {
  it('takes a square a little wider than the face', () => {
    expect(faceCropRects({ x: 100, y: 100, w: 50, h: 60 }, 400, 400, 70)).toEqual({
      src: { x: 90, y: 95, w: 70, h: 70 },
      dst: { x: 0, y: 0, w: 70, h: 70 },
    })
  })

  it('clips a square that reaches past the photo and keeps the face where it was', () => {
    const { src, dst } = faceCropRects({ x: 0, y: 380, w: 50, h: 20 }, 400, 400, 70) ?? {}
    expect(src).toEqual({ x: 0, y: 355, w: 60, h: 45 })
    expect(dst).toEqual({ x: 10, y: 0, w: 60, h: 45 })
  })

  it('gives up on a box outside the photo', () => {
    expect(faceCropRects({ x: 500, y: 10, w: 20, h: 20 }, 400, 400, 70)).toBeNull()
  })
})
