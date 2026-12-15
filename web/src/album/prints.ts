import type { Page } from './album.ts'

// All lengths in centimetres.
export type PrintSize = { id: string; short: number; long: number }
export type PageSize = { id: string; label: string; width: number; height: number }
export type Box = { x: number; y: number; width: number; height: number }

export const PRINT_SIZES: PrintSize[] = [
  { id: '9x13', short: 9, long: 13 },
  { id: '10x15', short: 10, long: 15 },
  { id: '13x18', short: 13, long: 18 },
  { id: '15x20', short: 15, long: 20 },
  { id: '20x30', short: 20, long: 30 },
]
export const DEFAULT_PRINT = '10x15'

export const PAGE_SIZES: PageSize[] = [
  { id: '20x20', label: '20 × 20 cm', width: 20, height: 20 },
  { id: '25x25', label: '25 × 25 cm', width: 25, height: 25 },
  { id: '30x30', label: '30 × 30 cm', width: 30, height: 30 },
  { id: '30x24', label: '30 × 24 cm landscape', width: 30, height: 24 },
  { id: '24x30', label: '24 × 30 cm portrait', width: 24, height: 30 },
  { id: 'a4', label: 'A4 landscape', width: 29.7, height: 21 },
]
export const DEFAULT_PAGE = '30x30'

const MARGIN = 1.5
const GAP = 1

export const printSize = (id: string | undefined) => PRINT_SIZES.find((s) => s.id === id) ?? PRINT_SIZES[1]
export const pageSize = (id: string | undefined) => PAGE_SIZES.find((s) => s.id === id) ?? PAGE_SIZES[2]

export const MIN_PAGE_CM = 10
export const MAX_PAGE_CM = 60

export function customPage(width: number, height: number): PageSize {
  const clampCm = (v: number) => Math.min(MAX_PAGE_CM, Math.max(MIN_PAGE_CM, Number.isFinite(v) ? v : MIN_PAGE_CM))
  const [w, h] = [clampCm(width), clampCm(height)]
  return { id: 'custom', label: `${w} × ${h} cm`, width: w, height: h }
}
export const sizeLabel = (s: PrintSize) => `${s.short}×${s.long} cm`

export const isPortrait = (ratio: number) => ratio < 1

// A print is turned the same way as its photo.
export function printBox(size: PrintSize, ratio: number): { width: number; height: number } {
  return isPortrait(ratio) ? { width: size.short, height: size.long } : { width: size.long, height: size.short }
}

// The whole photo inside its print: labs print it this way when asked to "fit" rather than crop.
export function photoInPrint(print: Box, ratio: number): Box {
  const scale = Math.min(print.width / ratio, print.height)
  const [width, height] = [scale * ratio, scale]
  return { x: print.x + (print.width - width) / 2, y: print.y + (print.height - height) / 2, width, height }
}

type Size = { width: number; height: number }

function rowLayout(page: PageSize, prints: Size[]): { boxes: Box[]; fits: boolean } {
  const inner = { width: page.width - 2 * MARGIN, height: page.height - 2 * MARGIN }
  const rows: Size[][] = []
  for (const p of prints) {
    const row = rows.at(-1)
    const used = row ? row.reduce((sum, q) => sum + q.width, 0) + GAP * row.length : 0
    if (row && used + p.width <= inner.width) row.push(p)
    else rows.push([p])
  }
  const heights = rows.map((r) => Math.max(...r.map((p) => p.height)))
  const total = heights.reduce((sum, h) => sum + h, 0) + GAP * Math.max(0, rows.length - 1)
  const widest = Math.max(0, ...rows.map((r) => r.reduce((sum, p) => sum + p.width, 0) + GAP * (r.length - 1)))
  const boxes: Box[] = []
  let y = MARGIN + Math.max(0, (inner.height - total) / 2)
  rows.forEach((row, i) => {
    const width = row.reduce((sum, p) => sum + p.width, 0) + GAP * (row.length - 1)
    let x = MARGIN + Math.max(0, (inner.width - width) / 2)
    for (const p of row) {
      boxes.push({ x, y: y + (heights[i] - p.height) / 2, width: p.width, height: p.height })
      x += p.width + GAP
    }
    y += heights[i] + GAP
  })
  return { boxes, fits: total <= inner.height + 1e-9 && widest <= inner.width + 1e-9 }
}

// Prints at true size in rows, centred on the page, origin at the top left. Keeps the given
// order when it fits, otherwise tries landscape and portrait prints in rows of their own.
export function pageLayout(page: PageSize, prints: Size[]): { boxes: Box[]; fits: boolean } {
  const inOrder = rowLayout(page, prints)
  if (inOrder.fits) return inOrder
  const index = prints.map((_, i) => i)
  for (const portraitFirst of [false, true]) {
    const order = [...index].sort((a, b) => Number(prints[a].width < prints[a].height) - Number(prints[b].width < prints[b].height))
    if (portraitFirst) order.reverse()
    const grouped = rowLayout(page, order.map((i) => prints[i]))
    if (!grouped.fits) continue
    const boxes: Box[] = []
    order.forEach((i, k) => (boxes[i] = grouped.boxes[k]))
    return { boxes, fits: true }
  }
  return inOrder
}

