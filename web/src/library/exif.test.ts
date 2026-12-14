import { describe, expect, it } from 'vitest'
import { localIsoFromMs, parseExifDate, readJpegHeader, stripJpegMetadata } from './exif.ts'
import { containsAscii, fakeJpeg } from './fixtures.test-helpers.ts'

const takenAt = (bytes: Uint8Array<ArrayBuffer>) => readJpegHeader(bytes.buffer).takenAt

describe('readJpegHeader', () => {
  it.each([true, false])('reads capture time, orientation and size (little endian: %s)', (littleEndian) => {
    const jpeg = fakeJpeg({
      littleEndian,
      dateTime: '2020:01:01 00:00:00',
      dateTimeOriginal: '2024:06:01 14:03:22',
      orientation: 6,
      width: 8256,
      height: 5504,
    })
    expect(readJpegHeader(jpeg.buffer)).toEqual({
      takenAt: '2024-06-01T14:03:22',
      orientation: 6,
      width: 8256,
      height: 5504,
    })
  })

  it('falls back to IFD0 DateTime', () => {
    expect(takenAt(fakeJpeg({ dateTime: '2019:12:31 23:59:59' }))).toBe('2019-12-31T23:59:59')
  })

  it('reads the size without EXIF and ignores invalid orientations', () => {
    expect(readJpegHeader(fakeJpeg({ width: 300, height: 200, orientation: 42 }).buffer)).toEqual({
      takenAt: undefined,
      orientation: undefined,
      width: 300,
      height: 200,
    })
  })

  it('returns nothing usable for non-JPEGs and for a prefix that stops before the frame header', () => {
    expect(readJpegHeader(new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer)).toEqual({})
    const jpeg = fakeJpeg({ dateTimeOriginal: '2024:06:01 14:03:22', width: 100, height: 100 })
    expect(readJpegHeader(jpeg.slice(0, 60).buffer).width).toBeUndefined()
  })

  it('rejects zeroed and malformed dates', () => {
    expect(parseExifDate('0000:00:00 00:00:00')).toBeUndefined()
    expect(parseExifDate('2024-06-01 14:03:22')).toBeUndefined()
  })
})

describe('stripJpegMetadata', () => {
  it('removes EXIF, XMP and comments but keeps image segments', () => {
    const jpeg = fakeJpeg({ dateTimeOriginal: '2024:06:01 14:03:22' })
    const stripped = stripJpegMetadata(jpeg)

    for (const secret of ['Exif', 'SecretCam', 'xmpmeta', 'Jane Doe', '2024:06:01']) {
      expect(containsAscii(jpeg, secret)).toBe(true)
      expect(containsAscii(stripped, secret)).toBe(false)
    }
    expect(containsAscii(stripped, 'JFIF')).toBe(true)
    expect(Array.from(stripped.slice(-7))).toEqual([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd9])
    expect(takenAt(stripped)).toBeUndefined()
  })

  it('throws instead of passing through data it cannot parse', () => {
    expect(() => stripJpegMetadata(new Uint8Array([1, 2, 3, 4]))).toThrow()
    expect(() => stripJpegMetadata(fakeJpeg().slice(0, 30))).toThrow()
  })
})

it('localIsoFromMs formats local wall-clock time', () => {
  const ms = new Date(2023, 4, 7, 8, 9, 10).getTime()
  expect(localIsoFromMs(ms)).toBe('2023-05-07T08:09:10')
})
