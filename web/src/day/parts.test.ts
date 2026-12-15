import { describe, expect, it } from 'vitest'
import { groupDay, placeInDay, type Visual } from './parts.ts'

const MIN = 60 * 1000

function looks(scenes: Record<string, string>): Visual {
  return {
    similarity: (a, b) => (scenes[a] && scenes[b] ? (scenes[a] === scenes[b] ? 0.95 : 0.3) : null),
    sameScene: 0.6,
  }
}

function photos(spec: [string, number | null][]) {
  return spec.map(([id, minutes]) => ({ id, time: minutes === null ? null : minutes * MIN }))
}

describe('groupDay', () => {
  it('never makes more parts than the agent accepts', () => {
    const gaps = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => i * 300 + (i === 3 ? -200 : 0))
    const day = photos(gaps.flatMap((m, i) => [0, 1, 2].map((k) => [`photo_${i * 3 + k + 1}`, m + k] as [string, number])))
    const grouped = groupDay([...day, { id: 'photo_99', time: null }], null, { maxParts: 5 })
    expect(grouped.parts).toHaveLength(5)
    expect(grouped.parts.at(-1)).toEqual(['photo_99'])
    expect(groupDay(day, null).parts).toHaveLength(10)
  })

  it('starts a new part after a long pause', () => {
    const day = photos([
      ['photo_1', 0],
      ['photo_2', 2],
      ['photo_3', 4],
      ['photo_4', 60],
      ['photo_5', 61],
      ['photo_6', 62],
    ])
    expect(groupDay(day, null)).toEqual({
      parts: [
        ['photo_1', 'photo_2', 'photo_3'],
        ['photo_4', 'photo_5', 'photo_6'],
      ],
      timed: true,
    })
  })

  it('splits at a short pause only when the scene changes', () => {
    const day = photos([
      ['photo_1', 0],
      ['photo_2', 1],
      ['photo_3', 2],
      ['photo_4', 12],
      ['photo_5', 13],
      ['photo_6', 14],
      ['photo_7', 24],
      ['photo_8', 25],
      ['photo_9', 26],
    ])
    const visual = looks({
      photo_1: 'room',
      photo_2: 'room',
      photo_3: 'room',
      photo_4: 'room',
      photo_5: 'room',
      photo_6: 'room',
      photo_7: 'stage',
      photo_8: 'stage',
      photo_9: 'stage',
    })
    expect(groupDay(day, visual).parts).toEqual([
      ['photo_1', 'photo_2', 'photo_3', 'photo_4', 'photo_5', 'photo_6'],
      ['photo_7', 'photo_8', 'photo_9'],
    ])
  })

  it('folds a tiny part into the closer neighbour in time', () => {
    const day = photos([
      ['photo_1', 0],
      ['photo_2', 1],
      ['photo_3', 2],
      ['photo_4', 40],
      ['photo_5', 120],
      ['photo_6', 121],
      ['photo_7', 122],
    ])
    expect(groupDay(day, null).parts).toEqual([
      ['photo_1', 'photo_2', 'photo_3', 'photo_4'],
      ['photo_5', 'photo_6', 'photo_7'],
    ])
  })

  it('puts photos without a camera time in the part they look like', () => {
    const day = photos([
      ['photo_1', 0],
      ['photo_2', 1],
      ['photo_3', 2],
      ['photo_4', 90],
      ['photo_5', 91],
      ['photo_6', 92],
      ['photo_7', null],
      ['photo_8', null],
    ])
    const visual = looks({
      photo_1: 'room',
      photo_2: 'room',
      photo_3: 'room',
      photo_4: 'stage',
      photo_5: 'stage',
      photo_6: 'stage',
      photo_7: 'stage',
    })
    expect(groupDay(day, visual).parts).toEqual([
      ['photo_1', 'photo_2', 'photo_3'],
      ['photo_4', 'photo_5', 'photo_6', 'photo_7'],
      ['photo_8'],
    ])
  })

  it('groups by look alone when no photo has a camera time', () => {
    const day = photos([
      ['photo_1', null],
      ['photo_2', null],
      ['photo_3', null],
      ['photo_4', null],
      ['photo_5', null],
      ['photo_6', null],
      ['photo_7', null],
    ])
    const visual = looks({
      photo_1: 'room',
      photo_2: 'field',
      photo_3: 'room',
      photo_4: 'field',
      photo_5: 'room',
      photo_6: 'field',
      photo_7: 'stage',
    })
    expect(groupDay(day, visual)).toEqual({
      parts: [
        ['photo_1', 'photo_3', 'photo_5', 'photo_7'],
        ['photo_2', 'photo_4', 'photo_6'],
      ],
      timed: false,
    })
  })

  it('keeps everything in one part without times or looks', () => {
    expect(groupDay(photos([['photo_2', null], ['photo_1', null]]), null)).toEqual({ parts: [['photo_1', 'photo_2']], timed: false })
    expect(groupDay([], null)).toEqual({ parts: [], timed: false })
  })
})

describe('placeInDay', () => {
  const parts = [
    ['photo_1', 'photo_2'],
    ['photo_3', 'photo_4'],
  ]
  const times: Record<string, number> = { photo_1: 0, photo_2: MIN, photo_3: 100 * MIN, photo_4: 101 * MIN }
  const timeOf = (id: string) => times[id] ?? null

  it('places a new timed photo next to the closest time', () => {
    expect(placeInDay('photo_9', 95 * MIN, parts, timeOf, null)).toBe(1)
    expect(placeInDay('photo_9', 5 * MIN, parts, timeOf, null)).toBe(0)
  })

  it('places a photo without a time by look, else in the last part', () => {
    const visual = looks({ photo_1: 'room', photo_3: 'stage', photo_9: 'room' })
    expect(placeInDay('photo_9', null, parts, timeOf, visual)).toBe(0)
    expect(placeInDay('photo_9', null, parts, timeOf, null)).toBe(1)
    expect(placeInDay('photo_9', null, [], timeOf, null)).toBe(-1)
  })
})
