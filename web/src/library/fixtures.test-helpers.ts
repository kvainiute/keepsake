// Builds JPEG-shaped byte streams in memory so tests never need real image files.

type Entry = { tag: number; type: number; count: number; value: number | string }

function segment(marker: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(payload.length + 4)
  out[0] = 0xff
  out[1] = marker
  new DataView(out.buffer).setUint16(2, payload.length + 2)
  out.set(payload, 4)
  return out
}

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

function tiff(littleEndian: boolean, ifd0: Entry[], exif: Entry[]): Uint8Array {
  const buf = new ArrayBuffer(1024)
  const v = new DataView(buf)
  const bytes = new Uint8Array(buf)
  v.setUint16(0, littleEndian ? 0x4949 : 0x4d4d)
  v.setUint16(2, 42, littleEndian)
  v.setUint32(4, 8, littleEndian)
  let heap = 512

  const writeIfd = (at: number, entries: Entry[]) => {
    v.setUint16(at, entries.length, littleEndian)
    entries.forEach((e, i) => {
      const p = at + 2 + i * 12
      v.setUint16(p, e.tag, littleEndian)
      v.setUint16(p + 2, e.type, littleEndian)
      v.setUint32(p + 4, e.count, littleEndian)
      if (typeof e.value === 'string') {
        bytes.set(new TextEncoder().encode(e.value + '\0'), heap)
        v.setUint32(p + 8, heap, littleEndian)
        heap += e.value.length + 1
      } else if (e.type === 3) {
        v.setUint16(p + 8, e.value, littleEndian)
      } else {
        v.setUint32(p + 8, e.value, littleEndian)
      }
    })
    v.setUint32(at + 2 + entries.length * 12, 0, littleEndian)
    return at + 2 + entries.length * 12 + 4
  }

  const exifAt = 200
  writeIfd(8, exif.length ? [...ifd0, { tag: 0x8769, type: 4, count: 1, value: exifAt }] : ifd0)
  if (exif.length) writeIfd(exifAt, exif)
  return bytes.subarray(0, heap)
}

export function fakeJpeg(
  opts: {
    littleEndian?: boolean
    dateTime?: string
    dateTimeOriginal?: string
    comment?: string
    orientation?: number
    width?: number
    height?: number
  } = {},
): Uint8Array<ArrayBuffer> {
  const width = opts.width ?? 16
  const height = opts.height ?? 16
  const le = opts.littleEndian ?? true
  const ascii = (tag: number, s: string): Entry => ({ tag, type: 2, count: s.length + 1, value: s })
  const ifd0: Entry[] = [
    ascii(0x010f, 'SecretCam'),
    { tag: 0x8825, type: 4, count: 1, value: 0 },
    ...(opts.dateTime ? [ascii(0x0132, opts.dateTime)] : []),
    ...(opts.orientation ? [{ tag: 0x0112, type: 3, count: 1, value: opts.orientation }] : []),
  ]
  const exif = opts.dateTimeOriginal ? [ascii(0x9003, opts.dateTimeOriginal)] : []
  const exifHeader = new TextEncoder().encode('Exif\0\0')

  return concat([
    new Uint8Array([0xff, 0xd8]),
    segment(0xe0, new TextEncoder().encode('JFIF\0\x01\x01\0\0\x01\0\x01\0\0')),
    segment(0xe1, concat([exifHeader, tiff(le, ifd0, exif)])),
    segment(0xe1, new TextEncoder().encode('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>GPS</x:xmpmeta>')),
    segment(0xfe, new TextEncoder().encode(opts.comment ?? 'owner: Jane Doe')),
    segment(0xdb, new Uint8Array(65)),
    segment(0xc0, new Uint8Array([8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0])),
    segment(0xda, new Uint8Array([1, 1, 0, 0, 0x3f, 0])),
    new Uint8Array([0x12, 0x34, 0xff, 0x00, 0x56]),
    new Uint8Array([0xff, 0xd9]),
  ])
}

export function containsAscii(bytes: Uint8Array, text: string): boolean {
  return new TextDecoder('latin1').decode(bytes).includes(text)
}
