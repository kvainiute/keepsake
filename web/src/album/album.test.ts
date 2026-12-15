import { describe, expect, it } from 'vitest'
import {
  addPhoto,
  dropNearDuplicates,
  fromPlan,
  movePhotoToSpread,
  moveSpread,
  removePhoto,
  removeSpread,
  replacePhoto,
  sortByDay,
  swapPhotos,
  toPlan,
} from './album.ts'

const known = new Set(['photo_1', 'photo_2', 'photo_3', 'photo_4', 'photo_5', 'photo_6'])
const plan = {
  spreads: [
    { layout: 'pair' as const, photo_ids: ['photo_1', 'photo_2'] },
    { layout: 'trio' as const, photo_ids: ['photo_3', 'photo_4', 'photo_5'] },
  ],
}

describe('album editing', () => {
  it('drops photos no longer in the library and fixes layouts to match', () => {
    const album = fromPlan(
      { spreads: [{ layout: 'grid', photo_ids: ['photo_1', 'photo_77', 'photo_2', 'photo_1'] }, { layout: 'full', photo_ids: ['photo_88'] }] },
      known,
    )
    expect(toPlan(album)).toEqual({ spreads: [{ layout: 'pair', photo_ids: ['photo_1', 'photo_2'] }] })
  })

  it('shrinks the layout when a photo is removed and drops empty spreads', () => {
    let album = fromPlan(plan, known)
    album = removePhoto(album, album[1].key, 'photo_4')
    expect(toPlan(album).spreads[1]).toEqual({ layout: 'pair', photo_ids: ['photo_3', 'photo_5'] })
    album = removePhoto(album, album[0].key, 'photo_1')
    album = removePhoto(album, album[0].key, 'photo_2')
    expect(toPlan(album).spreads).toHaveLength(1)
  })

  it('swaps two placed photos and moves a photo into a spread with room', () => {
    let album = fromPlan(plan, known)
    album = swapPhotos(album, 'photo_1', 'photo_4')
    expect(toPlan(album).spreads.map((s) => s.photo_ids)).toEqual([
      ['photo_4', 'photo_2'],
      ['photo_3', 'photo_1', 'photo_5'],
    ])
    album = movePhotoToSpread(album, 'photo_3', album[0].key)
    expect(toPlan(album).spreads).toEqual([
      { layout: 'trio', photo_ids: ['photo_4', 'photo_2', 'photo_3'] },
      { layout: 'pair', photo_ids: ['photo_1', 'photo_5'] },
    ])
    expect(movePhotoToSpread(album, 'photo_1', album[0].key)).toHaveLength(2)
  })

  it('drops near-identical photos after the first and spreads left empty', () => {
    const burst = new Set(['photo_1', 'photo_2', 'photo_3'])
    const album = dropNearDuplicates(fromPlan(plan, known), (a, b) => burst.has(a) && burst.has(b))
    expect(toPlan(album).spreads).toEqual([
      { layout: 'full', photo_ids: ['photo_1'] },
      { layout: 'pair', photo_ids: ['photo_4', 'photo_5'] },
    ])
  })

  it('swaps in an unused photo only', () => {
    const album = fromPlan(plan, known)
    expect(toPlan(replacePhoto(album, album[0].key, 'photo_2', 'photo_6')).spreads[0].photo_ids).toEqual(['photo_1', 'photo_6'])
    expect(replacePhoto(album, album[0].key, 'photo_2', 'photo_3')).toBe(album)
  })

  it('adds a photo up to four per spread', () => {
    let album = fromPlan(plan, known)
    album = addPhoto(album, album[1].key, 'photo_6')
    expect(toPlan(album).spreads[1].layout).toBe('grid')
    expect(addPhoto(album, album[1].key, 'photo_1')).toBe(album)
  })

  it('reorders and removes spreads', () => {
    const album = fromPlan(plan, known)
    const moved = moveSpread(album, album[1].key, -1)
    expect(toPlan(moved).spreads.map((s) => s.layout)).toEqual(['trio', 'pair'])
    expect(moveSpread(moved, moved[0].key, -1)).toBe(moved)
    expect(toPlan(removeSpread(album, album[0].key)).spreads).toHaveLength(1)
  })
})

describe('sortByDay', () => {
  it('puts photos in day order, keeps spread sizes and leaves unranked photos after their planned neighbour', () => {
    const album = fromPlan(
      {
        spreads: [
          { layout: 'pair', photo_ids: ['photo_5', 'photo_1'] },
          { layout: 'trio', photo_ids: ['photo_9', 'photo_3', 'photo_2'] },
        ],
      },
      new Set(['photo_1', 'photo_2', 'photo_3', 'photo_5', 'photo_9']),
    )
    const rank = new Map([
      ['photo_1', 0],
      ['photo_2', 1],
      ['photo_3', 2],
      ['photo_5', 3],
    ])
    const sorted = sortByDay(album, rank)
    expect(sorted.map((s) => [s.layout, s.photoIds])).toEqual([
      ['pair', ['photo_1', 'photo_9']],
      ['trio', ['photo_2', 'photo_3', 'photo_5']],
    ])
    expect(sorted.map((s) => s.key)).toEqual(album.map((s) => s.key))
  })
})
