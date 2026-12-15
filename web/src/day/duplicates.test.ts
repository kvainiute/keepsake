import { describe, expect, it } from 'vitest'
import { distinct, sameShot } from './duplicates.ts'

const ids = ['photo_1', 'photo_2', 'photo_3', 'photo_20']
const rank = new Map(ids.map((id, i) => [id, i === 3 ? 20 : i]))
const close = new Set(['photo_1|photo_2', 'photo_1|photo_20', 'photo_2|photo_3'])
const visual = {
  similarity: (a: string, b: string) => (close.has(`${a}|${b}`) || close.has(`${b}|${a}`) ? 0.97 : 0.5),
  sameScene: 0.78,
  sameShot: 0.94,
}

describe('sameShot', () => {
  it('keeps the first of a burst and leaves look-alikes far apart in the day', () => {
    const same = sameShot(visual, rank, new Map())
    expect(distinct(ids, same)).toEqual(['photo_1', 'photo_3', 'photo_20'])
  })

  it('needs the photos taken within a minute when both have a camera time', () => {
    const same = sameShot(visual, rank, new Map([['photo_1', 0], ['photo_2', 5 * 60 * 1000]]))
    expect(same('photo_1', 'photo_2')).toBe(false)
  })

  it('finds no duplicates without visual data', () => {
    expect(sameShot(null, rank, new Map())('photo_1', 'photo_2')).toBe(false)
  })
})
