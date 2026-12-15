export type DayPhoto = { id: string; time: number | null }

export type Visual = {
  similarity: (a: string, b: string) => number | null
  sameScene: number
  sameShot?: number
}

export type DayOptions = { longGapMs?: number; shortGapMs?: number; minPart?: number; window?: number; maxParts?: number }

export const LONG_GAP_MS = 30 * 60 * 1000
export const SHORT_GAP_MS = 8 * 60 * 1000
export const MIN_PART = 3
// The agent contract accepts at most this many parts.
export const MAX_PARTS = 100
const WINDOW = 3

export type Grouped = { parts: string[][]; timed: boolean }

const byPhotoNumber = (a: string, b: string) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, ''))

function meanSimilarity(visual: Visual, a: string[], b: string[]): number | null {
  let sum = 0
  let n = 0
  for (const x of a) {
    for (const y of b) {
      const s = visual.similarity(x, y)
      if (s === null) continue
      sum += s
      n++
    }
  }
  return n ? sum / n : null
}

function bestMatch(visual: Visual, id: string, candidates: Iterable<string>): { id: string; score: number } | null {
  let best: { id: string; score: number } | null = null
  for (const c of candidates) {
    const s = visual.similarity(id, c)
    if (s !== null && (!best || s > best.score)) best = { id: c, score: s }
  }
  return best
}

// A long pause always starts a new part; a shorter one only when the photos either side look different.
function splitByTime(timed: { id: string; time: number }[], visual: Visual | null, opts: Required<DayOptions>): string[][] {
  const parts: string[][] = []
  let current: string[] = []
  for (let i = 0; i < timed.length; i++) {
    if (i > 0) {
      const gap = timed[i].time - timed[i - 1].time
      let split = gap >= opts.longGapMs
      if (!split && gap >= opts.shortGapMs && visual) {
        const before = timed.slice(Math.max(0, i - opts.window), i).map((p) => p.id)
        const after = timed.slice(i, i + opts.window).map((p) => p.id)
        const s = meanSimilarity(visual, before, after)
        split = s !== null && s < visual.sameScene
      }
      if (split) {
        parts.push(current)
        current = []
      }
    }
    current.push(timed[i].id)
  }
  if (current.length) parts.push(current)
  return parts
}

function mergeSmallTimed(parts: string[][], time: Map<string, number>, minPart: number): string[][] {
  const out = parts.map((p) => [...p])
  for (let i = 0; i < out.length && out.length > 1; ) {
    if (out[i].length >= minPart) {
      i++
      continue
    }
    const start = time.get(out[i][0]) ?? 0
    const end = time.get(out[i][out[i].length - 1]) ?? 0
    const prevGap = i > 0 ? start - (time.get(out[i - 1][out[i - 1].length - 1]) ?? 0) : Infinity
    const nextGap = i < out.length - 1 ? (time.get(out[i + 1][0]) ?? 0) - end : Infinity
    if (prevGap <= nextGap) out[i - 1].push(...out[i])
    else out[i + 1].unshift(...out[i])
    out.splice(i, 1)
  }
  return out
}

function capTimed(parts: string[][], time: Map<string, number>, maxParts: number): string[][] {
  const out = parts.map((p) => [...p])
  while (out.length > maxParts) {
    let at = 0
    let smallest = Infinity
    for (let i = 0; i < out.length - 1; i++) {
      const gap = (time.get(out[i + 1][0]) ?? 0) - (time.get(out[i][out[i].length - 1]) ?? 0)
      if (gap < smallest) [at, smallest] = [i, gap]
    }
    out[at].push(...out[at + 1])
    out.splice(at + 1, 1)
  }
  return out
}

function clusterByLook(ids: string[], visual: Visual, minPart: number, maxParts: number): string[][] {
  const parts: string[][] = []
  for (const id of ids) {
    let best: { part: string[]; score: number } | null = null
    for (const part of parts) {
      const m = bestMatch(visual, id, part)
      if (m && (!best || m.score > best.score)) best = { part, score: m.score }
    }
    if (best && best.score >= visual.sameScene) best.part.push(id)
    else parts.push([id])
  }
  const ranked = parts.filter((p) => p.length >= minPart).sort((a, b) => b.length - a.length)
  const big = ranked.slice(0, maxParts)
  const small = [...parts.filter((p) => p.length < minPart), ...ranked.slice(maxParts)]
  if (!big.length) return parts.length ? [parts.flat()] : []
  for (const leftover of small) {
    for (const id of leftover) {
      let best: { part: string[]; score: number } | null = null
      for (const part of big) {
        const m = bestMatch(visual, id, part)
        if (m && (!best || m.score > best.score)) best = { part, score: m.score }
      }
      ;(best?.part ?? big[big.length - 1]).push(id)
    }
  }
  return big
}

export function groupDay(photos: DayPhoto[], visual: Visual | null, options: DayOptions = {}): Grouped {
  const opts: Required<DayOptions> = {
    longGapMs: LONG_GAP_MS,
    shortGapMs: SHORT_GAP_MS,
    minPart: MIN_PART,
    window: WINDOW,
    maxParts: MAX_PARTS,
    ...options,
  }
  const timed = photos
    .filter((p): p is { id: string; time: number } => p.time !== null)
    .sort((a, b) => a.time - b.time || byPhotoNumber(a.id, b.id))
  const untimed = photos.filter((p) => p.time === null).map((p) => p.id).sort(byPhotoNumber)

  if (!timed.length) {
    if (!untimed.length) return { parts: [], timed: false }
    return { parts: visual ? clusterByLook(untimed, visual, opts.minPart, opts.maxParts) : [untimed], timed: false }
  }

  const time = new Map(timed.map((p) => [p.id, p.time]))
  const parts = capTimed(mergeSmallTimed(splitByTime(timed, visual, opts), time, opts.minPart), time, opts.maxParts - 1)
  const partOf = new Map(parts.flatMap((part, i) => part.map((id) => [id, i] as const)))
  const unplaced: string[] = []
  for (const id of untimed) {
    const m = visual && bestMatch(visual, id, time.keys())
    if (m) parts[partOf.get(m.id) ?? 0].push(id)
    else unplaced.push(id)
  }
  if (unplaced.length) parts.push(unplaced)
  return { parts, timed: true }
}

export function placeInDay(
  id: string,
  time: number | null,
  parts: string[][],
  timeOf: (id: string) => number | null,
  visual: Visual | null,
): number {
  if (!parts.length) return -1
  if (time !== null) {
    let best = { part: -1, gap: Infinity }
    parts.forEach((part, i) => {
      for (const other of part) {
        const t = timeOf(other)
        if (t !== null && Math.abs(t - time) < best.gap) best = { part: i, gap: Math.abs(t - time) }
      }
    })
    if (best.part >= 0) return best.part
  }
  if (visual) {
    let best = { part: -1, score: -Infinity }
    parts.forEach((part, i) => {
      const m = bestMatch(visual, id, part)
      if (m && m.score > best.score) best = { part: i, score: m.score }
    })
    if (best.part >= 0) return best.part
  }
  return parts.length - 1
}
