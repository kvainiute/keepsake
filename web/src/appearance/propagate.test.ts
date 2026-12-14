import { describe, expect, it } from 'vitest'
import { type MomentContext, proposeFromMoments } from './propagate.ts'

const size = { width: 512, height: 384 }
const faceAt = (x: number) => ({ x, y: 60, w: 40, h: 46 })
const bodyAt = (x: number) => ({ x: x - 30, y: 40, w: 100, h: 320 })

function context(over: Partial<MomentContext>): MomentContext {
  return {
    confirmed: new Map([['photo_1', [{ personId: 'P3', box: faceAt(100) }]]]),
    detections: new Map(),
    sizes: new Map(['photo_1', 'photo_2', 'photo_3'].map((id) => [id, size])),
    similarity: () => 0.9,
    ...over,
  }
}

describe('proposeFromMoments', () => {
  it('suggests a confirmed person where the other shot has a free body in the same place', () => {
    const ctx = context({ detections: new Map([['photo_2', [{ box: bodyAt(110), claimedBy: null, bodyId: 'body_7' }]]]) })
    expect(proposeFromMoments([['photo_1', 'photo_2']], ctx)).toEqual([
      { photoId: 'photo_2', personId: 'P3', score: 0.9, bodyId: 'body_7' },
    ])
  })

  it('needs a detection near the same position', () => {
    const ctx = context({ detections: new Map([['photo_2', [{ box: bodyAt(400), claimedBy: null, bodyId: 'body_7' }]]]) })
    expect(proposeFromMoments([['photo_1', 'photo_2']], ctx)).toEqual([])
    expect(proposeFromMoments([['photo_1', 'photo_2']], context({}))).toEqual([])
  })

  it('skips detections already assigned to someone else, and people already confirmed there', () => {
    const taken = context({ detections: new Map([['photo_2', [{ box: faceAt(104), claimedBy: 'P1' }]]]) })
    expect(proposeFromMoments([['photo_1', 'photo_2']], taken)).toEqual([])

    const already = context({
      confirmed: new Map([
        ['photo_1', [{ personId: 'P3', box: faceAt(100) }]],
        ['photo_2', [{ personId: 'P3', box: null }]],
      ]),
      detections: new Map([['photo_2', [{ box: faceAt(104), claimedBy: null }]]]),
    })
    expect(proposeFromMoments([['photo_1', 'photo_2']], already)).toEqual([])
  })

  it('does not reach outside the moment', () => {
    const ctx = context({ detections: new Map([['photo_3', [{ box: faceAt(100), claimedBy: null }]]]) })
    expect(proposeFromMoments([['photo_1', 'photo_2']], ctx)).toEqual([])
  })

  it('falls back to any free detection when the confirmed person has no box (added by hand)', () => {
    const ctx = context({
      confirmed: new Map([['photo_1', [{ personId: 'P3', box: null }]]]),
      detections: new Map([['photo_2', [{ box: faceAt(400), claimedBy: null }]]]),
    })
    expect(proposeFromMoments([['photo_1', 'photo_2']], ctx)).toMatchObject([{ photoId: 'photo_2', personId: 'P3' }])
  })
})
