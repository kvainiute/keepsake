import type { AlbumPlan, Layout } from '../agent/client.ts'

export type Spread = { key: number; layout: Layout; photoIds: string[] }

const LAYOUTS: Layout[] = ['full', 'pair', 'trio', 'grid']
export const SLOTS: Record<Layout, number> = { full: 1, pair: 2, trio: 3, grid: 4 }

let nextKey = 1

export const layoutFor = (count: number): Layout => LAYOUTS[Math.min(Math.max(count, 1), 4) - 1]

function spread(photoIds: string[]): Spread {
  return { key: nextKey++, layout: layoutFor(photoIds.length), photoIds }
}

// Photos removed from this browser since the plan was made are dropped, and layouts follow the count.
export function fromPlan(plan: AlbumPlan, known: Set<string>): Spread[] {
  const used = new Set<string>()
  return plan.spreads
    .map((s) =>
      s.photo_ids.filter((id) => {
        if (!known.has(id) || used.has(id)) return false
        used.add(id)
        return true
      }),
    )
    .filter((ids) => ids.length > 0)
    .map((ids) => spread(ids.slice(0, 4)))
}

// Puts the album's photos in day order and refills the same sequence of spreads. A photo outside the
// day's parts stays right after the photo the plan put before it.
export function sortByDay(album: Spread[], rank: Map<string, number>): Spread[] {
  const planned = album.flatMap((s) => s.photoIds)
  let last = -1
  const keyed = planned.map((id, i) => {
    const r = rank.get(id)
    if (r !== undefined) last = r
    return { id, key: r ?? last + 0.5, i }
  })
  const sorted = keyed.sort((a, b) => a.key - b.key || a.i - b.i).map((k) => k.id)
  let at = 0
  return album.map((s) => {
    const photoIds = sorted.slice(at, at + s.photoIds.length)
    at += s.photoIds.length
    return { ...s, photoIds }
  })
}

export const usedPhotoIds = (album: Spread[]): Set<string> => new Set(album.flatMap((s) => s.photoIds))

export function removePhoto(album: Spread[], key: number, photoId: string): Spread[] {
  return album.flatMap((s) => {
    if (s.key !== key) return [s]
    const photoIds = s.photoIds.filter((id) => id !== photoId)
    return photoIds.length === 0 ? [] : [{ ...s, photoIds, layout: layoutFor(photoIds.length) }]
  })
}

export function replacePhoto(album: Spread[], key: number, photoId: string, withId: string): Spread[] {
  if (usedPhotoIds(album).has(withId)) return album
  return album.map((s) => (s.key === key ? { ...s, photoIds: s.photoIds.map((id) => (id === photoId ? withId : id)) } : s))
}

export function addPhoto(album: Spread[], key: number, photoId: string): Spread[] {
  if (usedPhotoIds(album).has(photoId)) return album
  return album.map((s) =>
    s.key === key && s.photoIds.length < 4 ? { ...s, photoIds: [...s.photoIds, photoId], layout: layoutFor(s.photoIds.length + 1) } : s,
  )
}

export function moveSpread(album: Spread[], key: number, by: -1 | 1): Spread[] {
  const from = album.findIndex((s) => s.key === key)
  const to = from + by
  if (from < 0 || to < 0 || to >= album.length) return album
  const next = [...album]
  ;[next[from], next[to]] = [next[to], next[from]]
  return next
}

export const removeSpread = (album: Spread[], key: number): Spread[] => album.filter((s) => s.key !== key)

export function toPlan(album: Spread[]): AlbumPlan {
  return { spreads: album.map((s) => ({ layout: s.layout, photo_ids: [...s.photoIds] })) }
}
