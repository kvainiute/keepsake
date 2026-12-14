import { describe, expect, it } from 'vitest'
import { headFitCost, linkFacesToBodies } from './link.ts'

const standing = { x: 100, y: 50, w: 80, h: 240 }

describe('linkFacesToBodies', () => {
  it('links a face sitting in the head region of a body', () => {
    const face = { x: 125, y: 60, w: 30, h: 34 }
    expect(linkFacesToBodies([{ id: 'face_1', box: face }], [{ id: 'body_1', box: standing }])).toEqual(
      new Map([['body_1', 'face_1']]),
    )
  })

  it('ignores faces lower in the box, outside it, or of the wrong size', () => {
    expect(headFitCost({ x: 125, y: 180, w: 30, h: 34 }, standing)).toBeNull() // at the waist (a child in front)
    expect(headFitCost({ x: 300, y: 60, w: 30, h: 34 }, standing)).toBeNull() // beside the body
    expect(headFitCost({ x: 135, y: 60, w: 5, h: 6 }, standing)).toBeNull() // far too small
    expect(headFitCost({ x: 100, y: 50, w: 80, h: 90 }, standing)).toBeNull() // as wide as the body
  })

  it('allows a lower head for a body box cut off at the waist', () => {
    const halfBody = { x: 0, y: 0, w: 100, h: 120 }
    expect(headFitCost({ x: 35, y: 20, w: 30, h: 36 }, halfBody)).not.toBeNull()
  })

  it('pairs each body with its best face only once when people overlap', () => {
    const left = { x: 0, y: 0, w: 100, h: 300 }
    const right = { x: 60, y: 0, w: 100, h: 300 }
    const faces = [
      { id: 'face_a', box: { x: 35, y: 10, w: 30, h: 35 } },
      { id: 'face_b', box: { x: 95, y: 12, w: 30, h: 35 } },
    ]
    const links = linkFacesToBodies(faces, [
      { id: 'body_l', box: left },
      { id: 'body_r', box: right },
    ])
    expect(links).toEqual(
      new Map([
        ['body_l', 'face_a'],
        ['body_r', 'face_b'],
      ]),
    )
  })
})
