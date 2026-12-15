import { describe, expect, it } from 'vitest'
import { fromPlan } from './album.ts'
import {
  capacity,
  customPage,
  handover,
  openings,
  pageLayout,
  pageSize,
  photoInPrint,
  photoList,
  placePrints,
  printBox,
  printFileName,
  printSize,
  sheetOf,
  toCsv,
} from './prints.ts'

const page = pageSize('30x30')
const ten = printSize('10x15')

describe('print layout', () => {
  it('turns a print the same way as its photo', () => {
    expect(printBox(ten, 1.5)).toEqual({ width: 15, height: 10 })
    expect(printBox(ten, 0.75)).toEqual({ width: 10, height: 15 })
  })

  it('shows the whole photo inside its print', () => {
    expect(photoInPrint({ x: 0, y: 0, width: 15, height: 10 }, 4 / 3)).toEqual({ x: 0.8333333333333339, y: 0, width: 13.333333333333332, height: 10 })
  })

  it('lays prints out at true size in rows, centred, and says when they overflow the page', () => {
    const { boxes, fits } = pageLayout(page, [printBox(ten, 1.5), printBox(ten, 0.67), printBox(ten, 1.5)])
    expect(fits).toBe(true)
    expect(boxes[0]).toMatchObject({ width: 15, height: 10 })
    expect(boxes[1].x).toBeCloseTo(boxes[0].x + 16)
    expect(boxes[2].y).toBeGreaterThan(boxes[0].y + 10)
    for (const b of boxes) expect(b.x >= 1.5 && b.y >= 1.5 && b.x + b.width <= 28.5 && b.y + b.height <= 28.5).toBe(true)
    const big = printSize('20x30')
    expect(pageLayout(page, [printBox(big, 1.5), printBox(big, 1.5)]).fits).toBe(false)
  })
})

describe('automatic layout', () => {
  it('puts landscape and portrait prints in rows of their own when the given order does not fit', () => {
    const tight = customPage(30, 26)
    const nine = printSize('9x13')
    const prints = [printBox(nine, 1.5), printBox(nine, 0.67), printBox(nine, 0.67), printBox(nine, 1.5)]
    const layout = pageLayout(tight, prints)
    expect(layout.fits).toBe(true)
    layout.boxes.forEach((b, i) => expect(b).toMatchObject(prints[i]))
    for (const b of layout.boxes) {
      expect(b.x + b.width).toBeLessThanOrEqual(tight.width)
      expect(b.y + b.height).toBeLessThanOrEqual(tight.height)
    }
  })

  it('keeps prints placed by hand inside the page and lays out the rest', () => {
    const prints = [
      { id: 'photo_1', ...printBox(ten, 1.5) },
      { id: 'photo_2', ...printBox(ten, 0.67) },
    ]
    const placed = placePrints(page, prints, { photo_1: { x: 25, y: -3, z: 4 } })
    expect(placed.boxes[0]).toEqual({ x: 15, y: 0, width: 15, height: 10 })
    expect(placed.boxes[1]).toEqual(pageLayout(page, [prints[1]]).boxes[0])
    expect(placed.z).toEqual([4, 0])
    expect(placed.fits).toBe(true)
  })
})

describe('album setup', () => {
  it('counts how many prints fit a page whichever way the photos are turned', () => {
    expect(capacity(page, ten)).toBe(2)
    expect(capacity(page, printSize('9x13'))).toBe(4)
    expect(capacity(customPage(40, 30), ten)).toBe(3)
    expect(capacity(pageSize('20x20'), printSize('20x30'))).toBe(0)
  })

  it('keeps a custom page within sensible bounds', () => {
    expect(customPage(32, 28)).toMatchObject({ width: 32, height: 28 })
    expect(customPage(5, 500)).toMatchObject({ width: 10, height: 60 })
    expect(customPage(Number.NaN, 20).width).toBe(10)
  })

  it('numbers sheets and sides, and opens the album to facing pages', () => {
    expect([0, 1, 2].map((i) => sheetOf(i, true))).toEqual([
      { sheet: 1, side: 'front' },
      { sheet: 1, side: 'back' },
      { sheet: 2, side: 'front' },
    ])
    expect(sheetOf(2, false)).toEqual({ sheet: 3, side: 'front' })
    expect(openings(5, true)).toEqual([[0], [1, 2], [3, 4]])
    expect(openings(4, true)).toEqual([[0], [1, 2], [3]])
    expect(openings(2, false)).toEqual([[0], [1]])
  })
})

describe('photo list', () => {
  const album = fromPlan({ pages: [{ photo_ids: ['photo_1', 'photo_2'] }, { photo_ids: ['photo_3'] }] }, new Set(['photo_1', 'photo_2', 'photo_3']))
  const names: Record<string, string> = { photo_1: 'Day/IMG_0001.JPG', photo_2: '=cmd,"x".jpg' }
  const rows = photoList(
    album,
    (id) => names[id],
    (id) => printSize(id === 'photo_3' ? '13x18' : '10x15'),
    (id) => (id === 'photo_2' ? 0.75 : 1.5),
    true,
  )

  it('numbers photos in album order with page, position, file name, size and orientation', () => {
    expect(rows).toEqual([
      { number: 1, page: 1, sheet: 1, side: 'front', position: 1, fileName: 'Day/IMG_0001.JPG', size: '10x15', orientation: 'landscape' },
      { number: 2, page: 1, sheet: 1, side: 'front', position: 2, fileName: '=cmd,"x".jpg', size: '10x15', orientation: 'portrait' },
      { number: 3, page: 2, sheet: 1, side: 'back', position: 1, fileName: '', size: '13x18', orientation: 'landscape' },
    ])
  })

  it('writes CSV a spreadsheet cannot run as a formula', () => {
    expect(toCsv(rows).split('\n')).toEqual([
      'number,page,sheet,side,position,file_name,print_size_cm,orientation',
      '1,1,1,front,1,Day/IMG_0001.JPG,10x15,landscape',
      `2,1,1,front,2,"'=cmd,""x"".jpg",10x15,portrait`,
      '3,2,1,back,1,,13x18,landscape',
      '',
    ])
    expect(toCsv([{ ...rows[0], fileName: '\t=x.jpg' }]).split('\n')[1]).toContain(`'\t=x.jpg`)
  })

  it('hands over the list with copy-only instructions and one folder per size', () => {
    const text = handover(rows)
    expect(printFileName(rows[0])).toBe('001_p1-1_IMG_0001.JPG')
    expect(text).toContain('`prints/10x15`, `prints/13x18`')
    expect(text).toContain('never move, edit, convert or delete the originals')
    expect(text).toContain('1 has no recorded file name')
    expect(text).toContain(toCsv(rows))
  })
})
