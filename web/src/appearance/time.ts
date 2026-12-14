// takenAt is a local wall-clock ISO string without a zone; reading it as UTC keeps differences right.
export function takenAtMs(takenAt: string): number {
  return Date.parse(`${takenAt.slice(0, 19)}Z`)
}
