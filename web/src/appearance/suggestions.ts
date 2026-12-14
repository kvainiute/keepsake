export type PresenceSource = 'face' | 'outfit' | 'similar' | 'manual'
export type PresenceStatus = 'suggested' | 'confirmed' | 'rejected'

export type PhotoPersonRecord = {
  photoId: string
  personId: string
  source: PresenceSource
  status: PresenceStatus
  score: number
  bodyId?: string
  updatedAt: number
}

export type Candidate = { photoId: string; personId: string; score: number; bodyId?: string }

export const pairKey = (photoId: string, personId: string) => `${photoId}|${personId}`

// New suggestions only for pairs with no record at all, so a rejected pair never comes back and a
// confirmed one is never downgraded.
export function newSuggestions(
  existing: PhotoPersonRecord[],
  candidates: Candidate[],
  source: 'outfit' | 'similar',
  now = Date.now(),
): PhotoPersonRecord[] {
  const taken = new Set(existing.map((r) => pairKey(r.photoId, r.personId)))
  const best = new Map<string, PhotoPersonRecord>()
  for (const c of candidates) {
    const key = pairKey(c.photoId, c.personId)
    if (taken.has(key)) continue
    const current = best.get(key)
    if (current && current.score >= c.score) continue
    const record: PhotoPersonRecord = { photoId: c.photoId, personId: c.personId, source, status: 'suggested', score: c.score, updatedAt: now }
    if (c.bodyId) record.bodyId = c.bodyId
    best.set(key, record)
  }
  return [...best.values()]
}

// Keeps face-derived records in step with face assignments. A rejection by the user stands even
// when a face still points at that person.
export function syncFaceRecords(
  existing: PhotoPersonRecord[],
  faces: { photoId: string; personId: string | null }[],
  peopleIds: Set<string>,
  now = Date.now(),
): { put: PhotoPersonRecord[]; remove: PhotoPersonRecord[] } {
  const fromFaces = new Set<string>()
  for (const f of faces) if (f.personId) fromFaces.add(pairKey(f.photoId, f.personId))
  const byKey = new Map(existing.map((r) => [pairKey(r.photoId, r.personId), r]))

  const put: PhotoPersonRecord[] = []
  const remove: PhotoPersonRecord[] = []
  for (const r of existing) {
    const key = pairKey(r.photoId, r.personId)
    const stale = r.source === 'face' && r.status === 'confirmed' && !fromFaces.has(key)
    if (!peopleIds.has(r.personId) || stale) remove.push(r)
  }
  for (const key of fromFaces) {
    const r = byKey.get(key)
    if (r?.status === 'rejected' || r?.status === 'confirmed') continue
    const [photoId, personId] = key.split('|')
    put.push({ photoId, personId, source: 'face', status: 'confirmed', score: 1, updatedAt: now })
  }
  return { put, remove }
}
