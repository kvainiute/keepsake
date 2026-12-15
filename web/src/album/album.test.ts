import { describe, expect, it } from 'vitest'
import {
  addPage,
  addPhoto,
  dropNearDuplicates,
  fillPages,
  fromPlan,
  movePage,
  movePhotoToPage,
  removePage,
  removePhoto,
  replacePhoto,
  sortByDay,
  splitOverflow,
  swapPhotos,
  toPlan,
} from './album.ts'

const known = new Set(['photo_1', 'photo_2', 'photo_3', 'photo_4', 'photo_5', 'photo_6'])
const plan = { pages: [{ photo_ids: ['photo_1', 'photo_2'] }, { photo_ids: ['photo_3', 'photo_4', 'photo_5'] }] }
const ids = (album: ReturnType<typeof fromPlan>) => toPlan(album).pages.map((p) => p.photo_ids)

describe('album editing', () => {
  it('drops photos no longer in the library and pages left empty', () => {
    const album = fromPlan({ pages: [{ photo_ids: ['photo_1', 'photo_77', 'photo_2', 'photo_1'] }, { photo_ids: ['photo_88'] }] }, known)
    expect(ids(album)).toEqual([['photo_1', 'photo_2']])
  })

  it('reads plans saved before pages, when they were spreads', () => {
    const album = fromPlan({ spreads: [{ photo_ids: ['photo_1'] }, { photo_ids: ['photo_2', 'photo_3'] }] }, known)
    expect(ids(album)).toEqual([['photo_1'], ['photo_2', 'photo_3']])
  })

  it('removes photos and drops a page once it is empty', () => {
    let album = fromPlan(plan, known)
    album = removePhoto(album, album[1].key, 'photo_4')
    expect(ids(album)[1]).toEqual(['photo_3', 'photo_5'])
    album = removePhoto(album, album[0].key, 'photo_1')
    album = removePhoto(album, album[0].key, 'photo_2')
    expect(ids(album)).toHaveLength(1)
  })

  it('swaps two placed photos and moves a photo to another page', () => {
    let album = fromPlan(plan, known)
    album = swapPhotos(album, 'photo_1', 'photo_4')
    expect(ids(album)).toEqual([
      ['photo_4', 'photo_2'],
      ['photo_3', 'photo_1', 'photo_5'],
    ])
    album = movePhotoToPage(album, 'photo_3', album[0].key)
    expect(ids(album)).toEqual([
      ['photo_4', 'photo_2', 'photo_3'],
      ['photo_1', 'photo_5'],
    ])
    album = movePhotoToPage(album, 'photo_1', album[0].key)
    album = movePhotoToPage(album, 'photo_5', album[0].key)
    expect(ids(album)).toEqual([['photo_4', 'photo_2', 'photo_3', 'photo_1', 'photo_5']])
  })

  it('drops near-identical photos after the first', () => {
    const burst = new Set(['photo_1', 'photo_2', 'photo_3'])
    const album = dropNearDuplicates(fromPlan(plan, known), (a, b) => burst.has(a) && burst.has(b))
    expect(ids(album)).toEqual([['photo_1'], ['photo_4', 'photo_5']])
  })

  it('swaps in or adds an unused photo only', () => {
    const album = fromPlan(plan, known)
    expect(ids(replacePhoto(album, album[0].key, 'photo_2', 'photo_6'))[0]).toEqual(['photo_1', 'photo_6'])
    expect(replacePhoto(album, album[0].key, 'photo_2', 'photo_3')).toBe(album)
    expect(ids(addPhoto(album, album[0].key, 'photo_6'))[0]).toEqual(['photo_1', 'photo_2', 'photo_6'])
    expect(addPhoto(album, album[0].key, 'photo_3')).toBe(album)
  })

  it('adds, reorders and removes pages', () => {
    const album = fromPlan(plan, known)
    const moved = movePage(album, album[1].key, -1)
    expect(ids(moved)[0]).toEqual(['photo_3', 'photo_4', 'photo_5'])
    expect(movePage(moved, moved[0].key, -1)).toBe(moved)
    expect(ids(removePage(album, album[0].key))).toHaveLength(1)
    const more = addPage(album)
    expect(ids(more)).toEqual([...ids(album), []])
    expect(ids(addPhoto(more, more[2].key, 'photo_6'))[2]).toEqual(['photo_6'])
    expect(ids(removePhoto(more, more[0].key, 'photo_1'))[2]).toEqual([])
  })
})

describe('sortByDay', () => {
  it('puts photos in day order, keeps page sizes and leaves unranked photos after their planned neighbour', () => {
    const album = fromPlan(
      { pages: [{ photo_ids: ['photo_5', 'photo_1'] }, { photo_ids: ['photo_9', 'photo_3', 'photo_2'] }] },
      new Set(['photo_1', 'photo_2', 'photo_3', 'photo_5', 'photo_9']),
    )
    const rank = new Map([
      ['photo_1', 0],
      ['photo_2', 1],
      ['photo_3', 2],
      ['photo_5', 3],
    ])
    const sorted = sortByDay(album, rank, new Map([...rank.keys()].map((id) => [id, 1])))
    expect(sorted.map((s) => s.photoIds)).toEqual([
      ['photo_1', 'photo_9'],
      ['photo_2', 'photo_3', 'photo_5'],
    ])
    expect(sorted.map((s) => s.key)).toEqual(album.map((s) => s.key))
  })

  it('keeps the order of parts the plan chose, even against the timeline', () => {
    const album = fromPlan({ pages: [{ photo_ids: ['photo_4', 'photo_3', 'photo_1'] }, { photo_ids: ['photo_2', 'photo_5'] }] }, known)
    const rank = new Map(['photo_1', 'photo_2', 'photo_3', 'photo_4', 'photo_5'].map((id, i) => [id, i]))
    const partOf = new Map([
      ['photo_1', 1],
      ['photo_2', 1],
      ['photo_3', 2],
      ['photo_4', 2],
      ['photo_5', 3],
    ])
    expect(ids(sortByDay(album, rank, partOf))).toEqual([
      ['photo_3', 'photo_4', 'photo_1'],
      ['photo_2', 'photo_5'],
    ])
  })
})

describe('splitOverflow', () => {
  it('moves prints that do not fit to a new page right after, keeping order', () => {
    const album = fromPlan({ pages: [{ photo_ids: ['photo_1', 'photo_2', 'photo_3', 'photo_4', 'photo_5'] }, { photo_ids: ['photo_6'] }] }, known)
    const split = splitOverflow(album, (ids) => ids.length <= 2)
    expect(ids(split)).toEqual([['photo_1', 'photo_2'], ['photo_3', 'photo_4'], ['photo_5'], ['photo_6']])
    expect(split[0].key).toBe(album[0].key)
    expect(splitOverflow(album, () => true)).toEqual(album)
  })
})

describe('fillPages', () => {
  it('splits the fullest pages until the album has its pages back', () => {
    const album = fromPlan(plan, known)
    expect(ids(fillPages(album, 3))).toEqual([['photo_1', 'photo_2'], ['photo_3', 'photo_4'], ['photo_5']])
    expect(ids(fillPages(album, 9))).toHaveLength(5)
    expect(fillPages(album, 2)).toBe(album)
  })
})