export type Placed = { x: number; y: number; z: number }
export type Placement = Record<string, Placed>

// Prints the user placed by hand keep their place, inside the page; the rest are laid out automatically.
export function placePrints(page: PageSize, prints: (Size & { id: string })[], placement: Placement): { boxes: Box[]; z: number[]; fits: boolean } {
  const auto = prints.filter((p) => !placement[p.id])
  const laid = pageLayout(page, auto)
  let k = 0
  const boxes = prints.map((p) => {
    const at = placement[p.id]
    if (!at) return laid.boxes[k++]
    return { x: clamp(at.x, 0, page.width - p.width), y: clamp(at.y, 0, page.height - p.height), width: p.width, height: p.height }
  })
  return { boxes, z: prints.map((p) => placement[p.id]?.z ?? 0), fits: laid.fits }
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi))

// How many prints of a size fit a page whichever way the photos are turned.
export function capacity(page: PageSize, size: PrintSize, max = 40): number {
  const fit = (n: number, ratio: number) => pageLayout(page, Array.from({ length: n }, () => printBox(size, ratio))).fits
  let n = 0
  while (n < max && fit(n + 1, 1.5) && fit(n + 1, 0.67)) n++
  return n
}

export type Side = 'front' | 'back'

// With both sides used, page 1 is the front of sheet 1, page 2 its back, and so on.
export function sheetOf(pageIndex: number, bothSides: boolean): { sheet: number; side: Side } {
  return bothSides ? { sheet: Math.floor(pageIndex / 2) + 1, side: pageIndex % 2 ? 'back' : 'front' } : { sheet: pageIndex + 1, side: 'front' }
}

// Pages as seen when the album lies open: the first page alone on the right, then facing pairs.
export function openings(count: number, bothSides: boolean): number[][] {
  if (!bothSides) return Array.from({ length: count }, (_, i) => [i])
  const out: number[][] = count ? [[0]] : []
  for (let i = 1; i < count; i += 2) out.push(i + 1 < count ? [i, i + 1] : [i])
  return out
}

export type ListRow = {
  number: number
  page: number
  sheet: number
  side: Side
  position: number
  fileName: string
  size: string
  orientation: 'landscape' | 'portrait'
}

export function photoList(
  album: Page[],
  fileName: (id: string) => string | undefined,
  sizeOf: (id: string) => PrintSize,
  ratioOf: (id: string) => number,
  bothSides = false,
): ListRow[] {
  let number = 0
  return album.flatMap((s, page) =>
    s.photoIds.map((id, position) => ({
      number: ++number,
      page: page + 1,
      ...sheetOf(page, bothSides),
      position: position + 1,
      fileName: fileName(id) ?? '',
      size: sizeOf(id).id,
      orientation: isPortrait(ratioOf(id)) ? ('portrait' as const) : ('landscape' as const),
    })),
  )
}

// Quoted when needed, and a leading = + - @ tab or return is defused so a spreadsheet never runs a file name as a formula.
function cell(value: string | number): string {
  let text = String(value)
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export const CSV_HEADER = ['number', 'page', 'sheet', 'side', 'position', 'file_name', 'print_size_cm', 'orientation']

export function toCsv(rows: ListRow[]): string {
  const lines = rows.map((r) => [r.number, r.page, r.sheet, r.side, r.position, r.fileName, r.size, r.orientation].map(cell).join(','))
  return [CSV_HEADER.join(','), ...lines].join('\n') + '\n'
}

export const printFileName = (row: ListRow) => `${String(row.number).padStart(3, '0')}_p${row.page}-${row.position}_${row.fileName.split('/').pop()}`

export function handover(rows: ListRow[]): string {
  const missing = rows.filter((r) => !r.fileName).length
  const sizes = [...new Set(rows.map((r) => r.size))]
  return `# Photo album print order

Please prepare these photos for a print lab. Work only on this computer and do not upload anything.

## What to do

1. Ask me which folder holds the original photos. Search it and its subfolders for each file name in the list below.
2. Make a new folder called \`prints\` next to it, with one subfolder per print size: ${sizes.map((s) => `\`prints/${s}\``).join(', ')}.
3. Copy each photo into the subfolder for its print size, renamed as \`<number>_p<page>-<position>_<original name>\`, for example \`${rows[0] ? printFileName(rows[0]) : '001_p1-1_IMG_0001.JPG'}\`. The number keeps album order.
4. Copy only: never move, edit, convert or delete the originals.
5. If a file name matches more than one file, use the one whose folder path matches, or ask me. If a file can't be found, or a row has no file name, list it at the end instead of guessing.
6. When done, tell me how many photos went into each folder, and list anything missing.

When ordering, choose "fit" (no cropping) so the whole photo is printed. ${rows.length} photos in total${missing ? `; ${missing} ${missing === 1 ? 'has' : 'have'} no recorded file name (look at the reference PDF for those)` : ''}.

## Photos

\`\`\`csv
${toCsv(rows)}\`\`\`
`
}
