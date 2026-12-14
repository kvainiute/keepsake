import { describe, expect, it } from 'vitest'
import { newSuggestions, type PhotoPersonRecord, syncFaceRecords } from './suggestions.ts'

const rec = (photoId: string, personId: string, over: Partial<PhotoPersonRecord> = {}): PhotoPersonRecord => ({
  photoId,
  personId,
  source: 'face',
  status: 'confirmed',
  score: 1,
  updatedAt: 0,
  ...over,
})

describe('newSuggestions', () => {
  it('never re-suggests a rejected pair or touches a confirmed one', () => {
    const existing = [rec('photo_1', 'P1', { source: 'outfit', status: 'rejected' }), rec('photo_2', 'P1')]
    const made = newSuggestions(
      existing,
      [
        { photoId: 'photo_1', personId: 'P1', score: 0.99 },
        { photoId: 'photo_2', personId: 'P1', score: 0.99 },
        { photoId: 'photo_3', personId: 'P1', score: 0.85, bodyId: 'body_1' },
        { photoId: 'photo_3', personId: 'P1', score: 0.9, bodyId: 'body_2' },
      ],
      'outfit',
      5,
    )
    expect(made).toEqual([
      { photoId: 'photo_3', personId: 'P1', source: 'outfit', status: 'suggested', score: 0.9, bodyId: 'body_2', updatedAt: 5 },
    ])
  })
})

describe('syncFaceRecords', () => {
  const people = new Set(['P1', 'P2'])

  it('confirms people seen by face, upgrading a pending suggestion', () => {
    const existing = [rec('photo_2', 'P1', { source: 'outfit', status: 'suggested', score: 0.8 })]
    const faces = [
      { photoId: 'photo_1', personId: 'P1' },
      { photoId: 'photo_2', personId: 'P1' },
      { photoId: 'photo_3', personId: null },
    ]
    const { put, remove } = syncFaceRecords(existing, faces, people, 9)
    expect(remove).toEqual([])
    expect(put).toEqual([rec('photo_1', 'P1', { updatedAt: 9 }), rec('photo_2', 'P1', { updatedAt: 9 })])
  })

  it('keeps the user’s rejection even when a face still points there', () => {
    const existing = [rec('photo_1', 'P1', { status: 'rejected' })]
    expect(syncFaceRecords(existing, [{ photoId: 'photo_1', personId: 'P1' }], people)).toEqual({ put: [], remove: [] })
  })

  it('drops face records whose face moved away, and records of people who no longer exist', () => {
    const moved = rec('photo_1', 'P1')
    const gone = rec('photo_1', 'P9', { source: 'manual' })
    const manual = rec('photo_4', 'P2', { source: 'manual' })
    const { remove } = syncFaceRecords([moved, gone, manual], [{ photoId: 'photo_1', personId: 'P2' }], people)
    expect(remove).toEqual([moved, gone])
  })
})
