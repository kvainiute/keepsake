import type { AlbumPlan } from '../agent/client.ts'

export type Page = { key: number; photoIds: string[] }

let nextKey = 1

const page = (photoIds: string[]): Page => ({ key: nextKey++, photoIds })

type SavedPlan = AlbumPlan | { spreads: { photo_ids: string[] }[] }

// Photos removed from this browser since the plan was made are dropped. Plans saved before pages
// existed listed spreads instead; each becomes a page.
export function fromPlan(plan: SavedPlan, known: Set<string>): Page[] {
  const used = new Set<string>()
  const pages = 'pages' in plan ? plan.pages : plan.spreads
  return pages
    .map((p) =>
      p.photo_ids.filter((id) => {
        if (!known.has(id) || used.has(id)) return false
        used.add(id)
        return true
      }),
    )
    .filter((ids) => ids.length > 0)
    .map(page)
}

// Puts the album's photos in day order and refills the same sequence of pages. A photo outside the
// day's parts stays right after the photo the plan put before it.
export function sortByDay(album: Page[], rank: Map<string, number>): Page[] {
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

export const usedPhotoIds = (album: Page[]): Set<string> => new Set(album.flatMap((s) => s.photoIds))

// Drops pages an edit emptied; a page the user added empty stays until they fill or remove it.
const dropEmptied = (before: Page[], after: Page[]) => after.filter((s, i) => s.photoIds.length > 0 || before[i].photoIds.length === 0)

export function removePhoto(album: Page[], key: number, photoId: string): Page[] {
  return dropEmptied(album, album.map((s) => (s.key === key ? { ...s, photoIds: s.photoIds.filter((id) => id !== photoId) } : s)))
}

export function replacePhoto(album: Page[], key: number, photoId: string, withId: string): Page[] {
  if (usedPhotoIds(album).has(withId)) return album
  return album.map((s) => (s.key === key ? { ...s, photoIds: s.photoIds.map((id) => (id === photoId ? withId : id)) } : s))
}

export function addPhoto(album: Page[], key: number, photoId: string): Page[] {
  if (usedPhotoIds(album).has(photoId)) return album
  return album.map((s) => (s.key === key ? { ...s, photoIds: [...s.photoIds, photoId] } : s))
}

export function swapPhotos(album: Page[], a: string, b: string): Page[] {
  if (a === b) return album
  return album.map((s) => ({ ...s, photoIds: s.photoIds.map((id) => (id === a ? b : id === b ? a : id)) }))
}

export function movePhotoToPage(album: Page[], photoId: string, key: number): Page[] {
  const target = album.find((s) => s.key === key)
  if (!target || target.photoIds.includes(photoId)) return album
  return dropEmptied(
    album,
    album.map((s) => ({ ...s, photoIds: s.key === key ? [...s.photoIds, photoId] : s.photoIds.filter((id) => id !== photoId) })),
  )
}

// Keeps the first of each set of near-identical photos.
export function dropNearDuplicates(album: Page[], same: (a: string, b: string) => boolean): Page[] {
  const kept: string[] = []
  return dropEmptied(
    album,
    album.map((s) => ({
      ...s,
      photoIds: s.photoIds.filter((id) => {
        if (kept.some((k) => same(k, id))) return false
        kept.push(id)
        return true
      }),
    })),
  )
}

export function movePage(album: Page[], key: number, by: -1 | 1): Page[] {
  const from = album.findIndex((s) => s.key === key)
  const to = from + by
  if (from < 0 || to < 0 || to >= album.length) return album
  const next = [...album]
  ;[next[from], next[to]] = [next[to], next[from]]
  return next
}

export const removePage = (album: Page[], key: number): Page[] => album.filter((s) => s.key !== key)

export const addPage = (album: Page[]): Page[] => [...album, page([])]

export function toPlan(album: Page[]): AlbumPlan {
  return { pages: album.map((s) => ({ photo_ids: [...s.photoIds] })) }
}

// Prints that don't fit a page move, in order, to a new page right after it.
export function splitOverflow(album: Page[], fits: (photoIds: string[]) => boolean): Page[] {
  const out: Page[] = []
  for (const s of album) {
    let rest = s.photoIds
    let current = s
    while (rest.length) {
      let n = rest.length
      while (n > 1 && !fits(rest.slice(0, n))) n--
      out.push(n === rest.length && current === s ? s : { ...current, photoIds: rest.slice(0, n) })
      rest = rest.slice(n)
      current = page([])
    }
    if (!s.photoIds.length) out.push(s)
  }
  return out
}
