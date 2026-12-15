import { useCallback, useEffect, useRef, useState } from 'react'
import { type FaceRecord, getFaceCrop } from './faces/storage.ts'
import { getLargeImage, getThumb } from './library/storage.ts'

// Object URLs loaded on first use and revoked when the component goes away.
function useBlobUrls(db: IDBDatabase, load: (db: IDBDatabase, id: string) => Promise<Blob | undefined>) {
  const urls = useRef(new Map<string, string | null>())
  const [version, bump] = useState(0)

  useEffect(() => {
    const map = urls.current
    return () => {
      for (const u of map.values()) if (u) URL.revokeObjectURL(u)
      map.clear()
    }
  }, [db])

  return useCallback(
    (id: string) => {
      const map = urls.current
      if (!map.has(id)) {
        map.set(id, null)
        void load(db, id).then((blob) => {
          if (!blob) return
          map.set(id, URL.createObjectURL(blob))
          bump((n) => n + 1)
        })
      }
      return map.get(id) ?? undefined
    },
    // A new function once more images load, so memoized grids redraw.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [db, load, version],
  )
}

export function useThumbUrls(db: IDBDatabase): (photoId: string) => string | undefined {
  return useBlobUrls(db, getThumb)
}

// The large copy when the photo has one; photos imported before it existed show their thumbnail.
async function largeOrThumb(db: IDBDatabase, photoId: string): Promise<Blob | undefined> {
  return (await getLargeImage(db, photoId)) ?? getThumb(db, photoId)
}

export function useLargeUrls(db: IDBDatabase): (photoId: string) => string | undefined {
  return useBlobUrls(db, largeOrThumb)
}

export type FaceUrls = { crop: (faceId: string) => string | undefined; thumb: (photoId: string) => string | undefined }

export function useFaceUrls(db: IDBDatabase): FaceUrls {
  const crop = useBlobUrls(db, getFaceCrop)
  const thumb = useBlobUrls(db, getThumb)
  return { crop, thumb }
}

// The face that shows a person best: the largest one.
export function largestFace(faces: FaceRecord[]): FaceRecord | undefined {
  let best: FaceRecord | undefined
  for (const f of faces) if (!best || f.box.w * f.box.h > best.box.w * best.box.h) best = f
  return best
}
