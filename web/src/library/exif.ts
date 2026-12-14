const TAG_ORIENTATION = 0x0112
const TAG_DATETIME = 0x0132
const TAG_EXIF_IFD = 0x8769
const TAG_DATETIME_ORIGINAL = 0x9003
const TAG_DATETIME_DIGITIZED = 0x9004

export type JpegHeader = {
  takenAt?: string
  orientation?: number
  width?: number
  height?: number
}

export function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8
}

function isStartOfFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
}

// Works on a prefix of the file: returns whatever it found before the data ran out.
export function readJpegHeader(buffer: ArrayBuffer): JpegHeader {
  const bytes = new Uint8Array(buffer)
  const header: JpegHeader = {}
  if (!isJpeg(bytes)) return header
  try {
    const view = new DataView(buffer)
    let exifSeen = false
    let pos = 2
    while (pos + 4 <= bytes.length) {
      if (bytes[pos] !== 0xff) break
      const marker = bytes[pos + 1]
      if (marker === 0xff) {
        pos++
        continue
      }
      if (marker === 0xda || marker === 0xd9) break
      const segmentEnd = pos + 2 + view.getUint16(pos + 2)
      const start = pos + 4
      if (marker === 0xe1 && !exifSeen && ascii(bytes, start, 6) === 'Exif\0\0') {
        exifSeen = true
        Object.assign(header, readTiff(new DataView(buffer, start + 6, Math.min(segmentEnd, bytes.length) - start - 6)))
      }
      if (isStartOfFrame(marker) && start + 5 <= bytes.length) {
        header.height = view.getUint16(start + 1)
        header.width = view.getUint16(start + 3)
        break
      }
      pos = segmentEnd
    }
  } catch {
    return header
  }
  return header
}

function readTiff(tiff: DataView): Pick<JpegHeader, 'takenAt' | 'orientation'> {
  const le = tiff.getUint16(0) === 0x4949
  const u16 = (o: number) => tiff.getUint16(o, le)
  const u32 = (o: number) => tiff.getUint32(o, le)
  if (u16(2) !== 42) return {}

  const dates = new Map<number, string>()
  let orientation: number | undefined
  let exifIfd: number | undefined

  const readIfd = (offset: number) => {
    const count = u16(offset)
    for (let i = 0; i < count; i++) {
      const entry = offset + 2 + i * 12
      const tag = u16(entry)
      if (tag === TAG_ORIENTATION) orientation = u16(entry + 8)
      if (tag === TAG_EXIF_IFD) exifIfd = u32(entry + 8)
      if (tag === TAG_DATETIME || tag === TAG_DATETIME_ORIGINAL || tag === TAG_DATETIME_DIGITIZED) {
        const length = u32(entry + 4)
        const valueAt = length > 4 ? u32(entry + 8) : entry + 8
        const value = parseExifDate(asciiView(tiff, valueAt, Math.min(length, 19)))
        if (value) dates.set(tag, value)
      }
    }
  }

  readIfd(u32(4))
  if (exifIfd !== undefined) readIfd(exifIfd)
  const takenAt = dates.get(TAG_DATETIME_ORIGINAL) ?? dates.get(TAG_DATETIME_DIGITIZED) ?? dates.get(TAG_DATETIME)
  return { takenAt, orientation: orientation && orientation >= 1 && orientation <= 8 ? orientation : undefined }
}

export function parseExifDate(value: string): string | undefined {
  const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(value)
  if (!m || m[1] === '0000') return undefined
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`
}

export function localIsoFromMs(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

// Drops APP1–APP15 (EXIF, XMP, ICC, maker notes…) and COM segments. Throws on malformed input
// so that nothing unparsed is ever stored.
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (!isJpeg(bytes)) throw new Error('Not a JPEG')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const kept: Uint8Array[] = [bytes.subarray(0, 2)]
  let pos = 2
  while (pos + 2 <= bytes.length) {
    if (bytes[pos] !== 0xff) throw new Error('Malformed JPEG')
    const marker = bytes[pos + 1]
    if (marker === 0xff) {
      pos++
      continue
    }
    if (marker === 0xda || marker === 0xd9) {
      kept.push(bytes.subarray(pos))
      return concat(kept)
    }
    if (pos + 4 > bytes.length) break
    const segmentEnd = pos + 2 + view.getUint16(pos + 2)
    if (segmentEnd > bytes.length) break
    const isMetadata = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe
    if (!isMetadata) kept.push(bytes.subarray(pos, segmentEnd))
    pos = segmentEnd
  }
  throw new Error('Malformed JPEG')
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

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length))
}

function asciiView(view: DataView, start: number, length: number): string {
  let s = ''
  for (let i = 0; i < length; i++) s += String.fromCharCode(view.getUint8(start + i))
  return s
}
